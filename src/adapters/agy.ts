import path from 'node:path';
import type { AdapterInvocation, AdapterRunResult } from '../types.js';
import { executeChildProcess, resolveBinary, type FrontierAdapter } from './registry.js';

export class AgyAdapter implements FrontierAdapter {
  readonly kind = 'agy' as const;
  readonly binaryName = 'agy';

  buildCommand(inv: AdapterInvocation): { cmd: string; args: string[] } {
    const cmd = resolveBinary(this.binaryName) || this.binaryName;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeRules = inv.readOnly
      ? inv.allowRules.filter((r) => !r.startsWith('write_file('))
      : inv.allowRules;

    const args: string[] = [
      '-p',
      inv.prompt,
      '--mode',
      inv.readOnly ? 'plan' : 'accept-edits',
      '--output-format',
      'json',
      '--print-timeout',
      `${inv.timeoutMin}m`,
      '--settings',
      JSON.stringify({ permissions: { allow: safeRules } }),
      '--log-file',
      path.join(inv.stateDir, `agy-${stamp}.internal.log`),
    ];
    if (inv.seat.model) {
      args.push('--model', inv.seat.model);
    }
    if (inv.schemaPath) {
      args.push('--json-schema', inv.schemaPath);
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
