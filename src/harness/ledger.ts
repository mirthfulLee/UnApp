import { z } from "zod/v4";
import { isPlainRecord, stripControlMarkup } from "../ui/guards.ts";
import {
  applyHarnessDiff,
  assertHarnessImmutableKernel,
  defaultHarnessSurfaceSpec,
  harnessSurfaceSpecSchema,
  type HarnessSurfaceSpec,
} from "./surface.ts";
import {
  assertZeroBusinessDataLeak,
  correctionTraceSchema,
  MAX_CORRECTION_TRACES,
  type CorrectionTrace,
} from "./trace.ts";
import {
  HARNESS_AUTO_PERIOD_MS,
  probeHarnessProposal,
  probeSummarySchema,
  harnessProposalSchema,
  proposeHarnessEvolutions,
  type HarnessProposal,
} from "./replay.ts";
import {
  evaluatePaAutoEvolutionEligibility,
  isEligibilityResult,
  type PaAutoEvolutionEligibility,
  type PaAutoEvolutionInput,
} from "../evolutionGate.ts";

export const HARNESS_STATE_VERSION = 1 as const;
export const MAX_LEDGER_ENTRIES = 60;

const pShape = harnessProposalSchema.shape;
export const harnessLedgerEntrySchema = z.strictObject({
  entryId: pShape.id,
  createdAt: pShape.createdAt,
  cue: pShape.cue,
  lesson: pShape.lesson,
  evidence: pShape.evidence,
  diff: pShape.diff,
  probeSummary: probeSummarySchema,
  status: z.enum(["active", "forgotten", "rejected"]),
  forgottenAt: pShape.createdAt.optional(),
});
export type HarnessLedgerEntry = z.infer<typeof harnessLedgerEntrySchema>;

export const harnessEvolutionStateSchema = z.strictObject({
  version: z.literal(HARNESS_STATE_VERSION),
  paused: z.boolean(),
  lastAutoRunAt: z.number().int().min(0),
  traces: z.array(correctionTraceSchema).max(MAX_CORRECTION_TRACES),
  ledger: z.array(harnessLedgerEntrySchema).max(MAX_LEDGER_ENTRIES),
  effectiveSpec: harnessSurfaceSpecSchema,
});
export type HarnessEvolutionState = z.infer<typeof harnessEvolutionStateSchema>;

export function createInitialHarnessState(): HarnessEvolutionState {
  return {
    version: HARNESS_STATE_VERSION,
    paused: false,
    lastAutoRunAt: 0,
    traces: [],
    ledger: [],
    effectiveSpec: defaultHarnessSurfaceSpec(),
  };
}

export function rebuildHarnessSpecFromLedger(
  ledger: readonly HarnessLedgerEntry[],
): HarnessSurfaceSpec {
  let spec = defaultHarnessSurfaceSpec();
  for (const entry of ledger) {
    if (entry.status === "active") spec = applyHarnessDiff(spec, entry.diff);
  }
  return spec;
}

let entrySeq = 0;

export function composeProposalIntoLedger(
  state: HarnessEvolutionState,
  rawProposal: unknown,
  now = Date.now(),
): {
  state: HarnessEvolutionState;
  entry: HarnessLedgerEntry;
  accepted: boolean;
} {
  const probe = probeHarnessProposal(state.effectiveSpec, rawProposal, state.traces, now);
  const createdAt = new Date(now).toISOString();
  const entryId = `he_${now.toString(36)}_${(++entrySeq).toString(36)}`;

  if (probe.summary.passed && probe.proposal && probe.candidateSpec) {
    const entry: HarnessLedgerEntry = {
      entryId,
      createdAt,
      cue: probe.proposal.cue,
      lesson: probe.proposal.lesson,
      evidence: probe.proposal.evidence,
      diff: probe.proposal.diff,
      probeSummary: probe.summary,
      status: "active",
    };
    const ledger = [...state.ledger, entry].slice(-MAX_LEDGER_ENTRIES);
    return {
      accepted: true,
      entry,
      state: {
        ...state,
        ledger,
        effectiveSpec: rebuildHarnessSpecFromLedger(ledger),
      },
    };
  }

  const rawCue =
    isPlainRecord(rawProposal) && typeof rawProposal.cue === "string"
      ? rawProposal.cue
      : "";
  const entry: HarnessLedgerEntry = {
    entryId,
    createdAt,
    cue: probe.proposal?.cue ?? (stripControlMarkup(rawCue, 80) || "rejected-proposal"),
    lesson:
      probe.proposal?.lesson ??
      `Rejected (${probe.summary.reason}): ${probe.summary.detail}`.slice(0, 180),
    evidence: probe.proposal?.evidence ?? {
      traceIds: [],
      sampleCount: state.traces.length,
      summary: probe.summary.detail.slice(0, 180),
    },
    diff: probe.proposal?.diff ?? {},
    probeSummary: probe.summary,
    status: "rejected",
  };
  return {
    accepted: false,
    entry,
    state: {
      ...state,
      ledger: [...state.ledger, entry].slice(-MAX_LEDGER_ENTRIES),
    },
  };
}

export function forgetHarnessEntry(
  state: HarnessEvolutionState,
  entryId: string,
  now = Date.now(),
): HarnessEvolutionState {
  if (!state.ledger.some((e) => e.entryId === entryId)) return state;
  const forgottenAt = new Date(now).toISOString();
  const ledger = state.ledger.map((e) =>
    e.entryId === entryId ? { ...e, status: "forgotten" as const, forgottenAt } : e,
  );
  return {
    ...state,
    ledger,
    effectiveSpec: rebuildHarnessSpecFromLedger(ledger),
  };
}

