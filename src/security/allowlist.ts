import path from 'node:path';

/**
 * Layer 1 Security: Least-Privilege Architectural Separation.
 *
 * Read-only exploration and cross-model review seats NEVER receive file-write
 * or mutating shell permissions. Writer seats are confined strictly to their
 * isolated git worktree and vetted build/test command patterns with shell
 * chaining metacharacters blocked.
 */

const SAFE_ARG_TAIL = '( [^;|&>`$()\\r\\n]*)?$';

export const READ_ONLY_COMMAND_PATTERNS: readonly string[] = [
  `regex:^(rtk )?git (diff|log|show|status|ls-files|grep|rev-parse|blame|branch --list)${SAFE_ARG_TAIL}`,
  `regex:^(rtk )?(rg|ls|cat|head|tail|wc|find|grep|type|dir|findstr)${SAFE_ARG_TAIL}`,
  `regex:^(rtk )?(Get-ChildItem|Get-Content|Get-Item|Select-String|Test-Path|Measure-Object|Select-Object)${SAFE_ARG_TAIL}`,
];

export const WRITER_COMMAND_PATTERNS: readonly string[] = [
  `regex:^(rtk )?npm (run [A-Za-z0-9:_-]+|test|ci)${SAFE_ARG_TAIL}`,
  `regex:^(rtk )?pnpm (run [A-Za-z0-9:_-]+|test)${SAFE_ARG_TAIL}`,
  `regex:^(rtk )?npx (tsc|vitest|jest|eslint|prettier)${SAFE_ARG_TAIL}`,
  `regex:^(rtk )?(node --test|pytest|uv run pytest|go test|cargo test|cargo check)${SAFE_ARG_TAIL}`,
];

const SHELL_CHAIN_METACHARS = /[;&|`$<>]|&&|\|\|/;

export function buildSeatAllowRules(options: {
  readOnly: boolean;
  cwd: string;
  readPaths: string[];
  extraAllowRegex?: string[];
}): string[] {
  const rules: string[] = [];
  const seen = new Set<string>();

  const add = (rule: string) => {
    if (!seen.has(rule)) {
      seen.add(rule);
      rules.push(rule);
    }
  };

  for (const p of options.readPaths) {
    add(`read_file(${path.resolve(p)})`);
  }

  if (!options.readOnly) {
    add(`write_file(${path.resolve(options.cwd)})`);
  }

  for (const pat of READ_ONLY_COMMAND_PATTERNS) {
    add(`command(${pat})`);
  }

  if (!options.readOnly) {
    for (const pat of WRITER_COMMAND_PATTERNS) {
      add(`command(${pat})`);
    }
    for (const extra of options.extraAllowRegex || []) {
      const trimmed = extra.trim();
      if (trimmed) {
        add(`command(regex:^(rtk )?${trimmed}${SAFE_ARG_TAIL})`);
      }
    }
  }

  return rules;
}

export function isCommandAllowed(
  commandLine: string,
  options: { readOnly: boolean; extraAllowRegex?: string[] }
): { allowed: boolean; reason: string } {
  const trimmed = commandLine.trim();
  if (!trimmed) {
    return { allowed: false, reason: 'Empty command is disallowed.' };
  }
  if (SHELL_CHAIN_METACHARS.test(trimmed)) {
    return { allowed: false, reason: 'Shell chaining or redirection metacharacters are disallowed.' };
  }

  const patterns = [
    ...READ_ONLY_COMMAND_PATTERNS,
    ...(options.readOnly ? [] : WRITER_COMMAND_PATTERNS),
    ...(options.readOnly
      ? []
      : (options.extraAllowRegex || [])
          .map((e) => e.trim())
          .filter(Boolean)
          .map((e) => `regex:^(rtk )?${e}${SAFE_ARG_TAIL}`)),
  ];

  for (const raw of patterns) {
    const body = raw.startsWith('regex:') ? raw.slice('regex:'.length) : raw;
    const re = new RegExp(body);
    if (re.test(trimmed)) {
      return { allowed: true, reason: `Matched allowlist pattern: ${body}` };
    }
  }

  return {
    allowed: false,
    reason: options.readOnly
      ? 'Command is outside the read-only allowlist.'
      : 'Command is outside the writer allowlist.',
  };
}

export function isPathInsideRoot(candidatePath: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
