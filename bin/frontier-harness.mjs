#!/usr/bin/env node
import { runCli } from '../dist/cli.js';

runCli(process.argv.slice(2)).then(
  (code) => {
    if (typeof code === 'number' && code !== 0) {
      process.exitCode = code;
    }
  },
  (err) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[ERROR] ${message}`);
    process.exitCode = 1;
  }
);
