import type { Workspace } from "./model.ts";
import { recordedTurns } from "./transcript.ts";

export const PA_EVOLUTION_COOLDOWN_MS = 86_400_000;
export const PA_EVOLUTION_RECENT_WINDOW_MS = 259_200_000;
export const PA_EVOLUTION_MIN_RECENT_TURNS = 6;
export const PA_EVOLUTION_MIN_RECENT_PAPPS = 3;
export const PA_EVOLUTION_MIN_DISTINCT_TOPICS = 2;
export const PA_EVOLUTION_MIN_UNCONSOLIDATED_TURNS = 6;
export const PA_EVOLUTION_MIN_EXPLICIT_SIGNALS = 3;

export type PaAutoEvolutionReason =
  | "paused"
  | "cooldown"
  | "low-recent-frequency"
  | "insufficient-task-diversity"
  | "insufficient-new-signals"
  | "ready";

export type PaEvolutionTurnRecord = {
  at: number;
  pappId?: string;
  pappTitle?: string;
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
  recentDistinctTopics72h: number;
  unconsolidatedTurns: number;
  unconsolidatedSignals: number;
  requiredTurns: number;
  requiredDistinctPapps: number;
  requiredDistinctTopics: number;
  requiredSignals: number;
  cooldownRemainingMs: number;
};

function normalizeTopicTitle(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .replace(/(?:推荐|指南|攻略|对比|清单|方案|查询|应用|轻应用|guide|picks|tracker|app)$/g, "")
    .trim();
}

function charBigrams(s: string): Set<string> {
  const out = new Set<string>();
  if (s.length < 2) {
    if (s) out.add(s);
    return out;
  }
  for (let i = 0; i < s.length - 1; i += 1) {
    out.add(s.slice(i, i + 2));
  }
  return out;
}

/**
 * Returns true when two PApp topic titles refer to essentially the same subject
 * (prevents promoting single-topic retries across duplicate PApps as global habits).
 */
export function areTopicTitlesSimilar(a: string, b: string): boolean {
  const na = normalizeTopicTitle(a);
  const nb = normalizeTopicTitle(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) {
    return true;
  }
  const ba = charBigrams(na);
  const bb = charBigrams(nb);
  let shared = 0;
  for (const g of ba) {
    if (bb.has(g)) shared += 1;
  }
  const union = ba.size + bb.size - shared;
  return union > 0 && shared / union >= 0.6;
}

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
  const pappTitles = new Map<string, string>();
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
      if (t.pappId) {
        papps.add(t.pappId);
        if (t.pappTitle?.trim() && !pappTitles.has(t.pappId)) {
          pappTitles.set(t.pappId, t.pappTitle.trim());
        }
      }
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
  // Cross-Task Diversity: count distinct PApps with non-similar topic titles
  const distinctTopicTitles: string[] = [];
  let untitledDistinctPapps = 0;
  for (const pid of papps) {
    const title = pappTitles.get(pid);
    if (!title) {
      untitledDistinctPapps += 1;
      continue;
    }
    if (!distinctTopicTitles.some((existing) => areTopicTitlesSimilar(existing, title))) {
      distinctTopicTitles.push(title);
    }
  }
  const recentDistinctTopics72h = distinctTopicTitles.length + untitledDistinctPapps;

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
      recentDistinctPapps72h < PA_EVOLUTION_MIN_DISTINCT_TOPICS ||
      recentDistinctTopics72h < PA_EVOLUTION_MIN_DISTINCT_TOPICS
    )
      reason = "insufficient-task-diversity";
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
    recentDistinctTopics72h,
    unconsolidatedTurns,
    unconsolidatedSignals,
    requiredTurns: PA_EVOLUTION_MIN_RECENT_TURNS,
    requiredDistinctPapps: PA_EVOLUTION_MIN_RECENT_PAPPS,
    requiredDistinctTopics: PA_EVOLUTION_MIN_DISTINCT_TOPICS,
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
    const pappTitle = (task.alias || task.title || "").trim() || undefined;
    for (const t of tt) {
      turns.push({
        at: t.at,
        pappId: task.id,
        ...(pappTitle ? { pappTitle } : {}),
        user: t.user,
        answer: t.answer,
      });
    }
    if (task.pin) {
      const pTs = task.pin.refresh?.lastRefreshedAt
        ? Date.parse(task.pin.refresh.lastRefreshedAt)
        : tt[tt.length - 1]?.at ?? 0;
      if (pTs > 0) explicitSignals.push({ at: pTs, kind: "pin" });
    }
    for (const cp of task.checkpoints ?? []) {
      const cTs = cp.snapshotAt ?? cp.createdAt;
      if ((cp.snapshotName || cp.snapshotSource) && cTs > 0) {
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
