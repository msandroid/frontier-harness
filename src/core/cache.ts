import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CacheLintIssue, CacheLintReport, ResolvedConfig } from '../types.js';
import { listTaskStates } from './sch.js';

/**
 * Prompt Cache Protection & Economics Engine (Strategy Section 4).
 *
 * Enforces exact prefix stability:
 *   - Static files pinned at the top of prompts without volatile timestamps or UUIDs
 *   - Deterministic sorted JSON key canonicalization
 *   - Detection of mid-session model switching (which busts KV caches and can raise cost >2x)
 */

const VOLATILE_TIMESTAMP_RE = /\b20\d{2}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?\b/;
const VOLATILE_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i;

export function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown, indent = 2): string {
  return JSON.stringify(canonicalizeValue(value), null, indent);
}

export function hasUnsortedJsonKeys(rawJson: string): boolean {
  try {
    const parsed = JSON.parse(rawJson);
    const check = (node: unknown): boolean => {
      if (Array.isArray(node)) {
        return node.some(check);
      }
      if (node !== null && typeof node === 'object') {
        const keys = Object.keys(node as Record<string, unknown>);
        const sorted = [...keys].sort();
        for (let i = 0; i < keys.length; i++) {
          if (keys[i] !== sorted[i]) return true;
        }
        return Object.values(node as Record<string, unknown>).some(check);
      }
      return false;
    };
    return check(parsed);
  } catch {
    return false;
  }
}

export function lintPromptCache(config: ResolvedConfig): CacheLintReport {
  const issues: CacheLintIssue[] = [];
  const combinedParts: string[] = [];

  for (const rel of config.staticPrefixFiles) {
    const full = path.resolve(config.repoRoot, rel);
    if (!fs.existsSync(full)) {
      issues.push({
        code: 'MISSING_STATIC_PREFIX_FILE',
        severity: 'warn',
        location: rel,
        detail: `Declared static prefix file does not exist: ${rel}`,
      });
      continue;
    }

    const content = fs.readFileSync(full, 'utf8');
    combinedParts.push(content);

    // Inspect the top 40 lines where dynamic injection breaks KV cache immediately.
    const headLines = content.split(/\r?\n/).slice(0, 40);
    headLines.forEach((line, idx) => {
      if (VOLATILE_TIMESTAMP_RE.test(line)) {
        issues.push({
          code: 'DYNAMIC_TIMESTAMP_IN_PREFIX',
          severity: 'error',
          location: `${rel}:${idx + 1}`,
          detail: 'Timestamp detected in static prefix header; volatile values break exact-prefix KV cache.',
        });
      }
      if (VOLATILE_UUID_RE.test(line)) {
        issues.push({
          code: 'DYNAMIC_UUID_IN_PREFIX',
          severity: 'error',
          location: `${rel}:${idx + 1}`,
          detail: 'UUID/request ID detected in static prefix header; move dynamic IDs to the prompt suffix.',
        });
      }
    });

    if (rel.endsWith('.json') && hasUnsortedJsonKeys(content)) {
      issues.push({
        code: 'UNSORTED_JSON_KEYS',
        severity: 'warn',
        location: rel,
        detail: 'JSON static prefix has unsorted keys; canonicalize key ordering for deterministic prefix hashes.',
      });
    }
  }

  // Audit tracked tasks for mid-session model switching inside the same running task.
  for (const state of listTaskStates(config.repoRoot)) {
    const seenModels = new Set<string>();
    for (const ev of state.history) {
      const m = ev.event.match(/model=([A-Za-z0-9._:-]+)/);
      if (m && m[1]) seenModels.add(m[1]);
    }
    if (seenModels.size > 1) {
      issues.push({
        code: 'MID_SESSION_MODEL_SWITCH',
        severity: 'error',
        location: `.harness/${state.id}/state.json`,
        detail: `Multiple models (${Array.from(seenModels).join(', ')}) recorded inside one task session; separate Architect and Editor sessions instead.`,
      });
    }
  }

  const combined = combinedParts.join('\n\n');
  const prefixBytes = Buffer.byteLength(combined, 'utf8');
  const prefixHash = crypto.createHash('sha256').update(combined, 'utf8').digest('hex').slice(0, 16);
  const estimatedPrefixTokens = Math.ceil(prefixBytes / 4);
  const hasErrors = issues.some((i) => i.severity === 'error');

  return {
    ok: !hasErrors,
    prefixHash,
    prefixBytes,
    estimatedPrefixTokens,
    issues,
  };
}

