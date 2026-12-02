import fs from 'node:fs';
import path from 'node:path';
import type { ApprovalItem } from '../types.js';

/**
 * Layer 4 Security: Human-in-the-Loop (HITL) Approval Gate.
 *
 * Irreversible actions (PR merge, release/publish, breaking architecture change,
 * max-reject escalation) are queued as auditable records instead of executed
 * autonomously by any AI seat.
 */

export const DEFAULT_HITL_ACTIONS = [
  'pr-merge',
  'release',
  'publish',
  'arch-change',
  'max-reject-escalation',
] as const;

export function approvalsFilePath(repoRoot: string): string {
  return path.join(path.resolve(repoRoot), '.harness', 'approvals.json');
}

export function loadApprovals(repoRoot: string): ApprovalItem[] {
  const file = approvalsFilePath(repoRoot);
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(parsed) ? (parsed as ApprovalItem[]) : [];
}

function saveApprovals(repoRoot: string, items: ApprovalItem[]): void {
  const file = approvalsFilePath(repoRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
}

export function requiresHumanApproval(action: string, configuredActions?: string[]): boolean {
  const list = configuredActions && configuredActions.length > 0
    ? configuredActions
    : [...DEFAULT_HITL_ACTIONS];
  return list.includes(action);
}

export function enqueueApproval(
  repoRoot: string,
  params: {
    taskId: string;
    action: string;
    reason: string;
    evidenceIds?: string[];
  }
): ApprovalItem {
  const items = loadApprovals(repoRoot);
  const existing = items.find(
    (i) => i.taskId === params.taskId && i.action === params.action && i.status === 'pending'
  );
  if (existing) {
    existing.reason = params.reason;
    existing.evidenceIds = Array.from(new Set([...existing.evidenceIds, ...(params.evidenceIds || [])]));
    saveApprovals(repoRoot, items);
    return existing;
  }

  const nextNum = items.length + 1;
  const item: ApprovalItem = {
    id: `APR-${String(nextNum).padStart(3, '0')}`,
    taskId: params.taskId,
    action: params.action,
    reason: params.reason,
    status: 'pending',
    requestedAt: new Date().toISOString(),
    evidenceIds: params.evidenceIds || [],
  };
  items.push(item);
  saveApprovals(repoRoot, items);
  return item;
}

export function decideApproval(
  repoRoot: string,
  approvalId: string,
  decision: 'approved' | 'rejected',
  decidedBy: string,
  note?: string
): ApprovalItem {
  const items = loadApprovals(repoRoot);
  const target = items.find((i) => i.id === approvalId);
  if (!target) {
    throw new Error(`Approval record not found: ${approvalId}`);
  }
  target.status = decision;
  target.decidedAt = new Date().toISOString();
  target.decidedBy = decidedBy;
  if (note !== undefined) target.note = note;
  saveApprovals(repoRoot, items);
  return target;
}
