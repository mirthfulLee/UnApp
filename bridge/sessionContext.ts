import type {
  BackendContextUsage,
  BackendSessionRef,
  Command,
} from "../src/protocol.ts";
import { classifyMultiTurnEvolution } from "../src/pappEvolution.ts";
import { getCommandResearch } from "./crossAppResearch.ts";
import { buildOpenUIContinuationPrompt } from "./openuiPrompt.ts";
import { MAX_RESEARCH_DOSSIER_CHARS, summarizeSurfaceOutline } from "./promptOptimizer.ts";

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 200_000;
export const CODEX_CONTEXT_WINDOW_TOKENS = 272_000;
export const GEMINI_CONTEXT_WINDOW_TOKENS = 1_000_000;

const CJK_TOKEN_RE =
  /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]/g;

function estimateBilingualTextTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const cjk = trimmed.match(CJK_TOKEN_RE)?.length ?? 0;
  const nonCjk = Math.max(0, trimmed.length - cjk);
  return Math.max(1, Math.ceil(cjk * 0.7 + nonCjk / 4));
}

export function resolveModelContextWindow(
  agentId?: string,
  modelId?: string,
): number {
  const m = (modelId ?? "").toLowerCase();
  const a = (agentId ?? "").toLowerCase();
  if (m.includes("gemini") || a === "antigravity" || a === "gemini") {
    return GEMINI_CONTEXT_WINDOW_TOKENS;
  }
  if (
    m.startsWith("gpt-5") ||
    m.includes("codex") ||
    m.startsWith("o3") ||
    m.startsWith("o4") ||
    a === "codex"
  ) {
    return CODEX_CONTEXT_WINDOW_TOKENS;
  }
  if (m.includes("claude") || a === "claude" || a === "claude-acp") {
    return 200_000;
  }
  if (m.includes("gpt-4o") || m.includes("gpt-4-turbo") || m.includes("gpt-4.1")) {
    return m.includes("4.1") ? 1_000_000 : 128_000;
  }
  return DEFAULT_CONTEXT_WINDOW_TOKENS;
}

export function extractRawUsageContextTokens(rawUsage: unknown): {
  usedTokens?: number;
  modelContextWindow?: number;
} {
  if (!rawUsage || typeof rawUsage !== "object") return {};
  const r = rawUsage as Record<string, unknown>;

  const modelContextWindow =
    typeof r.modelContextWindow === "number" && r.modelContextWindow > 0
      ? Math.round(r.modelContextWindow)
      : typeof r.contextWindow === "number" && r.contextWindow > 0
        ? Math.round(r.contextWindow)
        : typeof r.max_tokens === "number" && r.max_tokens > 0
          ? Math.round(r.max_tokens)
          : undefined;

  // Prefer explicit current-turn totalTokens (Codex `last.totalTokens`) over cumulative billing totals
  const lastBucket =
    r.last && typeof r.last === "object"
      ? (r.last as Record<string, unknown>)
      : r.tokenUsage &&
          typeof r.tokenUsage === "object" &&
          (r.tokenUsage as Record<string, unknown>).last &&
          typeof (r.tokenUsage as Record<string, unknown>).last === "object"
        ? ((r.tokenUsage as Record<string, unknown>).last as Record<string, unknown>)
        : r;

  if (
    typeof lastBucket.totalTokens === "number" &&
    Number.isFinite(lastBucket.totalTokens) &&
    lastBucket.totalTokens > 0
  ) {
    return {
      usedTokens: Math.round(lastBucket.totalTokens),
      ...(modelContextWindow ? { modelContextWindow } : {}),
    };
  }

  const input =
    typeof lastBucket.inputTokens === "number"
      ? lastBucket.inputTokens
      : typeof lastBucket.input_tokens === "number"
        ? lastBucket.input_tokens
        : typeof lastBucket.prompt_tokens === "number"
          ? lastBucket.prompt_tokens
          : undefined;
  const output =
    typeof lastBucket.outputTokens === "number"
      ? lastBucket.outputTokens
      : typeof lastBucket.output_tokens === "number"
        ? lastBucket.output_tokens
        : typeof lastBucket.completion_tokens === "number"
          ? lastBucket.completion_tokens
          : 0;
  const cacheCreate =
    typeof lastBucket.cache_creation_input_tokens === "number"
      ? lastBucket.cache_creation_input_tokens
      : 0;
  const cacheRead =
    typeof lastBucket.cache_read_input_tokens === "number"
      ? lastBucket.cache_read_input_tokens
      : 0;

  if (input !== undefined && Number.isFinite(input) && input >= 0) {
    // Note: in Codex & OpenAI `input_tokens` / `prompt_tokens` already includes cached tokens,
    // while in Anthropic Claude `input_tokens` excludes `cache_creation_input_tokens` & `cache_read_input_tokens`.
    const sum = Math.round(input + cacheCreate + cacheRead + Math.max(0, output));
    if (sum > 0) {
      return {
        usedTokens: sum,
        ...(modelContextWindow ? { modelContextWindow } : {}),
      };
    }
  }

  return modelContextWindow ? { modelContextWindow } : {};
}

