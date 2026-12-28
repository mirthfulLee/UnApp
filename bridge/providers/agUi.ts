import { randomUUID } from "node:crypto";
import { AntigravityAgent } from "@ag-ui/antigravity";
import type { AgentSubscriber } from "@ag-ui/client";
import type { AgentCapabilities, Message } from "@ag-ui/core";
import { checked, type Request as Collaboration } from "../../src/collaboration.ts";
import { checkedChanges, type Batch } from "../../src/reflection.ts";
import { draftSchema } from "../../src/team.ts";
import {
  normalizeEffortOverride,
  normalizeModelOverride,
  parsePureIntent,
  type Assignment,
  type Command,
  type Failure,
} from "../../src/protocol.ts";
import {
  BridgeError,
  buildPromptForData,
  isPAppBridgeRequest,
  validatePAppBridgeOutput,
  type BridgeInferData,
} from "../codex.ts";
import { say } from "../locale.ts";
import { readRuntimeConfigForEnv } from "../runtimeConfig.ts";
import {
  STREAM_SYSTEM_PROMPT,
  StreamOpCollector,
  buildOptimizedStreamPrompt,
  coerceModelTextToIntent,
  extractJsonObjectFromModelText,
  stripCodeFences,
} from "./streamOps.ts";
import {
  attachResultBackendSession,
  computeContextUsage,
  shouldReuseBackendSession,
} from "../sessionContext.ts";
import type {
  ModelProvider,
  ModelProviderId,
  ProviderStatus,
  StreamContext,
  StreamEmit,
} from "./types.ts";

export type AgUiConfig = {
  endpointUrl?: string;
  authToken?: string;
  model?: string;
  effort?: string;
};

