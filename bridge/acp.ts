import { spawn, type ChildProcessByStdio } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  PROTOCOL_VERSION,
  RequestError,
  client,
  methods,
  ndJsonStream,
  type ClientCapabilities,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import { checked, type Request as Collaboration } from "../src/collaboration.ts";
import { checkedChanges, type Batch } from "../src/reflection.ts";
import { draftSchema } from "../src/team.ts";
import {
  parsePureIntent,
  type Assignment,
  type Command,
  type Failure,
} from "../src/protocol.ts";
import { BridgeError, buildIntentSchemaJson, buildPromptForData } from "./codex.ts";
import { parseAgyStreamJsonLine } from "./antigravity.ts";
import type { AcpEnvironment, ResolvedAcpTarget } from "./acpRegistry.ts";
import {
  STREAM_SYSTEM_PROMPT,
  StreamOpCollector,
  normalizeUsage,
  parseIntentOrOpsText,
  stripCodeFences,
} from "./providers/streamOps.ts";
import type { StreamContext, StreamEmit } from "./providers/types.ts";

const MAX_OUTPUT_BYTES = 512 * 1024;
const SAFE_MODEL_RE = /^[a-zA-Z0-9._:/-]{1,120}$/;
const VERSION_RE = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,24})?)\b/;

export const READONLY_ACP_CLIENT_CAPABILITIES: ClientCapabilities = Object.freeze({
  fs: Object.freeze({
    readTextFile: false,
    writeTextFile: false,
  }),
  terminal: false,
});

export type AcpRunOptions = {
  model?: string;
  onPermissionDenied?: (req: RequestPermissionRequest) => void;
};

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

function classifyFailureFromText(text: string): Failure {
  if (/quota|usage.limit|rate.limit|\b429\b/i.test(text)) return "limit";
  if (
    /unauthorized|authentication|not logged in|login required|\b401\b|\b403\b|-32000/i.test(
      text,
    )
  ) {
    return "login";
  }
  return "failed";
}

function killChildProcessGroup(
  child: ChildProcessByStdio<Writable, Readable, Readable>,
): void {
  if (child.pid && child.exitCode === null) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already exited */
      }
    }
  }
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
  return `${STREAM_SYSTEM_PROMPT}\n${JSON.stringify(data)}`;
}

