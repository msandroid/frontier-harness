import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelProfile, RepoConfig, ResolvedConfig, SeatConfig } from '../types.js';
import { DEFAULT_HITL_ACTIONS } from '../security/hitl.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
// Resolves cleanly from both src/core/ and dist/core/ and dist-test/src/core/
function findPackageRoot(): string {
  let cursor = THIS_DIR;
  for (let i = 0; i < 6; i++) {
    if (
      fs.existsSync(path.join(cursor, 'package.json')) &&
      fs.existsSync(path.join(cursor, 'profiles'))
    ) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return path.resolve(THIS_DIR, '..', '..');
}

export const PACKAGE_ROOT = findPackageRoot();
export const PROFILES_DIR = path.join(PACKAGE_ROOT, 'profiles');
export const SCHEMAS_DIR = path.join(PACKAGE_ROOT, 'schemas');
export const EXAMPLES_DIR = path.join(PACKAGE_ROOT, 'examples');

export const REPORT_SCHEMA_PATH = path.join(SCHEMAS_DIR, 'report.schema.json');
export const REVIEW_SCHEMA_PATH = path.join(SCHEMAS_DIR, 'review.schema.json');
export const RESEARCH_SCHEMA_PATH = path.join(SCHEMAS_DIR, 'research.schema.json');
export const COUNCIL_SCHEMA_PATH = path.join(SCHEMAS_DIR, 'council.schema.json');
export const POLL_SCHEMA_PATH = path.join(SCHEMAS_DIR, 'poll.schema.json');

export const CONFIG_FILENAME = '.frontier-harness.json';

export function validateTaskId(id: string): string {
  if (!id || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) {
    throw new Error(
      'Task ID must be 1 to 64 alphanumeric, hyphen, or underscore characters (starting with alphanumeric).'
    );
  }
  return id;
}

export function listBuiltInProfiles(): ModelProfile[] {
  if (!fs.existsSync(PROFILES_DIR)) return [];
  return fs
    .readdirSync(PROFILES_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, f), 'utf8')) as ModelProfile);
}

export function loadProfile(profileNameOrPath: string, repoRoot?: string): ModelProfile {
  const builtIn = path.join(PROFILES_DIR, `${profileNameOrPath}.json`);
  if (fs.existsSync(builtIn)) {
    return JSON.parse(fs.readFileSync(builtIn, 'utf8')) as ModelProfile;
  }
  const candidate = repoRoot
    ? path.resolve(repoRoot, profileNameOrPath)
    : path.resolve(profileNameOrPath);
  if (fs.existsSync(candidate)) {
    return JSON.parse(fs.readFileSync(candidate, 'utf8')) as ModelProfile;
  }
  throw new Error(`Model profile not found: ${profileNameOrPath}`);
}

export function defaultRepoConfig(repoRoot: string, baseBranch = 'main'): RepoConfig {
  const abs = path.resolve(repoRoot);
  const name = path.basename(abs);
  return {
    project: name,
    lang: 'en',
    profile: 'frontier-2026-12',
    baseBranch,
    worktreeRoot: path.join(path.dirname(abs), `${name}-worktrees`).replaceAll('\\', '/'),
    forbidPaidApiKeys: true,
    maxRejectRounds: 3,
    wipLimit: {
      code: 2,
      readonly: 4,
    },
    staticPrefixFiles: ['AGENTS.md'],
    verifyCommands: {
      low: ['npm test'],
      mid: ['npm run typecheck', 'npm test'],
      high: ['npm run typecheck', 'npm test', 'npm run build'],
    },
    extraAllowRegex: [],
    hitlActions: [...DEFAULT_HITL_ACTIONS],
  };
}

export function loadRepoConfig(repoPath: string): ResolvedConfig {
  const repoRoot = path.resolve(repoPath);
  const cfgPath = path.join(repoRoot, CONFIG_FILENAME);
  const base = defaultRepoConfig(repoRoot);

  let raw: Partial<RepoConfig> = {};
  if (fs.existsSync(cfgPath)) {
    raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<RepoConfig>;
  }

  const merged: RepoConfig = {
    ...base,
    ...raw,
    wipLimit: { ...base.wipLimit, ...(raw.wipLimit || {}) },
    verifyCommands: {
      low: raw.verifyCommands?.low ?? base.verifyCommands.low,
      mid: raw.verifyCommands?.mid ?? base.verifyCommands.mid,
      high: raw.verifyCommands?.high ?? base.verifyCommands.high,
    },
    staticPrefixFiles: Array.isArray(raw.staticPrefixFiles)
      ? raw.staticPrefixFiles
      : base.staticPrefixFiles,
    extraAllowRegex: Array.isArray(raw.extraAllowRegex) ? raw.extraAllowRegex : [],
    hitlActions: Array.isArray(raw.hitlActions) ? raw.hitlActions : base.hitlActions,
  };

  const profileData = loadProfile(merged.profile, repoRoot);

  // Merge seatOverrides while preserving seat types cleanly.
  const seats: Record<string, SeatConfig> = {};
  for (const [seatName, seatCfg] of Object.entries(profileData.seats)) {
    const override = merged.seatOverrides?.[seatName];
    seats[seatName] = override ? { ...seatCfg, ...override } : { ...seatCfg };
  }
  if (merged.seatOverrides) {
    for (const [seatName, override] of Object.entries(merged.seatOverrides)) {
      if (!seats[seatName] && override.vendor && override.adapter) {
        seats[seatName] = {
          vendor: override.vendor,
          adapter: override.adapter,
          model: override.model ?? '',
          effort: override.effort ?? 'medium',
          tier: override.tier ?? 'tier2',
          capabilityRank: override.capabilityRank ?? 80,
          writes: override.writes ?? false,
          maxConcurrent: override.maxConcurrent ?? 1,
          quotaGroup: override.quotaGroup ?? override.vendor,
          role: override.role ?? 'Custom seat',
          endpoint: override.endpoint,
          customCommand: override.customCommand,
        };
      }
    }
  }

  // Respect stricter forbidPaidApiKeys if explicitly set in repo config; otherwise follow profile.
  const forbidPaidApiKeys =
    raw.forbidPaidApiKeys !== undefined ? raw.forbidPaidApiKeys : profileData.forbidPaidApiKeys;

  return {
    ...merged,
    forbidPaidApiKeys,
    repoRoot,
    profileData,
    seats,
  };
}

export function readFrontmatter(filePath: string): Record<string, string> {
  const text = fs.readFileSync(filePath, 'utf8');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match || !match[1]) {
    throw new Error(`Missing YAML frontmatter block in ${filePath}`);
  }
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*?)\s*(?:#.*)?$/);
    if (m && m[1] !== undefined && m[2] !== undefined) {
      meta[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return meta;
}
