import type { EffortLevel, Locale, RiskTier } from '../types.js';

export function renderTaskHandoffTemplate(params: {
  id: string;
  title: string;
  seat: string;
  model: string;
  effort: EffortLevel;
  tier: RiskTier;
  lane: string;
  repo: string;
  locale: Locale;
}): string {
  if (params.locale === 'ja') {
    return [
      '---',
      `id: ${params.id}`,
      `seat: ${params.seat}`,
      `model: ${params.model}`,
      `effort: ${params.effort}`,
      `tier: ${params.tier}`,
      `lane: ${params.lane}`,
      `repo: ${params.repo}`,
      'timeout_min: 30',
      '---',
      '',
      `# ${params.id}: ${params.title}`,
      '',
      '## 目的',
      '- このタスクで達成すべき具体的な振る舞いを記述する。',
      '',
      '## 編集許可パス',
      '- `src/...`',
      '- `test/...`',
      '',
      '## 制約条件',
      '- 単一セッション内でモデルを切り替えずキャッシュを維持する。',
      '- 指示書に記載されていないファイルや無関係な既存仕様を変更しない。',
      '',
      '## 完了条件と決定論的検証',
      '- 対象テストおよび型検査・ビルドがすべて合格すること。',
      '',
    ].join('\n');
  }

  return [
    '---',
    `id: ${params.id}`,
    `seat: ${params.seat}`,
    `model: ${params.model}`,
    `effort: ${params.effort}`,
    `tier: ${params.tier}`,
    `lane: ${params.lane}`,
    `repo: ${params.repo}`,
    'timeout_min: 30',
    '---',
    '',
    `# ${params.id}: ${params.title}`,
    '',
    '## Objective',
    '- Describe the exact user-visible behavior or architectural invariant to deliver.',
    '',
    '## Allowed Paths',
    '- `src/...`',
    '- `test/...`',
    '',
    '## Constraints',
    '- Preserve prompt cache continuity: do not switch models mid-session.',
    '- Do not modify files outside the Allowed Paths or introduce mock/placeholder code.',
    '',
    '## Acceptance Criteria & Deterministic Verification',
    '- All configured verify commands (lint, typecheck, unit/integration tests) must pass.',
    '',
  ].join('\n');
}

export function renderAgentsSnippet(projectName: string, locale: Locale): string {
  if (locale === 'ja') {
    return [
      `# ${projectName} 複数フロンティア人工知能 運用規約`,
      '',
      '## キャッシュ保護と役割分離',
      '- 静的規約ファイルである本文書の先頭には日時や一時識別子を混入させない。',
      '- 設計統括（圧縮仕様）と実装編集（専用作業ツリー単一セッション）を分離する。',
      '- 同一セッション途中でモデルを切り替えず、状態と生証跡は `.harness/` で分離引き継ぎする。',
      '',
      '## 検証と非対称査読',
      '- すべての変更は決定論的検証を先に合格させてから、読み取り専用の異社査読へ回す。',
      '- 査読担当はコードを直接上書きせず、構造化指摘のみを返し、採否はテストまたは統括が判定する。',
      '- 本番統合・公開・大幅設計変更・差し戻し上限超過は必ず人間承認ゲートを通す。',
      '',
    ].join('\n');
  }

  return [
    `# ${projectName} Multi-Frontier AI Engineering Conventions`,
    '',
    '## Prompt Cache Protection & Role Decoupling',
    '- Keep this file static at the top of prompts: never insert timestamps, UUIDs, or volatile IDs.',
    '- Decouple Architecture (compressed specs and diffs) from Implementation (single-session isolated worktree).',
    '- Never switch models mid-session; use Semantic Context Handoff (`.harness/<id>/state.json` + `evidence/`).',
    '',
    '## Verification & Asymmetric Cross-Model Review',
    '- Every change must pass deterministic verification before cross-vendor review.',
    '- Cross-vendor reviewers operate strictly read-only and emit structured triage JSON (no blind overwrites, no P2P debate).',
    '- Irreversible actions (PR merge, release, breaking architecture changes, max-reject escalation) require Human-in-the-Loop approval.',
    '',
  ].join('\n');
}

export function renderSkillTemplate(): string {
  return [
    '---',
    'name: frontier-harness-workflow',
    'description: Orchestrate multi-frontier AI development with Architect-Editor decoupling, SCH state/evidence separation, prompt-cache linting, asymmetric read-only cross-vendor review, Model Council, and PoLL.',
    '---',
    '',
    '# Frontier Harness Workflow Skill',
    '',
    'Use `frontier-harness` (or `fh`) or its stdio MCP server (`fh mcp`) whenever executing multi-step engineering tasks:',
    '',
    '1. **Route before acting**: Run `fh route "<task description>"` to pick the right pattern (E/C/A/B/D), tier, and effort level.',
    '2. **Protect the cache**: Run `fh cache-lint` before long editing sessions to verify static prefix stability.',
    '3. **Isolate work**: Run `fh new <TASK-ID>` and `fh run <TASK-ID>` so writes stay inside an isolated git worktree under lane WIP caps.',
    '4. **Verify deterministically first**: Run `fh verify <TASK-ID>` so test/build logs are archived into `.harness/<id>/evidence/EV-NNN_*`.',
    '5. **Asymmetric cross-vendor review**: Run `fh review <TASK-ID>` for read-only structured findings JSON (never blind lower-tier overwrite).',
    '6. **Ambiguous decisions**: Use `fh council "<question>"` only for high-stakes ambiguous architecture choices, and `fh poll` for unbiased multi-vendor rubric grading.',
    '7. **Human approval gate**: Queue irreversible actions with `fh approve` and never auto-merge without human sign-off.',
    '',
  ].join('\n');
}
