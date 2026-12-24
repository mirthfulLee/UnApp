import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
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
import { say } from "./locale.ts";
import {
  STREAM_SYSTEM_PROMPT,
  StreamOpCollector,
  normalizeUsage,
  parseIntentOrOpsText,
  stripCodeFences,
} from "./providers/streamOps.ts";
import type { StreamContext, StreamEmit } from "./providers/types.ts";

export const ANTIGRAVITY_EFFORTS = ["low", "medium", "high", "xhigh"] as const;
export type AntigravityEffort = (typeof ANTIGRAVITY_EFFORTS)[number];

export type AntigravityCliOptions = {
  model?: string;
  effort?: AntigravityEffort;
};

export type AgyClientInfo = {
  executable: string;
  found: boolean;
  environment: {
    HOME: string;
    PATH: string;
    LANG: string;
  };
};

const SAFE_MODEL_RE = /^[a-zA-Z0-9._:/-]{1,120}$/;
const VERSION_RE = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,24})?)\b/;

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
  const home = opts.home ?? homedir();
  const exists = opts.exists ?? existsSync;
  const nodeBin = dirname(execPath);

  const overrideBin = env.UNAPP_AGY_BIN?.trim();
  let executable = "";
  let found = false;

  if (overrideBin) {
    executable = overrideBin;
    found = exists(overrideBin);
  } else {
    const candidates: string[] = [join(home, ".local", "bin", "agy")];
    if (platform === "darwin") {
      candidates.push("/opt/homebrew/bin/agy", "/usr/local/bin/agy");
    } else {
      candidates.push("/usr/local/bin/agy", "/usr/bin/agy");
    }
    for (const dir of (env.PATH ?? "").split(delimiter)) {
      const trimmed = dir.trim();
      if (trimmed) candidates.push(join(trimmed, "agy"));
    }
    const hit = candidates.find((p) => exists(p));
    executable = hit ?? candidates[0];
    found = Boolean(hit);
  }

  const pathParts: string[] = [nodeBin];
  const exeDir = dirname(executable);
  if (exeDir && !pathParts.includes(exeDir)) pathParts.push(exeDir);
  const localBin = join(home, ".local", "bin");
  if (!pathParts.includes(localBin)) pathParts.push(localBin);
  if (platform === "darwin") {
    for (const extra of ["/opt/homebrew/bin", "/usr/local/bin"]) {
      if (!pathParts.includes(extra)) pathParts.push(extra);
    }
  }
  for (const sys of ["/usr/bin", "/bin"]) {
    if (!pathParts.includes(sys)) pathParts.push(sys);
  }

  return {
    executable,
    found,
    environment: {
      HOME: home,
      PATH: pathParts.join(":"),
      LANG: "en_US.UTF-8",
    },
  };
}

export function parseAgyVersion(stdout: string): string | null {
  const trimmed = stdout.trim();
  if (!trimmed || trimmed.length > 256 || /[\p{Cc}\p{Cf}]/u.test(trimmed.replace(/\r?\n/g, ""))) {
    return null;
  }
  const match = trimmed.match(VERSION_RE);
  return match ? match[1] : null;
}

export function buildAgyArgs(opts: {
  prompt: string;
  schemaPath: string;
  model?: string;
  effort?: AntigravityEffort;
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
  const model = opts.model?.trim();
  if (model && SAFE_MODEL_RE.test(model)) {
    args.push("--model", model);
  }
  if (opts.effort && (ANTIGRAVITY_EFFORTS as readonly string[]).includes(opts.effort)) {
    args.push("--effort", opts.effort);
  }
  return args;
}

function spawnAgy(
  clientInfo: AgyClientInfo,
  argv: string[],
  cwd: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const child = spawn(clientInfo.executable, argv, {
    cwd,
    env: clientInfo.environment,
    detached: true,
    shell: false,
    stdio: "pipe",
  });
  const kill = () => {
    if (child.pid && child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already exited */
      }
    }
  };
  child.stdin.on("error", () => {});
  child.stdin.end();
  signal.addEventListener("abort", kill, { once: true });
  child.once("close", () => signal.removeEventListener("abort", kill));
  return { child, kill };
}

