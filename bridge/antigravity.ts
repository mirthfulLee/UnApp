import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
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
import { say } from "./locale.ts";
import {
  buildSandboxedEnv,
  classifyCliFailure,
  createIsolatedCwd,
  locateLocalBinary,
  resolveReadOnlyWorkspaceCwd,
  runSandboxedProbe,
  spawnSandboxedProcess,
  type SandboxedEnvironment,
} from "./sandboxRunner.ts";
import { getAcpDialect, parseSemverVersion } from "./acpDialect.ts";
import {
  computeContextUsage,
  extractRawUsageContextTokens,
  shouldReuseBackendSession,
} from "./sessionContext.ts";
import {
  StreamOpCollector,
  buildOptimizedStreamPrompt,
  extractJsonObjectFromModelText,
  normalizeUsage,
  parseIntentOrOpsText,
  stripCodeFences,
} from "./providers/streamOps.ts";
import type { StreamContext, StreamEmit } from "./providers/types.ts";

export const ANTIGRAVITY_EFFORTS = ["low", "medium", "high", "xhigh"] as const;
export type AntigravityEffort = (typeof ANTIGRAVITY_EFFORTS)[number];

export type AntigravityCliOptions = {
  model?: string;
  effort?: ReasoningEffort;
  authorizedDir?: string;
};

export type AgyClientInfo = {
  executable: string;
  found: boolean;
  environment: SandboxedEnvironment;
};

const SAFE_MODEL_RE = /^[a-zA-Z0-9._:/-]{1,120}$/;

export function resolveAgyClient(
  opts: {
    execPath?: string;
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    home?: string;
    exists?: (p: string) => boolean;
  } = {},
): AgyClientInfo {
  const execPath = opts.execPath ?? process.execPath;
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? (env.HOME?.trim() || homedir());
  const exists = opts.exists ?? existsSync;

  const overrideBin = env.UNAPP_AGY_BIN?.trim();
  let executable = "";
  let found = false;

  if (overrideBin) {
    executable = overrideBin;
    found = exists(overrideBin);
  } else {
    const hit = locateLocalBinary("agy", {
      execPath,
      platform,
      env,
      home,
      exists,
    });
    executable =
      hit ??
      join(home, ".local", "bin", platform === "win32" ? "agy.cmd" : "agy");
    found = Boolean(hit);
  }

  return {
    executable,
    found,
    environment: buildSandboxedEnv(executable, {
      execPath,
      platform,
      home,
      env,
    }),
  };
}

export function parseAgyVersion(stdout: string): string | null {
  return parseSemverVersion(stdout);
}

export function buildAgyArgs(opts: {
  prompt: string;
  schemaPath: string;
  model?: string;
  effort?: ReasoningEffort;
}): string[] {
  const args = [
    "-p",
    opts.prompt,
    "--output-format",
    "stream-json",
    "--json-schema",
    opts.schemaPath,
    "--sandbox",
    "--disable-slash-commands",
  ];
  const model = normalizeModelOverride(opts.model);
  if (model && SAFE_MODEL_RE.test(model)) {
    args.push("--model", model);
  }
  const safeEffort = normalizeEffortOverride(opts.effort);
  const agyEffort = safeEffort === "max" ? "xhigh" : safeEffort;
  if (
    agyEffort &&
    (ANTIGRAVITY_EFFORTS as readonly string[]).includes(agyEffort)
  ) {
    args.push("--effort", agyEffort);
  }
  return args;
}

export async function checkAgyAcpSupport(
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  found: boolean;
  acpSupported: boolean;
  version: string | null;
  executable: string;
  environment: SandboxedEnvironment;
}> {
  const clientInfo = resolveAgyClient({ env });
  if (!clientInfo.found) {
    return {
      found: false,
      acpSupported: false,
      version: null,
      executable: clientInfo.executable,
      environment: clientInfo.environment,
    };
  }
  const dialect = getAcpDialect("antigravity");
  const probe = dialect.probeAcpSupport
    ? await dialect.probeAcpSupport(
        clientInfo.executable,
        clientInfo.environment,
        signal,
      )
    : { supported: false, version: null };

  return {
    found: true,
    acpSupported: probe.supported,
    version: probe.version,
    executable: clientInfo.executable,
    environment: clientInfo.environment,
  };
}

