import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { translateAcpUpdateToActivityStep } from "./activityTranslator.ts";
import type { ActivityStep } from "../src/liveActivity.ts";
import {
  PROTOCOL_VERSION,
  RequestError,
  client,
  methods,
  ndJsonStream,
  type ClientCapabilities,
  type NewSessionRequest,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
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
  type ReasoningEffort,
} from "../src/protocol.ts";
import {
  BridgeError,
  buildIntentSchemaJson,
  buildPromptForData,
  extractValidatedIntentEnvelope,
  isPAppBridgeRequest,
  validatePAppBridgeOutput,
  type BridgeInferData,
} from "./codex.ts";
import {
  executeAgy,
  parseAgyStreamJsonLine,
  streamAgy,
  type AntigravityEffort,
} from "./antigravity.ts";
import { resolveAcpModelAndEffort } from "./modelCatalog.ts";
import {
  getAcpDialect,
  parseSemverVersion,
  type AcpDialect,
} from "./acpDialect.ts";
import type { AcpEnvironment, ResolvedAcpTarget } from "./acpRegistry.ts";
import {
  classifyCliFailure,
  resolveReadOnlyWorkspaceCwd,
  runSandboxedProbe,
  attachInternalBridgeEnv,
  spawnSandboxedProcess,
} from "./sandboxRunner.ts";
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
import type {
  ModelProviderId,
  StreamContext,
  StreamEmit,
} from "./providers/types.ts";

const MAX_OUTPUT_BYTES = 512 * 1024;
const SAFE_MODEL_RE = /^[a-zA-Z0-9._:/-]{1,120}$/;
const MAX_POOLED_ACP_SESSIONS = 6;
const ACP_SESSION_IDLE_TTL_MS = 20 * 60 * 1000;

export const READONLY_ACP_CLIENT_CAPABILITIES: ClientCapabilities = Object.freeze({
  fs: Object.freeze({
    readTextFile: false,
    writeTextFile: false,
  }),
  terminal: false,
});

export type AcpRunOptions = {
  model?: string;
  effort?: ReasoningEffort;
  providerId?: ModelProviderId;
  internalBridge?: {
    url: string;
    token: string;
    taskId: string;
    runId: string;
  };
  agentId?: string;
  authorizedDir?: string;
  reuseSession?: boolean;
  pappId?: string;
  resumeSessionId?: string;
  prevTurnCount?: number;
  prevUsedTokens?: number;
  onBackendSession?: (session: BackendSessionRef) => void;
  onPermissionDenied?: (req: RequestPermissionRequest) => void;
};

export function buildBuiltinAppAccessMcpServerConfig(internalBridge?: {
  url: string;
  token: string;
  taskId?: string;
  runId?: string;
}): {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
} {
  const bundleDir = process.env.UNAPP_BUNDLE_DIR?.trim();
  const entry =
    process.env.UNAPP_MCP_SERVER_ENTRY?.trim() ||
    (bundleDir && existsSync(join(bundleDir, "mcp-server.mjs"))
      ? join(bundleDir, "mcp-server.mjs")
      : join(process.cwd(), "bridge", "server.ts"));
  const envEntries: Array<{ name: string; value: string }> = [];
  if (internalBridge?.url && internalBridge?.token) {
    envEntries.push(
      { name: "UNAPP_INTERNAL_BRIDGE_URL", value: internalBridge.url },
      { name: "UNAPP_INTERNAL_BRIDGE_TOKEN", value: internalBridge.token },
    );
    if (internalBridge.taskId) {
      envEntries.push({ name: "UNAPP_ACTIVE_TASK_ID", value: internalBridge.taskId });
    }
    if (internalBridge.runId) {
      envEntries.push({ name: "UNAPP_ACTIVE_RUN_ID", value: internalBridge.runId });
    }
  }
  return {
    name: "unapp-app-access",
    command: process.execPath,
    args: [entry, "app-access"],
    env: envEntries,
  };
}

export function buildBuiltinCodingSessionsMcpServerConfig(internalBridge?: {
  url: string;
  token: string;
  taskId?: string;
  runId?: string;
}): {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
} {
  const base = buildBuiltinAppAccessMcpServerConfig(internalBridge);
  return {
    ...base,
    name: "unapp-coding-sessions",
    args: [base.args[0], "coding-sessions"],
  };
}

export function buildAcpSessionNewParams(
  cwd: string,
  opts?: { mcpServers?: NewSessionRequest["mcpServers"] },
): NewSessionRequest {
  return {
    cwd,
    mcpServers: opts?.mcpServers ?? [],
  };
}

function toAgyEffort(effort?: ReasoningEffort): AntigravityEffort | undefined {
  if (!effort) return undefined;
  return effort === "max" ? "xhigh" : effort;
}

function toClaudeEffort(
  effort?: ReasoningEffort,
): "low" | "medium" | "high" | "max" | undefined {
  const safe = normalizeEffortOverride(effort);
  if (!safe) return undefined;
  return safe === "xhigh" ? "high" : safe;
}

/**
 * UnApp's ACP host is a strict read-only UI planner.
 * Any tool, file-write, shell, or external permission request is unconditionally
 * denied fail-closed so the underlying ACP agent can never bypass UnApp MCP Host.
 */
export function denyAcpPermissionRequest(
  params: RequestPermissionRequest,
): RequestPermissionResponse {
  const rejectOption = params.options?.find(
    (opt) => opt.kind === "reject_always" || opt.kind === "reject_once",
  );
  if (rejectOption) {
    return {
      outcome: {
        outcome: "selected",
        optionId: rejectOption.optionId,
      },
    };
  }
  return {
    outcome: {
      outcome: "cancelled",
    },
  };
}

function classifyWithDialect(dialect: AcpDialect, text: string) {
  return dialect.classifyError?.(text) ?? classifyCliFailure(text);
}