function validateStructuredOutput(
  data: Collaboration | Assignment | Command | Batch,
  val: unknown,
): unknown {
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
  const cwd = await mkdtemp(join(tmpdir(), "unapp-acp-run-"));
  let child: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  let activeSessionId: string | null = null;
  let stderrText = "";
  let totalTextBytes = 0;
  let streamFault: BridgeError | null = null;
  let aborted = false;

  try {
    child = spawn(target.executable, target.args, {
      cwd,
      env: target.environment,
      detached: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const spawned = child;
    spawned.stderr.setEncoding("utf8");
    spawned.stderr.on("data", (chunk: string) => {
      if (stderrText.length < 4096) stderrText += chunk;
    });

    const childClosed = new Promise<void>((resolve) => {
      if (spawned.exitCode !== null || spawned.signalCode !== null) {
        resolve();
        return;
      }
      spawned.once("close", () => resolve());
      spawned.once("error", () => resolve());
    });

    const spawnErrorPromise = new Promise<never>((_, reject) => {
      spawned.once("error", (err) => reject(err));
    });
    spawnErrorPromise.catch(() => {});

    const { writable, readable } = createChildWebStreams(spawned);
    const stream = ndJsonStream(writable, readable);

    const denyMethod = (methodName: string) => () => {
      throw RequestError.methodNotFound(methodName);
    };

    const app = client({ name: "unapp-acp-host" })
      .onRequest(methods.client.session.requestPermission, ({ params }) => {
        opts.onPermissionDenied?.(params);
        return denyAcpPermissionRequest(params);
      })
      .onRequest(methods.client.fs.readTextFile, denyMethod(methods.client.fs.readTextFile))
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
      .onRequest(methods.client.terminal.kill, denyMethod(methods.client.terminal.kill))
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
        const update = params.update;
        if (
          update.sessionUpdate === "agent_message_chunk" &&
          update.content.type === "text" &&
          typeof update.content.text === "string"
        ) {
          const text = update.content.text;
          totalTextBytes += Buffer.byteLength(text, "utf8");
          if (totalTextBytes > MAX_OUTPUT_BYTES) {
            streamFault = new BridgeError("invalid");
            killChildProcessGroup(spawned);
            return;
          }
          try {
            callbacks.onTextChunk(text);
          } catch (err) {
            streamFault = err instanceof BridgeError ? err : new BridgeError("invalid");
            killChildProcessGroup(spawned);
          }
        }
      });

    const conn = app.connect(stream);

    const onEarlyExit = () => {
      conn.close(new Error("ACP agent exited unexpectedly"));
    };
    spawned.once("close", onEarlyExit);

    let abortFlushPromise: Promise<void> | null = null;
    const onAbort = () => {
      aborted = true;
      const sid = activeSessionId;
      abortFlushPromise = (async () => {
        if (sid) {
          await conn.agent
            .notify(methods.agent.session.cancel, { sessionId: sid })
            .catch(() => {});
          // Give the child process a short grace period to observe session/cancel before SIGKILL.
          await Promise.race([
            childClosed,
            new Promise((r) => setTimeout(r, 150)),
          ]);
        }
        conn.close(new Error("Aborted"));
        killChildProcessGroup(spawned);
      })();
    };
    signal.addEventListener("abort", onAbort, { once: true });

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
        spawnErrorPromise,
      ]);

      if (signal.aborted) throw new BridgeError("timeout");

      const newSessionRes = await conn.agent.request(
        methods.agent.session.new,
        {
          cwd,
          mcpServers: [],
        },
      );
      activeSessionId = newSessionRes.sessionId;

      const safeModel = opts.model?.trim();
      if (safeModel && SAFE_MODEL_RE.test(safeModel)) {
        const modelOption = newSessionRes.configOptions?.find(
          (opt) => opt.id === "model" || opt.category === "model",
        );
        if (modelOption || initRes.agentCapabilities?.sessionCapabilities) {
          await conn.agent
            .request(methods.agent.session.setConfigOption, {
              sessionId: activeSessionId,
              configId: modelOption?.id ?? "model",
              value: safeModel,
            })
            .catch(() => {
              /* optional model override not supported by all ACP agents */
            });
        }
      }

      if (signal.aborted) throw new BridgeError("timeout");

      const promptRes = await conn.agent.request(methods.agent.session.prompt, {
        sessionId: activeSessionId,
        prompt: [{ type: "text", text: promptText }],
      });

      // Allow queued session/update notifications dispatched right before prompt response to settle.
      await new Promise((r) => setImmediate(r));

      if (streamFault) throw streamFault;
      if (promptRes._meta && typeof promptRes._meta === "object" && "usage" in promptRes._meta) {
        callbacks.onUsage?.((promptRes._meta as Record<string, unknown>).usage);
      }

      return { stopReason: promptRes.stopReason, stderrText };
    } catch (err) {
      if (streamFault) throw streamFault;
      if (signal.aborted || aborted) throw new BridgeError("timeout");
      if (err instanceof BridgeError) throw err;
      const errText =
        (err instanceof Error ? err.message : String(err ?? "")) + "\n" + stderrText;
      if (/ENOENT|spawn/i.test(errText)) throw new BridgeError("unavailable");
      throw new BridgeError(classifyFailureFromText(errText));
    } finally {
      signal.removeEventListener("abort", onAbort);
      spawned.removeListener("close", onEarlyExit);
      if (abortFlushPromise) {
        await abortFlushPromise;
      }
      conn.close();
      killChildProcessGroup(spawned);
      await Promise.race([
        childClosed,
        new Promise((r) => setTimeout(r, 500)),
      ]);
    }
  } finally {
    if (child) killChildProcessGroup(child);
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

export function parseClaudeCliVersion(stdout: string): string | null {
  const trimmed = stdout.trim();
  if (
    !trimmed ||
    trimmed.length > 256 ||
    /[\p{Cc}\p{Cf}]/u.test(trimmed.replace(/\r?\n/g, ""))
  ) {
    return null;
  }
  const match = trimmed.match(VERSION_RE);
  return match ? match[1] : null;
}

export async function checkClaudeCliVersion(
  executable: string,
  environment: AcpEnvironment,
  signal: AbortSignal,
): Promise<{ ok: boolean; version: string | null }> {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let cwd = "";
  try {
    cwd = await mkdtemp(join(tmpdir(), "unapp-claude-probe-"));
    timeout.throwIfAborted();
    const child = spawn(executable, ["--version"], {
      cwd,
      env: environment,
      detached: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.on("error", () => {});
    child.stdin.end();
    const kill = () => killChildProcessGroup(child);
    timeout.addEventListener("abort", kill, { once: true });
    child.once("close", () => timeout.removeEventListener("abort", kill));

    let stdout = "";
    let exceeded = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length + chunk.length > 4096) {
        exceeded = true;
        kill();
        return;
      }
      stdout += chunk;
    });
    child.stderr.resume();

    const code = await new Promise<number | null>((resolve) => {
      child.once("error", () => resolve(null));
      child.once("close", resolve);
    });
    if (timeout.aborted || exceeded || code !== 0) {
      return { ok: false, version: null };
    }
    const version = parseClaudeCliVersion(stdout);
    return { ok: Boolean(version), version };
  } catch {
    return { ok: false, version: null };
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

export function buildClaudeCliArgs(opts: {
  prompt: string;
  schemaJson: string;
  model?: string;
}): string[] {
  const args = [
    "-p",
    opts.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--tools",
    "",
    "--json-schema",
    opts.schemaJson,
  ];
  const model = opts.model?.trim();
  if (model && SAFE_MODEL_RE.test(model)) {
    args.push("--model", model);
  }
  return args;
}

async function executeClaudeCli(
  data: Collaboration | Assignment | Command | Batch,
  target: Extract<ResolvedAcpTarget, { found: true }>,
  opts: AcpRunOptions,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
): Promise<unknown> {
  const collaboration = "phase" in data ? data : undefined;
  const batch = "evidence" in data ? data : undefined;
  const delegating = "brief" in data;

  const cwd = await mkdtemp(join(tmpdir(), "unapp-claude-run-"));
  try {
    signal.throwIfAborted();
    const argv = buildClaudeCliArgs({
      prompt: buildPromptForData(data),
      schemaJson: buildIntentSchemaJson(data),
      model: opts.model,
    });
    const child = spawn(target.executable, argv, {
      cwd,
      env: target.environment,
      detached: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const kill = () => killChildProcessGroup(child);
    child.stdin.on("error", () => {});
    child.stdin.end();
    signal.addEventListener("abort", kill, { once: true });
    child.once("close", () => signal.removeEventListener("abort", kill));
    reportUsage?.("unknown");

    let buffer = "";
    let totalBytes = 0;
    let overflowed = false;
    let stderrText = "";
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
      if (parsed.structuredOutput !== undefined) structuredOutput = parsed.structuredOutput;
      if (parsed.resultText !== undefined) resultText = parsed.resultText;
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      totalBytes += Buffer.byteLength(chunk, "utf8");
      if (totalBytes > MAX_OUTPUT_BYTES) {
        overflowed = true;
        kill();
        return;
      }
      buffer += chunk;
      for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        handleLine(line);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderrText.length < 4096) stderrText += chunk;
    });

    const code = await new Promise<number | null>((resolve) => {
      child.once("error", () => resolve(null));
      child.once("close", resolve);
    });
    if (buffer.trim()) handleLine(buffer);
    if (measuredUsage) reportUsage?.(measuredUsage);
    if (signal.aborted) throw new BridgeError("timeout");
    if (overflowed) throw new BridgeError("invalid");
    if (streamError) throw new BridgeError(classifyFailureFromText(streamError));
    if (code !== 0) throw new BridgeError(classifyFailureFromText(stderrText));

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
      if (!collaboration && !delegating && !batch) {
        return parseIntentOrOpsText(
          cleaned,
          "lang" in data && data.lang === "zh" ? "zh" : "en",
        );
      }
      throw new BridgeError("invalid");
    }
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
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
  const cwd = await mkdtemp(join(tmpdir(), "unapp-claude-stream-"));
  try {
    signal.throwIfAborted();
    const argv = buildClaudeCliArgs({
      prompt: buildStreamPrompt(data),
      schemaJson: buildIntentSchemaJson(data),
      model: opts.model,
    });
    const child = spawn(target.executable, argv, {
      cwd,
      env: target.environment,
      detached: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const kill = () => killChildProcessGroup(child);
    child.stdin.on("error", () => {});
    child.stdin.end();
    signal.addEventListener("abort", kill, { once: true });
    child.once("close", () => signal.removeEventListener("abort", kill));
    reportUsage?.("unknown");

    const collector = new StreamOpCollector("acp", data, ctx, emit);
    let buffer = "";
    let totalBytes = 0;
    let overflowed = false;
    let stderrText = "";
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
        invalidError = err instanceof BridgeError ? err : new BridgeError("invalid");
        kill();
        return;
      }
      if (parsed.structuredOutput !== undefined) structuredOutput = parsed.structuredOutput;
      if (parsed.resultText !== undefined) resultText = parsed.resultText;
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      totalBytes += Buffer.byteLength(chunk, "utf8");
      if (totalBytes > MAX_OUTPUT_BYTES) {
        overflowed = true;
        kill();
        return;
      }
      buffer += chunk;
      for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        handleLine(line);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderrText.length < 4096) stderrText += chunk;
    });

    const code = await new Promise<number | null>((resolve) => {
      child.once("error", () => resolve(null));
      child.once("close", resolve);
    });

    if (signal.aborted) return;
    if (invalidError) throw invalidError;
    if (overflowed) throw new BridgeError("invalid");
    if (buffer.trim()) handleLine(buffer);
    if (invalidError) throw invalidError;
    if (streamError) throw new BridgeError(classifyFailureFromText(streamError));
    if (code !== 0) throw new BridgeError(classifyFailureFromText(stderrText));

    collector.finish({
      structuredResult: structuredOutput,
      fallbackText: resultText || lastAssistantText || collector.text,
      signal,
    });
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

export async function executeAcp(
  data: Collaboration | Assignment | Command | Batch,
  target: ResolvedAcpTarget,
  opts: AcpRunOptions,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
): Promise<unknown> {
  if (!target.found) throw new BridgeError("unavailable");
  if (target.transport === "claude-cli") {
    return executeClaudeCli(data, target, opts, signal, reportUsage);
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
  const collaboration = "phase" in data ? data : undefined;
  const batch = "evidence" in data ? data : undefined;
  const delegating = "brief" in data;

  try {
    return validateStructuredOutput(data, JSON.parse(cleaned));
  } catch {
    if (!collaboration && !delegating && !batch) {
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

  reportUsage?.("unknown");
  const collector = new StreamOpCollector("acp", data, ctx, emit);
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