export async function checkAgyAvailability(
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  available: boolean;
  version: string | null;
  acpSupported: boolean;
  detail: string;
}> {
  const clientInfo = resolveAgyClient({ env });
  if (!clientInfo.found) {
    return {
      available: false,
      version: null,
      acpSupported: false,
      detail: say("未找到本机 Antigravity CLI（agy）。"),
    };
  }

  const res = await runSandboxedProbe({
    executable: clientInfo.executable,
    args: ["--version"],
    env: clientInfo.environment,
    signal,
    cwdPrefix: "unapp-agy-probe-",
    timeoutMs: 5000,
    maxStdoutBytes: 4096,
  });

  if (!res.ok) {
    return {
      available: false,
      version: null,
      acpSupported: false,
      detail: say(
        res.reason === "timeout"
          ? "本机 Antigravity CLI 自检超时。"
          : "未找到本机 Antigravity CLI（agy）。",
      ),
    };
  }

  const version =
    !res.exceeded && res.code === 0 ? parseAgyVersion(res.stdout) : null;
  if (!version) {
    return {
      available: false,
      version: null,
      acpSupported: false,
      detail: say("本机 Antigravity CLI 版本检查未通过。"),
    };
  }

  const acpHelp = await runSandboxedProbe({
    executable: clientInfo.executable,
    args: ["acp", "--help"],
    env: clientInfo.environment,
    signal,
    cwdPrefix: "unapp-agy-acp-",
    timeoutMs: 5000,
    maxStdoutBytes: 16 * 1024,
  });
  const acpHelpOutput = acpHelp.ok
    ? `${acpHelp.stdout}\n${acpHelp.stderr}`
    : "";
  const acpSupported =
    acpHelp.ok &&
    !acpHelp.exceeded &&
    acpHelp.code === 0 &&
    /\bacp\b/i.test(acpHelpOutput);

  return {
    available: true,
    version,
    acpSupported,
    detail: acpSupported
      ? `${say("本机 Antigravity")} · agy ${version} (ACP · ${say("只读隔离")})`
      : `${say("本机 Antigravity CLI")} · agy ${version}${say("（沙箱隔离）")}`,
  };
}

export type ParsedAgyStreamLine = {
  textDelta?: string;
  assistantText?: string;
  structuredOutput?: unknown;
  resultText?: string;
  usage?: unknown;
  errorMessage?: string;
  isResult?: boolean;
};

function extractTextFromContentBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const part of content) {
    if (typeof part === "string") {
      out += part;
    } else if (part && typeof part === "object") {
      const p = part as Record<string, unknown>;
      if (typeof p.text === "string") out += p.text;
    }
  }
  return out;
}

