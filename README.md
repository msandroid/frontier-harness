# frontier-harness

[![CI](https://github.com/msandroid/frontier-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/msandroid/frontier-harness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20.11-brightgreen.svg)](package.json)
[![Zero Runtime Dependencies](https://img.shields.io/badge/runtime%20deps-0-success.svg)](package.json)

[English](README.md) | [日本語 (Japanese)](README.ja.md)

**A zero-runtime-dependency, general-purpose multi-frontier AI development harness** implementing the five evidence-backed multi-model engineering patterns, Semantic Context Handoff (SCH), prompt-cache prefix protection, asymmetric cross-vendor review, Model Council, PoLL, and 4-layer security defense.

---

## Why frontier-harness?

Naively throwing multiple LLM agents at a coding repository often **degrades accuracy and multiplies token cost**:

- **Mid-session model switching breaks KV prompt caches**, triggering full re-prefill penalties (>2x cost).
- **Parallelizing sequential coding tasks causes merge thrash and accuracy drop**, while unbounded subagent spawning duplicates work.
- **Full-transcript handoffs trigger Context Rot**, whereas naive text summaries drop critical failure evidence.
- **Peer-to-peer agent debates collapse under sycophancy**, and lower-capability reviewers overwriting stronger authors introduce regressions.
- **Paid API key fallbacks** silently bill metered tokens when developers intend to stay on local CLI subscriptions.

`frontier-harness` turns those findings into deterministic engineering guardrails, runnable from the **CLI (`frontier-harness` / `fh`)**, via its built-in **zero-dependency stdio MCP server (`fh mcp`)**, or as a **TypeScript SDK**.

---

## Architecture Overview

```text
  +----------------------------+      Static Prefix Pinning (cache-lint)
  | Architect / Orchestrator   | ---> Compressed spec & diffs only (~15k tok)
  +-------------+--------------+
                |
                v
  +-------------+--------------+      Pattern C/E: Route Tier & Effort First
  | 3-Tier Router & Quota Guard| ---> normal (<80%) / economy (>=80%) / fallback (>=95%)
  +------+--------------+------+
         |              |
         | Parallel     | Isolated Git Worktree (WIP cap enforced)
         | Read-Only    v
         |        +-----+-----------------------+
         |        | Pattern A: Single-Session   | ---> Unbroken Prompt Cache
         |        | Editor (No Model Switching) |
         |        +-----+-----------------------+
         v              |
  +------+--------+     v
  | Pattern B:    |   +-+-------------------------+
  | Orchestrator- |   | Deterministic Verify Gate | ---> Archive EV-NNN log
  | Worker (RO)   |   +-------------+-------------+
  +------+--------+                 |
         |                          +-- FAIL -> SCH On-Demand Re-injection (failed EV only)
         v                          |
  +------+--------------------------+------+
  | Pattern D: Asymmetric Cross-Vendor     | ---> Strictly Read-Only Findings JSON
  | Triage Review / Model Council / PoLL   |      (No blind overwrite, no P2P debate)
  +--------------------+-------------------+
                       |
                       v
  +--------------------+-------------------+
  | Layer 4: Human-in-the-Loop Gate (HITL) | ---> PR merge, release, 3rd-reject escalation
  +----------------------------------------+
```

---

## Core Capabilities

| Pillar | What It Implements |
|---|---|
| **Pattern A: Decoupled Architect–Editor** | Isolated `git worktree` per task (`harness/<id>`), configurable lane WIP caps (`code: 2`, `readonly: 4`), single-session editor cache continuity. |
| **Pattern B: Orchestrator–Worker Research** | Parallel strictly read-only codebase workers with non-overlapping scopes, explicit tool-call budgets, and deduplicated citation synthesis (`fh research`). |
| **Pattern C & E: 3-Tier Routing & Test-Time Scaling** | Recommends `tier1` / `tier2` / `tier3` and effort escalation (`low` -> `medium` -> `high` -> `xhigh`) before adding extra models (`fh route`). |
| **Pattern D: Asymmetric Review, Council & PoLL** | Strictly read-only cross-vendor triage JSON (no blind lower-tier overwrites, no sycophantic P2P debate), 3-bucket `Model Council` (`consensus` / `divergence` / `minorityInsights`), and diverse multi-vendor `PoLL` rubric grading. |
| **Semantic Context Handoff (SCH)** | Separates lightweight mutable `.harness/<id>/state.json` from append-only `.harness/<id>/evidence/EV-NNN_*` (with SHA-256 digests) and deterministically re-injects ONLY failing/rejected raw evidence on retry. |
| **Prompt Cache Economics & Linter** | Audits static prefix files for volatile timestamps/UUIDs, canonicalizes JSON keys, detects mid-session model switching, and simulates cache savings (`fh cache-lint`). |
| **FVEY 4-Layer Security Defense** | (1) Least-privilege command/path allowlists, (2) `<untrusted_data>` boundary delimiters & indirect prompt-injection detector, (3) automatic paid API key scrubbing (`forbidPaidApiKeys: true` default) & secret redaction, (4) Human-in-the-Loop approval queues. |
| **Pluggable Adapters** | Local CLI-first (`claude`, `agy`, `codex`, `gemini`, custom `command`), opt-in `openai-compat` HTTP/AI Gateway (LiteLLM, Portkey, OpenRouter, Ollama, vLLM via native `fetch`), and offline deterministic `mock`. |
| **Zero-Dep stdio MCP Server** | Run `fh mcp` to expose 13 harness tools over JSON-RPC 2.0 (supports both NDJSON and `Content-Length` framing) to Claude Code, Codex, Antigravity, Cursor, and any MCP client. |
| **20-Task Eval & Telemetry** | Append-only `.harness/telemetry.jsonl`, `fh stats --last 20`, and `fh eval` comparing single-model+cache+effort baselines against multi-frontier routing. |
| **Pure i18n (`en` / `ja`)** | Clean English default and `--lang ja` pure Japanese mode with automated zero-mixed-language enforcement tests. |

---

## Quick Start

### 1. Install & Build

```bash
git clone https://github.com/msandroid/frontier-harness.git
cd frontier-harness
npm install
npm run build
npm link
```

Verify your environment:

```bash
frontier-harness doctor
# or short alias:
fh doctor
```

### 2. Initialize Any Target Repository

```bash
cd /path/to/your-project
fh init
```

This creates:
- `.frontier-harness.json` (project profile, WIP limits, verify commands, static prefix files)
- `AGENTS.md` (if absent — cache-safe static prefix conventions)
- `.agents/skills/frontier-harness/SKILL.md` (ready-to-use Agent Skill)

### 3. Run the Decoupled Multi-Frontier Loop

```bash
# 1. Check prompt-cache prefix hygiene
fh cache-lint

# 2. Route a task to the optimal pattern, tier, seat, and effort
fh route "Implement fail-closed RBAC policy engine" --tier high

# 3. Create a task handoff spec & SCH state
fh new TASK-101 --title "Implement fail-closed RBAC policy engine" --tier high

# 4. Optional: parallel read-only exploration across non-overlapping scopes
fh research TASK-101 --objective "Map auth middleware call sites" --scopes "src/auth,src/routes"

# 5. Execute in an isolated git worktree (respects WIP limits & scrubs paid API keys)
fh run TASK-101

# 6. Run deterministic verification FIRST (archives EV-NNN log)
fh verify TASK-101

# 7. Run asymmetric read-only cross-vendor triage review (adapts automatically to quota %)
fh review TASK-101 --quota 82

# 8. Inspect & decide Human-in-the-Loop approval gates
fh approve
fh approve accept APR-001 --by your-handle
```

### 4. Ambiguous Decisions (Model Council) & Unbiased Grading (PoLL)

```bash
# Model Council (~3x cost; reserve for high-stakes ambiguous architecture choices)
fh council --question "Should our audit ledger use transactional outbox or full event sourcing?"

# Panel of LLM Evaluators (multi-vendor lightweight rubric panel)
fh poll --rubric "Check API backward compatibility and error handling" --file docs/rfc.md
```

### 5. Baseline Evaluation & Telemetry

```bash
# Run the included 20-task representative benchmark (single-model baseline vs multi-frontier)
fh eval

# Review rolling telemetry metrics
fh stats --last 20
```

---

## Connecting via MCP (`fh mcp`)

Add `frontier-harness` to any MCP-compatible coding agent configuration:

```json
{
  "mcpServers": {
    "frontier-harness": {
      "command": "frontier-harness",
      "args": ["mcp", "--repo", "/path/to/your-project"]
    }
  }
}
```

Exposed tools include: `harness_status`, `harness_route`, `harness_cache_lint`, `harness_new_task`, `harness_sch_packet`, `harness_verify`, `harness_research_plan`, `harness_boundary_scan`, `harness_review`, `harness_council`, `harness_poll`, `harness_approve_queue`, and `harness_stats`.

---

## Documentation

- [Architecture & Strategy Patterns](docs/ARCHITECTURE.md)
- [4-Layer Security & Governance](docs/SECURITY.md)
- [Model Profiles, Quota Fallbacks & AI Gateways](docs/PROFILES.md)
- [Contributing Guide](CONTRIBUTING.md)
- [日本語ドキュメント (README.ja.md)](README.ja.md)

## License

MIT License — Copyright (c) 2026 msandroid. See [LICENSE](LICENSE).