function createChildWebStreams(
  child: ChildProcessByStdio<Writable, Readable, Readable>,
): {
  writable: WritableStream<Uint8Array>;
  readable: ReadableStream<Uint8Array>;
} {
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
      if (!child.stdin.destroyed) {
        child.stdin.destroy();
      }
    },
  });

  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const closeOnce = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed */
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
          /* consumer cancelled */
        }
      });
      child.stdout.once("end", closeOnce);
      child.stdout.once("close", closeOnce);
      child.stdout.once("error", () => closeOnce());
    },
    cancel() {
      child.stdout.destroy();
    },
  });

  return { writable, readable };
}

function buildStreamPrompt(data: Command): string {
  return buildOptimizedStreamPrompt(data).fullPrompt;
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

type AcpTurnSink = {
  lang: "en" | "zh";
  onTextChunk: (text: string) => void;
  onActivityStep?: (step: ActivityStep) => void;
  onPermissionDenied?: (req: RequestPermissionRequest) => void;
  totalTextBytes: number;
  collectedText: string;
  streamFault: BridgeError | null;
  aborted: boolean;
};

type PooledAcpEntry = {
  sessionId: string;
  agentId: string;
  executable: string;
  authorizedDirKey: string;
  pappId?: string;
  dialect: AcpDialect;
  cwd: string;
  cleanupWorkspace: () => Promise<void>;
  lifeController: AbortController;
  handle: ReturnType<typeof spawnSandboxedProcess>;
  conn: ReturnType<ReturnType<typeof client>["connect"]>;
  onEarlyExit: () => void;
  activeSink: AcpTurnSink | null;
  turnCount: number;
  lastUsedTokens: number;
  lastUsedAt: number;
  busy: boolean;
  disposed: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  dispose: () => Promise<void>;
};

const acpSessionPool = new Map<string, PooledAcpEntry>();

function clearAcpEntryTimer(entry: PooledAcpEntry): void {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
}

function resolveAcpExtraWorkerIdleTtlMs(): number {
  const raw = process.env.UNAPP_EXTRA_WORKER_IDLE_TTL_MS?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const n = Number.parseInt(raw, 10);
    if (n >= 50 && n <= ACP_SESSION_IDLE_TTL_MS) return n;
  }
  return 2 * 60 * 1000;
}

function armAcpEntryTimer(
  entry: PooledAcpEntry,
  ttlMs = acpSessionPool.size > 1
    ? resolveAcpExtraWorkerIdleTtlMs()
    : ACP_SESSION_IDLE_TTL_MS,
): void {
  clearAcpEntryTimer(entry);
  entry.idleTimer = setTimeout(() => {
    if (entry.busy) {
      armAcpEntryTimer(entry);
      return;
    }
    if (acpSessionPool.get(entry.sessionId) === entry) {
      acpSessionPool.delete(entry.sessionId);
    }
    void entry.dispose();
  }, ttlMs);
  entry.idleTimer.unref?.();
}

function pruneAcpSessionPool(): void {
  while (acpSessionPool.size >= MAX_POOLED_ACP_SESSIONS) {
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, entry] of acpSessionPool.entries()) {
      if (entry.busy) continue;
      if (entry.lastUsedAt < oldestTs) {
        oldestTs = entry.lastUsedAt;
        oldestKey = k;
      }
    }
    if (!oldestKey) break;
    const victim = acpSessionPool.get(oldestKey);
    acpSessionPool.delete(oldestKey);
    void victim?.dispose();
  }
}

export function getAcpSessionPoolSize(): number {
  return acpSessionPool.size;
}

export async function evictAcpSession(filter: {
  sessionId?: string;
  pappId?: string;
  agentId?: string;
  clearAll?: boolean;
}): Promise<number> {
  const targets: PooledAcpEntry[] = [];
  for (const [key, entry] of acpSessionPool.entries()) {
    const match =
      filter.clearAll ||
      (filter.sessionId && key === filter.sessionId) ||
      (filter.pappId && entry.pappId === filter.pappId) ||
      (filter.agentId && !filter.sessionId && !filter.pappId && entry.agentId === filter.agentId);
    if (match) {
      acpSessionPool.delete(key);
      targets.push(entry);
    }
  }
  await Promise.all(targets.map((e) => e.dispose()));
  return targets.length;
}

export async function disposeAllAcpSessions(): Promise<void> {
  await evictAcpSession({ clearAll: true });
}

