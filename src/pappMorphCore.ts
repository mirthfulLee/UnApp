import {
  buildTaskSnapshot,
  getCheckpointSnapshotName,
  getTaskCheckpoints,
  isNamedSnapshot,
  saveTaskSnapshot,
} from "./checkpoints.ts";
import { iso, type Task, type TaskCheckpoint } from "./model.ts";
import { smartTruncate } from "./smartTruncate.ts";
import { tree, type Mini, type Row, type Spec } from "./studio.ts";

export type EvolutionMode = "refine" | "morph";

export type EvolutionMeta = {
  mode: EvolutionMode;
  proactiveSnapshotTitle?: string;
  proactiveSnapshotNote?: string;
};

const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}<>]/gu;

function safeSpecOf(task: Task): Spec | null {
  if (task.kind !== "mini") return null;
  try {
    return tree(task).spec;
  } catch {
    return task.surface?.[1]?.updateComponents?.components?.[0]?.spec ?? null;
  }
}

/**
 * Computes structural replacement ratio [0..1] between two Mini specs.
 */
export function computeSpecReplacementRatio(before: Spec, after: Spec): number {
  const beforeIds = new Set(before.fields.map((f) => f.id));
  const afterIds = new Set(after.fields.map((f) => f.id));
  let sharedFields = 0;
  for (const id of beforeIds) {
    if (afterIds.has(id)) sharedFields += 1;
  }
  const fieldReplaceRatio =
    1 - sharedFields / Math.max(beforeIds.size, afterIds.size, 1);

  const beforeMetrics = new Set(before.metrics.map((m) => m.id));
  const afterMetrics = new Set(after.metrics.map((m) => m.id));
  let sharedMetrics = 0;
  for (const id of beforeMetrics) {
    if (afterMetrics.has(id)) sharedMetrics += 1;
  }
  const metricReplaceRatio =
    1 - sharedMetrics / Math.max(beforeMetrics.size, afterMetrics.size, 1);

  const moduleChanges =
    (Boolean(before.chart) !== Boolean(after.chart) ? 1 : 0) +
    (Boolean(before.limit) !== Boolean(after.limit) ? 1 : 0) +
    (Boolean(before.progress) !== Boolean(after.progress) ? 1 : 0) +
    (before.layout !== after.layout ? 1 : 0);

  const combined =
    fieldReplaceRatio * 0.75 +
    Math.min(1, metricReplaceRatio * 0.7 + moduleChanges * 0.15) * 0.25;
  return Math.max(fieldReplaceRatio, combined);
}

/**
 * Detects whether an update to an existing rendered PApp constitutes a bold morph
 * (warranting a PA proactive auto-snapshot before overwriting) vs a same-phase refine.
 */
export function detectStructuralMorph(
  beforeTask: Task,
  afterTask: Task,
  explicitMeta?: EvolutionMeta,
): { isMorph: boolean; reason: string } {
  if (beforeTask.building) {
    return { isMorph: false, reason: "initial_build" };
  }
  if (explicitMeta?.mode === "morph") {
    return { isMorph: true, reason: "explicit_morph" };
  }
  if (explicitMeta?.proactiveSnapshotTitle?.trim()) {
    return { isMorph: true, reason: "explicit_snapshot_title" };
  }
  if (beforeTask.kind !== afterTask.kind) {
    return { isMorph: true, reason: "task_kind_switch" };
  }
  if (beforeTask.kind === "mini" && afterTask.kind === "mini") {
    if (Boolean(beforeTask.research) !== Boolean(afterTask.research)) {
      return { isMorph: true, reason: "briefing_studio_switch" };
    }
    const beforeArch = beforeTask.archetype?.id ?? "";
    const afterArch = afterTask.archetype?.id ?? "";
    if (beforeArch !== afterArch && (beforeArch || afterArch)) {
      return { isMorph: true, reason: "archetype_switch" };
    }
    const beforeSpec = safeSpecOf(beforeTask);
    const afterSpec = safeSpecOf(afterTask);
    if (beforeSpec && afterSpec && computeSpecReplacementRatio(beforeSpec, afterSpec) >= 0.7) {
      return { isMorph: true, reason: "root_structure_replaced" };
    }
  }
  return { isMorph: false, reason: "refine" };
}

/**
 * Derives a clean, concise semantic snapshot title (<= 28 chars) for PA proactive
 * auto-snapshots before a bold morph.
 */
