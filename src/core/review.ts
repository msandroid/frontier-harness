import type {
  AsymmetricReviewDecision,
  CouncilOpinion,
  CouncilSynthesis,
  PollSynthesis,
  PollVote,
  QuotaMode,
  ResolvedConfig,
  ReviewFinding,
  ReviewResult,
  RiskTier,
} from '../types.js';
import { applyQuotaSeatOverride } from './router.js';

/**
 * Pattern D: Asymmetric Cross-Model Review, Model Council, and PoLL.
 *
 * Scientific rules encoded directly into code:
 *   1. Asymmetric Review Guard: Never allow a weaker reviewer to blindly overwrite
 *      a stronger author's code. Default mode is ALWAYS read-only triage findings
 *      JSON, adopted via deterministic tests or orchestrator/human judgment.
 *   2. No P2P Sycophantic Debate: Reviewers inspect in strictly independent
 *      contexts (no peer replies visible to one another) to prevent Disagreement
 *      Collapse.
 *   3. Model Council: Synthesizes independent opinions into 3 buckets:
 *      Consensus / Divergence / Minority Insights.
 *   4. PoLL: Diverse multi-vendor lightweight evaluator panel with median/majority
 *      aggregation to neutralize self-preference bias.
 */

export function evaluateAsymmetricReviewMode(
  config: ResolvedConfig,
  authorSeatName: string,
  reviewerSeatName: string
): AsymmetricReviewDecision {
  const author = config.seats[authorSeatName];
  const reviewer = config.seats[reviewerSeatName];
  if (!author || !reviewer) {
    return {
      reviewerSeat: reviewerSeatName,
      authorSeat: authorSeatName,
      mode: 'triage_only',
      crossVendor: false,
      reason: 'Missing seat metadata; defaulting safely to read-only triage mode.',
    };
  }

  const crossVendor = author.vendor !== reviewer.vendor;
  if (reviewer.capabilityRank > author.capabilityRank) {
    return {
      reviewerSeat: reviewerSeatName,
      authorSeat: authorSeatName,
      mode: 'forward_override_eligible',
      crossVendor,
      reason: `Reviewer (${reviewer.capabilityRank}) outranks author (${author.capabilityRank}); forward review eligible, still executed read-only by harness policy.`,
    };
  }

  return {
    reviewerSeat: reviewerSeatName,
    authorSeat: authorSeatName,
    mode: 'triage_only',
    crossVendor,
    reason: `Reviewer (${reviewer.capabilityRank}) does not outrank author (${author.capabilityRank}); strictly triage-only findings JSON (no blind overwrite).`,
  };
}

export function selectCrossVendorReviewers(options: {
  config: ResolvedConfig;
  authorSeatName: string;
  riskTier: RiskTier;
  quotaMode: QuotaMode;
}): AsymmetricReviewDecision[] {
  const { config, authorSeatName, riskTier, quotaMode } = options;
  if (riskTier === 'low') return [];

  const requiredCount = riskTier === 'high' ? 2 : 1;
  const author = config.seats[authorSeatName];
  const authorVendor = author?.vendor || '';

  // Prefer explicit read-only `reviewer*` seats so high-cost `architect-hard` seats
  // are never accidentally burned on routine code reviews; fall back to read-only tier3
  // seats only when a profile defines no explicit reviewer seats.
  const explicitReviewers = Object.entries(config.seats).filter(
    ([name, s]) => !s.writes && name.startsWith('reviewer')
  );
  const rawPool =
    explicitReviewers.length > 0
      ? explicitReviewers
      : Object.entries(config.seats).filter(([, s]) => !s.writes && s.tier === 'tier3');

  const allReadOnlyReviewers = rawPool.map(([name]) =>
    applyQuotaSeatOverride(config, name, quotaMode)
  );

  const uniqueCandidates = Array.from(new Set(allReadOnlyReviewers)).filter((name) => {
    const seat = config.seats[name];
    return Boolean(seat && !seat.writes && name !== authorSeatName);
  });

  // Sort: different vendor first, then higher capabilityRank.
  uniqueCandidates.sort((a, b) => {
    const sa = config.seats[a]!;
    const sb = config.seats[b]!;
    const aCross = sa.vendor !== authorVendor ? 1 : 0;
    const bCross = sb.vendor !== authorVendor ? 1 : 0;
    if (aCross !== bCross) return bCross - aCross;
    return sb.capabilityRank - sa.capabilityRank;
  });

  const chosen: string[] = [];
  const usedVendors = new Set<string>();

  // First pass: strictly pick distinct vendors different from author.
  for (const name of uniqueCandidates) {
    if (chosen.length >= requiredCount) break;
    const vendor = config.seats[name]!.vendor;
    if (vendor === authorVendor) continue;
    if (usedVendors.has(vendor)) continue;
    chosen.push(name);
    usedVendors.add(vendor);
  }

  // Second pass (only if profile has fewer vendors than requiredCount): pick next distinct seat.
  for (const name of uniqueCandidates) {
    if (chosen.length >= requiredCount) break;
    if (!chosen.includes(name)) {
      chosen.push(name);
    }
  }

  return chosen.map((reviewerSeat) =>
    evaluateAsymmetricReviewMode(config, authorSeatName, reviewerSeat)
  );
}

