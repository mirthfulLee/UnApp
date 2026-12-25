import { local } from "./i18n.ts";
import {
  openTask,
  uid,
  type Task,
  type TaskCheckpoint,
  type TaskForkOrigin,
  type Workspace,
} from "./model.ts";
import { compile, type Mini } from "./studio.ts";

export const MAX_AUTO_CHECKPOINTS = 12;

function taskTitle(task: Task): string {
  return (task.alias || task.title || "").trim() || local("Untitled", "未命名");
}

/**
 * Extracts compact UI choice state (filters, sorting, layout, active query)
 * for display in history/bookmark metadata.
 */
export function extractUiChoices(task: Task): Record<string, unknown> {
  if (task.kind === "mini") {
    return {
      ...(task.layout ? { layout: task.layout } : {}),
      ...(task.order ? { order: task.order } : {}),
      ...(task.month ? { month: task.month } : {}),
      ...(task.search ? { search: task.search } : {}),
      ...(task.limit ? { limit: task.limit } : {}),
      ...(task.filter && Object.keys(task.filter).length
        ? { filter: structuredClone(task.filter) }
        : {}),
    };
  }
  if (task.kind === "list") {
    return { filter: task.filter, itemCount: task.items.length };
  }
  if (task.kind === "plan") {
    return { status: task.status, date: task.date, choice: structuredClone(task.choice) };
  }
  if (task.kind === "discover") {
    const p = task[task.mode];
    return {
      mode: task.mode,
      view: task.view,
      query: p.query,
      ...(p.budget ? { budget: p.budget } : {}),
      ...(p.sort ? { sort: p.sort } : {}),
    };
  }
  return { kind: task.kind };
}

/**
 * Builds a clean, non-recursive snapshot payload of a task at the current moment.
 * Strips recursive `checkpoints` / `forkedFrom` and ephemeral draft input/edit state.
 */
export function buildTaskSnapshot(task: Task): Record<string, unknown> {
  const cloned = structuredClone(task) as Record<string, unknown>;
  delete cloned.checkpoints;
  delete cloned.forkedFrom;
  delete cloned.pin;
  delete cloned.archived;
  delete cloned.position;
  cloned.input = "";
  if (cloned.kind === "list") {
    delete cloned.edit;
  }
  return cloned;
}

export function getTaskCheckpoints(task: Task): TaskCheckpoint[] {
  if (!Array.isArray(task.checkpoints)) return [];
  return task.checkpoints.filter(
    (cp): cp is TaskCheckpoint =>
      Boolean(
        cp &&
          typeof cp.id === "string" &&
          typeof cp.createdAt === "number" &&
          Number.isFinite(cp.createdAt) &&
          cp.snapshot &&
          typeof cp.snapshot === "object",
      ),
  );
}

export function getTaskBookmarks(task: Task): TaskCheckpoint[] {
  return getTaskCheckpoints(task).filter(
    (cp) => typeof cp.bookmarkName === "string" && cp.bookmarkName.trim().length > 0,
  );
}

/**
 * Enforces the bounded rolling cap (`MAX_AUTO_CHECKPOINTS` = 12) ONLY on
 * unbookmarked automatic checkpoints. Named bookmarks are NEVER evicted.
 */
export function pruneTaskCheckpoints(
  checkpoints: readonly TaskCheckpoint[],
  maxAuto: number = MAX_AUTO_CHECKPOINTS,
): TaskCheckpoint[] {
  const unbookmarkedIds: string[] = [];
  for (const cp of checkpoints) {
    if (!cp.bookmarkName?.trim()) {
      unbookmarkedIds.push(cp.id);
    }
  }
  if (unbookmarkedIds.length <= maxAuto) {
    return [...checkpoints];
  }
  const evictCount = unbookmarkedIds.length - maxAuto;
  const toEvict = new Set(unbookmarkedIds.slice(0, evictCount));
  return checkpoints.filter((cp) => !toEvict.has(cp.id));
}

function defaultCheckpointSummary(task: Task): string {
  if (task.kind === "list") {
    const done = task.items.filter((i) => i.done).length;
    return `${taskTitle(task)} · ${done}/${task.items.length}`;
  }
  if (task.kind === "mini") {
    return `${taskTitle(task)} · ${task.rows.length} ${local("items", "条记录")}`;
  }
  if (task.kind === "plan") {
    return `${taskTitle(task)} · ${task.choice.date} ${task.choice.start}`;
  }
  if (task.kind === "discover") {
    const p = task[task.mode];
    return [taskTitle(task), p.query || p.to.q].filter(Boolean).join(" · ");
  }
  return taskTitle(task);
}

