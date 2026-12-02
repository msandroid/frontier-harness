/**
 * Layer 3 Security: Paid API Key Scrubbing & Secret Redaction.
 *
 * By default (`forbidPaidApiKeys: true`), paid metered API keys are stripped from
 * child-process environments so local subscription CLIs never silently fall back
 * to billed per-token endpoints. All logs and archived SCH evidence are scrubbed
 * for common secret patterns before writing to disk.
 */

export const PAID_API_KEY_VARS = [
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'ANTHROPIC_API_KEY',
  'CLAUDE_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_GENAI_API_KEY',
  'XAI_API_KEY',
  'CURSOR_API_KEY',
  'FAL_KEY',
  'OPENROUTER_API_KEY',
  'DEEPSEEK_API_KEY',
  'MISTRAL_API_KEY',
  'COHERE_API_KEY',
  'TOGETHER_API_KEY',
  'GROQ_API_KEY',
] as const;

const SECRET_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: 'openai_key', regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: 'anthropic_key', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'google_api_key', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { name: 'github_pat', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g },
  { name: 'github_fine_pat', regex: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g },
  { name: 'aws_access_key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'bearer_token', regex: /(Authorization:\s*Bearer\s+)[A-Za-z0-9._-]{16,}/gi },
  { name: 'private_key_block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
];

export interface ScrubbedEnvResult {
  env: NodeJS.ProcessEnv;
  removedKeys: string[];
}

export function buildSafeChildEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: { forbidPaidApiKeys: boolean; extraEnv?: Record<string, string> }
): ScrubbedEnvResult {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const removedKeys: string[] = [];

  if (options.forbidPaidApiKeys) {
    for (const key of PAID_API_KEY_VARS) {
      if (key in env) {
        delete env[key];
        removedKeys.push(key);
      }
    }
  }

  if (options.extraEnv) {
    for (const [k, v] of Object.entries(options.extraEnv)) {
      if (options.forbidPaidApiKeys && (PAID_API_KEY_VARS as readonly string[]).includes(k)) {
        removedKeys.push(k);
        continue;
      }
      env[k] = v;
    }
  }

  return { env, removedKeys };
}

export function redactSecrets(input: string): { text: string; count: number } {
  let text = input;
  let count = 0;

  for (const { name, regex } of SECRET_PATTERNS) {
    const fresh = new RegExp(regex.source, regex.flags);
    text = text.replace(fresh, (match, prefix?: string) => {
      count += 1;
      if (name === 'bearer_token' && typeof prefix === 'string') {
        return `${prefix}[REDACTED:${name}]`;
      }
      return `[REDACTED:${name}]`;
    });
  }

  return { text, count };
}
