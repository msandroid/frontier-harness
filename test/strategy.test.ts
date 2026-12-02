import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  canonicalJson,
  estimateSessionCostUsd,
  evaluateAsymmetricReviewMode,
  lintPromptCache,
  loadRepoConfig,
  mergeResearchOutputs,
  planResearchWorkers,
  routeTask,
  saveTaskState,
  selectCrossVendorReviewers,
  synthesizeCouncil,
  synthesizePoll,
} from '../src/index.js';

test('Pattern C/E router scales effort first, then cascades tier, and respects quota thresholds', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-router-test-'));
  try {
    const config = loadRepoConfig(repo);

    const low = routeTask(config, { description: 'Fix typo in README' });
    assert.equal(low.riskTier, 'low');
    assert.equal(low.pattern, 'pattern_e_single_effort');
    assert.equal(low.reviewersRequired, 0);

    const fail1 = routeTask(config, {
      description: 'Add retry wrapper',
      riskTier: 'mid',
      failedAttempts: 1,
    });
    assert.equal(fail1.escalated, true);
    assert.equal(fail1.effort, 'high');
    assert.equal(fail1.routingTier, 'tier2');

    const fail2 = routeTask(config, {
      description: 'Add retry wrapper',
      riskTier: 'mid',
      failedAttempts: 2,
    });
    assert.equal(fail2.routingTier, 'tier3');

    const research = routeTask(config, {
      description: 'Audit all auth call sites',
      parallelizable: true,
    });
    assert.equal(research.pattern, 'pattern_b_orchestrator_worker');

    const council = routeTask(config, {
      description: 'Architecture trade-off between outbox and event sourcing',
      riskTier: 'high',
      ambiguousDecision: true,
    });
    assert.equal(council.pattern, 'pattern_d_model_council');

    const economy = routeTask(config, {
      description: 'Architecture schema migration',
      riskTier: 'high',
      primaryQuotaPct: 85,
    });
    assert.equal(economy.quotaMode, 'economy');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('Pattern D asymmetric review, quota reviewer switch, Model Council, and PoLL', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-review-test-'));
  try {
    const config = loadRepoConfig(repo);

    // Lower-capability reviewer vs architect MUST be triage_only (never blind overwrite).
    const asym = evaluateAsymmetricReviewMode(config, 'architect', 'reviewer-openai');
    assert.equal(asym.mode, 'triage_only');
    assert.equal(asym.crossVendor, true);

    // Higher-capability reviewer vs editor-fast is forward_override_eligible.
    const fwd = evaluateAsymmetricReviewMode(config, 'editor-fast', 'reviewer-anthropic');
    assert.equal(fwd.mode, 'forward_override_eligible');

    // Low tier -> 0 reviewers; Mid -> 1 cross-vendor; High -> 2 distinct vendors.
    assert.equal(
      selectCrossVendorReviewers({ config, authorSeatName: 'editor', riskTier: 'low', quotaMode: 'normal' }).length,
      0
    );
    const midNormal = selectCrossVendorReviewers({
      config,
      authorSeatName: 'editor',
      riskTier: 'mid',
      quotaMode: 'normal',
    });
    assert.equal(midNormal.length, 1);
    assert.equal(midNormal[0]?.reviewerSeat, 'reviewer-anthropic');

    // In economy mode (>=80% Anthropic quota), Google editor reviews shift to OpenAI (preserving cross-vendor!).
    const midEconomy = selectCrossVendorReviewers({
      config,
      authorSeatName: 'editor',
      riskTier: 'mid',
      quotaMode: 'economy',
    });
    assert.equal(midEconomy.length, 1);
    assert.equal(midEconomy[0]?.reviewerSeat, 'reviewer-openai');
    assert.equal(midEconomy[0]?.crossVendor, true);

    const high = selectCrossVendorReviewers({
      config,
      authorSeatName: 'editor',
      riskTier: 'high',
      quotaMode: 'normal',
    });
    assert.equal(high.length, 2);
    const vendors = new Set(high.map((d) => config.seats[d.reviewerSeat]?.vendor));
    assert.equal(vendors.size, 2);

    // Model Council 3-bucket synthesis.
    const council = synthesizeCouncil('Event sourcing vs Outbox', [
      {
        seat: 'reviewer-anthropic',
        vendor: 'anthropic',
        model: 'claude-opus-5-5',
        position: 'Use outbox',
        confidence: 0.9,
        key_claims: [
          { topic: 'versioning', stance: 'support', rationale: 'Needed for rollout.' },
          { topic: 'full-es', stance: 'oppose', rationale: 'Too heavy.' },
        ],
        risks: ['Replay lag'],
        recommendation: 'Transactional outbox',
      },
      {
        seat: 'reviewer-google',
        vendor: 'google',
        model: 'gemini-4-neon-high',
        position: 'Use ES',
        confidence: 0.8,
        key_claims: [
          { topic: 'versioning', stance: 'support', rationale: 'Safe upgrades.' },
          { topic: 'full-es', stance: 'support', rationale: 'Complete audit.' },
          { topic: 'cold-storage', stance: 'conditional', rationale: 'Needs compaction.' },
        ],
        risks: ['Storage growth'],
        recommendation: 'Append-only log',
      },
    ]);
    assert.equal(council.consensus.length, 1);
    assert.equal(council.divergence.length, 1);
    assert.equal(council.minorityInsights.length, 1);

    // PoLL bias warning check.
    const singleVendorPoll = synthesizePoll([
      { seat: 'a', vendor: 'anthropic', pass: true, overall_score: 8, criteria: [], rationale: 'ok' },
      { seat: 'b', vendor: 'anthropic', pass: true, overall_score: 9, criteria: [], rationale: 'ok' },
    ]);
    assert.ok(singleVendorPoll.biasWarning !== null);

    const multiVendorPoll = synthesizePoll([
      { seat: 'a', vendor: 'anthropic', pass: true, overall_score: 8, criteria: [], rationale: 'ok' },
      { seat: 'b', vendor: 'google', pass: true, overall_score: 7.5, criteria: [], rationale: 'ok' },
      { seat: 'c', vendor: 'openai', pass: false, overall_score: 6.5, criteria: [], rationale: 'gap' },
    ]);
    assert.equal(multiVendorPoll.biasWarning, null);
    assert.equal(multiVendorPoll.passed, true);
    assert.equal(multiVendorPoll.medianScore, 7.5);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('Pattern B research worker planner deduplicates scopes and merges citations', () => {
  const plans = planResearchWorkers({
    objective: 'Map auth middleware',
    scopes: ['src/auth', 'src/auth', 'src/routes'],
    complexity: 'comparative',
  });
  assert.equal(plans.length, 2);
  assert.equal(plans[0]?.readOnly, true);
  assert.equal(plans[0]?.maxToolCalls, 12);

  const merged = mergeResearchOutputs([
    {
      worker_id: 'W-01',
      scope: 'src/auth',
      summary: 'Found guard',
      citations: [{ file: 'src/auth/guard.ts', line: 10, observation: 'Checks JWT' }],
      risks: ['Missing audience check'],
      recommended_checks: ['npm test'],
    },
    {
      worker_id: 'W-02',
      scope: 'src/routes',
      summary: 'Checked routes',
      citations: [{ file: 'src/auth/guard.ts', line: 10, observation: 'Checks JWT' }],
      risks: ['Missing audience check'],
      recommended_checks: ['npm test'],
    },
  ]);
  assert.equal(merged.citations.length, 1);
  assert.equal(merged.risks.length, 1);
});

test('Prompt cache linter detects volatile prefixes, mid-session switches, and quantifies cache economics', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-cache-test-'));
  try {
    fs.writeFileSync(
      path.join(repo, 'AGENTS.md'),
      '# Rules\nGenerated: 2026-12-03T01:02:03Z\nSession: 550e8400-e29b-41d4-a716-446655440000\n',
      'utf8'
    );
    saveTaskState(repo, 'T-CACHE', {}, 'Started model=claude-opus-5-5');
    saveTaskState(repo, 'T-CACHE', {}, 'Switched model=claude-sonnet-5-5');

    const config = loadRepoConfig(repo);
    const report = lintPromptCache(config);
    assert.equal(report.ok, false);
    assert.ok(report.issues.some((i) => i.code === 'DYNAMIC_TIMESTAMP_IN_PREFIX'));
    assert.ok(report.issues.some((i) => i.code === 'DYNAMIC_UUID_IN_PREFIX'));
    assert.ok(report.issues.some((i) => i.code === 'MID_SESSION_MODEL_SWITCH'));

    assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }, 0), '{"a":{"c":3,"d":2},"b":1}');

    const economics = estimateSessionCostUsd({
      initialContextTokens: 50_000,
      deltaTokensPerTurn: 2_000,
      outputTokensPerTurn: 1_000,
      turns: 20,
      inputPricePerMTok: 5.0,
      outputPricePerMTok: 25.0,
      cacheReadMultiplier: 0.05,
      cacheWriteMultiplier: 1.25,
      midSessionSwitches: 4,
    });
    assert.ok(economics.savingsPct >= 70);
    assert.ok(economics.switchPenaltyMultiplier >= 1.8);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
