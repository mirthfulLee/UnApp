import { checkpoint } from "./collaboration.ts";
import { recordTaskCheckpoint } from "./checkpoints.ts";
import {
  autoSnapshotBeforeMorph,
  detectStructuralMorph,
  type EvolutionMeta,
} from "./pappMorphCore.ts";
import { scoped } from "./identity.ts";
import { recordTurn } from "./transcript.ts";
import { active, openTask, type Workspace, type Task } from "./model.ts";
import { lang, local } from "./i18n.ts";
import {
  reasoningEfforts,
  SAFE_MODEL_ID_RE,
  type Mode,
} from "./protocol.ts";
import { z } from "zod/v4";

export const sendModeKey = scoped("personal-agent.send-mode.1");
export type Policy = "queue" | "interrupt";
export function sendMode(): Policy {
  try {
    return localStorage.getItem(sendModeKey) === "interrupt"
      ? "interrupt"
      : "queue";
  } catch {
    return "queue";
  }
}
const jobSchema = z.strictObject({
  id: z.uuid(),
  source: z.string().max(64),
  shellTaskId: z.string().max(64).optional(),
  text: z.string().min(1).max(280),
  coordination: checkpoint.optional(),
  mode: z.enum(["demo", "codex"]),
  agentId: z.string().max(48).optional(),
  modelId: z.string().regex(SAFE_MODEL_ID_RE).optional(),
  effort: z.enum(reasoningEfforts).optional(),
  localDir: z.string().trim().min(1).max(1024).optional(),
});
export type Job = z.infer<typeof jobSchema>;

/**
 * Resolves the PApp surface ID that a job belongs to (`source` for follow-up runs,
 * `shellTaskId` for optimistic newly created PApps).
 */
export function jobTargetTaskId(job: Pick<Job, "source" | "shellTaskId">): string {
  return job.source || job.shellTaskId || "";
}

/**
 * Returns true strictly when `job` targets the specific PApp `taskId`.
 * On the Welcome / "+ 新建轻应用" screen (`taskId === ""`), always returns false
 * so background PApp runs never leak into the new-PApp composer (R64).
 */
export function isJobForTask(
  job: Pick<Job, "source" | "shellTaskId">,
  taskId: string,
): boolean {
  return Boolean(taskId) && jobTargetTaskId(job) === taskId;
}

/**
 * Projects composer running/queued state strictly scoped to `targetTaskId` (R64).
 */
export function selectScopedComposerState(
  jobs: readonly Job[],
  activeJobIds: ReadonlySet<string>,
  targetTaskId: string,
): {
  runningJob: Job | undefined;
  queuedJobs: Job[];
  isBusy: boolean;
} {
  if (!targetTaskId) {
    return { runningJob: undefined, queuedJobs: [], isBusy: false };
  }
  const scoped = jobs.filter((j) => isJobForTask(j, targetTaskId));
  const runningJob = scoped.find((j) => activeJobIds.has(j.id));
  const queuedJobs = scoped.filter((j) => j.id !== runningJob?.id);
  return {
    runningJob,
    queuedJobs,
    isBusy: Boolean(runningJob || queuedJobs.length > 0),
  };
}

/**
 * Picks the next runnable head job for each distinct PApp surface so independent
 * PApps can build/run concurrently without aborting or blocking each other (R64),
 * while multiple jobs targeting the same PApp stay strictly sequential.
 */
export function selectNextRunnableJobs(
  jobs: readonly Job[],
  activeJobIds: ReadonlySet<string>,
  opts: {
    ready: boolean;
    paused: boolean;
    hasReview: boolean;
    resolvingReview: boolean;
    revisionJobId?: string;
  },
): Job[] {
  if (!opts.ready || opts.paused || opts.hasReview || opts.resolvingReview) {
    return [];
  }
  const busyTargets = new Set<string>();
  let hasActiveCoordination = false;
  for (const j of jobs) {
    if (activeJobIds.has(j.id)) {
      busyTargets.add(jobTargetTaskId(j));
      if (j.coordination) hasActiveCoordination = true;
    }
  }
  const runnable: Job[] = [];
  for (const j of jobs) {
    if (activeJobIds.has(j.id)) continue;
    const target = jobTargetTaskId(j);
    if (busyTargets.has(target)) continue;
    if (opts.revisionJobId && j.id === opts.revisionJobId) {
      busyTargets.add(target);
      continue;
    }
    if (j.coordination && hasActiveCoordination) continue;
    busyTargets.add(target);
    if (j.coordination) hasActiveCoordination = true;
    runnable.push(j);
  }
  return runnable;
}

