import { randomUUID } from "node:crypto";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import {
  PROTOCOL_VERSION,
  client as acpClient,
  methods as acpMethods,
  ndJsonStream,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import {
  normalizeEffortOverride,
  normalizeModelOverride,
  type ReasoningEffort,
} from "../../src/protocol.ts";
import { resolveAcpTarget } from "../acpRegistry.ts";
import { parseAgyStreamJsonLine, resolveAgyClient } from "../antigravity.ts";
import { resolveCodexClient } from "../codex.ts";
import {
  normalizeAgentId,
  unifiedAgentToAcpAgentId,
  type UnifiedAgentId,
} from "../providers/agentIds.ts";
import {
  locateLocalBinary,
  buildSandboxedEnv,
  spawnSandboxedProcess,
  type SandboxedProcessHandle,
} from "../sandboxRunner.ts";
import {
  BackendSessionInvalidError,
  CodingSessionError,
  type CodingAgentBackendRunner,
  type CodingAgentRunOutput,
  type CodingAgentRunRequest,
  type CodingBackendSessionRef,
  type CodingCommandResult,
  type CodingContinuationContext,
  type CodingGuardDecision,
} from "./types.ts";

const MAX_OUTPUT_BYTES = 1024 * 1024;
const SAFE_MODEL_RE = /^[a-zA-Z0-9._:/-]{1,120}$/;

export function buildEngineeringSystemPrompt(opts: {
  cwd: string;
  repoRoot: string;
  worktreeMode: string;
  branchName: string | null;
}): string {
  return [
    "You are an independent Coding Agent running in UnApp Engineering Session Mode.",
    "You are decoupled from UnApp's UI/OpenUI canvas layer: focus strictly on inspecting the repository, making accurate code edits, running local builds/tests, and reporting crisp engineering results.",
    `Authorized Workspace (cwd): ${opts.cwd}`,
    `Repository Root: ${opts.repoRoot}`,
    `Isolation Mode: ${opts.worktreeMode}${opts.branchName ? ` (branch: ${opts.branchName})` : ""}`,
    "ENGINEERING SAFETY RULES:",
    "- Keep all file reads/writes/deletes strictly inside the authorized workspace directory.",
    "- Local builds, type checks, test suites, and local git status/diff/add/commit are permitted.",
    "- NEVER run Tier 3 outbound or destructive actions without explicit human confirmation: git push, gh pr create/merge/comment, git reset --hard, git clean -fdx, git branch -D, or npm/cargo/pypi publish.",
    "OUTPUT FORMAT:",
    "- Provide a concise engineering summary of root cause, changes made, verification/test outcomes, and any open questions.",
  ].join("\n");
}

export function buildRehydrationPrompt(
  ctx: CodingContinuationContext,
  instruction: string,
): string {
  const historyLines = ctx.previousTurns.slice(-8).map((t) => {
    const files =
      t.filesChanged.length > 0 ? ` | files: ${t.filesChanged.join(", ")}` : "";
    const tests = t.testSummary
      ? ` | tests: ${t.testSummary.passed} passed, ${t.testSummary.failed} failed`
      : "";
    return `- Turn ${t.turnIndex} (${t.status}): "${t.instruction.slice(0, 160)}" => ${t.summary.slice(0, 320)}${files}${tests}`;
  });

  return [
    "[SESSION REHYDRATION CONTEXT]",
    `The previous backend session process was unavailable (${ctx.reason}). Continue seamlessly in the same workspace with full awareness of prior work.`,
    `Session: ${ctx.codingSessionId} — ${ctx.title}`,
    `Workspace: ${ctx.cwd} (mode=${ctx.worktreeMode}, branch=${ctx.branchName ?? "detached/none"})`,
    "Previous turns summary:",
    ...(historyLines.length > 0 ? historyLines : ["- (no prior turns)"]),
    `Current changed files (${ctx.currentFilesChanged.length}): ${ctx.currentFilesChanged.join(", ") || "(clean)"}`,
    ctx.currentDiffStat ? `Current diff stat:\n${ctx.currentDiffStat}` : "",
    "",
    "[NEW INSTRUCTION]",
    instruction,
  ]
    .filter((line) => line !== "")
    .join("\n");
}

export function extractOpenQuestionsFromText(text: string): string[] {
  const questions: string[] = [];
  const lines = text.split("\n");
  let inQuestionsSection = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^#{1,4}\s*(open questions|待确认|未决问题|questions)/i.test(line)) {
      inQuestionsSection = true;
      continue;
    }
    if (inQuestionsSection) {
      if (/^#{1,4}\s+/.test(line)) {
        inQuestionsSection = false;
        continue;
      }
      const bullet = line.replace(/^[-*•\d.)]+\s*/, "").trim();
      if (bullet && bullet.length <= 240) {
        questions.push(bullet);
      }
    }
  }
  return questions.slice(0, 6);
}