async function openAcpConnection(
  target: Extract<ResolvedAcpTarget, { found: true }>,
  opts: AcpRunOptions,
  effectiveAgentId: string,
  authorizedDirKey: string,
  signal: AbortSignal,
): Promise<{
  entry: PooledAcpEntry;
  supportsLoadSession: boolean;
}> {
  signal.throwIfAborted();
  const dialect = getAcpDialect(target.dialectId);
  const workspace = await resolveReadOnlyWorkspaceCwd(
    opts.authorizedDir,
    "unapp-acp-run-",
  );
  const launchArgs = dialect.prepareLaunchArgs
    ? dialect.prepareLaunchArgs(target.args, {
        model: opts.model,
        effort: opts.effort,
      })
    : [...target.args];
  const baseLaunchEnv = dialect.prepareEnv
    ? dialect.prepareEnv(target.environment)
    : target.environment;
  const launchEnv = opts.internalBridge
    ? attachInternalBridgeEnv(baseLaunchEnv, opts.internalBridge)
    : baseLaunchEnv;

  const lifeController = new AbortController();
  const handle = spawnSandboxedProcess({
    executable: target.executable,
    args: launchArgs,
    cwd: workspace.cwd,
    env: launchEnv,
    signal: lifeController.signal,
    stdinMode: "pipe",
  });

  const { writable, readable } = createChildWebStreams(handle.child);
  const stream = ndJsonStream(writable, readable);

  const denyMethod = (methodName: string) => () => {
    throw RequestError.methodNotFound(methodName);
  };

  let entryRef!: PooledAcpEntry;

  const app = client({ name: "unapp-acp-host" })
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      entryRef?.activeSink?.onPermissionDenied?.(params);
      return denyAcpPermissionRequest(params);
    })
    .onRequest(
      methods.client.fs.readTextFile,
      denyMethod(methods.client.fs.readTextFile),
    )
    .onRequest(
      methods.client.fs.writeTextFile,
      denyMethod(methods.client.fs.writeTextFile),
    )
    .onRequest(
      methods.client.terminal.create,
      denyMethod(methods.client.terminal.create),
    )
    .onRequest(
      methods.client.terminal.output,
      denyMethod(methods.client.terminal.output),
    )
    .onRequest(
      methods.client.terminal.kill,
      denyMethod(methods.client.terminal.kill),
    )
    .onRequest(
      methods.client.terminal.release,
      denyMethod(methods.client.terminal.release),
    )
    .onRequest(
      methods.client.terminal.waitForExit,
      denyMethod(methods.client.terminal.waitForExit),
    )
    .onRequest(
      methods.client.elicitation.create,
      denyMethod(methods.client.elicitation.create),
    )
    .onNotification(methods.client.session.update, ({ params }) => {
      const sink = entryRef?.activeSink;
      if (!sink || sink.aborted || sink.streamFault) return;
      if (sink.onActivityStep) {
        const actStep = translateAcpUpdateToActivityStep(
          params.update,
          sink.lang,
        );
        if (actStep) {
          try {
            sink.onActivityStep(actStep);
          } catch {
            /* ignore telemetry observer errors */
          }
        }
      }
      const text = dialect.extractTextChunk
        ? dialect.extractTextChunk(params.update)
        : null;
      if (!text) return;
      sink.totalTextBytes += Buffer.byteLength(text, "utf8");
      if (sink.totalTextBytes > MAX_OUTPUT_BYTES) {
        sink.streamFault = new BridgeError("invalid");
        handle.kill();
        return;
      }
      sink.collectedText += text;
      try {
        sink.onTextChunk(text);
      } catch (err) {
        sink.streamFault =
          err instanceof BridgeError ? err : new BridgeError("invalid");
        handle.kill();
      }
    });

  const conn = app.connect(stream);
  const onEarlyExit = () => {
    if (entryRef) {
      entryRef.disposed = true;
      clearAcpEntryTimer(entryRef);
      if (entryRef.sessionId && acpSessionPool.get(entryRef.sessionId) === entryRef) {
        acpSessionPool.delete(entryRef.sessionId);
      }
    }
    conn.close(new Error("ACP agent exited unexpectedly"));
  };
  handle.child.once("close", onEarlyExit);

  const dispose = async () => {
    clearAcpEntryTimer(entryRef);
    if (entryRef.sessionId && acpSessionPool.get(entryRef.sessionId) === entryRef) {
      acpSessionPool.delete(entryRef.sessionId);
    }
    if (entryRef.disposed) {
      await workspace.cleanup().catch(() => {});
      return;
    }
    entryRef.disposed = true;
    handle.child.removeListener("close", onEarlyExit);
    lifeController.abort();
    conn.close();
    await handle.dispose().catch(() => {});
    await workspace.cleanup().catch(() => {});
  };

  entryRef = {
    sessionId: "",
    agentId: effectiveAgentId,
    executable: target.executable,
    authorizedDirKey,
    pappId: opts.pappId,
    dialect,
    cwd: workspace.cwd,
    cleanupWorkspace: workspace.cleanup,
    lifeController,
    handle,
    conn,
    onEarlyExit,
    activeSink: null,
    turnCount: 0,
    lastUsedTokens: 0,
    lastUsedAt: Date.now(),
    busy: false,
    disposed: false,
    idleTimer: null,
    dispose,
  };

  const onInitAbort = () => {
    void dispose();
  };
  signal.addEventListener("abort", onInitAbort, { once: true });
  try {
    const initRes = await Promise.race([
      conn.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: READONLY_ACP_CLIENT_CAPABILITIES,
        clientInfo: {
          name: "unapp",
          title: "UnApp Read-Only UI Planner",
          version: "0.1.0",
        },
      }),
      handle.spawnError,
    ]);
    if (signal.aborted) throw new BridgeError("timeout");
    const supportsLoadSession = Boolean(initRes.agentCapabilities?.loadSession);
    return { entry: entryRef, supportsLoadSession };
  } catch (err) {
    await dispose();
    if (signal.aborted) throw new BridgeError("timeout");
    if (err instanceof BridgeError) throw err;
    const errText =
      (err instanceof Error ? err.message : String(err ?? "")) +
      "\n" +
      handle.getStderr();
    if (/ENOENT|spawn/i.test(errText)) throw new BridgeError("unavailable");
    throw new BridgeError(classifyWithDialect(dialect, errText));
  } finally {
    signal.removeEventListener("abort", onInitAbort);
  }
}

async function configureAcpModelAndEffort(
  entry: PooledAcpEntry,
  sessionNewResult: Awaited<
    ReturnType<PooledAcpEntry["conn"]["agent"]["request"]>
  >,
  opts: AcpRunOptions,
): Promise<void> {
  const safeModel = normalizeModelOverride(opts.model);
  const safeEffort = normalizeEffortOverride(opts.effort);
  if (!safeModel && !safeEffort) return;
  const newRes = sessionNewResult as {
    sessionId: string;
    configOptions?: Array<{ id?: string; category?: string; options?: unknown[] }>;
    models?: { availableModels?: Array<{ modelId?: string }> };
  };
  const resolved = resolveAcpModelAndEffort({
    requestedModel: safeModel,
    requestedEffort: safeEffort,
    sessionNewResult: newRes as never,
  });
  if (resolved.modelConfigId && resolved.configModelValue) {
    await entry.conn.agent
      .request(methods.agent.session.setConfigOption, {
        sessionId: entry.sessionId,
        configId: resolved.modelConfigId,
        value: resolved.configModelValue,
      })
      .catch(() => {});
  } else if (resolved.protocolModelId) {
    let appliedModel = false;
    try {
      await entry.conn.agent.request(
        "session/set_model" as never,
        {
          sessionId: entry.sessionId,
          modelId: resolved.protocolModelId,
        } as never,
      );
      appliedModel = true;
    } catch {
      /* agent may not implement session/set_model */
    }
    if (!appliedModel && newRes.configOptions?.length) {
      await entry.conn.agent
        .request(methods.agent.session.setConfigOption, {
          sessionId: entry.sessionId,
          configId: "model",
          value: resolved.protocolModelId,
        })
        .catch(() => {});
    }
  }
  if (resolved.effortConfigId && resolved.configEffortValue) {
    await entry.conn.agent
      .request(methods.agent.session.setConfigOption, {
        sessionId: entry.sessionId,
        configId: resolved.effortConfigId,
        value: resolved.configEffortValue,
      })
      .catch(() => {});
  }
}

