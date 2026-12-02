import type { Readable, Writable } from 'node:stream';
import { loadRepoConfig } from '../core/config.js';
import { lintPromptCache } from '../core/cache.js';
import { routeTask } from '../core/router.js';
import { buildSchPromptPacket, listTaskStates } from '../core/sch.js';
import { computeTelemetryStats, readTelemetry } from '../core/telemetry.js';
import { listGitWorktrees } from '../core/worktree.js';
import { planResearchWorkers } from '../core/research.js';
import { scanAndWrapUntrustedData } from '../security/boundary.js';
import { enqueueApproval, loadApprovals } from '../security/hitl.js';
import {
  createTaskHandoff,
  reviewTask,
  runModelCouncil,
  runPollEvaluation,
  verifyTask,
} from '../core/orchestrator.js';
import type { RiskTier } from '../types.js';

/**
 * Zero-Dependency stdio MCP Server (JSON-RPC 2.0).
 *
 * Supports both newline-delimited JSON (MCP 2024-11+ stdio spec) and
 * Content-Length framed messages so any coding agent host (Claude Code,
 * Codex, Antigravity, Cursor, VS Code) can attach natively.
 */

const SERVER_INFO = {
  name: 'frontier-harness',
  version: '0.1.0',
};

const PROTOCOL_VERSION = '2024-11-05';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'harness_status',
    description: 'Inspect active tasks, SCH states, git worktrees, and lane WIP limits in a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository path (defaults to cwd).' },
      },
    },
  },
  {
    name: 'harness_route',
    description: 'Recommend strategy pattern (A/B/C/D/E), risk tier, seat, effort level, and quota override.',
    inputSchema: {
      type: 'object',
      required: ['description'],
      properties: {
        repo: { type: 'string' },
        description: { type: 'string' },
        riskTier: { type: 'string', enum: ['low', 'mid', 'high'] },
        parallelizable: { type: 'boolean' },
        ambiguousDecision: { type: 'boolean' },
        failedAttempts: { type: 'integer' },
        primaryQuotaPct: { type: 'number' },
      },
    },
  },
  {
    name: 'harness_cache_lint',
    description: 'Audit static prefix files, JSON key order, and task sessions for prompt-cache breakage.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
      },
    },
  },
  {
    name: 'harness_new_task',
    description: 'Create a decoupled task handoff spec and initialize SCH state.',
    inputSchema: {
      type: 'object',
      required: ['taskId', 'title'],
      properties: {
        repo: { type: 'string' },
        taskId: { type: 'string' },
        title: { type: 'string' },
        seat: { type: 'string' },
        tier: { type: 'string', enum: ['low', 'mid', 'high'] },
        lane: { type: 'string' },
      },
    },
  },
  {
    name: 'harness_sch_packet',
    description: 'Build a cache-safe Semantic Context Handoff packet with on-demand re-injected failure evidence.',
    inputSchema: {
      type: 'object',
      required: ['taskId'],
      properties: {
        repo: { type: 'string' },
        taskId: { type: 'string' },
      },
    },
  },
  {
    name: 'harness_verify',
    description: 'Run deterministic verification commands for a task and archive results as SCH evidence.',
    inputSchema: {
      type: 'object',
      required: ['taskId'],
      properties: {
        repo: { type: 'string' },
        taskId: { type: 'string' },
        commands: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'harness_research_plan',
    description: 'Plan non-overlapping read-only Orchestrator-Worker assignments with explicit tool-call budgets.',
    inputSchema: {
      type: 'object',
      required: ['objective', 'scopes'],
      properties: {
        objective: { type: 'string' },
        scopes: { type: 'array', items: { type: 'string' } },
        complexity: { type: 'string', enum: ['simple', 'comparative', 'deep'] },
      },
    },
  },
  {
    name: 'harness_boundary_scan',
    description: 'Scan untrusted external text for indirect prompt-injection signals and wrap in data-only delimiters.',
    inputSchema: {
      type: 'object',
      required: ['source', 'content'],
      properties: {
        source: { type: 'string' },
        content: { type: 'string' },
      },
    },
  },
  {
    name: 'harness_review',
    description: 'Run asymmetric read-only cross-vendor triage review on a verified task.',
    inputSchema: {
      type: 'object',
      required: ['taskId'],
      properties: {
        repo: { type: 'string' },
        taskId: { type: 'string' },
        primaryQuotaPct: { type: 'number' },
        dryRun: { type: 'boolean' },
      },
    },
  },
  {
    name: 'harness_council',
    description: 'Run parallel multi-vendor Model Council synthesis for an ambiguous architectural decision.',
    inputSchema: {
      type: 'object',
      required: ['question'],
      properties: {
        repo: { type: 'string' },
        question: { type: 'string' },
        dryRun: { type: 'boolean' },
      },
    },
  },
  {
    name: 'harness_poll',
    description: 'Run diverse lightweight Panel of LLM Evaluators (PoLL) on an artifact and rubric.',
    inputSchema: {
      type: 'object',
      required: ['rubric', 'subjectContent'],
      properties: {
        repo: { type: 'string' },
        rubric: { type: 'string' },
        subjectContent: { type: 'string' },
        dryRun: { type: 'boolean' },
      },
    },
  },
  {
    name: 'harness_approve_queue',
    description: 'List or enqueue Human-in-the-Loop approval gates for irreversible actions.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        enqueue: {
          type: 'object',
          properties: {
            taskId: { type: 'string' },
            action: { type: 'string' },
            reason: { type: 'string' },
          },
        },
      },
    },
  },
  {
    name: 'harness_stats',
    description: 'Summarize telemetry JSONL metrics for the last N events.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        last: { type: 'integer' },
      },
    },
  },
];

