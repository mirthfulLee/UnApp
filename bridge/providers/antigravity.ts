import { randomUUID } from "node:crypto";
import { AntigravityAgent } from "@ag-ui/antigravity";
import type { AgentSubscriber } from "@ag-ui/client";
import type { AgentCapabilities, Message } from "@ag-ui/core";
import { checked, type Request as Collaboration } from "../../src/collaboration.ts";
import { checkedChanges, type Batch } from "../../src/reflection.ts";
import { draftSchema } from "../../src/team.ts";
import {
  parsePureIntent,
  type Assignment,
  type Command,
  type Failure,
} from "../../src/protocol.ts";
import { BridgeError, buildPromptForData } from "../codex.ts";
import {
  ANTIGRAVITY_EFFORTS,
  checkAgyAvailability,
  executeAgy,
  streamAgy,
  type AntigravityEffort,
} from "../antigravity.ts";
import { say } from "../locale.ts";
import { readRuntimeConfigForEnv } from "../runtimeConfig.ts";
import {
  STREAM_SYSTEM_PROMPT,
  StreamOpCollector,
  parseIntentOrOpsText,
  stripCodeFences,
} from "./streamOps.ts";
import type {
  ModelProvider,
  ProviderStatus,
  StreamContext,
  StreamEmit,
} from "./types.ts";

export type AntigravityMode = "cli" | "ag-ui";

export type AntigravityConfig = {
  mode: AntigravityMode;
  model?: string;
  effort?: AntigravityEffort;
  endpointUrl?: string;
  authToken?: string;
};

export function validateAntigravityEndpointUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  return trimmed.replace(/\/+$/, "");
}

export function readAntigravityConfig(
  env: NodeJS.ProcessEnv = process.env,
): AntigravityConfig {
  const saved = readRuntimeConfigForEnv(env).antigravity;
  const rawMode = (env.UNAPP_ANTIGRAVITY_MODE?.trim() || saved?.mode || "cli").toLowerCase();
  const mode: AntigravityMode = rawMode === "ag-ui" ? "ag-ui" : "cli";

  const model = env.UNAPP_ANTIGRAVITY_MODEL?.trim() || saved?.model?.trim() || undefined;
  const rawEffort = (
    env.UNAPP_ANTIGRAVITY_EFFORT?.trim() ||
    saved?.effort?.trim() ||
    ""
  ).toLowerCase();
  const effort = (ANTIGRAVITY_EFFORTS as readonly string[]).includes(rawEffort)
    ? (rawEffort as AntigravityEffort)
    : undefined;

  const rawUrl = env.UNAPP_ANTIGRAVITY_URL?.trim() || saved?.endpointUrl?.trim() || "";
  const endpointUrl = rawUrl ? (validateAntigravityEndpointUrl(rawUrl) ?? undefined) : undefined;
  const authToken =
    env.UNAPP_ANTIGRAVITY_TOKEN?.trim() || saved?.authToken?.trim() || undefined;

  return {
    mode,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(endpointUrl ? { endpointUrl } : {}),
    ...(authToken ? { authToken } : {}),
  };
}

function createScopedAntigravityAgent(
  cfg: AntigravityConfig,
  initialMessages: Message[],
  onHttpStatus?: (status: number) => void,
): AntigravityAgent {
  if (!cfg.endpointUrl) throw new BridgeError("unavailable");
  const validatedUrl = validateAntigravityEndpointUrl(cfg.endpointUrl);
  if (!validatedUrl) throw new BridgeError("unavailable");

  const headers: Record<string, string> = {};
  if (cfg.authToken) {
    headers.Authorization = `Bearer ${cfg.authToken}`;
  }

  return new AntigravityAgent({
    url: validatedUrl,
    headers,
    initialMessages,
    fetch: async (url, init) => {
      const response = await fetch(url, init);
      onHttpStatus?.(response.status);
      return response;
    },
    fetchHonorsManualRedirect: true,
  });
}