async function promptAcpEntry(
  entry: PooledAcpEntry,
  promptText: string,
  opts: AcpRunOptions,
  callbacks: {
    lang?: "en" | "zh";
    onTextChunk: (text: string) => void;
    onActivityStep?: (step: ActivityStep) => void;
    onUsage?: (raw: unknown) => void;
  },
  signal: AbortSignal,
): Promise<{
  stopReason?: string;
  stderrText: string;
  collectedText: string;
  rawUsage?: unknown;
}> {
  signal.throwIfAborted();
  clearAcpEntryTimer(entry);
  entry.busy = true;

  const sink: AcpTurnSink = {
    lang: callbacks.lang ?? "en",
    onTextChunk: callbacks.onTextChunk,
    onActivityStep: callbacks.onActivityStep,
    onPermissionDenied: opts.onPermissionDenied,
    totalTextBytes: 0,
    collectedText: "",
    streamFault: null,
    aborted: false,
  };
  entry.activeSink = sink;

  const onAbort = () => {
    sink.aborted = true;
    void (async () => {
      if (entry.sessionId) {
        await entry.conn.agent
          .notify(methods.agent.session.cancel, { sessionId: entry.sessionId })
          .catch(() => {});
        await Promise.race([
          entry.handle.closed,
          new Promise((r) => setTimeout(r, 150)),
        ]);
      }
      await entry.dispose();
    })();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    const promptRes = await entry.conn.agent.request(
      methods.agent.session.prompt,
      {
        sessionId: entry.sessionId,
        prompt: [{ type: "text", text: promptText }],
      },
    );

    await new Promise((r) => setImmediate(r));

    if (sink.streamFault) throw sink.streamFault;
    if (signal.aborted || sink.aborted) throw new BridgeError("timeout");
    const rawUsage = entry.dialect.extractUsage
      ? entry.dialect.extractUsage(promptRes._meta)
      : undefined;
    if (rawUsage !== undefined) {
      callbacks.onUsage?.(rawUsage);
    }

    entry.turnCount += 1;
    entry.lastUsedAt = Date.now();
    return {
      stopReason: promptRes.stopReason,
      stderrText: entry.handle.getStderr(),
      collectedText: sink.collectedText,
      rawUsage,
    };
  } catch (err) {
    if (sink.streamFault) throw sink.streamFault;
    if (signal.aborted || sink.aborted) throw new BridgeError("timeout");
    if (err instanceof BridgeError) throw err;
    const errText =
      (err instanceof Error ? err.message : String(err ?? "")) +
      "\n" +
      entry.handle.getStderr();
    if (/ENOENT|spawn/i.test(errText)) throw new BridgeError("unavailable");
    throw new BridgeError(classifyWithDialect(entry.dialect, errText));
  } finally {
    signal.removeEventListener("abort", onAbort);
    entry.activeSink = null;
    entry.busy = false;
  }
}

async function runAcpSession(
  target: Extract<ResolvedAcpTarget, { found: true }>,
  promptText: string,
  opts: AcpRunOptions,
  callbacks: {
    lang?: "en" | "zh";
    onTextChunk: (text: string) => void;
    onActivityStep?: (step: ActivityStep) => void;
    onUsage?: (raw: unknown) => void;
  },
  signal: AbortSignal,
  continuationPromptText?: string,
): Promise<{
  stopReason?: string;
  stderrText: string;
  sessionId: string;
  reusedSession: boolean;
  backendSession?: BackendSessionRef;
}> {
  const effectiveAgentId = opts.agentId || opts.providerId || target.agentId || "acp";
  const mutexKey =
    opts.reuseSession && opts.resumeSessionId
      ? `acp-session:${effectiveAgentId}:${opts.resumeSessionId}`
      : undefined;
  return runWithSessionMutex(mutexKey, signal, () =>
    runAcpSessionInner(
      target,
      promptText,
      opts,
      callbacks,
      signal,
      continuationPromptText,
    ),
  );
}