export async function dispatchMcpTool(
  toolName: string,
  args: Record<string, unknown>,
  defaultRepo: string
): Promise<unknown> {
  const repo = typeof args['repo'] === 'string' && args['repo'] ? args['repo'] : defaultRepo;

  switch (toolName) {
    case 'harness_status': {
      const config = loadRepoConfig(repo);
      return {
        project: config.project,
        profile: config.profile,
        forbidPaidApiKeys: config.forbidPaidApiKeys,
        wipLimit: config.wipLimit,
        tasks: listTaskStates(config.repoRoot),
        worktrees: listGitWorktrees(config.repoRoot),
        pendingApprovals: loadApprovals(config.repoRoot).filter((a) => a.status === 'pending'),
      };
    }
    case 'harness_route': {
      const config = loadRepoConfig(repo);
      return routeTask(config, {
        description: String(args['description'] || ''),
        riskTier: args['riskTier'] as RiskTier | undefined,
        parallelizable: Boolean(args['parallelizable']),
        ambiguousDecision: Boolean(args['ambiguousDecision']),
        failedAttempts: typeof args['failedAttempts'] === 'number' ? args['failedAttempts'] : 0,
        primaryQuotaPct: typeof args['primaryQuotaPct'] === 'number' ? args['primaryQuotaPct'] : 0,
      });
    }
    case 'harness_cache_lint': {
      const config = loadRepoConfig(repo);
      return lintPromptCache(config);
    }
    case 'harness_new_task': {
      return createTaskHandoff({
        repoRoot: repo,
        taskId: String(args['taskId'] || ''),
        title: String(args['title'] || ''),
        seat: typeof args['seat'] === 'string' ? args['seat'] : undefined,
        tier: args['tier'] as RiskTier | undefined,
        lane: typeof args['lane'] === 'string' ? args['lane'] : undefined,
      });
    }
    case 'harness_sch_packet': {
      const config = loadRepoConfig(repo);
      const taskId = String(args['taskId'] || '');
      return buildSchPromptPacket({
        repoRoot: config.repoRoot,
        taskId,
        config,
        handoffRelPath: `docs/handoff/${taskId}.md`,
      });
    }
    case 'harness_verify': {
      return verifyTask({
        repoRoot: repo,
        taskId: String(args['taskId'] || ''),
        commandsOverride: Array.isArray(args['commands'])
          ? (args['commands'] as string[])
          : undefined,
      });
    }
    case 'harness_research_plan': {
      return planResearchWorkers({
        objective: String(args['objective'] || ''),
        scopes: Array.isArray(args['scopes']) ? (args['scopes'] as string[]) : ['.'],
        complexity: args['complexity'] as 'simple' | 'comparative' | 'deep' | undefined,
      });
    }
    case 'harness_boundary_scan': {
      return scanAndWrapUntrustedData(
        String(args['source'] || 'external'),
        String(args['content'] || '')
      );
    }
    case 'harness_review': {
      return reviewTask({
        repoRoot: repo,
        taskId: String(args['taskId'] || ''),
        primaryQuotaPct: typeof args['primaryQuotaPct'] === 'number' ? args['primaryQuotaPct'] : 0,
        dryRun: Boolean(args['dryRun']),
      });
    }
    case 'harness_council': {
      return runModelCouncil({
        repoRoot: repo,
        question: String(args['question'] || ''),
        dryRun: Boolean(args['dryRun']),
      });
    }
    case 'harness_poll': {
      return runPollEvaluation({
        repoRoot: repo,
        rubric: String(args['rubric'] || ''),
        subjectContent: String(args['subjectContent'] || ''),
        dryRun: Boolean(args['dryRun']),
      });
    }
    case 'harness_approve_queue': {
      const eq = args['enqueue'] as { taskId?: string; action?: string; reason?: string } | undefined;
      if (eq && eq.taskId && eq.action) {
        return enqueueApproval(repo, {
          taskId: eq.taskId,
          action: eq.action,
          reason: eq.reason || 'Queued via MCP',
        });
      }
      return loadApprovals(repo);
    }
    case 'harness_stats': {
      const last = typeof args['last'] === 'number' ? args['last'] : 20;
      return computeTelemetryStats(readTelemetry(repo, last));
    }
    default:
      throw new Error(`Unknown MCP tool: ${toolName}`);
  }
}

