import fs from 'node:fs';
import path from 'node:path';
import type { TelemetryEntry } from '../types.js';
import { harnessRoot } from './sch.js';

/**
 * Lightweight JSONL Telemetry & Baseline Comparison Engine (Rollout Steps 1, 2, and 5).
 */

export function telemetryFilePath(repoRoot: string): string {
  return path.join(harnessRoot(repoRoot), 'telemetry.jsonl');
}

export function appendTelemetry(repoRoot: string, entry: TelemetryEntry): void {
  const file = telemetryFilePath(repoRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
}

export function readTelemetry(repoRoot: string, lastN?: number): TelemetryEntry[] {
  const file = telemetryFilePath(repoRoot);
  if (!fs.existsSync(file)) return [];
  const entries = fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as TelemetryEntry);

  if (lastN && lastN > 0) {
    return entries.slice(-lastN);
  }
  return entries;
}

export interface TelemetrySummary {
  totalEvents: number;
  uniqueTasks: number;
  passRatePct: number;
  avgDurationSec: number;
  avgRejectRounds: number;
  reviewAdoptionRatePct: number | null;
  cacheHitRatioPct: number | null;
  byVendor: Record<string, { count: number; passRatePct: number }>;
  byQuotaMode: Record<string, number>;
}

export function computeTelemetryStats(entries: TelemetryEntry[]): TelemetrySummary {
  if (entries.length === 0) {
    return {
      totalEvents: 0,
      uniqueTasks: 0,
      passRatePct: 0,
      avgDurationSec: 0,
      avgRejectRounds: 0,
      reviewAdoptionRatePct: null,
      cacheHitRatioPct: null,
      byVendor: {},
      byQuotaMode: {},
    };
  }

  const uniqueTasks = new Set(entries.map((e) => e.taskId)).size;
  const passedCount = entries.filter((e) => e.passed).length;
  const totalDuration = entries.reduce((sum, e) => sum + (e.durationSec || 0), 0);
  const totalRejects = entries.reduce((sum, e) => sum + (e.rejectRounds || 0), 0);
  const findingsTotal = entries.reduce((sum, e) => sum + (e.findingsTotal || 0), 0);
  const findingsAdopted = entries.reduce((sum, e) => sum + (e.findingsAdopted || 0), 0);
  const inputTokens = entries.reduce((sum, e) => sum + (e.estimatedInputTokens || 0), 0);
  const cachedTokens = entries.reduce((sum, e) => sum + (e.estimatedCachedTokens || 0), 0);

  const vendorBuckets: Record<string, { total: number; passed: number }> = {};
  const byQuotaMode: Record<string, number> = {};

  for (const e of entries) {
    const v = e.vendor || 'unknown';
    vendorBuckets[v] = vendorBuckets[v] || { total: 0, passed: 0 };
    vendorBuckets[v]!.total += 1;
    if (e.passed) vendorBuckets[v]!.passed += 1;

    byQuotaMode[e.quotaMode] = (byQuotaMode[e.quotaMode] || 0) + 1;
  }

  const byVendor: Record<string, { count: number; passRatePct: number }> = {};
  for (const [vendor, b] of Object.entries(vendorBuckets)) {
    byVendor[vendor] = {
      count: b.total,
      passRatePct: Number(((b.passed / b.total) * 100).toFixed(1)),
    };
  }

  return {
    totalEvents: entries.length,
    uniqueTasks,
    passRatePct: Number(((passedCount / entries.length) * 100).toFixed(1)),
    avgDurationSec: Number((totalDuration / entries.length).toFixed(2)),
    avgRejectRounds: Number((totalRejects / entries.length).toFixed(2)),
    reviewAdoptionRatePct:
      findingsTotal > 0 ? Number(((findingsAdopted / findingsTotal) * 100).toFixed(1)) : null,
    cacheHitRatioPct:
      inputTokens > 0 ? Number(((cachedTokens / inputTokens) * 100).toFixed(1)) : null,
    byVendor,
    byQuotaMode,
  };
}
