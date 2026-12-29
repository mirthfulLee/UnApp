import { checked, type Request as Collaboration } from "../src/collaboration.ts";
import { checkedChanges, type Batch } from "../src/reflection.ts";
import { draftSchema } from "../src/team.ts";
import {
  normalizeEffortOverride,
  normalizeModelOverride,
  parsePureIntent,
  type Assignment,
  type BackendSessionRef,
  type Command,
  type Failure,
  type ReasoningEffort,
} from "../src/protocol.ts";
import {
  BridgeError,
  access,
  buildDisableMcpArgs,
  buildIntentSchemaJson,
  buildPromptForData,
  client,
  detectCodexPlatform,
  extractValidatedIntentEnvelope,
  isPAppBridgeRequest,
  restrictions,
  validatePAppBridgeOutput,
  type BridgeInferData,
  type CodexPlatform,
} from "./codex.ts";
import {
  attachInternalBridgeEnv,
  classifyCliFailure,
  resolveReadOnlyWorkspaceCwd,
  spawnSandboxedProcess,
  type SandboxedEnvironment,
} from "./sandboxRunner.ts";
import { translateCodexNotificationToActivityStep } from "./activityTranslator.ts";
import type { ActivityStep } from "../src/liveActivity.ts";
import {
  StreamOpCollector,
  buildOptimizedStreamPrompt,
  coerceModelTextToIntent,
  extractJsonObjectFromModelText,
  normalizeUsage,
  stripCodeFences,
} from "./providers/streamOps.ts";
import { runWithSessionMutex } from "./concurrencyScheduler.ts";
import {
  attachResultBackendSession,
  buildContinuationPrompt,
  computeContextUsage,
  extractRawUsageContextTokens,
  shouldReuseBackendSession,
} from "./sessionContext.ts";
import type { StreamContext, StreamEmit } from "./providers/types.ts";

const MAX_OUTPUT_BYTES = 512 * 1024;
const MAX_LINE_BYTES = 512 * 1024;
const MAX_POOLED_CODEX_SESSIONS = 8;
const CODEX_SESSION_IDLE_TTL_MS = 20 * 60 * 1000;
const CODEX_EXTRA_WORKER_IDLE_TTL_MS = 2 * 60 * 1000;

function resolveExtraWorkerIdleTtlMs(): number {
  const raw = process.env.UNAPP_EXTRA_WORKER_IDLE_TTL_MS?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const n = Number.parseInt(raw, 10);
    if (n >= 50 && n <= CODEX_SESSION_IDLE_TTL_MS) return n;
  }
  return CODEX_EXTRA_WORKER_IDLE_TTL_MS;
}

function effectiveCodexIdleTtlMs(): number {
  return codexSessionPool.size > 1
    ? resolveExtraWorkerIdleTtlMs()
    : CODEX_SESSION_IDLE_TTL_MS;
}

const ALLOWED_ITEM_TYPES = new Set([
  "userMessage",
  "agentMessage",
  "agent_message",
  "reasoning",
  "plan",
]);

export type CodexAppServerApprovalEvent = {
  method: string;
  params: unknown;
};

export type CodexAppServerRunOptions = {
  executable?: string;
  environment?: SandboxedEnvironment;
  platform?: CodexPlatform;
  disabledMcpServers?: readonly string[];
  skipMcpAccessCheck?: boolean;
  model?: string;
  effort?: ReasoningEffort;
  authorizedDir?: string;
  reuseSession?: boolean;
  pappId?: string;
  resumeSessionId?: string;
  prevTurnCount?: number;
  prevUsedTokens?: number;
  onBackendSession?: (session: BackendSessionRef) => void;
  onApprovalDenied?: (ev: CodexAppServerApprovalEvent) => void;
};

export function buildCodexThreadStartParams(opts: {
  cwd: string;
  model?: string;
  ephemeral?: boolean;
}): Record<string, unknown> {
  const safeModel = normalizeModelOverride(opts.model);
  const params: Record<string, unknown> = {
    cwd: opts.cwd,
    approvalPolicy: "never",
    sandbox: "read-only",
    ephemeral: opts.ephemeral ?? true,
    developerInstructions: "",
  };
  if (safeModel) params.model = safeModel;
  return params;
}

export function buildCodexThreadResumeParams(opts: {
  threadId: string;
  cwd: string;
  model?: string;
}): Record<string, unknown> {
  const safeModel = normalizeModelOverride(opts.model);
  const params: Record<string, unknown> = {
    threadId: opts.threadId,
    cwd: opts.cwd,
    approvalPolicy: "never",
    sandbox: "read-only",
  };
  if (safeModel) params.model = safeModel;
  return params;
}

export function buildCodexTurnStartParams(opts: {
  threadId: string;
  cwd: string;
  promptText: string;
  model?: string;
  effort?: ReasoningEffort;
  outputSchema?: unknown;
}): Record<string, unknown> {
  const safeModel = normalizeModelOverride(opts.model);
  const safeEffort = normalizeEffortOverride(opts.effort);
  const params: Record<string, unknown> = {
    threadId: opts.threadId,
    cwd: opts.cwd,
    approvalPolicy: "never",
    sandboxPolicy: {
      type: "readOnly",
      networkAccess: false,
    },
    input: [
      {
        type: "text",
        text: opts.promptText,
        text_elements: [],
      },
    ],
  };
  if (safeModel) params.model = safeModel;
  if (safeEffort) params.effort = safeEffort;
  if (opts.outputSchema !== undefined) params.outputSchema = opts.outputSchema;
  return params;
}

export function buildAppServerArgs(
  disabledMcpServers: readonly string[] = [],
): string[] {
  return [
    "app-server",
    "--stdio",
    ...restrictions,
    ...buildDisableMcpArgs(disabledMcpServers),
  ];
}

/**
 * UnApp's Codex App Server host is a strict read-only UI planner.
 * Every server-initiated approval, permission, tool-call, or elicitation request
 * is unconditionally rejected fail-closed.
 */
