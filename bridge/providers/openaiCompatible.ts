import { randomUUID } from "node:crypto";
import { classifyMultiTurnEvolution } from "../../src/pappEvolution.ts";
import {
  BridgeError,
  PAPP_ACTUATE_RULES,
  PAPP_CURATE_RULES,
  extractValidatedIntentEnvelope,
  isPAppBridgeRequest,
  validatePAppBridgeOutput,
} from "../codex.ts";
import { say } from "../locale.ts";
import { readRuntimeConfigForEnv } from "../runtimeConfig.ts";
import {
  STATIC_STREAM_PREFIX,
  buildPrefixStablePrompt,
} from "../promptOptimizer.ts";
import {
  normalizeEffortOverride,
  normalizeModelOverride,
  parsePureIntent,
  type BackendSessionRef,
  type Command,
} from "../../src/protocol.ts";
import {
  applyStreamEvent,
  createStreamSession,
  finalizeStreamSpec,
  SseLineParser,
  streamEventSchema,
  validateStreamOp,
  type StreamEvent,
} from "../../src/ui/stream.ts";
import {
  attachResultBackendSession,
  computeContextUsage,
  extractRawUsageContextTokens,
  shouldReuseBackendSession,
} from "../sessionContext.ts";
import {
  STREAM_SYSTEM_PROMPT,
  StreamOpCollector,
  buildOptimizedStreamPrompt,
  coerceModelTextToIntent,
  extractJsonObjectFromModelText,
} from "./streamOps.ts";
import {
  intentToStreamEvents,
  type ModelProvider,
  type ProviderStatus,
  type StreamContext,
  type StreamEmit,
} from "./types.ts";

export type OpenAICompatibleConfig = {
  apiBase: string;
  apiKey?: string;
  model: string;
};

export function readOpenAIConfig(
  env: NodeJS.ProcessEnv = process.env,
): OpenAICompatibleConfig | null {
  const saved = readRuntimeConfigForEnv(env).openaiCompatible;
  const apiBase = env.UNAPP_API_BASE?.trim() || saved?.apiBase?.trim();
  const model = env.UNAPP_MODEL?.trim() || saved?.model?.trim();
  if (!apiBase || !model) return null;
  try {
    const u = new URL(apiBase);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  } catch {
    return null;
  }
  return {
    apiBase: apiBase.replace(/\/+$/, ""),
    apiKey: env.UNAPP_API_KEY?.trim() || saved?.apiKey?.trim() || undefined,
    model,
  };
}

const completionsUrl = (apiBase: string) =>
  apiBase.endsWith("/chat/completions") ? apiBase : `${apiBase}/chat/completions`;

function normalizeUsage(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const input =
    typeof r.prompt_tokens === "number"
      ? r.prompt_tokens
      : typeof r.input_tokens === "number"
        ? r.input_tokens
        : undefined;
  const output =
    typeof r.completion_tokens === "number"
      ? r.completion_tokens
      : typeof r.output_tokens === "number"
        ? r.output_tokens
        : undefined;
  if (
    input === undefined ||
    output === undefined ||
    !Number.isInteger(input) ||
    !Number.isInteger(output) ||
    input < 0 ||
    output < 0
  ) {
    return undefined;
  }
  const details =
    r.prompt_tokens_details && typeof r.prompt_tokens_details === "object"
      ? (r.prompt_tokens_details as Record<string, unknown>)
      : undefined;
  const cached =
    typeof details?.cached_tokens === "number"
      ? details.cached_tokens
      : typeof r.cached_input_tokens === "number"
        ? r.cached_input_tokens
        : undefined;
  const out: Record<string, number> = {
    input_tokens: input,
    output_tokens: output,
  };
  if (cached !== undefined && Number.isInteger(cached) && cached >= 0 && cached <= input)
    out.cached_input_tokens = cached;
  return JSON.stringify(out);
}

const OPENAI_STREAM_SYSTEM_PROMPT = STREAM_SYSTEM_PROMPT;

function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json|ndjson)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : trimmed;
}

function isCommandPayload(val: unknown): val is Command {
  return Boolean(
    val &&
      typeof val === "object" &&
      "text" in val &&
      "today" in val &&
      "plans" in val &&
      "lists" in val,
  );
}

