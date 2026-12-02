import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { MCP_TOOLS, initRepository, startStdioMcpServer } from '../src/index.js';

function waitForResponse(out: PassThrough): Promise<string> {
  return new Promise((resolve) => {
    const onData = (chunk: Buffer) => {
      out.off('data', onData);
      resolve(chunk.toString('utf8'));
    };
    out.on('data', onData);
  });
}

test('stdio MCP server handles NDJSON initialize, tools/list, and tools/call end-to-end', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-mcp-ndjson-'));
  initRepository({ repoRoot: repo, baseBranch: 'main' });

  const input = new PassThrough();
  const output = new PassThrough();
  startStdioMcpServer({ input, output, defaultRepo: repo });

  try {
    const p1 = waitForResponse(output);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    const r1 = JSON.parse(await p1) as { result: { serverInfo: { name: string } } };
    assert.equal(r1.result.serverInfo.name, 'frontier-harness');

    const p2 = waitForResponse(output);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
    const r2 = JSON.parse(await p2) as { result: { tools: Array<{ name: string }> } };
    assert.equal(r2.result.tools.length, MCP_TOOLS.length);

    const p3 = waitForResponse(output);
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'harness_route',
          arguments: { repo, description: 'Design RBAC security architecture', riskTier: 'high' },
        },
      })}\n`
    );
    const r3 = JSON.parse(await p3) as { result: { content: Array<{ text: string }> } };
    const routeData = JSON.parse(r3.result.content[0]!.text) as { pattern: string; reviewersRequired: number };
    assert.equal(routeData.pattern, 'pattern_a_architect_editor');
    assert.equal(routeData.reviewersRequired, 2);

    const p4 = waitForResponse(output);
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'harness_cache_lint',
          arguments: { repo },
        },
      })}\n`
    );
    const r4 = JSON.parse(await p4) as { result: { content: Array<{ text: string }> } };
    const cacheData = JSON.parse(r4.result.content[0]!.text) as { ok: boolean };
    assert.equal(cacheData.ok, true);
  } finally {
    input.end();
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('stdio MCP server supports Content-Length LSP framing', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  startStdioMcpServer({ input, output });

  try {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' });
    const frame = `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`;
    const p = waitForResponse(output);
    input.write(frame);
    const raw = await p;
    assert.ok(raw.startsWith('Content-Length:'));
    const sep = raw.indexOf('\r\n\r\n');
    const parsed = JSON.parse(raw.slice(sep + 4)) as { id: number; result: Record<string, unknown> };
    assert.equal(parsed.id, 9);
    assert.deepEqual(parsed.result, {});
  } finally {
    input.end();
  }
});