export function parseAgyStreamJsonLine(
  rawLine: string,
): ParsedAgyStreamLine | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const ev = obj as Record<string, unknown>;
  const type = typeof ev.type === "string" ? ev.type : "";
  const usage =
    ev.usage ??
    (ev.message && typeof ev.message === "object"
      ? (ev.message as Record<string, unknown>).usage
      : undefined);

  if (type === "stream_event" && ev.event && typeof ev.event === "object") {
    const inner = parseAgyStreamJsonLine(JSON.stringify(ev.event));
    return inner ? { ...inner, usage: inner.usage ?? usage } : null;
  }

  if (type === "content_block_delta") {
    const delta =
      ev.delta && typeof ev.delta === "object"
        ? (ev.delta as Record<string, unknown>)
        : undefined;
    if (typeof delta?.text === "string") {
      return { textDelta: delta.text, usage };
    }
    if (typeof delta?.partial_json === "string") {
      return { textDelta: delta.partial_json, usage };
    }
    return usage ? { usage } : null;
  }

  if (type === "delta" || type === "text_delta" || type === "text") {
    const text =
      typeof ev.delta === "string"
        ? ev.delta
        : typeof ev.text === "string"
          ? ev.text
          : typeof ev.content === "string"
            ? ev.content
            : "";
    return text || usage ? { ...(text ? { textDelta: text } : {}), usage } : null;
  }

  if (type === "assistant" || (type === "message" && ev.role === "assistant")) {
    const msg =
      ev.message && typeof ev.message === "object"
        ? (ev.message as Record<string, unknown>)
        : ev;
    const text =
      typeof ev.text === "string"
        ? ev.text
        : extractTextFromContentBlocks(msg.content);
    return text || usage
      ? { ...(text ? { assistantText: text } : {}), usage }
      : null;
  }

  if (type === "item.completed" && ev.item && typeof ev.item === "object") {
    const item = ev.item as Record<string, unknown>;
    if (item.type === "agent_message" && typeof item.text === "string") {
      return { assistantText: item.text, usage };
    }
    return usage ? { usage } : null;
  }

  if (type === "result") {
    if (ev.is_error === true || ev.subtype === "error") {
      const msg =
        typeof ev.result === "string"
          ? ev.result
          : typeof ev.error === "string"
            ? ev.error
            : "Antigravity CLI returned an error result";
      return { isResult: true, errorMessage: msg, usage };
    }
    const structuredOutput =
      ev.structured_output !== undefined
        ? ev.structured_output
        : ev.result && typeof ev.result === "object"
          ? ev.result
          : undefined;
    const resultText = typeof ev.result === "string" ? ev.result : undefined;
    return {
      isResult: true,
      ...(structuredOutput !== undefined ? { structuredOutput } : {}),
      ...(resultText !== undefined ? { resultText } : {}),
      usage,
    };
  }

  if (type === "error") {
    const errObj =
      ev.error && typeof ev.error === "object"
        ? (ev.error as Record<string, unknown>)
        : undefined;
    const msg =
      typeof ev.message === "string"
        ? ev.message
        : typeof ev.error === "string"
          ? ev.error
          : typeof errObj?.message === "string"
            ? errObj.message
            : "Antigravity CLI error";
    return { errorMessage: msg, usage };
  }

  return usage ? { usage } : null;
}

function buildStreamPrompt(data: Command): string {
  return buildOptimizedStreamPrompt(data).fullPrompt;
}