async function postCompletions(
  cfg: OpenAICompatibleConfig,
  data: unknown,
  stream: boolean,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Response> {
  const rec =
    data && typeof data === "object"
      ? (data as { modelId?: unknown; effort?: unknown })
      : undefined;
  const reqModel =
    typeof rec?.modelId === "string"
      ? normalizeModelOverride(rec.modelId)
      : undefined;
  const reqEffort =
    typeof rec?.effort === "string"
      ? normalizeEffortOverride(rec.effort)
      : undefined;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(stream ? { Accept: "text/event-stream, application/json" } : {}),
    ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
  };
  const pappReq = isPAppBridgeRequest(data) ? data : null;
  const optimized =
    !pappReq && isCommandPayload(data)
      ? buildOptimizedStreamPrompt(data, env)
      : null;
  const systemContent = pappReq
    ? pappReq.pappTask === "curate"
      ? PAPP_CURATE_RULES
      : PAPP_ACTUATE_RULES
    : optimized
      ? optimized.staticPrefix
      : OPENAI_STREAM_SYSTEM_PROMPT;
  const userContent = optimized ? optimized.dynamicSuffix : JSON.stringify(data);
  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: systemContent },
  ];
  if (!pappReq && isCommandPayload(data) && data.surfaceContext) {
    const turns = data.surfaceContext.recentTurns ?? [];
    for (const turn of turns) {
      messages.push({ role: "user", content: turn.user });
      messages.push({ role: "assistant", content: turn.answer });
    }
    if (!turns.length && data.surfaceContext.answerSummary) {
      messages.push({
        role: "assistant",
        content: `[${data.surfaceContext.title}] ${data.surfaceContext.answerSummary}`,
      });
    }
  }
  messages.push({ role: "user", content: userContent });

  const response = await fetch(completionsUrl(cfg.apiBase), {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model: reqModel ?? cfg.model,
      ...(reqEffort ? { reasoning_effort: reqEffort } : {}),
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      messages,
    }),
  }).catch(() => {
    throw new BridgeError(signal.aborted ? "timeout" : "failed");
  });
  if (response.status === 401 || response.status === 403) throw new BridgeError("login");
  if (response.status === 429) throw new BridgeError("limit");
  if (!response.ok) throw new BridgeError("failed");
  return response;
}

const firstChoiceField = (obj: Record<string, unknown>, key: "message" | "delta") => {
  const first = (Array.isArray(obj.choices) ? obj.choices[0] : undefined) as
    Record<string, unknown> | undefined;
  const sub = first?.[key] as Record<string, unknown> | undefined;
  return typeof sub?.content === "string" ? sub.content : "";
};