async function runAcpSessionInner(
  target: Extract<ResolvedAcpTarget, { found: true }>,
  promptText: string,
  opts: AcpRunOptions,
  callbacks: {
    lang?: "en" | "zh";
    onTextChunk: (text: string) => void;
    onActivityStep?: (step: ActivityStep) => void;
    onUsage?: (raw: unknown) => void;
  },
  signal: AbortSignal,
  continuationPromptText?: string,
): Promise<{
  stopReason?: string;
  stderrText: string;
  sessionId: string;
  reusedSession: boolean;
  backendSession?: BackendSessionRef;
}> {
  signal.throwIfAborted();
  const effectiveAgentId = opts.agentId || opts.providerId || target.agentId || "acp";
  const authorizedDirKey = opts.authorizedDir?.trim() || "";
  const wantsPersist = Boolean(opts.reuseSession);

  const buildSessionRef = (
    sessionId: string,
    turnCount: number,
    rawUsage: unknown,
    promptTextUsed: string,
    responseTextUsed: string,
    prevUsedTokens: number,
  ): BackendSessionRef => {
    const extracted = extractRawUsageContextTokens(rawUsage);
    const contextUsage = computeContextUsage({
      usedTokens: extracted.usedTokens,
      modelContextWindow: extracted.modelContextWindow,
      agentId: effectiveAgentId,
      modelId: opts.model,
      promptText: promptTextUsed,
      responseText: responseTextUsed,
      prevUsedTokens,
    });
    return {
      agentId: effectiveAgentId,
      sessionId,
      turnCount,
      updatedAt: Date.now(),
      contextUsage,
    };
  };

  // Path 1: Warm pool hit (strict agentId + executable + authorizedDir isolation!)
  if (wantsPersist && opts.resumeSessionId) {
    const pooled = acpSessionPool.get(opts.resumeSessionId);
    if (
      pooled &&
      !pooled.disposed &&
      !pooled.busy &&
      pooled.agentId === effectiveAgentId &&
      pooled.executable === target.executable &&
      pooled.authorizedDirKey === authorizedDirKey
    ) {
      const turnPrompt = continuationPromptText ?? promptText;
      try {
        const res = await promptAcpEntry(
          pooled,
          turnPrompt,
          opts,
          callbacks,
          signal,
        );
        const sessionRef = buildSessionRef(
          pooled.sessionId,
          pooled.turnCount,
          res.rawUsage,
          turnPrompt,
          res.collectedText,
          pooled.lastUsedTokens || opts.prevUsedTokens || 0,
        );
        pooled.lastUsedTokens =
          sessionRef.contextUsage?.usedTokens ?? pooled.lastUsedTokens;
        armAcpEntryTimer(pooled);
        return {
          stopReason: res.stopReason,
          stderrText: res.stderrText,
          sessionId: pooled.sessionId,
          reusedSession: true,
          backendSession: sessionRef,
        };
      } catch (err) {
        await pooled.dispose();
        if (signal.aborted) throw new BridgeError("timeout");
        if (
          err instanceof BridgeError &&
          (err.code === "invalid" || err.code === "login" || err.code === "limit")
        ) {
          throw err;
        }
        // Fall through to cold load / graceful re-hydration rebuild
      }
    } else if (pooled && (pooled.authorizedDirKey !== authorizedDirKey || pooled.agentId !== effectiveAgentId)) {
      // Directory or agent changed: evict stale sandboxed session immediately
      await pooled.dispose();
    }
  }

  // Path 2 / 3: Open new connection (optionally trying session/load first, else fresh session/new)
  const { entry, supportsLoadSession } = await openAcpConnection(
    target,
    opts,
    effectiveAgentId,
    authorizedDirKey,
    signal,
  );

  let usedPrompt = promptText;
  let reusedSession = false;

  try {
    if (wantsPersist && opts.resumeSessionId && supportsLoadSession) {
      try {
        await entry.conn.agent.request(methods.agent.session.load, {
          sessionId: opts.resumeSessionId,
          cwd: entry.cwd,
          mcpServers: [],
        });
        entry.sessionId = opts.resumeSessionId;
        entry.turnCount = Math.max(0, opts.prevTurnCount ?? 1);
        usedPrompt = continuationPromptText ?? promptText;
        reusedSession = true;
      } catch {
        // session/load failed -> Graceful Re-hydration Fallback via session/new below
        reusedSession = false;
      }
    }

    if (!entry.sessionId) {
      const newSessionRes = await entry.conn.agent.request(
        methods.agent.session.new,
        buildAcpSessionNewParams(entry.cwd),
      );
      entry.sessionId = newSessionRes.sessionId;
      await configureAcpModelAndEffort(entry, newSessionRes, opts);
      usedPrompt = promptText;
      reusedSession = false;
    }

    if (signal.aborted) throw new BridgeError("timeout");

    const res = await promptAcpEntry(entry, usedPrompt, opts, callbacks, signal);

    if (wantsPersist) {
      if (opts.pappId) {
        await evictAcpSession({ pappId: opts.pappId });
      }
      const sessionRef = buildSessionRef(
        entry.sessionId,
        entry.turnCount,
        res.rawUsage,
        usedPrompt,
        res.collectedText,
        reusedSession ? (opts.prevUsedTokens ?? 0) : 0,
      );
      entry.lastUsedTokens = sessionRef.contextUsage?.usedTokens ?? 0;
      pruneAcpSessionPool();
      acpSessionPool.set(entry.sessionId, entry);
      armAcpEntryTimer(entry);
      return {
        stopReason: res.stopReason,
        stderrText: res.stderrText,
        sessionId: entry.sessionId,
        reusedSession,
        backendSession: sessionRef,
      };
    }

    await entry.dispose();
    return {
      stopReason: res.stopReason,
      stderrText: res.stderrText,
      sessionId: entry.sessionId,
      reusedSession: false,
    };
  } catch (err) {
    await entry.dispose();
    throw err;
  }
}

export function parseClaudeCliVersion(stdout: string): string | null {
  return parseSemverVersion(stdout);
}

export async function checkClaudeCliVersion(
  executable: string,
  environment: AcpEnvironment,
  signal: AbortSignal,
): Promise<{ ok: boolean; version: string | null }> {
  const res = await runSandboxedProbe({
    executable,
    args: ["--version"],
    env: environment,
    signal,
    cwdPrefix: "unapp-claude-probe-",
    timeoutMs: 5000,
    maxStdoutBytes: 4096,
  });
  if (!res.ok || res.exceeded || res.code !== 0) {
    return { ok: false, version: null };
  }
  const version = parseClaudeCliVersion(res.stdout);
  return { ok: Boolean(version), version };
}

export const CLAUDE_READONLY_TOOLS = "Read,Glob,Grep";

export function buildClaudeCliArgs(opts: {
  prompt: string;
  schemaJson: string;
  model?: string;
  effort?: ReasoningEffort;
  authorizedDir?: string;
  sessionId?: string;
  resume?: boolean;
}): string[] {
  const authorizedDir = opts.authorizedDir?.trim();
  const args = [
    "-p",
    opts.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--tools",
    authorizedDir ? CLAUDE_READONLY_TOOLS : "",
    ...(authorizedDir ? ["--add-dir", authorizedDir] : []),
    "--json-schema",
    opts.schemaJson,
  ];
  if (opts.sessionId) {
    if (opts.resume) {
      args.push("--resume", opts.sessionId);
    } else {
      args.push("--session-id", opts.sessionId);
    }
  }
  const model = normalizeModelOverride(opts.model);
  if (model && SAFE_MODEL_RE.test(model)) {
    args.push("--model", model);
  }
  const effort = toClaudeEffort(opts.effort);
  if (effort) {
    args.push("--effort", effort);
  }
  return args;
}

