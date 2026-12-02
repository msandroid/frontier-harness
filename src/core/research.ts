import type { ResearchOutput, ResearchWorkerPlan } from '../types.js';
import { RESEARCH_SCHEMA_PATH } from './config.js';

/**
 * Pattern B: Centralized Orchestrator-Worker Parallel Read-Only Exploration.
 *
 * Prevents Anthropic's documented failure mode (duplicate overlapping searches and
 * runaway subagent spawning) by enforcing:
 *   1. Explicit worker count scaling (1 for simple fact lookup, 2-4 for comparative
 *      codebase exploration, capped at maxWorkers).
 *   2. Explicit non-overlapping scope boundaries per worker.
 *   3. Explicit tool-call budgets per worker.
 *   4. Strict read-only isolation + structured citation deduplication.
 */

export function planResearchWorkers(options: {
  objective: string;
  scopes: string[];
  complexity?: 'simple' | 'comparative' | 'deep';
  maxWorkers?: number;
}): ResearchWorkerPlan[] {
  const complexity = options.complexity ?? (options.scopes.length <= 1 ? 'simple' : 'comparative');
  const cap = options.maxWorkers ?? (complexity === 'simple' ? 1 : complexity === 'comparative' ? 4 : 6);

  // Deduplicate and normalize scopes so no two workers search the exact same directory.
  const uniqueScopes = Array.from(
    new Set(
      (options.scopes.length > 0 ? options.scopes : ['.'])
        .map((s) => s.trim().replaceAll('\\', '/'))
        .filter(Boolean)
    )
  ).slice(0, cap);

  const maxToolCalls = complexity === 'simple' ? 8 : complexity === 'comparative' ? 12 : 15;

  return uniqueScopes.map((scope, idx) => ({
    workerId: `W-${String(idx + 1).padStart(2, '0')}`,
    scope,
    objective: options.objective,
    maxToolCalls,
    outputSchemaPath: RESEARCH_SCHEMA_PATH,
    readOnly: true,
  }));
}

export function buildWorkerPrompt(plan: ResearchWorkerPlan, taskId: string): string {
  return [
    '=== ORCHESTRATOR_WORKER_ASSIGNMENT (READ_ONLY) ===',
    `Task ID: ${taskId}`,
    `Worker ID: ${plan.workerId}`,
    `Assigned Scope Boundary: ${plan.scope}`,
    `Objective: ${plan.objective}`,
    `Max Tool Calls Budget: ${plan.maxToolCalls}`,
    'Rules:',
    '- You have STRICT READ-ONLY permissions. Never edit, create, or delete files.',
    '- Stay inside your Assigned Scope Boundary; do not duplicate sibling workers.',
    '- Start with broad, short queries and narrow down progressively.',
    '- Cite exact relative file paths and 1-based line numbers for every observation.',
    `- Return ONLY valid JSON conforming to ${plan.outputSchemaPath.replaceAll('\\', '/')}.`,
  ].join('\n');
}

export function mergeResearchOutputs(outputs: ResearchOutput[]): {
  workerCount: number;
  combinedSummary: string;
  citations: Array<{ file: string; line: number; observation: string; workerId: string }>;
  risks: string[];
  recommendedChecks: string[];
} {
  const citationSeen = new Set<string>();
  const citations: Array<{ file: string; line: number; observation: string; workerId: string }> = [];

  for (const out of outputs) {
    for (const c of out.citations || []) {
      const key = `${c.file}:${c.line}:${c.observation.trim().toLowerCase()}`;
      if (citationSeen.has(key)) continue;
      citationSeen.add(key);
      citations.push({
        file: c.file,
        line: c.line,
        observation: c.observation,
        workerId: out.worker_id,
      });
    }
  }

  citations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

  const risks = Array.from(
    new Set(outputs.flatMap((o) => o.risks || []).map((r) => r.trim()).filter(Boolean))
  );
  const recommendedChecks = Array.from(
    new Set(outputs.flatMap((o) => o.recommended_checks || []).map((r) => r.trim()).filter(Boolean))
  );

  const combinedSummary = outputs
    .map((o) => `[${o.worker_id} | ${o.scope}] ${o.summary}`)
    .join('\n');

  return {
    workerCount: outputs.length,
    combinedSummary,
    citations,
    risks,
    recommendedChecks,
  };
}
