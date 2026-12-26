import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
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
  type Command,
  type ReasoningEffort,
} from "../src/protocol.ts";
import {
  BridgeError,
  buildIntentSchemaJson,
  buildPromptForData,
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
  spawnSandboxedProcess,
} from "./sandboxRunner.ts";
import {
  StreamOpCollector,
  buildOptimizedStreamPrompt,
  normalizeUsage,
  parseIntentOrOpsText,
  stripCodeFences,
} from "./providers/streamOps.ts";
import type {
  ModelProviderId,
  StreamContext,
  StreamEmit,
} from "./providers/types.ts";

const MAX_OUTPUT_BYTES = 512 * 1024;
const SAFE_MODEL_RE = /^[a-zA-Z0-9._:/-]{1,120}$/;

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
  authorizedDir?: string;
  onPermissionDenied?: (req: RequestPermissionRequest) => void;
};

export function buildAcpSessionNewParams(cwd: string): NewSessionRequest {
  return {
    cwd,
    mcpServers: [],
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
  return { intent: parsePureIntent(val) };
}

async function runAcpSession(
  target: Extract<ResolvedAcpTarget, { found: true }>,
  promptText: string,
  opts: AcpRunOptions,
  callbacks: {
    onTextChunk: (text: string) => void;
    onUsage?: (raw: unknown) => void;
  },
  signal: AbortSignal,
): Promise<{ stopReason?: string; stderrText: string }> {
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
  const launchEnv = dialect.prepareEnv
    ? dialect.prepareEnv(target.environment)
    : target.environment;

  let activeSessionId: string | null = null;
  let totalTextBytes = 0;
  let streamFault: BridgeError | null = null;
  let aborted = false;

  let connRef: ReturnType<ReturnType<typeof client>["connect"]> | null = null;

  try {
    const handle = spawnSandboxedProcess({
      executable: target.executable,
      args: launchArgs,
      cwd: workspace.cwd,
      env: launchEnv,
      signal,
      stdinMode: "pipe",
      onAbort: async () => {
        aborted = true;
        const sid = activeSessionId;
        if (sid && connRef) {
          await connRef.agent
            .notify(methods.agent.session.cancel, { sessionId: sid })
            .catch(() => {});
          await Promise.race([
            handle.closed,
            new Promise((r) => setTimeout(r, 150)),
          ]);
        }
        connRef?.close(new Error("Aborted"));
      },
    });

    const { writable, readable } = createChildWebStreams(handle.child);
    const stream = ndJsonStream(writable, readable);

    const denyMethod = (methodName: string) => () => {
      throw RequestError.methodNotFound(methodName);
    };

    const app = client({ name: "unapp-acp-host" })
      .onRequest(methods.client.session.requestPermission, ({ params }) => {
        opts.onPermissionDenied?.(params);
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
        if (aborted || streamFault) return;
        const text = dialect.extractTextChunk
          ? dialect.extractTextChunk(params.update)
          : null;
        if (!text) return;
        totalTextBytes += Buffer.byteLength(text, "utf8");
        if (totalTextBytes > MAX_OUTPUT_BYTES) {
          streamFault = new BridgeError("invalid");
          handle.kill();
          return;
        }
        try {
          callbacks.onTextChunk(text);
        } catch (err) {
          streamFault =
            err instanceof BridgeError ? err : new BridgeError("invalid");
          handle.kill();
        }
      });

    const conn = app.connect(stream);
    connRef = conn;

    const onEarlyExit = () => {
      conn.close(new Error("ACP agent exited unexpectedly"));
    };
    handle.child.once("close", onEarlyExit);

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

      const newSessionRes = await conn.agent.request(
        methods.agent.session.new,
        buildAcpSessionNewParams(workspace.cwd),
      );
      activeSessionId = newSessionRes.sessionId;

      const safeModel = normalizeModelOverride(opts.model);
      const safeEffort = normalizeEffortOverride(opts.effort);
      if (safeModel || safeEffort) {
        const resolved = resolveAcpModelAndEffort({
          requestedModel: safeModel,
          requestedEffort: safeEffort,
          sessionNewResult: newSessionRes,
        });
        const hasSessionCaps = Boolean(
          initRes.agentCapabilities?.sessionCapabilities,
        );
        if (resolved.modelConfigId && resolved.configModelValue) {
          await conn.agent
            .request(methods.agent.session.setConfigOption, {
              sessionId: activeSessionId,
              configId: resolved.modelConfigId,
              value: resolved.configModelValue,
            })
            .catch(() => {
              /* optional model override not supported by all ACP agents */
            });
        } else if (resolved.protocolModelId) {
          let appliedModel = false;
          try {
            await conn.agent.request(
              "session/set_model" as never,
              {
                sessionId: activeSessionId,
                modelId: resolved.protocolModelId,
              } as never,
            );
            appliedModel = true;
          } catch {
            /* agent may not implement session/set_model; try set_config_option fallback */
          }
          if (!appliedModel && (newSessionRes.configOptions?.length || hasSessionCaps)) {
            await conn.agent
              .request(methods.agent.session.setConfigOption, {
                sessionId: activeSessionId,
                configId: "model",
                value: resolved.protocolModelId,
              })
              .catch(() => {
                /* optional model override not supported by all ACP agents */
              });
          }
        }
        if (resolved.effortConfigId && resolved.configEffortValue) {
          await conn.agent
            .request(methods.agent.session.setConfigOption, {
              sessionId: activeSessionId,
              configId: resolved.effortConfigId,
              value: resolved.configEffortValue,
            })
            .catch(() => {
              /* optional reasoning effort override not supported by all ACP agents */
            });
        }
      }

      if (signal.aborted) throw new BridgeError("timeout");

      const promptRes = await conn.agent.request(methods.agent.session.prompt, {
        sessionId: activeSessionId,
        prompt: [{ type: "text", text: promptText }],
      });

      await new Promise((r) => setImmediate(r));

      if (streamFault) throw streamFault;
      const rawUsage = dialect.extractUsage
        ? dialect.extractUsage(promptRes._meta)
        : undefined;
      if (rawUsage !== undefined) {
        callbacks.onUsage?.(rawUsage);
      }

      return { stopReason: promptRes.stopReason, stderrText: handle.getStderr() };
    } catch (err) {
      if (streamFault) throw streamFault;
      if (signal.aborted || aborted) throw new BridgeError("timeout");
      if (err instanceof BridgeError) throw err;
      const errText =
        (err instanceof Error ? err.message : String(err ?? "")) +
        "\n" +
        handle.getStderr();
      if (/ENOENT|spawn/i.test(errText)) throw new BridgeError("unavailable");
      throw new BridgeError(classifyWithDialect(dialect, errText));
    } finally {
      handle.child.removeListener("close", onEarlyExit);
      conn.close();
      await handle.dispose();
    }
  } finally {
    await workspace.cleanup();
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

  const workspace = await resolveReadOnlyWorkspaceCwd(
    opts.authorizedDir,
    "unapp-claude-run-",
  );
  try {
    const argv = buildClaudeCliArgs({
      prompt: buildPromptForData(data),
      schemaJson: buildIntentSchemaJson(data),
      model: opts.model,
      effort: opts.effort,
      authorizedDir: workspace.isAuthorizedDir ? workspace.cwd : undefined,
    });
    const handle = spawnSandboxedProcess({
      executable: target.executable,
      args: argv,
      cwd: workspace.cwd,
      env: target.environment,
      signal,
      stdinMode: "close",
    });
    reportUsage?.("unknown");

    let buffer = "";
    let totalBytes = 0;
    let overflowed = false;
    let deltaText = "";
    let lastAssistantText = "";
    let structuredOutput: unknown;
    let resultText: string | undefined;
    let streamError: string | undefined;
    let measuredUsage: string | undefined;

    const handleLine = (line: string) => {
      const parsed = parseAgyStreamJsonLine(line);
      if (!parsed) return;
      const u = normalizeUsage(parsed.usage);
      if (u) {
        measuredUsage = u;
        reportUsage?.(u);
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
        handleLine(line);
      }
    });

    const code = await handle.closed;
    await handle.dispose();
    if (buffer.trim()) handleLine(buffer);
    if (measuredUsage) reportUsage?.(measuredUsage);
    if (signal.aborted) throw new BridgeError("timeout");
    if (overflowed) throw new BridgeError("invalid");
    if (streamError)
      throw new BridgeError(classifyWithDialect(dialect, streamError));
    if (code !== 0)
      throw new BridgeError(classifyWithDialect(dialect, handle.getStderr()));

    if (structuredOutput !== undefined) {
      try {
        return validateStructuredOutput(data, structuredOutput);
      } catch {
        throw new BridgeError("invalid");
      }
    }

    const candidateText = resultText || lastAssistantText || deltaText;
    if (!candidateText.trim()) throw new BridgeError("invalid");
    const cleaned = stripCodeFences(candidateText);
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
  const workspace = await resolveReadOnlyWorkspaceCwd(
    opts.authorizedDir,
    "unapp-claude-stream-",
  );
  try {
    const argv = buildClaudeCliArgs({
      prompt: buildStreamPrompt(data),
      schemaJson: buildIntentSchemaJson(data),
      model: opts.model,
      effort: opts.effort,
      authorizedDir: workspace.isAuthorizedDir ? workspace.cwd : undefined,
    });
    const handle = spawnSandboxedProcess({
      executable: target.executable,
      args: argv,
      cwd: workspace.cwd,
      env: target.environment,
      signal,
      stdinMode: "close",
    });
    reportUsage?.("unknown");

    const collector = new StreamOpCollector(
      opts.providerId ?? "acp",
      data,
      ctx,
      emit,
    );
    let buffer = "";
    let totalBytes = 0;
    let overflowed = false;
    let structuredOutput: unknown;
    let resultText: string | undefined;
    let lastAssistantText = "";
    let streamError: string | undefined;
    let invalidError: BridgeError | undefined;

    const handleLine = (line: string) => {
      if (invalidError || signal.aborted) return;
      const parsed = parseAgyStreamJsonLine(line);
      if (!parsed) return;
      if (parsed.usage) collector.setUsage(parsed.usage, reportUsage);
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
        handle.kill();
        return;
      }
      if (parsed.structuredOutput !== undefined)
        structuredOutput = parsed.structuredOutput;
      if (parsed.resultText !== undefined) resultText = parsed.resultText;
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
        handleLine(line);
      }
    });

    const code = await handle.closed;
    await handle.dispose();

    if (signal.aborted) return;
    if (invalidError) throw invalidError;
    if (overflowed) throw new BridgeError("invalid");
    if (buffer.trim()) handleLine(buffer);
    if (invalidError) throw invalidError;
    if (streamError)
      throw new BridgeError(classifyWithDialect(dialect, streamError));
    if (code !== 0)
      throw new BridgeError(classifyWithDialect(dialect, handle.getStderr()));

    collector.finish({
      structuredResult: structuredOutput,
      fallbackText: resultText || lastAssistantText || collector.text,
      signal,
    });
  } finally {
    await workspace.cleanup();
  }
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

  reportUsage?.("unknown");
  let collected = "";
  await runAcpSession(
    target,
    buildPromptForData(data),
    opts,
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
  );

  const cleaned = stripCodeFences(collected);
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

  reportUsage?.("unknown");
  const collector = new StreamOpCollector(
    opts.providerId ?? "acp",
    data,
    ctx,
    emit,
  );
  try {
    await runAcpSession(
      target,
      buildStreamPrompt(data),
      opts,
      {
        onTextChunk: (text) => {
          collector.pushText(text);
        },
        onUsage: (raw) => {
          collector.setUsage(raw, reportUsage);
        },
      },
      signal,
    );
  } catch (err) {
    if (signal.aborted) return;
    throw err;
  }

  if (signal.aborted) return;
  collector.finish({
    fallbackText: collector.text,
    signal,
  });
}
