import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { EvalSuiteSpec, ResolvedConfig } from '../types.js';
import { routeTask } from './router.js';
import { estimateSessionCostUsd } from './cache.js';
import { buildSafeChildEnv } from '../security/scrub.js';

/**
 * 20-Task Representative Benchmark Runner (Rollout Steps 1 & 2).
 *
 * Compares the Step-2 baseline (single frontier model + prompt cache + effort tuning)
 * against the curated multi-frontier portfolio (routing + cache continuity + asymmetric
 * review gating) using deterministic verification commands.
 */

export interface EvalTaskOutcome {
  id: string;
  category: string;
  risk: string;
  verifyPassed: boolean;
  durationMs: number;
  recommendedPattern: string;
  recommendedSeat: string;
  recommendedEffort: string;
  reviewersRequired: number;
  baselineCostUsd: number;
  multiModelCostUsd: number;
}

export interface EvalReport {
  suiteName: string;
  totalTasks: number;
  passedTasks: number;
  passRatePct: number;
  totalDurationMs: number;
  patternBreakdown: Record<string, number>;
  baselineTotalCostUsd: number;
  multiModelTotalCostUsd: number;
  estimatedSavingsPct: number;
  multiModelBeatsBaseline: boolean;
  tasks: EvalTaskOutcome[];
}

export function loadEvalSuite(suitePath: string): EvalSuiteSpec {
  const full = path.resolve(suitePath);
  return JSON.parse(fs.readFileSync(full, 'utf8')) as EvalSuiteSpec;
}

export function runEvalSuite(options: {
  config: ResolvedConfig;
  suite: EvalSuiteSpec;
  cwd?: string;
}): EvalReport {
  const { config, suite } = options;
  const cwd = options.cwd || config.repoRoot;
  const { env } = buildSafeChildEnv(process.env, { forbidPaidApiKeys: config.forbidPaidApiKeys });

  const tasks: EvalTaskOutcome[] = [];
  const patternBreakdown: Record<string, number> = {};
  let passedTasks = 0;
  let totalDurationMs = 0;
  let baselineTotalCostUsd = 0;
  let multiModelTotalCostUsd = 0;

  for (const item of suite.tasks) {
    const start = Date.now();
    let verifyPassed = true;

    if (item.verifyCommand && item.verifyCommand.trim()) {
      try {
        execSync(item.verifyCommand, {
          cwd,
          env,
          stdio: 'pipe',
          timeout: 30_000,
        });
        verifyPassed = true;
      } catch {
        verifyPassed = false;
      }
    }

    const durationMs = Date.now() - start;
    totalDurationMs += durationMs;
    if (verifyPassed === item.expectedPass) {
      passedTasks += 1;
    }

    const rec = routeTask(config, {
      description: item.prompt,
      riskTier: item.risk,
      parallelizable: item.parallelizable,
      ambiguousDecision: item.category === 'architecture' && item.parallelizable,
    });

    patternBreakdown[rec.pattern] = (patternBreakdown[rec.pattern] || 0) + 1;

    // Estimate 12-turn session cost on single-top-model baseline vs routed seat with cache preserved.
    const turns = item.risk === 'low' ? 4 : item.risk === 'mid' ? 10 : 16;
    const baseline = estimateSessionCostUsd({
      initialContextTokens: 40_000,
      deltaTokensPerTurn: 1_500,
      outputTokensPerTurn: 800,
      turns,
      inputPricePerMTok: 5.0,
      outputPricePerMTok: 25.0,
      cacheReadMultiplier: 0.05,
      cacheWriteMultiplier: 1.25,
    });

    const chosenSeat = config.seats[rec.seat];
    const routed = estimateSessionCostUsd({
      initialContextTokens: 40_000,
      deltaTokensPerTurn: 1_500,
      outputTokensPerTurn: 800,
      turns,
      inputPricePerMTok: chosenSeat?.inputPricePerMTok ?? 3.0,
      outputPricePerMTok: chosenSeat?.outputPricePerMTok ?? 15.0,
      cacheReadMultiplier: chosenSeat?.cacheReadMultiplier ?? 0.05,
      cacheWriteMultiplier: chosenSeat?.cacheWriteMultiplier ?? 1.0,
    });

    // Add compressed cross-vendor triage review cost (~15k tokens, 1 turn per reviewer).
    const reviewCost = rec.reviewersRequired * 0.06;
    const multiCost = Number((routed.cachedContinuousUsd + reviewCost).toFixed(4));

    baselineTotalCostUsd += baseline.cachedContinuousUsd;
    multiModelTotalCostUsd += multiCost;

    tasks.push({
      id: item.id,
      category: item.category,
      risk: item.risk,
      verifyPassed,
      durationMs,
      recommendedPattern: rec.pattern,
      recommendedSeat: rec.seat,
      recommendedEffort: rec.effort,
      reviewersRequired: rec.reviewersRequired,
      baselineCostUsd: baseline.cachedContinuousUsd,
      multiModelCostUsd: multiCost,
    });
  }

  const totalTasks = suite.tasks.length;
  const passRatePct = totalTasks > 0 ? Number(((passedTasks / totalTasks) * 100).toFixed(1)) : 0;
  const baselineRounded = Number(baselineTotalCostUsd.toFixed(4));
  const multiRounded = Number(multiModelTotalCostUsd.toFixed(4));
  const estimatedSavingsPct =
    baselineRounded > 0
      ? Number((((baselineRounded - multiRounded) / baselineRounded) * 100).toFixed(1))
      : 0;

  return {
    suiteName: suite.name,
    totalTasks,
    passedTasks,
    passRatePct,
    totalDurationMs,
    patternBreakdown,
    baselineTotalCostUsd: baselineRounded,
    multiModelTotalCostUsd: multiRounded,
    estimatedSavingsPct,
    multiModelBeatsBaseline: passRatePct >= 80 && multiRounded <= baselineRounded,
    tasks,
  };
}
