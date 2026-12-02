import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  AgyAdapter,
  ClaudeAdapter,
  CodexAdapter,
  CustomCommandAdapter,
  GeminiCliAdapter,
  OpenAiCompatAdapter,
  REVIEW_SCHEMA_PATH,
  extractLastJson,
  unwrapEnvelopeJson,
  type AdapterInvocation,
} from '../src/index.js';

function baseInv(overrides?: Partial<AdapterInvocation>): AdapterInvocation {
  return {
    seatName: 'test-seat',
    seat: {
      vendor: 'google',
      adapter: 'agy',
      model: 'gemini-4-neon-high',
      effort: 'high',
      tier: 'tier3',
      capabilityRank: 92,
      writes: false,
      maxConcurrent: 2,
      quotaGroup: 'google',
      role: 'Test seat',
    },
    prompt: 'Inspect diff',
    cwd: process.cwd(),
    repoRoot: process.cwd(),
    stateDir: process.cwd(),
    schemaPath: REVIEW_SCHEMA_PATH,
    readOnly: true,
    timeoutMin: 5,
    dryRun: true,
    forbidPaidApiKeys: true,
    allowRules: ['read_file(/repo)', 'write_file(/repo)'],
    ...overrides,
  };
}

test('CLI adapters construct strict read-only vs write commands cleanly', () => {
  const claude = new ClaudeAdapter();
  const cRo = claude.buildCommand(baseInv({ readOnly: true }));
  assert.ok(cRo.args.includes('plan'));
  assert.ok(cRo.args.includes('Read,Grep,Glob'));
  const cRw = claude.buildCommand(baseInv({ readOnly: false }));
  assert.ok(cRw.args.includes('acceptEdits'));

  const agy = new AgyAdapter();
  const aRo = agy.buildCommand(baseInv({ readOnly: true }));
  assert.ok(aRo.args.includes('plan'));
  const settingsIdx = aRo.args.indexOf('--settings');
  assert.ok(settingsIdx !== -1);
  assert.ok(!aRo.args[settingsIdx + 1]?.includes('write_file('));

  const codex = new CodexAdapter();
  const xRo = codex.buildCommand(baseInv({ readOnly: true }));
  assert.ok(xRo.args.includes('read-only'));
  assert.ok(xRo.args.includes('--output-schema'));
  const xRw = codex.buildCommand(baseInv({ readOnly: false }));
  assert.ok(xRw.args.includes('workspace-write'));

  const gemini = new GeminiCliAdapter();
  const gRo = gemini.buildCommand(baseInv({ readOnly: true }));
  assert.ok(!gRo.args.includes('--approval-mode'));
  const gRw = gemini.buildCommand(baseInv({ readOnly: false }));
  assert.ok(gRw.args.includes('auto_edit'));

  const custom = new CustomCommandAdapter();
  const cu = custom.buildCommand(
    baseInv({
      seat: {
        ...baseInv().seat,
        adapter: 'command',
        customCommand: {
          command: 'my-cli',
          args: ['--mode', '{mode}', '--model', '{model}'],
          stdinPrompt: true,
        },
      },
    })
  );
  assert.deepEqual(cu.args, ['--mode', 'read-only', '--model', 'gemini-4-neon-high']);
  assert.equal(cu.stdin, 'Inspect diff');
});

test('extractLastJson and unwrapEnvelopeJson parse noisy and wrapped outputs', () => {
  const noisy = 'Info: starting...\n```json\n{"verdict":"approve","summary":"clean","findings":[]}\n```\nDone.';
  const p1 = extractLastJson(noisy) as Record<string, unknown>;
  assert.equal(p1['verdict'], 'approve');

  const wrapped = unwrapEnvelopeJson({
    type: 'result',
    result: '{"verdict":"request_changes","summary":"found bug","findings":[]}',
  }) as Record<string, unknown>;
  assert.equal(wrapped['verdict'], 'request_changes');
});

test('OpenAiCompatAdapter enforces forbidPaidApiKeys and calls OpenAI-compatible HTTP gateway', async () => {
  const adapter = new OpenAiCompatAdapter();

  await assert.rejects(
    () =>
      adapter.run(
        baseInv({
          dryRun: false,
          forbidPaidApiKeys: true,
          seat: {
            ...baseInv().seat,
            adapter: 'openai-compat',
            endpoint: {
              baseUrl: 'http://127.0.0.1:1/v1',
              apiKeyEnv: 'OPENAI_API_KEY',
            },
          },
        })
      ),
    /forbidPaidApiKeys=true/
  );

  // Spin up a real local OpenAI-compatible mock server.
  let seenAuth = '';
  let seenModel = '';
  const server = http.createServer((req, res) => {
    seenAuth = req.headers['authorization'] || '';
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
      seenModel = parsed.model || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  verdict: 'approve',
                  summary: 'Gateway review clean.',
                  findings: [],
                }),
              },
            },
          ],
        })
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  process.env['FH_TEST_GW_TOKEN'] = 'gw-local-token';

  try {
    const res = await adapter.run(
      baseInv({
        dryRun: false,
        forbidPaidApiKeys: false,
        seat: {
          ...baseInv().seat,
          adapter: 'openai-compat',
          model: 'gateway/model-x',
          endpoint: {
            baseUrl: `http://127.0.0.1:${port}/v1`,
            apiKeyEnv: 'FH_TEST_GW_TOKEN',
          },
        },
      })
    );
    assert.equal(res.ok, true);
    assert.equal(seenAuth, 'Bearer gw-local-token');
    assert.equal(seenModel, 'gateway/model-x');
    assert.equal((res.parsedJson as { verdict?: string })?.verdict, 'approve');
  } finally {
    delete process.env['FH_TEST_GW_TOKEN'];
    server.close();
  }
});
