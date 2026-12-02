import fs from 'node:fs';
import path from 'node:path';
import type { AdapterKind, EffortLevel, Locale, RiskTier } from './types.js';
import { resolveLocale, t } from './i18n/index.js';
import {
  EXAMPLES_DIR,
  listBuiltInProfiles,
  loadRepoConfig,
  validateTaskId,
} from './core/config.js';
import { lintPromptCache } from './core/cache.js';
import { routeTask } from './core/router.js';
import { listTaskStates, loadTaskState, saveTaskState } from './core/sch.js';
import { listGitWorktrees } from './core/worktree.js';
import { computeTelemetryStats, readTelemetry } from './core/telemetry.js';
import { loadEvalSuite, runEvalSuite } from './core/eval.js';
import { decideApproval, enqueueApproval, loadApprovals } from './security/hitl.js';
import {
  createTaskHandoff,
  initRepository,
  reviewTask,
  runModelCouncil,
  runParallelResearch,
  runPollEvaluation,
  runTaskExecution,
  verifyTask,
} from './core/orchestrator.js';
import { resolveBinary } from './adapters/registry.js';
import { startStdioMcpServer } from './mcp/server.js';

export interface ParsedCliArgs {
  pos: string[];
  opt: Record<string, string | boolean>;
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const pos: string[] = [];
  const opt: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        opt[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          opt[key] = true;
        } else {
          opt[key] = next;
          i += 1;
        }
      }
    } else if (a === '-h') {
      opt['help'] = true;
    } else {
      pos.push(a);
    }
  }
  return { pos, opt };
}

function strOpt(opt: Record<string, string | boolean>, key: string): string | undefined {
  const v = opt[key];
  return typeof v === 'string' ? v : undefined;
}

function numOpt(opt: Record<string, string | boolean>, key: string, fallback = 0): number {
  const v = opt[key];
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function boolOpt(opt: Record<string, string | boolean>, key: string): boolean {
  const v = opt[key];
  return v === true || v === 'true' || v === '1';
}

function printHelp(locale: Locale): void {
  const lines = [
    t(locale, 'helpTitle'),
    '',
    t(locale, 'helpUsage'),
    '',
    t(locale, 'helpCommandsHeader'),
    `  ${t(locale, 'helpCmdInit')}`,
    `  ${t(locale, 'helpCmdNew')}`,
    `  ${t(locale, 'helpCmdRoute')}`,
    `  ${t(locale, 'helpCmdResearch')}`,
    `  ${t(locale, 'helpCmdRun')}`,
    `  ${t(locale, 'helpCmdVerify')}`,
    `  ${t(locale, 'helpCmdReview')}`,
    `  ${t(locale, 'helpCmdCouncil')}`,
    `  ${t(locale, 'helpCmdPoll')}`,
    `  ${t(locale, 'helpCmdCacheLint')}`,
    `  ${t(locale, 'helpCmdApprove')}`,
    `  ${t(locale, 'helpCmdStatus')}`,
    `  ${t(locale, 'helpCmdStats')}`,
    `  ${t(locale, 'helpCmdEval')}`,
    `  ${t(locale, 'helpCmdProfiles')}`,
    `  ${t(locale, 'helpCmdDoctor')}`,
    `  ${t(locale, 'helpCmdMcp')}`,
  ];
  console.log(lines.join('\n'));
}

function emit(data: unknown, asJson: boolean, humanText: string): void {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(humanText);
  }
}

