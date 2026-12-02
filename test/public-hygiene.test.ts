import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PACKAGE_ROOT, redactSecrets } from '../src/index.js';

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const LOCAL_USER_PATH_RE = /(?:[A-Za-z]:\\Users\\[^\\\s"']+|\/Users\/[^/\s"']+|\/home\/[^/\s"']+)/;

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'dist', 'dist-test', '.harness'].includes(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

test('Public OSS hygiene: zero runtime deps, zero emojis, zero local user paths, zero secrets', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    license?: string;
    author?: string;
  };
  assert.deepEqual(pkg.dependencies || {}, {}, 'Runtime dependencies must remain strictly empty.');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.author, 'msandroid');

  const files = walkFiles(PACKAGE_ROOT);
  assert.ok(files.length > 20);

  for (const file of files) {
    if (file.endsWith('package-lock.json')) continue;
    const rel = path.relative(PACKAGE_ROOT, file).replaceAll('\\', '/');
    const content = fs.readFileSync(file, 'utf8');

    assert.ok(!EMOJI_RE.test(content), `Emoji detected in public repo file: ${rel}`);

    if (rel !== 'test/public-hygiene.test.ts') {
      assert.ok(
        !LOCAL_USER_PATH_RE.test(content),
        `Hardcoded local user home path detected in public repo file: ${rel}`
      );
    }

    if (!['test/security.test.ts', 'test/sch.test.ts'].includes(rel)) {
      const scan = redactSecrets(content);
      assert.equal(
        scan.count,
        0,
        `Potential secret pattern detected in public repo file: ${rel}`
      );
    }
  }
});
