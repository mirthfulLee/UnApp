import { classifyMultiTurnEvolution } from "../../src/pappEvolution.ts";
import {
  BridgeError,
  PAPP_ACTUATE_RULES,
  PAPP_CURATE_RULES,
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

const STREAM_SYSTEM_PROMPT = STATIC_STREAM_PREFIX;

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
      ? buildPrefixStablePrompt({
          mode: "stream",
          data,
          staticPrefixOverride: STREAM_SYSTEM_PROMPT,
          env,
        })
      : null;
  const systemContent = pappReq
    ? pappReq.pappTask === "curate"
      ? PAPP_CURATE_RULES
      : PAPP_ACTUATE_RULES
    : optimized
      ? optimized.staticPrefix
      : STREAM_SYSTEM_PROMPT;
  const userContent = optimized ? optimized.dynamicSuffix : JSON.stringify(data);
  const response = await fetch(completionsUrl(cfg.apiBase), {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model: reqModel ?? cfg.model,
      ...(reqEffort ? { reasoning_effort: reqEffort } : {}),
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      messages: [
        { role: "system", content: systemContent },
        { role: "user", content: userContent },
      ],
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
          return validatePAppBridgeOutput(data, JSON.parse(cleaned));
        } catch {
          throw new BridgeError("invalid");
        }
      }
      try {
        return { intent: parsePureIntent(JSON.parse(cleaned)) };
      } catch {
        const session = createStreamSession({
          runId: "sync",
          surfaceId: "00000000-0000-4000-8000-000000000001",
          baseRevision: 0,
          lang: "lang" in data && data.lang === "zh" ? "zh" : "en",
        });
        let seq = 1;
        applyStreamEvent(session, {
          type: "start",
          runId: session.runId,
          surfaceId: session.surfaceId,
          baseRevision: 0,
          seq,
        });
        for (const rawLine of cleaned.split("\n")) {
          const line = rawLine.trim();
          if (!line || line.startsWith("```")) continue;
          const obj = JSON.parse(line);
          const op = validateStreamOp(
            obj && typeof obj === "object" && obj.type === "op" ? obj.op : obj,
          );
          if (
            !applyStreamEvent(session, {
              type: "op",
              runId: session.runId,
              surfaceId: session.surfaceId,
              baseRevision: 0,
              seq: ++seq,
              op,
            }).accepted
          ) {
            throw new BridgeError("invalid");
          }
        }
        return {
          intent: { action: "design", spec: finalizeStreamSpec(session).spec },
        };
      }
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
      let measuredUsage: string | undefined;
      let seq = 0;
      let started = false;
      let emittedOps = 0;
      const envBase = () => ({
        runId: ctx.runId,
        surfaceId: ctx.surfaceId,
        baseRevision: ctx.baseRevision,
        seq: ++seq,
      });
      const isMorph =
        Boolean(data.app) &&
        classifyMultiTurnEvolution(data.text, data.surfaceContext).mode === "morph";
      const isPatchMode = Boolean(data.app) && !isMorph;
      const validatorSession = createStreamSession({
        runId: ctx.runId,
        surfaceId: ctx.surfaceId,
        baseRevision: ctx.baseRevision,
        lang: ctx.lang,
        mode: isPatchMode ? "patch" : "create",
        initialSpec: isPatchMode ? data.app : undefined,
      });

      const ensureStarted = () => {
        if (started) return;
        started = true;
        const startEv = streamEventSchema.parse({
          type: "start",
          ...envBase(),
          mode: isPatchMode ? "patch" : "create",
          provider: "openai-compatible",
        });
        if (!applyStreamEvent(validatorSession, startEv).accepted)
          throw new BridgeError("invalid");
        emit(startEv);
      };

      const processCandidateLine = (rawLine: string): boolean => {
        const line = rawLine.trim();
        if (!line || line.startsWith("```")) return false;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          return false;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
        const rec = parsed as Record<string, unknown>;
        if ("intent" in rec && !("op" in rec)) return false;
        const rawOp = rec.type === "op" && "op" in rec ? rec.op : rec;
        if (
          !rawOp ||
          typeof rawOp !== "object" ||
          !("op" in (rawOp as Record<string, unknown>))
        )
          return false;
        let checkedOp;
        try {
          checkedOp = validateStreamOp(rawOp);
        } catch {
          throw new BridgeError("invalid");
        }
        ensureStarted();
        const opEv = streamEventSchema.parse({
          type: "op",
          ...envBase(),
          op: checkedOp,
        });
        if (!applyStreamEvent(validatorSession, opEv).accepted)
          throw new BridgeError("invalid");
        emittedOps++;
        emit(opEv);
        return true;
      };

      const finishOrFallback = (fallbackText: string) => {
        if (emittedOps > 0) {
          const commitEv: StreamEvent = streamEventSchema.parse({
            type: "commit",
            ...envBase(),
            ...(measuredUsage ? { usage: measuredUsage } : {}),
          });
          if (!applyStreamEvent(validatorSession, commitEv).accepted)
            throw new BridgeError("invalid");
          emit(commitEv);
          return;
        }
        const cleaned = stripCodeFences(fallbackText);
        if (!cleaned) throw new BridgeError("invalid");
        let intent;
        try {
          intent = parsePureIntent(JSON.parse(cleaned));
        } catch {
          throw new BridgeError("invalid");
        }
        for (const ev of intentToStreamEvents(
          intent,
          ctx,
          "openai-compatible",
          measuredUsage,
        )) {
          if (signal.aborted) return;
          emit(ev);
        }
      };

      if (!contentType.includes("text/event-stream")) {
        const body = (await response.json().catch(() => {
          throw new BridgeError("invalid");
        })) as Record<string, unknown>;
        measuredUsage = normalizeUsage(body.usage);
        if (measuredUsage) reportUsage?.(measuredUsage);
        const content = firstChoiceField(body, "message");
        if (!content.trim()) throw new BridgeError("invalid");
        const cleaned = stripCodeFences(content);
        for (const line of cleaned.split("\n")) {
          if (signal.aborted) return;
          processCandidateLine(line);
        }
        finishOrFallback(cleaned);
        return;
      }

      if (!response.body) throw new BridgeError("invalid");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const sseParser = new SseLineParser();
      let lineBuffer = "";
      let fullText = "";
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
        const u = normalizeUsage(frame.usage);
        if (u) {
          measuredUsage = u;
          reportUsage?.(u);
        }
        const piece = firstChoiceField(frame, "delta");
        if (!piece) return false;
        fullText += piece;
        lineBuffer += piece;
        for (
          let nl = lineBuffer.indexOf("\n");
          nl !== -1;
          nl = lineBuffer.indexOf("\n")
        ) {
          const completeLine = lineBuffer.slice(0, nl);
          lineBuffer = lineBuffer.slice(nl + 1);
          processCandidateLine(completeLine);
        }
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
      if (lineBuffer.trim()) processCandidateLine(lineBuffer);
      finishOrFallback(fullText);
    },
  };
}