export function buildDeniedServerResponse(
  id: string | number,
  method: string,
): Record<string, unknown> {
  if (
    method === "item/commandExecution/requestApproval" ||
    method === "execCommandApproval" ||
    method === "item/fileChange/requestApproval" ||
    method === "applyPatchApproval"
  ) {
    return {
      jsonrpc: "2.0",
      id,
      result: { decision: "decline" },
    };
  }
  if (method === "item/permissions/requestApproval") {
    return {
      jsonrpc: "2.0",
      id,
      result: { permissions: {}, scope: "turn" },
    };
  }
  if (method === "item/tool/call") {
    return {
      jsonrpc: "2.0",
      id,
      result: { contentItems: [], success: false },
    };
  }
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32601,
      message: `UnApp read-only planner denies server request: ${method}`,
    },
  };
}

function classifyCodexTurnError(
  errorObj: unknown,
  stderrText: string,
): Failure {
  let msg = stderrText;
  if (errorObj && typeof errorObj === "object") {
    const rec = errorObj as Record<string, unknown>;
    if (typeof rec.message === "string") msg = rec.message + "\n" + msg;
    const info = rec.codexErrorInfo;
    if (typeof info === "string") msg = info + "\n" + msg;
    else if (info && typeof info === "object") {
      msg = JSON.stringify(info) + "\n" + msg;
    }
  }
  return classifyCliFailure(msg);
}

function normalizeCodexTokenUsage(rawParams: unknown): {
  billingUsage?: unknown;
  contextTokens?: number;
  modelContextWindow?: number;
} {
  if (!rawParams || typeof rawParams !== "object") return {};
  const params = rawParams as Record<string, unknown>;
  const tokenUsage =
    params.tokenUsage && typeof params.tokenUsage === "object"
      ? (params.tokenUsage as Record<string, unknown>)
      : params;
  const modelContextWindow =
    typeof tokenUsage.modelContextWindow === "number" &&
    tokenUsage.modelContextWindow > 0
      ? Math.round(tokenUsage.modelContextWindow)
      : typeof params.modelContextWindow === "number" &&
          params.modelContextWindow > 0
        ? Math.round(params.modelContextWindow)
        : undefined;
  const bucket =
    tokenUsage.last && typeof tokenUsage.last === "object"
      ? (tokenUsage.last as Record<string, unknown>)
      : tokenUsage.total && typeof tokenUsage.total === "object"
        ? (tokenUsage.total as Record<string, unknown>)
        : tokenUsage;
  const input =
    typeof bucket.inputTokens === "number"
      ? bucket.inputTokens
      : typeof bucket.input_tokens === "number"
        ? bucket.input_tokens
        : undefined;
  const output =
    typeof bucket.outputTokens === "number"
      ? bucket.outputTokens
      : typeof bucket.output_tokens === "number"
        ? bucket.output_tokens
        : undefined;
  const cached =
    typeof bucket.cachedInputTokens === "number"
      ? bucket.cachedInputTokens
      : typeof bucket.cached_input_tokens === "number"
        ? bucket.cached_input_tokens
        : undefined;

  const billingUsage =
    input !== undefined && output !== undefined
      ? {
          input_tokens: input,
          output_tokens: output,
          ...(cached !== undefined ? { cached_input_tokens: cached } : {}),
        }
      : undefined;

  const extracted = extractRawUsageContextTokens({
    ...tokenUsage,
    ...(modelContextWindow ? { modelContextWindow } : {}),
  });
  return {
    ...(billingUsage ? { billingUsage } : {}),
    ...(extracted.usedTokens !== undefined
      ? { contextTokens: extracted.usedTokens }
      : {}),
    ...(extracted.modelContextWindow ?? modelContextWindow
      ? { modelContextWindow: extracted.modelContextWindow ?? modelContextWindow }
      : {}),
  };
}

function validateStructuredOutput(
  data: BridgeInferData,
  val: unknown,
): unknown {
  if (isPAppBridgeRequest(data)) return validatePAppBridgeOutput(data, val);
  if ("phase" in data) return checked(data, val);
  if ("brief" in data) return draftSchema.parse(val);
  if ("evidence" in data) return checkedChanges(data, val);
  return extractValidatedIntentEnvelope(
    val,
    "lang" in data && data.lang === "zh" ? "zh" : "en",
  );
}

function buildStreamPrompt(data: Command): string {
  return buildOptimizedStreamPrompt(data).fullPrompt;
}

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

type ActiveTurnSink = {
  signal: AbortSignal;
  lang: "en" | "zh";
  onTextDelta: (delta: string) => void;
  onActivityStep?: (step: ActivityStep) => void;
  onUsage?: (rawUsage: unknown) => void;
  onContextUsage?: (usedTokens?: number, modelContextWindow?: number) => void;
  onApprovalDenied?: (ev: CodexAppServerApprovalEvent) => void;
  totalDeltaBytes: number;
  lastAgentMessage: string;
  accumulatedDeltas: string;
  reasoningDigest: string;
  lastReasoningEmitAt: number;
  streamFault: BridgeError | null;
  fatalNotificationError: BridgeError | null;
  deniedRequests: string[];
  activeTurnId: string | null;
  settled: boolean;
  resolve: () => void;
  reject: (err: Error) => void;
};