export function mergeReviewResults(results: Array<{ seat: string; result: ReviewResult }>): {
  verdict: ReviewResult['verdict'];
  findings: Array<ReviewFinding & { reviewer: string }>;
  summary: string;
} {
  const combined: Array<ReviewFinding & { reviewer: string }> = [];
  const seenKey = new Set<string>();
  let needsHuman = false;
  let requestChanges = false;

  for (const { seat, result } of results) {
    if (result.verdict === 'needs_human') needsHuman = true;
    if (result.verdict === 'request_changes') requestChanges = true;

    for (const f of result.findings || []) {
      const dedupeKey = `${f.file}:${f.line}:${f.category}:${f.title.toLowerCase().trim()}`;
      if (seenKey.has(dedupeKey)) continue;
      seenKey.add(dedupeKey);
      combined.push({ ...f, reviewer: seat });
    }
  }

  const severityOrder: Record<ReviewFinding['severity'], number> = {
    critical: 0,
    high: 1,
    medium: 2,
    low: 3,
  };
  combined.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

  const hasBlocking = combined.some((f) => f.severity === 'critical' || f.severity === 'high');
  const verdict: ReviewResult['verdict'] = needsHuman
    ? 'needs_human'
    : requestChanges || hasBlocking
      ? 'request_changes'
      : 'approve';

  const summary =
    results.map((r) => `[${r.seat}] ${r.result.summary}`).join(' | ') ||
    'No review summaries returned.';

  return { verdict, findings: combined, summary };
}

export function synthesizeCouncil(
  question: string,
  opinions: Array<CouncilOpinion & { model: string }>
): CouncilSynthesis {
  const topicMap = new Map<
    string,
    Array<{ seat: string; stance: string; rationale: string }>
  >();

  for (const op of opinions) {
    for (const claim of op.key_claims || []) {
      const normalized = claim.topic.trim().toLowerCase();
      if (!normalized) continue;
      const list = topicMap.get(normalized) || [];
      list.push({ seat: op.seat, stance: claim.stance, rationale: claim.rationale });
      topicMap.set(normalized, list);
    }
  }

  const consensus: CouncilSynthesis['consensus'] = [];
  const divergence: CouncilSynthesis['divergence'] = [];
  const minorityInsights: CouncilSynthesis['minorityInsights'] = [];

  for (const [topic, entries] of topicMap.entries()) {
    if (entries.length === 1) {
      const only = entries[0]!;
      minorityInsights.push({
        topic,
        seat: only.seat,
        stance: only.stance,
        rationale: only.rationale,
      });
      continue;
    }

    const byStance: Record<string, string[]> = {};
    for (const e of entries) {
      byStance[e.stance] = [...(byStance[e.stance] || []), e.seat];
    }

    const uniqueStances = Object.keys(byStance);
    if (uniqueStances.length === 1) {
      const stance = uniqueStances[0]!;
      consensus.push({
        topic,
        stance,
        supporters: byStance[stance] || [],
      });
    } else {
      divergence.push({
        topic,
        stances: byStance,
      });
    }
  }

  const combinedRisks = Array.from(
    new Set(opinions.flatMap((o) => o.risks || []).map((r) => r.trim()).filter(Boolean))
  );

  return {
    question,
    participants: opinions.map((o) => ({ seat: o.seat, vendor: o.vendor, model: o.model })),
    consensus,
    divergence,
    minorityInsights,
    combinedRisks,
    costWarning:
      'Model Council executes parallel frontier seats (~3x cost). Reserve for ambiguous architectural or strategic decisions.',
  };
}

export function synthesizePoll(votes: PollVote[], passThreshold = 7.0): PollSynthesis {
  const totalVotes = votes.length;
  const passVotes = votes.filter((v) => v.pass).length;
  const scores = votes.map((v) => v.overall_score).sort((a, b) => a - b);

  let medianScore = 0;
  if (scores.length > 0) {
    const mid = Math.floor(scores.length / 2);
    medianScore =
      scores.length % 2 === 0
        ? Number((((scores[mid - 1] ?? 0) + (scores[mid] ?? 0)) / 2).toFixed(2))
        : Number((scores[mid] ?? 0).toFixed(2));
  }

  const meanScore =
    scores.length > 0
      ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2))
      : 0;

  const vendorCount = new Set(votes.map((v) => v.vendor)).size;
  const majorityPassed = totalVotes > 0 && passVotes > totalVotes / 2;
  const passed = majorityPassed && medianScore >= passThreshold;

  return {
    passed,
    passVotes,
    totalVotes,
    medianScore,
    meanScore,
    vendorCount,
    biasWarning:
      vendorCount < 2
        ? 'Panel contains fewer than 2 distinct model vendors; self-preference bias is not mitigated.'
        : null,
    votes,
  };
}
