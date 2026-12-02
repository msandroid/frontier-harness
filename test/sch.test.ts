import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  appendEvidence,
  buildSchPromptPacket,
  createInitialTaskState,
  loadRepoConfig,
  loadTaskState,
  saveTaskState,
} from '../src/index.js';

function makeTmpRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-sch-test-'));
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Static Conventions\nAlways test cleanly.\n', 'utf8');
  return dir;
}

test('SCH separates mutable state from append-only evidence and redacts secrets', () => {
  const repo = makeTmpRepo();
  try {
    createInitialTaskState(repo, {
      id: 'SCH-01',
      title: 'Verify SCH separation',
      seat: 'editor',
      model: 'gemini-4-neon-high',
      effort: 'high',
      tier: 'mid',
      lane: 'code',
      handoffRel: 'docs/handoff/SCH-01.md',
      constraints: ['Preserve prompt cache'],
    });

    const ev1 = appendEvidence(
      repo,
      'SCH-01',
      'verify_fail',
      'log',
      'AssertionError on line 42\nLeaked token sk-proj-abcdefghijklmnopqrstuvwxyz123456',
      'First verify failure'
    );
    const ev2 = appendEvidence(
      repo,
      'SCH-01',
      'verify_pass',
      'log',
      'All 12 tests passed.\nRAW_ARCHIVE_ONLY_TRACE_LINE_999',
      'Passed 12 tests'
    );

    assert.equal(ev1.id, 'EV-001');
    assert.equal(ev2.id, 'EV-002');
    assert.equal(ev1.redactedSecrets, 1);
    assert.equal(ev1.sha256.length, 64);

    const diskContent = fs.readFileSync(path.join(repo, ev1.file), 'utf8');
    assert.ok(!diskContent.includes('sk-proj-'));
    assert.ok(diskContent.includes('[REDACTED:openai_key]'));

    // Activate ONLY EV-001 to verify selective deterministic on-demand re-injection.
    saveTaskState(repo, 'SCH-01', { activeEvidenceIds: [ev1.id] }, 'Activated failing evidence');
    const config = loadRepoConfig(repo);
    const packet = buildSchPromptPacket({
      repoRoot: repo,
      taskId: 'SCH-01',
      config,
      handoffRelPath: 'docs/handoff/SCH-01.md',
    });

    assert.ok(packet.staticPrefix.includes('Static Conventions'));
    assert.ok(packet.fullPrompt.startsWith('=== STATIC_PREFIX: AGENTS.md ==='));
    assert.deepEqual(packet.injectedEvidenceIds, ['EV-001']);
    assert.ok(packet.dynamicSuffix.includes('AssertionError on line 42'));
    assert.ok(!packet.dynamicSuffix.includes('RAW_ARCHIVE_ONLY_TRACE_LINE_999'));
    assert.ok(packet.dynamicSuffix.includes('EV-002 [verify_pass]'));
    assert.ok(packet.dynamicSuffix.includes('<untrusted_data source="EV-001:verify_fail"'));

    const loaded = loadTaskState(repo, 'SCH-01');
    assert.equal(loaded.evidenceIndex.length, 2);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
