import { randomUUID } from "node:crypto";
import type {
  BackendContextUsage,
  BackendSessionRef,
  Command,
} from "../src/protocol.ts";
import { parseReportedUsageHeader } from "./agentUsage.ts";
import { STATIC_OPENUI_SYSTEM_PREFIX } from "./openuiPrompt.ts";
import { STATIC_STREAM_PREFIX } from "./promptOptimizer.ts";
import { computeContextUsage } from "./sessionContext.ts";

const CJK_CHAR_RE =
  /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]/g;

/**
 * Deterministic bilingual token estimator (~CJK chars * 0.7 + ASCII/other chars / 4).
 * Returns 0 for empty/whitespace-only input.
 */
export function estimateTextTokens(text: string | null | undefined): number {
  if (!text) return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const cjkMatches = trimmed.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkCount = Math.max(0, trimmed.length - cjkCount);
  return Math.max(1, Math.ceil(cjkCount * 0.7 + nonCjkCount / 4));
}

export function collectAttachmentDigestText(
  attachments: Command["attachments"],
): string {
  if (!attachments?.length) return "";
  const parts: string[] = [];
  for (const att of attachments) {
    if (att.name) parts.push(att.name);
    if ("summaryLabel" in att && typeof att.summaryLabel === "string" && att.summaryLabel) {
      parts.push(att.summaryLabel);
    }
    if ("promptDigest" in att && typeof att.promptDigest === "string" && att.promptDigest) {
      parts.push(att.promptDigest);
    }
    if ("textContent" in att && typeof att.textContent === "string" && att.textContent) {
      parts.push(att.textContent);
    }
  }
  return parts.join("\n");
}

export function collectCommandContextText(cmd: Command): string {
  const parts: string[] = [];
  if (cmd.openuiContext) {
    if (cmd.openuiContext.program) parts.push(cmd.openuiContext.program);
    if (cmd.openuiContext.markdown) parts.push(cmd.openuiContext.markdown);
    if (cmd.openuiContext.activeScenario) parts.push(cmd.openuiContext.activeScenario);
    if (cmd.openuiContext.state && Object.keys(cmd.openuiContext.state).length > 0) {
      try {
        parts.push(JSON.stringify(cmd.openuiContext.state));
      } catch {
        /* ignore circular */
      }
    }
  }
  if (cmd.surfaceContext) {
    try {
      parts.push(JSON.stringify(cmd.surfaceContext));
    } catch {
      /* ignore circular */
    }
  }
  return parts.join("\n");
}

export function collectResponseTextFromCommit(
  commitEvent: Record<string, unknown>,
  accumulatedResponseText?: string,
): string {
  const parts: string[] = [];
  if (typeof commitEvent.openuiProgram === "string" && commitEvent.openuiProgram) {
    parts.push(commitEvent.openuiProgram);
  }
  if (typeof commitEvent.markdown === "string" && commitEvent.markdown) {
    parts.push(commitEvent.markdown);
  }
  if (typeof commitEvent.title === "string" && commitEvent.title) {
    parts.push(commitEvent.title);
  }
  if (typeof commitEvent.paNote === "string" && commitEvent.paNote) {
    parts.push(commitEvent.paNote);
  }
  for (const key of ["intent", "pappActions", "initialRows", "paQuestions"] as const) {
    const val = commitEvent[key];
    if (val !== undefined) {
      try {
        parts.push(JSON.stringify(val));
      } catch {
        /* ignore */
      }
    }
  }
  if (accumulatedResponseText?.trim() && parts.length === 0) {
    parts.push(accumulatedResponseText);
  }
  return parts.join("\n");
}

