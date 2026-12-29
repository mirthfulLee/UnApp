import { z } from "zod/v4";

export const activityStepKinds = [
  "plan",
  "research",
  "file",
  "tool",
  "reasoning",
  "action",
  "computer_use",
  "synthesis",
] as const;
export type ActivityStepKind = (typeof activityStepKinds)[number];

export const activityStepStatuses = [
  "running",
  "done",
  "waiting_approval",
  "takeover",
  "paused",
  "error",
] as const;
export type ActivityStepStatus = (typeof activityStepStatuses)[number];

export const activityStepSchema = z.strictObject({
  id: z.string().trim().min(1).max(80),
  kind: z.enum(activityStepKinds),
  title: z.string().trim().min(1).max(160),
  status: z.enum(activityStepStatuses),
  detail: z.string().max(320).optional(),
  chips: z.array(z.string().trim().min(1).max(48)).max(4).optional(),
  startedAt: z.number().nonnegative(),
  finishedAt: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
});
export type ActivityStep = z.infer<typeof activityStepSchema>;

export const computerUseBoundsSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative(),
});
export type ComputerUseRect = z.infer<typeof computerUseBoundsSchema>;

export const computerUseTargetElementSchema = z.strictObject({
  index: z.number().int().nonnegative().max(1000).optional(),
  role: z.string().max(80).optional(),
  label: z.string().trim().min(1).max(160),
  actionLabel: z.string().max(48).optional(),
  bounds: computerUseBoundsSchema.optional(),
});
export type ComputerUseTargetElement = z.infer<
  typeof computerUseTargetElementSchema
>;

export const computerUseRecentActionSchema = z.strictObject({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(160),
  detail: z.string().max(260).optional(),
  verification: z.string().max(48).optional(),
  status: z.enum(["running", "done", "waiting_approval", "error"]),
  at: z.number().nonnegative(),
});
export type ComputerUseRecentAction = z.infer<
  typeof computerUseRecentActionSchema
>;

export const computerUseLiveStatuses = [
  "active",
  "waiting_approval",
  "takeover",
  "paused",
  "completed",
  "stopped",
  "error",
] as const;
export type ComputerUseLiveStatus = (typeof computerUseLiveStatuses)[number];

export const computerUseVerificationValues = [
  "verified",
  "unverified_noop",
  "unverified_mismatch",
  "unverified_synthetic",
] as const;
export type ComputerUseVerification =
  (typeof computerUseVerificationValues)[number];

export const computerUseLiveSnapshotSchema = z.strictObject({
  sessionId: z.string().trim().min(1).max(80),
  taskId: z.string().trim().min(1).max(80).optional(),
  appName: z.string().trim().min(1).max(120),
  windowTitle: z.string().max(200).optional(),
  windowBounds: computerUseBoundsSchema.optional(),
  status: z.enum(computerUseLiveStatuses),
  frameUrl: z.string().max(240).optional(),
  frameWidth: z.number().positive().max(16384).optional(),
  frameHeight: z.number().positive().max(16384).optional(),
  targetElement: computerUseTargetElementSchema.optional(),
  verification: z.enum(computerUseVerificationValues).optional(),
  recentActions: z.array(computerUseRecentActionSchema).max(24),
  pendingProposalId: z.string().max(96).optional(),
});
export type ComputerUseLiveSnapshot = z.infer<
  typeof computerUseLiveSnapshotSchema
>;

export type ExecutionTraceComputerUseSummary = {
  appName: string;
  windowTitle?: string;
  status: ComputerUseLiveStatus;
  actionCount: number;
  verifiedCount: number;
  recentActions: ComputerUseRecentAction[];
};

export type TaskExecutionTrace = {
  steps: ActivityStep[];
  totalDurationMs: number;
  completedAt: number;
  computerUseSummary?: ExecutionTraceComputerUseSummary;
};

export type HighlightOverlayBox = {
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
};

