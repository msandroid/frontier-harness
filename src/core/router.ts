import type {
  EffortLevel,
  QuotaMode,
  ResolvedConfig,
  RiskTier,
  RoutingTier,
} from '../types.js';

/**
 * Pattern C (3-Tier Hierarchical Routing) + Pattern E (Test-Time Scaling Effort Control)
 * + Quota Resilience State Machine.
 */

export interface RouteRequest {
  description: string;
  riskTier?: RiskTier;
  parallelizable?: boolean;
  ambiguousDecision?: boolean;
  failedAttempts?: number;
  primaryQuotaPct?: number;
}

export interface RouteRecommendation {
  pattern:
    | 'pattern_e_single_effort'
    | 'pattern_a_architect_editor'
    | 'pattern_b_orchestrator_worker'
    | 'pattern_c_tiered_route'
    | 'pattern_d_model_council';
  riskTier: RiskTier;
  routingTier: RoutingTier;
  seat: string;
  vendor: string;
  model: string;
  effort: EffortLevel;
  quotaMode: QuotaMode;
  escalated: boolean;
  reviewersRequired: number;
  rationale: string;
}

export function resolveQuotaMode(config: ResolvedConfig, primaryQuotaPct = 0): QuotaMode {
  const qp = config.profileData.quotaPolicy;
  if (primaryQuotaPct >= qp.fallbackThresholdPct) return 'fallback';
  if (primaryQuotaPct >= qp.economyThresholdPct) return 'economy';
  return 'normal';
}

export function applyQuotaSeatOverride(
  config: ResolvedConfig,
  seatName: string,
  quotaMode: QuotaMode
): string {
  const qp = config.profileData.quotaPolicy;
  if (quotaMode === 'fallback' && qp.fallbackOverrides[seatName]) {
    const candidate = qp.fallbackOverrides[seatName];
    if (candidate && config.seats[candidate]) return candidate;
  }
  if (quotaMode === 'economy' && qp.economyOverrides[seatName]) {
    const candidate = qp.economyOverrides[seatName];
    if (candidate && config.seats[candidate]) return candidate;
  }
  return seatName;
}

const HIGH_RISK_KEYWORDS =
  /\b(architecture|migration|schema|security|auth|rbac|payment|concurrency|race|lock|release|protocol|breaking)\b|設計|移行|認証|権限|決済|競合|出荷/i;
const RESEARCH_KEYWORDS =
  /\b(audit|investigate|compare|survey|explore|search|map|inventory|analyze all)\b|調査|棚卸し|比較|探索|一覧/i;
const LOW_RISK_KEYWORDS =
  /\b(typo|readme|docs|comment|rename|constant|copy|label|format|lint)\b|誤字|文書|定数|文言/i;

export function inferRiskTier(description: string): RiskTier {
  if (HIGH_RISK_KEYWORDS.test(description)) return 'high';
  if (LOW_RISK_KEYWORDS.test(description)) return 'low';
  return 'mid';
}

export function routeTask(config: ResolvedConfig, req: RouteRequest): RouteRecommendation {
  const riskTier = req.riskTier ?? inferRiskTier(req.description);
  const quotaMode = resolveQuotaMode(config, req.primaryQuotaPct ?? 0);
  const failedAttempts = Math.max(0, req.failedAttempts ?? 0);
  const routing = config.profileData.routing;

  // Ambiguous high-stakes architectural/strategic decision -> Pattern D Model Council.
  if (req.ambiguousDecision && riskTier === 'high') {
    const seatName = applyQuotaSeatOverride(config, routing.architect, quotaMode);
    const seat = config.seats[seatName] || Object.values(config.seats)[0]!;
    return {
      pattern: 'pattern_d_model_council',
      riskTier,
      routingTier: 'tier3',
      seat: seatName,
      vendor: seat.vendor,
      model: seat.model,
      effort: 'high',
      quotaMode,
      escalated: false,
      reviewersRequired: 2,
      rationale:
        'Ambiguous high-stakes decision with no single deterministic answer: invoke Model Council for consensus/divergence/minority mapping.',
    };
  }

  // Parallelizable exploration / audit -> Pattern B Centralized Orchestrator-Worker.
  if (req.parallelizable && RESEARCH_KEYWORDS.test(req.description)) {
    const seatName = applyQuotaSeatOverride(config, routing.research, quotaMode);
    const seat = config.seats[seatName] || Object.values(config.seats)[0]!;
    return {
      pattern: 'pattern_b_orchestrator_worker',
      riskTier,
      routingTier: 'tier1',
      seat: seatName,
      vendor: seat.vendor,
      model: seat.model,
      effort: 'medium',
      quotaMode,
      escalated: false,
      reviewersRequired: 0,
      rationale:
        'Decomposable read-only exploration: spawn parallel Orchestrator-Worker researchers with explicit scopes and tool budgets.',
    };
  }

  // Pattern C + Pattern E: Start at lowest sufficient tier/effort and escalate deterministically on failure.
  let routingTier: RoutingTier = riskTier === 'low' ? 'tier1' : riskTier === 'mid' ? 'tier2' : 'tier3';
  let effort: EffortLevel = riskTier === 'low' ? 'low' : riskTier === 'mid' ? 'medium' : 'high';
  let escalated = false;

  if (failedAttempts === 1) {
    // Pattern E: First try raising Test-Time Scaling effort before switching models.
    effort = effort === 'low' ? 'medium' : effort === 'medium' ? 'high' : 'xhigh';
    escalated = true;
  } else if (failedAttempts >= 2) {
    // Pattern C cascade: Escalate tier after effort tuning alone was insufficient.
    routingTier = 'tier3';
    effort = 'high';
    escalated = true;
  }

  const rawSeatName =
    routingTier === 'tier1'
      ? routing.tier1
      : routingTier === 'tier2'
        ? routing.tier2
        : routing.tier3;

  // Ensure write tasks pick a write-capable editor seat instead of a read-only tier1 seat.
  const baseSeat = config.seats[rawSeatName];
  const writeFallback =
    baseSeat && !baseSeat.writes
      ? Object.entries(config.seats).find(([, s]) => s.writes && s.tier === 'tier2')?.[0] ||
        Object.entries(config.seats).find(([, s]) => s.writes)?.[0] ||
        rawSeatName
      : rawSeatName;

  const finalSeatName = applyQuotaSeatOverride(config, writeFallback, quotaMode);
  const finalSeat = config.seats[finalSeatName] || Object.values(config.seats)[0]!;

  const pattern =
    riskTier === 'low'
      ? 'pattern_e_single_effort'
      : riskTier === 'mid'
        ? 'pattern_c_tiered_route'
        : 'pattern_a_architect_editor';

  const reviewersRequired = riskTier === 'low' ? 0 : riskTier === 'mid' ? 1 : 2;

  const rationale =
    riskTier === 'low'
      ? 'Low-risk sequential task: use single seat with low/medium effort and deterministic verification only (Pattern E).'
      : riskTier === 'mid'
        ? 'Standard feature/fix: single-session worktree editor preserving prompt cache + 1 cross-vendor read-only triage review.'
        : 'High-risk core change: decoupled Architect spec + isolated Editor worktree + deterministic verify + 2-vendor independent review.';

  return {
    pattern,
    riskTier,
    routingTier,
    seat: finalSeatName,
    vendor: finalSeat.vendor,
    model: finalSeat.model,
    effort,
    quotaMode,
    escalated,
    reviewersRequired,
    rationale,
  };
}
