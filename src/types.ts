export type Locale = 'en' | 'ja';

export type RiskTier = 'low' | 'mid' | 'high';
export type RoutingTier = 'tier1' | 'tier2' | 'tier3';
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh';
export type QuotaMode = 'normal' | 'economy' | 'fallback';

export type AdapterKind =
  | 'claude'
  | 'agy'
  | 'gemini'
  | 'codex'
  | 'command'
  | 'openai-compat'
  | 'mock';

export type TaskStatus =
  | 'draft'
  | 'researching'
  | 'running'
  | 'implemented'
  | 'verified'
  | 'verify_failed'
  | 'review_passed'
  | 'changes_requested'
  | 'escalated_human'
  | 'awaiting_approval'
  | 'approved'
  | 'merged'
  | 'archived';

export interface EndpointConfig {
  baseUrl: string;
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface CommandAdapterConfig {
  command: string;
  args: string[];
  stdinPrompt?: boolean;
}

export interface SeatConfig {
  vendor: string;
  adapter: AdapterKind;
  model: string;
  effort: EffortLevel;
  tier: RoutingTier;
  capabilityRank: number;
  writes: boolean;
  maxConcurrent: number;
  quotaGroup: string;
  role: string;
  cacheReadMultiplier?: number;
  cacheWriteMultiplier?: number;
  inputPricePerMTok?: number;
  outputPricePerMTok?: number;
  endpoint?: EndpointConfig;
  customCommand?: CommandAdapterConfig;
}

export interface RoutingConfig {
  tier1: string;
  tier2: string;
  tier3: string;
  architect: string;
  research: string;
  boundary?: string;
  council: string[];
  poll: string[];
}

export interface QuotaPolicy {
  economyThresholdPct: number;
  fallbackThresholdPct: number;
  primaryQuotaGroup: string;
  economyOverrides: Record<string, string>;
  fallbackOverrides: Record<string, string>;
}

export interface ModelProfile {
  id: string;
  name: string;
  description: string;
  forbidPaidApiKeys: boolean;
  seats: Record<string, SeatConfig>;
  routing: RoutingConfig;
  quotaPolicy: QuotaPolicy;
}

export interface RepoConfig {
  project: string;
  lang: Locale;
  profile: string;
  baseBranch: string;
  worktreeRoot: string;
  forbidPaidApiKeys: boolean;
  maxRejectRounds: number;
  wipLimit: Record<string, number>;
  staticPrefixFiles: string[];
  verifyCommands: Record<RiskTier, string[]>;
  extraAllowRegex: string[];
  hitlActions: string[];
  seatOverrides?: Record<string, Partial<SeatConfig>>;
}

export interface ResolvedConfig extends RepoConfig {
  repoRoot: string;
  profileData: ModelProfile;
  seats: Record<string, SeatConfig>;
}

export interface EvidenceRecord {
  id: string;
  kind: string;
  file: string;
  sha256: string;
  bytes: number;
  createdAt: string;
  summary: string;
  redactedSecrets: number;
}

export interface StateEvent {
  at: string;
  event: string;
  evidenceId?: string;
}

export interface TaskMetrics {
  startedAt: string;
  verifyAttempts: number;
  firstPassVerify: boolean | null;
  rejectRounds: number;
  reviewFindingsTotal: number;
  reviewFindingsAdopted: number;
  quotaMode: QuotaMode;
  durationSec: number;
  estimatedInputTokens: number;
  estimatedCachedTokens: number;
  estimatedOutputTokens: number;
}

export interface SemanticTaskState {
  id: string;
  title: string;
  repo: string;
  seat: string;
  model: string;
  effort: EffortLevel;
  tier: RiskTier;
  lane: string;
  status: TaskStatus;
  goal: string;
  handoff: string;
  baseBranch?: string;
  branch?: string;
  worktree?: string;
  pid?: number | null;
  constraints: string[];
  hypotheses: string[];
  decisions: string[];
  openIssues: string[];
  activeEvidenceIds: string[];
  evidenceIndex: EvidenceRecord[];
  rounds: number;
  metrics: TaskMetrics;
  history: StateEvent[];
  updatedAt: string;
}

export interface ReviewFinding {
  id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  category: 'correctness' | 'security' | 'performance' | 'architecture' | 'tests' | 'spec_drift';
  file: string;
  line: number;
  title: string;
  evidence: string;
  suggested_fix: string;
}

export interface ReviewResult {
  verdict: 'approve' | 'request_changes' | 'needs_human';
  summary: string;
  findings: ReviewFinding[];
}

export interface AsymmetricReviewDecision {
  reviewerSeat: string;
  authorSeat: string;
  mode: 'triage_only' | 'forward_override_eligible';
  crossVendor: boolean;
  reason: string;
}

export interface CouncilOpinion {
  seat: string;
  vendor: string;
  position: string;
  confidence: number;
  key_claims: Array<{
    topic: string;
    stance: 'support' | 'oppose' | 'conditional';
    rationale: string;
  }>;
  risks: string[];
  recommendation: string;
}

export interface CouncilSynthesis {
  question: string;
  participants: Array<{ seat: string; vendor: string; model: string }>;
  consensus: Array<{ topic: string; stance: string; supporters: string[] }>;
  divergence: Array<{ topic: string; stances: Record<string, string[]> }>;
  minorityInsights: Array<{ topic: string; seat: string; stance: string; rationale: string }>;
  combinedRisks: string[];
  costWarning: string;
}

export interface PollVote {
  seat: string;
  vendor: string;
  pass: boolean;
  overall_score: number;
  criteria: Array<{ name: string; score: number; notes: string }>;
  rationale: string;
}

export interface PollSynthesis {
  passed: boolean;
  passVotes: number;
  totalVotes: number;
  medianScore: number;
  meanScore: number;
  vendorCount: number;
  biasWarning: string | null;
  votes: PollVote[];
}

export interface ResearchWorkerPlan {
  workerId: string;
  scope: string;
  objective: string;
  maxToolCalls: number;
  outputSchemaPath: string;
  readOnly: true;
}

export interface ResearchOutput {
  worker_id: string;
  scope: string;
  summary: string;
  citations: Array<{ file: string; line: number; observation: string }>;
  risks: string[];
  recommended_checks: string[];
}

export interface CacheLintIssue {
  code:
    | 'DYNAMIC_TIMESTAMP_IN_PREFIX'
    | 'DYNAMIC_UUID_IN_PREFIX'
    | 'MISSING_STATIC_PREFIX_FILE'
    | 'UNSORTED_JSON_KEYS'
    | 'MID_SESSION_MODEL_SWITCH';
  severity: 'error' | 'warn';
  location: string;
  detail: string;
}

export interface CacheLintReport {
  ok: boolean;
  prefixHash: string;
  prefixBytes: number;
  estimatedPrefixTokens: number;
  issues: CacheLintIssue[];
}

export interface BoundaryScanResult {
  safe: boolean;
  riskScore: number;
  signals: Array<{ pattern: string; match: string }>;
  wrappedText: string;
  sha256: string;
}

export interface ApprovalItem {
  id: string;
  taskId: string;
  action: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: string;
  decidedAt?: string;
  decidedBy?: string;
  note?: string;
  evidenceIds: string[];
}

export interface TelemetryEntry {
  at: string;
  taskId: string;
  event: string;
  seat: string;
  vendor: string;
  model: string;
  effort: EffortLevel;
  tier: RiskTier;
  quotaMode: QuotaMode;
  passed: boolean;
  durationSec: number;
  rejectRounds: number;
  findingsTotal: number;
  findingsAdopted: number;
  estimatedInputTokens: number;
  estimatedCachedTokens: number;
  estimatedOutputTokens: number;
}

export interface AdapterInvocation {
  seatName: string;
  seat: SeatConfig;
  prompt: string;
  cwd: string;
  repoRoot: string;
  stateDir: string;
  schemaPath?: string;
  readOnly: boolean;
  timeoutMin: number;
  dryRun: boolean;
  forbidPaidApiKeys: boolean;
  allowRules: string[];
  extraEnv?: Record<string, string>;
}

export interface AdapterRunResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  parsedJson: unknown | null;
  commandPreview: string;
  durationSec: number;
  logFile?: string;
  redactedCount: number;
}

export interface EvalTaskSpec {
  id: string;
  category: string;
  risk: RiskTier;
  parallelizable: boolean;
  verifyCommand: string;
  expectedPass: boolean;
  prompt: string;
}

export interface EvalSuiteSpec {
  name: string;
  description: string;
  tasks: EvalTaskSpec[];
}
