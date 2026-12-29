import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import {
  CodingSessionManager,
  type CodingSessionManagerOptions,
} from "./sessionManager.ts";
import {
  CodingSessionError,
  type CodingProgressEvent,
  type CodingSessionTurnResult,
} from "./types.ts";

export const CODING_SESSION_MCP_TOOL_NAMES = Object.freeze([
  "coding_session_start",
  "coding_session_send",
  "coding_session_inspect",
  "coding_session_list",
  "coding_session_control",
] as const);

export type CodingSessionMcpToolName =
  (typeof CODING_SESSION_MCP_TOOL_NAMES)[number];

const effortEnum = z.enum(["low", "medium", "high", "xhigh", "max"]);
const worktreeModeEnum = z.enum(["in-place", "git-worktree"]);
const sessionStatusEnum = z.enum([
  "idle",
  "running",
  "waiting_confirmation",
  "completed",
  "failed",
  "stopped",
]);

export const codingSessionStartInputShape = {
  targetDir: z.string().trim().min(1).max(1024),
  instruction: z.string().trim().min(1).max(16_000),
  title: z.string().trim().min(1).max(160).optional(),
  taskId: z.string().trim().min(1).max(120).optional(),
  agentId: z.string().trim().min(1).max(64).optional(),
  model: z.string().trim().min(1).max(120).optional(),
  effort: effortEnum.optional(),
  worktreeMode: worktreeModeEnum.optional(),
  branchPrefix: z.string().trim().min(1).max(64).optional(),
  command: z.string().trim().max(2000).optional(),
  targetPaths: z.array(z.string().trim().min(1).max(1024)).max(32).optional(),
  confirmed: z.boolean().optional(),
  confirmationToken: z.string().trim().max(256).optional(),
};
export const codingSessionStartSchema = z.object(codingSessionStartInputShape);

export const codingSessionSendInputShape = {
  codingSessionId: z.string().trim().min(1).max(80),
  instruction: z.string().trim().min(1).max(16_000),
  command: z.string().trim().max(2000).optional(),
  targetPaths: z.array(z.string().trim().min(1).max(1024)).max(32).optional(),
  confirmed: z.boolean().optional(),
  confirmationToken: z.string().trim().max(256).optional(),
  interruptRunning: z.boolean().optional(),
};
export const codingSessionSendSchema = z.object(codingSessionSendInputShape);

export const codingSessionInspectInputShape = {
  codingSessionId: z.string().trim().min(1).max(80),
  filePath: z.string().trim().min(1).max(512).optional(),
  includeFullDiff: z.boolean().optional(),
  maxDiffChars: z.number().int().min(500).max(256_000).optional(),
};
export const codingSessionInspectSchema = z.object(
  codingSessionInspectInputShape,
);

export const codingSessionListInputShape = {
  taskId: z.string().trim().min(1).max(120).optional(),
  status: sessionStatusEnum.optional(),
  limit: z.number().int().min(1).max(200).optional(),
};
export const codingSessionListSchema = z.object(codingSessionListInputShape);

export const codingSessionControlInputShape = {
  codingSessionId: z.string().trim().min(1).max(80),
  action: z.enum(["stop", "confirm", "cleanup_worktree"]),
  confirmed: z.boolean().optional(),
  confirmationToken: z.string().trim().max(256).optional(),
  execute: z.boolean().optional(),
  force: z.boolean().optional(),
  deleteBranch: z.boolean().optional(),
};
export const codingSessionControlSchema = z.object(
  codingSessionControlInputShape,
);

export type CodingSessionMcpOptions = {
  manager?: CodingSessionManager;
  managerOptions?: CodingSessionManagerOptions;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
};

