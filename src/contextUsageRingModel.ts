import type { BackendContextUsage, BackendSessionRef } from "./protocol.ts";

const DEFAULT_WINDOW_TOKENS = 200_000;

export type ContextRingTone = "normal" | "warn" | "high";

export function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m >= 10 ? Math.round(m) : Number(m.toFixed(1))}M`;
  }
  if (n >= 1000) {
    const k = n / 1000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
  }
  return String(Math.round(n));
}

export function ringTone(ratio: number): ContextRingTone {
  if (ratio >= 0.9) return "high";
  if (ratio >= 0.75) return "warn";
  return "normal";
}

export function resolveDefaultContextWindow(
  agentId?: string,
  modelId?: string,
): number {
  const m = (modelId ?? "").toLowerCase();
  const a = (agentId ?? "").toLowerCase();
  if (m.includes("gemini") || a === "antigravity" || a === "gemini") {
    return 1_000_000;
  }
  if (
    m.startsWith("gpt-5") ||
    m.includes("codex") ||
    m.startsWith("o3") ||
    m.startsWith("o4") ||
    a === "codex"
  ) {
    return 272_000;
  }
  if (m.includes("gpt-4.1")) return 1_000_000;
  if (m.includes("gpt-4o") || m.includes("gpt-4-turbo")) return 128_000;
  return DEFAULT_WINDOW_TOKENS;
}

export type ContextRingState = {
  hasSession: boolean;
  hasUsage: boolean;
  usedTokens: number;
  maxTokens: number;
  ratio: number;
  pct: number;
  visualRatio: number;
  tone: ContextRingTone;
  estimated: boolean;
  turnCount: number;
};

export function resolveContextRingState(input: {
  backendSession?: BackendSessionRef;
  contextUsage?: BackendContextUsage;
  agentId?: string;
  modelId?: string;
}): ContextRingState {
  const usage = input.contextUsage ?? input.backendSession?.contextUsage;
  const usedTokens =
    usage && Number.isFinite(usage.usedTokens) && usage.usedTokens > 0
      ? Math.round(usage.usedTokens)
      : 0;
  const maxTokens =
    usage && Number.isFinite(usage.maxTokens) && usage.maxTokens > 0
      ? Math.round(usage.maxTokens)
      : resolveDefaultContextWindow(
          input.agentId ?? input.backendSession?.agentId,
          input.modelId,
        );
  const hasUsage = usedTokens > 0;
  const hasSession = Boolean(input.backendSession?.sessionId) || hasUsage;
  const rawRatio = hasUsage
    ? Number.isFinite(usage?.ratio) && (usage?.ratio ?? 0) > 0
      ? usage!.ratio
      : usedTokens / maxTokens
    : 0;
  const ratio = Math.max(0, Math.min(1, Number.isFinite(rawRatio) ? rawRatio : 0));
  const pct = Math.round(ratio * 100);
  const visualRatio = hasUsage ? Math.max(0.05, ratio) : 0;
  const tone = ringTone(ratio);
  const estimated = Boolean(usage?.estimated);
  const turnCount =
    typeof input.backendSession?.turnCount === "number" &&
    Number.isFinite(input.backendSession.turnCount) &&
    input.backendSession.turnCount > 0
      ? Math.round(input.backendSession.turnCount)
      : 0;

  return {
    hasSession,
    hasUsage,
    usedTokens,
    maxTokens,
    ratio,
    pct,
    visualRatio,
    tone,
    estimated,
    turnCount,
  };
}
