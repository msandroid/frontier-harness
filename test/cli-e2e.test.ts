import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  PACKAGE_ROOT,
  loadApprovals,
  loadTaskState,
  readTelemetry,
  runCli,
  runGit,
} from '../src/index.js';

function makeGitSandbox(): { repo: string; wtRoot: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-cli-e2e-'));
  const repo = path.join(base, 'sample-repo');
  const wtRoot = path.join(base, 'sample-repo-worktrees');
  fs.mkdirSync(repo, { recursive: true });
  runGit(repo, ['init', '-b', 'main']);
  runGit(repo, ['config', 'user.name', 'msandroid']);
  runGit(repo, ['config', 'user.email', 'msandroid@users.noreply.github.com']);
  fs.writeFileSync(path.join(repo, 'index.js'), 'export const value = 1;\n', 'utf8');
  runGit(repo, ['add', '.']);
  runGit(repo, ['commit', '-m', 'chore: initial commit']);
  return { repo, wtRoot };
}

test('Full CLI lifecycle: init, cache-lint, research, worktree WIP cap, verify fail/pass, review escalate/approve, council, poll, eval, stats, and pure ja locale', async () => {
  const { repo, wtRoot } = makeGitSandbox();
  const baseDir = path.dirname(repo);

  try {
    // 1. Init repository + templates
    assert.equal(await runCli(['init', '--repo', repo, '--json']), 0);
    assert.ok(fs.existsSync(path.join(repo, '.frontier-harness.json')));
    assert.ok(fs.existsSync(path.join(repo, 'AGENTS.md')));
    assert.ok(fs.existsSync(path.join(repo, '.agents', 'skills', 'frontier-harness', 'SKILL.md')));

    // 2. Cache lint passes on fresh static AGENTS.md
    assert.equal(await runCli(['cache-lint', '--repo', repo, '--json']), 0);

    // 3. Create task + run parallel read-only research via mock adapter
    assert.equal(
      await runCli(['new', 'FEAT-1', '--repo', repo, '--title', 'Add RBAC guard', '--tier', 'high', '--json']),
      0
    );
    assert.equal(
      await runCli([
        'research',
        'FEAT-1',
        '--repo',
        repo,
        '--objective',
        'Map auth entry points',
        '--scopes',
        'src,test',
        '--adapter',
        'mock',
        '--json',
      ]),
      0
    );

    // 4. Execute in isolated git worktree
    assert.equal(await runCli(['run', 'FEAT-1', '--repo', repo, '--adapter', 'mock', '--json']), 0);
    const wt1 = path.join(wtRoot, 'harness-FEAT-1');
    assert.ok(fs.existsSync(wt1), 'Isolated git worktree must be created');

    // Enforce WIP limit (code: 2 -> 3rd concurrent code task must fail!)
    assert.equal(await runCli(['new', 'FEAT-2', '--repo', repo, '--title', 'Second task', '--json']), 0);
    assert.equal(await runCli(['new', 'FEAT-3', '--repo', repo, '--title', 'Third task', '--json']), 0);
    assert.equal(await runCli(['run', 'FEAT-3', '--repo', repo, '--adapter', 'mock', '--json']), 1);

    // 5. Verify failure triggers SCH activeEvidenceIds, then verify pass clears it
    assert.equal(
      await runCli(['verify', 'FEAT-1', '--repo', repo, '--cmd', 'node -e "process.exit(1)"', '--json']),
      1
    );
    const failedState = loadTaskState(repo, 'FEAT-1');
    assert.equal(failedState.status, 'verify_failed');
    assert.equal(failedState.activeEvidenceIds.length, 1);

    // Review must refuse unverified task!
    assert.equal(await runCli(['review', 'FEAT-1', '--repo', repo, '--adapter', 'mock', '--json']), 1);

    // Now pass deterministic verify
    assert.equal(
      await runCli(['verify', 'FEAT-1', '--repo', repo, '--cmd', 'node -e "process.exit(0)"', '--json']),
      0
    );
    const verifiedState = loadTaskState(repo, 'FEAT-1');
    assert.equal(verifiedState.status, 'verified');
    assert.equal(verifiedState.activeEvidenceIds.length, 0);

    // 6. Cross-vendor review with findings triggers reject round, and 3rd reject escalates to HITL
    for (let r = 1; r <= 3; r++) {
      assert.equal(
        await runCli([
          'review',
          'FEAT-1',
          '--repo',
          repo,
          '--adapter',
          'mock',
          '--skip-verify-check',
          '--hint',
          'FORCE_REVIEW_FINDING',
          '--json',
        ]),
        1
      );
    }
    const escalated = loadTaskState(repo, 'FEAT-1');
    assert.equal(escalated.status, 'escalated_human');
    assert.ok(loadApprovals(repo).some((a) => a.action === 'max-reject-escalation'));

    // Re-verify & pass cross-vendor review -> queues pr-merge HITL gate -> approve it
    assert.equal(
      await runCli(['verify', 'FEAT-1', '--repo', repo, '--cmd', 'node -e "process.exit(0)"', '--json']),
      0
    );
    assert.equal(await runCli(['review', 'FEAT-1', '--repo', repo, '--adapter', 'mock', '--json']), 0);
    const mergeGate = loadApprovals(repo).find((a) => a.action === 'pr-merge');
    assert.ok(mergeGate);
    assert.equal(
      await runCli(['approve', 'accept', mergeGate.id, '--repo', repo, '--by', 'msandroid', '--json']),
      0
    );
    assert.equal(loadTaskState(repo, 'FEAT-1').status, 'approved');

    // 7. Model Council, PoLL, 20-task Eval, Telemetry stats, Profiles, Doctor
    assert.equal(
      await runCli([
        'council',
        '--repo',
        repo,
        '--question',
        'Outbox vs Event Sourcing',
        '--adapter',
        'mock',
        '--json',
      ]),
      0
    );
    assert.equal(
      await runCli([
        'poll',
        '--repo',
        repo,
        '--rubric',
        'Check safety',
        '--text',
        'Clean spec artifact',
        '--adapter',
        'mock',
        '--json',
      ]),
      0
    );
    assert.equal(await runCli(['eval', '--repo', repo, '--json']), 0);
    assert.equal(await runCli(['stats', '--repo', repo, '--last', '20', '--json']), 0);
    assert.ok(readTelemetry(repo).length >= 5);
    assert.equal(await runCli(['profiles', '--repo', repo, '--json']), 0);
    assert.equal(await runCli(['doctor', '--repo', repo, '--json']), 0);

    // 8. Execute built binary via Node subprocess in pure Japanese mode (--lang ja)
    const binPath = path.join(PACKAGE_ROOT, 'bin', 'frontier-harness.mjs');
    const jaHelp = execFileSync(process.execPath, [binPath, 'help', '--lang', 'ja'], {
      encoding: 'utf8',
    });
    assert.ok(jaHelp.includes('利用可能なサブコマンド'));
    assert.ok(!/\[(INFO|OK|WARN|ERROR)\]/.test(jaHelp));
  } finally {
    // Clean up git worktrees before removing sandbox directory on Windows.
    try {
      runGit(repo, ['worktree', 'remove', '--force', path.join(wtRoot, 'harness-FEAT-1')]);
    } catch {
      // ignore
    }
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});
