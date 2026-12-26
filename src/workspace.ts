import { active, openTask, type Task, type Workspace } from "./model.ts";
import { inputs, term, type Discover } from "./discover.ts";

export const displayName = (t: Task) => t.alias || t.title;
export function archive(s: Workspace) {
  const t = active(s);
  if (!t) return;
  t.archived = Math.max(
    Date.now(),
    ...s.tasks.map((x) => (x.archived || 0) + 1),
  );
  s.active = "";
  const next = s.tasks.find((x) => !x.archived);
  if (next) openTask(s, next.id);
}
export const historyOf = (s: Workspace) =>
  s.tasks.filter((t) => t.archived).sort((a, b) => b.archived! - a.archived!);

// A refresh permission covers exactly one read recipe, never a mutable draft or a service grant.
export function recipe(t: Discover) {
  const p = t[t.mode];
  switch (t.view) {
    case "repos":
      return { tool: "repositories", args: { topic: p.query } } as const;
    case "web":
      return { tool: "webSearch", args: { q: p.query } } as const;
    case "shop":
      return {
        tool: "products",
        args: { q: term(p.query).q, store: p.store },
      } as const;
    case "nav":
      if (p.from.choice && p.to.choice)
        return {
          tool: "planRoute",
          args: { from: p.from.choice.point, to: p.to.choice.point },
        } as const;
  }
}
export function readKey(t: Task) {
  if (t.kind !== "discover") return;
  const r = recipe(t);
  if (r && inputs[r.tool].safeParse(r.args).success)
    return JSON.stringify([t.mode, r]);
}
export function defaultPin(t: Task): NonNullable<Task["pin"]> {
  const read = readKey(t);
  return read && t.kind === "discover" && t.view === "repos"
    ? { kind: "view", read }
    : { kind: t.kind === "mini" || t.kind === "list" ? "app" : "task" };
}
export function openHome(s: Workspace) {
  s.active = "";
  s.question = "";
  delete s.draftAgentId;
  delete s.draftModelId;
  delete s.draftEffort;
  delete s.draftLocalDir;
}

export function namedApp(s: Workspace, text: string) {
  const name = text
    .match(/^(?:open |launch |打开|启动)\s*(.+)$/i)?.[1]
    ?.trim()
    .toLowerCase();
  if (!name) return;
  const matches = s.tasks.filter(
    (t) => t.pin?.kind === "app" && displayName(t).toLowerCase() === name,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export type DeletedPAppEntry = {
  task: Task;
  index: number;
  wasActive: boolean;
};

export type DeletedPAppBatch = {
  entries: DeletedPAppEntry[];
  previousActive: string;
  label: string;
  deletedAt: number;
};

/**
 * Returns all unarchived, unpinned PApps in the current PA workspace (the exact
 * set eligible for `Recent` batch clear without touching any Pinned PApp).
 */
export function listUnpinnedRecentTasks(s: Workspace): Task[] {
  return s.tasks.filter((t) => !t.archived && !t.pin);
}

/**
 * Permanently removes one or more PApps from `s.tasks` and returns a lossless
 * snapshot batch for the 5-second Undo window.
 * If the currently active PApp is removed, activates the adjacent remaining
 * unarchived PApp (or clears `s.active` to return cleanly to the welcome screen).
 */
export function deleteTasks(
  s: Workspace,
  ids: readonly string[],
  now: number = Date.now(),
): DeletedPAppBatch | null {
  const idSet = new Set(ids.filter(Boolean));
  if (!idSet.size) return null;

  const previousActive = s.active;
  const openedOrderedBefore = s.tasks
    .filter((t) => !t.archived)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const activeVisualIdx = openedOrderedBefore.findIndex(
    (t) => t.id === previousActive,
  );

  const entries: DeletedPAppEntry[] = [];
  const remaining: Task[] = [];
  for (let i = 0; i < s.tasks.length; i++) {
    const task = s.tasks[i];
    if (idSet.has(task.id)) {
      entries.push({
        task: structuredClone(task),
        index: i,
        wasActive: task.id === previousActive,
      });
    } else {
      remaining.push(task);
    }
  }
  if (!entries.length) return null;

  s.tasks = remaining;

  if (idSet.has(previousActive)) {
    const remainingOrdered = remaining
      .filter((t) => !t.archived)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    if (remainingOrdered.length > 0) {
      let nextActive: Task | undefined;
      if (activeVisualIdx >= 0) {
        // Pick the nearest surviving item after the deleted position, or before it
        for (let i = activeVisualIdx + 1; i < openedOrderedBefore.length; i++) {
          const cand = openedOrderedBefore[i];
          if (!idSet.has(cand.id)) {
            nextActive = cand;
            break;
          }
        }
        if (!nextActive) {
          for (let i = activeVisualIdx - 1; i >= 0; i--) {
            const cand = openedOrderedBefore[i];
            if (!idSet.has(cand.id)) {
              nextActive = cand;
              break;
            }
          }
        }
      }
      const chosen = nextActive ?? remainingOrdered[0];
      openTask(s, chosen.id);
    } else {
      s.active = "";
      s.question = "";
    }
  }

  const label =
    entries.length === 1 ? displayName(entries[0].task) : String(entries.length);

  return {
    entries,
    previousActive,
    label,
    deletedAt: now,
  };
}

/**
 * Removes all unpinned `Recent` PApps in the current PA while keeping every
 * `Pinned` PApp (and archived history) intact.
 */
export function clearUnpinnedRecentTasks(
  s: Workspace,
  now: number = Date.now(),
): DeletedPAppBatch | null {
  const targets = listUnpinnedRecentTasks(s).map((t) => t.id);
  if (!targets.length) return null;
  return deleteTasks(s, targets, now);
}

/**
 * Losslessly restores a previously deleted PApp batch (including pin state,
 * datasets, checkpoints/bookmarks, position, and previous active selection).
 */
export function restoreDeletedTasks(
  s: Workspace,
  batch: DeletedPAppBatch,
): void {
  if (!batch.entries.length) return;
  const existingIds = new Set(s.tasks.map((t) => t.id));
  const sorted = [...batch.entries].sort((a, b) => a.index - b.index);
  for (const entry of sorted) {
    if (existingIds.has(entry.task.id)) continue;
    const restored = structuredClone(entry.task);
    const insertAt = Math.min(Math.max(0, entry.index), s.tasks.length);
    s.tasks.splice(insertAt, 0, restored);
    existingIds.add(restored.id);
  }
  if (
    batch.previousActive &&
    s.tasks.some((t) => t.id === batch.previousActive && !t.archived)
  ) {
    s.active = batch.previousActive;
    s.question = "";
  }
}
