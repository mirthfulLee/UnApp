import { createHash, randomUUID } from "node:crypto";
import { recordTaskCheckpoint } from "../src/checkpoints.ts";
import type { CanvasTask, Task, Workspace } from "../src/model.ts";
import {
  applyOpenUIPatch,
  classifyStreamedOutput,
  stripOpenUIModeDirective,
} from "../src/openui/runtime.ts";
import {
  computeNextRoutineRunAt,
  parseRoutineAgentOutput,
  taskRoutineSchema,
  type RoutineConfigInput,
  type RoutineOutcome,
  type RoutineSseEvent,
  type TaskRoutine,
} from "../src/routines.ts";
import type { Turn } from "../src/transcript.ts";
import type { BridgeConcurrencyScheduler } from "./concurrencyScheduler.ts";
import { classifyActionPolicy } from "./executionPolicy.ts";
import { executeCrossAppResearch } from "./crossAppResearch.ts";
import {
  activeAgentId,
  resolveAgentProvider,
  resolveProvider,
  resolveRequestAgentId,
} from "./providers/index.ts";
import { effectiveAllowedLocalDirs } from "./runtimeConfig.ts";
import {
  getWorkspaceDb,
  type WorkspaceDatabase,
  type WorkspacePartition,
} from "./workspaceDb.ts";

// R80: Living Canvas Routines & Two-Tier No-Op Condition Watchers Background Scheduler.

export type RoutineProposedMutation = {
  toolName: string;
  args?: Record<string, unknown>;
  summary?: string;
};

export type RoutineSourceProbeResult = {
  fingerprint?: string;
  dossierText?: string;
};

export type RoutineExecutionContext = {
  task: CanvasTask;
  routine: TaskRoutine;
  prompt: string;
  sourceDossier?: string;
  signal: AbortSignal;
};

export type RoutineExecutionResult =
  | {
      outcome: "no_change";
      digest?: string;
      fingerprint?: string;
    }
  | {
      outcome: "updated";
      rawOutput?: string;
      mode?: "openui" | "markdown";
      openuiProgram?: string;
      markdown?: string;
      title?: string;
      digest?: string;
      fingerprint?: string;
      proposedMutations?: RoutineProposedMutation[];
    }
  | {
      outcome: "waiting_approval";
      digest: string;
      proposedMutations?: RoutineProposedMutation[];
    }
  | {
      outcome: "error";
      error: string;
    };

export type RoutineExecutor = (
  ctx: RoutineExecutionContext,
) => Promise<RoutineExecutionResult>;

export type RoutineSourceProbe = (
  task: CanvasTask,
  routine: TaskRoutine,
  signal: AbortSignal,
) => Promise<RoutineSourceProbeResult | null>;

export type RoutineListItem = {
  taskId: string;
  title: string;
  pinned: boolean;
  routine: TaskRoutine;
  partition: WorkspacePartition;
};

export type RoutineRunResponse = {
  ok: true;
  taskId: string;
  outcome: RoutineOutcome;
  task: CanvasTask;
  routine: TaskRoutine;
  digest?: string;
  shouldNotify: boolean;
};

export class RoutineSchedulerError extends Error {
  readonly code: "not_found" | "invalid_input" | "conflict";
  readonly status: number;

  constructor(
    code: RoutineSchedulerError["code"],
    status: number,
    message: string,
  ) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function sha256Short(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32);
}

function normalizeComparableCanvas(task: Pick<CanvasTask, "mode" | "openuiProgram" | "markdown">): string {
  if (task.mode === "openui") {
    return (task.openuiProgram ?? "").replace(/\s+/g, " ").trim();
  }
  return (task.markdown ?? "").replace(/\s+/g, " ").trim();
}

