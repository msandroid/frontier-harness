import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ResolvedConfig, SemanticTaskState } from '../types.js';
import { CLOSED_STATUSES, listTaskStates } from './sch.js';

export function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function isProcessAlive(pid: number | null | undefined): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function worktreePathForTask(config: ResolvedConfig, taskId: string): string {
  return path.join(path.resolve(config.worktreeRoot), `harness-${taskId}`);
}

export function branchNameForTask(taskId: string): string {
  return `harness/${taskId}`;
}

export interface WipCheckResult {
  ok: boolean;
  lane: string;
  activeInLane: string[];
  laneLimit: number;
  runningInSeat: string[];
  seatLimit: number;
  reason?: string;
}

export function checkWipAndConcurrency(options: {
  config: ResolvedConfig;
  taskId: string;
  lane: string;
  seatName: string;
}): WipCheckResult {
  const { config, taskId, lane, seatName } = options;
  const states = listTaskStates(config.repoRoot);
  const laneLimit = config.wipLimit[lane] ?? 2;
  const seatLimit = config.seats[seatName]?.maxConcurrent ?? 2;

  const activeInLane = states
    .filter((s) => s.id !== taskId && s.lane === lane && !CLOSED_STATUSES.has(s.status))
    .map((s) => s.id);

  const runningInSeat = states
    .filter((s) => s.id !== taskId && s.seat === seatName && s.status === 'running' && isProcessAlive(s.pid))
    .map((s) => s.id);

  if (activeInLane.length >= laneLimit) {
    return {
      ok: false,
      lane,
      activeInLane,
      laneLimit,
      runningInSeat,
      seatLimit,
      reason: `WIP limit exceeded for lane "${lane}" (${activeInLane.length}/${laneLimit}): ${activeInLane.join(', ')}`,
    };
  }

  if (seatLimit > 0 && runningInSeat.length >= seatLimit) {
    return {
      ok: false,
      lane,
      activeInLane,
      laneLimit,
      runningInSeat,
      seatLimit,
      reason: `Concurrency limit exceeded for seat "${seatName}" (${runningInSeat.length}/${seatLimit}): ${runningInSeat.join(', ')}`,
    };
  }

  return {
    ok: true,
    lane,
    activeInLane,
    laneLimit,
    runningInSeat,
    seatLimit,
  };
}

export function ensureTaskWorktree(options: {
  config: ResolvedConfig;
  taskId: string;
  baseBranch?: string;
  dryRun?: boolean;
}): { worktreePath: string; branch: string; baseBranch: string; created: boolean } {
  const { config, taskId, dryRun } = options;
  const worktreePath = worktreePathForTask(config, taskId);
  const branch = branchNameForTask(taskId);
  const baseBranch =
    options.baseBranch || config.baseBranch || runGit(config.repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);

  if (fs.existsSync(worktreePath)) {
    return { worktreePath, branch, baseBranch, created: false };
  }

  if (!dryRun) {
    fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
    const existingBranch = runGit(config.repoRoot, ['branch', '--list', branch]);
    const wtArgs = existingBranch
      ? ['worktree', 'add', worktreePath, branch]
      : ['worktree', 'add', '-b', branch, worktreePath, baseBranch];
    runGit(config.repoRoot, wtArgs);
  }

  return { worktreePath, branch, baseBranch, created: true };
}

export function extractDiffForTask(options: {
  config: ResolvedConfig;
  state: SemanticTaskState;
  maxBytes?: number;
}): { diff: string; stat: string; untrackedFiles: string[] } {
  const { config, state } = options;
  const maxBytes = options.maxBytes ?? 32000;
  const targetDir = state.worktree && fs.existsSync(state.worktree) ? state.worktree : config.repoRoot;
  const base = state.baseBranch || config.baseBranch || 'HEAD';

  let untrackedFiles: string[] = [];
  try {
    const rawUntracked = runGit(targetDir, ['ls-files', '--others', '--exclude-standard']);
    untrackedFiles = rawUntracked ? rawUntracked.split(/\r?\n/).filter(Boolean) : [];
  } catch {
    untrackedFiles = [];
  }

  // Safely mark untracked files with --intent-to-add only inside isolated worktrees so diffs include new files.
  const isIsolatedWorktree = Boolean(state.worktree && path.resolve(targetDir) !== path.resolve(config.repoRoot));
  if (isIsolatedWorktree && untrackedFiles.length > 0) {
    try {
      runGit(targetDir, ['add', '--intent-to-add', '--', ...untrackedFiles]);
    } catch {
      // Ignore if git refuses a path.
    }
  }

  let stat = '';
  let diff = '';
  const hasBranch =
    Boolean(state.branch) && Boolean(runGit(config.repoRoot, ['branch', '--list', state.branch || '']));

  try {
    if (isIsolatedWorktree) {
      stat = runGit(targetDir, ['diff', '--stat', base]);
      diff = runGit(targetDir, ['diff', base]);
    } else if (hasBranch && state.branch) {
      stat = runGit(config.repoRoot, ['diff', '--stat', `${base}...${state.branch}`]);
      diff = runGit(config.repoRoot, ['diff', `${base}...${state.branch}`]);
    } else {
      stat = runGit(targetDir, ['diff', '--stat']);
      diff = runGit(targetDir, ['diff']);
    }
  } catch {
    try {
      stat = runGit(targetDir, ['diff', '--stat', 'HEAD']);
      diff = runGit(targetDir, ['diff', 'HEAD']);
    } catch {
      stat = '';
      diff = '';
    }
  }

  if (Buffer.byteLength(diff, 'utf8') > maxBytes) {
    diff = `${diff.slice(0, maxBytes)}\n\n... [DIFF TRUNCATED AT ${maxBytes} CHARS; USE git diff FOR FULL OUTPUT]`;
  }

  return { diff, stat, untrackedFiles };
}

export function listGitWorktrees(repoRoot: string): Array<{ path: string; branch: string; head: string }> {
  try {
    const raw = runGit(repoRoot, ['worktree', 'list', '--porcelain']);
    const blocks = raw.split(/\r?\n\r?\n/).filter(Boolean);
    return blocks.map((block) => {
      const lines = block.split(/\r?\n/);
      const wtLine = lines.find((l) => l.startsWith('worktree ')) || '';
      const headLine = lines.find((l) => l.startsWith('HEAD ')) || '';
      const branchLine = lines.find((l) => l.startsWith('branch ')) || '';
      return {
        path: wtLine.replace(/^worktree /, '').replaceAll('\\', '/'),
        head: headLine.replace(/^HEAD /, '').slice(0, 12),
        branch: branchLine.replace(/^branch refs\/heads\//, '') || '(detached)',
      };
    });
  } catch {
    return [];
  }
}