class CodexAppServerClient {
  readonly executable: string;
  readonly authorizedDirKey: string;
  readonly disabledMcpKey: string;
  readonly cwd: string;
  readonly cleanupWorkspace: () => Promise<void>;
  threadId: string | null = null;
  pappId?: string;
  turnCount = 0;
  lastUsedTokens = 0;
  lastUsedAt = Date.now();
  busy = false;
  disposed = false;
  private nextId = 1;
  private readonly pending = new Map<string | number, PendingRequest>();
  private readonly lifeController = new AbortController();
  private readonly handle: ReturnType<typeof spawnSandboxedProcess>;
  private activeTurn: ActiveTurnSink | null = null;
  private lineBuffer = "";
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: {
    executable: string;
    environment: SandboxedEnvironment;
    disabledMcpServers: readonly string[];
    cwd: string;
    authorizedDirKey: string;
    cleanupWorkspace: () => Promise<void>;
    pappId?: string;
  }) {
    this.executable = opts.executable;
    this.authorizedDirKey = opts.authorizedDirKey;
    this.disabledMcpKey = [...opts.disabledMcpServers].sort().join(",");
    this.cwd = opts.cwd;
    this.cleanupWorkspace = opts.cleanupWorkspace;
    this.pappId = opts.pappId;

    this.handle = spawnSandboxedProcess({
      executable: opts.executable,
      args: buildAppServerArgs(opts.disabledMcpServers),
      cwd: opts.cwd,
      env: opts.environment,
      signal: this.lifeController.signal,
      stdinMode: "pipe",
    });

    this.handle.child.stdout.setEncoding("utf8");
    this.handle.child.stdout.on("data", (chunk: string) => {
      this.lineBuffer += chunk;
      if (Buffer.byteLength(this.lineBuffer, "utf8") > MAX_LINE_BYTES) {
        const fault = new BridgeError("invalid");
        if (this.activeTurn) this.activeTurn.streamFault = fault;
        this.handle.kill();
        this.failAll(fault);
        return;
      }
      for (
        let nl = this.lineBuffer.indexOf("\n");
        nl !== -1;
        nl = this.lineBuffer.indexOf("\n")
      ) {
        const line = this.lineBuffer.slice(0, nl);
        this.lineBuffer = this.lineBuffer.slice(nl + 1);
        this.handleMessage(line);
      }
    });

    void this.handle.closed.then((code) => {
      if (this.lineBuffer.trim()) {
        this.handleMessage(this.lineBuffer);
        this.lineBuffer = "";
      }
      this.disposed = true;
      if (this.idleTimer) {
        clearTimeout(this.idleTimer);
        this.idleTimer = null;
      }
      if (this.threadId) {
        codexSessionPool.delete(this.threadId);
      }
      const turn = this.activeTurn;
      if (turn && !turn.settled) {
        if (turn.streamFault) {
          this.failAll(turn.streamFault);
        } else if (turn.signal.aborted) {
          this.failAll(new BridgeError("timeout"));
        } else if (turn.fatalNotificationError) {
          this.failAll(turn.fatalNotificationError);
        } else {
          const stderr = this.handle.getStderr();
          const kind: Failure =
            code === null && /ENOENT|spawn/i.test(stderr)
              ? "unavailable"
              : classifyCliFailure(stderr);
          this.failAll(new BridgeError(kind));
        }
      } else if (this.pending.size > 0) {
        const stderr = this.handle.getStderr();
        const kind: Failure =
          code === null && /ENOENT|spawn/i.test(stderr)
            ? "unavailable"
            : classifyCliFailure(stderr);
        this.failAll(new BridgeError(kind));
      }
    });
  }

  private writeJsonLine(payload: Record<string, unknown>): void {
    const stdin = this.handle.child.stdin;
    if (stdin.destroyed || stdin.writableEnded) return;
    try {
      stdin.write(JSON.stringify(payload) + "\n");
    } catch {
      /* ignore write-after-close */
    }
  }

  sendRequest<T = unknown>(
    method: string,
    reqParams: Record<string, unknown>,
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new BridgeError("failed"));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.writeJsonLine({
        jsonrpc: "2.0",
        id,
        method,
        params: reqParams,
      });
    });
  }

  sendNotification(
    method: string,
    notifParams?: Record<string, unknown>,
  ): void {
    this.writeJsonLine({
      jsonrpc: "2.0",
      method,
      ...(notifParams ? { params: notifParams } : {}),
    });
  }

  get spawnError(): Promise<never> {
    return this.handle.spawnError;
  }

  getStderr(): string {
    return this.handle.getStderr();
  }

  private failAll(err: Error): void {
    for (const [, waiter] of this.pending) {
      waiter.reject(err);
    }
    this.pending.clear();
    if (this.activeTurn && !this.activeTurn.settled) {
      this.activeTurn.settled = true;
      this.activeTurn.reject(err);
    }
  }

  private handleMessage(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let msg: unknown;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;
    const rec = msg as Record<string, unknown>;

    // 1. Response to one of our client requests
    if (
      (typeof rec.id === "number" || typeof rec.id === "string") &&
      typeof rec.method !== "string"
    ) {
      const waiter = this.pending.get(rec.id);
      if (!waiter) return;
      this.pending.delete(rec.id);
      if (rec.error && typeof rec.error === "object") {
        const errObj = rec.error as Record<string, unknown>;
        const errMsg =
          typeof errObj.message === "string"
            ? errObj.message
            : "Codex app-server JSON-RPC error";
        waiter.reject(new BridgeError(classifyCliFailure(errMsg), errMsg));
      } else {
        if (
          this.activeTurn &&
          rec.result &&
          typeof rec.result === "object" &&
          "turn" in (rec.result as Record<string, unknown>)
        ) {
          const turnRec = (rec.result as { turn?: { id?: unknown } }).turn;
          if (typeof turnRec?.id === "string" && turnRec.id) {
            this.activeTurn.activeTurnId = turnRec.id;
          }
        }
        waiter.resolve(rec.result);
      }
      return;
    }

    // 2. Server-initiated request -> ALWAYS fail-closed deny
    if (
      (typeof rec.id === "number" || typeof rec.id === "string") &&
      typeof rec.method === "string"
    ) {
      this.activeTurn?.deniedRequests.push(rec.method);
      this.activeTurn?.onApprovalDenied?.({
        method: rec.method,
        params: rec.params,
      });
      this.writeJsonLine(buildDeniedServerResponse(rec.id, rec.method));
      return;
    }

    // 3. Server notification
    if (typeof rec.method === "string") {
      const turn = this.activeTurn;
      if (!turn) return;
      const notifParams =
        rec.params && typeof rec.params === "object"
          ? (rec.params as Record<string, unknown>)
          : {};

      if (rec.method === "item/agentMessage/delta") {
        if (turn.signal.aborted || turn.streamFault) return;
        const delta = typeof notifParams.delta === "string" ? notifParams.delta : "";
        if (!delta) return;
        turn.totalDeltaBytes += Buffer.byteLength(delta, "utf8");
        if (turn.totalDeltaBytes > MAX_OUTPUT_BYTES) {
          turn.streamFault = new BridgeError("invalid");
          this.handle.kill();
          this.failAll(turn.streamFault);
          return;
        }
        turn.accumulatedDeltas += delta;
        try {
          turn.onTextDelta(delta);
        } catch (err) {
          turn.streamFault =
            err instanceof BridgeError ? err : new BridgeError("invalid");
          this.handle.kill();
          this.failAll(turn.streamFault);
        }
        return;
      }

      if (
        rec.method === "item/reasoning/summaryTextDelta" ||
        rec.method === "item/reasoning/textDelta"
      ) {
        if (turn.onActivityStep) {
          const delta =
            typeof notifParams.delta === "string"
              ? notifParams.delta
              : typeof notifParams.text === "string"
                ? notifParams.text
                : "";
          if (delta) {
            turn.reasoningDigest = (turn.reasoningDigest + delta).slice(-240);
            const nowMs = Date.now();
            if (
              nowMs - turn.lastReasoningEmitAt >= 250 ||
              /[.。!?\n]$/.test(delta)
            ) {
              turn.lastReasoningEmitAt = nowMs;
              const actStep = translateCodexNotificationToActivityStep(
                rec.method,
                { ...notifParams, delta: turn.reasoningDigest },
                turn.lang,
                nowMs,
              );
              if (actStep) {
                try {
                  turn.onActivityStep(actStep);
                } catch {
                  /* ignore telemetry observer errors */
                }
              }
            }
          }
        }
        return;
      }

      if (rec.method === "item/started") {
        if (turn.onActivityStep) {
          const actStep = translateCodexNotificationToActivityStep(
            rec.method,
            notifParams,
            turn.lang,
          );
          if (actStep) {
            try {
              turn.onActivityStep(actStep);
            } catch {
              /* ignore telemetry observer errors */
            }
          }
        }
        return;
      }

      if (rec.method === "item/completed") {
        const item =
          notifParams.item && typeof notifParams.item === "object"
            ? (notifParams.item as Record<string, unknown>)
            : undefined;
        const itemType = typeof item?.type === "string" ? item.type : "";
        if (itemType && !ALLOWED_ITEM_TYPES.has(itemType)) {
          turn.streamFault = new BridgeError("invalid");
          this.handle.kill();
          this.failAll(turn.streamFault);
          return;
        }
        if (turn.onActivityStep && itemType && itemType !== "agentMessage" && itemType !== "agent_message" && itemType !== "userMessage") {
          const actStep = translateCodexNotificationToActivityStep(
            rec.method,
            notifParams,
            turn.lang,
          );
          if (actStep) {
            try {
              turn.onActivityStep(actStep);
            } catch {
              /* ignore telemetry observer errors */
            }
          }
        }
        if (
          (itemType === "agentMessage" || itemType === "agent_message") &&
          typeof item?.text === "string"
        ) {
          turn.lastAgentMessage = item.text;
        }
        return;
      }

      if (rec.method === "thread/tokenUsage/updated") {
        const parsed = normalizeCodexTokenUsage(notifParams);
        if (parsed.billingUsage) turn.onUsage?.(parsed.billingUsage);
        if (
          parsed.contextTokens !== undefined ||
          parsed.modelContextWindow !== undefined
        ) {
          turn.onContextUsage?.(parsed.contextTokens, parsed.modelContextWindow);
        }
        return;
      }

      if (rec.method === "error") {
        if (notifParams.willRetry !== true) {
          turn.fatalNotificationError = new BridgeError(
            classifyCodexTurnError(notifParams.error, this.handle.getStderr()),
          );
        }
        return;
      }

      if (rec.method === "turn/completed") {
        const turnObj =
          notifParams.turn && typeof notifParams.turn === "object"
            ? (notifParams.turn as Record<string, unknown>)
            : {};
        if (turnObj.tokenUsage || notifParams.tokenUsage) {
          const parsed = normalizeCodexTokenUsage(
            turnObj.tokenUsage ? turnObj : notifParams,
          );
          if (parsed.billingUsage) turn.onUsage?.(parsed.billingUsage);
          if (
            parsed.contextTokens !== undefined ||
            parsed.modelContextWindow !== undefined
          ) {
            turn.onContextUsage?.(parsed.contextTokens, parsed.modelContextWindow);
          }
        }
        const status =
          typeof turnObj.status === "string" ? turnObj.status : "completed";
        if (Array.isArray(turnObj.items)) {
          for (const rawItem of turnObj.items) {
            if (!rawItem || typeof rawItem !== "object") continue;
            const item = rawItem as Record<string, unknown>;
            const t = typeof item.type === "string" ? item.type : "";
            if (t && !ALLOWED_ITEM_TYPES.has(t)) {
              turn.streamFault = new BridgeError("invalid");
              turn.settled = true;
              turn.reject(turn.streamFault);
              return;
            }
            if (
              (t === "agentMessage" || t === "agent_message") &&
              typeof item.text === "string"
            ) {
              turn.lastAgentMessage = item.text;
            }
          }
        }
        if (status === "completed") {
          if (!turn.settled) {
            turn.settled = true;
            turn.resolve();
          }
        } else if (status === "interrupted") {
          if (!turn.settled) {
            turn.settled = true;
            turn.reject(
              new BridgeError(turn.signal.aborted ? "timeout" : "failed"),
            );
          }
        } else {
          if (!turn.settled) {
            turn.settled = true;
            turn.reject(
              new BridgeError(
                classifyCodexTurnError(turnObj.error, this.handle.getStderr()),
              ),
            );
          }
        }
      }
    }
  }

  async initialize(signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new BridgeError("timeout");
    const onAbort = () => this.failAll(new BridgeError("timeout"));
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await Promise.race([
        this.sendRequest("initialize", {
          clientInfo: {
            name: "unapp",
            title: "UnApp Read-Only UI Planner",
            version: "0.1.0",
          },
          capabilities: {
            experimentalApi: false,
            requestAttestation: false,
            mcpServerOpenaiFormElicitation: false,
          },
        }),
        this.spawnError,
      ]);
      if (signal.aborted) throw new BridgeError("timeout");
      this.sendNotification("initialized");
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  async startThread(opts: {
    model?: string;
    ephemeral: boolean;
    signal: AbortSignal;
  }): Promise<string> {
    if (opts.signal.aborted) throw new BridgeError("timeout");
    const threadRes = (await this.sendRequest<{ thread?: { id?: string } }>(
      "thread/start",
      buildCodexThreadStartParams({
        cwd: this.cwd,
        model: opts.model,
        ephemeral: opts.ephemeral,
      }),
    )) as { thread?: { id?: string } };
    const threadId = threadRes?.thread?.id;
    if (!threadId || typeof threadId !== "string") {
      throw new BridgeError("invalid");
    }
    this.threadId = threadId;
    return threadId;
  }

  async resumeThread(opts: {
    threadId: string;
    model?: string;
    signal: AbortSignal;
  }): Promise<string> {
    if (opts.signal.aborted) throw new BridgeError("timeout");
    const res = (await this.sendRequest<{ thread?: { id?: string } }>(
      "thread/resume",
      buildCodexThreadResumeParams({
        threadId: opts.threadId,
        cwd: this.cwd,
        model: opts.model,
      }),
    )) as { thread?: { id?: string } };
    const resumedId = res?.thread?.id || opts.threadId;
    this.threadId = resumedId;
    return resumedId;
  }

  async runTurn(opts: {
    promptText: string;
    lang?: "en" | "zh";
    model?: string;
    effort?: ReasoningEffort;
    outputSchema?: unknown;
    signal: AbortSignal;
    onTextDelta: (delta: string) => void;
    onActivityStep?: (step: ActivityStep) => void;
    onUsage?: (rawUsage: unknown) => void;
    onContextUsage?: (usedTokens?: number, modelContextWindow?: number) => void;
    onApprovalDenied?: (ev: CodexAppServerApprovalEvent) => void;
  }): Promise<{
    finalText: string;
    deniedRequests: string[];
  }> {
    if (!this.threadId) throw new BridgeError("invalid");
    opts.signal.throwIfAborted();
    this.clearIdleTimer();
    this.busy = true;

    let resolveTurn!: () => void;
    let rejectTurn!: (err: Error) => void;
    const turnDone = new Promise<void>((resolve, reject) => {
      resolveTurn = resolve;
      rejectTurn = reject;
    });
    turnDone.catch(() => {});

    const sink: ActiveTurnSink = {
      signal: opts.signal,
      lang: opts.lang ?? "en",
      onTextDelta: opts.onTextDelta,
      onActivityStep: opts.onActivityStep,
      onUsage: opts.onUsage,
      onContextUsage: opts.onContextUsage,
      onApprovalDenied: opts.onApprovalDenied,
      totalDeltaBytes: 0,
      lastAgentMessage: "",
      accumulatedDeltas: "",
      reasoningDigest: "",
      lastReasoningEmitAt: 0,
      streamFault: null,
      fatalNotificationError: null,
      deniedRequests: [],
      activeTurnId: null,
      settled: false,
      resolve: resolveTurn,
      reject: rejectTurn,
    };
    this.activeTurn = sink;

    const onAbort = () => {
      void (async () => {
        if (this.threadId && sink.activeTurnId) {
          this.writeJsonLine({
            jsonrpc: "2.0",
            id: this.nextId++,
            method: "turn/interrupt",
            params: { threadId: this.threadId, turnId: sink.activeTurnId },
          });
          await Promise.race([
            this.handle.closed,
            new Promise<void>((r) => setTimeout(r, 120)),
          ]);
        }
        if (!sink.settled) {
          sink.settled = true;
          sink.reject(new BridgeError("timeout"));
        }
      })();
    };
    opts.signal.addEventListener("abort", onAbort, { once: true });

    try {
      const turnRes = (await this.sendRequest<{ turn?: { id?: string } }>(
        "turn/start",
        buildCodexTurnStartParams({
          threadId: this.threadId,
          cwd: this.cwd,
          promptText: opts.promptText,
          model: opts.model,
          effort: opts.effort,
          outputSchema: opts.outputSchema,
        }),
      )) as { turn?: { id?: string } };
      if (turnRes?.turn?.id && typeof turnRes.turn.id === "string") {
        sink.activeTurnId = turnRes.turn.id;
      }

      await turnDone;

      if (sink.streamFault) throw sink.streamFault;
      if (opts.signal.aborted) throw new BridgeError("timeout");
      if (
        sink.fatalNotificationError &&
        !sink.lastAgentMessage &&
        !sink.accumulatedDeltas
      ) {
        throw sink.fatalNotificationError;
      }

      this.turnCount += 1;
      this.lastUsedAt = Date.now();
      return {
        finalText: sink.lastAgentMessage || sink.accumulatedDeltas,
        deniedRequests: sink.deniedRequests,
      };
    } finally {
      opts.signal.removeEventListener("abort", onAbort);
      this.activeTurn = null;
      this.busy = false;
    }
  }

  clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  armIdleTimer(ttlMs = effectiveCodexIdleTtlMs()): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      if (this.busy) {
        this.armIdleTimer();
        return;
      }
      if (this.threadId) {
        codexSessionPool.delete(this.threadId);
      }
      void this.dispose();
    }, ttlMs);
    this.idleTimer.unref?.();
  }

  async dispose(): Promise<void> {
    this.clearIdleTimer();
    if (this.threadId && codexSessionPool.get(this.threadId) === this) {
      codexSessionPool.delete(this.threadId);
    }
    if (this.disposed) {
      await this.cleanupWorkspace().catch(() => {});
      return;
    }
    this.disposed = true;
    this.lifeController.abort();
    await this.handle.dispose().catch(() => {});
    await this.cleanupWorkspace().catch(() => {});
  }
}