export async function probeAntigravityCapabilities(
  cfg: AntigravityConfig,
  signal: AbortSignal,
): Promise<AgentCapabilities> {
  if (!cfg.endpointUrl) throw new BridgeError("unavailable");
  const validatedUrl = validateAntigravityEndpointUrl(cfg.endpointUrl);
  if (!validatedUrl) throw new BridgeError("unavailable");
  const headers: Record<string, string> = {};
  if (cfg.authToken) headers.Authorization = `Bearer ${cfg.authToken}`;
  const agent = new AntigravityAgent({
    url: validatedUrl,
    headers,
    fetch: (url, init) => fetch(url, { ...init, signal }),
    fetchHonorsManualRedirect: true,
  });
  return agent.getCapabilities();
}

function mapAgUiError(
  err: unknown,
  httpStatus: number | undefined,
  signal: AbortSignal,
): BridgeError {
  if (err instanceof BridgeError) return err;
  if (signal.aborted) return new BridgeError("timeout");
  if (httpStatus === 401 || httpStatus === 403) return new BridgeError("login");
  if (httpStatus === 429) return new BridgeError("limit");
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/\b(401|403)\b|unauthorized|forbidden|authentication/i.test(msg)) {
    return new BridgeError("login");
  }
  if (/\b429\b|rate.limit|quota/i.test(msg)) {
    return new BridgeError("limit");
  }
  return new BridgeError("failed");
}

function buildAgUiMessages(systemPrompt: string, payload: unknown): Message[] {
  return [
    {
      id: `sys-${randomUUID()}`,
      role: "system",
      content: systemPrompt,
    },
    {
      id: `usr-${randomUUID()}`,
      role: "user",
      content: JSON.stringify(payload),
    },
  ];
}

function applyStateSnapshotToCollector(
  snapshot: unknown,
  collector: StreamOpCollector,
): unknown {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return undefined;
  const rec = snapshot as Record<string, unknown>;
  if (Array.isArray(rec.ops)) {
    for (const item of rec.ops) {
      collector.pushRawOp(item);
    }
  }
  if ("intent" in rec) return { intent: rec.intent };
  return undefined;
}

function applyStateDeltaToCollector(
  delta: unknown,
  collector: StreamOpCollector,
): unknown {
  if (!Array.isArray(delta)) return undefined;
  let intentCandidate: unknown;
  for (const patch of delta) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) continue;
    const entry = patch as Record<string, unknown>;
    const path = typeof entry.path === "string" ? entry.path : "";
    const val = entry.value;
    if ((path === "/ops/-" || path.startsWith("/ops/")) && val !== undefined) {
      collector.pushRawOp(val);
    } else if (path === "/ops" && Array.isArray(val)) {
      for (const item of val) collector.pushRawOp(item);
    } else if (path === "/intent" && val !== undefined) {
      intentCandidate = { intent: val };
    }
  }
  return intentCandidate;
}

