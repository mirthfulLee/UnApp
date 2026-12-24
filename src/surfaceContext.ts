import { z } from "zod/v4";
import { active, type Task, type Workspace } from "./model.ts";
import { recordedTurns } from "./transcript.ts";
import { readChoices, resolveDefaults, type ChoiceApp } from "./uiChoices.ts";
import {
  archetypeIds,
  overlayKinds,
  type ArchetypeId,
  type OverlayKind,
} from "./ui/protocol.ts";
import {
  CONTROL_MARKUP_RE,
  FORBIDDEN_PERMISSION_KEYS,
  FORBIDDEN_VIEW_DATA_KEYS,
  isPrototypeKey,
  safeIdSchema,
  stripControlMarkup,
  walkSafePayload,
} from "./ui/guards.ts";
import { viewportClassSchema, type ViewportClass } from "./ui/responsive.ts";
import { tree } from "./studio.ts";

export const MAX_SURFACE_RECENT_TURNS = 4;
export const MAX_SURFACE_TURN_CHARS = 120;
export const MAX_SURFACE_CONTEXT_BYTES = 2400;

const SECRET_PATTERN_RE =
  /(?:sk-[a-zA-Z0-9_-]{8,}|gh[pousr]_[a-zA-Z0-9]{8,}|github_pat_[a-zA-Z0-9_]{8,}|Bearer\s+[a-zA-Z0-9._-]{8,}|AIza[a-zA-Z0-9_-]{16,}|(?:api[_-]?key|auth[_-]?token|password|secret)\s*[:=]\s*\S+)/gi;

export function redactSensitiveText(raw: string, maxLen: number): string {
  const redacted = raw.replace(SECRET_PATTERN_RE, "[REDACTED]");
  return stripControlMarkup(redacted, maxLen);
}

const safeShortText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !CONTROL_MARKUP_RE.test(v), "Control characters or markup forbidden");

export const activeSurfaceViewSchema = z.strictObject({
  viewId: safeIdSchema(32, /^[a-z][a-zA-Z0-9_-]{0,31}$/),
  overlayKind: z.enum(overlayKinds).optional(),
  overlayViewId: safeIdSchema(32, /^[a-z][a-zA-Z0-9_-]{0,31}$/).optional(),
});

export const selectedItemSummarySchema = z.strictObject({
  id: safeIdSchema(64, /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/),
  title: safeShortText(60),
  fieldNames: z.array(safeIdSchema(30, /^[a-z][a-zA-Z0-9_]{0,29}$/)).max(6).optional(),
});

export const surfaceTurnSummarySchema = z.strictObject({
  user: safeShortText(MAX_SURFACE_TURN_CHARS),
  answer: safeShortText(MAX_SURFACE_TURN_CHARS),
});

export const surfaceContextSchema = z.strictObject({
  taskKind: z.enum(["mini", "plan", "list", "flow", "discover", "decision"]),
  archetypeId: z.enum(archetypeIds).optional(),
  title: safeShortText(60),
  activeView: activeSurfaceViewSchema.optional(),
  selected: selectedItemSummarySchema.optional(),
  filters: z
    .record(
      safeIdSchema(30, /^[a-z][a-zA-Z0-9_]{0,29}$/),
      safeShortText(24),
    )
    .refine((r) => Object.keys(r).length <= 4, "Too many active filters")
    .optional(),
  order: safeShortText(40).optional(),
  layout: z.enum(["cards", "table"]).optional(),
  density: z.enum(["compact", "comfortable"]).optional(),
  hasSearch: z.boolean().optional(),
  uiChoices: z
    .strictObject({
      viewport: viewportClassSchema.optional(),
      layout: z.enum(["cards", "table"]).optional(),
      density: z.enum(["compact", "comfortable"]).optional(),
    })
    .optional(),
  recentTurns: z.array(surfaceTurnSummarySchema).max(MAX_SURFACE_RECENT_TURNS).optional(),
});

export type ActiveSurfaceContext = z.infer<typeof surfaceContextSchema>;

export type LiveSurfaceState = {
  taskId: string;
  viewId?: string;
  overlayKind?: OverlayKind | null;
  overlayViewId?: string;
  selectedId?: string;
  selectedTitle?: string;
  selectedFieldNames?: string[];
};

const SENSITIVE_FIELD_RE = /token|secret|password|key|auth|cookie|credential/i;

export function assertSafeSurfaceContext(raw: unknown): ActiveSurfaceContext {
  walkSafePayload(raw, {
    context: "ActiveSurfaceContext",
    maxDepth: 8,
    rejectExecutable: true,
    forbidden: [
      {
        keys: FORBIDDEN_VIEW_DATA_KEYS,
        message: (c, k) => `${c}: business data key "${k}" is forbidden`,
      },
      {
        keys: FORBIDDEN_PERMISSION_KEYS,
        message: (c, k) => `${c}: credential/permission key "${k}" is forbidden`,
      },
    ],
  });
  return surfaceContextSchema.parse(raw);
}

