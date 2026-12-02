import path from 'node:path';
import type { AdapterInvocation, AdapterRunResult } from '../types.js';
import type { FrontierAdapter } from './registry.js';

/**
 * Deterministic Offline Adapter for CI, unit tests, and workflow dry-runs.
 */
export class MockAdapter implements FrontierAdapter {
  readonly kind = 'mock' as const;

  async run(inv: AdapterInvocation): Promise<AdapterRunResult> {
    const schemaName = inv.schemaPath ? path.basename(inv.schemaPath) : '';
    let payload: unknown;

    if (schemaName === 'review.schema.json') {
      const requestChanges = inv.prompt.includes('FORCE_REVIEW_FINDING');
      payload = {
        verdict: requestChanges ? 'request_changes' : 'approve',
        summary: requestChanges
          ? `Mock triage (${inv.seatName}) detected a blocking issue.`
          : `Mock triage (${inv.seatName}) found no blocking defects.`,
        findings: requestChanges
          ? [
              {
                id: 'F-001',
                severity: 'high',
                category: 'security',
                file: 'src/app.ts',
                line: 12,
                title: 'Missing input validation guard',
                evidence: 'Direct user input flows into query builder without sanitization.',
                suggested_fix: 'Validate and parameterize input before query execution.',
              },
            ]
          : [],
      };
    } else if (schemaName === 'research.schema.json') {
      const scopeMatch = inv.prompt.match(/Assigned Scope Boundary:\s*(.+)/);
      const workerMatch = inv.prompt.match(/Worker ID:\s*(.+)/);
      const scope = scopeMatch?.[1]?.trim() || '.';
      const workerId = workerMatch?.[1]?.trim() || 'W-01';
      payload = {
        worker_id: workerId,
        scope,
        summary: `Explored ${scope} in read-only mode.`,
        citations: [
          {
            file: `${scope.replace(/\/$/, '')}/index.ts`,
            line: 1,
            observation: `Entry module located in scope ${scope}.`,
          },
        ],
        risks: [`Verify boundary contracts inside ${scope}.`],
        recommended_checks: ['npm run typecheck', 'npm test'],
      };
    } else if (schemaName === 'council.schema.json') {
      const oppose = inv.seat.vendor === 'openai';
      payload = {
        position: `${inv.seatName} evaluated the architectural trade-offs.`,
        confidence: 0.85,
        key_claims: [
          {
            topic: 'schema-versioning',
            stance: 'support',
            rationale: 'Explicit schema versions simplify rolling upgrades.',
          },
          {
            topic: 'event-sourcing',
            stance: oppose ? 'oppose' : 'support',
            rationale: oppose
              ? 'Operational complexity outweighs audit benefits at current team size.'
              : 'Append-only log provides exact audit replay.',
          },
          ...(inv.seat.vendor === 'google'
            ? [
                {
                  topic: 'replay-storage-cost',
                  stance: 'conditional',
                  rationale: 'Cold-tier compaction is required to cap long-term storage growth.',
                },
              ]
            : []),
        ],
        risks: ['Monitor migration rollback path under load.'],
        recommendation: oppose
          ? 'Start with transactional outbox before adopting full event sourcing.'
          : 'Adopt versioned append-only outbox with snapshot compaction.',
      };
    } else if (schemaName === 'poll.schema.json') {
      const score = inv.seat.vendor === 'anthropic' ? 8.5 : inv.seat.vendor === 'google' ? 8.0 : 7.5;
      payload = {
        pass: score >= 7.0,
        overall_score: score,
        criteria: [
          { name: 'correctness', score, notes: 'Meets deterministic requirements.' },
          { name: 'safety', score: 9.0, notes: 'No unsafe patterns observed.' },
        ],
        rationale: `Evaluated independently by ${inv.seatName} (${inv.seat.vendor}).`,
      };
    } else {
      const idMatch = inv.prompt.match(/Task ID:\s*([A-Za-z0-9_-]+)/);
      payload = {
        task_id: idMatch?.[1] || 'TASK-1',
        status: 'completed',
        summary: `Completed implementation via deterministic mock adapter (${inv.seatName}).`,
        files_changed: ['src/example.ts'],
        verification_ran: [{ command: 'npm test', passed: true, notes: 'All checks passed.' }],
        open_risks: [],
        decisions: ['Kept implementation minimal and cache-friendly.'],
      };
    }

    const stdout = JSON.stringify(payload, null, 2);
    return {
      ok: true,
      exitCode: 0,
      stdout,
      stderr: '',
      parsedJson: payload,
      commandPreview: `mock(${inv.seatName}, readOnly=${inv.readOnly})`,
      durationSec: 0.01,
      redactedCount: 0,
    };
  }
}