const codexSessionPool = new Map<string, CodexAppServerClient>();

function pruneCodexSessionPool(): void {
  while (codexSessionPool.size >= MAX_POOLED_CODEX_SESSIONS) {
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, entry] of codexSessionPool.entries()) {
      if (entry.busy) continue;
      if (entry.lastUsedAt < oldestTs) {
        oldestTs = entry.lastUsedAt;
        oldestKey = k;
      }
    }
    if (!oldestKey) break;
    const victim = codexSessionPool.get(oldestKey);
    codexSessionPool.delete(oldestKey);
    void victim?.dispose();
  }
}

export function getCodexSessionPoolSize(): number {
  return codexSessionPool.size;
}

export async function evictCodexSession(filter: {
  sessionId?: string;
  pappId?: string;
  clearAll?: boolean;
}): Promise<number> {
  const targets: CodexAppServerClient[] = [];
  for (const [key, entry] of codexSessionPool.entries()) {
    const match =
      filter.clearAll ||
      (filter.sessionId && key === filter.sessionId) ||
      (filter.pappId && entry.pappId === filter.pappId);
    if (match) {
      codexSessionPool.delete(key);
      targets.push(entry);
    }
  }
  await Promise.all(targets.map((t) => t.dispose()));
  return targets.length;
}