export function computeContextUsage(opts: {
  usedTokens?: number;
  forceEstimated?: boolean;
  modelContextWindow?: number;
  agentId?: string;
  modelId?: string;
  promptChars?: number;
  responseChars?: number;
  promptText?: string;
  responseText?: string;
  prevUsedTokens?: number;
}): BackendContextUsage {
  const maxTokens = Math.max(
    1024,
    Math.min(
      10_000_000,
      Math.round(
        opts.modelContextWindow && opts.modelContextWindow > 0
          ? opts.modelContextWindow
          : resolveModelContextWindow(opts.agentId, opts.modelId),
      ),
    ),
  );

  let usedTokens: number;
  let estimated = Boolean(opts.forceEstimated);
  if (
    typeof opts.usedTokens === "number" &&
    Number.isFinite(opts.usedTokens) &&
    opts.usedTokens > 0
  ) {
    usedTokens = Math.min(10_000_000, Math.round(opts.usedTokens));
  } else {
    estimated = true;
    const prev =
      typeof opts.prevUsedTokens === "number" &&
      Number.isFinite(opts.prevUsedTokens) &&
      opts.prevUsedTokens > 0
        ? Math.round(opts.prevUsedTokens)
        : 0;
    const deltaTokens =
      opts.promptText !== undefined || opts.responseText !== undefined
        ? Math.max(
            1,
            estimateBilingualTextTokens(opts.promptText ?? "") +
              estimateBilingualTextTokens(opts.responseText ?? ""),
          )
        : Math.max(
            1,
            Math.ceil(
              (Math.max(0, opts.promptChars ?? 0) +
                Math.max(0, opts.responseChars ?? 0)) /
                3.5,
            ),
          );
    usedTokens = Math.min(10_000_000, prev + deltaTokens);
  }

  const ratio = Math.max(0, Math.min(1, Number((usedTokens / maxTokens).toFixed(4))));
  return {
    usedTokens,
    maxTokens,
    ratio,
    ...(estimated ? { estimated: true } : {}),
  };
}

export function shouldReuseBackendSession(data: unknown): data is Command {
  if (!data || typeof data !== "object") return false;
  const rec = data as Partial<Command>;
  return (
    typeof rec.text === "string" &&
    typeof rec.today === "string" &&
    (Boolean(rec.pappId) || Boolean(rec.backendSession?.sessionId))
  );
}

/**
 * Compact multi-turn continuation prompt for an already-warm/resumed native
 * backend session (Codex thread, ACP session, Claude `--resume`).
 * Omits the large static system prefix because the backend thread already has it.
 */
export function buildContinuationPrompt(
  data: Command,
  opts: { mode: "stream" | "intent" },
): string {
  if (opts.mode === "stream" && !data.app) {
    return buildOpenUIContinuationPrompt(data);
  }
  const evolution =
    data.surfaceContext || data.app
      ? classifyMultiTurnEvolution(data.text, data.surfaceContext)
      : undefined;
  const attachedResearch = getCommandResearch(data)?.dossierText;

  const payload: Record<string, unknown> = {
    followUp: true,
    lang: data.lang,
    today: data.today,
    text: data.text,
  };
  if (data.viewport) payload.viewport = data.viewport;
  if (data.attachments?.length) payload.attachments = data.attachments;
  if (data.surfaceContext || data.app) {
    const outline = summarizeSurfaceOutline(data.surfaceContext, data.app);
    if (outline) payload.surfaceContext = outline;
  }
  if (evolution?.mode === "morph") {
    payload.evolutionMode = "morph";
    if (evolution.suggestedArchetype) {
      payload.suggestedArchetype = evolution.suggestedArchetype;
    }
    if (evolution.suggestedLayout) {
      payload.suggestedLayout = evolution.suggestedLayout;
    }
  }
  if (attachedResearch?.trim()) {
    const trimmed = attachedResearch.trim();
    payload.researchDossier =
      trimmed.length <= MAX_RESEARCH_DOSSIER_CHARS
        ? trimmed
        : trimmed.slice(0, MAX_RESEARCH_DOSSIER_CHARS - 1) + "…";
  }

  const reminder =
    opts.mode === "stream"
      ? 'Continue this PApp read-only (no tools/writes). Reply with NDJSON UI ops, or {"intent": {"action": "answer", "title": "...", "answer": "...", "basis": "solo", "evidence": "", "reason": "", "skills": []}} (or clear Markdown answer). Never return schedule/list clarify errors for follow-up questions.'
      : 'Continue this PApp read-only (no tools/writes). Return valid JSON matching the schema (use action="answer" for Q&A follow-ups, patch for UI tweaks, archetype/design for structural morph). Never return schedule/list clarify errors for follow-up questions.';

  return `${reminder}\n${JSON.stringify(payload)}`;
}

const inferResultSessionMap = new WeakMap<object, BackendSessionRef>();

export function attachResultBackendSession(
  resultObj: unknown,
  session: BackendSessionRef | undefined,
): void {
  if (resultObj && typeof resultObj === "object" && session) {
    inferResultSessionMap.set(resultObj, session);
  }
}

export function getResultBackendSession(
  resultObj: unknown,
): BackendSessionRef | undefined {
  if (!resultObj || typeof resultObj !== "object") return undefined;
  return inferResultSessionMap.get(resultObj);
}
