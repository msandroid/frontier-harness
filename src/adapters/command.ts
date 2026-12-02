import type { AdapterInvocation, AdapterRunResult } from '../types.js';
import { executeChildProcess, resolveBinary, type FrontierAdapter } from './registry.js';

/**
 * Generic Custom CLI Command Adapter.
 * Allows external users to plug in any local CLI (e.g., aider, ollama, custom wrapper)
 * via `seat.customCommand` in `.frontier-harness.json`.
 */
export class CustomCommandAdapter implements FrontierAdapter {
  readonly kind = 'command' as const;

  buildCommand(inv: AdapterInvocation): { cmd: string; args: string[]; stdin?: string } {
    const cfg = inv.seat.customCommand;
    if (!cfg || !cfg.command) {
      throw new Error(`Seat "${inv.seatName}" uses adapter "command" without customCommand config.`);
    }
    const cmd = resolveBinary(cfg.command) || cfg.command;
    const args = (cfg.args || []).map((a) =>
      a
        .replaceAll('{prompt}', inv.prompt)
        .replaceAll('{cwd}', inv.cwd)
        .replaceAll('{model}', inv.seat.model || '')
        .replaceAll('{schema}', inv.schemaPath || '')
        .replaceAll('{mode}', inv.readOnly ? 'read-only' : 'write')
    );
    return {
      cmd,
      args,
      stdin: cfg.stdinPrompt ? inv.prompt : undefined,
    };
  }

  async run(inv: AdapterInvocation): Promise<AdapterRunResult> {
    const { cmd, args, stdin } = this.buildCommand(inv);
    return executeChildProcess({
      cmd,
      args,
      cwd: inv.cwd,
      stdin,
      stateDir: inv.stateDir,
      seatName: inv.seatName,
      timeoutMin: inv.timeoutMin,
      dryRun: inv.dryRun,
      forbidPaidApiKeys: inv.forbidPaidApiKeys,
      extraEnv: inv.extraEnv,
    });
  }
}
