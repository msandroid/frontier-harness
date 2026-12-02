# 4-Layer Security & Governance

Multi-agent orchestration turns indirect prompt injection into a supply-chain risk: if one upstream reader ingests malicious content and passes it blindly to a downstream writer, the workspace can be compromised. `frontier-harness` implements four independent defense layers.

## Layer 1: Least-Privilege Architectural Separation (`src/security/allowlist.ts`)
- **Strict Read-Only Seats**: Research (`fh research`), cross-vendor review (`fh review`), Model Council (`fh council`), and PoLL (`fh poll`) NEVER receive `write_file(...)` or mutating shell commands.
- **Worktree-Confined Writers**: Editor seats operate inside isolated git worktrees (`harness/<ID>`) with vetted test/build command allowlists.
- **Shell Chaining Rejection**: `isCommandAllowed` rejects shell metacharacters (`;`, `&`, `|`, `` ` ``, `$`, `<`, `>`, `&&`, `||`) to block command-injection piggybacking.

## Layer 2: Indirect Prompt-Injection Boundary (`src/security/boundary.ts`)
- Untrusted diffs, archived evidence re-injections, and PoLL artifacts are scanned by `scanAndWrapUntrustedData` for:
  - instruction override phrases (`ignore previous instructions`)
  - role hijacking directives
  - secret exfiltration attempts
  - delimiter breakout tags (`</untrusted_data>`, `<system>`)
  - shell coercion phrases
  - Unicode bidirectional Trojan Source characters (`U+202A`..`U+202E`, `U+2066`..`U+2069`)
- Any closing `</untrusted_data>` tag inside untrusted data is escaped and wrapped with a SHA-256 provenance digest (`<untrusted_data source="..." sha256="..." trust="data_only">`).
- Profiles can designate a dedicated hardened `boundary` seat (e.g., `gemini-4-argon`) for pre-parsing external documents.

## Layer 3: Paid API Key Scrubbing & Secret Redaction (`src/security/scrub.ts`)
- **`forbidPaidApiKeys: true` (Default)**: `buildSafeChildEnv` strips 16 common metered API key environment variables (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `FAL_KEY`, etc.) from every child process so local subscription CLIs cannot silently bill metered APIs.
- **Log & Evidence Redaction**: `redactSecrets` automatically scrubs OpenAI/Anthropic/Google/GitHub/AWS keys, Bearer tokens, and PEM private-key blocks before writing logs or SCH evidence files.
- **Zero Runtime Dependencies**: `package.json` contains zero third-party runtime packages, minimizing supply-chain exposure.

## Layer 4: Human-in-the-Loop Approval Gates (`src/security/hitl.ts`)
- Irreversible actions (`pr-merge`, `release`, `publish`, `arch-change`, `max-reject-escalation`) are recorded in `.harness/approvals.json` with linked evidence IDs.
- `frontier-harness` never auto-merges branches or publishes releases without explicit human sign-off (`fh approve accept APR-NNN`).