function resolveInternalBridgeConfig(env: NodeJS.ProcessEnv): {
  baseUrl: string;
  token: string;
  taskId?: string;
  runId?: string;
} | null {
  const rawUrl = env.UNAPP_INTERNAL_BRIDGE_URL?.trim();
  const token = env.UNAPP_INTERNAL_BRIDGE_TOKEN?.trim();
  if (!rawUrl || !token) return null;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      (host !== "127.0.0.1" && host !== "localhost" && host !== "::1")
    ) {
      return null;
    }
    return {
      baseUrl: parsed.origin,
      token,
      taskId: env.UNAPP_ACTIVE_TASK_ID?.trim() || undefined,
      runId: env.UNAPP_ACTIVE_RUN_ID?.trim() || undefined,
    };
  } catch {
    return null;
  }
}

export type CodingSessionMcpToolResult = {
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
};

function okResult(data: Record<string, unknown>): CodingSessionMcpToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

function errorResult(
  err: unknown,
  fallbackMessage: string,
): CodingSessionMcpToolResult {
  if (err instanceof CodingSessionError) {
    const payload: Record<string, unknown> = {
      ok: false,
      code: err.code,
      error: err.message,
      ...(err.details ? { details: err.details } : {}),
    };
    return {
      isError: true,
      content: [{ type: "text", text: err.message.slice(0, 600) }],
      structuredContent: payload,
    };
  }
  const msg = err instanceof Error ? err.message : fallbackMessage;
  return {
    isError: true,
    content: [{ type: "text", text: msg.slice(0, 600) }],
    structuredContent: { ok: false, error: msg },
  };
}

function formatTurnResultForMcp(
  result: CodingSessionTurnResult,
): Record<string, unknown> {
  if (
    result.status === "waiting_confirmation" &&
    result.pendingAction &&
    result.confirmCardPayload
  ) {
    return {
      ...result,
      ok: false,
      status: "requires_confirmation",
      sessionStatus: result.status,
      pendingAction: result.pendingAction,
      confirmCardPayload: result.confirmCardPayload,
    };
  }
  return {
    ok: result.status !== "failed",
    ...result,
  };
}

export class CodingSessionMcpExecutor {
  readonly manager: CodingSessionManager;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchFn: typeof fetch;
  private readonly allowInternalForward: boolean;

  constructor(opts: CodingSessionMcpOptions = {}) {
    this.env = opts.env ?? opts.managerOptions?.env ?? process.env;
    this.fetchFn = opts.fetchImpl ?? fetch;
    // If caller injected an explicit CodingSessionManager (e.g. unit test), run directly against it.
    this.allowInternalForward = !opts.manager;
    this.manager =
      opts.manager ??
      new CodingSessionManager({
        ...(opts.managerOptions ?? {}),
        env: this.env,
      });
  }