function summarizeText(raw: string, maxChars = 4000): string {
  const trimmed = raw.trim();
  if (!trimmed) return "Completed coding turn.";
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 3)}...`;
}

function extractApprovalMetadata(
  method: string,
  params: unknown,
): {
  command?: string;
  targetPaths: string[];
  operation: "read" | "write" | "delete" | "exec";
} {
  const rec =
    params && typeof params === "object"
      ? (params as Record<string, unknown>)
      : {};
  let command: string | undefined;
  if (typeof rec.command === "string") {
    command = rec.command;
  } else if (Array.isArray(rec.command)) {
    command = rec.command.map((x) => String(x)).join(" ");
  } else if (typeof rec.cmd === "string") {
    command = rec.cmd;
  } else if (rec.parsedCmd && typeof rec.parsedCmd === "string") {
    command = rec.parsedCmd;
  }

  const targetPaths: string[] = [];
  const collectPath = (v: unknown) => {
    if (typeof v === "string" && v.trim()) targetPaths.push(v.trim());
  };
  collectPath(rec.path);
  collectPath(rec.filePath);
  collectPath(rec.targetPath);
  if (Array.isArray(rec.paths)) {
    for (const p of rec.paths) collectPath(p);
  }
  if (Array.isArray(rec.changes)) {
    for (const ch of rec.changes) {
      if (ch && typeof ch === "object") {
        collectPath((ch as Record<string, unknown>).path);
      }
    }
  }

  const isFileMethod = /fileChange|applyPatch|write|edit/i.test(method);
  const operation = isFileMethod ? "write" : "exec";
  return { command, targetPaths, operation };
}

// ==================== 1. Codex App Server Engineering Pool ====================

type CodexPendingRpc = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

type CodexActiveTurn = {
  signal: AbortSignal;
  activeTurnId: string | null;
  accumulatedDeltas: string;
  lastAgentMessage: string;
  commandsRun: CodingCommandResult[];
  pendingConfirmation?: Extract<CodingGuardDecision, { allowed: false }>;
  onProgress?: CodingAgentRunRequest["onProgress"];
  checkActionGuard: CodingAgentRunRequest["checkActionGuard"];
  settled: boolean;
  resolve: () => void;
  reject: (err: Error) => void;
};

class CodexEngineeringConnection {
  readonly codingSessionId: string;
  readonly cwd: string;
  threadId: string | null = null;
  private readonly lifeController = new AbortController();
  private readonly handle: SandboxedProcessHandle;
  private readonly pending = new Map<string | number, CodexPendingRpc>();
  private nextId = 1;
  private lineBuffer = "";
  private activeTurn: CodexActiveTurn | null = null;
  disposed = false;

  constructor(
    codingSessionId: string,
    cwd: string,
    executable: string,
    env: Record<string, string | undefined>,
  ) {
    this.codingSessionId = codingSessionId;
    this.cwd = cwd;
    this.handle = spawnSandboxedProcess({
      executable,
      args: ["app-server", "--stdio"],
      cwd,
      env: env as any,
      signal: this.lifeController.signal,
      stdinMode: "pipe",
    });

    this.handle.child.stdout.setEncoding("utf8");
    this.handle.child.stdout.on("data", (chunk: string) => {
      this.lineBuffer += chunk;
      for (
        let nl = this.lineBuffer.indexOf("\n");
        nl !== -1;
        nl = this.lineBuffer.indexOf("\n")
      ) {
        const line = this.lineBuffer.slice(0, nl);
        this.lineBuffer = this.lineBuffer.slice(nl + 1);
        this.handleLine(line);
      }
    });

    void this.handle.closed.then(() => {
      if (this.lineBuffer.trim()) {
        this.handleLine(this.lineBuffer);
        this.lineBuffer = "";
      }
      this.disposed = true;
      const err = new CodingSessionError(
        "runner_error",
        `Codex app-server exited unexpectedly: ${this.handle.getStderr() || "process closed"}`,
      );
      this.failAll(err);
    });
  }

  private writeJson(payload: Record<string, unknown>): void {
    const stdin = this.handle.child.stdin;
    if (stdin.destroyed || stdin.writableEnded) return;
    try {
      stdin.write(JSON.stringify(payload) + "\n");
    } catch {
      /* ignore write after close */
    }
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
    if (this.activeTurn && !this.activeTurn.settled) {
      this.activeTurn.settled = true;
      this.activeTurn.reject(err);
    }
  }

  sendRequest<T = unknown>(
    method: string,
    params: Record<string, unknown>,
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(
        new BackendSessionInvalidError("Codex app-server connection is closed"),
      );
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.writeJson({ jsonrpc: "2.0", id, method, params });
    });
  }

  sendNotification(method: string, params?: Record<string, unknown>): void {
    this.writeJson({
      jsonrpc: "2.0",
      method,
      ...(params ? { params } : {}),
    });
  }

  private handleLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const rec = parsed as Record<string, unknown>;

    // 1. Response to client request
    if (
      (typeof rec.id === "number" || typeof rec.id === "string") &&
      typeof rec.method !== "string"
    ) {
      const waiter = this.pending.get(rec.id);
      if (!waiter) return;
      this.pending.delete(rec.id);
      if (rec.error && typeof rec.error === "object") {
        const errMsg = String(
          (rec.error as Record<string, unknown>).message ??
            "Codex app-server error",
        );
        waiter.reject(new Error(errMsg));
      } else {
        if (
          this.activeTurn &&
          rec.result &&
          typeof rec.result === "object" &&
          "turn" in (rec.result as Record<string, unknown>)
        ) {
          const t = (rec.result as { turn?: { id?: unknown } }).turn;
          if (typeof t?.id === "string" && t.id) {
            this.activeTurn.activeTurnId = t.id;
          }
        }
        waiter.resolve(rec.result);
      }
      return;
    }

    // 2. Server-initiated approval request -> evaluate with CodingActionGuard!
    if (
      (typeof rec.id === "number" || typeof rec.id === "string") &&
      typeof rec.method === "string"
    ) {
      const turn = this.activeTurn;
      if (!turn) {
        this.writeJson({
          jsonrpc: "2.0",
          id: rec.id,
          result: { decision: "decline" },
        });
        return;
      }
      const meta = extractApprovalMetadata(rec.method, rec.params);
      const verdict = turn.checkActionGuard({
        command: meta.command,
        targetPaths: meta.targetPaths,
        operation: meta.operation,
      });
      if (verdict.allowed) {
        this.writeJson({
          jsonrpc: "2.0",
          id: rec.id,
          result: { decision: "accept" },
        });
      } else {
        turn.pendingConfirmation = verdict;
        this.writeJson({
          jsonrpc: "2.0",
          id: rec.id,
          result: { decision: "decline" },
        });
        if (this.threadId && turn.activeTurnId) {
          this.writeJson({
            jsonrpc: "2.0",
            id: this.nextId++,
            method: "turn/interrupt",
            params: { threadId: this.threadId, turnId: turn.activeTurnId },
          });
        }
      }
      return;
    }

    // 3. Server notifications
    if (typeof rec.method === "string" && this.activeTurn) {
      const turn = this.activeTurn;
      const params =
        rec.params && typeof rec.params === "object"
          ? (rec.params as Record<string, unknown>)
          : {};

      if (rec.method === "item/agentMessage/delta") {
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (delta && turn.accumulatedDeltas.length < MAX_OUTPUT_BYTES) {
          turn.accumulatedDeltas += delta;
        }
        return;
      }

      if (rec.method === "item/started" || rec.method === "item/completed") {
        const item =
          params.item && typeof params.item === "object"
            ? (params.item as Record<string, unknown>)
            : undefined;
        const itemType = typeof item?.type === "string" ? item.type : "";
        if (itemType === "commandExecution" || itemType === "command_execution") {
          const cmdStr =
            typeof item?.command === "string"
              ? item.command
              : Array.isArray(item?.command)
                ? item.command.map(String).join(" ")
                : "";
          if (rec.method === "item/started" && cmdStr) {
            turn.onProgress?.({
              phase: "agent_running",
              message: `Running command: ${cmdStr.slice(0, 120)}`,
              currentCommand: cmdStr,
            });
          } else if (rec.method === "item/completed" && cmdStr) {
            const exitCode =
              typeof item?.exitCode === "number"
                ? item.exitCode
                : typeof item?.exit_code === "number"
                  ? item.exit_code
                  : null;
            const output =
              typeof item?.aggregatedOutput === "string"
                ? item.aggregatedOutput.slice(0, 600)
                : typeof item?.output === "string"
                  ? item.output.slice(0, 600)
                  : undefined;
            turn.commandsRun.push({
              command: cmdStr,
              exitCode,
              ...(output ? { stdoutSummary: output } : {}),
            });
          }
        } else if (itemType === "fileChange" || itemType === "file_change") {
          const path =
            typeof item?.path === "string"
              ? item.path
              : Array.isArray(item?.changes) &&
                  item.changes[0] &&
                  typeof item.changes[0] === "object" &&
                  typeof (item.changes[0] as Record<string, unknown>).path ===
                    "string"
                ? String((item.changes[0] as Record<string, unknown>).path)
                : undefined;
          turn.onProgress?.({
            phase: "agent_running",
            message: path ? `Editing ${path}` : "Applying file changes",
            ...(path ? { currentFile: path } : {}),
          });
        } else if (
          rec.method === "item/completed" &&
          (itemType === "agentMessage" || itemType === "agent_message") &&
          typeof item?.text === "string"
        ) {
          turn.lastAgentMessage = item.text;
        }
        return;
      }

      if (rec.method === "turn/completed") {
        const turnObj =
          params.turn && typeof params.turn === "object"
            ? (params.turn as Record<string, unknown>)
            : {};
        const status =
          typeof turnObj.status === "string" ? turnObj.status : "completed";
        if (turn.pendingConfirmation) {
          if (!turn.settled) {
            turn.settled = true;
            turn.resolve();
          }
          return;
        }
        if (status === "completed") {
          if (!turn.settled) {
            turn.settled = true;
            turn.resolve();
          }
        } else if (status === "interrupted" && turn.signal.aborted) {
          if (!turn.settled) {
            turn.settled = true;
            turn.reject(new CodingSessionError("aborted", "Coding turn aborted."));
          }
        } else {
          if (!turn.settled) {
            turn.settled = true;
            turn.reject(
              new CodingSessionError(
                "runner_error",
                `Codex turn ended with status "${status}".`,
              ),
            );
          }
        }
      }
    }
  }

  async initialize(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      throw new CodingSessionError("aborted", "Aborted before Codex init.");
    }
    await Promise.race([
      this.sendRequest("initialize", {
        clientInfo: {
          name: "unapp-coding-session",
          title: "UnApp Coding Agent Session Engine",
          version: "0.1.0",
        },
        capabilities: {
          experimentalApi: false,
        },
      }),
      this.handle.spawnError,
    ]);
    this.sendNotification("initialized");
  }

  async startThread(opts: {
    model?: string;
    systemPrompt: string;
  }): Promise<string> {
    const safeModel = normalizeModelOverride(opts.model);
    const params: Record<string, unknown> = {
      cwd: this.cwd,
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      ephemeral: false,
      developerInstructions: opts.systemPrompt,
    };
    if (safeModel) params.model = safeModel;
    const res = (await this.sendRequest<{ thread?: { id?: string } }>(
      "thread/start",
      params,
    )) as { thread?: { id?: string } };
    const id = res?.thread?.id;
    if (!id) {
      throw new CodingSessionError(
        "runner_error",
        "Codex app-server did not return a thread ID.",
      );
    }
    this.threadId = id;
    return id;
  }

  async resumeThread(opts: {
    threadId: string;
    model?: string;
  }): Promise<string> {
    const safeModel = normalizeModelOverride(opts.model);
    const params: Record<string, unknown> = {
      threadId: opts.threadId,
      cwd: this.cwd,
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
    };
    if (safeModel) params.model = safeModel;
    try {
      const res = (await this.sendRequest<{ thread?: { id?: string } }>(
        "thread/resume",
        params,
      )) as { thread?: { id?: string } };
      this.threadId = res?.thread?.id || opts.threadId;
      return this.threadId;
    } catch (err) {
      throw new BackendSessionInvalidError(
        `Codex thread/resume failed: ${err instanceof Error ? err.message : String(err)}`,
        opts.threadId,
      );
    }
  }

  async runTurn(req: CodingAgentRunRequest): Promise<CodingAgentRunOutput> {
    if (!this.threadId) {
      throw new BackendSessionInvalidError("No active Codex threadId.");
    }
    if (req.signal.aborted) {
      throw new CodingSessionError("aborted", "Coding turn aborted.");
    }

    let resolveTurn!: () => void;
    let rejectTurn!: (err: Error) => void;
    const turnDone = new Promise<void>((resolve, reject) => {
      resolveTurn = resolve;
      rejectTurn = reject;
    });

    const sink: CodexActiveTurn = {
      signal: req.signal,
      activeTurnId: null,
      accumulatedDeltas: "",
      lastAgentMessage: "",
      commandsRun: [],
      onProgress: req.onProgress,
      checkActionGuard: req.checkActionGuard,
      settled: false,
      resolve: resolveTurn,
      reject: rejectTurn,
    };
    this.activeTurn = sink;

    const onAbort = () => {
      if (this.threadId && sink.activeTurnId) {
        this.writeJson({
          jsonrpc: "2.0",
          id: this.nextId++,
          method: "turn/interrupt",
          params: { threadId: this.threadId, turnId: sink.activeTurnId },
        });
      }
      if (!sink.settled) {
        sink.settled = true;
        sink.reject(new CodingSessionError("aborted", "Coding session stopped."));
      }
    };
    req.signal.addEventListener("abort", onAbort, { once: true });

    try {
      const promptText = req.continuationContext
        ? buildRehydrationPrompt(req.continuationContext, req.instruction)
        : req.instruction;
      const safeModel = normalizeModelOverride(req.model);
      const safeEffort = normalizeEffortOverride(req.effort);
      const turnParams: Record<string, unknown> = {
        threadId: this.threadId,
        cwd: this.cwd,
        approvalPolicy: "on-request",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [this.cwd],
          networkAccess: false,
        },
        input: [{ type: "text", text: promptText, text_elements: [] }],
      };
      if (safeModel) turnParams.model = safeModel;
      if (safeEffort) turnParams.effort = safeEffort;

      await this.sendRequest("turn/start", turnParams);
      await turnDone;

      const finalText = sink.lastAgentMessage || sink.accumulatedDeltas;
      return {
        summary: summarizeText(finalText),
        backendSessionRef: {
          agentId: req.agentId,
          sessionId: this.threadId,
          transport: "codex-app-server",
          updatedAt: new Date().toISOString(),
          resumedCount: req.resumeBackendSessionRef
            ? (req.resumeBackendSessionRef.resumedCount ?? 0) + 1
            : 0,
        },
        commandsRun: sink.commandsRun,
        openQuestions: extractOpenQuestionsFromText(finalText),
        rehydrated: Boolean(req.continuationContext),
        rawOutput: finalText,
        ...(sink.pendingConfirmation
          ? {
              pendingConfirmation: {
                pendingAction: sink.pendingConfirmation.pendingAction,
                confirmCardPayload: sink.pendingConfirmation.confirmCardPayload,
              },
            }
          : {}),
      };
    } finally {
      req.signal.removeEventListener("abort", onAbort);
      if (this.activeTurn === sink) this.activeTurn = null;
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.lifeController.abort();
    await this.handle.dispose();
  }
}

// ==================== 2. ACP Engineering Pool ====================

function createWebStreamsForChild(
  child: ChildProcessByStdio<Writable, Readable, Readable>,
) {
  child.stdin.on("error", () => {});
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      return new Promise<void>((resolve, reject) => {
        if (child.stdin.destroyed || child.stdin.writableEnded) {
          resolve();
          return;
        }
        child.stdin.write(chunk, (err) => {
          if (!err) return resolve();
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "EPIPE" || code === "ERR_STREAM_DESTROYED") {
            resolve();
            return;
          }
          reject(err);
        });
      });
    },
    close() {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.end();
      }
    },
    abort() {
      if (!child.stdin.destroyed) child.stdin.destroy();
    },
  });

  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const done = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      };
      child.stdout.on("data", (chunk: Buffer | string) => {
        if (closed) return;
        const bytes =
          typeof chunk === "string"
            ? Buffer.from(chunk, "utf8")
            : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        try {
          controller.enqueue(bytes);
        } catch {
          /* ignore */
        }
      });
      child.stdout.once("end", done);
      child.stdout.once("close", done);
      child.stdout.once("error", done);
    },
    cancel() {
      child.stdout.destroy();
    },
  });

  return { writable, readable };
}

type AcpPooledConnection = {
  codingSessionId: string;
  agentId: string;
  sessionId: string;
  cwd: string;
  handle: SandboxedProcessHandle;
  conn: ReturnType<ReturnType<typeof acpClient>["connect"]>;
  activeCallbacks: {
    collectedText: string;
    commandsRun: CodingCommandResult[];
    pendingConfirmation?: Extract<CodingGuardDecision, { allowed: false }>;
    onProgress?: CodingAgentRunRequest["onProgress"];
    checkActionGuard?: CodingAgentRunRequest["checkActionGuard"];
  } | null;
  disposed: boolean;
  dispose: () => Promise<void>;
};

// ==================== 3. Unified Default Backend Runner ====================

export class DefaultCodingAgentBackendRunner
  implements CodingAgentBackendRunner
{
  private readonly codexPool = new Map<string, CodexEngineeringConnection>();
  private readonly acpPool = new Map<string, AcpPooledConnection>();
  private readonly env: NodeJS.ProcessEnv;

  constructor(opts: { env?: NodeJS.ProcessEnv } = {}) {
    this.env = opts.env ?? process.env;
  }

  async runTurn(req: CodingAgentRunRequest): Promise<CodingAgentRunOutput> {
    const normalized: UnifiedAgentId =
      normalizeAgentId(req.agentId) ?? "codex";

    if (normalized === "codex") {
      return this.runCodexTurn(req);
    }
    if (normalized === "claude") {
      return this.runClaudeCliTurn(req);
    }
    return this.runAcpTurn(req, normalized);
  }

  private async runCodexTurn(
    req: CodingAgentRunRequest,
  ): Promise<CodingAgentRunOutput> {
    const client = resolveCodexClient({ env: this.env });
    let conn = this.codexPool.get(req.codingSessionId);

    if (conn && (conn.disposed || conn.cwd !== req.cwd)) {
      await conn.dispose().catch(() => {});
      this.codexPool.delete(req.codingSessionId);
      conn = undefined;
    }

    if (!conn) {
      conn = new CodexEngineeringConnection(
        req.codingSessionId,
        req.cwd,
        client.executable,
        client.environment,
      );
      try {
        await conn.initialize(req.signal);
        if (
          req.resumeBackendSessionRef?.sessionId &&
          req.resumeBackendSessionRef.transport === "codex-app-server"
        ) {
          await conn.resumeThread({
            threadId: req.resumeBackendSessionRef.sessionId,
            model: req.model,
          });
        } else {
          await conn.startThread({
            model: req.model,
            systemPrompt: req.systemPrompt,
          });
        }
        this.codexPool.set(req.codingSessionId, conn);
      } catch (err) {
        await conn.dispose().catch(() => {});
        throw err;
      }
    }

    try {
      return await conn.runTurn(req);
    } catch (err) {
      if (conn.disposed) {
        this.codexPool.delete(req.codingSessionId);
      }
      throw err;
    }
  }

  private async runClaudeCliTurn(
    req: CodingAgentRunRequest,
  ): Promise<CodingAgentRunOutput> {
    const claudeBin =
      locateLocalBinary("claude", { env: this.env }) ?? "claude";
    const env = buildSandboxedEnv(claudeBin, { env: this.env });

    const isResume = Boolean(
      req.resumeBackendSessionRef?.sessionId &&
        req.resumeBackendSessionRef.transport === "claude-cli" &&
        !req.continuationContext,
    );
    const sessionId = isResume
      ? req.resumeBackendSessionRef!.sessionId
      : randomUUID();

    const promptText = req.continuationContext
      ? buildRehydrationPrompt(req.continuationContext, req.instruction)
      : req.instruction;

    const args = [
      "-p",
      promptText,
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      req.cwd,
    ];
    if (isResume) {
      args.push("--resume", sessionId);
    } else {
      args.push("--session-id", sessionId);
      args.push("--append-system-prompt", req.systemPrompt);
    }

    const safeModel = normalizeModelOverride(req.model);
    if (safeModel && SAFE_MODEL_RE.test(safeModel)) {
      args.push("--model", safeModel);
    }
    const safeEffort = normalizeEffortOverride(req.effort);
    if (safeEffort) {
      args.push("--effort", safeEffort === "xhigh" ? "high" : safeEffort);
    }

    const handle = spawnSandboxedProcess({
      executable: claudeBin,
      args,
      cwd: req.cwd,
      env,
      signal: req.signal,
      stdinMode: "close",
    });

    let buffer = "";
    let deltaText = "";
    let lastAssistantText = "";
    let resultText = "";
    let resolvedSessionId = sessionId;
    const commandsRun: CodingCommandResult[] = [];

    const consumeLine = (line: string) => {
      const parsed = parseAgyStreamJsonLine(line);
      if (parsed) {
        if (parsed.textDelta) deltaText += parsed.textDelta;
        if (parsed.assistantText) lastAssistantText = parsed.assistantText;
        if (parsed.resultText) resultText = parsed.resultText;
      }
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) return;
      let raw: Record<string, unknown> | null = null;
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          raw = obj as Record<string, unknown>;
        }
      } catch {
        return;
      }
      if (!raw) return;
      if (typeof raw.session_id === "string" && raw.session_id.trim()) {
        resolvedSessionId = raw.session_id.trim();
      } else if (typeof raw.sessionId === "string" && raw.sessionId.trim()) {
        resolvedSessionId = raw.sessionId.trim();
      }
      if (raw.type === "tool_use" && typeof raw.name === "string") {
        const input =
          raw.input && typeof raw.input === "object"
            ? (raw.input as Record<string, unknown>)
            : {};
        const cmd = typeof input.command === "string" ? input.command : undefined;
        const filePath =
          typeof input.file_path === "string"
            ? input.file_path
            : typeof input.path === "string"
              ? input.path
              : undefined;
        req.onProgress?.({
          phase: "agent_running",
          message: cmd
            ? `Running: ${cmd.slice(0, 120)}`
            : filePath
              ? `Touching ${filePath}`
              : `Tool: ${raw.name}`,
          ...(cmd ? { currentCommand: cmd } : {}),
          ...(filePath ? { currentFile: filePath } : {}),
        });
        if (cmd) {
          commandsRun.push({ command: cmd, exitCode: 0 });
        }
      }
    };

    handle.child.stdout.setEncoding("utf8");
    handle.child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      for (
        let nl = buffer.indexOf("\n");
        nl !== -1;
        nl = buffer.indexOf("\n")
      ) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        consumeLine(line);
      }
    });

    const code = await handle.closed;
    await handle.dispose();
    if (buffer.trim()) consumeLine(buffer);

    if (req.signal.aborted) {
      throw new CodingSessionError("aborted", "Claude coding turn aborted.");
    }

    const stderr = handle.getStderr();
    if (code !== 0) {
      if (
        isResume &&
        /no conversation found|session.*not found|invalid session|could not resume/i.test(
          `${stderr}\n${resultText}`,
        )
      ) {
        throw new BackendSessionInvalidError(
          `Claude session "${sessionId}" could not be resumed: ${stderr || resultText}`,
          sessionId,
        );
      }
      throw new CodingSessionError(
        "runner_error",
        `Claude CLI exited with code ${code}: ${stderr || resultText || "unknown error"}`,
      );
    }

    const finalText = resultText || lastAssistantText || deltaText;
    return {
      summary: summarizeText(finalText),
      backendSessionRef: {
        agentId: req.agentId,
        sessionId: resolvedSessionId,
        transport: "claude-cli",
        updatedAt: new Date().toISOString(),
        resumedCount: isResume
          ? (req.resumeBackendSessionRef?.resumedCount ?? 0) + 1
          : 0,
      },
      commandsRun,
      openQuestions: extractOpenQuestionsFromText(finalText),
      rehydrated: Boolean(req.continuationContext),
      rawOutput: finalText,
    };
  }

  private async runAcpTurn(
    req: CodingAgentRunRequest,
    agentId: UnifiedAgentId,
  ): Promise<CodingAgentRunOutput> {
    const presetId = unifiedAgentToAcpAgentId(agentId) ?? "antigravity-acp";
    const target = resolveAcpTarget(
      { agentId: presetId },
      { env: this.env },
    );

    if (!target.found) {
      // Antigravity CLI fallback if agy exists without ACP preset match
      if (agentId === "antigravity") {
        const agy = resolveAgyClient({ env: this.env });
        if (agy.found) {
          return this.runAgyCliFallback(req, agy.executable, agy.environment);
        }
      }
      throw new CodingSessionError(
        "runner_error",
        `Coding backend "${agentId}" is not installed: ${target.reason}`,
      );
    }

    if (target.transport === "claude-cli") {
      return this.runClaudeCliTurn(req);
    }

    let pooled = this.acpPool.get(req.codingSessionId);
    if (pooled && (pooled.disposed || pooled.cwd !== req.cwd)) {
      await pooled.dispose().catch(() => {});
      this.acpPool.delete(req.codingSessionId);
      pooled = undefined;
    }

    if (!pooled) {
      const lifeController = new AbortController();
      const handle = spawnSandboxedProcess({
        executable: target.executable,
        args: target.args,
        cwd: req.cwd,
        env: target.environment,
        signal: lifeController.signal,
        stdinMode: "pipe",
      });
      const { writable, readable } = createWebStreamsForChild(handle.child);
      const stream = ndJsonStream(writable, readable);

      const entry: AcpPooledConnection = {
        codingSessionId: req.codingSessionId,
        agentId: req.agentId,
        sessionId: "",
        cwd: req.cwd,
        handle,
        conn: null as unknown as ReturnType<ReturnType<typeof acpClient>["connect"]>,
        activeCallbacks: null,
        disposed: false,
        dispose: async () => {
          entry.disposed = true;
          this.acpPool.delete(req.codingSessionId);
          lifeController.abort();
          await handle.dispose();
        },
      };

      const builder = acpClient({ name: "unapp-coding-session" })
        .onNotification(acpMethods.client.session.update, ({ params }) => {
          const cb = entry.activeCallbacks;
          if (!cb) return;
          const u = params.update as Record<string, unknown>;
          const kind = typeof u?.sessionUpdate === "string" ? u.sessionUpdate : "";
          if (kind === "agent_message_chunk") {
            const content = u.content as { type?: string; text?: string } | undefined;
            if (content?.type === "text" && typeof content.text === "string") {
              cb.collectedText += content.text;
            }
          } else if (kind === "tool_call" || kind === "tool_call_update") {
            const title = typeof u.title === "string" ? u.title : "Running tool";
            cb.onProgress?.({
              phase: "agent_running",
              message: title,
              currentCommand: title,
            });
          }
        })
        .onRequest(
          acpMethods.client.session.requestPermission,
          async ({
            params,
          }: {
            params: RequestPermissionRequest;
          }): Promise<RequestPermissionResponse> => {
            const cb = entry.activeCallbacks;
            const toolCall = (params as unknown as Record<string, unknown>)
              .toolCall as Record<string, unknown> | undefined;
            const title =
              typeof toolCall?.title === "string" ? toolCall.title : "";
            const rawInput = toolCall?.rawInput as
              | Record<string, unknown>
              | undefined;
            const command =
              typeof rawInput?.command === "string"
                ? rawInput.command
                : title || undefined;
            const targetPath =
              typeof rawInput?.path === "string"
                ? rawInput.path
                : typeof rawInput?.file_path === "string"
                  ? rawInput.file_path
                  : undefined;

            const decision = cb?.checkActionGuard?.({
              command,
              targetPath,
              operation: targetPath ? "write" : "exec",
            });
            if (decision && !decision.allowed) {
              if (cb) cb.pendingConfirmation = decision;
              const rejectOpt = params.options?.find(
                (o) => o.kind === "reject_once" || o.kind === "reject_always",
              );
              return rejectOpt
                ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
                : { outcome: { outcome: "cancelled" } };
            }
            const allowOpt = params.options?.find(
              (o) => o.kind === "allow_once" || o.kind === "allow_always",
            );
            return allowOpt
              ? { outcome: { outcome: "selected", optionId: allowOpt.optionId } }
              : { outcome: { outcome: "cancelled" } };
          },
        );

      entry.conn = builder.connect(stream);
      void handle.closed.then(() => {
        entry.disposed = true;
        this.acpPool.delete(req.codingSessionId);
      });

      try {
        const initRes = await entry.conn.agent.request(
          acpMethods.agent.initialize,
          {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: true },
              terminal: true,
            },
            clientInfo: {
              name: "unapp-coding-session",
              title: "UnApp Coding Session Engine",
              version: "0.1.0",
            },
          },
        );
        const supportsLoad = Boolean(
          (initRes as { agentCapabilities?: { loadSession?: boolean } })
            ?.agentCapabilities?.loadSession,
        );

        if (
          req.resumeBackendSessionRef?.sessionId &&
          req.resumeBackendSessionRef.transport === "acp" &&
          !req.continuationContext
        ) {
          if (!supportsLoad) {
            throw new BackendSessionInvalidError(
              `ACP agent "${agentId}" does not support session/load after restart.`,
              req.resumeBackendSessionRef.sessionId,
            );
          }
          try {
            await entry.conn.agent.request(acpMethods.agent.session.load, {
              sessionId: req.resumeBackendSessionRef.sessionId,
              cwd: req.cwd,
              mcpServers: [],
            });
            entry.sessionId = req.resumeBackendSessionRef.sessionId;
          } catch (err) {
            throw new BackendSessionInvalidError(
              `ACP session/load failed: ${err instanceof Error ? err.message : String(err)}`,
              req.resumeBackendSessionRef.sessionId,
            );
          }
        } else {
          const newRes = await entry.conn.agent.request(
            acpMethods.agent.session.new,
            { cwd: req.cwd, mcpServers: [] },
          );
          entry.sessionId = newRes.sessionId;
        }
        pooled = entry;
        this.acpPool.set(req.codingSessionId, entry);
      } catch (err) {
        await entry.dispose().catch(() => {});
        throw err;
      }
    }

    const active = {
      collectedText: "",
      commandsRun: [] as CodingCommandResult[],
      pendingConfirmation: undefined as
        | Extract<CodingGuardDecision, { allowed: false }>
        | undefined,
      onProgress: req.onProgress,
      checkActionGuard: req.checkActionGuard,
    };
    pooled.activeCallbacks = active;

    const onAbort = () => {
      void pooled?.conn.agent.notify(acpMethods.agent.session.cancel, {
        sessionId: pooled.sessionId,
      });
    };
    req.signal.addEventListener("abort", onAbort, { once: true });

    try {
      const promptText = req.continuationContext
        ? buildRehydrationPrompt(req.continuationContext, req.instruction)
        : req.turnIndex === 1
          ? `${req.systemPrompt}\n\n[TASK]\n${req.instruction}`
          : req.instruction;

      await pooled.conn.agent.request(acpMethods.agent.session.prompt, {
        sessionId: pooled.sessionId,
        prompt: [{ type: "text", text: promptText }],
      });

      if (req.signal.aborted) {
        throw new CodingSessionError("aborted", "ACP coding turn aborted.");
      }

      return {
        summary: summarizeText(active.collectedText),
        backendSessionRef: {
          agentId: req.agentId,
          sessionId: pooled.sessionId,
          transport: "acp",
          updatedAt: new Date().toISOString(),
          resumedCount: req.resumeBackendSessionRef
            ? (req.resumeBackendSessionRef.resumedCount ?? 0) + 1
            : 0,
        },
        commandsRun: active.commandsRun,
        openQuestions: extractOpenQuestionsFromText(active.collectedText),
        rehydrated: Boolean(req.continuationContext),
        rawOutput: active.collectedText,
        ...(active.pendingConfirmation
          ? {
              pendingConfirmation: {
                pendingAction: active.pendingConfirmation.pendingAction,
                confirmCardPayload:
                  active.pendingConfirmation.confirmCardPayload,
              },
            }
          : {}),
      };
    } finally {
      req.signal.removeEventListener("abort", onAbort);
      pooled.activeCallbacks = null;
    }
  }

  private async runAgyCliFallback(
    req: CodingAgentRunRequest,
    executable: string,
    env: Record<string, string | undefined>,
  ): Promise<CodingAgentRunOutput> {
    const promptText = req.continuationContext
      ? buildRehydrationPrompt(req.continuationContext, req.instruction)
      : `${req.systemPrompt}\n\n${req.instruction}`;
    const args = ["-p", promptText, "--output-format", "stream-json"];
    const safeModel = normalizeModelOverride(req.model);
    if (safeModel && SAFE_MODEL_RE.test(safeModel)) {
      args.push("--model", safeModel);
    }
    const handle = spawnSandboxedProcess({
      executable,
      args,
      cwd: req.cwd,
      env: env as any,
      signal: req.signal,
      stdinMode: "close",
    });

    let buffer = "";
    let deltaText = "";
    let resultText = "";
    let sessionId = req.resumeBackendSessionRef?.sessionId || randomUUID();

    const consumeLine = (line: string) => {
      const parsed = parseAgyStreamJsonLine(line);
      if (parsed) {
        if (parsed.textDelta) deltaText += parsed.textDelta;
        if (parsed.resultText) resultText = parsed.resultText;
      }
      const trimmed = line.trim();
      if (trimmed.startsWith("{")) {
        try {
          const raw = JSON.parse(trimmed) as Record<string, unknown>;
          if (typeof raw.session_id === "string" && raw.session_id.trim()) {
            sessionId = raw.session_id.trim();
          } else if (typeof raw.sessionId === "string" && raw.sessionId.trim()) {
            sessionId = raw.sessionId.trim();
          }
        } catch {
          /* ignore */
        }
      }
    };

    handle.child.stdout.setEncoding("utf8");
    handle.child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      for (
        let nl = buffer.indexOf("\n");
        nl !== -1;
        nl = buffer.indexOf("\n")
      ) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        consumeLine(line);
      }
    });

    const code = await handle.closed;
    await handle.dispose();
    if (buffer.trim()) consumeLine(buffer);
    if (req.signal.aborted) {
      throw new CodingSessionError("aborted", "Antigravity CLI turn aborted.");
    }
    if (code !== 0) {
      throw new CodingSessionError(
        "runner_error",
        `Antigravity CLI exited with code ${code}: ${handle.getStderr()}`,
      );
    }
    const finalText = resultText || deltaText;
    return {
      summary: summarizeText(finalText),
      backendSessionRef: {
        agentId: req.agentId,
        sessionId,
        transport: "agy-cli",
        updatedAt: new Date().toISOString(),
      },
      openQuestions: extractOpenQuestionsFromText(finalText),
      rehydrated: Boolean(req.continuationContext),
      rawOutput: finalText,
    };
  }

  async stopSession(codingSessionId: string): Promise<void> {
    const codex = this.codexPool.get(codingSessionId);
    if (codex) {
      this.codexPool.delete(codingSessionId);
      await codex.dispose().catch(() => {});
    }
    const acp = this.acpPool.get(codingSessionId);
    if (acp) {
      this.acpPool.delete(codingSessionId);
      await acp.dispose().catch(() => {});
    }
  }

  async dispose(): Promise<void> {
    const stops: Array<Promise<void>> = [];
    for (const id of Array.from(this.codexPool.keys())) {
      stops.push(this.stopSession(id));
    }
    for (const id of Array.from(this.acpPool.keys())) {
      stops.push(this.stopSession(id));
    }
    await Promise.all(stops);
  }
}