export function createOpenAICompatibleProvider(
  explicitConfig?: OpenAICompatibleConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): ModelProvider {
  const getConfig = () =>
    explicitConfig !== undefined ? explicitConfig : readOpenAIConfig(env);

  return {
    id: "openai-compatible",
    capabilities: Object.freeze({ streamingOps: true }),

    async status(): Promise<ProviderStatus> {
      const cfg = getConfig();
      return cfg
        ? {
            id: "openai-compatible",
            available: true,
            detail: `OpenAI-compatible · ${cfg.model}`,
            streamingOps: true,
          }
        : {
            id: "openai-compatible",
            available: false,
            detail: say("未配置 UNAPP_API_BASE / UNAPP_MODEL"),
            streamingOps: true,
          };
    },

    async infer(data, signal, reportUsage) {
      const cfg = getConfig();
      if (!cfg) throw new BridgeError("unavailable");
      reportUsage?.("unknown");
      const response = await postCompletions(cfg, data, false, signal, env);
      const body = (await response.json().catch(() => {
        throw new BridgeError("invalid");
      })) as Record<string, unknown>;
      const usage = normalizeUsage(body.usage);
      if (usage) reportUsage?.(usage);
      const content = firstChoiceField(body, "message");
      if (!content.trim()) throw new BridgeError("invalid");
      const cleaned = stripCodeFences(content);
      if (isPAppBridgeRequest(data)) {
        try {
          const parsedJson = extractJsonObjectFromModelText(content);
          if (parsedJson === undefined) throw new SyntaxError("no_json_object");
          return validatePAppBridgeOutput(data, parsedJson);
        } catch {
          throw new BridgeError("invalid");
        }
      }
      let out: unknown;
      try {
        const parsedJson = extractJsonObjectFromModelText(content);
        if (parsedJson === undefined) throw new SyntaxError("no_json_object");
        out = extractValidatedIntentEnvelope(
          parsedJson,
          "lang" in data && data.lang === "zh" ? "zh" : "en",
        );
      } catch {
        out = coerceModelTextToIntent(content, {
          lang: "lang" in data && data.lang === "zh" ? "zh" : "en",
          fallbackTitle:
            "surfaceContext" in data ? data.surfaceContext?.title : undefined,
          fallbackQuery: "text" in data ? data.text : undefined,
        });
      }
      if (shouldReuseBackendSession(data)) {
        const extracted = extractRawUsageContextTokens(body.usage);
        const effModel = normalizeModelOverride(data.modelId) ?? cfg.model;
        const contextUsage = computeContextUsage({
          usedTokens: extracted.usedTokens,
          modelContextWindow: extracted.modelContextWindow,
          agentId: "openai-compatible",
          modelId: effModel,
          promptChars: JSON.stringify(data).length,
          responseChars: content.length,
          prevUsedTokens: data.backendSession?.usedTokens ?? 0,
        });
        const sessionRef: BackendSessionRef = {
          agentId: "openai-compatible",
          sessionId:
            data.backendSession?.agentId === "openai-compatible"
              ? data.backendSession.sessionId
              : `oai-${randomUUID()}`,
          turnCount:
            data.backendSession?.agentId === "openai-compatible"
              ? (data.backendSession.turnCount ?? 1) + 1
              : 1,
          updatedAt: Date.now(),
          contextUsage,
        };
        attachResultBackendSession(out, sessionRef);
      }
      return out;
    },

    async inferStream(
      data: Command,
      ctx: StreamContext,
      emit: StreamEmit,
      signal: AbortSignal,
      reportUsage?: (header: string) => void,
    ) {
      const cfg = getConfig();
      if (!cfg) throw new BridgeError("unavailable");
      reportUsage?.("unknown");
      const response = await postCompletions(cfg, data, true, signal, env);
      const contentType = response.headers.get("content-type") ?? "";
      const collector = new StreamOpCollector("openai-compatible", data, ctx, emit);
      let latestRawUsage: unknown;

      const reportBackendSessionIfNeeded = (responseText: string, rawUsage?: unknown) => {
        if (!shouldReuseBackendSession(data)) return;
        const extracted = extractRawUsageContextTokens(rawUsage);
        const effModel = normalizeModelOverride(data.modelId) ?? cfg.model;
        const contextUsage = computeContextUsage({
          usedTokens: extracted.usedTokens,
          modelContextWindow: extracted.modelContextWindow,
          agentId: "openai-compatible",
          modelId: effModel,
          promptChars: JSON.stringify(data).length,
          responseChars: responseText.length,
          prevUsedTokens: data.backendSession?.usedTokens ?? 0,
        });
        ctx.onBackendSession?.({
          agentId: "openai-compatible",
          sessionId:
            data.backendSession?.agentId === "openai-compatible"
              ? data.backendSession.sessionId
              : `oai-${randomUUID()}`,
          turnCount:
            data.backendSession?.agentId === "openai-compatible"
              ? (data.backendSession.turnCount ?? 1) + 1
              : 1,
          updatedAt: Date.now(),
          contextUsage,
        });
      };

      if (!contentType.includes("text/event-stream")) {
        const body = (await response.json().catch(() => {
          throw new BridgeError("invalid");
        })) as Record<string, unknown>;
        collector.setUsage(body.usage, reportUsage);
        const content = firstChoiceField(body, "message");
        if (!content.trim()) throw new BridgeError("invalid");
        collector.pushText(content);
        reportBackendSessionIfNeeded(content, body.usage);
        collector.finish({ fallbackText: content, signal });
        return;
      }

      if (!response.body) throw new BridgeError("invalid");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const sseParser = new SseLineParser();
      let totalBytes = 0;

      const handleSsePayload = (payload: string, strict: boolean): boolean => {
        if (!payload) return false;
        if (payload === "[DONE]") return true;
        let frame: Record<string, unknown>;
        try {
          frame = JSON.parse(payload) as Record<string, unknown>;
        } catch {
          if (strict) throw new BridgeError("invalid");
          return false;
        }
        if (frame.usage) {
          latestRawUsage = frame.usage;
          collector.setUsage(frame.usage, reportUsage);
        }
        const piece = firstChoiceField(frame, "delta");
        if (!piece) return false;
        collector.pushText(piece);
        return false;
      };

      try {
        outer: while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > 512 * 1024) throw new BridgeError("invalid");
          for (const msg of sseParser.push(decoder.decode(value, { stream: true }))) {
            if (handleSsePayload(msg.data.trim(), true)) break outer;
          }
        }
      } finally {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
      }

      if (signal.aborted) return;
      const trailing = decoder.decode();
      if (trailing) {
        for (const msg of sseParser.push(trailing).concat(sseParser.flush())) {
          handleSsePayload(msg.data.trim(), false);
        }
      }
      reportBackendSessionIfNeeded(collector.text, latestRawUsage);
      collector.finish({ fallbackText: collector.text, signal });
    },
  };
}
