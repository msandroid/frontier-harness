import fs from 'node:fs';
import type { AdapterInvocation, AdapterRunResult } from '../types.js';
import { PAID_API_KEY_VARS, redactSecrets } from '../security/scrub.js';
import { extractLastJson, type FrontierAdapter } from './registry.js';

/**
 * Opt-in OpenAI-Compatible HTTP / AI Gateway Adapter (Node 20+ native fetch, zero deps).
 *
 * Supports LiteLLM, Portkey, OpenRouter, Ollama, vLLM, and any OpenAI-compatible
 * `/chat/completions` endpoint. Refuses paid API keys whenever `forbidPaidApiKeys` is true.
 */
export class OpenAiCompatAdapter implements FrontierAdapter {
  readonly kind = 'openai-compat' as const;

  async run(inv: AdapterInvocation): Promise<AdapterRunResult> {
    const endpoint = inv.seat.endpoint;
    if (!endpoint || !endpoint.baseUrl) {
      throw new Error(`Seat "${inv.seatName}" uses openai-compat adapter without endpoint.baseUrl.`);
    }

    const keyEnv = endpoint.apiKeyEnv;
    if (
      inv.forbidPaidApiKeys &&
      keyEnv &&
      (PAID_API_KEY_VARS as readonly string[]).includes(keyEnv)
    ) {
      throw new Error(
        `Paid API key variable "${keyEnv}" is blocked because forbidPaidApiKeys=true.`
      );
    }

    const url = `${endpoint.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const preview = `POST ${url} (model=${inv.seat.model}, effort=${inv.seat.effort})`;

    if (inv.dryRun) {
      return {
        ok: true,
        exitCode: 0,
        stdout: `[DRY-RUN] ${preview}`,
        stderr: '',
        parsedJson: null,
        commandPreview: preview,
        durationSec: 0,
        redactedCount: 0,
      };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(endpoint.headers || {}),
    };

    if (keyEnv) {
      const token = process.env[keyEnv];
      if (!token) {
        throw new Error(`Required gateway token environment variable is not set: ${keyEnv}`);
      }
      headers['Authorization'] = `Bearer ${token}`;
    }

    const body: Record<string, unknown> = {
      model: inv.seat.model,
      messages: [
        {
          role: 'system',
          content: inv.readOnly
            ? 'You are a read-only engineering analyst. Return structured JSON when requested.'
            : 'You are an engineering assistant. Return structured JSON when requested.',
        },
        { role: 'user', content: inv.prompt },
      ],
      temperature: 0.1,
    };

    if (inv.schemaPath && fs.existsSync(inv.schemaPath)) {
      const schema = JSON.parse(fs.readFileSync(inv.schemaPath, 'utf8'));
      body['response_format'] = {
        type: 'json_schema',
        json_schema: {
          name: 'frontier_harness_output',
          strict: true,
          schema,
        },
      };
    }

    const start = Date.now();
    const controller = new AbortController();
    const timeoutMs = endpoint.timeoutMs ?? Math.max(10_000, inv.timeoutMin * 60_000);
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const rawText = await resp.text();
      const durationSec = Number(((Date.now() - start) / 1000).toFixed(2));
      const clean = redactSecrets(rawText);

      if (!resp.ok) {
        return {
          ok: false,
          exitCode: resp.status,
          stdout: '',
          stderr: `HTTP ${resp.status}: ${clean.text}`,
          parsedJson: null,
          commandPreview: preview,
          durationSec,
          redactedCount: clean.count,
        };
      }

      const json = JSON.parse(rawText) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = json.choices?.[0]?.message?.content || '';
      const cleanContent = redactSecrets(content);
      const parsedJson = extractLastJson(cleanContent.text);

      return {
        ok: true,
        exitCode: 0,
        stdout: cleanContent.text,
        stderr: '',
        parsedJson,
        commandPreview: preview,
        durationSec,
        redactedCount: clean.count + cleanContent.count,
      };
    } catch (err) {
      const durationSec = Number(((Date.now() - start) / 1000).toFixed(2));
      return {
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        parsedJson: null,
        commandPreview: preview,
        durationSec,
        redactedCount: 0,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
