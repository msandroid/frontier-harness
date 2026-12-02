# frontier-harness Engineering Conventions

## Static Prefix Rules
- Keep this file free of dynamic timestamps, UUIDs, or volatile session IDs so prompt caches remain stable.
- Maintain zero third-party runtime dependencies in `package.json`.

## Coding & Verification Standards
- Target Node.js 20+ strict ESM TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`).
- Never leave placeholder implementations, dummy fallbacks in production code, or emojis in source/logs/commits.
- Preserve pure single-language UI in every locale catalog (`src/i18n/en.ts` and `src/i18n/ja.ts` must never mix languages).
- Keep all security defaults fail-closed (`forbidPaidApiKeys: true`, read-only review/research isolation, HITL gates for irreversible actions).
- Run `npm run verify` before every commit and pull request.