export async function runCli(argv: string[]): Promise<number> {
  const { pos, opt } = parseCliArgs(argv);
  const repoRoot = path.resolve(strOpt(opt, 'repo') || process.cwd());
  let configLang: Locale | undefined;
  try {
    configLang = loadRepoConfig(repoRoot).lang;
  } catch {
    configLang = undefined;
  }
  const locale = resolveLocale(strOpt(opt, 'lang') || configLang);
  const asJson = boolOpt(opt, 'json');
  const cmd = pos[0];

  if (!cmd || cmd === 'help' || boolOpt(opt, 'help')) {
    printHelp(locale);
    return 0;
  }

  try {
    switch (cmd) {
      case 'init': {
        const res = initRepository({
          repoRoot,
          baseBranch: strOpt(opt, 'base'),
          profile: strOpt(opt, 'profile'),
          lang: strOpt(opt, 'lang') ? locale : undefined,
          force: boolOpt(opt, 'force'),
          withTemplates: !boolOpt(opt, 'no-templates'),
        });
        emit(
          res,
          asJson,
          `${t(locale, 'tagOk')} ${t(locale, 'msgInitCreated', { path: res.configPath })}` +
            (res.agentsPath ? `\n${t(locale, 'tagInfo')} ${res.agentsPath}` : '') +
            (res.skillPath ? `\n${t(locale, 'tagInfo')} ${res.skillPath}` : '')
        );
        return 0;
      }

      case 'new': {
        const taskId = pos[1];
        if (!taskId) throw new Error(t(locale, 'errInvalidTaskId'));
        validateTaskId(taskId);
        const tierRaw = strOpt(opt, 'tier');
        if (tierRaw && !['low', 'mid', 'high'].includes(tierRaw)) {
          throw new Error(t(locale, 'errUnknownTier', { tier: tierRaw }));
        }
        const res = createTaskHandoff({
          repoRoot,
          taskId,
          title: strOpt(opt, 'title') || pos.slice(2).join(' ') || taskId,
          seat: strOpt(opt, 'seat'),
          tier: (tierRaw as RiskTier | undefined) || 'mid',
          lane: strOpt(opt, 'lane'),
          effort: strOpt(opt, 'effort') as EffortLevel | undefined,
          model: strOpt(opt, 'model'),
          locale,
        });
        emit(
          res,
          asJson,
          `${t(locale, 'tagOk')} ${t(locale, 'msgTaskCreated', { path: res.handoffPath })}`
        );
        return 0;
      }

      case 'route': {
        const config = loadRepoConfig(repoRoot);
        const description = strOpt(opt, 'task') || pos.slice(1).join(' ');
        if (!description) throw new Error(t(locale, 'errQuestionRequired'));
        const rec = routeTask(config, {
          description,
          riskTier: strOpt(opt, 'tier') as RiskTier | undefined,
          parallelizable: boolOpt(opt, 'parallel'),
          ambiguousDecision: boolOpt(opt, 'ambiguous'),
          failedAttempts: numOpt(opt, 'failures', 0),
          primaryQuotaPct: numOpt(opt, 'quota', 0),
        });
        emit(
          rec,
          asJson,
          [
            `${t(locale, 'tagInfo')} pattern=${rec.pattern} tier=${rec.riskTier}/${rec.routingTier} seat=${rec.seat} (${rec.vendor}/${rec.model || 'default'}) effort=${rec.effort} quota=${rec.quotaMode} reviewers=${rec.reviewersRequired}`,
            `${t(locale, 'tagInfo')} ${rec.rationale}`,
          ].join('\n')
        );
        return 0;
      }

      case 'research': {
        const taskId = pos[1];
        if (!taskId) throw new Error(t(locale, 'errInvalidTaskId'));
        const objective = strOpt(opt, 'objective') || pos.slice(2).join(' ') || `Explore codebase for ${taskId}`;
        const scopes = (strOpt(opt, 'scopes') || '.')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const res = await runParallelResearch({
          repoRoot,
          taskId,
          objective,
          scopes,
          seat: strOpt(opt, 'seat'),
          complexity: strOpt(opt, 'complexity') as 'simple' | 'comparative' | 'deep' | undefined,
          dryRun: boolOpt(opt, 'dry-run'),
          timeoutMin: numOpt(opt, 'timeout', 15),
          adapterOverride: strOpt(opt, 'adapter') as AdapterKind | undefined,
        });
        emit(
          res,
          asJson,
          `${t(locale, 'tagOk')} ${taskId} (${res.evidenceId}): ${res.workerRuns.length} worker(s), ${res.merged.citations.length} citation(s)`
        );
        return 0;
      }

      case 'run': {
        const taskId = pos[1];
        if (!taskId) throw new Error(t(locale, 'errInvalidTaskId'));
        const res = await runTaskExecution({
          repoRoot,
          taskId,
          seat: strOpt(opt, 'seat'),
          baseBranch: strOpt(opt, 'base'),
          timeoutMin: numOpt(opt, 'timeout', 30),
          dryRun: boolOpt(opt, 'dry-run'),
          primaryQuotaPct: numOpt(opt, 'quota', 0),
          adapterOverride: strOpt(opt, 'adapter') as AdapterKind | undefined,
        });
        emit(
          res,
          asJson,
          `${res.ok ? t(locale, 'tagOk') : t(locale, 'tagError')} ${taskId} -> ${res.worktreePath} (${res.evidenceId})`
        );
        return res.ok ? 0 : 1;
      }

      case 'verify': {
        const taskId = pos[1];
        if (!taskId) throw new Error(t(locale, 'errInvalidTaskId'));
        const cmdArg = strOpt(opt, 'cmd');
        const res = verifyTask({
          repoRoot,
          taskId,
          commandsOverride: cmdArg ? [cmdArg] : undefined,
        });
        emit(
          res,
          asJson,
          res.passed
            ? `${t(locale, 'tagOk')} ${t(locale, 'msgVerifyPassed', { id: taskId, evidenceId: res.evidenceId })}`
            : `${t(locale, 'tagError')} ${t(locale, 'msgVerifyFailed', { id: taskId, evidenceId: res.evidenceId })}`
        );
        return res.passed ? 0 : 1;
      }

      case 'review': {
        const taskId = pos[1];
        if (!taskId) throw new Error(t(locale, 'errInvalidTaskId'));
        const res = await reviewTask({
          repoRoot,
          taskId,
          primaryQuotaPct: numOpt(opt, 'quota', 0),
          skipVerifyCheck: boolOpt(opt, 'skip-verify-check'),
          dryRun: boolOpt(opt, 'dry-run'),
          timeoutMin: numOpt(opt, 'timeout', 15),
          adapterOverride: strOpt(opt, 'adapter') as AdapterKind | undefined,
          extraPromptHint: strOpt(opt, 'hint'),
        });
        if (res.skipped) {
          emit(res, asJson, `${t(locale, 'tagInfo')} ${t(locale, 'msgReviewSkippedLow')}`);
          return 0;
        }
        if (res.verdict === 'approve') {
          emit(
            res,
            asJson,
            `${t(locale, 'tagOk')} ${t(locale, 'msgReviewPassed', {
              id: taskId,
              reviewers: res.reviewers.join(', '),
            })}`
          );
          return 0;
        }
        emit(
          res,
          asJson,
          `${t(locale, 'tagWarn')} ${t(locale, 'msgReviewChangesRequested', {
            id: taskId,
            count: res.findingsCount,
          })}`
        );
        return 1;
      }

      case 'council': {
        const question = strOpt(opt, 'question') || pos.slice(1).join(' ');
        if (!question) throw new Error(t(locale, 'errQuestionRequired'));
        const seats = strOpt(opt, 'seats')
          ?.split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const res = await runModelCouncil({
          repoRoot,
          question,
          seats,
          dryRun: boolOpt(opt, 'dry-run'),
          timeoutMin: numOpt(opt, 'timeout', 15),
          adapterOverride: strOpt(opt, 'adapter') as AdapterKind | undefined,
        });
        emit(
          res,
          asJson,
          [
            `${t(locale, 'tagWarn')} ${t(locale, 'msgCouncilWarning')}`,
            `${t(locale, 'tagOk')} consensus=${res.consensus.length} divergence=${res.divergence.length} minority=${res.minorityInsights.length}`,
          ].join('\n')
        );
        return 0;
      }

      case 'poll': {
        const rubric = strOpt(opt, 'rubric') || 'Evaluate correctness, safety, and clarity.';
        const fileArg = strOpt(opt, 'file');
        const subjectContent = fileArg
          ? fs.readFileSync(path.resolve(repoRoot, fileArg), 'utf8')
          : strOpt(opt, 'text') || pos.slice(1).join(' ');
        if (!subjectContent) throw new Error(t(locale, 'errQuestionRequired'));
        const seats = strOpt(opt, 'seats')
          ?.split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const res = await runPollEvaluation({
          repoRoot,
          rubric,
          subjectContent,
          seats,
          passThreshold: numOpt(opt, 'threshold', 7.0),
          dryRun: boolOpt(opt, 'dry-run'),
          timeoutMin: numOpt(opt, 'timeout', 10),
          adapterOverride: strOpt(opt, 'adapter') as AdapterKind | undefined,
        });
        const lines = [
          `${res.passed ? t(locale, 'tagOk') : t(locale, 'tagWarn')} votes=${res.passVotes}/${res.totalVotes} median=${res.medianScore} mean=${res.meanScore} vendors=${res.vendorCount}`,
        ];
        if (res.biasWarning) {
          lines.push(`${t(locale, 'tagWarn')} ${t(locale, 'msgPollBiasWarning')}`);
        }
        emit(res, asJson, lines.join('\n'));
        return res.passed ? 0 : 1;
      }

      case 'cache-lint': {
        const config = loadRepoConfig(repoRoot);
        const report = lintPromptCache(config);
        const lines = [
          report.ok
            ? `${t(locale, 'tagOk')} ${t(locale, 'msgCacheLintPass', {
                hash: report.prefixHash,
                tokens: report.estimatedPrefixTokens,
              })}`
            : `${t(locale, 'tagError')} ${t(locale, 'msgCacheLintFail', { count: report.issues.length })}`,
          ...report.issues.map((i) => `  - [${i.severity}] ${i.code} (${i.location}): ${i.detail}`),
        ];
        emit(report, asJson, lines.join('\n'));
        return report.ok ? 0 : 1;
      }

      case 'approve': {
        const sub = pos[1];
        if (sub === 'enqueue') {
          const taskId = pos[2] || strOpt(opt, 'task') || '';
          validateTaskId(taskId);
          const action = strOpt(opt, 'action') || 'pr-merge';
          const reason = strOpt(opt, 'reason') || 'Human approval requested.';
          const item = enqueueApproval(repoRoot, { taskId, action, reason });
          emit(
            item,
            asJson,
            `${t(locale, 'tagOk')} ${t(locale, 'msgApprovalQueued', {
              approvalId: item.id,
              taskId: item.taskId,
              action: item.action,
            })}`
          );
          return 0;
        }
        if (sub === 'accept' || sub === 'reject') {
          const approvalId = pos[2];
          if (!approvalId) throw new Error('Approval ID is required (e.g. APR-001).');
          const decision = sub === 'accept' ? 'approved' : 'rejected';
          const by = strOpt(opt, 'by') || process.env['USER'] || process.env['USERNAME'] || 'owner';
          const item = decideApproval(repoRoot, approvalId, decision, by, strOpt(opt, 'note'));
          if (decision === 'approved') {
            const st = loadTaskState(repoRoot, item.taskId);
            if (st.status === 'awaiting_approval' || st.status === 'escalated_human') {
              saveTaskState(repoRoot, item.taskId, { status: 'approved' }, `Human approved ${item.id}`);
            }
          }
          const statusLabel =
            locale === 'ja'
              ? item.status === 'approved'
                ? '承認済み'
                : item.status === 'rejected'
                  ? '却下'
                  : '承認待ち'
              : item.status;
          emit(
            item,
            asJson,
            `${t(locale, 'tagOk')} ${t(locale, 'msgApprovalDecided', {
              approvalId: item.id,
              status: statusLabel,
            })}`
          );
          return 0;
        }

        const list = loadApprovals(repoRoot);
        if (list.length === 0) {
          emit(list, asJson, `${t(locale, 'tagInfo')} ${t(locale, 'msgNoApprovals', { repo: repoRoot })}`);
          return 0;
        }
        emit(
          list,
          asJson,
          list.map((a) => `${a.id} | ${a.status} | ${a.taskId} | ${a.action} | ${a.reason}`).join('\n')
        );
        return 0;
      }

      case 'status': {
        const config = loadRepoConfig(repoRoot);
        const tasks = listTaskStates(config.repoRoot);
        const worktrees = listGitWorktrees(config.repoRoot);
        const approvals = loadApprovals(config.repoRoot).filter((a) => a.status === 'pending');
        const payload = {
          project: config.project,
          profile: config.profile,
          forbidPaidApiKeys: config.forbidPaidApiKeys,
          wipLimit: config.wipLimit,
          tasks,
          worktrees,
          pendingApprovals: approvals,
        };
        if (tasks.length === 0) {
          emit(payload, asJson, `${t(locale, 'tagInfo')} ${t(locale, 'msgNoTasks', { repo: config.repoRoot })}`);
          return 0;
        }
        const lines = tasks.map(
          (s) =>
            `${s.id} | ${s.status} | lane=${s.lane} tier=${s.tier} seat=${s.seat} ev=${s.evidenceIndex.length} active=${s.activeEvidenceIds.join(',') || '-'}`
        );
        emit(payload, asJson, lines.join('\n'));
        return 0;
      }

      case 'stats': {
        const last = numOpt(opt, 'last', 20);
        const entries = readTelemetry(repoRoot, last);
        const summary = computeTelemetryStats(entries);
        if (summary.totalEvents === 0) {
          emit(summary, asJson, `${t(locale, 'tagInfo')} ${t(locale, 'msgNoTelemetry')}`);
          return 0;
        }
        emit(
          summary,
          asJson,
          `${t(locale, 'tagInfo')} events=${summary.totalEvents} tasks=${summary.uniqueTasks} pass=${summary.passRatePct}% avgDur=${summary.avgDurationSec}s avgRejects=${summary.avgRejectRounds}`
        );
        return 0;
      }

      case 'eval': {
        const config = loadRepoConfig(repoRoot);
        const suitePath =
          strOpt(opt, 'suite') || pos[1] || path.join(EXAMPLES_DIR, 'eval-20-tasks.json');
        const suite = loadEvalSuite(suitePath);
        const report = runEvalSuite({ config, suite, cwd: config.repoRoot });
        emit(
          report,
          asJson,
          `${report.multiModelBeatsBaseline ? t(locale, 'tagOk') : t(locale, 'tagWarn')} ${report.suiteName}: ${report.passedTasks}/${report.totalTasks} (${report.passRatePct}%) | baseline=$${report.baselineTotalCostUsd} multi=$${report.multiModelTotalCostUsd} savings=${report.estimatedSavingsPct}%`
        );
        return report.passRatePct >= 80 ? 0 : 1;
      }

      case 'profiles': {
        const list = listBuiltInProfiles();
        emit(
          list,
          asJson,
          list
            .map(
              (p) =>
                `${p.id} | forbidPaidApiKeys=${p.forbidPaidApiKeys} | seats=${Object.keys(p.seats).length} | ${p.name}`
            )
            .join('\n')
        );
        return 0;
      }

      case 'doctor': {
        const config = loadRepoConfig(repoRoot);
        const tools = ['node', 'git', 'claude', 'agy', 'codex', 'gemini'];
        const detected = Object.fromEntries(tools.map((tool) => [tool, resolveBinary(tool)]));
        const payload = {
          nodeVersion: process.version,
          platform: process.platform,
          repoRoot: config.repoRoot,
          profile: config.profile,
          forbidPaidApiKeys: config.forbidPaidApiKeys,
          tools: detected,
        };
        const lines = [
          `${t(locale, 'tagOk')} ${t(locale, 'msgDoctorOk')}`,
          ...Object.entries(detected).map(
            ([k, v]) => `  - ${k}: ${v ? v : '(not found)'}`
          ),
        ];
        emit(payload, asJson, lines.join('\n'));
        return 0;
      }

      case 'mcp': {
        startStdioMcpServer({ defaultRepo: repoRoot });
        await new Promise(() => {
          // Keep process alive until stdin closes.
        });
        return 0;
      }

      default:
        console.error(`${t(locale, 'tagError')} ${t(locale, 'errUnknownCommand', { cmd })}`);
        return 1;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) {
      console.error(JSON.stringify({ ok: false, error: message }));
    } else {
      console.error(`${t(locale, 'tagError')} ${message}`);
    }
    return 1;
  }
}