async function runAgUiStream(
  cfg: AntigravityConfig,
  data: Command,
  ctx: StreamContext,
  emit: StreamEmit,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
): Promise<void> {
  if (!cfg.endpointUrl) throw new BridgeError("unavailable");
  reportUsage?.("unknown");

  const collector = new StreamOpCollector("antigravity", data, ctx, emit);
  let httpStatus: number | undefined;
  let runErrorMsg: string | undefined;
  let invalidError: BridgeError | undefined;
  let structuredCandidate: unknown;
  let totalTextBytes = 0;

  const agent = createScopedAntigravityAgent(
    cfg,
    buildAgUiMessages(STREAM_SYSTEM_PROMPT, data),
    (status) => {
      httpStatus = status;
    },
  );
  const abortController = new AbortController();
  const onAbort = () => {
    abortController.abort();
    agent.abortRun();
  };
  if (signal.aborted) {
    onAbort();
    return;
  }
  signal.addEventListener("abort", onAbort, { once: true });

  const subscriber: AgentSubscriber = {
    onTextMessageContentEvent: ({ event }) => {
      if (signal.aborted || invalidError) return;
      const chunk = typeof event.delta === "string" ? event.delta : "";
      if (!chunk) return;
      totalTextBytes += Buffer.byteLength(chunk, "utf8");
      if (totalTextBytes > 512 * 1024) {
        invalidError = new BridgeError("invalid");
        abortController.abort();
        agent.abortRun();
        return;
      }
      try {
        collector.pushText(chunk);
      } catch (err) {
        invalidError = err instanceof BridgeError ? err : new BridgeError("invalid");
        abortController.abort();
        agent.abortRun();
      }
    },
    onStateDeltaEvent: ({ event }) => {
      if (signal.aborted || invalidError) return;
      try {
        const candidate = applyStateDeltaToCollector(event.delta, collector);
        if (candidate !== undefined) structuredCandidate = candidate;
      } catch (err) {
        invalidError = err instanceof BridgeError ? err : new BridgeError("invalid");
        abortController.abort();
        agent.abortRun();
      }
    },
    onStateSnapshotEvent: ({ event }) => {
      if (signal.aborted || invalidError) return;
      try {
        const candidate = applyStateSnapshotToCollector(event.snapshot, collector);
        if (candidate !== undefined) structuredCandidate = candidate;
      } catch (err) {
        invalidError = err instanceof BridgeError ? err : new BridgeError("invalid");
        abortController.abort();
        agent.abortRun();
      }
    },
    onRunFinishedEvent: (params) => {
      if (params.outcome === "success" && params.result !== undefined) {
        structuredCandidate = params.result;
      }
    },
    onRunErrorEvent: ({ event }) => {
      runErrorMsg = event.message || event.code || "Antigravity AG-UI run error";
    },
  };

  try {
    const runRes = await agent.runAgent(
      {
        runId: ctx.runId,
        abortController,
        forwardedProps: {
          ...(cfg.model ? { model: cfg.model } : {}),
          ...(cfg.effort ? { effort: cfg.effort } : {}),
          lang: ctx.lang,
          ...(ctx.viewport ? { viewport: ctx.viewport } : {}),
        },
      },
      subscriber,
    );
    if (runRes.result !== undefined && structuredCandidate === undefined) {
      structuredCandidate = runRes.result;
    }
  } catch (err) {
    if (signal.aborted) return;
    if (invalidError) throw invalidError;
    throw mapAgUiError(err, httpStatus, signal);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }

  if (signal.aborted) return;
  if (invalidError) throw invalidError;
  if (runErrorMsg) {
    let code: Failure = "failed";
    if (/\b(401|403)\b|unauthorized|forbidden|auth/i.test(runErrorMsg)) code = "login";
    else if (/\b429\b|rate.limit|quota/i.test(runErrorMsg)) code = "limit";
    throw new BridgeError(code);
  }

  collector.finish({
    structuredResult: structuredCandidate,
    fallbackText: collector.text,
    signal,
  });
}

