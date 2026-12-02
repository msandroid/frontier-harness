import path from 'node:path';
import type { AdapterInvocation, AdapterRunResult } from '../types.js';
import { executeChildProcess, resolveBinary, type FrontierAdapter } from './registry.js';

export class CodexAdapter implements FrontierAdapter {
  readonly kind = 'codex' as const;
  readonly binaryName = 'codex';

  buildCommand(inv: AdapterInvocation): {
    cmd: string;
    args: string[];
    stdin: string;
    outputFile: string;
  } {
    const cmd = resolveBinary(this.binaryName) || this.binaryName;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outputFile = path.join(inv.stateDir, `${inv.seatName}-${stamp}.last.json`);
    const sandbox = inv.readOnly ? 'read-only' : 'workspace-write';

    const args: string[] = ['exec', '-s', sandbox, '-C', inv.cwd, '-o', outputFile];
    if (inv.seat.model) {
      args.splice(1, 0, '-m', inv.seat.model);
    }
    if (inv.schemaPath) {
      args.push('--output-schema', inv.schemaPath);
    }
    args.push('-');

    return { cmd, args, stdin: inv.prompt, outputFile };
  }

  async run(inv: AdapterInvocation): Promise<AdapterRunResult> {
    const { cmd, args, stdin, outputFile } = this.buildCommand(inv);
    return executeChildProcess({
      cmd,
      args,
      cwd: inv.cwd,
      stdin,
      outputFile,
      stateDir: inv.stateDir,
      seatName: inv.seatName,
      timeoutMin: inv.timeoutMin,
      dryRun: inv.dryRun,
      forbidPaidApiKeys: inv.forbidPaidApiKeys,
      extraEnv: inv.extraEnv,
    });
  }
}
