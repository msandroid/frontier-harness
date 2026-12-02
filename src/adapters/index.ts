import { AgyAdapter } from './agy.js';
import { ClaudeAdapter } from './claude.js';
import { CodexAdapter } from './codex.js';
import { CustomCommandAdapter } from './command.js';
import { GeminiCliAdapter } from './gemini.js';
import { MockAdapter } from './mock.js';
import { OpenAiCompatAdapter } from './openai-compat.js';
import { registerAdapter } from './registry.js';

let initialized = false;

export function registerBuiltInAdapters(): void {
  if (initialized) return;
  registerAdapter(new ClaudeAdapter());
  registerAdapter(new AgyAdapter());
  registerAdapter(new GeminiCliAdapter());
  registerAdapter(new CodexAdapter());
  registerAdapter(new CustomCommandAdapter());
  registerAdapter(new OpenAiCompatAdapter());
  registerAdapter(new MockAdapter());
  initialized = true;
}

export * from './registry.js';
export {
  ClaudeAdapter,
  AgyAdapter,
  GeminiCliAdapter,
  CodexAdapter,
  CustomCommandAdapter,
  OpenAiCompatAdapter,
  MockAdapter,
};