async function runAgUiInfer(
  cfg: AntigravityConfig,
  data: Collaboration | Assignment | Command | Batch,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
): Promise<unknown> {
  if (!cfg.endpointUrl) throw new BridgeError("unavailable");
  reportUsage?.("unknown");

  const collaboration = "phase" in data ? data : undefined;
  const batch = "evidence" in data ? data : undefined;
  const delegating = "brief" in data;

  let httpStatus: number | undefined;
  let runErrorMsg: string | undefined;
  let fullText = "";
  let structuredCandidate: unknown;
  let totalBytes = 0;

  const promptText = buildPromptForData(data);
  const splitIdx = promptText.lastIndexOf("\n");
  const systemText = splitIdx > 0 ? promptText.slice(0, splitIdx) : STREAM_SYSTEM_PROMPT;

  const agent = createScopedAntigravityAgent(
    cfg,
    buildAgUiMessages(systemText, data),
    (status) => {
      httpStatus = status;
    },
  );
  const abortController = new AbortController();
  const onAbort = () => {
    abortController.abort();
    agent.abortRun();
  };
  if (signal.aborted) throw new BridgeError("timeout");
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    const runRes = await agent.runAgent(
      {
        runId: `infer-${randomUUID()}`,
        abortController,
        forwardedProps: {
          ...(cfg.model ? { model: cfg.model } : {}),
          ...(cfg.effort ? { effort: cfg.effort } : {}),
        },
      },
      {
        onTextMessageContentEvent: ({ event }) => {
          const chunk = typeof event.delta === "string" ? event.delta : "";
          totalBytes += Buffer.byteLength(chunk, "utf8");
          if (totalBytes > 512 * 1024) {
            abortController.abort();
            agent.abortRun();
            return;
          }
          fullText += chunk;
        },
        onStateSnapshotEvent: ({ event }) => {
          if (
            event.snapshot &&
            typeof event.snapshot === "object" &&
            "intent" in (event.snapshot as Record<string, unknown>)
          ) {
            structuredCandidate = {
              intent: (event.snapshot as Record<string, unknown>).intent,
            };
          }
        },
        onRunFinishedEvent: (params) => {
          if (params.outcome === "success" && params.result !== undefined) {
            structuredCandidate = params.result;
          }
        },
        onRunErrorEvent: ({ event }) => {
          runErrorMsg = event.message || event.code || "Antigravity AG-UI run error";
        },
      },
    );
    if (runRes.result !== undefined && structuredCandidate === undefined) {
      structuredCandidate = runRes.result;
    }
  } catch (err) {
    throw mapAgUiError(err, httpStatus, signal);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }

  if (signal.aborted) throw new BridgeError("timeout");
  if (totalBytes > 512 * 1024) throw new BridgeError("invalid");
  if (runErrorMsg) {
    throw mapAgUiError(new Error(runErrorMsg), httpStatus, signal);
  }

  const validateStructured = (val: unknown) => {
    if (collaboration) return checked(collaboration, val);
    if (delegating) return draftSchema.parse(val);
    if (batch) return checkedChanges(batch, val);
    return { intent: parsePureIntent(val) };
  };

  if (structuredCandidate !== undefined) {
    try {
      return validateStructured(structuredCandidate);
    } catch {
      throw new BridgeError("invalid");
    }
  }

  const cleaned = stripCodeFences(fullText);
  if (!cleaned) throw new BridgeError("invalid");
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
}

export function createAntigravityProvider(
  explicitConfig?: AntigravityConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): ModelProvider {
  const getConfig = (): AntigravityConfig =>
    explicitConfig !== undefined && explicitConfig !== null
      ? explicitConfig
      : readAntigravityConfig(env);

  return {
    id: "antigravity",
    capabilities: Object.freeze({ streamingOps: true }),

    async status(signal: AbortSignal): Promise<ProviderStatus> {
      const cfg = getConfig();
      if (cfg.mode === "ag-ui") {
        if (!cfg.endpointUrl) {
          return {
            id: "antigravity",
            available: false,
            detail: say("未配置 Antigravity AG-UI 端点地址"),
            streamingOps: true,
          };
        }
        let host = cfg.endpointUrl;
        try {
          host = new URL(cfg.endpointUrl).host;
        } catch {
          /* fallback to url string */
        }
        return {
          id: "antigravity",
          available: true,
          detail: `Antigravity AG-UI · ${host} (@ag-ui/antigravity)`,
          streamingOps: true,
        };
      }

      const cliCheck = await checkAgyAvailability(signal, env);
      return {
        id: "antigravity",
        available: cliCheck.available,
        detail: cliCheck.detail,
        streamingOps: true,
      };
    },

    async infer(data, signal, reportUsage) {
      const cfg = getConfig();
      if (cfg.mode === "ag-ui") {
        return runAgUiInfer(cfg, data, signal, reportUsage);
      }
      return executeAgy(
        data,
        { model: cfg.model, effort: cfg.effort },
        signal,
        reportUsage,
        env,
      );
    },

    async inferStream(data, ctx, emit, signal, reportUsage) {
      const cfg = getConfig();
      if (cfg.mode === "ag-ui") {
        return runAgUiStream(cfg, data, ctx, emit, signal, reportUsage);
      }
      return streamAgy(
        data,
        { model: cfg.model, effort: cfg.effort },
        ctx,
        emit,
        signal,
        reportUsage,
        env,
      );
    },
  };
}
