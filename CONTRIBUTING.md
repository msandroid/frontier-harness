# Contributing to frontier-harness

Thank you for contributing to `frontier-harness`.

## Design Principles
1. **Zero Runtime Dependencies**: All runtime code under `src/` must rely solely on Node.js 20+ built-in modules.
2. **Fail-Closed Security**: Read-only seats must never gain file-write or mutating command permissions, and paid API keys remain blocked by default (`forbidPaidApiKeys: true`).
3. **Pure Locales**: Keep `src/i18n/en.ts` 100% English and `src/i18n/ja.ts` 100% Japanese with exact key parity.
4. **No Emojis in Code or Logs**: Use plain text tags (`[INFO]`, `[OK]`, `[WARN]`, `[ERROR]` in English; `[情報]`, `[完了]`, `[警告]`, `[エラー]` in Japanese).

## Local Verification
```bash
npm install
npm run verify
```

All TypeScript type checks, unit tests, MCP server E2E tests, CLI E2E tests, and public hygiene checks must pass before opening a pull request.