export const queueKey = scoped("personal-agent.outbox.1");
export function recoverQueue(): Job[] {
  try {
    return z
      .array(jobSchema)
      .max(24)
      .parse(JSON.parse(sessionStorage.getItem(queueKey) || "[]"));
  } catch {
    return [];
  }
}
export function forRun(state: Workspace, job: Job) {
  const base = structuredClone(state);
  if (job.shellTaskId && !job.source) {
    base.tasks = base.tasks.filter((t) => t.id !== job.shellTaskId);
  }
  base.active = job.source;
  if (job.source) {
    if (!active(base) || active(base).archived)
      throw Error(
        local(
          "Reopen the source task before retrying.",
          "请先恢复原任务，再重试。",
        ),
      );
    active(base).input = job.text;
    active(base).note = "";
  } else base.goal = job.text;
  return base;
}
export function restoreDraft(s: Workspace, job: Job) {
  const t = s.tasks.find((t) => t.id === job.source);
  if (t) {
    if (!t.input) t.input = job.text;
    return t.input === job.text;
  }
  if (!job.source) {
    s.goal ||= job.text;
    return s.goal === job.text;
  }
  return false;
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
function content({
  input,
  note,
  position,
  pin,
  alias,
  archived,
  agentId,
  modelId,
  effort,
  localDir,
  backendSession,
  contextUsage,
  checkpoints,
  forkedFrom,
  lastPaAutoSnapshot,
  building,
  paQuestions,
  ...rest
}: Task) {
  return rest;
}
function conflict(): never {
  throw Error(
    local(
      "The task changed. Review your work and retry.",
      "任务已经变动，请核对后重试。",
    ),
  );
}

// Never publish a run snapshot over a newer workspace. Merge only affected records;
// independent navigation, typing and unrelated tasks stay live throughout the run.
export function commitRun(
  live: Workspace,
  base: Workspace,
  result: Workspace,
  job: Job,
  evolutionMeta?: EvolutionMeta,
  opts?: { enableSnapshots?: boolean },
) {
  const next = structuredClone(live);
  const shellIdx =
    job.shellTaskId && !job.source
      ? next.tasks.findIndex((t) => t.id === job.shellTaskId)
      : -1;
  // If an optimistic building PApp shell was deleted by the user while running, never resurrect it
  if (job.shellTaskId && !job.source && shellIdx === -1) {
    return next;
  }
  const shellTask = shellIdx >= 0 ? next.tasks[shellIdx] : undefined;
  let replacedShell = false;

  for (const key of ["events", "personal"] as const) {
    if (same(base[key], result[key])) continue;
    if (!same(live[key], base[key])) conflict();
    if (key === "events") next.events = result.events;
    else next.personal = result.personal;
  }
  for (const changed of result.tasks) {
    const before = base.tasks.find((t) => t.id === changed.id);
    const index = next.tasks.findIndex((t) => t.id === changed.id);
    if (!before) {
      if (shellTask && !replacedShell && changed.id === result.active) {
        const curShellIdx = next.tasks.findIndex((t) => t.id === shellTask.id);
        if (index !== -1 && index !== curShellIdx) conflict();
        const hydrated: Task = {
          ...changed,
          ...(shellTask.position !== undefined
            ? { position: shellTask.position }
            : {}),
          ...(shellTask.pin ? { pin: shellTask.pin } : {}),
          ...(shellTask.alias ? { alias: shellTask.alias } : {}),
          ...(shellTask.agentId && !changed.agentId
            ? { agentId: shellTask.agentId }
            : {}),
          ...(shellTask.modelId && !changed.modelId
            ? { modelId: shellTask.modelId }
            : {}),
          ...(shellTask.effort && !changed.effort
            ? { effort: shellTask.effort }
            : {}),
          ...(shellTask.localDir && !changed.localDir
            ? { localDir: shellTask.localDir }
            : {}),
        };
        delete hydrated.building;
        if (curShellIdx >= 0) next.tasks[curShellIdx] = hydrated;
        else next.tasks.push(hydrated);
        replacedShell = true;
        continue;
      }
      if (index !== -1) conflict();
      next.tasks.push(changed);
      continue;
    }
    if (changed.id === job.source && next.tasks[index])
      next.tasks[index].note = changed.note;
    if (same(before, changed)) continue;
    const now = next.tasks[index];
    if (!now || now.archived !== before.archived) conflict();
    if (!same(content(before), content(changed))) {
      if (!same(content(now), content(before))) conflict();
      const morphCheck = detectStructuralMorph(now, changed, evolutionMeta);
      const merged: Task = {
        ...changed,
        input: now.input,
        position: now.position,
        alias: morphCheck.isMorph ? undefined : now.alias,
        pin: now.pin,
        archived: now.archived,
        ...(now.agentId ? { agentId: now.agentId } : {}),
        ...(now.modelId ? { modelId: now.modelId } : {}),
        ...(now.effort ? { effort: now.effort } : {}),
        ...(now.localDir ? { localDir: now.localDir } : {}),
        ...(changed.backendSession
          ? { backendSession: changed.backendSession }
          : now.backendSession
            ? { backendSession: now.backendSession }
            : {}),
        ...(changed.contextUsage
          ? { contextUsage: changed.contextUsage }
          : now.contextUsage
            ? { contextUsage: now.contextUsage }
            : {}),
        ...(now.checkpoints ? { checkpoints: now.checkpoints } : {}),
        ...(now.forkedFrom ? { forkedFrom: now.forkedFrom } : {}),
        ...(now.lastPaAutoSnapshot && !morphCheck.isMorph
          ? { lastPaAutoSnapshot: now.lastPaAutoSnapshot }
          : {}),
        ...(now.routeHistory && !changed.routeHistory && !morphCheck.isMorph
          ? { routeHistory: now.routeHistory }
          : {}),
        ...(!same(before.paQuestions, changed.paQuestions)
          ? changed.paQuestions !== undefined
            ? { paQuestions: changed.paQuestions }
            : {}
          : now.paQuestions && !morphCheck.isMorph
            ? { paQuestions: now.paQuestions }
            : {}),
        ...(before.paNote !== changed.paNote
          ? changed.paNote
            ? { paNote: changed.paNote }
            : {}
          : now.paNote && !morphCheck.isMorph
            ? { paNote: now.paNote }
            : {}),
      };
      if (!merged.alias) delete merged.alias;
      if (morphCheck.isMorph) {
        delete merged.routeHistory;
        if (opts?.enableSnapshots) {
          autoSnapshotBeforeMorph(merged, now, {
            title: evolutionMeta?.proactiveSnapshotTitle,
            note: evolutionMeta?.proactiveSnapshotNote,
            lang,
          });
        } else {
          delete merged.lastPaAutoSnapshot;
          if (!now.building) {
            const scratch = structuredClone(now);
            recordTaskCheckpoint(scratch);
            merged.checkpoints = scratch.checkpoints;
          }
        }
      }
      next.tasks[index] = merged;
    }
    if (before.note !== changed.note) next.tasks[index].note = changed.note;
    if (
      changed.backendSession &&
      !same(before.backendSession, changed.backendSession)
    ) {
      next.tasks[index].backendSession = changed.backendSession;
    }
    if (
      changed.contextUsage &&
      !same(before.contextUsage, changed.contextUsage)
    ) {
      next.tasks[index].contextUsage = changed.contextUsage;
    }
    if (
      changed.paQuestions &&
      !same(before.paQuestions, changed.paQuestions)
    ) {
      next.tasks[index].paQuestions = changed.paQuestions;
    }
    if (before.paNote !== changed.paNote) {
      if (changed.paNote) next.tasks[index].paNote = changed.paNote;
      else delete next.tasks[index].paNote;
    }
  }

  // If semantic cache reopened an existing task (so shell wasn't replaced), clean up the placeholder shell
  if (shellTask && !replacedShell) {
    next.tasks = next.tasks.filter((t) => t.id !== shellTask.id);
  }

  const shouldFocusResult = shellTask
    ? live.active === shellTask.id && Boolean(result.active)
    : live.active === job.source && (job.source || !live.goal) && Boolean(result.active);
  if (shouldFocusResult && result.active) {
    openTask(next, result.active);
  }
  if (!job.source && shouldFocusResult) next.question = result.question;
  recordTurn(next, base, result, job);
  const committedTarget = next.tasks.find((t) => t.id === result.active);
  if (committedTarget && !committedTarget.archived) {
    recordTaskCheckpoint(committedTarget, {
      summary: job.text.trim().slice(0, 80) || undefined,
    });
  }
  return next;
}
