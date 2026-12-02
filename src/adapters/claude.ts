import type { AdapterInvocation, AdapterRunResult } from '../types.js';
import { executeChildProcess, resolveBinary, type FrontierAdapter } from './registry.js';

export class ClaudeAdapter implements FrontierAdapter {
  readonly kind = 'claude' as const;
  readonly binaryName = 'claude';

  buildCommand(inv: AdapterInvocation): { cmd: string; args: string[]; stdin?: string } {
    const cmd = resolveBinary(this.binaryName) || this.binaryName;
    const args: string[] = [
      '-p',
      inv.prompt,
      '--output-format',
      'json',
      '--permission-mode',
      inv.readOnly ? 'plan' : 'acceptEdits',
    ];
    if (inv.seat.model) {
      args.push('--model', inv.seat.model);
    }
    if (inv.readOnly) {
      args.push('--allowedTools', 'Read,Grep,Glob');
    }
    return { cmd, args };
  }

  async run(inv: AdapterInvocation): Promise<AdapterRunResult> {
    if (inv.readOnly && inv.seat.writes && inv.allowRules.some((r) => r.startsWith('write_file('))) {
      throw new Error('Security violation: read-only invocation cannot grant write_file permissions.');
    }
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
