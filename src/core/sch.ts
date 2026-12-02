import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  EvidenceRecord,
  ResolvedConfig,
  RiskTier,
  SemanticTaskState,
  TaskMetrics,
} from '../types.js';
import { redactSecrets } from '../security/scrub.js';
import { scanAndWrapUntrustedData } from '../security/boundary.js';

/**
 * Semantic Context Handoff (SCH) Manager.
 *
 * Separates agent context into:
 *   1. Lightweight mutable Semantic State (`.harness/<id>/state.json`)
 *   2. Append-only Evidence Archive (`.harness/<id>/evidence/EV-NNN_<kind>.<ext>`)
 *
 * On normal turns, only the compact state + active provenance IDs are injected.
 * On verify failures or review rejections, ONLY the exact failing evidence items
 * referenced by `activeEvidenceIds` are deterministically re-injected — avoiding
 * both full-transcript Context Rot and naive-summary collapse.
 */

export const CLOSED_STATUSES = new Set(['merged', 'archived']);

export function harnessRoot(repoRoot: string): string {
  return path.join(path.resolve(repoRoot), '.harness');
}

export function taskStateDir(repoRoot: string, taskId: string): string {
  return path.join(harnessRoot(repoRoot), taskId);
}

export function taskEvidenceDir(repoRoot: string, taskId: string): string {
  return path.join(taskStateDir(repoRoot, taskId), 'evidence');
}

export function handoffFilePath(repoRoot: string, taskId: string): string {
  return path.join(path.resolve(repoRoot), 'docs', 'handoff', `${taskId}.md`);
}

function defaultMetrics(): TaskMetrics {
  return {
    startedAt: new Date().toISOString(),
    verifyAttempts: 0,
    firstPassVerify: null,
    rejectRounds: 0,
    reviewFindingsTotal: 0,
    reviewFindingsAdopted: 0,
    quotaMode: 'normal',
    durationSec: 0,
    estimatedInputTokens: 0,
    estimatedCachedTokens: 0,
    estimatedOutputTokens: 0,
  };
}