function resolveSelectedSummary(
  task: Task,
  live?: LiveSurfaceState,
): ActiveSurfaceContext["selected"] | undefined {
  if (!live?.selectedId) return undefined;
  const cleanId = live.selectedId.trim().slice(0, 64);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(cleanId) || isPrototypeKey(cleanId)) {
    return undefined;
  }
  let rawTitle = live.selectedTitle ?? "";
  let fieldNames = live.selectedFieldNames;

  if (task.kind === "mini") {
    try {
      const { spec } = tree(task);
      if (!fieldNames) {
        fieldNames = spec.fields
          .map((f) => f.id)
          .filter((id) => !SENSITIVE_FIELD_RE.test(id))
          .slice(0, 6);
      }
      if (!rawTitle) {
        const row = task.rows.find((r) => r.id === cleanId);
        if (row && spec.fields[0]) {
          rawTitle = row.values[spec.fields[0].id] ?? "";
        }
      }
    } catch {
      /* ignore malformed mini spec */
    }
  }
  const title = redactSensitiveText(rawTitle || cleanId, 60) || "Item";
  const safeFields = fieldNames
    ?.filter(
      (id) =>
        /^[a-z][a-zA-Z0-9_]{0,29}$/.test(id) &&
        !isPrototypeKey(id) &&
        !SENSITIVE_FIELD_RE.test(id),
    )
    .slice(0, 6);

  return {
    id: cleanId,
    title,
    ...(safeFields?.length ? { fieldNames: safeFields } : {}),
  };
}

export function buildActiveSurfaceContext(
  workspace: Workspace,
  opts?: {
    viewport?: ViewportClass;
    live?: LiveSurfaceState;
  },
): ActiveSurfaceContext | undefined {
  if (!workspace.active) return undefined;
  const task = active(workspace);
  if (!task) return undefined;

  const live = opts?.live && opts.live.taskId === task.id ? opts.live : undefined;
  const title = redactSensitiveText(task.alias || task.title || "Task", 60) || "Task";

  const archetypeId: ArchetypeId | undefined =
    task.kind === "mini" &&
    task.archetype?.id &&
    (archetypeIds as readonly string[]).includes(task.archetype.id)
      ? task.archetype.id
      : undefined;

  let activeView: ActiveSurfaceContext["activeView"];
  if (live?.viewId && /^[a-z][a-zA-Z0-9_-]{0,31}$/.test(live.viewId)) {
    activeView = {
      viewId: live.viewId,
      ...(live.overlayKind ? { overlayKind: live.overlayKind } : {}),
      ...(live.overlayViewId && /^[a-z][a-zA-Z0-9_-]{0,31}$/.test(live.overlayViewId)
        ? { overlayViewId: live.overlayViewId }
        : {}),
    };
  } else if (task.kind === "mini") {
    activeView = { viewId: task.navigation?.initialViewId ?? "main" };
  }

  let filters: Record<string, string> | undefined;
  let order: string | undefined;
  let layout: "cards" | "table" | undefined;
  let density: "compact" | "comfortable" | undefined;
  let hasSearch: boolean | undefined;

  if (task.kind === "mini") {
    const cleanFilters: Record<string, string> = {};
    for (const [k, v] of Object.entries(task.filter ?? {})) {
      if (Object.keys(cleanFilters).length >= 4) break;
      if (
        !v ||
        isPrototypeKey(k) ||
        !/^[a-z][a-zA-Z0-9_]{0,29}$/.test(k) ||
        SENSITIVE_FIELD_RE.test(k)
      ) {
        continue;
      }
      const cleanVal = redactSensitiveText(v, 24);
      if (cleanVal) cleanFilters[k] = cleanVal;
    }
    if (Object.keys(cleanFilters).length) filters = cleanFilters;
    if (task.order) {
      const cleanOrder = redactSensitiveText(task.order, 40);
      if (cleanOrder) order = cleanOrder;
    }
    const choiceApp = task as ChoiceApp;
    if (choiceApp.layout === "cards" || choiceApp.layout === "table") {
      layout = choiceApp.layout;
    } else {
      try {
        layout = tree(task).spec.layout;
      } catch {
        /* ignore */
      }
    }
    if (choiceApp.density === "compact" || choiceApp.density === "comfortable") {
      density = choiceApp.density;
    }
    if (task.search?.trim()) hasSearch = true;
  }

  const defaults = resolveDefaults(readChoices(), opts?.viewport);
  const uiChoices =
    defaults.layout || defaults.density || opts?.viewport
      ? {
          ...(opts?.viewport ? { viewport: opts.viewport } : {}),
          ...(defaults.layout ? { layout: defaults.layout } : {}),
          ...(defaults.density ? { density: defaults.density } : {}),
        }
      : undefined;

  const recentTurns = recordedTurns(task)
    .slice(-MAX_SURFACE_RECENT_TURNS)
    .map((turn) => ({
      user: redactSensitiveText(turn.user, MAX_SURFACE_TURN_CHARS),
      answer: redactSensitiveText(turn.answer, MAX_SURFACE_TURN_CHARS),
    }))
    .filter((t) => t.user.length > 0 && t.answer.length > 0);

  const selected = resolveSelectedSummary(task, live);

  const candidate: ActiveSurfaceContext = {
    taskKind: task.kind,
    ...(archetypeId ? { archetypeId } : {}),
    title,
    ...(activeView ? { activeView } : {}),
    ...(selected ? { selected } : {}),
    ...(filters ? { filters } : {}),
    ...(order ? { order } : {}),
    ...(layout ? { layout } : {}),
    ...(density ? { density } : {}),
    ...(hasSearch ? { hasSearch } : {}),
    ...(uiChoices ? { uiChoices } : {}),
    ...(recentTurns.length ? { recentTurns } : {}),
  };

  // Enforce strict byte budget by dropping oldest turns if needed
  const encoder = new TextEncoder();
  while (
    candidate.recentTurns?.length &&
    encoder.encode(JSON.stringify(candidate)).length > MAX_SURFACE_CONTEXT_BYTES
  ) {
    candidate.recentTurns.shift();
  }
  if (candidate.recentTurns && !candidate.recentTurns.length) {
    delete candidate.recentTurns;
  }

  return assertSafeSurfaceContext(candidate);
}