export function deriveProactiveSnapshotTitle(
  outgoingTask: Task,
  explicitTitle?: string,
  lang: "en" | "zh" = "zh",
): string {
  const clean = (s: string) =>
    smartTruncate(s.replace(CONTROL_CHARS_RE, "").replace(/\s+/g, " ").trim(), 28);

  if (explicitTitle?.trim()) {
    const t = clean(explicitTitle);
    if (t) return t;
  }
  if (
    (outgoingTask.kind === "mini" || outgoingTask.kind === "decision") &&
    outgoingTask.research?.headline
  ) {
    const t = clean(outgoingTask.research.headline);
    if (t) return t;
  }
  const baseTitle = clean(outgoingTask.alias || outgoingTask.title || "");
  if (baseTitle) return baseTitle;
  return lang === "zh" ? "上一阶段快照" : "Previous Stage";
}

/**
 * Automatically saves a permanent PA snapshot (`snapshotSource: "pa"`) of `outgoingTask`
 * before a bold morph overwrites it, attaching provenance metadata onto `targetTask`.
 */
export function autoSnapshotBeforeMorph(
  targetTask: Task,
  outgoingTask: Task,
  opts?: {
    title?: string;
    note?: string;
    lang?: "en" | "zh";
    now?: number;
  },
): TaskCheckpoint | null {
  if (outgoingTask.building) return null;
  const now = opts?.now ?? Date.now();
  const lang = opts?.lang ?? "zh";
  const title = deriveProactiveSnapshotTitle(outgoingTask, opts?.title, lang);
  const note =
    opts?.note?.trim().slice(0, 120) ||
    (lang === "zh"
      ? "形态跃迁前由 PA 自动保存"
      : "Auto-saved by PA before interface morph");

  const scratch = structuredClone(outgoingTask);
  const existing = getTaskCheckpoints(scratch);
  const currentSnap = buildTaskSnapshot(scratch);
  const last = existing.at(-1);

  if (
    last &&
    isNamedSnapshot(last) &&
    JSON.stringify(last.snapshot) === JSON.stringify(currentSnap)
  ) {
    targetTask.checkpoints = existing;
    targetTask.lastPaAutoSnapshot = {
      checkpointId: last.id,
      title: getCheckpointSnapshotName(last) ?? title,
      createdAt: last.snapshotAt ?? last.createdAt,
      ...(last.snapshotNote ? { note: last.snapshotNote } : {}),
    };
    return last;
  }

  const saved = saveTaskSnapshot(scratch, title, {
    source: "pa",
    note,
    summary: title,
    now,
  });
  if (!saved) return null;

  targetTask.checkpoints = scratch.checkpoints;
  targetTask.lastPaAutoSnapshot = {
    checkpointId: saved.id,
    title: getCheckpointSnapshotName(saved) ?? title,
    createdAt: saved.snapshotAt ?? now,
    ...(saved.snapshotNote ? { note: saved.snapshotNote } : {}),
  };
  return saved;
}

/**
 * Best-effort row migration when morphing a non-research Mini PApp into a new Spec.
 */
export function migrateMiniRowsForMorph(outgoing: Mini, nextSpec: Spec): Row[] {
  if (!outgoing.rows.length || !nextSpec.fields.length) return [];
  const oldSpec = safeSpecOf(outgoing);
  const oldFirstId = oldSpec?.fields[0]?.id;
  const newFirst = nextSpec.fields[0];
  const today = iso();

  return outgoing.rows.slice(0, 200).map((row) => {
    const values: Record<string, string> = {};
    for (const f of nextSpec.fields) {
      const direct = row.values[f.id];
      if (direct !== undefined && direct !== "") {
        values[f.id] =
          f.type === "choice"
            ? f.options.includes(direct)
              ? direct
              : (f.options[0] ?? "")
            : direct;
        continue;
      }
      if (f.id === newFirst.id && oldFirstId && row.values[oldFirstId]) {
        values[f.id] = row.values[oldFirstId];
      } else if (f.required) {
        if (f.type === "choice") values[f.id] = f.options[0] ?? "";
        else if (f.type === "date") values[f.id] = today;
        else if (f.type === "text")
          values[f.id] = (oldFirstId ? row.values[oldFirstId] : "") || "Item";
        else values[f.id] = "0";
      }
    }
    return { id: row.id, values };
  });
}