export interface SessionCostParams {
  initialContextTokens: number;
  deltaTokensPerTurn: number;
  outputTokensPerTurn: number;
  turns: number;
  inputPricePerMTok: number;
  outputPricePerMTok: number;
  cacheReadMultiplier: number;
  cacheWriteMultiplier: number;
  midSessionSwitches?: number;
}

/**
 * Reproduces the prompt-cache economics comparison from Strategy Section 4:
 * quantifies how unbroken prefix caching saves 41-80% vs mid-session model switching.
 */
export function estimateSessionCostUsd(p: SessionCostParams): {
  uncachedUsd: number;
  cachedContinuousUsd: number;
  cachedWithSwitchesUsd: number;
  savingsPct: number;
  switchPenaltyMultiplier: number;
} {
  let uncachedInput = 0;
  let totalOutput = 0;
  let cachedContinuousCost = 0;
  let cachedSwitchCost = 0;

  const switches = Math.max(0, p.midSessionSwitches ?? 0);
  const switchInterval = switches > 0 ? Math.max(1, Math.floor(p.turns / (switches + 1))) : 0;

  for (let turn = 0; turn < p.turns; turn++) {
    const contextAtTurn = p.initialContextTokens + turn * p.deltaTokensPerTurn;
    uncachedInput += contextAtTurn;
    totalOutput += p.outputTokensPerTurn;

    if (turn === 0) {
      cachedContinuousCost +=
        (contextAtTurn / 1_000_000) * p.inputPricePerMTok * p.cacheWriteMultiplier;
    } else {
      const cachedRead = contextAtTurn - p.deltaTokensPerTurn;
      cachedContinuousCost +=
        (cachedRead / 1_000_000) * p.inputPricePerMTok * p.cacheReadMultiplier +
        (p.deltaTokensPerTurn / 1_000_000) * p.inputPricePerMTok * p.cacheWriteMultiplier;
    }

    const isCacheBustTurn = turn === 0 || (switchInterval > 0 && turn % switchInterval === 0);
    if (isCacheBustTurn) {
      cachedSwitchCost +=
        (contextAtTurn / 1_000_000) * p.inputPricePerMTok * p.cacheWriteMultiplier;
    } else {
      const cachedRead = contextAtTurn - p.deltaTokensPerTurn;
      cachedSwitchCost +=
        (cachedRead / 1_000_000) * p.inputPricePerMTok * p.cacheReadMultiplier +
        (p.deltaTokensPerTurn / 1_000_000) * p.inputPricePerMTok * p.cacheWriteMultiplier;
    }
  }

  const outputCost = (totalOutput / 1_000_000) * p.outputPricePerMTok;
  const uncachedUsd = Number(((uncachedInput / 1_000_000) * p.inputPricePerMTok + outputCost).toFixed(4));
  const cachedContinuousUsd = Number((cachedContinuousCost + outputCost).toFixed(4));
  const cachedWithSwitchesUsd = Number((cachedSwitchCost + outputCost).toFixed(4));
  const savingsPct =
    uncachedUsd > 0 ? Number((((uncachedUsd - cachedContinuousUsd) / uncachedUsd) * 100).toFixed(1)) : 0;
  const switchPenaltyMultiplier =
    cachedContinuousUsd > 0 ? Number((cachedWithSwitchesUsd / cachedContinuousUsd).toFixed(2)) : 1;

  return {
    uncachedUsd,
    cachedContinuousUsd,
    cachedWithSwitchesUsd,
    savingsPct,
    switchPenaltyMultiplier,
  };
}
