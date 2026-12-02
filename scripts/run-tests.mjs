import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const testDir = path.resolve('dist-test', 'test');
const files = fs
  .readdirSync(testDir)
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join(testDir, f));

if (files.length === 0) {
  console.error(`[ERROR] No compiled test files found in ${testDir}`);
  process.exit(1);
}

try {
  execFileSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
} catch (err) {
  const status = err && typeof err === 'object' && 'status' in err && typeof err.status === 'number' ? err.status : 1;
  process.exit(status);
}
