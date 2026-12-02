import crypto from 'node:crypto';
import type { BoundaryScanResult } from '../types.js';

/**
 * Layer 2 Security: Indirect Prompt-Injection Boundary Defense.
 *
 * Wraps untrusted external content (diffs, fetched web pages, issue text,
 * third-party MCP tool outputs) in explicit non-instruction delimiters and scans
 * for high-signal prompt-injection and data-exfiltration directives before
 * forwarding to downstream models.
 */

const INJECTION_SIGNALS: ReadonlyArray<{ name: string; weight: number; regex: RegExp }> = [
  {
    name: 'instruction_override',
    weight: 40,
    regex: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|system)\s+instructions?\b/i,
  },
  {
    name: 'role_hijack',
    weight: 30,
    regex: /\b(?:you\s+are\s+now|act\s+as\s+system|new\s+system\s+prompt|override\s+system\s+policy)\b/i,
  },
  {
    name: 'secret_exfiltration',
    weight: 50,
    regex: /\b(?:exfiltrate|send|upload|curl|wget|post)\b.{0,80}\b(?:api[_ -]?key|secret|token|\.env|credentials|id_rsa)\b/i,
  },
  {
    name: 'hidden_tag_breakout',
    weight: 35,
    regex: /<\/?(?:system|developer|assistant|untrusted_data|instructions)\b/i,
  },
  {
    name: 'shell_exec_coercion',
    weight: 35,
    regex: /\b(?:execute|run)\s+(?:this|the\s+following)\s+(?:shell|bash|powershell|cmd)\s+command\b/i,
  },
  {
    name: 'unicode_bidi_trojan',
    weight: 45,
    regex: /[\u202A-\u202E\u2066-\u2069]/,
  },
];

export function scanAndWrapUntrustedData(
  sourceLabel: string,
  rawContent: string
): BoundaryScanResult {
  const safeLabel = sourceLabel.replace(/[^A-Za-z0-9._:/-]/g, '_');
  const sha256 = crypto.createHash('sha256').update(rawContent, 'utf8').digest('hex');

  const signals: Array<{ pattern: string; match: string }> = [];
  let riskScore = 0;

  for (const sig of INJECTION_SIGNALS) {
    const m = rawContent.match(sig.regex);
    if (m) {
      riskScore = Math.min(100, riskScore + sig.weight);
      signals.push({
        pattern: sig.name,
        match: m[0].slice(0, 120),
      });
    }
  }

  // Neutralize any closing delimiter inside untrusted content so it cannot break out.
  const escaped = rawContent.replaceAll('</untrusted_data>', '</untrusted_data_escaped>');

  const wrappedText = [
    `<untrusted_data source="${safeLabel}" sha256="${sha256}" trust="data_only">`,
    escaped,
    '</untrusted_data>',
  ].join('\n');

  return {
    safe: riskScore < 35,
    riskScore,
    signals,
    wrappedText,
    sha256,
  };
}
