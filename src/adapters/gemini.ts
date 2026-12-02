import type { AdapterInvocation, AdapterRunResult } from '../types.js';
import { executeChildProcess, resolveBinary, type FrontierAdapter } from './registry.js';

export class GeminiCliAdapter implements FrontierAdapter {
  readonly kind = 'gemini' as const;
  readonly binaryName = 'gemini';

  buildCommand(inv: AdapterInvocation): { cmd: string; args: string[] } {
    const cmd = resolveBinary(this.binaryName) || this.binaryName;
    const args: string[] = ['-p', inv.prompt, '--output-format', 'json'];
    if (inv.seat.model) {
      args.push('-m', inv.seat.model);
    }
    if (!inv.readOnly) {
      args.push('--approval-mode', 'auto_edit');
    }
    return { cmd, args };
  }

  async run(inv: AdapterInvocation): Promise<AdapterRunResult> {
    const { cmd, args } = this.buildCommand(inv);
    return executeChildProcess({
      cmd,
      args,
      cwd: inv.cwd,
      stateDir: inv.stateDir,
      seatName: inv.seatName,
      timeoutMin: inv.timeoutMin,
      dryRun: inv.dryRun,
      forbidPaidApiKeys: inv.forbidPaidApiKeys,
      extraEnv: inv.extraEnv,
    });
  }
}