export async function disposeAllCodexSessions(): Promise<void> {
  await evictCodexSession({ clearAll: true });
}

export async function runCodexAppServerTurn(params: {
  cwd?: string;
  authorizedDir?: string;
  cwdPrefix?: string;
  promptText: string;
  continuationPromptText?: string;
  outputSchema?: unknown;
  disabledMcpServers: readonly string[];
  executable?: string;
  environment?: SandboxedEnvironment;
  model?: string;
  effort?: ReasoningEffort;
  reuseSession?: boolean;
  pappId?: string;
  resumeSessionId?: string;
  prevTurnCount?: number;
  prevUsedTokens?: number;
  lang?: "en" | "zh";
  signal: AbortSignal;
  onTextDelta: (delta: string) => void;
  onActivityStep?: (step: ActivityStep) => void;
  onUsage?: (rawUsage: unknown) => void;
  onApprovalDenied?: (ev: CodexAppServerApprovalEvent) => void;
}): Promise<{
  finalText: string;
  deniedRequests: string[];
  threadId: string;
  reusedSession: boolean;
  backendSession?: BackendSessionRef;
}> {
  const mutexKey =
    params.reuseSession && params.resumeSessionId
      ? `codex-thread:${params.resumeSessionId}`
      : undefined;
  return runWithSessionMutex(mutexKey, params.signal, () =>
    runCodexAppServerTurnInner(params),
  );
}