export async function checkAgyAvailability(
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ available: boolean; version: string | null; detail: string }> {
  const clientInfo = resolveAgyClient({ env });
  if (!clientInfo.found) {
    return {
      available: false,
      version: null,
      detail: say("未找到本机 Antigravity CLI（agy）。"),
    };
  }
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let cwd = "";
  try {
    cwd = await mkdtemp(join(tmpdir(), "unapp-agy-probe-"));
    const { child, kill } = spawnAgy(clientInfo, ["--version"], cwd, timeout);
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
    const res = await new Promise<
      { ok: true; code: number | null } | { ok: false; reason: "error" | "timeout" }
    >((resolve) => {
      child.once("error", () => resolve({ ok: false, reason: "error" }));
      child.once("close", (code) => {
        if (timeout.aborted) return resolve({ ok: false, reason: "timeout" });
        resolve({ ok: true, code });
      });
    });
    if (!res.ok) {
      return {
        available: false,
        version: null,
        detail: say(
          res.reason === "timeout"
            ? "本机 Antigravity CLI 自检超时。"
            : "未找到本机 Antigravity CLI（agy）。",
        ),
      };
    }
    const version = !exceeded && res.code === 0 ? parseAgyVersion(stdout) : null;
    if (!version) {
      return {
        available: false,
        version: null,
        detail: say("本机 Antigravity CLI 版本检查未通过。"),
      };
    }
    return {
      available: true,
      version,
      detail: `${say("本机 Antigravity CLI")} · agy ${version}${say("（沙箱隔离）")}`,
    };
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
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

export function parseAgyStreamJsonLine(rawLine: string): ParsedAgyStreamLine | null {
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
    return text || usage ? { ...(text ? { assistantText: text } : {}), usage } : null;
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

function classifyFailureFromText(text: string): Failure {
  if (/quota|usage.limit|rate.limit|\b429\b/i.test(text)) return "limit";
  if (/unauthorized|authentication|not logged in|login required|\b401\b|\b403\b/i.test(text)) {
    return "login";
  }
  return "failed";
}

function buildStreamPrompt(data: Command): string {
  return `${STREAM_SYSTEM_PROMPT}\n${JSON.stringify(data)}`;
}

export async function executeAgy(
  data: Collaboration | Assignment | Command | Batch,
  opts: AntigravityCliOptions,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
  env: NodeJS.ProcessEnv = process.env,
): Promise<unknown> {
  const clientInfo = resolveAgyClient({ env });
  if (!clientInfo.found) throw new BridgeError("unavailable");

  const collaboration = "phase" in data ? data : undefined;
  const batch = "evidence" in data ? data : undefined;
  const delegating = "brief" in data;

  const cwd = await mkdtemp(join(tmpdir(), "unapp-agy-run-"));
  try {
    const schemaPath = join(cwd, "intent.json");
    await writeFile(schemaPath, buildIntentSchemaJson(data), { mode: 0o600 });
    const argv = buildAgyArgs({
      prompt: buildPromptForData(data),
      schemaPath,
      model: opts.model,
      effort: opts.effort,
    });
    const { child, kill } = spawnAgy(clientInfo, argv, cwd, signal);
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
      if (totalBytes > 512 * 1024) {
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

    const validateStructured = (val: unknown) => {
      if (collaboration) return checked(collaboration, val);
      if (delegating) return draftSchema.parse(val);
      if (batch) return checkedChanges(batch, val);
      return { intent: parsePureIntent(val) };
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
      return validateStructured(JSON.parse(cleaned));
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

  const cwd = await mkdtemp(join(tmpdir(), "unapp-agy-stream-"));
  try {
    const schemaPath = join(cwd, "intent.json");
    await writeFile(schemaPath, buildIntentSchemaJson(data), { mode: 0o600 });
    const argv = buildAgyArgs({
      prompt: buildStreamPrompt(data),
      schemaPath,
      model: opts.model,
      effort: opts.effort,
    });
    const { child, kill } = spawnAgy(clientInfo, argv, cwd, signal);
    reportUsage?.("unknown");

    const collector = new StreamOpCollector("antigravity", data, ctx, emit);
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
          // If no deltas arrived yet, feed assistant text line-by-line for incremental ops.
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
      if (totalBytes > 512 * 1024) {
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