export function loadTaskState(repoRoot: string, taskId: string): SemanticTaskState {
  const file = path.join(taskStateDir(repoRoot, taskId), 'state.json');
  if (!fs.existsSync(file)) {
    return {
      id: taskId,
      title: '',
      repo: path.resolve(repoRoot).replaceAll('\\', '/'),
      seat: 'editor',
      model: '',
      effort: 'high',
      tier: 'mid',
      lane: 'code',
      status: 'draft',
      goal: '',
      handoff: path.relative(repoRoot, handoffFilePath(repoRoot, taskId)).replaceAll('\\', '/'),
      constraints: [],
      hypotheses: [],
      decisions: [],
      openIssues: [],
      activeEvidenceIds: [],
      evidenceIndex: [],
      rounds: 0,
      metrics: defaultMetrics(),
      history: [],
      updatedAt: new Date().toISOString(),
    };
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as SemanticTaskState;
}

export function saveTaskState(
  repoRoot: string,
  taskId: string,
  patch: Partial<Omit<SemanticTaskState, 'metrics'>> & { metrics?: Partial<TaskMetrics> },
  eventMessage?: string,
  evidenceId?: string
): SemanticTaskState {
  const dir = taskStateDir(repoRoot, taskId);
  fs.mkdirSync(dir, { recursive: true });
  const prev = loadTaskState(repoRoot, taskId);
  const now = new Date().toISOString();

  const next: SemanticTaskState = {
    ...prev,
    ...patch,
    metrics: {
      ...prev.metrics,
      ...(patch.metrics || {}),
    },
    history: eventMessage
      ? [...prev.history, { at: now, event: eventMessage, ...(evidenceId ? { evidenceId } : {}) }]
      : prev.history,
    updatedAt: now,
  };

  fs.writeFileSync(path.join(dir, 'state.json'), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

export function listTaskStates(repoRoot: string): SemanticTaskState[] {
  const root = harnessRoot(repoRoot);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, 'state.json')))
    .map((d) => loadTaskState(repoRoot, d.name))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function appendEvidence(
  repoRoot: string,
  taskId: string,
  kind: string,
  ext: string,
  rawContent: string,
  summary?: string
): EvidenceRecord {
  const dir = taskEvidenceDir(repoRoot, taskId);
  fs.mkdirSync(dir, { recursive: true });

  const existing = fs.readdirSync(dir).filter((f) => /^EV-\d{3}_/.test(f));
  const maxNum = existing.reduce((max, f) => {
    const n = Number(f.slice(3, 6));
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);

  const id = `EV-${String(maxNum + 1).padStart(3, '0')}`;
  const safeKind = kind.replace(/[^A-Za-z0-9_-]/g, '_');
  const safeExt = ext.replace(/[^A-Za-z0-9]/g, '') || 'txt';
  const fileName = `${id}_${safeKind}.${safeExt}`;
  const fullPath = path.join(dir, fileName);

  // Layer 3 security: always redact secrets before persisting evidence.
  const { text: sanitized, count: redactedSecrets } = redactSecrets(rawContent);
  fs.writeFileSync(fullPath, sanitized, 'utf8');

  const sha256 = crypto.createHash('sha256').update(sanitized, 'utf8').digest('hex');
  const bytes = Buffer.byteLength(sanitized, 'utf8');
  const autoSummary =
    summary ||
    sanitized
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 2)
      .join(' | ')
      .slice(0, 180);

  const record: EvidenceRecord = {
    id,
    kind: safeKind,
    file: path.relative(repoRoot, fullPath).replaceAll('\\', '/'),
    sha256,
    bytes,
    createdAt: new Date().toISOString(),
    summary: autoSummary,
    redactedSecrets,
  };

  const state = loadTaskState(repoRoot, taskId);
  saveTaskState(
    repoRoot,
    taskId,
    {
      evidenceIndex: [...state.evidenceIndex, record],
    },
    `Archived evidence ${id} (${safeKind})`,
    id
  );

  return record;
}

export function readEvidenceContent(repoRoot: string, record: EvidenceRecord): string {
  const full = path.resolve(repoRoot, record.file);
  if (!fs.existsSync(full)) return '';
  return fs.readFileSync(full, 'utf8');
}

export interface SchPacketOptions {
  repoRoot: string;
  taskId: string;
  config: ResolvedConfig;
  handoffRelPath: string;
  includeStaticPrefix?: boolean;
  maxEvidenceBytesPerItem?: number;
}

/**
 * Builds a cache-friendly prompt packet:
 *   1. Static Prefix FIRST (exact bytes from staticPrefixFiles — never dynamic timestamps/IDs).
 *   2. Compact Semantic State (goal, constraints, hypotheses, decisions, openIssues).
 *   3. On-demand Raw Evidence ONLY for `activeEvidenceIds` (failures/rejections),
 *      wrapped in untrusted-data boundary delimiters.
 */
export function buildSchPromptPacket(options: SchPacketOptions): {
  staticPrefix: string;
  dynamicSuffix: string;
  fullPrompt: string;
  injectedEvidenceIds: string[];
  estimatedPrefixTokens: number;
  estimatedDynamicTokens: number;
} {
  const { repoRoot, taskId, config, handoffRelPath } = options;
  const maxBytes = options.maxEvidenceBytesPerItem ?? 6000;
  const state = loadTaskState(repoRoot, taskId);

  const staticParts: string[] = [];
  if (options.includeStaticPrefix !== false) {
    for (const rel of config.staticPrefixFiles) {
      const full = path.resolve(repoRoot, rel);
      if (fs.existsSync(full)) {
        staticParts.push(`=== STATIC_PREFIX: ${rel} ===\n${fs.readFileSync(full, 'utf8').trim()}`);
      }
    }
  }
  const staticPrefix = staticParts.join('\n\n');

  const dynamicLines: string[] = [
    '=== SEMANTIC_CONTEXT_HANDOFF (SCH) ===',
    `Task ID: ${state.id}`,
    `Risk Tier: ${state.tier}`,
    `Lane: ${state.lane}`,
    `Status: ${state.status}`,
    `Handoff Spec: ${handoffRelPath}`,
    `Goal: ${state.goal || state.title}`,
  ];

  if (state.constraints.length > 0) {
    dynamicLines.push(`Constraints:\n${state.constraints.map((c) => `- ${c}`).join('\n')}`);
  }
  if (state.hypotheses.length > 0) {
    dynamicLines.push(`Active Hypotheses:\n${state.hypotheses.map((h) => `- ${h}`).join('\n')}`);
  }
  if (state.decisions.length > 0) {
    dynamicLines.push(`Confirmed Decisions:\n${state.decisions.map((d) => `- ${d}`).join('\n')}`);
  }
  if (state.openIssues.length > 0) {
    dynamicLines.push(`Open Issues To Resolve:\n${state.openIssues.map((o) => `- ${o}`).join('\n')}`);
  }

  // Provenance index (compact pointers only — no full raw history!).
  if (state.evidenceIndex.length > 0) {
    dynamicLines.push(
      'Evidence Index (append-only provenance):\n' +
        state.evidenceIndex
          .map((e) => `- ${e.id} [${e.kind}] (${e.bytes}B, sha256:${e.sha256.slice(0, 10)}): ${e.summary}`)
          .join('\n')
    );
  }

  // Deterministic on-demand re-injection ONLY for active (failing/rejected) evidence IDs.
  const injectedEvidenceIds: string[] = [];
  if (state.activeEvidenceIds.length > 0) {
    dynamicLines.push('\n=== ON_DEMAND_REINJECTED_EVIDENCE ===');
    for (const evId of state.activeEvidenceIds) {
      const rec = state.evidenceIndex.find((e) => e.id === evId);
      if (!rec) continue;
      let body = readEvidenceContent(repoRoot, rec);
      if (Buffer.byteLength(body, 'utf8') > maxBytes) {
        body = `${body.slice(0, maxBytes)}\n...[TRUNCATED TO ${maxBytes} CHARS; FULL FILE: ${rec.file}]`;
      }
      const wrapped = scanAndWrapUntrustedData(`${rec.id}:${rec.kind}`, body);
      dynamicLines.push(wrapped.wrappedText);
      injectedEvidenceIds.push(rec.id);
    }
  }

  const dynamicSuffix = dynamicLines.join('\n');
  const fullPrompt = staticPrefix ? `${staticPrefix}\n\n${dynamicSuffix}` : dynamicSuffix;

  return {
    staticPrefix,
    dynamicSuffix,
    fullPrompt,
    injectedEvidenceIds,
    estimatedPrefixTokens: Math.ceil(Buffer.byteLength(staticPrefix, 'utf8') / 4),
    estimatedDynamicTokens: Math.ceil(Buffer.byteLength(dynamicSuffix, 'utf8') / 4),
  };
}

export function createInitialTaskState(
  repoRoot: string,
  params: {
    id: string;
    title: string;
    seat: string;
    model: string;
    effort: SemanticTaskState['effort'];
    tier: RiskTier;
    lane: string;
    handoffRel: string;
    constraints?: string[];
  }
): SemanticTaskState {
  return saveTaskState(
    repoRoot,
    params.id,
    {
      id: params.id,
      title: params.title,
      seat: params.seat,
      model: params.model,
      effort: params.effort,
      tier: params.tier,
      lane: params.lane,
      status: 'draft',
      goal: params.title,
      handoff: params.handoffRel,
      constraints: params.constraints || [],
    },
    `Created task handoff (seat=${params.seat}, tier=${params.tier}, lane=${params.lane})`
  );
}