/**
 * Appends a lightweight checkpoint snapshot to `task.checkpoints`, pruning
 * unbookmarked automatic checkpoints past the 12-item cap while preserving all
 * named bookmarks permanently.
 */
export function recordTaskCheckpoint(
  task: Task,
  opts?: {
    summary?: string;
    bookmarkName?: string;
    force?: boolean;
    now?: number;
  },
): TaskCheckpoint {
  const existing = getTaskCheckpoints(task);
  const now = opts?.now ?? Date.now();
  const snapshot = buildTaskSnapshot(task);
  const turnCount = Array.isArray(task.turns) ? task.turns.length : 0;
  const cleanBookmark = opts?.bookmarkName?.trim().slice(0, 60) || undefined;
  const summary = (opts?.summary?.trim() || defaultCheckpointSummary(task)).slice(0, 120);

  // Deduplicate consecutive identical unbookmarked snapshots unless forced or bookmarking
  const last = existing.at(-1);
  if (
    !opts?.force &&
    !cleanBookmark &&
    last &&
    !last.bookmarkName?.trim() &&
    JSON.stringify(last.snapshot) === JSON.stringify(snapshot)
  ) {
    last.createdAt = now;
    last.turnCount = turnCount;
    last.summary = summary;
    task.checkpoints = pruneTaskCheckpoints(existing);
    return last;
  }

  const cp: TaskCheckpoint = {
    id: uid(),
    createdAt: now,
    turnCount,
    summary,
    uiChoices: extractUiChoices(task),
    snapshot,
    ...(cleanBookmark ? { bookmarkName: cleanBookmark, bookmarkedAt: now } : {}),
  };

  task.checkpoints = pruneTaskCheckpoints([...existing, cp]);
  return cp;
}

/**
 * Names an existing checkpoint as a permanent bookmark, OR captures the current
 * task state as a new permanent named bookmark when `checkpointId` is omitted.
 */
export function bookmarkTaskState(
  task: Task,
  bookmarkName: string,
  checkpointId?: string,
  now: number = Date.now(),
): TaskCheckpoint | null {
  const clean = bookmarkName.trim().slice(0, 60);
  if (!clean) return null;

  const list = getTaskCheckpoints(task);
  if (checkpointId) {
    const found = list.find((cp) => cp.id === checkpointId);
    if (!found) return null;
    found.bookmarkName = clean;
    found.bookmarkedAt = found.bookmarkedAt ?? now;
    task.checkpoints = pruneTaskCheckpoints(list);
    return found;
  }

  // If latest checkpoint is unbookmarked and matches current state, promote it
  const snapshot = buildTaskSnapshot(task);
  const last = list.at(-1);
  if (
    last &&
    !last.bookmarkName?.trim() &&
    JSON.stringify(last.snapshot) === JSON.stringify(snapshot)
  ) {
    last.bookmarkName = clean;
    last.bookmarkedAt = now;
    task.checkpoints = pruneTaskCheckpoints(list);
    return last;
  }

  return recordTaskCheckpoint(task, { bookmarkName: clean, force: true, now });
}

export function renameTaskBookmark(
  task: Task,
  checkpointId: string,
  nextName: string,
): boolean {
  const clean = nextName.trim().slice(0, 60);
  if (!clean) return false;
  const list = getTaskCheckpoints(task);
  const target = list.find((cp) => cp.id === checkpointId);
  if (!target) return false;
  target.bookmarkName = clean;
  target.bookmarkedAt = target.bookmarkedAt ?? Date.now();
  task.checkpoints = list;
  return true;
}

export function removeTaskBookmark(task: Task, checkpointId: string): boolean {
  const list = getTaskCheckpoints(task);
  const target = list.find((cp) => cp.id === checkpointId);
  if (!target) return false;
  delete target.bookmarkName;
  delete target.bookmarkedAt;
  task.checkpoints = pruneTaskCheckpoints(list);
  return true;
}

/**
 * Rebuilds a lossless read-only preview Task from a saved checkpoint snapshot.
 * Preserves `liveTask.id` and `checkpoints` metadata without mutating `liveTask`.
 */
export function materializeCheckpointTask(
  liveTask: Task,
  checkpoint: TaskCheckpoint,
): Task {
  const restored = structuredClone(checkpoint.snapshot) as Task;
  restored.id = liveTask.id;
  restored.checkpoints = liveTask.checkpoints;
  if (liveTask.forkedFrom) restored.forkedFrom = liveTask.forkedFrom;
  if (restored.kind === "mini") {
    const mini = restored as Mini;
    const rootSpec = mini.surface?.[1]?.updateComponents?.components?.[0]?.spec;
    if (rootSpec) {
      mini.surface = compile(liveTask.id, rootSpec);
    }
  }
  return restored;
}