async function runCodexAppServerTurnInner(params: {
  cwd?: string;
  authorizedDir?: string;
  cwdPrefix?: string;
  promptText: string;
  continuationPromptText?: string;
  outputSchema?: unknown;
  disabledMcpServers: readonly string[];
  executable?: string;
  environment?: SandboxedEnvironment;
  model?: string;
  effort?: ReasoningEffort;
  reuseSession?: boolean;
  pappId?: string;
  resumeSessionId?: string;
  prevTurnCount?: number;
  prevUsedTokens?: number;
  lang?: "en" | "zh";
  signal: AbortSignal;
  onTextDelta: (delta: string) => void;
  onActivityStep?: (step: ActivityStep) => void;
  onUsage?: (rawUsage: unknown) => void;
  onApprovalDenied?: (ev: CodexAppServerApprovalEvent) => void;
}): Promise<{
  finalText: string;
  deniedRequests: string[];
  threadId: string;
  reusedSession: boolean;
  backendSession?: BackendSessionRef;
}> {
  params.signal.throwIfAborted();

  const executable = params.executable ?? client.executable;
  const environment = params.environment ?? client.environment;
  const authorizedDirKey = params.authorizedDir?.trim() || "";
  const disabledMcpKey = [...params.disabledMcpServers].sort().join(",");
  const wantsPersist = Boolean(params.reuseSession);

  let reportedContextTokens: number | undefined;
  let reportedContextWindow: number | undefined;
  const onContextUsage = (used?: number, win?: number) => {
    if (used !== undefined) reportedContextTokens = used;
    if (win !== undefined) reportedContextWindow = win;
  };

  const makeWorkspace = async () => {
    if (params.cwd) {
      return { cwd: params.cwd, cleanup: async () => {} };
    }
    return resolveReadOnlyWorkspaceCwd(
      params.authorizedDir,
      params.cwdPrefix ?? "unapp-codex-appserver-",
    );
  };

  const buildSessionRef = (
    threadId: string,
    turnCount: number,
    promptLen: number,
    finalText: string,
    prevUsedTokens: number,
  ): BackendSessionRef => {
    const contextUsage = computeContextUsage({
      usedTokens: reportedContextTokens,
      modelContextWindow: reportedContextWindow,
      agentId: "codex",
      modelId: params.model,
      promptChars: promptLen,
      responseChars: finalText.length,
      prevUsedTokens,
    });
    return {
      agentId: "codex",
      sessionId: threadId,
      turnCount,
      updatedAt: Date.now(),
      contextUsage,
    };
  };

  // Path 1: Warm pool reuse (0 cold-start!)
  if (wantsPersist && params.resumeSessionId) {
    const pooled = codexSessionPool.get(params.resumeSessionId);
    if (
      pooled &&
      !pooled.disposed &&
      !pooled.busy &&
      pooled.executable === executable &&
      pooled.authorizedDirKey === authorizedDirKey &&
      pooled.disabledMcpKey === disabledMcpKey
    ) {
      const turnPrompt = params.continuationPromptText ?? params.promptText;
      try {
        const res = await pooled.runTurn({
          promptText: turnPrompt,
          lang: params.lang,
          model: params.model,
          effort: params.effort,
          outputSchema: params.outputSchema,
          signal: params.signal,
          onTextDelta: params.onTextDelta,
          onActivityStep: params.onActivityStep,
          onUsage: params.onUsage,
          onContextUsage,
          onApprovalDenied: params.onApprovalDenied,
        });
        const sessionRef = buildSessionRef(
          pooled.threadId!,
          pooled.turnCount,
          turnPrompt.length,
          res.finalText,
          pooled.lastUsedTokens || params.prevUsedTokens || 0,
        );
        pooled.lastUsedTokens = sessionRef.contextUsage?.usedTokens ?? pooled.lastUsedTokens;
        pooled.armIdleTimer();
        return {
          ...res,
          threadId: pooled.threadId!,
          reusedSession: true,
          backendSession: sessionRef,
        };
      } catch (err) {
        await pooled.dispose();
        if (params.signal.aborted) throw new BridgeError("timeout");
        if (err instanceof BridgeError && (err.code === "invalid" || err.code === "login" || err.code === "limit")) {
          throw err;
        }
        // Fall through silently to cold resume / graceful fresh thread rebuild
      }
    }
  }

  // Path 2: Cold `thread/resume` when sessionId exists (e.g. after server restart or pool eviction)
  if (wantsPersist && params.resumeSessionId) {
    reportedContextTokens = undefined;
    reportedContextWindow = undefined;
    const ws = await makeWorkspace();
    const conn = new CodexAppServerClient({
      executable,
      environment,
      disabledMcpServers: params.disabledMcpServers,
      cwd: ws.cwd,
      authorizedDirKey,
      cleanupWorkspace: ws.cleanup,
      pappId: params.pappId,
    });
    const turnPrompt = params.continuationPromptText ?? params.promptText;
    try {
      await conn.initialize(params.signal);
      const resumedId = await conn.resumeThread({
        threadId: params.resumeSessionId,
        model: params.model,
        signal: params.signal,
      });
      conn.turnCount = Math.max(0, params.prevTurnCount ?? 1);
      const res = await conn.runTurn({
        promptText: turnPrompt,
        lang: params.lang,
        model: params.model,
        effort: params.effort,
        outputSchema: params.outputSchema,
        signal: params.signal,
        onTextDelta: params.onTextDelta,
        onActivityStep: params.onActivityStep,
        onUsage: params.onUsage,
        onContextUsage,
        onApprovalDenied: params.onApprovalDenied,
      });
      const sessionRef = buildSessionRef(
        resumedId,
        conn.turnCount,
        turnPrompt.length,
        res.finalText,
        params.prevUsedTokens ?? 0,
      );
      conn.lastUsedTokens = sessionRef.contextUsage?.usedTokens ?? 0;
      pruneCodexSessionPool();
      codexSessionPool.set(resumedId, conn);
      conn.armIdleTimer();
      return {
        ...res,
        threadId: resumedId,
        reusedSession: true,
        backendSession: sessionRef,
      };
    } catch (err) {
      await conn.dispose();
      if (params.signal.aborted) throw new BridgeError("timeout");
      if (err instanceof BridgeError && (err.code === "invalid" || err.code === "login" || err.code === "limit")) {
        throw err;
      }
      // Graceful Re-hydration Fallback (Scene D): silently open a fresh thread below!
    }
  }

  // Path 3: Fresh thread (`ephemeral: false` when persistent, `ephemeral: true` for one-shot legacy callers)
  reportedContextTokens = undefined;
  reportedContextWindow = undefined;
  const ws = await makeWorkspace();
  const conn = new CodexAppServerClient({
    executable,
    environment,
    disabledMcpServers: params.disabledMcpServers,
    cwd: ws.cwd,
    authorizedDirKey,
    cleanupWorkspace: ws.cleanup,
    pappId: params.pappId,
  });

  try {
    await conn.initialize(params.signal);
    const threadId = await conn.startThread({
      model: params.model,
      ephemeral: !wantsPersist,
      signal: params.signal,
    });
    const res = await conn.runTurn({
      promptText: params.promptText,
      lang: params.lang,
      model: params.model,
      effort: params.effort,
      outputSchema: params.outputSchema,
      signal: params.signal,
      onTextDelta: params.onTextDelta,
      onActivityStep: params.onActivityStep,
      onUsage: params.onUsage,
      onContextUsage,
      onApprovalDenied: params.onApprovalDenied,
    });

    if (wantsPersist) {
      if (params.pappId) {
        await evictCodexSession({ pappId: params.pappId });
      }
      const sessionRef = buildSessionRef(
        threadId,
        conn.turnCount,
        params.promptText.length,
        res.finalText,
        0,
      );
      conn.lastUsedTokens = sessionRef.contextUsage?.usedTokens ?? 0;
      pruneCodexSessionPool();
      codexSessionPool.set(threadId, conn);
      conn.armIdleTimer();
      return {
        ...res,
        threadId,
        reusedSession: false,
        backendSession: sessionRef,
      };
    }

    await conn.dispose();
    return {
      ...res,
      threadId,
      reusedSession: false,
    };
  } catch (err) {
    const stderr = conn.getStderr();
    await conn.dispose();
    if (params.signal.aborted) throw new BridgeError("timeout");
    if (err instanceof BridgeError) throw err;
    const msg = (err instanceof Error ? err.message : String(err ?? "")) + "\n" + stderr;
    if (/ENOENT|spawn/i.test(msg)) throw new BridgeError("unavailable");
    throw new BridgeError(classifyCliFailure(msg));
  }
}