export function validateAgUiEndpointUrl(raw: string): string | null {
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

export function readAgUiConfig(
  env: NodeJS.ProcessEnv = process.env,
): AgUiConfig {
  const cfg = readRuntimeConfigForEnv(env);
  const savedAgUi = cfg.agUi;
  const savedLegacy = cfg.antigravity;

  const rawUrl =
    env.UNAPP_AGUI_URL?.trim() ||
    env.UNAPP_ANTIGRAVITY_URL?.trim() ||
    savedAgUi?.endpointUrl?.trim() ||
    savedLegacy?.endpointUrl?.trim() ||
    "";
  const endpointUrl = rawUrl
    ? (validateAgUiEndpointUrl(rawUrl) ?? undefined)
    : undefined;

  const authToken =
    env.UNAPP_AGUI_TOKEN?.trim() ||
    env.UNAPP_ANTIGRAVITY_TOKEN?.trim() ||
    savedAgUi?.authToken?.trim() ||
    savedLegacy?.authToken?.trim() ||
    undefined;

  const model =
    env.UNAPP_AGUI_MODEL?.trim() ||
    savedAgUi?.model?.trim() ||
    env.UNAPP_ANTIGRAVITY_MODEL?.trim() ||
    savedLegacy?.model?.trim() ||
    undefined;

  const effort =
    env.UNAPP_ANTIGRAVITY_EFFORT?.trim() ||
    savedLegacy?.effort?.trim() ||
    undefined;

  return {
    ...(endpointUrl ? { endpointUrl } : {}),
    ...(authToken ? { authToken } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
  };
}

function createScopedAgUiAgent(
  cfg: AgUiConfig,
  initialMessages: Message[],
  onHttpStatus?: (status: number) => void,
): AntigravityAgent {
  if (!cfg.endpointUrl) throw new BridgeError("unavailable");
  const validatedUrl = validateAgUiEndpointUrl(cfg.endpointUrl);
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

export async function probeAgUiCapabilities(
  cfg: AgUiConfig,
  signal: AbortSignal,
): Promise<AgentCapabilities> {
  if (!cfg.endpointUrl) throw new BridgeError("unavailable");
  const validatedUrl = validateAgUiEndpointUrl(cfg.endpointUrl);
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

function buildAgUiMessages(
  systemPrompt: string,
  userContent: string,
  surfaceContext?: Command["surfaceContext"],
): Message[] {
  const msgs: Message[] = [
    {
      id: `sys-${randomUUID()}`,
      role: "system",
      content: systemPrompt,
    },
  ];
  const turns = surfaceContext?.recentTurns ?? [];
  for (const turn of turns) {
    msgs.push({
      id: `usr-${randomUUID()}`,
      role: "user",
      content: turn.user,
    });
    msgs.push({
      id: `ast-${randomUUID()}`,
      role: "assistant",
      content: turn.answer,
    });
  }
  if (!turns.length && surfaceContext?.answerSummary) {
    msgs.push({
      id: `ast-${randomUUID()}`,
      role: "assistant",
      content: `[${surfaceContext.title}] ${surfaceContext.answerSummary}`,
    });
  }
  msgs.push({
    id: `usr-${randomUUID()}`,
    role: "user",
    content: userContent,
  });
  return msgs;
}

function applyStateSnapshotToCollector(
  snapshot: unknown,
  collector: StreamOpCollector,
): unknown {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot))
    return undefined;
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

export async function runAgUiStream(
  cfg: AgUiConfig,
  data: Command,
  ctx: StreamContext,
  emit: StreamEmit,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
  providerId: ModelProviderId = "ag-ui",
): Promise<void> {
  if (!cfg.endpointUrl) throw new BridgeError("unavailable");
  reportUsage?.("unknown");

  const collector = new StreamOpCollector(providerId, data, ctx, emit);
  let httpStatus: number | undefined;
  let runErrorMsg: string | undefined;
  let invalidError: BridgeError | undefined;
  let structuredCandidate: unknown;
  let totalTextBytes = 0;

  const optimized = buildOptimizedStreamPrompt(data);
  const agent = createScopedAgUiAgent(
    cfg,
    buildAgUiMessages(
      optimized.staticPrefix,
      optimized.dynamicSuffix,
      data.surfaceContext,
    ),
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
        invalidError =
          err instanceof BridgeError ? err : new BridgeError("invalid");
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
        invalidError =
          err instanceof BridgeError ? err : new BridgeError("invalid");
        abortController.abort();
        agent.abortRun();
      }
    },
    onStateSnapshotEvent: ({ event }) => {
      if (signal.aborted || invalidError) return;
      try {
        const candidate = applyStateSnapshotToCollector(
          event.snapshot,
          collector,
        );
        if (candidate !== undefined) structuredCandidate = candidate;
      } catch (err) {
        invalidError =
          err instanceof BridgeError ? err : new BridgeError("invalid");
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
      runErrorMsg = event.message || event.code || "AG-UI run error";
    },
  };

  const reqModel = normalizeModelOverride(data.modelId);
  const reqEffort = normalizeEffortOverride(data.effort);
  const effModel = reqModel ?? cfg.model;
  const effEffort = reqEffort ?? cfg.effort;

  try {
    const runRes = await agent.runAgent(
      {
        runId: ctx.runId,
        abortController,
        forwardedProps: {
          ...(effModel ? { model: effModel } : {}),
          ...(effEffort ? { effort: effEffort } : {}),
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
    if (/\b(401|403)\b|unauthorized|forbidden|auth/i.test(runErrorMsg))
      code = "login";
    else if (/\b429\b|rate.limit|quota/i.test(runErrorMsg)) code = "limit";
    throw new BridgeError(code);
  }

  if (shouldReuseBackendSession(data)) {
    const contextUsage = computeContextUsage({
      agentId: providerId,
      modelId: effModel,
      promptChars: optimized.fullPrompt.length,
      responseChars: collector.text.length,
      prevUsedTokens: data.backendSession?.usedTokens ?? 0,
    });
    ctx.onBackendSession?.({
      agentId: providerId,
      sessionId:
        data.backendSession?.agentId === providerId
          ? data.backendSession.sessionId
          : `agui-${randomUUID()}`,
      turnCount:
        data.backendSession?.agentId === providerId
          ? (data.backendSession.turnCount ?? 1) + 1
          : 1,
      updatedAt: Date.now(),
      contextUsage,
    });
  }

  collector.finish({
    structuredResult: structuredCandidate,
    fallbackText: collector.text,
    signal,
  });
}

export async function runAgUiInfer(
  cfg: AgUiConfig,
  data: BridgeInferData,
  signal: AbortSignal,
  reportUsage?: (header: string) => void,
): Promise<unknown> {
  if (!cfg.endpointUrl) throw new BridgeError("unavailable");
  reportUsage?.("unknown");

  const pappReq = isPAppBridgeRequest(data) ? data : undefined;
  const collaboration = !("pappTask" in data) && "phase" in data ? data : undefined;
  const batch = !("pappTask" in data) && "evidence" in data ? data : undefined;
  const delegating = !("pappTask" in data) && "brief" in data;

  let httpStatus: number | undefined;
  let runErrorMsg: string | undefined;
  let fullText = "";
  let structuredCandidate: unknown;
  let totalBytes = 0;

  const promptText = buildPromptForData(data);
  const splitIdx = promptText.lastIndexOf("\n");
  const systemText =
    splitIdx > 0 ? promptText.slice(0, splitIdx) : STREAM_SYSTEM_PROMPT;
  const userText =
    splitIdx > 0 ? promptText.slice(splitIdx + 1) : JSON.stringify(data);

  const agent = createScopedAgUiAgent(
    cfg,
    buildAgUiMessages(
      systemText,
      userText,
      "surfaceContext" in data ? data.surfaceContext : undefined,
    ),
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

  const reqModel =
    "modelId" in data ? normalizeModelOverride(data.modelId) : undefined;
  const reqEffort =
    "effort" in data ? normalizeEffortOverride(data.effort) : undefined;
  const effModel = reqModel ?? cfg.model;
  const effEffort = reqEffort ?? cfg.effort;

  try {
    const runRes = await agent.runAgent(
      {
        runId: `infer-${randomUUID()}`,
        abortController,
        forwardedProps: {
          ...(effModel ? { model: effModel } : {}),
          ...(effEffort ? { effort: effEffort } : {}),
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
          runErrorMsg = event.message || event.code || "AG-UI run error";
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
    if (pappReq) return validatePAppBridgeOutput(pappReq, val);
    if (collaboration) return checked(collaboration, val);
    if (delegating) return draftSchema.parse(val);
    if (batch) return checkedChanges(batch, val);
    return { intent: parsePureIntent(val) };
  };

  const attachSession = (out: unknown) => {
    if (shouldReuseBackendSession(data)) {
      const contextUsage = computeContextUsage({
        agentId: "ag-ui",
        modelId: effModel,
        promptChars: promptText.length,
        responseChars: fullText.length,
        prevUsedTokens: data.backendSession?.usedTokens ?? 0,
      });
      attachResultBackendSession(out, {
        agentId: "ag-ui",
        sessionId:
          data.backendSession?.agentId === "ag-ui"
            ? data.backendSession.sessionId
            : `agui-${randomUUID()}`,
        turnCount:
          data.backendSession?.agentId === "ag-ui"
            ? (data.backendSession.turnCount ?? 1) + 1
            : 1,
        updatedAt: Date.now(),
        contextUsage,
      });
    }
    return out;
  };

  if (structuredCandidate !== undefined) {
    try {
      return attachSession(validateStructured(structuredCandidate));
    } catch {
      throw new BridgeError("invalid");
    }
  }

  const cleaned = stripCodeFences(fullText);
  if (!cleaned) throw new BridgeError("invalid");
  try {
    const parsedJson = extractJsonObjectFromModelText(fullText);
    if (parsedJson === undefined) throw new SyntaxError("no_json_object");
    return attachSession(validateStructured(parsedJson));
  } catch {
    if (!pappReq && !collaboration && !delegating && !batch) {
      return attachSession(
        coerceModelTextToIntent(fullText, {
          lang: "lang" in data && data.lang === "zh" ? "zh" : "en",
          fallbackTitle:
            "surfaceContext" in data ? data.surfaceContext?.title : undefined,
          fallbackQuery: "text" in data ? data.text : undefined,
        }),
      );
    }
    throw new BridgeError("invalid");
  }
}

export function createAgUiProvider(
  explicitConfig?: AgUiConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): ModelProvider {
  const getConfig = (): AgUiConfig =>
    explicitConfig !== undefined && explicitConfig !== null
      ? explicitConfig
      : readAgUiConfig(env);

  return {
    id: "ag-ui",
    capabilities: Object.freeze({ streamingOps: true }),

    async status(): Promise<ProviderStatus> {
      const cfg = getConfig();
      if (!cfg.endpointUrl) {
        return {
          id: "ag-ui",
          available: false,
          detail: say("未配置 AG-UI 端点地址"),
          streamingOps: true,
        };
      }
      let host = cfg.endpointUrl;
      try {
        host = new URL(cfg.endpointUrl).host;
      } catch {
        /* fallback */
      }
      return {
        id: "ag-ui",
        available: true,
        detail: `AG-UI · ${host} (@ag-ui/antigravity)`,
        streamingOps: true,
      };
    },

    async infer(data, signal, reportUsage) {
      return runAgUiInfer(getConfig(), data, signal, reportUsage);
    },

    async inferStream(data, ctx, emit, signal, reportUsage) {
      return runAgUiStream(getConfig(), data, ctx, emit, signal, reportUsage, "ag-ui");
    },
  };
}