  private async forwardToLiveBridge(
    method: "GET" | "POST",
    path: string,
    payload?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<CodingSessionMcpToolResult | null> {
    if (!this.allowInternalForward) return null;
    const bridge = resolveInternalBridgeConfig(this.env);
    if (!bridge) return null;

    const headers: Record<string, string> = {
      "X-Personal-Agent": "1",
      "X-UnApp-Internal-Token": bridge.token,
    };
    let body: string | undefined;
    if (method === "POST") {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify({
        ...(bridge.taskId ? { taskId: bridge.taskId } : {}),
        ...(bridge.runId ? { runId: bridge.runId } : {}),
        ...(payload ?? {}),
      });
    }

    const res = await this.fetchFn(`${bridge.baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(120_000)])
        : AbortSignal.timeout(120_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok && data.status !== "requires_confirmation") {
      const msg = String(
        data.error || data.detail || data.reason || `HTTP ${res.status}`,
      );
      return {
        isError: true,
        content: [{ type: "text", text: msg.slice(0, 600) }],
        structuredContent: data,
      };
    }
    return okResult(data);
  }

  async executeTool(
    name: CodingSessionMcpToolName,
    rawArgs: Record<string, unknown> = {},
    extra?: {
      signal?: AbortSignal;
      onProgress?: (event: CodingProgressEvent) => void;
    },
  ): Promise<CodingSessionMcpToolResult> {
    try {
      switch (name) {
        case "coding_session_start": {
          const args = codingSessionStartSchema.parse(rawArgs);
          const forwarded = await this.forwardToLiveBridge(
            "POST",
            "/api/coding-sessions",
            args as Record<string, unknown>,
            extra?.signal,
          );
          if (forwarded) return forwarded;
          const result = await this.manager.startSession({
            ...args,
            signal: extra?.signal,
            onProgress: extra?.onProgress,
          });
          return okResult(formatTurnResultForMcp(result));
        }
        case "coding_session_send": {
          const args = codingSessionSendSchema.parse(rawArgs);
          const forwarded = await this.forwardToLiveBridge(
            "POST",
            `/api/coding-sessions/${encodeURIComponent(args.codingSessionId)}/send`,
            args as Record<string, unknown>,
            extra?.signal,
          );
          if (forwarded) return forwarded;
          const result = await this.manager.sendInstruction(
            args.codingSessionId,
            args.instruction,
            {
              command: args.command,
              targetPaths: args.targetPaths,
              confirmed: args.confirmed,
              confirmationToken: args.confirmationToken,
              interruptRunning: args.interruptRunning,
              signal: extra?.signal,
              onProgress: extra?.onProgress,
            },
          );
          return okResult(formatTurnResultForMcp(result));
        }
        case "coding_session_inspect": {
          const args = codingSessionInspectSchema.parse(rawArgs);
          const qs = new URLSearchParams();
          if (args.filePath) qs.set("filePath", args.filePath);
          if (args.includeFullDiff) qs.set("includeFullDiff", "1");
          if (args.maxDiffChars !== undefined) {
            qs.set("maxDiffChars", String(args.maxDiffChars));
          }
          const queryStr = qs.toString() ? `?${qs.toString()}` : "";
          const forwarded = await this.forwardToLiveBridge(
            "GET",
            `/api/coding-sessions/${encodeURIComponent(args.codingSessionId)}${queryStr}`,
            undefined,
            extra?.signal,
          );
          if (forwarded) return forwarded;
          const inspected = await this.manager.inspectSession(
            args.codingSessionId,
            {
              filePath: args.filePath,
              includeFullDiff: args.includeFullDiff,
              maxDiffChars: args.maxDiffChars,
            },
          );
          return okResult({ ok: true, ...inspected });
        }
        case "coding_session_list": {
          const args = codingSessionListSchema.parse(rawArgs);
          const qs = new URLSearchParams();
          if (args.taskId) qs.set("taskId", args.taskId);
          if (args.status) qs.set("status", args.status);
          if (args.limit !== undefined) qs.set("limit", String(args.limit));
          const queryStr = qs.toString() ? `?${qs.toString()}` : "";
          const forwarded = await this.forwardToLiveBridge(
            "GET",
            `/api/coding-sessions${queryStr}`,
            undefined,
            extra?.signal,
          );
          if (forwarded) return forwarded;
          const sessions = this.manager.listSessions(args);
          return okResult({
            ok: true,
            count: sessions.length,
            sessions: sessions.map((s) => ({
              codingSessionId: s.codingSessionId,
              ...(s.taskId ? { taskId: s.taskId } : {}),
              title: s.title,
              agentId: s.agentId,
              ...(s.model ? { model: s.model } : {}),
              ...(s.effort ? { effort: s.effort } : {}),
              repoRoot: s.repoRoot,
              cwd: s.cwd,
              worktreeMode: s.worktreeMode,
              worktreePath: s.worktreePath,
              branchName: s.branchName,
              status: s.status,
              turnCount: s.turns.length,
              hasPendingAction: Boolean(s.pendingAction),
              backendSessionId: s.backendSessionRef?.sessionId ?? null,
              createdAt: s.createdAt,
              updatedAt: s.updatedAt,
            })),
          });
        }
        case "coding_session_control": {
          const args = codingSessionControlSchema.parse(rawArgs);
          const forwarded = await this.forwardToLiveBridge(
            "POST",
            `/api/coding-sessions/${encodeURIComponent(args.codingSessionId)}/control`,
            args as Record<string, unknown>,
            extra?.signal,
          );
          if (forwarded) return forwarded;
          if (args.action === "stop") {
            const stopped = await this.manager.stopSession(
              args.codingSessionId,
            );
            return okResult(stopped);
          }
          if (args.action === "confirm") {
            const confirmed = await this.manager.confirmPendingAction(
              args.codingSessionId,
              {
                confirmed: args.confirmed,
                confirmationToken: args.confirmationToken,
                execute: args.execute,
                signal: extra?.signal,
                onProgress: extra?.onProgress,
              },
            );
            return okResult({
              ok: true,
              codingSessionId: confirmed.codingSessionId,
              approvedAction: confirmed.approvedAction,
              ...(confirmed.turnResult
                ? { turnResult: formatTurnResultForMcp(confirmed.turnResult) }
                : {}),
            });
          }
          const cleanup = await this.manager.cleanupWorktree(
            args.codingSessionId,
            {
              force: args.force,
              deleteBranch: args.deleteBranch,
            },
          );
          return okResult({
            ok: !cleanup.blocked,
            ...cleanup,
          });
        }
      }
    } catch (err) {
      return errorResult(err, `${name} failed.`);
    }
  }
}

export function registerCodingSessionMcpTools(
  server: McpServer,
  opts: CodingSessionMcpOptions = {},
): { manager: CodingSessionManager; executor: CodingSessionMcpExecutor } {
  const executor = new CodingSessionMcpExecutor(opts);

  server.registerTool(
    "coding_session_start",
    {
      description:
        "Start a persistent, independent Coding Agent sub-session in an authorized project directory (in-place or isolated git-worktree), execute the initial engineering goal, and return a structured result bundle (summary, filesChanged, diffStat, diffPreview, commandsRun, testSummary).",
      inputSchema: codingSessionStartInputShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    (args, extra) =>
      executor.executeTool(
        "coding_session_start",
        args as Record<string, unknown>,
        { signal: extra.signal },
      ),
  );

  server.registerTool(
    "coding_session_send",
    {
      description:
        "Send a follow-up engineering instruction to an existing persistent Coding Agent sub-session, reusing its underlying backend thread/session handle (with automatic history rehydration if the backend process restarted) and returning the updated structured result bundle.",
      inputSchema: codingSessionSendInputShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    (args, extra) =>
      executor.executeTool(
        "coding_session_send",
        args as Record<string, unknown>,
        { signal: extra.signal },
      ),
  );

  server.registerTool(
    "coding_session_inspect",
    {
      description:
        "Inspect a Coding Agent sub-session's persisted metadata, turn history, live git diff summary, or full unified diff for a specific file.",
      inputSchema: codingSessionInspectInputShape,
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) =>
      executor.executeTool(
        "coding_session_inspect",
        args as Record<string, unknown>,
        { signal: extra.signal },
      ),
  );

  server.registerTool(
    "coding_session_list",
    {
      description:
        "List persisted Coding Agent sub-sessions optionally filtered by UnApp taskId or status.",
      inputSchema: codingSessionListInputShape,
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) =>
      executor.executeTool(
        "coding_session_list",
        args as Record<string, unknown>,
        { signal: extra.signal },
      ),
  );

  server.registerTool(
    "coding_session_control",
    {
      description:
        "Control a Coding Agent sub-session: stop an active turn (action='stop'), approve a Tier 3 high-risk action with confirmationToken (action='confirm'), or safely clean up an isolated git worktree (action='cleanup_worktree').",
      inputSchema: codingSessionControlInputShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) =>
      executor.executeTool(
        "coding_session_control",
        args as Record<string, unknown>,
        { signal: extra.signal },
      ),
  );

  return { manager: executor.manager, executor };
}

export function createCodingSessionMcpServer(
  opts: CodingSessionMcpOptions = {},
): {
  server: McpServer;
  manager: CodingSessionManager;
  executor: CodingSessionMcpExecutor;
} {
  const server = new McpServer({
    name: "unapp-coding-sessions",
    version: "1.0.0",
  });
  const { manager, executor } = registerCodingSessionMcpTools(server, opts);
  return { server, manager, executor };
}
