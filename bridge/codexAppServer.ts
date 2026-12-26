import { checked, type Request as Collaboration } from "../src/collaboration.ts";
import { checkedChanges, type Batch } from "../src/reflection.ts";
import { draftSchema } from "../src/team.ts";
import {
  normalizeEffortOverride,
  normalizeModelOverride,
  parsePureIntent,
  type Assignment,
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
  isPAppBridgeRequest,
  restrictions,
  validatePAppBridgeOutput,
  type BridgeInferData,
  type CodexPlatform,
} from "./codex.ts";
import {
  classifyCliFailure,
  resolveReadOnlyWorkspaceCwd,
  spawnSandboxedProcess,
  type SandboxedEnvironment,
} from "./sandboxRunner.ts";
import {
  StreamOpCollector,
  buildOptimizedStreamPrompt,
  normalizeUsage,
  parseIntentOrOpsText,
  stripCodeFences,
} from "./providers/streamOps.ts";
import type { StreamContext, StreamEmit } from "./providers/types.ts";

const MAX_OUTPUT_BYTES = 512 * 1024;
const MAX_LINE_BYTES = 512 * 1024;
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
  onApprovalDenied?: (ev: CodexAppServerApprovalEvent) => void;
};

export function buildCodexThreadStartParams(opts: {
  cwd: string;
  model?: string;
}): Record<string, unknown> {
  const safeModel = normalizeModelOverride(opts.model);
  const params: Record<string, unknown> = {
    cwd: opts.cwd,
    approvalPolicy: "never",
    sandbox: "read-only",
    ephemeral: true,
    developerInstructions: "",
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

function normalizeCodexTokenUsage(rawParams: unknown): unknown {
  if (!rawParams || typeof rawParams !== "object") return undefined;
  const params = rawParams as Record<string, unknown>;
  const tokenUsage =
    params.tokenUsage && typeof params.tokenUsage === "object"
      ? (params.tokenUsage as Record<string, unknown>)
      : params;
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
  if (input === undefined || output === undefined) return undefined;
  return {
    input_tokens: input,
    output_tokens: output,
    ...(cached !== undefined ? { cached_input_tokens: cached } : {}),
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
  return { intent: parsePureIntent(val) };
}

function buildStreamPrompt(data: Command): string {
  return buildOptimizedStreamPrompt(data).fullPrompt;
}

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

export async function runCodexAppServerTurn(params: {
  cwd: string;
  promptText: string;
  outputSchema?: unknown;
  disabledMcpServers: readonly string[];
  executable?: string;
  environment?: SandboxedEnvironment;
  model?: string;
  effort?: ReasoningEffort;
  signal: AbortSignal;
  onTextDelta: (delta: string) => void;
  onUsage?: (rawUsage: unknown) => void;
  onApprovalDenied?: (ev: CodexAppServerApprovalEvent) => void;
}): Promise<{
  finalText: string;
  deniedRequests: string[];
}> {
  params.signal.throwIfAborted();

  const executable = params.executable ?? client.executable;
  const environment = params.environment ?? client.environment;
  const argv = buildAppServerArgs(params.disabledMcpServers);

  let nextId = 1;
  const pending = new Map<string | number, PendingRequest>();
  let activeThreadId: string | null = null;
  let activeTurnId: string | null = null;
  let totalDeltaBytes = 0;
  let lastAgentMessage = "";
  let accumulatedDeltas = "";
  let streamFault: BridgeError | null = null;
  let fatalNotificationError: BridgeError | null = null;
  const deniedRequests: string[] = [];

  let resolveTurnDone!: () => void;
  let rejectTurnDone!: (err: Error) => void;
  let turnSettled = false;
  const turnDone = new Promise<void>((resolve, reject) => {
    resolveTurnDone = () => {
      if (turnSettled) return;
      turnSettled = true;
      resolve();
    };
    rejectTurnDone = (err: Error) => {
      if (turnSettled) return;
      turnSettled = true;
      reject(err);
    };
  });
  turnDone.catch(() => {});

  const writeJsonLine = (
    handleRef: ReturnType<typeof spawnSandboxedProcess>,
    payload: Record<string, unknown>,
  ): void => {
    const stdin = handleRef.child.stdin;
    if (stdin.destroyed || stdin.writableEnded) return;
    try {
      stdin.write(JSON.stringify(payload) + "\n");
    } catch {
      /* ignore write-after-close */
    }
  };

  let handle!: ReturnType<typeof spawnSandboxedProcess>;
  handle = spawnSandboxedProcess({
    executable,
    args: argv,
    cwd: params.cwd,
    env: environment,
    signal: params.signal,
    stdinMode: "pipe",
    onAbort: async () => {
      if (activeThreadId && activeTurnId) {
        writeJsonLine(handle, {
          jsonrpc: "2.0",
          id: nextId++,
          method: "turn/interrupt",
          params: { threadId: activeThreadId, turnId: activeTurnId },
        });
        await Promise.race([
          handle.closed,
          new Promise<void>((r) => setTimeout(r, 120)),
        ]);
      }
      rejectTurnDone(new BridgeError("timeout"));
    },
  });

  const sendRequest = <T = unknown>(
    method: string,
    reqParams: Record<string, unknown>,
  ): Promise<T> => {
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      writeJsonLine(handle, {
        jsonrpc: "2.0",
        id,
        method,
        params: reqParams,
      });
    });
  };

  const sendNotification = (
    method: string,
    notifParams?: Record<string, unknown>,
  ): void => {
    writeJsonLine(handle, {
      jsonrpc: "2.0",
      method,
      ...(notifParams ? { params: notifParams } : {}),
    });
  };

  const failAllPending = (err: Error) => {
    for (const [, waiter] of pending) {
      waiter.reject(err);
    }
    pending.clear();
    rejectTurnDone(err);
  };

  const handleMessage = (rawLine: string) => {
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
      const waiter = pending.get(rec.id);
      if (!waiter) return;
      pending.delete(rec.id);
      if (rec.error && typeof rec.error === "object") {
        const errObj = rec.error as Record<string, unknown>;
        const errMsg =
          typeof errObj.message === "string"
            ? errObj.message
            : "Codex app-server JSON-RPC error";
        waiter.reject(new BridgeError(classifyCliFailure(errMsg)));
      } else {
        waiter.resolve(rec.result);
      }
      return;
    }

    // 2. Server-initiated request (approval / tool call / permission / elicitation) -> ALWAYS fail-closed deny
    if (
      (typeof rec.id === "number" || typeof rec.id === "string") &&
      typeof rec.method === "string"
    ) {
      deniedRequests.push(rec.method);
      params.onApprovalDenied?.({ method: rec.method, params: rec.params });
      writeJsonLine(handle, buildDeniedServerResponse(rec.id, rec.method));
      return;
    }

    // 3. Server notification
    if (typeof rec.method === "string") {
      const notifParams =
        rec.params && typeof rec.params === "object"
          ? (rec.params as Record<string, unknown>)
          : {};

      if (rec.method === "item/agentMessage/delta") {
        if (params.signal.aborted || streamFault) return;
        const delta = typeof notifParams.delta === "string" ? notifParams.delta : "";
        if (!delta) return;
        totalDeltaBytes += Buffer.byteLength(delta, "utf8");
        if (totalDeltaBytes > MAX_OUTPUT_BYTES) {
          streamFault = new BridgeError("invalid");
          handle.kill();
          failAllPending(streamFault);
          return;
        }
        accumulatedDeltas += delta;
        try {
          params.onTextDelta(delta);
        } catch (err) {
          streamFault =
            err instanceof BridgeError ? err : new BridgeError("invalid");
          handle.kill();
          failAllPending(streamFault);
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
          streamFault = new BridgeError("invalid");
          handle.kill();
          failAllPending(streamFault);
          return;
        }
        if (
          (itemType === "agentMessage" || itemType === "agent_message") &&
          typeof item?.text === "string"
        ) {
          lastAgentMessage = item.text;
        }
        return;
      }

      if (rec.method === "thread/tokenUsage/updated") {
        const normalized = normalizeCodexTokenUsage(notifParams);
        if (normalized) params.onUsage?.(normalized);
        return;
      }

      if (rec.method === "error") {
        if (notifParams.willRetry !== true) {
          fatalNotificationError = new BridgeError(
            classifyCodexTurnError(notifParams.error, handle.getStderr()),
          );
        }
        return;
      }

      if (rec.method === "turn/completed") {
        const turn =
          notifParams.turn && typeof notifParams.turn === "object"
            ? (notifParams.turn as Record<string, unknown>)
            : {};
        const status = typeof turn.status === "string" ? turn.status : "completed";
        if (Array.isArray(turn.items)) {
          for (const rawItem of turn.items) {
            if (!rawItem || typeof rawItem !== "object") continue;
            const item = rawItem as Record<string, unknown>;
            const t = typeof item.type === "string" ? item.type : "";
            if (t && !ALLOWED_ITEM_TYPES.has(t)) {
              streamFault = new BridgeError("invalid");
              rejectTurnDone(streamFault);
              return;
            }
            if (
              (t === "agentMessage" || t === "agent_message") &&
              typeof item.text === "string"
            ) {
              lastAgentMessage = item.text;
            }
          }
        }
        if (status === "completed") {
          resolveTurnDone();
        } else if (status === "interrupted") {
          rejectTurnDone(
            new BridgeError(params.signal.aborted ? "timeout" : "failed"),
          );
        } else {
          rejectTurnDone(
            new BridgeError(
              classifyCodexTurnError(turn.error, handle.getStderr()),
            ),
          );
        }
      }
    }
  };

  let lineBuffer = "";
  handle.child.stdout.setEncoding("utf8");
  handle.child.stdout.on("data", (chunk: string) => {
    lineBuffer += chunk;
    if (Buffer.byteLength(lineBuffer, "utf8") > MAX_LINE_BYTES) {
      streamFault = new BridgeError("invalid");
      handle.kill();
      failAllPending(streamFault);
      return;
    }
    for (
      let nl = lineBuffer.indexOf("\n");
      nl !== -1;
      nl = lineBuffer.indexOf("\n")
    ) {
      const line = lineBuffer.slice(0, nl);
      lineBuffer = lineBuffer.slice(nl + 1);
      handleMessage(line);
    }
  });

  void handle.closed.then((code) => {
    if (lineBuffer.trim()) {
      handleMessage(lineBuffer);
      lineBuffer = "";
    }
    if (!turnSettled) {
      if (streamFault) {
        failAllPending(streamFault);
      } else if (params.signal.aborted) {
        failAllPending(new BridgeError("timeout"));
      } else if (fatalNotificationError) {
        failAllPending(fatalNotificationError);
      } else {
        const stderr = handle.getStderr();
        const kind: Failure =
          code === null && /ENOENT|spawn/i.test(stderr)
            ? "unavailable"
            : classifyCliFailure(stderr);
        failAllPending(new BridgeError(kind));
      }
    }
  });

  try {
    await Promise.race([
      sendRequest("initialize", {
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
      handle.spawnError,
    ]);

    if (params.signal.aborted) throw new BridgeError("timeout");
    sendNotification("initialized");

    const threadStartParams = buildCodexThreadStartParams({
      cwd: params.cwd,
      model: params.model,
    });

    const threadRes = (await sendRequest<{ thread?: { id?: string } }>(
      "thread/start",
      threadStartParams,
    )) as { thread?: { id?: string } };

    const threadId = threadRes?.thread?.id;
    if (!threadId || typeof threadId !== "string") {
      throw new BridgeError("invalid");
    }
    activeThreadId = threadId;

    if (params.signal.aborted) throw new BridgeError("timeout");

    const turnParams = buildCodexTurnStartParams({
      threadId,
      cwd: params.cwd,
      promptText: params.promptText,
      model: params.model,
      effort: params.effort,
      outputSchema: params.outputSchema,
    });

    const turnRes = (await sendRequest<{ turn?: { id?: string } }>(
      "turn/start",
      turnParams,
    )) as { turn?: { id?: string } };
    if (turnRes?.turn?.id && typeof turnRes.turn.id === "string") {
      activeTurnId = turnRes.turn.id;
    }

    await turnDone;

    if (streamFault) throw streamFault;
    if (params.signal.aborted) throw new BridgeError("timeout");
    if (fatalNotificationError && !lastAgentMessage && !accumulatedDeltas) {
      throw fatalNotificationError;
    }

    return {
      finalText: lastAgentMessage || accumulatedDeltas,
      deniedRequests,
    };
  } catch (err) {
    if (streamFault) throw streamFault;
    if (params.signal.aborted) throw new BridgeError("timeout");
    if (err instanceof BridgeError) throw err;
    const msg =
      (err instanceof Error ? err.message : String(err ?? "")) +
      "\n" +
      handle.getStderr();
    if (/ENOENT|spawn/i.test(msg)) throw new BridgeError("unavailable");
    throw new BridgeError(classifyCliFailure(msg));
  } finally {
    await handle.dispose();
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
  const workspace = await resolveReadOnlyWorkspaceCwd(
    opts.authorizedDir,
    "unapp-codex-appserver-",
  );
  try {
    const disabledMcpServers = await resolveDisabledMcpServers(
      workspace.cwd,
      signal,
      opts,
    );
    reportUsage?.("unknown");

    let outputSchema: unknown;
    try {
      outputSchema = JSON.parse(buildIntentSchemaJson(data));
    } catch {
      outputSchema = undefined;
    }

    const reqModel =
      opts.model ?? ("modelId" in data ? normalizeModelOverride(data.modelId) : undefined);
    const reqEffort =
      opts.effort ?? ("effort" in data ? normalizeEffortOverride(data.effort) : undefined);

    const res = await runCodexAppServerTurn({
      cwd: workspace.cwd,
      promptText: buildPromptForData(data),
      outputSchema,
      disabledMcpServers,
      executable: opts.executable,
      environment: opts.environment,
      model: reqModel,
      effort: reqEffort,
      signal,
      onTextDelta: () => {},
      onUsage: (raw) => {
        const normalized = normalizeUsage(raw);
        if (normalized) reportUsage?.(normalized);
      },
      onApprovalDenied: opts.onApprovalDenied,
    });

    const cleaned = stripCodeFences(res.finalText);
    if (!cleaned) throw new BridgeError("invalid");
    const pappReq = isPAppBridgeRequest(data) ? data : undefined;
    const collaboration = !pappReq && "phase" in data ? data : undefined;
    const batch = !pappReq && "evidence" in data ? data : undefined;
    const delegating = !pappReq && "brief" in data;

    try {
      return validateStructuredOutput(data, JSON.parse(cleaned));
    } catch {
      if (!pappReq && !collaboration && !delegating && !batch) {
        return parseIntentOrOpsText(
          cleaned,
          "lang" in data && data.lang === "zh" ? "zh" : "en",
        );
      }
      throw new BridgeError("invalid");
    }
  } finally {
    await workspace.cleanup();
  }
}

export async function streamCodexAppServer(
  data: Command,
  ctx: StreamContext,
  emit: StreamEmit,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
  opts: CodexAppServerRunOptions = {},
): Promise<void> {
  const workspace = await resolveReadOnlyWorkspaceCwd(
    opts.authorizedDir,
    "unapp-codex-stream-",
  );
  try {
    const disabledMcpServers = await resolveDisabledMcpServers(
      workspace.cwd,
      signal,
      opts,
    );
    reportUsage?.("unknown");

    const reqModel = opts.model ?? normalizeModelOverride(data.modelId);
    const reqEffort = opts.effort ?? normalizeEffortOverride(data.effort);

    const collector = new StreamOpCollector("codex", data, ctx, emit);
    let finalText = "";
    try {
      const res = await runCodexAppServerTurn({
        cwd: workspace.cwd,
        promptText: buildStreamPrompt(data),
        disabledMcpServers,
        executable: opts.executable,
        environment: opts.environment,
        model: reqModel,
        effort: reqEffort,
        signal,
        onTextDelta: (delta) => {
          collector.pushText(delta);
        },
        onUsage: (raw) => {
          collector.setUsage(raw, reportUsage);
        },
        onApprovalDenied: opts.onApprovalDenied,
      });
      finalText = res.finalText;
    } catch (err) {
      if (signal.aborted) return;
      throw err;
    }

    if (signal.aborted) return;
    collector.finish({
      fallbackText: finalText || collector.text,
      signal,
    });
  } finally {
    await workspace.cleanup();
  }
}
