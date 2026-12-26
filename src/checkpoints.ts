import { local } from "./i18n.ts";
import {
  uid,
  type SnapshotSource,
  type Task,
  type TaskCheckpoint,
} from "./model.ts";
import { compile, type Mini } from "./studio.ts";

export const MAX_AUTO_CHECKPOINTS = 12;

export function getCheckpointSnapshotName(cp: TaskCheckpoint): string | undefined {
  const raw = cp.snapshotName ?? cp.bookmarkName;
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return trimmed || undefined;
}

export function getCheckpointSnapshotAt(cp: TaskCheckpoint): number {
  return cp.snapshotAt ?? cp.bookmarkedAt ?? cp.createdAt;
}

export function getCheckpointSnapshotSource(cp: TaskCheckpoint): SnapshotSource {
  return cp.snapshotSource === "pa" ? "pa" : "user";
}

export function isNamedSnapshot(cp: TaskCheckpoint): boolean {
  return Boolean(getCheckpointSnapshotName(cp));
}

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
  delete cloned.lastPaAutoSnapshot;
  delete cloned.building;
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

export function getTaskSnapshots(task: Task): TaskCheckpoint[] {
  return getTaskCheckpoints(task).filter((cp) => isNamedSnapshot(cp));
}

/** Backwards-compatible alias for `getTaskSnapshots`. */
export const getTaskBookmarks = getTaskSnapshots;

/**
 * Enforces the bounded rolling cap (`MAX_AUTO_CHECKPOINTS` = 12) ONLY on
 * unnamed automatic checkpoints. Named snapshots (user & PA) are NEVER evicted.
 */
export function pruneTaskCheckpoints(
  checkpoints: readonly TaskCheckpoint[],
  maxAuto: number = MAX_AUTO_CHECKPOINTS,
): TaskCheckpoint[] {
  const unnamedIds: string[] = [];
  for (const cp of checkpoints) {
    if (!isNamedSnapshot(cp)) {
      unnamedIds.push(cp.id);
    }
  }
  if (unnamedIds.length <= maxAuto) {
    return [...checkpoints];
  }
  const evictCount = unnamedIds.length - maxAuto;
  const toEvict = new Set(unnamedIds.slice(0, evictCount));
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
    snapshotName?: string;
    snapshotSource?: SnapshotSource;
    snapshotNote?: string;
    /** Legacy alias for `snapshotName`. */
    bookmarkName?: string;
    force?: boolean;
    now?: number;
  },
): TaskCheckpoint {
  const existing = getTaskCheckpoints(task);
  const now = opts?.now ?? Date.now();
  const snapshot = buildTaskSnapshot(task);
  const turnCount = Array.isArray(task.turns) ? task.turns.length : 0;
  const cleanName =
    (opts?.snapshotName ?? opts?.bookmarkName)?.trim().slice(0, 60) || undefined;
  const cleanNote = opts?.snapshotNote?.trim().slice(0, 120) || undefined;
  const summary = (opts?.summary?.trim() || defaultCheckpointSummary(task)).slice(0, 120);

  // Deduplicate consecutive identical unnamed snapshots unless forced or naming
  const last = existing.at(-1);
  if (
    !opts?.force &&
    !cleanName &&
    last &&
    !isNamedSnapshot(last) &&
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
    ...(cleanName
      ? {
          snapshotName: cleanName,
          snapshotAt: now,
          snapshotSource: opts?.snapshotSource ?? "user",
          ...(cleanNote ? { snapshotNote: cleanNote } : {}),
          bookmarkName: cleanName,
          bookmarkedAt: now,
        }
      : {}),
  };

  task.checkpoints = pruneTaskCheckpoints([...existing, cp]);
  return cp;
}

/**
 * Names an existing checkpoint as a permanent snapshot, OR captures the current
 * task state as a new permanent named snapshot when `checkpointId` is omitted.
 */