export function estimateTurnContextTokens(opts: {
  cmd: Command;
  systemPrompt?: string;
  responseText?: string;
  reusedSession?: boolean;
  prevUsedTokens?: number;
}): number {
  const promptTokens =
    estimateTextTokens(opts.cmd.text) +
    estimateTextTokens(collectAttachmentDigestText(opts.cmd.attachments));
  const responseTokens = estimateTextTokens(opts.responseText);
  const prev =
    typeof opts.prevUsedTokens === "number" &&
    Number.isFinite(opts.prevUsedTokens) &&
    opts.prevUsedTokens > 0
      ? Math.round(opts.prevUsedTokens)
      : 0;

  if (opts.reusedSession && prev > 0) {
    const stateDelta =
      opts.cmd.openuiContext?.state &&
      Object.keys(opts.cmd.openuiContext.state).length > 0
        ? estimateTextTokens(JSON.stringify(opts.cmd.openuiContext.state))
        : 0;
    const turnDelta = Math.max(1, promptTokens + stateDelta + responseTokens);
    return Math.min(10_000_000, prev + turnDelta);
  }

  const systemTokens = estimateTextTokens(opts.systemPrompt);
  const contextTokens = estimateTextTokens(collectCommandContextText(opts.cmd));
  return Math.min(
    10_000_000,
    Math.max(1, systemTokens + promptTokens + contextTokens + responseTokens),
  );
}

/**
 * Guarantees every `/api/intent/stream` `commit` event carries a valid, non-zero
 * `contextUsage` AND `backendSession` (preserving real provider token counts when
 * reported, and falling back deterministically to the bilingual token estimator
 * when a provider/mock/ACP channel omits raw token counts).
 */
export function ensureStreamCommitContext(opts: {
  cmd: Command;
  agentId: string;
  modelId?: string;
  surfaceId: string;
  capturedBackendSession?: BackendSessionRef;
  reportedUsageHeader?: string;
  commitEvent: Record<string, unknown>;
  accumulatedResponseText?: string;
}): {
  backendSession: BackendSessionRef;
  contextUsage: BackendContextUsage;
} {
  const effectiveAgentId =
    opts.capturedBackendSession?.agentId ||
    opts.agentId.trim() ||
    "codex";
  const effectiveModelId = opts.modelId ?? opts.cmd.modelId;

  // 1. Preserve provider-reported session & valid non-zero contextUsage as-is
  if (
    opts.capturedBackendSession?.contextUsage &&
    opts.capturedBackendSession.contextUsage.usedTokens > 0
  ) {
    return {
      backendSession: opts.capturedBackendSession,
      contextUsage: opts.capturedBackendSession.contextUsage,
    };
  }

  const matchingPrior =
    opts.cmd.backendSession &&
    opts.cmd.backendSession.agentId === effectiveAgentId
      ? opts.cmd.backendSession
      : undefined;
  const reusedSession = Boolean(matchingPrior?.sessionId);
  const prevUsedTokens = matchingPrior?.usedTokens ?? 0;

  // 2. Check reported usage header (e.g. X-Unapp-Usage JSON with real token counts)
  const parsedHeader = parseReportedUsageHeader(opts.reportedUsageHeader);
  let contextUsage: BackendContextUsage;
  if (parsedHeader && parsedHeader.inputTokens + parsedHeader.outputTokens > 0) {
    contextUsage = computeContextUsage({
      usedTokens: parsedHeader.inputTokens + parsedHeader.outputTokens,
      agentId: effectiveAgentId,
      modelId: effectiveModelId,
    });
  } else {
    // 3. Guaranteed deterministic bilingual fallback estimator
    const systemPrompt = opts.cmd.app
      ? STATIC_STREAM_PREFIX
      : STATIC_OPENUI_SYSTEM_PREFIX;
    const responseText = collectResponseTextFromCommit(
      opts.commitEvent,
      opts.accumulatedResponseText,
    );
    const estimatedUsedTokens = estimateTurnContextTokens({
      cmd: opts.cmd,
      systemPrompt,
      responseText,
      reusedSession,
      prevUsedTokens,
    });
    contextUsage = computeContextUsage({
      usedTokens: estimatedUsedTokens,
      forceEstimated: true,
      agentId: effectiveAgentId,
      modelId: effectiveModelId,
    });
  }

  const safeSurfacePrefix =
    opts.surfaceId.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 12) || "canvas";
  const backendSession: BackendSessionRef = opts.capturedBackendSession
    ? {
        ...opts.capturedBackendSession,
        updatedAt: Date.now(),
        contextUsage,
      }
    : {
        agentId: effectiveAgentId,
        sessionId: reusedSession
          ? matchingPrior!.sessionId
          : `meter-${safeSurfacePrefix}-${randomUUID().slice(0, 8)}`,
        turnCount: reusedSession ? (matchingPrior!.turnCount ?? 1) + 1 : 1,
        updatedAt: Date.now(),
        contextUsage,
      };

  return { backendSession, contextUsage };
}