async function runClaudeCliProcess(opts: {
  executable: string;
  environment: AcpEnvironment;
  cwd: string;
  authorizedDir?: string;
  prompt: string;
  schemaJson: string;
  model?: string;
  effort?: ReasoningEffort;
  sessionId?: string;
  resume?: boolean;
  signal: AbortSignal;
  onLine: (parsed: NonNullable<ReturnType<typeof parseAgyStreamJsonLine>>) => void;
}): Promise<{
  code: number | null;
  stderr: string;
  overflowed: boolean;
}> {
  const argv = buildClaudeCliArgs({
    prompt: opts.prompt,
    schemaJson: opts.schemaJson,
    model: opts.model,
    effort: opts.effort,
    authorizedDir: opts.authorizedDir,
    sessionId: opts.sessionId,
    resume: opts.resume,
  });
  const handle = spawnSandboxedProcess({
    executable: opts.executable,
    args: argv,
    cwd: opts.cwd,
    env: opts.environment,
    signal: opts.signal,
    stdinMode: "close",
  });

  let buffer = "";
  let totalBytes = 0;
  let overflowed = false;

  const consumeLine = (line: string) => {
    const parsed = parseAgyStreamJsonLine(line);
    if (parsed) opts.onLine(parsed);
  };

  handle.child.stdout.setEncoding("utf8");
  handle.child.stdout.on("data", (chunk: string) => {
    totalBytes += Buffer.byteLength(chunk, "utf8");
    if (totalBytes > MAX_OUTPUT_BYTES) {
      overflowed = true;
      handle.kill();
      return;
    }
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
  return { code, stderr: handle.getStderr(), overflowed };
}

async function executeClaudeCli(
  data: BridgeInferData,
  target: Extract<ResolvedAcpTarget, { found: true }>,
  opts: AcpRunOptions,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
): Promise<unknown> {
  const pappReq = isPAppBridgeRequest(data) ? data : undefined;
  const collaboration = !pappReq && "phase" in data ? data : undefined;
  const batch = !pappReq && "evidence" in data ? data : undefined;
  const delegating = !pappReq && "brief" in data;
  const dialect = getAcpDialect("claude");
  const isCommand = shouldReuseBackendSession(data);
  const cmdData = isCommand ? data : undefined;
  const wantsPersist = opts.reuseSession ?? isCommand;
  const resumeId =
    wantsPersist
      ? (opts.resumeSessionId ??
          (cmdData?.backendSession?.agentId === "claude"
            ? cmdData.backendSession.sessionId
            : undefined))
      : undefined;

  return runWithSessionMutex(
    resumeId ? `claude-session:${resumeId}` : undefined,
    signal,
    async () => {
  const workspace = await resolveReadOnlyWorkspaceCwd(
    opts.authorizedDir,
    "unapp-claude-run-",
  );
  try {
    const schemaJson = buildIntentSchemaJson(data);
    const fullPrompt = buildPromptForData(data);
    const continuationPrompt = cmdData
      ? buildContinuationPrompt(cmdData, { mode: "intent" })
      : fullPrompt;

    reportUsage?.("unknown");

    const attempt = async (sessionId: string | undefined, resume: boolean, promptText: string) => {
      let deltaText = "";
      let lastAssistantText = "";
      let structuredOutput: unknown;
      let resultText: string | undefined;
      let streamError: string | undefined;
      let measuredUsage: string | undefined;
      let latestRawUsage: unknown;

      const proc = await runClaudeCliProcess({
        executable: target.executable,
        environment: target.environment,
        cwd: workspace.cwd,
        authorizedDir: workspace.isAuthorizedDir ? workspace.cwd : undefined,
        prompt: promptText,
        schemaJson,
        model: opts.model,
        effort: opts.effort,
        sessionId,
        resume,
        signal,
        onLine: (parsed) => {
          if (parsed.usage) {
            latestRawUsage = parsed.usage;
            const u = normalizeUsage(parsed.usage);
            if (u) {
              measuredUsage = u;
              reportUsage?.(u);
            }
          }
          if (parsed.errorMessage) {
            streamError = parsed.errorMessage;
            return;
          }
          if (parsed.textDelta) deltaText += parsed.textDelta;
          if (parsed.assistantText) lastAssistantText = parsed.assistantText;
          if (parsed.structuredOutput !== undefined)
            structuredOutput = parsed.structuredOutput;
          if (parsed.resultText !== undefined) resultText = parsed.resultText;
        },
      });
      return {
        ...proc,
        deltaText,
        lastAssistantText,
        structuredOutput,
        resultText,
        streamError,
        measuredUsage,
        latestRawUsage,
        promptText: promptText,
        promptChars: promptText.length,
      };
    };

    let usedSessionId = wantsPersist ? (resumeId || randomUUID()) : undefined;
    let usedResume = Boolean(wantsPersist && resumeId);
    let res = await attempt(
      usedSessionId,
      usedResume,
      usedResume ? continuationPrompt : fullPrompt,
    );

    // Graceful Re-hydration Fallback if `--resume` fails
    if (
      usedResume &&
      !signal.aborted &&
      (res.code !== 0 || Boolean(res.streamError))
    ) {
      usedSessionId = randomUUID();
      usedResume = false;
      res = await attempt(usedSessionId, false, fullPrompt);
    }

    if (res.measuredUsage) reportUsage?.(res.measuredUsage);
    if (signal.aborted) throw new BridgeError("timeout");
    if (res.overflowed) throw new BridgeError("invalid");
    if (res.streamError)
      throw new BridgeError(classifyWithDialect(dialect, res.streamError));
    if (res.code !== 0)
      throw new BridgeError(classifyWithDialect(dialect, res.stderr));

    const candidateText = res.resultText || res.lastAssistantText || res.deltaText;
    let out: unknown;
    if (res.structuredOutput !== undefined) {
      try {
        out = validateStructuredOutput(data, res.structuredOutput);
      } catch {
        throw new BridgeError("invalid");
      }
    } else {
      if (!candidateText.trim()) throw new BridgeError("invalid");
      const cleaned = stripCodeFences(candidateText);
      try {
        const parsedJson = extractJsonObjectFromModelText(candidateText);
        if (parsedJson === undefined) throw new SyntaxError("no_json_object");
        out = validateStructuredOutput(data, parsedJson);
      } catch {
        if (!pappReq && !collaboration && !delegating && !batch) {
          out = coerceModelTextToIntent(candidateText, {
            lang: "lang" in data && data.lang === "zh" ? "zh" : "en",
            fallbackTitle: "surfaceContext" in data ? data.surfaceContext?.title : undefined,
            fallbackQuery: "text" in data ? data.text : undefined,
          });
        } else {
          throw new BridgeError("invalid");
        }
      }
    }

    if (wantsPersist && usedSessionId) {
      const extracted = extractRawUsageContextTokens(res.latestRawUsage);
      const contextUsage = computeContextUsage({
        usedTokens: extracted.usedTokens,
        modelContextWindow: extracted.modelContextWindow,
        agentId: "claude",
        modelId: opts.model,
        promptText: res.promptText,
        responseText: candidateText,
        prevUsedTokens: usedResume ? (opts.prevUsedTokens ?? cmdData?.backendSession?.usedTokens ?? 0) : 0,
      });
      const sessionRef: BackendSessionRef = {
        agentId: "claude",
        sessionId: usedSessionId,
        turnCount: usedResume ? (opts.prevTurnCount ?? cmdData?.backendSession?.turnCount ?? 1) + 1 : 1,
        updatedAt: Date.now(),
        contextUsage,
      };
      opts.onBackendSession?.(sessionRef);
      attachResultBackendSession(out, sessionRef);
    }
    return out;
  } finally {
    await workspace.cleanup();
  }
    },
  );
}

async function streamClaudeCli(
  data: Command,
  target: Extract<ResolvedAcpTarget, { found: true }>,
  opts: AcpRunOptions,
  ctx: StreamContext,
  emit: StreamEmit,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
): Promise<void> {
  const dialect = getAcpDialect("claude");
  const wantsPersist = opts.reuseSession ?? shouldReuseBackendSession(data);
  const resumeId = wantsPersist
    ? (opts.resumeSessionId ??
        (data.backendSession?.agentId === "claude"
          ? data.backendSession.sessionId
          : undefined))
    : undefined;

  return runWithSessionMutex(
    resumeId ? `claude-session:${resumeId}` : undefined,
    signal,
    async () => {
  const workspace = await resolveReadOnlyWorkspaceCwd(
    opts.authorizedDir,
    "unapp-claude-stream-",
  );
  try {
    const schemaJson = buildIntentSchemaJson(data);
    const fullPrompt = buildStreamPrompt(data);
    const continuationPrompt = buildContinuationPrompt(data, { mode: "stream" });
    reportUsage?.("unknown");

    const runAttempt = async (sessionId: string | undefined, resume: boolean, promptText: string) => {
      const collector = new StreamOpCollector(
        opts.providerId ?? "acp",
        data,
        ctx,
        emit,
      );
      let structuredOutput: unknown;
      let resultText: string | undefined;
      let lastAssistantText = "";
      let streamError: string | undefined;
      let invalidError: BridgeError | undefined;
      let latestRawUsage: unknown;

      const proc = await runClaudeCliProcess({
        executable: target.executable,
        environment: target.environment,
        cwd: workspace.cwd,
        authorizedDir: workspace.isAuthorizedDir ? workspace.cwd : undefined,
        prompt: promptText,
        schemaJson,
        model: opts.model,
        effort: opts.effort,
        sessionId,
        resume,
        signal,
        onLine: (parsed) => {
          if (invalidError || signal.aborted) return;
          if (parsed.usage) {
            latestRawUsage = parsed.usage;
            collector.setUsage(parsed.usage, reportUsage);
          }
          if (parsed.errorMessage) {
            streamError = parsed.errorMessage;
            return;
          }
          try {
            if (parsed.textDelta) {
              collector.pushText(parsed.textDelta);
            }
            if (parsed.assistantText) {
              lastAssistantText = parsed.assistantText;
              if (!collector.text) {
                collector.pushText(parsed.assistantText + "\n");
              }
            }
          } catch (err) {
            invalidError =
              err instanceof BridgeError ? err : new BridgeError("invalid");
            return;
          }
          if (parsed.structuredOutput !== undefined)
            structuredOutput = parsed.structuredOutput;
          if (parsed.resultText !== undefined) resultText = parsed.resultText;
        },
      });
      return {
        ...proc,
        collector,
        structuredOutput,
        resultText,
        lastAssistantText,
        streamError,
        invalidError,
        latestRawUsage,
        promptText: promptText,
        promptChars: promptText.length,
      };
    };

    let usedSessionId = wantsPersist ? (resumeId || randomUUID()) : undefined;
    let usedResume = Boolean(wantsPersist && resumeId);
    let res = await runAttempt(
      usedSessionId,
      usedResume,
      usedResume ? continuationPrompt : fullPrompt,
    );

    if (
      usedResume &&
      !signal.aborted &&
      res.collector.opCount === 0 &&
      (res.code !== 0 || Boolean(res.streamError))
    ) {
      usedSessionId = randomUUID();
      usedResume = false;
      res = await runAttempt(usedSessionId, false, fullPrompt);
    }

    if (signal.aborted) return;
    if (res.invalidError) throw res.invalidError;
    if (res.overflowed) throw new BridgeError("invalid");
    if (res.streamError)
      throw new BridgeError(classifyWithDialect(dialect, res.streamError));
    if (res.code !== 0)
      throw new BridgeError(classifyWithDialect(dialect, res.stderr));

    const finalText = res.resultText || res.lastAssistantText || res.collector.text;
    if (wantsPersist && usedSessionId) {
      const extracted = extractRawUsageContextTokens(res.latestRawUsage);
      const contextUsage = computeContextUsage({
        usedTokens: extracted.usedTokens,
        modelContextWindow: extracted.modelContextWindow,
        agentId: "claude",
        modelId: opts.model,
        promptText: res.promptText,
        responseText: finalText,
        prevUsedTokens: usedResume ? (opts.prevUsedTokens ?? data.backendSession?.usedTokens ?? 0) : 0,
      });
      const sessionRef: BackendSessionRef = {
        agentId: "claude",
        sessionId: usedSessionId,
        turnCount: usedResume ? (opts.prevTurnCount ?? data.backendSession?.turnCount ?? 1) + 1 : 1,
        updatedAt: Date.now(),
        contextUsage,
      };
      opts.onBackendSession?.(sessionRef);
      ctx.onBackendSession?.(sessionRef);
    }

    res.collector.finish({
      structuredResult: res.structuredOutput,
      fallbackText: finalText,
      signal,
    });
  } finally {
    await workspace.cleanup();
  }
    },
  );
}

export async function executeAcp(
  data: BridgeInferData,
  target: ResolvedAcpTarget,
  opts: AcpRunOptions,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
): Promise<unknown> {
  if (!target.found) throw new BridgeError("unavailable");
  if (target.transport === "claude-cli") {
    return executeClaudeCli(data, target, opts, signal, reportUsage);
  }
  if (target.transport === "agy-cli") {
    return executeAgy(
      data,
      {
        model: opts.model,
        effort: toAgyEffort(opts.effort),
        ...(opts.authorizedDir ? { authorizedDir: opts.authorizedDir } : {}),
      },
      signal,
      reportUsage,
    );
  }

  const isCommand = shouldReuseBackendSession(data);
  const cmdData = isCommand ? data : undefined;
  const effectiveAgentId = opts.agentId || opts.providerId || target.agentId || "acp";
  const reuseSession = opts.reuseSession ?? isCommand;
  const resumeSessionId =
    opts.resumeSessionId ??
    (cmdData?.backendSession?.agentId === effectiveAgentId
      ? cmdData.backendSession.sessionId
      : undefined);

  reportUsage?.("unknown");
  let collected = "";
  const sessionRes = await runAcpSession(
    target,
    buildPromptForData(data),
    {
      ...opts,
      agentId: effectiveAgentId,
      reuseSession,
      pappId: opts.pappId ?? cmdData?.pappId,
      resumeSessionId,
      prevTurnCount: opts.prevTurnCount ?? cmdData?.backendSession?.turnCount,
      prevUsedTokens: opts.prevUsedTokens ?? cmdData?.backendSession?.usedTokens,
    },
    {
      onTextChunk: (text) => {
        collected += text;
      },
      onUsage: (raw) => {
        const normalized = normalizeUsage(raw);
        if (normalized) reportUsage?.(normalized);
      },
    },
    signal,
    cmdData ? buildContinuationPrompt(cmdData, { mode: "intent" }) : undefined,
  );

  if (sessionRes.backendSession) {
    opts.onBackendSession?.(sessionRes.backendSession);
  }

  const cleaned = stripCodeFences(collected);
  if (!cleaned) throw new BridgeError("invalid");
  const pappReq = isPAppBridgeRequest(data) ? data : undefined;
  const collaboration = !pappReq && "phase" in data ? data : undefined;
  const batch = !pappReq && "evidence" in data ? data : undefined;
  const delegating = !pappReq && "brief" in data;

  let out: unknown;
  try {
    const parsedJson = extractJsonObjectFromModelText(collected);
    if (parsedJson === undefined) throw new SyntaxError("no_json_object");
    out = validateStructuredOutput(data, parsedJson);
  } catch {
    if (!pappReq && !collaboration && !delegating && !batch) {
      out = coerceModelTextToIntent(collected, {
        lang: "lang" in data && data.lang === "zh" ? "zh" : "en",
        fallbackTitle: "surfaceContext" in data ? data.surfaceContext?.title : undefined,
        fallbackQuery: "text" in data ? data.text : undefined,
      });
    } else {
      throw new BridgeError("invalid");
    }
  }
  if (sessionRes.backendSession) {
    attachResultBackendSession(out, sessionRes.backendSession);
  }
  return out;
}

export async function streamAcp(
  data: Command,
  target: ResolvedAcpTarget,
  opts: AcpRunOptions,
  ctx: StreamContext,
  emit: StreamEmit,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
): Promise<void> {
  if (!target.found) throw new BridgeError("unavailable");
  if (target.transport === "claude-cli") {
    return streamClaudeCli(data, target, opts, ctx, emit, signal, reportUsage);
  }
  if (target.transport === "agy-cli") {
    return streamAgy(
      data,
      {
        model: opts.model,
        effort: toAgyEffort(opts.effort),
        ...(opts.authorizedDir ? { authorizedDir: opts.authorizedDir } : {}),
      },
      ctx,
      emit,
      signal,
      reportUsage,
    );
  }

  const effectiveAgentId = opts.agentId || opts.providerId || target.agentId || "acp";
  const reuseSession = opts.reuseSession ?? shouldReuseBackendSession(data);
  const resumeSessionId =
    opts.resumeSessionId ??
    (data.backendSession?.agentId === effectiveAgentId
      ? data.backendSession.sessionId
      : undefined);

  reportUsage?.("unknown");
  const collector = new StreamOpCollector(
    opts.providerId ?? "acp",
    data,
    ctx,
    emit,
  );
  let backendSession: BackendSessionRef | undefined;
  try {
    const sessionRes = await runAcpSession(
      target,
      buildStreamPrompt(data),
      {
        ...opts,
        agentId: effectiveAgentId,
        reuseSession,
        pappId: opts.pappId ?? data.pappId,
        resumeSessionId,
        prevTurnCount: opts.prevTurnCount ?? data.backendSession?.turnCount,
        prevUsedTokens: opts.prevUsedTokens ?? data.backendSession?.usedTokens,
        ...(ctx.internalBridge ? { internalBridge: ctx.internalBridge } : {}),
      },
      {
        lang: ctx.lang,
        onTextChunk: (text) => {
          collector.pushText(text);
        },
        onActivityStep: ctx.onActivityStep,
        onUsage: (raw) => {
          collector.setUsage(raw, reportUsage);
        },
      },
      signal,
      buildContinuationPrompt(data, { mode: "stream" }),
    );
    backendSession = sessionRes.backendSession;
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
    fallbackText: collector.text,
    signal,
  });
}