export function saveTaskSnapshot(
  task: Task,
  snapshotName: string,
  opts?: {
    checkpointId?: string;
    source?: SnapshotSource;
    note?: string;
    summary?: string;
    now?: number;
  },
): TaskCheckpoint | null {
  const clean = snapshotName.trim().slice(0, 60);
  if (!clean) return null;
  const now = opts?.now ?? Date.now();
  const source: SnapshotSource = opts?.source ?? "user";
  const cleanNote = opts?.note?.trim().slice(0, 120) || undefined;

  const list = getTaskCheckpoints(task);
  if (opts?.checkpointId) {
    const found = list.find((cp) => cp.id === opts.checkpointId);
    if (!found) return null;
    found.snapshotName = clean;
    found.snapshotAt = found.snapshotAt ?? found.bookmarkedAt ?? now;
    found.snapshotSource = found.snapshotSource ?? source;
    if (cleanNote) found.snapshotNote = cleanNote;
    found.bookmarkName = clean;
    found.bookmarkedAt = found.bookmarkedAt ?? found.snapshotAt;
    task.checkpoints = pruneTaskCheckpoints(list);
    return found;
  }

  // If latest checkpoint is unnamed and matches current state, promote it
  const snapshot = buildTaskSnapshot(task);
  const last = list.at(-1);
  if (
    last &&
    !isNamedSnapshot(last) &&
    JSON.stringify(last.snapshot) === JSON.stringify(snapshot)
  ) {
    last.snapshotName = clean;
    last.snapshotAt = now;
    last.snapshotSource = source;
    if (cleanNote) last.snapshotNote = cleanNote;
    last.bookmarkName = clean;
    last.bookmarkedAt = now;
    task.checkpoints = pruneTaskCheckpoints(list);
    return last;
  }

  return recordTaskCheckpoint(task, {
    summary: opts?.summary,
    snapshotName: clean,
    snapshotSource: source,
    snapshotNote: cleanNote,
    force: true,
    now,
  });
}

/** Backwards-compatible alias for `saveTaskSnapshot`. */
export function bookmarkTaskState(
  task: Task,
  bookmarkName: string,
  checkpointId?: string,
  now: number = Date.now(),
): TaskCheckpoint | null {
  return saveTaskSnapshot(task, bookmarkName, {
    checkpointId,
    source: "user",
    now,
  });
}

export function renameTaskSnapshot(
  task: Task,
  checkpointId: string,
  nextName: string,
): boolean {
  const clean = nextName.trim().slice(0, 60);
  if (!clean) return false;
  const list = getTaskCheckpoints(task);
  const target = list.find((cp) => cp.id === checkpointId);
  if (!target) return false;
  const now = Date.now();
  target.snapshotName = clean;
  target.snapshotAt = target.snapshotAt ?? target.bookmarkedAt ?? now;
  target.bookmarkName = clean;
  target.bookmarkedAt = target.bookmarkedAt ?? target.snapshotAt;
  if (task.lastPaAutoSnapshot?.checkpointId === checkpointId) {
    task.lastPaAutoSnapshot = { ...task.lastPaAutoSnapshot, title: clean };
  }
  task.checkpoints = list;
  return true;
}

/** Backwards-compatible alias for `renameTaskSnapshot`. */
export const renameTaskBookmark = renameTaskSnapshot;

export function removeTaskSnapshot(task: Task, checkpointId: string): boolean {
  const list = getTaskCheckpoints(task);
  const target = list.find((cp) => cp.id === checkpointId);
  if (!target) return false;
  delete target.snapshotName;
  delete target.snapshotAt;
  delete target.snapshotSource;
  delete target.snapshotNote;
  delete target.bookmarkName;
  delete target.bookmarkedAt;
  if (task.lastPaAutoSnapshot?.checkpointId === checkpointId) {
    delete task.lastPaAutoSnapshot;
  }
  task.checkpoints = pruneTaskCheckpoints(list);
  return true;
}

/** Backwards-compatible alias for `removeTaskSnapshot`. */
export const removeTaskBookmark = removeTaskSnapshot;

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