export function setHarnessPaused(
  state: HarnessEvolutionState,
  paused: boolean,
): HarnessEvolutionState {
  return state.paused === paused ? state : { ...state, paused };
}

export function resetHarnessToBaseline(
  state: HarnessEvolutionState,
): HarnessEvolutionState {
  return { ...createInitialHarnessState(), lastAutoRunAt: state.lastAutoRunAt };
}

export type ShadowEvolutionCycleResult = {
  state: HarnessEvolutionState;
  ran: boolean;
  reason:
    | "completed"
    | "paused"
    | "rate_limited"
    | "low_recent_frequency"
    | "insufficient_task_diversity"
    | "insufficient_new_signals"
    | "no_proposals";
  eligibility?: PaAutoEvolutionEligibility;
  accepted: HarnessLedgerEntry[];
  rejected: HarnessLedgerEntry[];
};

export function runShadowEvolutionCycle(
  state: HarnessEvolutionState,
  opts?: {
    manual?: boolean;
    now?: number;
    lang?: "en" | "zh";
    minSupport?: number;
    externalProposals?: readonly unknown[];
    activity?: PaAutoEvolutionInput | PaAutoEvolutionEligibility;
  },
): ShadowEvolutionCycleResult {
  const manual = opts?.manual === true;
  const now = opts?.now ?? Date.now();
  let eligibility: PaAutoEvolutionEligibility | undefined;

  if (!manual) {
    if (state.paused)
      return {
        state,
        ran: false,
        reason: "paused",
        accepted: [],
        rejected: [],
      };
    if (state.lastAutoRunAt > 0 && now - state.lastAutoRunAt < HARNESS_AUTO_PERIOD_MS) {
      return {
        state,
        ran: false,
        reason: "rate_limited",
        accepted: [],
        rejected: [],
      };
    }
    if (opts?.activity) {
      eligibility = isEligibilityResult(opts.activity)
        ? opts.activity
        : evaluatePaAutoEvolutionEligibility({
            ...opts.activity,
            paused: opts.activity.paused || state.paused,
            lastReflectedAt:
              opts.activity.lastReflectedAt !== undefined
                ? opts.activity.lastReflectedAt
                : state.lastAutoRunAt > 0
                  ? state.lastAutoRunAt
                  : null,
            now,
          });
      if (!eligibility.eligible) {
        const mappedReason =
          eligibility.reason === "paused"
            ? "paused"
            : eligibility.reason === "cooldown"
              ? "rate_limited"
              : eligibility.reason === "low-recent-frequency"
                ? "low_recent_frequency"
                : eligibility.reason === "insufficient-task-diversity"
                  ? "insufficient_task_diversity"
                  : "insufficient_new_signals";
        return {
          state,
          ran: false,
          reason: mappedReason,
          eligibility,
          accepted: [],
          rejected: [],
        };
      }
    }
  }

  const allCandidates: unknown[] = [
    ...proposeHarnessEvolutions(state.traces, state.effectiveSpec, {
      minSupport: opts?.minSupport,
      now,
      lang: opts?.lang,
    }),
    ...(opts?.externalProposals ?? []),
  ];
  let nextState = manual ? state : { ...state, lastAutoRunAt: now };
  if (!allCandidates.length)
    return {
      state: nextState,
      ran: true,
      reason: "no_proposals",
      ...(eligibility ? { eligibility } : {}),
      accepted: [],
      rejected: [],
    };

  const accepted: HarnessLedgerEntry[] = [];
  const rejected: HarnessLedgerEntry[] = [];
  for (const candidate of allCandidates) {
    const res = composeProposalIntoLedger(nextState, candidate, now);
    nextState = res.state;
    (res.accepted ? accepted : rejected).push(res.entry);
  }
  return {
    state: nextState,
    ran: true,
    reason: "completed",
    ...(eligibility ? { eligibility } : {}),
    accepted,
    rejected,
  };
}

export function sanitizeHarnessPersistencePayload(raw: unknown): HarnessEvolutionState {
  if (!isPlainRecord(raw)) return createInitialHarnessState();
  assertHarnessImmutableKernel(raw, "HarnessPersistence");

  const traces: CorrectionTrace[] = [];
  for (const item of Array.isArray(raw.traces)
    ? raw.traces.slice(-MAX_CORRECTION_TRACES)
    : []) {
    try {
      assertZeroBusinessDataLeak(item, "HarnessPersistence.trace");
      traces.push(correctionTraceSchema.parse(item));
    } catch {
      /* drop invalid trace */
    }
  }

  const ledger: HarnessLedgerEntry[] = [];
  for (const item of Array.isArray(raw.ledger)
    ? raw.ledger.slice(-MAX_LEDGER_ENTRIES)
    : []) {
    try {
      assertHarnessImmutableKernel(item, "HarnessPersistence.ledger");
      const parsed = harnessLedgerEntrySchema.parse(item);
      if (parsed.status === "active")
        applyHarnessDiff(defaultHarnessSurfaceSpec(), parsed.diff);
      ledger.push(parsed);
    } catch {
      /* drop invalid ledger entry */
    }
  }

  return {
    version: HARNESS_STATE_VERSION,
    paused: raw.paused === true,
    lastAutoRunAt:
      typeof raw.lastAutoRunAt === "number" &&
      Number.isFinite(raw.lastAutoRunAt) &&
      raw.lastAutoRunAt >= 0
        ? Math.floor(raw.lastAutoRunAt)
        : 0,
    traces,
    ledger,
    effectiveSpec: rebuildHarnessSpecFromLedger(ledger),
  };
}

export function activeHarnessEntryIds(state: HarnessEvolutionState): string[] {
  return state.ledger.filter((e) => e.status === "active").map((e) => e.entryId);
}
