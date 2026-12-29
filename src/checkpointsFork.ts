import { local } from "./i18n.ts";
import {
  openTask,
  uid,
  type Task,
  type TaskForkOrigin,
  type Workspace,
} from "./model.ts";
import {
  buildTaskSnapshot,
  getCheckpointSnapshotName,
  getTaskCheckpoints,
  recordTaskCheckpoint,
} from "./checkpoints.ts";
import { compile, type Mini } from "./studio.ts";

function taskTitle(task: Task): string {
  return (task.alias || task.title || "").trim() || local("Untitled", "未命名");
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
 * named snapshot) into an independent new task inside `s.tasks` (Recent).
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
  delete cloned.backendSession;
  delete cloned.contextUsage;
  delete cloned.pin;
  delete cloned.archived;
  delete cloned.position;
  cloned.input = "";
  cloned.note = "";

  const agentId = cloned.agentId ?? source.agentId;
  const modelId = cloned.modelId ?? source.modelId;
  const effort = cloned.effort ?? source.effort;
  const localDir = cloned.localDir ?? source.localDir;
  if (agentId) cloned.agentId = agentId;
  if (modelId) cloned.modelId = modelId;
  if (effort) cloned.effort = effort;
  if (localDir) cloned.localDir = localDir;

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

  const cpName = cp ? getCheckpointSnapshotName(cp) : undefined;
  const origin: TaskForkOrigin = {
    taskId: source.id,
    title: parentTitle,
    ...(cpName ? { label: cpName } : cp ? { label: cp.summary } : {}),
    ...(cp ? { checkpointId: cp.id } : {}),
    at: opts?.now ?? Date.now(),
  };
  cloned.forkedFrom = origin;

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
