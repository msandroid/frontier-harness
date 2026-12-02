import type { Locale } from '../types.js';
import { EN_MESSAGES, type MessageKey } from './en.js';
import { JA_MESSAGES } from './ja.js';

export type { MessageKey };

export function resolveLocale(explicit?: string): Locale {
  const raw = (explicit || process.env['FRONTIER_HARNESS_LANG'] || 'en').toLowerCase();
  if (raw === 'ja' || raw.startsWith('ja_') || raw.startsWith('ja-')) {
    return 'ja';
  }
  return 'en';
}

export function t(
  locale: Locale,
  key: MessageKey,
  vars?: Record<string, string | number>
): string {
  const catalog = locale === 'ja' ? JA_MESSAGES : EN_MESSAGES;
  let template: string = catalog[key];
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      template = template.replaceAll(`{${k}}`, String(v));
    }
  }
  return template;
}

export function getCatalog(locale: Locale): Record<MessageKey, string> {
  return locale === 'ja' ? JA_MESSAGES : EN_MESSAGES;
}
