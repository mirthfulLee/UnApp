import {
  upsertActivityStep,
  type ActivityStep,
  type ActivityStepKind,
} from "./liveActivity.ts";
import {
  detectOpenUIEvolutionMode,
  stripOpenUIModeDirective,
} from "./openui/modeDirective.ts";

/**
 * Sequential phase kinds that represent mutually exclusive progression phases.
 * When a new step starts running, any earlier still-running step of one of these
 * kinds has logically completed and must transition to `"done"` with a frozen duration
 * so multiple phase spinners never spin simultaneously.
 */
const SEQUENTIAL_PHASE_KINDS = new Set<ActivityStepKind>([
  "plan",
  "reasoning",
  "synthesis",
]);

function freezeStepAsDone(step: ActivityStep, finishedAt: number): ActivityStep {
  const safeFinishedAt = Math.max(step.startedAt, finishedAt);
  const durationMs =
    step.durationMs !== undefined
      ? step.durationMs
      : Math.max(0, Math.round(safeFinishedAt - step.startedAt));
  return {
    ...step,
    status: "done",
    finishedAt: step.finishedAt ?? safeFinishedAt,
    durationMs,
  };
}

/**
 * Reduces an incoming `activity_step` into the live step list while ensuring
 * sequential phase/reasoning/synthesis steps auto-complete previous still-running
 * phase steps and freeze their elapsed duration.
 *
 * Parallel tool/research/file/action/computer_use steps are still allowed to run
 * concurrently with each other, while superseding any earlier `"plan"` / `"reasoning"`
 * / `"synthesis"` spinner.
 */
export function reduceSequentialActivityStep(
  existing: readonly ActivityStep[],
  incoming: ActivityStep,
  maxSteps = 32,
): ActivityStep[] {
  const isNewStep = !existing.some((s) => s.id === incoming.id);
  const transitionAt = Number.isFinite(incoming.startedAt)
    ? incoming.startedAt
    : Date.now();

  let prepared: readonly ActivityStep[] = existing;
  if (isNewStep) {
    const incomingStartsPhase = incoming.status === "running";
    prepared = existing.map((prev) => {
      if (prev.status !== "running") return prev;
      if (incomingStartsPhase && SEQUENTIAL_PHASE_KINDS.has(prev.kind)) {
        return freezeStepAsDone(prev, transitionAt);
      }
      if (!incomingStartsPhase && prev.kind === "plan") {
        return freezeStepAsDone(prev, transitionAt);
      }
      return prev;
    });
  }

  return upsertActivityStep(prepared, incoming, maxSteps);
}

/**
 * Normalizes an ordered list of activity steps (e.g. rehydrated from a server
 * snapshot) so earlier sequential phase steps never remain stuck in `"running"`
 * behind a later step.
 */
export function normalizeLiveActivitySteps(
  steps: readonly ActivityStep[],
): ActivityStep[] {
  if (steps.length <= 1) return [...steps];
  let acc: ActivityStep[] = [];
  for (const step of steps) {
    acc = reduceSequentialActivityStep(acc, step, Math.max(32, steps.length));
  }
  return acc;
}

export type SentRequestDisclosureState = {
  /** Whether to show the sent-request disclosure bar at all */
  visible: boolean;
  /** Full raw prompt with normalized `\n` line endings */
  fullText: string;
  /** Single-line collapsed summary text */
  singleLineText: string;
  /** Whether the request is long or multi-line and merits an Expand/Collapse toggle */
  expandable: boolean;
};

/**
 * Computes on-demand disclosure state for the user's sent request (R82):
 * - Suppresses redundant duplication when a short single-line Turn 1 prompt is
 *   100% identical to the visible `<h1>` title.
 * - Shows a compact 1-line bar whenever the prompt differs from the title
 *   (e.g. truncated title, synthesized title, follow-up prompt, or multi-line).
 * - Exposes an Expand/Collapse toggle only when the prompt is multi-line or
 *   exceeds `maxSingleLineChars` (default 48).
 */
export function computeSentRequestDisclosure(input: {
  prompt?: string;
  displayedTitle?: string;
  isFollowUp?: boolean;
  maxSingleLineChars?: number;
}): SentRequestDisclosureState {
  const fullText = (input.prompt ?? "").replace(/\r\n?/g, "\n").trim();
  if (!fullText) {
    return {
      visible: false,
      fullText: "",
      singleLineText: "",
      expandable: false,
    };
  }

  const maxChars = input.maxSingleLineChars ?? 48;
  const isMultiline = fullText.includes("\n");
  const singleLineText = fullText
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const normalizedTitle = (input.displayedTitle ?? "").trim();

  const duplicatesVisibleTitle =
    !isMultiline &&
    !input.isFollowUp &&
    normalizedTitle.length > 0 &&
    fullText === normalizedTitle;

  if (duplicatesVisibleTitle) {
    return {
      visible: false,
      fullText,
      singleLineText,
      expandable: false,
    };
  }

  const expandable = isMultiline || fullText.length > maxChars;
  return {
    visible: true,
    fullText,
    singleLineText,
    expandable,
  };
}

/**
 * Lightweight zero-dependency preview guard for `useRequests.ts` so the main
 * bundle never pulls `@openuidev/lang-core`: returns true when an early streamed
 * markdown preview on an existing OpenUI canvas is clearly conversational prose
 * rather than an unparsed OpenUI Lang statement or opening prefix.
 */
export function isSafeFollowupProsePreview(raw: string): boolean {
  if (detectOpenUIEvolutionMode(raw) === "pending") return false;
  const trimmed = stripOpenUIModeDirective(raw).trim();
  if (!trimmed) return false;
  if (/^`{1,3}(?:openui(?:-lang)?)?(?:\s|$)/i.test(trimmed)) return false;
  if (/^\]\]?>?(?:openui\b)?/i.test(trimmed)) return false;
  if (/^(?:root|\$?[a-zA-Z_][a-zA-Z0-9_]*)\s*=/.test(trimmed)) return false;
  if (
    !trimmed.includes("\n") &&
    /^(?:root|\$?[a-zA-Z_][a-zA-Z0-9_]{0,31})\s*=?$/.test(trimmed)
  ) {
    return false;
  }
  if (/^(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s)/.test(trimmed)) return true;
  if (trimmed.includes("\n") || trimmed.length >= 20) return true;
  if (/[\s，。！？,.!?：:]/.test(trimmed)) return true;
  return false;
}