const INTERNAL_TOKEN_PATTERNS: readonly RegExp[] = [
  /<!--\s*unapp-meta[\s\S]*?-->/gi,
  /<!--\s*unapp-meta[^\n]*/gi,
  /\broot\s*=\s*Canvas\s*\([\s\S]*$/gi,
  /```(?:json|ndjson|openui|ts|js|sh|bash)?[\s\S]*?```/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|glpat|xox[baprs])-[A-Za-z0-9_-]{8,}/gi,
  /\bghp_[A-Za-z0-9]{10,}/gi,
  /\bAIza[0-9A-Za-z_-]{16,}/g,
  /\/api\/computer-use\/screenshots\/[^\s"'<>|;,)}\]]+/gi,
];

function looksLikeRawJsonBlob(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  if (
    (t.startsWith("{") && t.endsWith("}")) ||
    (t.startsWith("[") && t.endsWith("]"))
  ) {
    return true;
  }
  // Detect JSON key/value dumps like `"type": "canvas", "props": {`
  const jsonKeyCount = (t.match(/"[a-zA-Z0-9_-]+"\s*:/g) ?? []).length;
  if (jsonKeyCount >= 2) return true;
  return false;
}

/**
 * Sanitizes raw model thought deltas, tool outputs, or step descriptions into
 * concise, safe, human-readable 1-line text with zero JSON dumps, zero internal
 * UnApp prompt markers, and zero secrets.
 */
export function sanitizeActivityText(
  raw: unknown,
  maxLen = 180,
): string {
  if (typeof raw !== "string") return "";
  let text = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .trim();
  if (!text) return "";

  for (const re of INTERNAL_TOKEN_PATTERNS) {
    text = text.replace(re, " ");
  }

  // Strip inline JSON objects / arrays embedded in prose
  text = text.replace(/\{[^{}]{12,}\}/g, " ");
  text = text.replace(/\[[^\[\]]{24,}\]/g, " ");
  // Strip markdown heading/emphasis clutter
  text = text.replace(/^#{1,6}\s+/, "").replace(/\*\*/g, "").replace(/`+/g, "");
  text = text.replace(/\s+/g, " ").trim();

  if (!text || looksLikeRawJsonBlob(text)) return "";
  if (text.length <= maxLen) return text;
  return text.slice(0, Math.max(1, maxLen - 1)).trimEnd() + "…";
}

export function sanitizeActivityChips(
  raw: readonly string[] | undefined,
  maxCount = 4,
): string[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = sanitizeActivityText(item, 44);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxCount) break;
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizeActivityStep(step: ActivityStep): ActivityStep {
  const title = sanitizeActivityText(step.title, 140) || "Working…";
  const detail = step.detail ? sanitizeActivityText(step.detail, 260) : undefined;
  const chips = sanitizeActivityChips(step.chips, 4);
  return {
    id: step.id.trim().slice(0, 80) || "step",
    kind: step.kind,
    title,
    status: step.status,
    ...(detail ? { detail } : {}),
    ...(chips ? { chips } : {}),
    startedAt: Number.isFinite(step.startedAt) ? step.startedAt : Date.now(),
    ...(step.finishedAt !== undefined ? { finishedAt: step.finishedAt } : {}),
    ...(step.durationMs !== undefined
      ? { durationMs: Math.max(0, Math.round(step.durationMs)) }
      : {}),
  };
}

export function upsertActivityStep(
  existing: readonly ActivityStep[],
  incoming: ActivityStep,
  maxSteps = 32,
): ActivityStep[] {
  const clean = sanitizeActivityStep(incoming);
  const idx = existing.findIndex((s) => s.id === clean.id);
  const next = existing.slice();
  if (idx >= 0) {
    const prev = next[idx];
    const startedAt = prev.startedAt || clean.startedAt;
    const isTerminal = clean.status === "done" || clean.status === "error";
    const finishedAt =
      clean.finishedAt ?? (isTerminal ? Date.now() : prev.finishedAt);
    const durationMs =
      clean.durationMs ??
      (isTerminal && finishedAt !== undefined
        ? Math.max(0, finishedAt - startedAt)
        : prev.durationMs);
    next[idx] = {
      ...prev,
      ...clean,
      startedAt,
      ...(clean.detail === undefined && prev.detail ? { detail: prev.detail } : {}),
      ...(clean.chips === undefined && prev.chips ? { chips: prev.chips } : {}),
      ...(finishedAt !== undefined ? { finishedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    };
  } else {
    next.push(clean);
  }
  return next.length > maxSteps ? next.slice(next.length - maxSteps) : next;
}

const TRIVIAL_BOILERPLATE_IDS = new Set([
  "understand",
  "queue",
  "heartbeat",
  "retry",
]);

const SUBSTANTIVE_KINDS = new Set<ActivityStepKind>([
  "research",
  "file",
  "tool",
  "action",
  "computer_use",
]);

/**
 * Counts meaningful execution steps for the Minimum-Sufficient persistence rule:
 * - External research, local file ops, tool calls, host actions, and Computer Use
 *   always count as meaningful.
 * - Boilerplate wrapper stages ("understand", "queue", generic "synthesize" with
 *   no detail/chips on a pure single-step Q&A) do NOT inflate the count.
 */
export function countMeaningfulActivitySteps(
  steps: readonly ActivityStep[],
): number {
  let substantiveCount = 0;
  let richMetaCount = 0;
  let hasSynthesisStep = false;

  for (const s of steps) {
    if (SUBSTANTIVE_KINDS.has(s.kind)) {
      substantiveCount += 1;
      continue;
    }
    if (s.status === "waiting_approval" || s.status === "takeover") {
      substantiveCount += 1;
      continue;
    }
    if (TRIVIAL_BOILERPLATE_IDS.has(s.id) && !s.detail && !s.chips?.length) {
      continue;
    }
    if (s.kind === "synthesis") {
      hasSynthesisStep = true;
      if (s.chips?.length || s.detail) richMetaCount += 1;
      continue;
    }
    if (s.kind === "reasoning" && (s.detail || s.chips?.length)) {
      richMetaCount += 1;
      continue;
    }
    if (s.kind === "plan" && (s.detail || s.chips?.length)) {
      richMetaCount += 1;
    }
  }

  // If real multi-phase work ran (e.g. research + synthesis), include the synthesis phase
  if (substantiveCount > 0 && hasSynthesisStep && richMetaCount === 0) {
    return substantiveCount + 1;
  }
  return substantiveCount + richMetaCount;
}

/**
 * Minimum-Sufficient Rule:
 * - Fast, single-step pure answers (meaningfulSteps <= 1 and no Computer Use / approval)
 *   collapse away cleanly on commit so simple Q&A stays pure and minimal.
 * - Multi-step tasks (>= 2 meaningful steps) OR any Computer Use / approval / takeover step
 *   persist a compact ExecutionTrace onto the CanvasTask.
 */
export function shouldPersistExecutionTrace(
  steps: readonly ActivityStep[],
  computerUse?: ComputerUseLiveSnapshot | null,
): boolean {
  if (computerUse) return true;
  if (
    steps.some(
      (s) =>
        s.kind === "computer_use" ||
        s.status === "waiting_approval" ||
        s.status === "takeover",
    )
  ) {
    return true;
  }
  return countMeaningfulActivitySteps(steps) >= 2;
}

/**
 * Builds a compact, bounded, privacy-safe `TaskExecutionTrace` suitable for
 * Schema v3 SQLite persistence (no ephemeral screenshot URLs, no raw tokens).
 */
export function buildBoundedExecutionTrace(input: {
  steps: readonly ActivityStep[];
  computerUse?: ComputerUseLiveSnapshot | null;
  startedAt?: number;
  completedAt?: number;
}): TaskExecutionTrace {
  const completedAt = input.completedAt ?? Date.now();
  const normalizedSteps = input.steps
    .filter((s) => !(TRIVIAL_BOILERPLATE_IDS.has(s.id) && !s.detail && !s.chips?.length))
    .slice(-24)
    .map((s) => {
      const clean = sanitizeActivityStep(s);
      const finalStatus: ActivityStepStatus =
        clean.status === "running" ? "done" : clean.status;
      const finishedAt =
        clean.finishedAt ?? (finalStatus === "done" ? completedAt : undefined);
      const durationMs =
        clean.durationMs ??
        (finishedAt !== undefined
          ? Math.max(0, finishedAt - clean.startedAt)
          : undefined);
      return {
        ...clean,
        status: finalStatus,
        ...(finishedAt !== undefined ? { finishedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
    });

  const earliestStart =
    input.startedAt ??
    normalizedSteps.reduce(
      (min, s) => (s.startedAt < min ? s.startedAt : min),
      completedAt,
    );
  const totalDurationMs = Math.max(0, Math.round(completedAt - earliestStart));

  let computerUseSummary: ExecutionTraceComputerUseSummary | undefined;
  if (input.computerUse) {
    const cu = input.computerUse;
    const recentActions = cu.recentActions.slice(-16).map((a) => ({
      id: a.id.slice(0, 80),
      label: sanitizeActivityText(a.label, 140) || "Desktop action",
      ...(a.detail ? { detail: sanitizeActivityText(a.detail, 220) } : {}),
      ...(a.verification ? { verification: a.verification.slice(0, 48) } : {}),
      status: a.status === "running" ? ("done" as const) : a.status,
      at: a.at,
    }));
    const verifiedCount = recentActions.filter(
      (a) => a.verification === "verified",
    ).length;
    computerUseSummary = {
      appName: sanitizeActivityText(cu.appName, 80) || "Desktop",
      ...(cu.windowTitle
        ? { windowTitle: sanitizeActivityText(cu.windowTitle, 140) }
        : {}),
      status: cu.status === "active" ? "completed" : cu.status,
      actionCount: recentActions.length,
      verifiedCount,
      recentActions,
    };
  }

  return {
    steps: normalizedSteps,
    totalDurationMs,
    completedAt,
    ...(computerUseSummary ? { computerUseSummary } : {}),
  };
}

/**
 * Computes clamped percentage coordinates (`0..100`) for drawing a visual highlight
 * bounding box over the Computer Use window preview image.
 * Supports:
 * - Normalized `0..1` coordinates
 * - Window-relative pixel/point coordinates (`0..windowWidth`, `0..windowHeight`)
 * - Screen-absolute Accessibility coordinates (automatically translated by `windowBounds.x/y`)
 * - Retina / HiDPI frame scaling (normalizing against `windowBounds` points keeps % exact!)
 */
export function computeHighlightOverlayBox(input: {
  targetBounds?: ComputerUseRect;
  windowBounds?: ComputerUseRect;
  frameWidth?: number;
  frameHeight?: number;
  coordinateSpace?: "auto" | "normalized" | "window" | "screen";
}): HighlightOverlayBox | null {
  const tb = input.targetBounds;
  if (!tb) return null;
  if (
    !Number.isFinite(tb.x) ||
    !Number.isFinite(tb.y) ||
    !Number.isFinite(tb.width) ||
    !Number.isFinite(tb.height) ||
    tb.width <= 0 ||
    tb.height <= 0
  ) {
    return null;
  }

  const mode = input.coordinateSpace ?? "auto";
  const looksNormalized =
    mode === "normalized" ||
    (mode === "auto" &&
      tb.x >= 0 &&
      tb.y >= 0 &&
      tb.width > 0 &&
      tb.height > 0 &&
      tb.width <= 1 &&
      tb.height <= 1 &&
      tb.x + tb.width <= 1.01 &&
      tb.y + tb.height <= 1.01);

  let rawLeftPct: number;
  let rawTopPct: number;
  let rawWidthPct: number;
  let rawHeightPct: number;

  if (looksNormalized) {
    rawLeftPct = tb.x * 100;
    rawTopPct = tb.y * 100;
    rawWidthPct = tb.width * 100;
    rawHeightPct = tb.height * 100;
  } else {
    const wb = input.windowBounds;
    const refW =
      wb && wb.width > 0
        ? wb.width
        : input.frameWidth && input.frameWidth > 0
          ? input.frameWidth
          : 0;
    const refH =
      wb && wb.height > 0
        ? wb.height
        : input.frameHeight && input.frameHeight > 0
          ? input.frameHeight
          : 0;
    if (refW <= 0 || refH <= 0) return null;

    let relX = tb.x;
    let relY = tb.y;
    if (wb && wb.width > 0 && wb.height > 0) {
      const hasOriginOffset = wb.x !== 0 || wb.y !== 0;
      const isScreenCoords =
        mode === "screen" ||
        (mode === "auto" &&
          hasOriginOffset &&
          tb.x >= wb.x - 4 &&
          tb.y >= wb.y - 4 &&
          tb.x < wb.x + wb.width + 24 &&
          tb.y < wb.y + wb.height + 24);
      if (isScreenCoords) {
        relX = tb.x - wb.x;
        relY = tb.y - wb.y;
      }
    }

    rawLeftPct = (relX / refW) * 100;
    rawTopPct = (relY / refH) * 100;
    rawWidthPct = (tb.width / refW) * 100;
    rawHeightPct = (tb.height / refH) * 100;
  }

  const clamp = (v: number, min: number, max: number) =>
    Math.min(max, Math.max(min, v));
  const round2 = (v: number) => Math.round(v * 100) / 100;

  const leftPct = clamp(rawLeftPct, 0, 96);
  const topPct = clamp(rawTopPct, 0, 96);
  const widthPct = clamp(rawWidthPct, 2, 100 - leftPct);
  const heightPct = clamp(rawHeightPct, 2, 100 - topPct);

  return {
    leftPct: round2(leftPct),
    topPct: round2(topPct),
    widthPct: round2(widthPct),
    heightPct: round2(heightPct),
  };
}

export function formatElapsedClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatStepDuration(ms?: number): string | undefined {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return undefined;
  if (ms < 1000) return `${Math.max(100, Math.round(ms / 100) * 100)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

export type SidebarMicroStatus = {
  tone: "running" | "approval" | "takeover" | "paused";
  text: string;
};

/**
 * Computes the compact single-line micro-progress subtitle shown beneath active,
 * paused, takeover, or approval-gated task rows in the left sidebar.
 * Returns `null` when idle & completed with no pending action so the sidebar stays clean.
 */
export function deriveSidebarTaskMicroStatus(input: {
  lang: "en" | "zh";
  isRunning: boolean;
  pendingApprovalCount?: number;
  runStatus?: string;
  activitySteps?: readonly ActivityStep[];
  computerUse?: ComputerUseLiveSnapshot | null;
  cuSession?: {
    appName: string;
    status: string;
    lastAction?: string;
  } | null;
  streamProgress?: string;
  startedAt?: number;
  now?: number;
}): SidebarMicroStatus | null {
  const zh = input.lang === "zh";
  const now = input.now ?? Date.now();
  const elapsedLabel =
    typeof input.startedAt === "number" && input.startedAt > 0
      ? ` (${formatElapsedClock(Math.max(0, now - input.startedAt))})`
      : "";

  const cuStatus = input.computerUse?.status ?? input.cuSession?.status;
  const cuApp = input.computerUse?.appName ?? input.cuSession?.appName;

  if (
    (input.pendingApprovalCount ?? 0) > 0 ||
    input.runStatus === "waiting_approval" ||
    cuStatus === "waiting_approval"
  ) {
    return {
      tone: "approval",
      text: zh ? "等待你确认关键动作" : "Waiting for your confirmation",
    };
  }

  if (cuStatus === "takeover") {
    return {
      tone: "takeover",
      text: zh
        ? "人工接管中 · 处理后可交回继续"
        : "Taken over · Ready to resume",
    };
  }

  if (cuStatus === "paused" || input.runStatus === "paused") {
    return {
      tone: "paused",
      text: zh ? "已暂停 · 可随时继续" : "Paused · Ready to resume",
    };
  }

  if (cuStatus === "active" && cuApp) {
    const activeAction =
      input.computerUse?.targetElement?.actionLabel &&
      input.computerUse?.targetElement?.label
        ? `${input.computerUse.targetElement.actionLabel} ${input.computerUse.targetElement.label}`
        : input.computerUse?.recentActions.at(-1)?.label ??
          input.cuSession?.lastAction;
    const cleanAct = activeAction ? sanitizeActivityText(activeAction, 28) : "";
    const base = zh
      ? cleanAct
        ? `正在操作 ${cuApp} · ${cleanAct}`
        : `正在操作 ${cuApp}`
      : cleanAct
        ? `Operating ${cuApp} · ${cleanAct}`
        : `Operating ${cuApp}`;
    return {
      tone: "running",
      text: `${base}${elapsedLabel}`,
    };
  }

  if (!input.isRunning && input.runStatus !== "running") {
    return null;
  }

  const steps = input.activitySteps ?? [];
  const runningStep = [...steps].reverse().find((s) => s.status === "running");
  const lastDoneWithChip = [...steps]
    .reverse()
    .find((s) => s.status === "done" && s.chips && s.chips.length > 0);
  const currentLabel =
    sanitizeActivityText(
      runningStep?.title ||
        steps.at(-1)?.title ||
        input.streamProgress ||
        (zh ? "正在处理任务" : "Working on task"),
      32,
    ) || (zh ? "正在处理任务" : "Working on task");

  if (lastDoneWithChip?.chips?.[0] && runningStep && runningStep.id !== lastDoneWithChip.id) {
    const chip = sanitizeActivityText(lastDoneWithChip.chips[0], 20);
    if (chip) {
      return {
        tone: "running",
        text: `${chip} · ${currentLabel}${elapsedLabel}`,
      };
    }
  }

  return {
    tone: "running",
    text: `${currentLabel}${elapsedLabel}`,
  };
}
