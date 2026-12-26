import type { Workspace } from "./model.ts";
import { recordedTurns } from "./transcript.ts";

export const PA_EVOLUTION_COOLDOWN_MS = 86_400_000;
export const PA_EVOLUTION_RECENT_WINDOW_MS = 259_200_000;
export const PA_EVOLUTION_MIN_RECENT_TURNS = 6;
export const PA_EVOLUTION_MIN_RECENT_PAPPS = 3;
export const PA_EVOLUTION_MIN_UNCONSOLIDATED_TURNS = 6;
export const PA_EVOLUTION_MIN_EXPLICIT_SIGNALS = 3;

export type PaAutoEvolutionReason =
  | "paused"
  | "cooldown"
  | "low-recent-frequency"
  | "insufficient-new-signals"
  | "ready";

export type PaEvolutionTurnRecord = {
  at: number;
  pappId?: string;
  status?: "completed" | "failed" | "aborted";
  user?: string;
  answer?: string;
};

export type PaEvolutionSignalRecord = {
  at: number;
  kind?: "pin" | "ui-choice" | "snapshot" | "preference" | "trace" | "feedback";
};

export type PaAutoEvolutionInput = {
  paused?: boolean;
  lastReflectedAt: number | null;
  turns: readonly PaEvolutionTurnRecord[];
  explicitSignals?: readonly PaEvolutionSignalRecord[];
  now?: number;
  manual?: boolean;
};

export type PaAutoEvolutionEligibility = {
  eligible: boolean;
  reason: PaAutoEvolutionReason;
  recentTurns72h: number;
  recentDistinctPapps72h: number;
  unconsolidatedTurns: number;
  unconsolidatedSignals: number;
  requiredTurns: number;
  requiredDistinctPapps: number;
  requiredSignals: number;
  cooldownRemainingMs: number;
};

export const isEligibilityResult = (
  v: PaAutoEvolutionInput | PaAutoEvolutionEligibility,
): v is PaAutoEvolutionEligibility => "eligible" in v;

export function evaluatePaAutoEvolutionEligibility(
  input: PaAutoEvolutionInput,
): PaAutoEvolutionEligibility {
  const now = input.now ?? Date.now();
  const maxAt = now + 60_000;
  const since =
    typeof input.lastReflectedAt === "number" &&
    Number.isFinite(input.lastReflectedAt) &&
    input.lastReflectedAt > 0
      ? input.lastReflectedAt
      : 0;
  const cutoff = now - PA_EVOLUTION_RECENT_WINDOW_MS;
  const papps = new Set<string>();
  let recentTurns72h = 0;
  let unconsolidatedTurns = 0;

  for (const t of input.turns) {
    if (
      !t ||
      !Number.isFinite(t.at) ||
      t.at <= 0 ||
      t.at > maxAt ||
      (t.status !== undefined && t.status !== "completed") ||
      (t.user !== undefined && !t.user.trim()) ||
      (t.answer !== undefined && !t.answer.trim())
    )
      continue;
    if (t.at >= cutoff) {
      recentTurns72h++;
      if (t.pappId) papps.add(t.pappId);
    }
    if (t.at > since) unconsolidatedTurns++;
  }

  let unconsolidatedSignals = 0;
  for (const s of input.explicitSignals ?? []) {
    if (Number.isFinite(s.at) && s.at > since && s.at <= maxAt) {
      unconsolidatedSignals++;
    }
  }

  const recentDistinctPapps72h = papps.size;
  const cooldownRemainingMs =
    since > 0 ? Math.max(0, PA_EVOLUTION_COOLDOWN_MS - (now - since)) : 0;

  let reason: PaAutoEvolutionReason = "ready";
  if (!input.manual) {
    if (input.paused) reason = "paused";
    else if (cooldownRemainingMs > 0) reason = "cooldown";
    else if (
      recentTurns72h < PA_EVOLUTION_MIN_RECENT_TURNS &&
      recentDistinctPapps72h < PA_EVOLUTION_MIN_RECENT_PAPPS
    )
      reason = "low-recent-frequency";
    else if (
      unconsolidatedTurns < PA_EVOLUTION_MIN_UNCONSOLIDATED_TURNS &&
      unconsolidatedSignals < PA_EVOLUTION_MIN_EXPLICIT_SIGNALS
    )
      reason = "insufficient-new-signals";
  }

  return {
    eligible: reason === "ready",
    reason,
    recentTurns72h,
    recentDistinctPapps72h,
    unconsolidatedTurns,
    unconsolidatedSignals,
    requiredTurns: PA_EVOLUTION_MIN_RECENT_TURNS,
    requiredDistinctPapps: PA_EVOLUTION_MIN_RECENT_PAPPS,
    requiredSignals: PA_EVOLUTION_MIN_EXPLICIT_SIGNALS,
    cooldownRemainingMs,
  };
}

export function collectWorkspaceEvolutionActivity(
  workspace: Workspace,
  opts?: {
    paPaused?: boolean;
    lastReflectedAt?: number | null;
    traces?: readonly { at: string }[];
    now?: number;
  },
): PaAutoEvolutionInput {
  const mem = workspace.personal.personal;
  const turns: PaEvolutionTurnRecord[] = [];
  const explicitSignals: PaEvolutionSignalRecord[] = [];
  const addIso = (s?: string) => {
    const ms = s ? Date.parse(s) : NaN;
    if (ms > 0) explicitSignals.push({ at: ms });
  };

  for (const task of workspace.tasks) {
    const tt = recordedTurns(task);
    for (const t of tt) {
      turns.push({ at: t.at, pappId: task.id, user: t.user, answer: t.answer });
    }
    if (task.pin) {
      const pTs = task.pin.refresh?.lastRefreshedAt
        ? Date.parse(task.pin.refresh.lastRefreshedAt)
        : tt[tt.length - 1]?.at ?? 0;
      if (pTs > 0) explicitSignals.push({ at: pTs, kind: "pin" });
    }
    for (const cp of task.checkpoints ?? []) {
      const cTs = cp.snapshotAt ?? cp.bookmarkedAt ?? cp.createdAt;
      if ((cp.snapshotName || cp.bookmarkName || cp.snapshotSource) && cTs > 0) {
        explicitSignals.push({ at: cTs, kind: "snapshot" });
      }
    }
  }
  for (const q of mem.evolution.reflection.queue) addIso(q.at);
  for (const p of mem.prefs) addIso(p.at);
  for (const e of mem.events) addIso(e.at);
  for (const tr of opts?.traces ?? []) addIso(tr.at);

  return {
    paused: Boolean(
      opts?.paPaused || mem.evolution.paused || mem.evolution.reflection.paused,
    ),
    lastReflectedAt:
      opts?.lastReflectedAt !== undefined
        ? opts.lastReflectedAt
        : (mem.evolution.reflection.last?.at ?? null),
    turns,
    explicitSignals,
    now: opts?.now,
  };
}