async function resolveDisabledMcpServers(
  cwd: string,
  signal: AbortSignal,
  opts: CodexAppServerRunOptions,
): Promise<readonly string[]> {
  if (opts.skipMcpAccessCheck) {
    return opts.disabledMcpServers ?? [];
  }
  const check = await access(cwd, signal, opts.platform ?? detectCodexPlatform());
  if (!check.available) throw new BridgeError("unavailable");
  return check.disabledMcpServers ?? [];
}

export async function executeCodexAppServer(
  data: BridgeInferData,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
  opts: CodexAppServerRunOptions = {},
): Promise<unknown> {
  const isCommand = shouldReuseBackendSession(data);
  const reuseSession = opts.reuseSession ?? isCommand;
  const cmdData = isCommand ? data : undefined;
  const resumeSessionId =
    opts.resumeSessionId ??
    (cmdData?.backendSession?.agentId === "codex"
      ? cmdData.backendSession.sessionId
      : undefined);

  let disabledMcpServers: readonly string[];
  if (opts.skipMcpAccessCheck) {
    disabledMcpServers = opts.disabledMcpServers ?? [];
  } else {
    const probeWs = await resolveReadOnlyWorkspaceCwd(
      opts.authorizedDir,
      "unapp-codex-probe-",
    );
    try {
      disabledMcpServers = await resolveDisabledMcpServers(
        probeWs.cwd,
        signal,
        opts,
      );
    } finally {
      await probeWs.cleanup();
    }
  }

  reportUsage?.("unknown");

  let outputSchema: unknown;
  try {
    outputSchema = JSON.parse(buildIntentSchemaJson(data));
  } catch {
    outputSchema = undefined;
  }

  const reqModel =
    opts.model ??
    ("modelId" in data ? normalizeModelOverride(data.modelId) : undefined);
  const reqEffort =
    opts.effort ??
    ("effort" in data ? normalizeEffortOverride(data.effort) : undefined);

  const fullPrompt = buildPromptForData(data);
  const continuationPrompt = cmdData
    ? buildContinuationPrompt(cmdData, { mode: "intent" })
    : undefined;

  const res = await runCodexAppServerTurn({
    authorizedDir: opts.authorizedDir,
    cwdPrefix: "unapp-codex-appserver-",
    promptText: fullPrompt,
    continuationPromptText: continuationPrompt,
    outputSchema,
    disabledMcpServers,
    executable: opts.executable,
    environment: opts.environment,
    model: reqModel,
    effort: reqEffort,
    reuseSession,
    pappId: opts.pappId ?? cmdData?.pappId,
    resumeSessionId,
    prevTurnCount: opts.prevTurnCount ?? cmdData?.backendSession?.turnCount,
    prevUsedTokens: opts.prevUsedTokens ?? cmdData?.backendSession?.usedTokens,
    signal,
    onTextDelta: () => {},
    onUsage: (raw) => {
      const normalized = normalizeUsage(raw);
      if (normalized) reportUsage?.(normalized);
    },
    onApprovalDenied: opts.onApprovalDenied,
  });

  if (res.backendSession) {
    opts.onBackendSession?.(res.backendSession);
  }

  const cleaned = stripCodeFences(res.finalText);
  if (!cleaned) throw new BridgeError("invalid");
  const pappReq = isPAppBridgeRequest(data) ? data : undefined;
  const collaboration = !pappReq && "phase" in data ? data : undefined;
  const batch = !pappReq && "evidence" in data ? data : undefined;
  const delegating = !pappReq && "brief" in data;

  let out: unknown;
  try {
    const parsedJson = extractJsonObjectFromModelText(res.finalText);
    if (parsedJson === undefined) throw new SyntaxError("no_json_object");
    out = validateStructuredOutput(data, parsedJson);
  } catch {
    if (!pappReq && !collaboration && !delegating && !batch) {
      out = coerceModelTextToIntent(res.finalText, {
        lang: "lang" in data && data.lang === "zh" ? "zh" : "en",
        fallbackTitle: "surfaceContext" in data ? data.surfaceContext?.title : undefined,
        fallbackQuery: "text" in data ? data.text : undefined,
      });
    } else {
      throw new BridgeError("invalid");
    }
  }
  if (res.backendSession) {
    attachResultBackendSession(out, res.backendSession);
  }
  return out;
}