export async function handleJsonRpcRequest(
  req: JsonRpcRequest,
  defaultRepo: string
): Promise<Record<string, unknown> | null> {
  if (req.method === 'notifications/initialized') {
    return null;
  }

  const id = req.id ?? null;

  try {
    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: {},
          },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: MCP_TOOLS },
      };
    }

    if (req.method === 'tools/call') {
      const params = req.params || {};
      const name = String(params['name'] || '');
      const toolArgs = (params['arguments'] as Record<string, unknown>) || {};
      const output = await dispatchMcpTool(name, toolArgs, defaultRepo);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32000,
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

export function startStdioMcpServer(options?: {
  input?: Readable;
  output?: Writable;
  defaultRepo?: string;
}): void {
  const input: Readable = options?.input || process.stdin;
  const output: Writable = options?.output || process.stdout;
  const defaultRepo = options?.defaultRepo || process.cwd();

  let buffer = Buffer.alloc(0);
  let framingMode: 'unknown' | 'ndjson' | 'content-length' = 'unknown';

  const send = (payload: Record<string, unknown>) => {
    const json = JSON.stringify(payload);
    if (framingMode === 'content-length') {
      const len = Buffer.byteLength(json, 'utf8');
      output.write(`Content-Length: ${len}\r\n\r\n${json}`);
    } else {
      output.write(`${json}\n`);
    }
  };

  const processMessage = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
      return;
    }
    const resp = await handleJsonRpcRequest(parsed, defaultRepo);
    if (resp) send(resp);
  };

  input.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);

    while (buffer.length > 0) {
      const textPreview = buffer.toString('utf8', 0, Math.min(buffer.length, 64));
      if (framingMode === 'unknown') {
        if (/^Content-Length:/i.test(textPreview)) {
          framingMode = 'content-length';
        } else if (textPreview.trimStart().startsWith('{')) {
          framingMode = 'ndjson';
        } else {
          // Wait for more bytes or skip leading whitespace.
          const nl = buffer.indexOf('\n');
          if (nl === -1) return;
          buffer = buffer.subarray(nl + 1);
          continue;
        }
      }

      if (framingMode === 'content-length') {
        const sep = buffer.indexOf('\r\n\r\n');
        if (sep === -1) return;
        const headerText = buffer.toString('utf8', 0, sep);
        const match = headerText.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          buffer = buffer.subarray(sep + 4);
          continue;
        }
        const length = Number(match[1]);
        const bodyStart = sep + 4;
        if (buffer.length < bodyStart + length) return;
        const body = buffer.toString('utf8', bodyStart, bodyStart + length);
        buffer = buffer.subarray(bodyStart + length);
        void processMessage(body);
      } else {
        const nl = buffer.indexOf('\n');
        if (nl === -1) return;
        const line = buffer.toString('utf8', 0, nl);
        buffer = buffer.subarray(nl + 1);
        void processMessage(line);
      }
    }
  });
}
