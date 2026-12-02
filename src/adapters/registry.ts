import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AdapterInvocation, AdapterKind, AdapterRunResult } from '../types.js';
import { buildSafeChildEnv, redactSecrets } from '../security/scrub.js';

export interface FrontierAdapter {
  readonly kind: AdapterKind;
  readonly binaryName?: string;
  buildCommand?(inv: AdapterInvocation): {
    cmd: string;
    args: string[];
    stdin?: string;
    outputFile?: string;
  };
  run(inv: AdapterInvocation): Promise<AdapterRunResult>;
}

export function resolveBinary(name: string): string | null {
  const isWin = process.platform === 'win32';
  const lookup = isWin ? 'where' : 'which';
  try {
    const out = execFileSync(lookup, [name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const candidates = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (candidates.length === 0) return null;

    if (isWin) {
      // Prefer native .exe / .cmd over extensionless POSIX shims on Windows.
      const exe = candidates.find((c) => c.toLowerCase().endsWith('.exe'));
      if (exe) return exe;
      const cmd = candidates.find((c) => c.toLowerCase().endsWith('.cmd'));
      if (cmd) return cmd;
      const ps1 = candidates.find((c) => c.toLowerCase().endsWith('.ps1'));
      if (ps1) return ps1;
    }
    return candidates[0] ?? null;
  } catch {
    return null;
  }
}

export function extractLastJson(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to structured block / fence extraction.
  }

  // Try fenced ```json ... ``` blocks from last to first.
  const fencedMatches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = fencedMatches.length - 1; i >= 0; i--) {
    const block = fencedMatches[i]?.[1]?.trim();
    if (!block) continue;
    try {
      return JSON.parse(block);
    } catch {
      // continue
    }
  }

  // Try balancing top-level JSON objects from the end of output.
  for (let end = trimmed.lastIndexOf('}'); end >= 0; end = trimmed.lastIndexOf('}', end - 1)) {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = end; i >= 0; i--) {
      const ch = trimmed[i]!;
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '}') depth += 1;
      else if (ch === '{') {
        depth -= 1;
        if (depth === 0) {
          const candidate = trimmed.slice(i, end + 1);
          try {
            return JSON.parse(candidate);
          } catch {
            break;
          }
        }
      }
    }
  }

  return null;
}

export function unwrapEnvelopeJson(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const obj = parsed as Record<string, unknown>;
  // Claude Code / Gemini / Agy JSON envelopes often wrap the payload under `result` or `structured_output`.
  if (obj['structured_output'] && typeof obj['structured_output'] === 'object') {
    return obj['structured_output'];
  }
  if (typeof obj['result'] === 'string') {
    const inner = extractLastJson(obj['result']);
    if (inner !== null) return inner;
  }
  if (typeof obj['response'] === 'string') {
    const inner = extractLastJson(obj['response']);
    if (inner !== null) return inner;
  }
  return parsed;
}

export function executeChildProcess(options: {
  cmd: string;
  args: string[];
  cwd: string;
  stdin?: string;
  outputFile?: string;
  stateDir: string;
  seatName: string;
  timeoutMin: number;
  dryRun: boolean;
  forbidPaidApiKeys: boolean;
  extraEnv?: Record<string, string>;
}): Promise<AdapterRunResult> {
  const start = Date.now();
  const preview = `${options.cmd} ${options.args
    .map((a) => (a.length > 60 ? `${a.slice(0, 57)}...` : a))
    .join(' ')}`;

  if (options.dryRun) {
    return Promise.resolve({
      ok: true,
      exitCode: 0,
      stdout: `[DRY-RUN] ${preview}`,
      stderr: '',
      parsedJson: null,
      commandPreview: preview,
      durationSec: 0,
      redactedCount: 0,
    });
  }

  const { env } = buildSafeChildEnv(process.env, {
    forbidPaidApiKeys: options.forbidPaidApiKeys,
    extraEnv: options.extraEnv,
  });

  const isWin = process.platform === 'win32';
  let spawnCmd = options.cmd;
  let spawnArgs = options.args;
  if (isWin && options.cmd.toLowerCase().endsWith('.ps1')) {
    spawnCmd = 'powershell.exe';
    spawnArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', options.cmd, ...options.args];
  } else if (isWin && options.cmd.toLowerCase().endsWith('.cmd')) {
    spawnCmd = 'cmd.exe';
    spawnArgs = ['/d', '/s', '/c', options.cmd, ...options.args];
  }

  return new Promise((resolve) => {
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: options.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, Math.max(1, options.timeoutMin) * 60_000);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk.toString('utf8')));

    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin, 'utf8');
    }
    child.stdin.end();

    child.on('error', (err) => {
      clearTimeout(timer);
      const durationSec = Number(((Date.now() - start) / 1000).toFixed(2));
      resolve({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: err.message,
        parsedJson: null,
        commandPreview: preview,
        durationSec,
        redactedCount: 0,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const durationSec = Number(((Date.now() - start) / 1000).toFixed(2));
      const rawStdout = stdoutChunks.join('');
      const rawStderr = timedOut
        ? `${stderrChunks.join('')}\n[TIMEOUT after ${options.timeoutMin}m]`
        : stderrChunks.join('');

      const cleanOut = redactSecrets(rawStdout);
      const cleanErr = redactSecrets(rawStderr);
      const redactedCount = cleanOut.count + cleanErr.count;

      let logFile: string | undefined;
      if (options.stateDir) {
        fs.mkdirSync(options.stateDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        logFile = path.join(options.stateDir, `${options.seatName}-${stamp}.log`);
        fs.writeFileSync(
          logFile,
          `CMD: ${preview}\nEXIT: ${code ?? 1}\n--- STDOUT ---\n${cleanOut.text}\n--- STDERR ---\n${cleanErr.text}\n`,
          'utf8'
        );
      }

      let rawPayload = cleanOut.text;
      if (options.outputFile && fs.existsSync(options.outputFile)) {
        const fileBody = redactSecrets(fs.readFileSync(options.outputFile, 'utf8')).text;
        if (fileBody.trim()) rawPayload = fileBody;
      }

      const parsed = unwrapEnvelopeJson(extractLastJson(rawPayload));
      const exitCode = timedOut ? 124 : (code ?? 1);

      resolve({
        ok: exitCode === 0,
        exitCode,
        stdout: cleanOut.text,
        stderr: cleanErr.text,
        parsedJson: parsed,
        commandPreview: preview,
        durationSec,
        logFile,
        redactedCount,
      });
    });
  });
}

const REGISTRY = new Map<AdapterKind, FrontierAdapter>();

export function registerAdapter(adapter: FrontierAdapter): void {
  REGISTRY.set(adapter.kind, adapter);
}

export function getAdapter(kind: AdapterKind): FrontierAdapter {
  const adapter = REGISTRY.get(kind);
  if (!adapter) {
    throw new Error(`No adapter registered for kind: ${kind}`);
  }
  return adapter;
}

export function listAdapters(): FrontierAdapter[] {
  return Array.from(REGISTRY.values());
}