export async function streamCodexAppServer(
  data: Command,
  ctx: StreamContext,
  emit: StreamEmit,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
  opts: CodexAppServerRunOptions = {},
): Promise<void> {
  const reuseSession = opts.reuseSession ?? shouldReuseBackendSession(data);
  const resumeSessionId =
    opts.resumeSessionId ??
    (data.backendSession?.agentId === "codex"
      ? data.backendSession.sessionId
      : undefined);

  let disabledMcpServers: readonly string[];
  if (opts.skipMcpAccessCheck) {
    disabledMcpServers = opts.disabledMcpServers ?? [];
  } else {
    const probeWs = await resolveReadOnlyWorkspaceCwd(
      opts.authorizedDir,
      "unapp-codex-probe-",
    );
    try {
      disabledMcpServers = await resolveDisabledMcpServers(
        probeWs.cwd,
        signal,
        opts,
      );
    } finally {
      await probeWs.cleanup();
    }
  }

  reportUsage?.("unknown");

  const reqModel = opts.model ?? normalizeModelOverride(data.modelId);
  const reqEffort = opts.effort ?? normalizeEffortOverride(data.effort);

  const collector = new StreamOpCollector("codex", data, ctx, emit);
  let finalText = "";
  let backendSession: BackendSessionRef | undefined;

  try {
    const res = await runCodexAppServerTurn({
      authorizedDir: opts.authorizedDir,
      cwdPrefix: "unapp-codex-stream-",
      promptText: buildStreamPrompt(data),
      continuationPromptText: buildContinuationPrompt(data, { mode: "stream" }),
      disabledMcpServers,
      executable: opts.executable,
      environment: ctx.internalBridge
        ? attachInternalBridgeEnv(opts.environment ?? client.environment, ctx.internalBridge)
        : opts.environment,
      model: reqModel,
      effort: reqEffort,
      reuseSession,
      pappId: opts.pappId ?? data.pappId,
      resumeSessionId,
      prevTurnCount: opts.prevTurnCount ?? data.backendSession?.turnCount,
      prevUsedTokens: opts.prevUsedTokens ?? data.backendSession?.usedTokens,
      lang: ctx.lang,
      signal,
      onTextDelta: (delta) => {
        collector.pushText(delta);
      },
      onActivityStep: ctx.onActivityStep,
      onUsage: (raw) => {
        collector.setUsage(raw, reportUsage);
      },
      onApprovalDenied: opts.onApprovalDenied,
    });
    finalText = res.finalText;
    backendSession = res.backendSession;
  } catch (err) {
    if (signal.aborted) return;
    throw err;
  }

  if (signal.aborted) return;
  if (backendSession) {
    opts.onBackendSession?.(backendSession);
    ctx.onBackendSession?.(backendSession);
  }
  collector.finish({
    fallbackText: finalText || collector.text,
    signal,
  });
}