function containsUnattendedMutationMarkup(text: string): boolean {
  if (!text) return false;
  return /\bActionConfirmCard\s*\(|\bMutation\s*\(/.test(text);
}

function hasDisallowedUnattendedMutation(
  mutations: readonly RoutineProposedMutation[] | undefined,
  env: NodeJS.ProcessEnv,
): { blocked: boolean; reason?: string } {
  if (!mutations || mutations.length === 0) return { blocked: false };
  const allowedLocalDirs = effectiveAllowedLocalDirs(env);
  for (const mut of mutations) {
    const verdict = classifyActionPolicy({
      toolName: mut.toolName,
      args: mut.args,
      allowedLocalDirs,
      // Strict Tier 0 unattended mode: disallow scoped writes automatically
      settings: { allowScopedWorkspaceWrites: false },
      originContext: { authenticated: true, isRemoteCompanion: false },
    });
    if (verdict.tier !== 0) {
      return {
        blocked: true,
        reason:
          mut.summary?.trim() ||
          `Action "${mut.toolName}" requires human approval before running unattended.`,
      };
    }
  }
  return { blocked: false };
}

function buildDefaultRoutinePrompt(
  task: CanvasTask,
  routine: TaskRoutine,
  sourceDossier?: string,
): string {
  const baseIntent = routine.intentPrompt?.trim() || task.title || "Refresh this canvas";
  const parts: string[] = [
    `[UnApp Living Canvas Routine Check — Strict Read-Only Tier 0]`,
    `Task: ${task.title}`,
    `Refresh instruction: ${baseIntent}`,
  ];
  if (routine.condition?.trim()) {
    parts.push(
      `Watch condition (ONLY update if this condition is met or meaningful new info matches): ${routine.condition.trim()}`,
    );
  } else {
    parts.push(
      `If nothing meaningful has changed compared to the current canvas, respond ONLY with <unapp_no_change/>.`,
    );
  }
  if (sourceDossier?.trim()) {
    parts.push(`Fresh source facts:\n${sourceDossier.slice(0, 6000)}`);
  }
  return parts.join("\n\n");
}

async function defaultSourceProbe(
  task: CanvasTask,
  routine: TaskRoutine,
  signal: AbortSignal,
): Promise<RoutineSourceProbeResult | null> {
  const queryText = (routine.intentPrompt || task.title || "").trim();
  if (!queryText) return null;
  try {
    const res = await executeCrossAppResearch(
      {
        lang: /[\u4e00-\u9fff]/.test(queryText) ? "zh" : "en",
        text: queryText.slice(0, 280),
        today: new Date().toISOString().slice(0, 10),
      },
      { signal },
    );
    if (!res?.dossierText?.trim()) return null;
    return {
      fingerprint: sha256Short(res.dossierText),
      dossierText: res.dossierText,
    };
  } catch {
    return null;
  }
}

async function defaultProviderExecutor(
  ctx: RoutineExecutionContext,
  env: NodeJS.ProcessEnv,
): Promise<RoutineExecutionResult> {
  const resolvedAgentId = ctx.task.agentId
    ? resolveRequestAgentId(ctx.task.agentId, env)
    : null;
  const provider = resolvedAgentId
    ? resolveAgentProvider(resolvedAgentId, env)
    : resolveProvider(undefined, env);

  const lang: "zh" | "en" = /[\u4e00-\u9fff]/.test(
    ctx.routine.intentPrompt || ctx.task.title,
  )
    ? "zh"
    : "en";

  const cmd = {
    lang,
    provider: "codex" as const,
    text: ctx.prompt.slice(0, 280),
    today: new Date().toISOString().slice(0, 10),
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
    openuiContext: {
      ...(ctx.task.openuiProgram ? { program: ctx.task.openuiProgram.slice(0, 18000) } : {}),
      ...(ctx.task.markdown ? { markdown: ctx.task.markdown.slice(0, 10000) } : {}),
      ...(ctx.task.openuiState ? { state: ctx.task.openuiState } : {}),
    },
    ...(ctx.task.agentId ? { agentId: ctx.task.agentId } : {}),
    ...(ctx.task.modelId ? { modelId: ctx.task.modelId } : {}),
    ...(ctx.task.effort ? { effort: ctx.task.effort } : {}),
  };

  let rawText = "";
  let commitOpenui: string | undefined;
  let commitMarkdown: string | undefined;
  let commitTitle: string | undefined;

  await provider.inferStream(
    cmd,
    {
      runId: `routine_${randomUUID().slice(0, 8)}`,
      surfaceId: ctx.task.id,
      baseRevision: 0,
      lang,
    },
    (ev) => {
      if (ev.type === "text_delta" && typeof ev.delta === "string") {
        rawText += ev.delta;
      } else if (ev.type === "commit") {
        if (typeof ev.openuiProgram === "string") commitOpenui = ev.openuiProgram;
        if (typeof ev.markdown === "string") commitMarkdown = ev.markdown;
        if (typeof ev.title === "string") commitTitle = ev.title;
      }
    },
    ctx.signal,
  );

  const combined = commitOpenui ?? commitMarkdown ?? rawText;
  if (!combined.trim()) {
    return { outcome: "no_change", digest: "No update returned." };
  }
  return {
    outcome: "updated",
    rawOutput: combined,
    ...(commitOpenui ? { mode: "openui", openuiProgram: commitOpenui } : {}),
    ...(!commitOpenui && commitMarkdown
      ? { mode: "markdown", markdown: commitMarkdown }
      : {}),
    ...(commitTitle ? { title: commitTitle } : {}),
  };
}

export class RoutineScheduler {
  private readonly getDb: () => WorkspaceDatabase;
  private readonly concurrencyScheduler?: BridgeConcurrencyScheduler;
  private readonly env: NodeJS.ProcessEnv;
  private readonly executor: RoutineExecutor;
  private readonly sourceProbe: RoutineSourceProbe;
  private readonly tickIntervalMs: number;
  private readonly listeners = new Set<(event: RoutineSseEvent) => void>();
  private readonly inFlightTasks = new Set<string>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(opts?: {
    db?: WorkspaceDatabase;
    getDb?: () => WorkspaceDatabase;
    concurrencyScheduler?: BridgeConcurrencyScheduler;
    env?: NodeJS.ProcessEnv;
    executor?: RoutineExecutor;
    sourceProbe?: RoutineSourceProbe;
    tickIntervalMs?: number;
    autoStart?: boolean;
  }) {
    this.env = opts?.env ?? process.env;
    this.getDb = opts?.getDb ?? (() => opts?.db ?? getWorkspaceDb());
    this.concurrencyScheduler = opts?.concurrencyScheduler;
    this.executor =
      opts?.executor ?? ((ctx) => defaultProviderExecutor(ctx, this.env));
    this.sourceProbe = opts?.sourceProbe ?? defaultSourceProbe;
    this.tickIntervalMs = Math.max(1000, opts?.tickIntervalMs ?? 30_000);

    const disableTick = this.env.UNAPP_ROUTINES_DISABLE_TICK === "1";
    if (opts?.autoStart !== false && !disableTick) {
      this.start();
    }
  }

  start(): void {
    if (this.disposed || this.tickTimer) return;
    if (this.env.UNAPP_ROUTINES_DISABLE_TICK === "1") return;
    this.tickTimer = setInterval(() => {
      void this.tickDueRoutines().catch(() => {
        /* swallow background tick errors */
      });
    }, this.tickIntervalMs);
    this.tickTimer.unref?.();
  }

  stop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.listeners.clear();
    this.inFlightTasks.clear();
  }

  subscribe(listener: (event: RoutineSseEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: RoutineSseEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        /* isolate subscriber errors */
      }
    }
  }

  private findTaskInPartitions(
    taskId: string,
    partition?: WorkspacePartition,
  ): {
    partition: Required<WorkspacePartition>;
    version: number;
    workspace: Workspace;
    taskIndex: number;
    task: Task;
  } | null {
    const db = this.getDb();
    if (partition?.scopeId || partition?.paId || partition?.workspaceKey) {
      const snap = db.readState(partition);
      const ws = snap.workspace as Workspace | null;
      if (!ws || !Array.isArray(ws.tasks)) return null;
      const idx = ws.tasks.findIndex((t) => t?.id === taskId);
      if (idx < 0) return null;
      return {
        partition: {
          scopeId: snap.scopeId,
          paId: snap.paId,
          workspaceKey: snap.workspaceKey,
        },
        version: snap.version,
        workspace: ws,
        taskIndex: idx,
        task: ws.tasks[idx],
      };
    }

    // Default partition first
    const defSnap = db.readState({});
    const defWs = defSnap.workspace as Workspace | null;
    if (defWs && Array.isArray(defWs.tasks)) {
      const idx = defWs.tasks.findIndex((t) => t?.id === taskId);
      if (idx >= 0) {
        return {
          partition: {
            scopeId: defSnap.scopeId,
            paId: defSnap.paId,
            workspaceKey: defSnap.workspaceKey,
          },
          version: defSnap.version,
          workspace: defWs,
          taskIndex: idx,
          task: defWs.tasks[idx],
        };
      }
    }

    // Scan remaining partitions if not in default
    for (const row of db.rawDumpAll()) {
      if (!row.workspace_json) continue;
      try {
        const ws = JSON.parse(row.workspace_json) as Workspace;
        if (!Array.isArray(ws.tasks)) continue;
        const idx = ws.tasks.findIndex((t) => t?.id === taskId);
        if (idx >= 0) {
          return {
            partition: {
              scopeId: row.scope_id,
              paId: row.pa_id,
              workspaceKey: row.workspace_key,
            },
            version: row.version,
            workspace: ws,
            taskIndex: idx,
            task: ws.tasks[idx],
          };
        }
      } catch {
        /* skip malformed row */
      }
    }
    return null;
  }

  private persistTaskMutation(
    taskId: string,
    partition: WorkspacePartition | undefined,
    mutator: (task: Task, ws: Workspace) => void,
  ): { task: Task; version: number } {
    const db = this.getDb();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const found = this.findTaskInPartitions(taskId, partition);
      if (!found) {
        throw new RoutineSchedulerError("not_found", 404, `Task "${taskId}" not found.`);
      }
      const nextWs = structuredClone(found.workspace);
      const target = nextWs.tasks[found.taskIndex];
      mutator(target, nextWs);
      const writeRes = db.writeState({
        ...found.partition,
        workspace: nextWs,
        expectedVersion: found.version,
      });
      if (writeRes.ok) {
        return { task: target, version: writeRes.version };
      }
    }
    throw new RoutineSchedulerError(
      "conflict",
      409,
      "Workspace modified concurrently; please retry.",
    );
  }

  listRoutines(partition?: WorkspacePartition): RoutineListItem[] {
    const db = this.getDb();
    const out: RoutineListItem[] = [];
    const inspectWs = (ws: Workspace | null, part: WorkspacePartition) => {
      if (!ws || !Array.isArray(ws.tasks)) return;
      for (const task of ws.tasks) {
        if (!task || task.archived || !task.routine) continue;
        const parsed = taskRoutineSchema.safeParse(task.routine);
        if (!parsed.success) continue;
        out.push({
          taskId: task.id,
          title: task.alias || task.title,
          pinned: Boolean(task.pin),
          routine: parsed.data,
          partition: part,
        });
      }
    };

    if (partition?.scopeId || partition?.paId || partition?.workspaceKey) {
      const snap = db.readState(partition);
      inspectWs(snap.workspace as Workspace | null, {
        scopeId: snap.scopeId,
        paId: snap.paId,
        workspaceKey: snap.workspaceKey,
      });
      return out;
    }

    for (const row of db.rawDumpAll()) {
      if (!row.workspace_json) continue;
      try {
        const ws = JSON.parse(row.workspace_json) as Workspace;
        inspectWs(ws, {
          scopeId: row.scope_id,
          paId: row.pa_id,
          workspaceKey: row.workspace_key,
        });
      } catch {
        /* skip */
      }
    }
    return out;
  }

  configureRoutine(
    taskId: string,
    input: RoutineConfigInput | null,
    opts?: { partition?: WorkspacePartition; now?: Date },
  ): { taskId: string; routine: TaskRoutine | null } {
    const now = opts?.now ?? new Date();
    let updatedRoutine: TaskRoutine | null = null;

    this.persistTaskMutation(taskId, opts?.partition, (task) => {
      if (input === null) {
        delete task.routine;
        updatedRoutine = null;
        return;
      }
      const prev = task.routine;
      const cadence = input.cadence ?? prev?.cadence;
      if (!cadence) {
        throw new RoutineSchedulerError(
          "invalid_input",
          400,
          "Routine cadence is required when creating a routine.",
        );
      }
      const enabled = input.enabled ?? prev?.enabled ?? true;
      const timezone =
        input.timezone ??
        prev?.timezone ??
        Intl.DateTimeFormat().resolvedOptions().timeZone;
      const condition =
        input.condition === null
          ? undefined
          : (input.condition?.trim() || prev?.condition || undefined);
      const intentPrompt =
        input.intentPrompt === null
          ? undefined
          : (input.intentPrompt?.trim() || prev?.intentPrompt || task.title || undefined);

      const nextRoutine: TaskRoutine = taskRoutineSchema.parse({
        enabled,
        cadence,
        ...(timezone ? { timezone } : {}),
        ...(condition ? { condition } : {}),
        ...(intentPrompt ? { intentPrompt } : {}),
        ...(prev?.lastCheckedAt ? { lastCheckedAt: prev.lastCheckedAt } : {}),
        ...(prev?.lastUpdatedAt ? { lastUpdatedAt: prev.lastUpdatedAt } : {}),
        ...(enabled
          ? { nextRunAt: computeNextRoutineRunAt(cadence, now, timezone) }
          : {}),
        ...(prev?.lastOutcome ? { lastOutcome: prev.lastOutcome } : {}),
        ...(prev?.lastChangeDigest
          ? { lastChangeDigest: prev.lastChangeDigest }
          : {}),
        ...(prev?.unreadUpdate !== undefined
          ? { unreadUpdate: prev.unreadUpdate }
          : {}),
        ...(prev?.lastFingerprint ? { lastFingerprint: prev.lastFingerprint } : {}),
      });
      task.routine = nextRoutine;
      updatedRoutine = nextRoutine;
    });

    return { taskId, routine: updatedRoutine };
  }

  acknowledgeRoutineUpdate(
    taskId: string,
    partition?: WorkspacePartition,
  ): { taskId: string; routine: TaskRoutine | null } {
    let result: TaskRoutine | null = null;
    this.persistTaskMutation(taskId, partition, (task) => {
      if (!task.routine) {
        result = null;
        return;
      }
      task.routine = {
        ...task.routine,
        unreadUpdate: false,
      };
      result = task.routine;
    });
    return { taskId, routine: result };
  }

  /**
   * Executes a single routine check for `taskId` with:
   * - Low-priority concurrency scheduling (never starving foreground requests)
   * - Strict Tier 0 unattended read-only safety
   * - Two-Tier No-Op Delta Gate (Tier 1 fingerprint, Tier 2 semantic condition check)
   * - In-place OpenUI/Markdown canvas update + checkpoint + turn history + live SSE event
   */
  async runRoutineOnce(
    taskId: string,
    opts?: {
      partition?: WorkspacePartition;
      now?: Date;
      signal?: AbortSignal;
      isBackgroundTick?: boolean;
      ignoreFingerprint?: boolean;
    },
  ): Promise<RoutineRunResponse> {
    if (this.inFlightTasks.has(taskId)) {
      throw new RoutineSchedulerError(
        "conflict",
        409,
        `Routine for task "${taskId}" is already running.`,
      );
    }

    const found = this.findTaskInPartitions(taskId, opts?.partition);
    if (!found) {
      throw new RoutineSchedulerError("not_found", 404, `Task "${taskId}" not found.`);
    }
    if (found.task.kind !== "canvas") {
      throw new RoutineSchedulerError(
        "invalid_input",
        400,
        "Routines are supported on unified Canvas tasks.",
      );
    }
    if (!found.task.routine) {
      throw new RoutineSchedulerError(
        "invalid_input",
        400,
        `Task "${taskId}" does not have a configured routine.`,
      );
    }

    const canvasTask = found.task as CanvasTask & Task;
    const routine = taskRoutineSchema.parse(canvasTask.routine);
    const now = opts?.now ?? new Date();
    const checkedAt = now.toISOString();
    const nextRunAt = routine.enabled
      ? computeNextRoutineRunAt(routine.cadence, now, routine.timezone)
      : undefined;

    // Low-priority guard: background ticks yield gracefully if foreground agent slots are busy
    if (opts?.isBackgroundTick && this.concurrencyScheduler) {
      const stats = this.concurrencyScheduler.getStats();
      const agentKey = canvasTask.agentId || activeAgentId(this.env);
      if ((stats.activeByAgent[agentKey] ?? 0) > 0 || (stats.queuedByAgent[agentKey] ?? 0) > 0) {
        return {
          ok: true,
          taskId,
          outcome: "no_change",
          task: canvasTask,
          routine,
          digest: "Deferred while foreground agent is busy.",
          shouldNotify: false,
        };
      }
    }

    this.inFlightTasks.add(taskId);
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    opts?.signal?.addEventListener("abort", onParentAbort, { once: true });
    const timeout = setTimeout(() => controller.abort(), 90_000);
    timeout.unref?.();

    let leaseRelease: (() => void) | null = null;
    try {
      if (this.concurrencyScheduler) {
        const lease = await this.concurrencyScheduler.acquireSlot({
          agentKey: `routine:${canvasTask.agentId || activeAgentId(this.env)}`,
          sessionKeys: [`routine:${taskId}`],
          maxConcurrent: 1,
          signal: controller.signal,
        });
        leaseRelease = lease.release;
      }

      // --- Tier 1 No-Op Gate: Source Fingerprint Short-Circuit ---
      const probe = await this.sourceProbe(canvasTask, routine, controller.signal).catch(
        () => null,
      );
      if (
        !opts?.ignoreFingerprint &&
        probe?.fingerprint &&
        routine.lastFingerprint &&
        probe.fingerprint === routine.lastFingerprint
      ) {
        const { task: savedTask } = this.persistTaskMutation(
          taskId,
          found.partition,
          (t) => {
            if (!t.routine) return;
            t.routine = {
              ...t.routine,
              lastCheckedAt: checkedAt,
              ...(nextRunAt ? { nextRunAt } : {}),
              lastOutcome: "no_change",
            };
          },
        );
        const savedCanvas = savedTask as CanvasTask & Task;
        const savedRoutine = savedCanvas.routine!;
        this.emit({
          type: "routine_event",
          taskId,
          taskTitle: savedCanvas.alias || savedCanvas.title,
          outcome: "no_change",
          shouldNotify: false,
          checkedAt,
          ...(nextRunAt ? { nextRunAt } : {}),
          routine: savedRoutine,
        });
        return {
          ok: true,
          taskId,
          outcome: "no_change",
          task: savedCanvas,
          routine: savedRoutine,
          shouldNotify: false,
        };
      }

      // --- Tier 2 Evaluation: Invoke Executor with Current Canvas + Condition ---
      const prompt = buildDefaultRoutinePrompt(
        canvasTask,
        routine,
        probe?.dossierText,
      );
      const execResult = await this.executor({
        task: canvasTask,
        routine,
        prompt,
        sourceDossier: probe?.dossierText,
        signal: controller.signal,
      });

      if (execResult.outcome === "error") {
        const errDigest = execResult.error.slice(0, 220);
        const { task: savedTask } = this.persistTaskMutation(
          taskId,
          found.partition,
          (t) => {
            if (!t.routine) return;
            t.routine = {
              ...t.routine,
              lastCheckedAt: checkedAt,
              ...(nextRunAt ? { nextRunAt } : {}),
              lastOutcome: "error",
              lastChangeDigest: errDigest,
            };
          },
        );
        const savedCanvas = savedTask as CanvasTask & Task;
        const savedRoutine = savedCanvas.routine!;
        this.emit({
          type: "routine_event",
          taskId,
          taskTitle: savedCanvas.alias || savedCanvas.title,
          outcome: "error",
          digest: errDigest,
          shouldNotify: false,
          checkedAt,
          ...(nextRunAt ? { nextRunAt } : {}),
          routine: savedRoutine,
        });
        return {
          ok: true,
          taskId,
          outcome: "error",
          task: savedCanvas,
          routine: savedRoutine,
          digest: errDigest,
          shouldNotify: false,
        };
      }

      // Strict Tier 0 Unattended Safety Check
      if (execResult.outcome === "waiting_approval") {
        const digest = execResult.digest.slice(0, 220);
        const { task: savedTask } = this.persistTaskMutation(
          taskId,
          found.partition,
          (t) => {
            if (!t.routine) return;
            t.routine = {
              ...t.routine,
              lastCheckedAt: checkedAt,
              ...(nextRunAt ? { nextRunAt } : {}),
              lastOutcome: "waiting_approval",
              lastChangeDigest: digest,
              unreadUpdate: true,
              ...(probe?.fingerprint ? { lastFingerprint: probe.fingerprint } : {}),
            };
          },
        );
        const savedCanvas = savedTask as CanvasTask & Task;
        const savedRoutine = savedCanvas.routine!;
        this.emit({
          type: "routine_event",
          taskId,
          taskTitle: savedCanvas.alias || savedCanvas.title,
          outcome: "waiting_approval",
          digest,
          shouldNotify: true,
          checkedAt,
          ...(nextRunAt ? { nextRunAt } : {}),
          routine: savedRoutine,
        });
        return {
          ok: true,
          taskId,
          outcome: "waiting_approval",
          task: savedCanvas,
          routine: savedRoutine,
          digest,
          shouldNotify: true,
        };
      }

      if (execResult.outcome === "no_change") {
        const nextFp = execResult.fingerprint ?? probe?.fingerprint;
        const { task: savedTask } = this.persistTaskMutation(
          taskId,
          found.partition,
          (t) => {
            if (!t.routine) return;
            t.routine = {
              ...t.routine,
              lastCheckedAt: checkedAt,
              ...(nextRunAt ? { nextRunAt } : {}),
              lastOutcome: "no_change",
              ...(nextFp ? { lastFingerprint: nextFp } : {}),
            };
          },
        );
        const savedCanvas = savedTask as CanvasTask & Task;
        const savedRoutine = savedCanvas.routine!;
        this.emit({
          type: "routine_event",
          taskId,
          taskTitle: savedCanvas.alias || savedCanvas.title,
          outcome: "no_change",
          ...(execResult.digest ? { digest: execResult.digest } : {}),
          shouldNotify: false,
          checkedAt,
          ...(nextRunAt ? { nextRunAt } : {}),
          routine: savedRoutine,
        });
        return {
          ok: true,
          taskId,
          outcome: "no_change",
          task: savedCanvas,
          routine: savedRoutine,
          ...(execResult.digest ? { digest: execResult.digest } : {}),
          shouldNotify: false,
        };
      }

      // Check proposedMutations & ActionConfirmCard / Mutation(...) under strict Tier 0
      const mutCheck = hasDisallowedUnattendedMutation(
        execResult.proposedMutations,
        this.env,
      );
      const rawCandidate =
        execResult.openuiProgram ?? execResult.markdown ?? execResult.rawOutput ?? "";
      if (mutCheck.blocked || containsUnattendedMutationMarkup(rawCandidate)) {
        const digest = (
          mutCheck.reason ||
          execResult.digest ||
          "Proposed action requires human approval before executing."
        ).slice(0, 220);
        const { task: savedTask } = this.persistTaskMutation(
          taskId,
          found.partition,
          (t) => {
            if (!t.routine) return;
            t.routine = {
              ...t.routine,
              lastCheckedAt: checkedAt,
              ...(nextRunAt ? { nextRunAt } : {}),
              lastOutcome: "waiting_approval",
              lastChangeDigest: digest,
              unreadUpdate: true,
            };
          },
        );
        const savedCanvas = savedTask as CanvasTask & Task;
        const savedRoutine = savedCanvas.routine!;
        this.emit({
          type: "routine_event",
          taskId,
          taskTitle: savedCanvas.alias || savedCanvas.title,
          outcome: "waiting_approval",
          digest,
          shouldNotify: true,
          checkedAt,
          ...(nextRunAt ? { nextRunAt } : {}),
          routine: savedRoutine,
        });
        return {
          ok: true,
          taskId,
          outcome: "waiting_approval",
          task: savedCanvas,
          routine: savedRoutine,
          digest,
          shouldNotify: true,
        };
      }

      // Parse <unapp_no_change/> or meta digest from raw output
      const parsedOut = parseRoutineAgentOutput(rawCandidate);
      if (parsedOut.isNoChange) {
        const nextFp = execResult.fingerprint ?? probe?.fingerprint;
        const { task: savedTask } = this.persistTaskMutation(
          taskId,
          found.partition,
          (t) => {
            if (!t.routine) return;
            t.routine = {
              ...t.routine,
              lastCheckedAt: checkedAt,
              ...(nextRunAt ? { nextRunAt } : {}),
              lastOutcome: "no_change",
              ...(nextFp ? { lastFingerprint: nextFp } : {}),
            };
          },
        );
        const savedCanvas = savedTask as CanvasTask & Task;
        const savedRoutine = savedCanvas.routine!;
        this.emit({
          type: "routine_event",
          taskId,
          taskTitle: savedCanvas.alias || savedCanvas.title,
          outcome: "no_change",
          ...(parsedOut.noChangeReason ? { digest: parsedOut.noChangeReason } : {}),
          shouldNotify: false,
          checkedAt,
          ...(nextRunAt ? { nextRunAt } : {}),
          routine: savedRoutine,
        });
        return {
          ok: true,
          taskId,
          outcome: "no_change",
          task: savedCanvas,
          routine: savedRoutine,
          ...(parsedOut.noChangeReason ? { digest: parsedOut.noChangeReason } : {}),
          shouldNotify: false,
        };
      }

      // Compute updated canvas content (in-place patch preservation for OpenUI!)
      let nextMode: "openui" | "markdown";
      let nextOpenuiProgram: string | undefined;
      let nextMarkdown: string | undefined;
      let nextTitle: string | undefined = execResult.title;

      if (execResult.mode === "openui" || execResult.openuiProgram) {
        nextMode = "openui";
        const incoming = parsedOut.cleanedBody || execResult.openuiProgram || "";
        nextOpenuiProgram = canvasTask.openuiProgram
          ? applyOpenUIPatch(canvasTask.openuiProgram, incoming).program
          : stripOpenUIModeDirective(incoming).trim();
      } else if (execResult.mode === "markdown" || execResult.markdown) {
        nextMode = "markdown";
        nextMarkdown = stripOpenUIModeDirective(
          parsedOut.cleanedBody || execResult.markdown || "",
        ).trim();
      } else {
        const cls = classifyStreamedOutput(parsedOut.cleanedBody, {
          fallbackTitle: canvasTask.title,
        });
        if (cls.kind === "openui") {
          nextMode = "openui";
          nextOpenuiProgram = canvasTask.openuiProgram
            ? applyOpenUIPatch(
                canvasTask.openuiProgram,
                cls.program,
                cls.evolutionMode,
              ).program
            : cls.program;
          nextTitle = nextTitle ?? cls.title;
        } else {
          nextMode = "markdown";
          nextMarkdown = cls.markdown;
          nextTitle = nextTitle ?? cls.title;
        }
      }

      // Semantic equality check: if canvas content didn't actually change, treat as no_change!
      const prevNorm = normalizeComparableCanvas(canvasTask);
      const nextNorm = normalizeComparableCanvas({
        mode: nextMode,
        openuiProgram: nextOpenuiProgram,
        markdown: nextMarkdown,
      });
      if (!nextNorm || nextNorm === prevNorm) {
        const nextFp = execResult.fingerprint ?? probe?.fingerprint;
        const { task: savedTask } = this.persistTaskMutation(
          taskId,
          found.partition,
          (t) => {
            if (!t.routine) return;
            t.routine = {
              ...t.routine,
              lastCheckedAt: checkedAt,
              ...(nextRunAt ? { nextRunAt } : {}),
              lastOutcome: "no_change",
              ...(nextFp ? { lastFingerprint: nextFp } : {}),
            };
          },
        );
        const savedCanvas = savedTask as CanvasTask & Task;
        const savedRoutine = savedCanvas.routine!;
        this.emit({
          type: "routine_event",
          taskId,
          taskTitle: savedCanvas.alias || savedCanvas.title,
          outcome: "no_change",
          shouldNotify: false,
          checkedAt,
          ...(nextRunAt ? { nextRunAt } : {}),
          routine: savedRoutine,
        });
        return {
          ok: true,
          taskId,
          outcome: "no_change",
          task: savedCanvas,
          routine: savedRoutine,
          shouldNotify: false,
        };
      }

      // Meaningful update! Update CanvasTask in-place + record checkpoint + append turn
      const digest = (
        execResult.digest ||
        parsedOut.changeDigest ||
        `Updated ${canvasTask.title}`
      ).slice(0, 220);
      const nextFp =
        execResult.fingerprint ?? probe?.fingerprint ?? sha256Short(nextNorm);

      const { task: savedTask } = this.persistTaskMutation(
        taskId,
        found.partition,
        (t) => {
          if (t.kind !== "canvas") return;
          // Preserve baseline checkpoint before first auto-update so timeline scrubber can diff prior vs updated
          if (!Array.isArray(t.checkpoints) || t.checkpoints.length === 0) {
            recordTaskCheckpoint(t, {
              summary: `${t.alias || t.title} · Before routine update`,
              snapshotSource: "pa",
              now: now.getTime() - 1,
            });
          }

          t.mode = nextMode;
          if (nextMode === "openui") {
            t.openuiProgram = nextOpenuiProgram;
            delete t.markdown;
          } else {
            t.markdown = nextMarkdown;
            delete t.openuiProgram;
          }
          if (nextTitle?.trim() && !t.alias) {
            t.title = nextTitle.trim();
          }

          const routineTurn: Turn = {
            id: `routine_${randomUUID().slice(0, 12)}`,
            user: `[Routine] ${routine.condition ? routine.condition : routine.intentPrompt || t.title}`,
            answer: digest,
            at: now.getTime(),
            author: "PA",
            receipt: true,
          };
          t.turns = [...(Array.isArray(t.turns) ? t.turns : []), routineTurn];

          if (t.routine) {
            t.routine = {
              ...t.routine,
              lastCheckedAt: checkedAt,
              lastUpdatedAt: checkedAt,
              ...(nextRunAt ? { nextRunAt } : {}),
              lastOutcome: "updated",
              lastChangeDigest: digest,
              unreadUpdate: true,
              lastFingerprint: nextFp,
            };
          }

          recordTaskCheckpoint(t, {
            summary: `Routine update · ${digest}`.slice(0, 120),
            snapshotSource: "pa",
            force: true,
            now: now.getTime(),
          });
        },
      );

      const savedCanvas = savedTask as CanvasTask & Task;
      const savedRoutine = savedCanvas.routine!;
      this.emit({
        type: "routine_event",
        taskId,
        taskTitle: savedCanvas.alias || savedCanvas.title,
        outcome: "updated",
        digest,
        shouldNotify: true,
        checkedAt,
        updatedAt: checkedAt,
        ...(nextRunAt ? { nextRunAt } : {}),
        routine: savedRoutine,
      });

      return {
        ok: true,
        taskId,
        outcome: "updated",
        task: savedCanvas,
        routine: savedRoutine,
        digest,
        shouldNotify: true,
      };
    } finally {
      clearTimeout(timeout);
      opts?.signal?.removeEventListener("abort", onParentAbort);
      leaseRelease?.();
      this.inFlightTasks.delete(taskId);
    }
  }

  /**
   * Scans all configured routines and executes any enabled routine whose `nextRunAt <= now`.
   */
  async tickDueRoutines(now = new Date()): Promise<RoutineRunResponse[]> {
    if (this.disposed) return [];
    const items = this.listRoutines();
    const nowMs = now.getTime();
    const results: RoutineRunResponse[] = [];

    for (const item of items) {
      if (this.disposed) break;
      if (!item.routine.enabled) continue;
      if (this.inFlightTasks.has(item.taskId)) continue;
      const dueMs = item.routine.nextRunAt
        ? Date.parse(item.routine.nextRunAt)
        : 0;
      if (Number.isFinite(dueMs) && dueMs > nowMs) continue;
      try {
        const res = await this.runRoutineOnce(item.taskId, {
          partition: item.partition,
          now,
          isBackgroundTick: true,
        });
        results.push(res);
      } catch {
        /* isolate per-task tick failures */
      }
    }
    return results;
  }
}
