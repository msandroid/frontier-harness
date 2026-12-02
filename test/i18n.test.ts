import assert from 'node:assert/strict';
import test from 'node:test';
import { getCatalog, resolveLocale, t } from '../src/index.js';

const CJK_RE = /[\u3040-\u30FF\u4E00-\u9FFF]/;
const FORBIDDEN_MIXED_IN_JA = /\[(INFO|OK|WARN|ERROR|ALERT)\]|TAP TO START|\bMenu\b|\bStatus\b/i;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

test('i18n catalogs have exact key parity and zero mixed-language UI violations', () => {
  const en = getCatalog('en');
  const ja = getCatalog('ja');

  assert.deepEqual(Object.keys(en).sort(), Object.keys(ja).sort());

  for (const [k, v] of Object.entries(en)) {
    assert.ok(!CJK_RE.test(v), `English message "${k}" must not contain Japanese characters.`);
    assert.ok(!EMOJI_RE.test(v), `English message "${k}" must not contain emojis.`);
  }

  for (const [k, v] of Object.entries(ja)) {
    // Strip leading CLI subcommand syntax column and {placeholders} before checking Japanese prose.
    const withoutCmd = k.startsWith('helpCmd') ? v.replace(/^[a-z0-9-]+(?:\s+<[^>]+>)?\s+/, '') : v;
    const prose = withoutCmd.replace(/\{[^}]+\}/g, '');
    assert.ok(!FORBIDDEN_MIXED_IN_JA.test(prose), `Japanese message "${k}" contains forbidden mixed UI token: ${v}`);
    assert.ok(!EMOJI_RE.test(v), `Japanese message "${k}" must not contain emojis.`);
  }

  assert.equal(resolveLocale('ja'), 'ja');
  assert.equal(resolveLocale('ja_JP.UTF-8'), 'ja');
  assert.equal(resolveLocale('en'), 'en');
  assert.equal(t('en', 'tagOk'), '[OK]');
  assert.equal(t('ja', 'tagOk'), '[完了]');
});