export async function executeAgy(
  data: BridgeInferData,
  opts: AntigravityCliOptions,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
  env: NodeJS.ProcessEnv = process.env,
): Promise<unknown> {
  const clientInfo = resolveAgyClient({ env });
  if (!clientInfo.found) throw new BridgeError("unavailable");

  const pappReq = isPAppBridgeRequest(data) ? data : undefined;
  const collaboration = !("pappTask" in data) && "phase" in data ? data : undefined;
  const batch = !("pappTask" in data) && "evidence" in data ? data : undefined;
  const delegating = !("pappTask" in data) && "brief" in data;

  const isolatedSchema = await createIsolatedCwd("unapp-agy-schema-");
  const workspace = await resolveReadOnlyWorkspaceCwd(
    opts.authorizedDir,
    "unapp-agy-run-",
  );
  try {
    const schemaPath = join(isolatedSchema.cwd, "intent.json");
    await writeFile(schemaPath, buildIntentSchemaJson(data), { mode: 0o600 });
    const argv = buildAgyArgs({
      prompt: buildPromptForData(data),
      schemaPath,
      model: opts.model,
      effort: opts.effort,
    });
    const handle = spawnSandboxedProcess({
      executable: clientInfo.executable,
      args: argv,
      cwd: workspace.cwd,
      env: clientInfo.environment,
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
      if (totalBytes > 512 * 1024) {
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
    if (streamError) throw new BridgeError(classifyCliFailure(streamError));
    if (code !== 0)
      throw new BridgeError(classifyCliFailure(handle.getStderr()));

    const validateStructured = (val: unknown) => {
      if (pappReq) return validatePAppBridgeOutput(pappReq, val);
      if (collaboration) return checked(collaboration, val);
      if (delegating) return draftSchema.parse(val);
      if (batch) return checkedChanges(batch, val);
      return extractValidatedIntentEnvelope(
        val,
        "lang" in data && data.lang === "zh" ? "zh" : "en",
      );
    };

    if (structuredOutput !== undefined) {
      try {
        return validateStructured(structuredOutput);
      } catch {
        throw new BridgeError("invalid");
      }
    }

    const candidateText = resultText || lastAssistantText || deltaText;
    if (!candidateText.trim()) throw new BridgeError("invalid");
    const cleaned = stripCodeFences(candidateText);
    try {
      const parsedJson = extractJsonObjectFromModelText(candidateText);
      if (parsedJson === undefined) throw new SyntaxError("no_json_object");
      return validateStructured(parsedJson);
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
    await isolatedSchema.cleanup();
  }
}

export async function streamAgy(
  data: Command,
  opts: AntigravityCliOptions,
  ctx: StreamContext,
  emit: StreamEmit,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const clientInfo = resolveAgyClient({ env });
  if (!clientInfo.found) throw new BridgeError("unavailable");

  const isolatedSchema = await createIsolatedCwd("unapp-agy-stream-schema-");
  const workspace = await resolveReadOnlyWorkspaceCwd(
    opts.authorizedDir,
    "unapp-agy-stream-",
  );
  try {
    const schemaPath = join(isolatedSchema.cwd, "intent.json");
    await writeFile(schemaPath, buildIntentSchemaJson(data), { mode: 0o600 });
    const promptText = buildStreamPrompt(data);
    const argv = buildAgyArgs({
      prompt: promptText,
      schemaPath,
      model: opts.model,
      effort: opts.effort,
    });
    const handle = spawnSandboxedProcess({
      executable: clientInfo.executable,
      args: argv,
      cwd: workspace.cwd,
      env: clientInfo.environment,
      signal,
      stdinMode: "close",
    });
    reportUsage?.("unknown");

    const collector = new StreamOpCollector("antigravity", data, ctx, emit);
    let buffer = "";
    let totalBytes = 0;
    let overflowed = false;
    let structuredOutput: unknown;
    let resultText: string | undefined;
    let lastAssistantText = "";
    let streamError: string | undefined;
    let invalidError: BridgeError | undefined;
    let latestRawUsage: unknown;

    const handleLine = (line: string) => {
      if (invalidError || signal.aborted) return;
      const parsed = parseAgyStreamJsonLine(line);
      if (!parsed) return;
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
      if (totalBytes > 512 * 1024) {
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
    if (streamError) throw new BridgeError(classifyCliFailure(streamError));
    if (code !== 0)
      throw new BridgeError(classifyCliFailure(handle.getStderr()));

    const finalText = resultText || lastAssistantText || collector.text;
    if (shouldReuseBackendSession(data)) {
      const extracted = extractRawUsageContextTokens(latestRawUsage);
      const reused = data.backendSession?.agentId === "antigravity";
      const contextUsage = computeContextUsage({
        usedTokens: extracted.usedTokens,
        modelContextWindow: extracted.modelContextWindow,
        agentId: "antigravity",
        modelId: opts.model,
        promptText,
        responseText: finalText,
        prevUsedTokens: reused ? (data.backendSession?.usedTokens ?? 0) : 0,
      });
      const sessionRef: BackendSessionRef = {
        agentId: "antigravity",
        sessionId: reused
          ? data.backendSession!.sessionId
          : `agy-${randomUUID()}`,
        turnCount: reused ? (data.backendSession!.turnCount ?? 1) + 1 : 1,
        updatedAt: Date.now(),
        contextUsage,
      };
      ctx.onBackendSession?.(sessionRef);
    }

    collector.finish({
      structuredResult: structuredOutput,
      fallbackText: finalText,
      signal,
    });
  } finally {
    await workspace.cleanup();
    await isolatedSchema.cleanup();
  }
}