/**
 * Generates a unique branch title avoiding collisions with existing tasks
 * (e.g., "Budget · Branch", "Budget · Branch 2").
 */
export function generateForkTitle(
  baseTitle: string,
  existingTitles: Iterable<string>,
  suffix: string = local("Branch", "分支"),
): string {
  const cleanBase = baseTitle.trim() || local("Untitled", "未命名");
  const taken = new Set(Array.from(existingTitles, (x) => x.trim().toLowerCase()));
  const first = `${cleanBase} · ${suffix}`;
  if (!taken.has(first.toLowerCase())) return first;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${cleanBase} · ${suffix} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${cleanBase} · ${suffix} ${Date.now()}`;
}

/**
 * Deep-clones a task (from its latest live state, a history checkpoint, or a
 * named bookmark) into an independent new task inside `s.tasks` (Recent).
 * Preserves window `{ agentId, modelId, effort, localDir }`, datasets, UI
 * filters/sorts, and sliced conversation turns up to that step.
 */
export function forkTaskFromWorkspace(
  s: Workspace,
  sourceTaskId: string,
  opts?: {
    checkpointId?: string;
    open?: boolean;
    now?: number;
  },
): Task | null {
  const source = s.tasks.find((t) => t.id === sourceTaskId);
  if (!source) return null;

  const checkpoints = getTaskCheckpoints(source);
  const cp = opts?.checkpointId
    ? checkpoints.find((c) => c.id === opts.checkpointId)
    : undefined;
  if (opts?.checkpointId && !cp) return null;

  const rawSource = cp ? cp.snapshot : buildTaskSnapshot(source);
  const cloned = structuredClone(rawSource) as Task;
  const newId = uid();
  cloned.id = newId;
  delete cloned.checkpoints;
  delete cloned.pin;
  delete cloned.archived;
  delete cloned.position;
  cloned.input = "";
  cloned.note = "";

  // Preserve per-window agent/model/effort/localDir from snapshot or source
  const agentId = cloned.agentId ?? source.agentId;
  const modelId = cloned.modelId ?? source.modelId;
  const effort = cloned.effort ?? source.effort;
  const localDir = cloned.localDir ?? source.localDir;
  if (agentId) cloned.agentId = agentId;
  if (modelId) cloned.modelId = modelId;
  if (effort) cloned.effort = effort;
  if (localDir) cloned.localDir = localDir;

  // Slice conversation history up to the forked step
  const baseTurns = Array.isArray(cloned.turns)
    ? cloned.turns
    : Array.isArray(source.turns)
      ? structuredClone(source.turns)
      : [];
  if (cp) {
    cloned.turns = baseTurns.slice(0, Math.max(0, cp.turnCount));
  } else if (baseTurns.length) {
    cloned.turns = baseTurns;
  }

  // Generate unique non-colliding branch title
  const parentTitle = taskTitle(source);
  const existingTitles = s.tasks.map((t) => taskTitle(t));
  const nextTitle = generateForkTitle(parentTitle, existingTitles);

  if (cloned.kind === "list") {
    cloned.title = nextTitle;
    delete cloned.alias;
    delete cloned.edit;
  } else if (cloned.kind === "mini") {
    const mini = cloned as Mini;
    const rootSpec = mini.surface?.[1]?.updateComponents?.components?.[0]?.spec;
    if (rootSpec) {
      mini.surface = compile(newId, rootSpec);
    }
    mini.title = nextTitle;
    cloned.alias = nextTitle;
  } else {
    cloned.title = nextTitle;
    cloned.alias = nextTitle;
  }

  const origin: TaskForkOrigin = {
    taskId: source.id,
    title: parentTitle,
    ...(cp?.bookmarkName
      ? { label: cp.bookmarkName }
      : cp
        ? { label: cp.summary }
        : {}),
    ...(cp ? { checkpointId: cp.id } : {}),
    at: opts?.now ?? Date.now(),
  };
  cloned.forkedFrom = origin;

  // Seed the forked branch with its initial checkpoint
  recordTaskCheckpoint(cloned, {
    summary: local(`Forked from ${parentTitle}`, `分叉自：${parentTitle}`),
    force: true,
    now: opts?.now ?? Date.now(),
  });

  const maxPos = Math.max(0, ...s.tasks.map((t) => t.position ?? 0));
  cloned.position = maxPos + 1;
  s.tasks.push(cloned);

  if (opts?.open !== false) {
    openTask(s, cloned.id);
  }
  return cloned;
}
