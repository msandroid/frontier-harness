# Architecture & Multi-Frontier Strategy Patterns

`frontier-harness` operationalizes five scientifically grounded multi-model patterns alongside Semantic Context Handoff (SCH) and prompt-cache economics.

## 1. The Five Patterns

### Pattern A: Decoupled Architect–Editor
- **Problem**: Mixing high-reasoning models and fast editors inside the same conversation busts exact-prefix KV caches and doubles effective input costs.
- **Implementation**:
  - `fh new <ID>` writes a compact YAML-frontmatter handoff spec (`docs/handoff/<ID>.md`).
  - `fh run <ID>` creates an isolated git worktree (`harness/<ID>`) subject to lane WIP caps (`wipLimit.code` default `2`) and executes a single-session Editor without switching models mid-session.
  - `fh cache-lint` flags any task whose history records multiple models inside one session.

### Pattern B: Centralized Orchestrator–Worker (Read-Only Exploration)
- **Problem**: Unconstrained parallel subagents duplicate queries and spawn unbounded chains.
- **Implementation**:
  - `planResearchWorkers` (`src/core/research.ts`) deduplicates directory scopes, caps worker count by complexity (`simple: 1`, `comparative: 4`, `deep: 6`), assigns explicit tool-call budgets (`8–15`), and forces `readOnly: true`.
  - `mergeResearchOutputs` deduplicates `(file, line, observation)` citations and archives them into SCH evidence (`EV-NNN_research.json`).

### Pattern C: 3-Tier Hierarchical Routing & Escalation
- **Problem**: Over-broad model portfolios reduce router accuracy; static routing wastes frontier quota on trivial tasks.
- **Implementation**:
  - `routeTask` (`src/core/router.ts`) curates seats into `tier1` (fast/read-only), `tier2` (standard edit), and `tier3` (deep reasoning/architecture).
  - Deterministically escalates on failures: attempt 1 raises effort first (Pattern E), attempt 2+ cascades to `tier3`.

### Pattern D: Asymmetric Cross-Model Review, Model Council, and PoLL
- **Asymmetric Review (`src/core/review.ts`)**:
  - Lower-capability reviewers NEVER overwrite stronger authors blindly. `evaluateAsymmetricReviewMode` distinguishes `triage_only` vs `forward_override_eligible`, and `reviewTask` runs EVERY reviewer strictly read-only emitting structured JSON (`schemas/review.schema.json`).
  - Reviewers run in strictly independent parallel contexts (zero peer-to-peer debate) to prevent sycophancy and Disagreement Collapse.
  - Risk tiers gate review volume: `low` = deterministic verify only, `mid` = 1 cross-vendor reviewer, `high` = 2 distinct-vendor reviewers.
- **Model Council (`fh council`)**:
  - Runs parallel independent frontier seats on ambiguous high-stakes architecture questions and partitions claims into **Consensus**, **Divergence**, and **Minority Insights**, emitting an explicit ~3x cost reminder.
- **Panel of LLM Evaluators (`fh poll`)**:
  - Aggregates diverse lightweight evaluators via majority vote + median/mean scores and emits a self-preference bias warning if fewer than 2 distinct vendors participate.

### Pattern E: Test-Time Scaling & Deterministic Verifier Gate
- Effort tuning (`low` -> `medium` -> `high` -> `xhigh`) precedes adding extra models.
- `fh verify <ID>` executes deterministic build/typecheck/test commands BEFORE cross-vendor review is allowed, closing the verification gap.
- `maxRejectRounds` (default `3`) prevents infinite scaling-plateau loops by escalating automatically to Human-in-the-Loop review.

## 2. Semantic Context Handoff (SCH)
- **Mutable State**: `.harness/<ID>/state.json` stores goal, constraints, hypotheses, decisions, open issues, provenance index, and `activeEvidenceIds`.
- **Append-Only Evidence Archive**: `.harness/<ID>/evidence/EV-NNN_<kind>.<ext>` stores redacted raw logs/reports with SHA-256 digests.
- **On-Demand Re-Injection**: `buildSchPromptPacket` pins `staticPrefixFiles` first, appends compact state, and re-injects raw evidence ONLY for `activeEvidenceIds` triggered by verification failures or review rejections.

## 3. Prompt Cache Economics
- `lintPromptCache` checks static prefix files for volatile ISO timestamps and UUIDs, warns on unsorted JSON keys, and computes a deterministic prefix SHA-256 hash.
- `estimateSessionCostUsd` models continuous KV-cache savings (typically 41–80%) versus mid-session cache-busting switch penalties.
