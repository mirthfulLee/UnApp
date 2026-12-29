import { z } from "zod/v4";
import {
  archetypeIds,
  archetypeSelection,
  field,
  id,
  label,
  metric,
  patchBlock,
  patchOp,
  studioDefinition,
  studioNodes,
  studioSpec,
  validAmount,
  type ArchetypeRef,
  type PatchOp,
  type StudioField,
  type StudioMetric,
  type StudioSpec,
} from "./protocol.ts";
import { compileArchetype } from "./archetypes.ts";
import {
  assertPureBinding,
  assertPureViewSpec,
  dataBindingSchema,
  type DataBinding,
} from "./datasets.ts";
import {
  applyNavigationPatchOp,
  assertSafeNavigationPayload,
  defaultNavigationForArchetype,
  overlayPresetSchema,
  parseNavigationConfig,
  viewActionTriggerSchema,
  viewDefinitionSchema,
  viewIdSchema,
  type NavigationConfig,
  type NavigationPatchOp,
} from "./navigation.ts";
import {
  FORBIDDEN_PERMISSION_KEYS,
  FORBIDDEN_WRITE_KEYS,
  isPlainRecord,
  isPrototypeKey,
  safeIdSchema,
  walkSafePayload,
} from "./guards.ts";
import type { InitialDatasetRow, PAQuestion } from "../paQuestions.ts";
import {
  activityStepSchema,
  computerUseLiveSnapshotSchema,
  upsertActivityStep,
  type ActivityStep,
  type ComputerUseLiveSnapshot,
} from "../liveActivity.ts";

// Pure streaming UI Op Patch protocol, provisional draft tree state machine,
// and DirtyStateTracker. Zero React, browser storage, i18n, or persistence.
export const streamProtocolVersion = 1 as const;

const safeIdentifier = (max: number) =>
  safeIdSchema(max, /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/);
export const streamRunIdSchema = safeIdentifier(80);
export const streamSurfaceIdSchema = safeIdentifier(80);
export const streamSeqSchema = z.int().positive();
export const streamRevisionSchema = z.int().nonnegative();

const safeSearchValue = z
  .string()
  .max(80)
  .regex(/^[^\p{Cc}\p{Cf}<>]*$/u);
const safeMonthValue = z
  .string()
  .regex(/^(19|20|21)\d\d-(0[1-9]|1[0-2])$/)
  .nullable();
const safeOrderValue = z
  .string()
  .min(1)
  .max(40)
  .regex(/^(?:最新录入|最早录入|首列升序|(?:asc|desc):[a-z][a-zA-Z0-9_]{0,29})$/);
const opObj = <K extends string, T extends z.ZodRawShape>(op: K, shape: T) =>
  z.strictObject({ op: z.literal(op), ...shape });

export const streamOpSchema = z.discriminatedUnion("op", [
  opObj("initSkeleton", {
    title: label,
    layout: studioSpec.shape.layout.optional(),
    archetype: z.enum(archetypeIds).optional(),
    lang: z.enum(["en", "zh"]).optional(),
    fields: z.array(field).max(14).optional(),
  }),
  opObj("setTitle", { value: label }),
  opObj("setLayout", { value: studioSpec.shape.layout }),
  opObj("addField", { field }),
  opObj("updateField", {
    field: id,
    label: label.optional(),
    addOptions: z.array(label).min(1).max(12).optional(),
  }),
  opObj("setFilters", {
    filters: z.array(id).max(4),
    month: id.nullable().optional(),
  }),
  opObj("addFilter", { field: id }),
  opObj("addMetric", { metric }),
  opObj("setChart", { chart: studioSpec.shape.chart }),
  opObj("setLimit", { limit: studioSpec.shape.limit }),
  opObj("setProgress", { progress: studioSpec.shape.progress }),
  opObj("setBlockVisible", { block: patchBlock, visible: z.boolean() }),
  opObj("setFieldVisible", { field: id, visible: z.boolean() }),
  opObj("setViewState", {
    search: safeSearchValue.optional(),
    filter: z.record(id, label.nullable()).optional(),
    month: safeMonthValue.optional(),
    order: safeOrderValue.optional(),
    density: z.enum(["compact", "comfortable"]).optional(),
    limit: z
      .number()
      .min(0)
      .max(999999999)
      .refine((x) => validAmount(String(x)))
      .optional(),
  }),
  opObj("bindDataset", { binding: dataBindingSchema }),
  opObj("applyPatch", { patch: patchOp }),
  opObj("setSpec", { spec: studioDefinition }),
  opObj("setArchetype", {
    archetype: archetypeSelection,
    lang: z.enum(["en", "zh"]).optional(),
  }),
  opObj("defineView", { view: viewDefinitionSchema }),
  opObj("defineOverlay", { overlay: overlayPresetSchema }),
  opObj("setViewAction", {
    viewId: viewIdSchema,
    trigger: viewActionTriggerSchema,
  }),
  opObj("seedInitialRows", {
    entries: z.array(z.record(z.string(), z.unknown())).min(1).max(40),
  }),
  opObj("setQuestions", {
    questions: z.array(z.unknown()).min(1).max(3),
  }),
  opObj("setNote", {
    note: z.string().trim().min(1).max(160),
  }),
]);
export type StreamOp = z.infer<typeof streamOpSchema>;

const eventObj = <K extends string, T extends z.ZodRawShape>(type: K, shape: T) =>
  z.strictObject({
    type: z.literal(type),
    runId: streamRunIdSchema,
    surfaceId: streamSurfaceIdSchema,
    baseRevision: streamRevisionSchema,
    seq: streamSeqSchema,
    ...shape,
  });

export const streamProgressEventSchema = eventObj("progress", {
  stage: safeIdentifier(40),
  label: z.string().max(160),
});
export const streamStartEventSchema = eventObj("start", {
  mode: z.enum(["create", "patch"]).optional(),
  provider: safeIdentifier(40).optional(),
  archetype: z.enum(archetypeIds).optional(),
  title: label.optional(),
});
export const streamOpEventSchema = eventObj("op", { op: streamOpSchema });
export const streamTextDeltaEventSchema = eventObj("text_delta", {
  delta: z.string().max(16384),
});
export const streamCanvasModeEventSchema = eventObj("canvas_mode", {
  mode: z.enum(["patch", "redraw"]),
});
export const streamContextUsageSchema = z.strictObject({
  usedTokens: z.number().int().nonnegative().max(10_000_000),
  maxTokens: z.number().int().positive().max(10_000_000),
  ratio: z.number().min(0).max(1),
  estimated: z.boolean().optional(),
});
export type StreamContextUsage = z.infer<typeof streamContextUsageSchema>;

export const streamCommitEventSchema = eventObj("commit", {
  usage: z.string().max(256).optional(),
  intent: z.unknown().optional(),
  openuiProgram: z.string().max(120_000).optional(),
  markdown: z.string().max(120_000).optional(),
  title: z.string().max(120).optional(),
  canvasMode: z.enum(["patch", "redraw"]).optional(),
  research: z.unknown().optional(),
  pappActions: z.unknown().optional(),
  initialRows: z.unknown().optional(),
  paQuestions: z.unknown().optional(),
  paNote: z.string().max(160).optional(),
  evolutionMode: z.enum(["refine", "morph"]).optional(),
  proactiveSnapshotTitle: z.string().max(60).optional(),
  backendSession: z.unknown().optional(),
  contextUsage: streamContextUsageSchema.optional(),
  detectedRoutine: z.unknown().optional(),
});
export const streamAbortEventSchema = eventObj("abort", {
  reason: z.string().max(160).optional(),
});
export const streamErrorEventSchema = eventObj("error", {
  code: safeIdentifier(40),
  message: z.string().max(240).optional(),
});
export const streamTaskStepEventSchema = eventObj("task_step", {
  taskId: safeIdentifier(80),
  status: z.enum([
    "running",
    "waiting_approval",
    "paused",
    "completed",
    "cancelled",
    "failed",
  ]),
  step: z.object({
    id: safeIdentifier(80),
    label: z.string().max(200),
    status: z.enum([
      "pending",
      "running",
      "waiting_approval",
      "done",
      "skipped",
      "error",
    ]),
    detail: z.string().max(500).optional(),
    startedAt: z.string().max(64).optional(),
    finishedAt: z.string().max(64).optional(),
    durationMs: z.number().nonnegative().optional(),
  }),
});
export const streamTaskApprovalRequiredEventSchema = eventObj(
  "task_approval_required",
  {
    taskId: safeIdentifier(80),
    proposal: z.unknown(),
  },
);
export const streamTaskStatusEventSchema = eventObj("task_status", {
  taskId: safeIdentifier(80),
  status: z.enum([
    "running",
    "waiting_approval",
    "paused",
    "completed",
    "cancelled",
    "failed",
  ]),
  summary: z.string().max(300).optional(),
});
export const streamActivityStepEventSchema = eventObj("activity_step", {
  step: activityStepSchema,
});
export const streamComputerUseLiveEventSchema = eventObj("computer_use_live", {
  snapshot: computerUseLiveSnapshotSchema,
});

export const streamEventSchema = z.discriminatedUnion("type", [
  streamProgressEventSchema,
  streamStartEventSchema,
  streamOpEventSchema,
  streamTextDeltaEventSchema,
  streamCanvasModeEventSchema,
  streamCommitEventSchema,
  streamAbortEventSchema,
  streamErrorEventSchema,
  streamTaskStepEventSchema,
  streamTaskApprovalRequiredEventSchema,
  streamTaskStatusEventSchema,
  streamActivityStepEventSchema,
  streamComputerUseLiveEventSchema,
]);
export type StreamEvent = z.infer<typeof streamEventSchema>;

const NAV_STREAM_OPS = new Set(["defineView", "defineOverlay", "setViewAction"]);
function assertPureStreamOpRaw(rawOp: unknown): void {
  if (
    isPlainRecord(rawOp) &&
    (rawOp.op === "seedInitialRows" || rawOp.op === "setQuestions" || rawOp.op === "setNote")
  ) {
    walkSafePayload(rawOp, {
      context: "StreamOp",
      forbidden: [
        { keys: FORBIDDEN_PERMISSION_KEYS, message: (c, k) => `${c}: "${k}" is forbidden` },
        { keys: FORBIDDEN_WRITE_KEYS, message: (c, k) => `${c}: "${k}" is forbidden` },
      ],
    });
    return;
  }
  assertPureViewSpec(rawOp, "StreamOp");
  if (isPlainRecord(rawOp) && NAV_STREAM_OPS.has(String(rawOp.op ?? ""))) {
    assertSafeNavigationPayload(rawOp, "StreamOp");
  }
}

export function validateStreamOp(rawOp: unknown): StreamOp {
  assertPureStreamOpRaw(rawOp);
  const parsed = streamOpSchema.parse(rawOp);
  if (parsed.op === "bindDataset") assertPureBinding(parsed.binding);
  return parsed;
}

export type DirtyKey =
  | "search"
  | "month"
  | "order"
  | "layout"
  | "limit"
  | "density"
  | "selectedId"
  | `filter:${string}`
  | `draft:${string}`;

export type UserInteractionState = {
  search: string;
  filter: Record<string, string>;
  month: string;
  order?: string;
  layout?: "cards" | "table";
  limit: string;
  density?: "compact" | "comfortable";
  selectedId?: string;
  formDraft: Record<string, string>;
};

type ScalarState = Omit<UserInteractionState, "filter" | "formDraft">;

export class DirtyStateTracker {
  private readonly dirty = new Set<DirtyKey>();
  private readonly filterValues: Record<string, string> = {};
  private readonly draftValues: Record<string, string> = {};
  private scalar: Partial<ScalarState> = {};

  private setScalar<K extends keyof ScalarState>(k: K, v: ScalarState[K]) {
    this.dirty.add(k);
    this.scalar[k] = v;
  }
  private setScoped(
    prefix: "filter" | "draft",
    bag: Record<string, string>,
    fieldId: string,
    value: string,
  ) {
    if (isPrototypeKey(fieldId)) return;
    this.dirty.add(`${prefix}:${fieldId}`);
    bag[fieldId] = value;
  }

  markSearch = (v: string) => this.setScalar("search", v);
  markMonth = (v: string) => this.setScalar("month", v);
  markOrder = (v: string) => this.setScalar("order", v);
  markLayout = (v: "cards" | "table") => this.setScalar("layout", v);
  markLimit = (v: string) => this.setScalar("limit", v);
  markDensity = (v: "compact" | "comfortable") => this.setScalar("density", v);
  markSelected = (v: string | undefined) => this.setScalar("selectedId", v);
  markFilter = (id: string, v: string) =>
    this.setScoped("filter", this.filterValues, id, v);
  markDraftField = (id: string, v: string) =>
    this.setScoped("draft", this.draftValues, id, v);

  isDirty = (key: DirtyKey): boolean => this.dirty.has(key);
  keys = (): DirtyKey[] => [...this.dirty];
  getDraft = (): Record<string, string> => ({ ...this.draftValues });
  getSelected = (): string | undefined => this.scalar.selectedId;

  snapshot(): { keys: DirtyKey[]; state: Partial<UserInteractionState> } {
    const state: Partial<UserInteractionState> = { ...this.scalar };
    if (Object.keys(this.filterValues).length) state.filter = { ...this.filterValues };
    if (Object.keys(this.draftValues).length) state.formDraft = { ...this.draftValues };
    return { keys: this.keys(), state };
  }

  mergeInto<
    T extends {
      search: string;
      filter: Record<string, string>;
      month: string;
      order?: string;
      layout?: "cards" | "table";
      limit: string;
      density?: "compact" | "comfortable";
    },
  >(incoming: T): T {
    const filter: Record<string, string> = { ...incoming.filter };
    for (const [k, v] of Object.entries(this.filterValues)) {
      if (!this.dirty.has(`filter:${k}`)) continue;
      if (v) filter[k] = v;
      else delete filter[k];
    }
    const merged: T = { ...incoming, filter };
    for (const k of ["search", "month", "limit"] as const) {
      if (this.dirty.has(k))
        merged[k] = this.scalar[k] ?? (k === "limit" ? incoming.limit : "");
    }
    for (const k of ["order", "layout", "density"] as const) {
      if (this.dirty.has(k) && this.scalar[k] !== undefined)
        (merged as Record<string, unknown>)[k] = this.scalar[k];
    }
    return merged;
  }

  clear() {
    this.dirty.clear();
    for (const k of Object.keys(this.filterValues)) delete this.filterValues[k];
    for (const k of Object.keys(this.draftValues)) delete this.draftValues[k];
    this.scalar = {};
  }
}

export type DraftViewOverrides = {
  search?: string;
  filter: Record<string, string>;
  month?: string;
  order?: string;
  layout?: "cards" | "table";
  limit?: string;
  density?: "compact" | "comfortable";
};

type DraftSnapshotFields = {
  hiddenBlocks: string[];
  hiddenFields: string[];
  bindings: DataBinding[];
  viewOverrides: DraftViewOverrides;
  archetype?: ArchetypeRef;
  navigation?: NavigationConfig;
  explicitLayout?: "cards" | "table";
  explicitDensity?: "compact" | "comfortable";
  initialRows?: InitialDatasetRow[];
  paQuestions?: PAQuestion[];
  paNote?: string;
};

export type DraftState = DraftSnapshotFields & {
  title: string;
  layout: "table" | "cards";
  fields: StudioField[];
  month: string | null;
  filters: string[];
  metrics: StudioMetric[];
  chart: StudioSpec["chart"];
  limit: StudioSpec["limit"];
  progress: StudioSpec["progress"];
  patchOps: PatchOp[];
};

export type StreamStatus = "idle" | "streaming" | "committed" | "aborted" | "error";

export type StreamSession = {
  readonly runId: string;
  readonly surfaceId: string;
  readonly baseRevision: number;
  readonly lang: "en" | "zh";
  readonly mode: "create" | "patch";
  status: StreamStatus;
  lastSeq: number;
  opCount: number;
  rejectedCount: number;
  provider?: string;
  usage?: string;
  progressLabel?: string;
  activitySteps: ActivityStep[];
  computerUseSnapshot?: ComputerUseLiveSnapshot;
  streamedText: string;
  canvasMode?: "patch" | "redraw";
  committedIntent?: unknown;
  committedOpenUIProgram?: string;
  committedMarkdown?: string;
  committedTitle?: string;
  committedCanvasMode?: "patch" | "redraw";
  committedResearch?: unknown;
  committedPAppActions?: unknown;
  committedInitialRows?: InitialDatasetRow[];
  committedPaQuestions?: PAQuestion[];
  committedPaNote?: string;
  committedEvolutionMode?: "refine" | "morph";
  committedProactiveSnapshotTitle?: string;
  committedBackendSession?: unknown;
  committedContextUsage?: StreamContextUsage;
  committedDetectedRoutine?: unknown;
  errorCode?: string;
  errorMessage?: string;
  abortReason?: string;
  draft: DraftState;
  dirty: DirtyStateTracker;
};

export type StreamRejectReason =
  | "invalid_event"
  | "stale_run"
  | "surface_mismatch"
  | "stale_revision"
  | "out_of_order_seq"
  | "terminal_session"
  | "not_started"
  | "invalid_op"
  | "invalid_commit";

export type StreamApplyResult = {
  accepted: boolean;
  reason?: StreamRejectReason;
  detail?: string;
  event?: StreamEvent;
  firstOp?: boolean;
  boundDataset?: DataBinding;
};

export type DraftProjection = DraftSnapshotFields & {
  ready: boolean;
  complete: boolean;
  spec: StudioSpec | null;
};

export type StreamFinalized = DraftSnapshotFields & { spec: StudioSpec };

const isTerminal = (s: StreamStatus) =>
  s === "committed" || s === "aborted" || s === "error";
const numericField = (f?: StudioField) =>
  !!f && !["choice", "text", "date"].includes(f.type);
const toggleHidden = (list: string[], key: string, visible: boolean) =>
  visible ? list.filter((x) => x !== key) : [...new Set([...list, key])];

function copySpecIntoDraft(draft: DraftState, s: StudioSpec): void {
  Object.assign(draft, {
    title: s.title,
    layout: s.layout,
    fields: structuredClone(s.fields),
    month: s.month,
    filters: [...s.filters],
    metrics: structuredClone(s.metrics),
    chart: s.chart ? { ...s.chart } : null,
    limit: s.limit ? { ...s.limit } : null,
    progress: s.progress ? { ...s.progress } : null,
  });
}

function emptyDraft(initialSpec?: StudioSpec): DraftState {
  const draft: DraftState = {
    title: "",
    layout: "cards",
    fields: [],
    month: null,
    filters: [],
    metrics: [],
    chart: null,
    limit: null,
    progress: null,
    hiddenBlocks: [],
    hiddenFields: [],
    bindings: [],
    viewOverrides: { filter: {} },
    patchOps: [],
  };
  if (initialSpec) copySpecIntoDraft(draft, studioDefinition.parse(initialSpec));
  return draft;
}

export function createStreamSession(init: {
  runId: string;
  surfaceId: string;
  baseRevision: number;
  lang?: "en" | "zh";
  mode?: "create" | "patch";
  initialSpec?: StudioSpec;
  dirty?: DirtyStateTracker;
}): StreamSession {
  return {
    runId: streamRunIdSchema.parse(init.runId),
    surfaceId: streamSurfaceIdSchema.parse(init.surfaceId),
    baseRevision: streamRevisionSchema.parse(init.baseRevision),
    lang: init.lang ?? "en",
    mode: init.mode ?? (init.initialSpec ? "patch" : "create"),
    status: "idle",
    lastSeq: 0,
    opCount: 0,
    rejectedCount: 0,
    activitySteps: [],
    streamedText: "",
    draft: emptyDraft(init.initialSpec),
    dirty: init.dirty ?? new DirtyStateTracker(),
  };
}

function pushFieldToDraft(draft: DraftState, next: StudioField, enforceMax = true): void {
  if (enforceMax && draft.fields.length >= 14) throw Error("Too many fields");
  if (next.type === "choice" && next.options.length < 2)
    throw Error("Choice field needs at least 2 options");
  if (next.type !== "choice" && next.options.length > 0)
    throw Error("Non-choice field cannot have options");
  if (draft.fields.some((f) => f.id === next.id || f.label === next.label))
    throw Error("Duplicate field");
  draft.fields.push(structuredClone(next));
}

function addFilterToDraft(draft: DraftState, fieldId: string): void {
  const f = draft.fields.find((x) => x.id === fieldId);
  if (!f || f.type !== "choice") throw Error("Filter must reference choice field");
  if (!draft.filters.includes(fieldId)) {
    if (draft.filters.length >= 4) throw Error("Too many filters");
    draft.filters.push(fieldId);
  }
}

function pushMetricToDraft(draft: DraftState, m: StudioMetric): void {
  if (draft.metrics.length >= 5) throw Error("Too many metrics");
  if (draft.metrics.some((x) => x.id === m.id || x.label === m.label))
    throw Error("Duplicate metric");
  const find = (k: string | null) => draft.fields.find((f) => f.id === k);
  const opts = find(m.where)?.options;
  const ok =
    (m.op === "count" ? m.field === null : numericField(find(m.field))) &&
    (m.where ? !!m.equals && !!opts?.includes(m.equals) : m.equals === null) &&
    (m.op === "difference"
      ? !!m.minus && m.minus !== m.equals && !!opts?.includes(m.minus)
      : m.minus === null);
  if (!ok) throw Error("Metric references invalid field or option");
  draft.metrics.push(structuredClone(m));
}

function setChartOnDraft(draft: DraftState, chart: StudioSpec["chart"]): void {
  if (chart) {
    if (!draft.metrics.some((m) => m.id === chart.metric))
      throw Error("Chart references unknown metric");
    const g = draft.fields.find((f) => f.id === chart.group);
    if (!g || !["date", "choice", "text"].includes(g.type))
      throw Error("Chart references invalid group field");
  }
  draft.chart = chart ? { ...chart } : null;
}

function updateFieldOnDraft(
  draft: DraftState,
  fieldId: string,
  nextLabel?: string,
  addOptions?: string[],
  rejectExistingOption = false,
): void {
  const target = draft.fields.find((f) => f.id === fieldId);
  if (!target) throw Error("Unknown field");
  if (nextLabel) {
    if (draft.fields.some((f) => f.id !== fieldId && f.label === nextLabel))
      throw Error("Duplicate field label");
    target.label = nextLabel;
  }
  if (addOptions) {
    if (target.type !== "choice") throw Error("Cannot add options to non-choice field");
    for (const opt of addOptions) {
      if (target.options.includes(opt)) {
        if (rejectExistingOption) throw Error("Invalid option");
        continue;
      }
      if (target.options.length >= 24) throw Error("Too many options");
      target.options.push(opt);
    }
  }
}

function setFieldVisibleOnDraft(
  draft: DraftState,
  fieldId: string,
  visible: boolean,
): void {
  if (!draft.fields.some((f) => f.id === fieldId)) throw Error("Unknown field");
  draft.hiddenFields = toggleHidden(draft.hiddenFields, fieldId, visible);
}

const ORDER_LABELS = {
  newest: "最新录入",
  oldest: "最早录入",
  first: "首列升序",
} as const;

function applyPatchToDraft(draft: DraftState, op: PatchOp): void {
  switch (op.op) {
    case "layout":
      draft.layout = op.value;
      draft.viewOverrides.layout = op.value;
      draft.explicitLayout = op.value;
      break;
    case "order":
      draft.viewOverrides.order = ORDER_LABELS[op.value];
      break;
    case "sort":
      if (!draft.fields.some((f) => f.id === op.field)) throw Error("Unknown sort field");
      draft.viewOverrides.order = `${op.direction}:${op.field}`;
      break;
    case "filter": {
      const f = draft.fields.find((x) => x.id === op.field);
      if (!f || f.type !== "choice") throw Error("Unknown filter field");
      if (op.value && !f.options.includes(op.value)) throw Error("Unknown filter option");
      if (op.value) draft.viewOverrides.filter[op.field] = op.value;
      else delete draft.viewOverrides.filter[op.field];
      break;
    }
    case "clearFilters":
      draft.viewOverrides.search = "";
      draft.viewOverrides.filter = {};
      break;
    case "search":
      draft.viewOverrides.search = op.value;
      break;
    case "month":
      if (op.value && !draft.month) throw Error("No month field");
      draft.viewOverrides.month = op.value ?? "";
      break;
    case "addFilter":
      addFilterToDraft(draft, op.field);
      break;
    case "addField":
      pushFieldToDraft(draft, { ...op.field, required: false });
      break;
    case "renameField":
      updateFieldOnDraft(draft, op.field, op.label);
      break;
    case "addOption":
      updateFieldOnDraft(draft, op.field, undefined, [op.value], true);
      break;
    case "title":
      draft.title = op.value;
      break;
    case "addMetric":
      pushMetricToDraft(draft, op.metric);
      break;
    case "chart":
      setChartOnDraft(draft, op.chart);
      break;
    case "budget":
      if (!draft.limit) throw Error("No budget limit configured");
      draft.viewOverrides.limit = String(op.value);
      break;
    case "show":
      draft.hiddenBlocks = toggleHidden(draft.hiddenBlocks, op.block, op.visible);
      break;
    case "showField":
      setFieldVisibleOnDraft(draft, op.field, op.visible);
      break;
  }
  draft.patchOps.push(op);
}

function applyNavOpToDraft(
  draft: DraftState,
  lang: "en" | "zh",
  rawOp: StreamOp,
  navOp: NavigationPatchOp,
): void {
  assertSafeNavigationPayload(rawOp, "StreamOp");
  const base =
    draft.navigation ??
    defaultNavigationForArchetype(
      draft.archetype?.id,
      { title: draft.title || "App", layout: draft.layout },
      lang,
    );
  draft.navigation = applyNavigationPatchOp(base, navOp);
}

function applyOpToDraft(
  draft: DraftState,
  op: StreamOp,
  lang: "en" | "zh",
): { boundDataset?: DataBinding } {
  switch (op.op) {
    case "initSkeleton":
      if (op.archetype) {
        const compiled = compileArchetype(
          { id: op.archetype, version: 1, title: op.title, layout: op.layout },
          op.lang ?? lang,
        );
        copySpecIntoDraft(draft, compiled.spec);
        draft.archetype = { id: compiled.id, version: compiled.version };
        if (compiled.explicitLayout) draft.explicitLayout = compiled.explicitLayout;
      } else {
        draft.title = op.title;
        if (op.layout) draft.layout = op.layout;
        for (const f of op.fields ?? []) pushFieldToDraft(draft, f, false);
      }
      return {};
    case "setTitle":
      draft.title = op.value;
      return {};
    case "setLayout":
      draft.layout = op.value;
      draft.viewOverrides.layout = op.value;
      return {};
    case "addField":
      pushFieldToDraft(draft, op.field);
      return {};
    case "updateField":
      updateFieldOnDraft(draft, op.field, op.label, op.addOptions);
      return {};
    case "setFilters": {
      if (new Set(op.filters).size !== op.filters.length) throw Error("Duplicate filter");
      for (const fid of op.filters) {
        const f = draft.fields.find((x) => x.id === fid);
        if (!f || f.type !== "choice") throw Error("Filter must reference choice field");
      }
      if (op.month !== undefined && op.month !== null) {
        const m = draft.fields.find((x) => x.id === op.month);
        if (!m || m.type !== "date") throw Error("Month must reference date field");
      }
      draft.filters = [...op.filters];
      if (op.month !== undefined) draft.month = op.month;
      return {};
    }
    case "addFilter":
      addFilterToDraft(draft, op.field);
      return {};
    case "addMetric":
      pushMetricToDraft(draft, op.metric);
      return {};
    case "setChart":
      setChartOnDraft(draft, op.chart);
      return {};
    case "setLimit":
      if (op.limit) {
        if (!draft.metrics.some((m) => m.id === op.limit!.metric))
          throw Error("Limit references unknown metric");
        if (
          Math.abs(op.limit.initial * 100 - Math.round(op.limit.initial * 100)) >= 0.00001
        )
          throw Error("Invalid limit precision");
      }
      draft.limit = op.limit ? { ...op.limit } : null;
      return {};
    case "setProgress":
      if (op.progress) {
        const cur = draft.fields.find((f) => f.id === op.progress!.current);
        const tot = draft.fields.find((f) => f.id === op.progress!.total);
        if (
          op.progress.current === op.progress.total ||
          !numericField(cur) ||
          cur?.type !== tot?.type
        )
          throw Error("Invalid progress fields");
      }
      draft.progress = op.progress ? { ...op.progress } : null;
      return {};
    case "setBlockVisible":
      draft.hiddenBlocks = toggleHidden(draft.hiddenBlocks, op.block, op.visible);
      return {};
    case "setFieldVisible":
      setFieldVisibleOnDraft(draft, op.field, op.visible);
      return {};
    case "setViewState": {
      if (op.search !== undefined) draft.viewOverrides.search = op.search;
      if (op.month !== undefined) draft.viewOverrides.month = op.month ?? "";
      if (op.order !== undefined) draft.viewOverrides.order = op.order;
      if (op.density !== undefined) {
        draft.viewOverrides.density = op.density;
        draft.explicitDensity = op.density;
      }
      if (op.limit !== undefined) draft.viewOverrides.limit = String(op.limit);
      if (op.filter) {
        for (const [k, v] of Object.entries(op.filter)) {
          if (isPrototypeKey(k)) throw Error("Unsafe filter key");
          if (v === null) delete draft.viewOverrides.filter[k];
          else draft.viewOverrides.filter[k] = v;
        }
      }
      return {};
    }
    case "bindDataset": {
      const checked = assertPureBinding(op.binding);
      const idx = draft.bindings.findIndex((b) => b.bindingId === checked.bindingId);
      if (idx >= 0) draft.bindings[idx] = checked;
      else draft.bindings.push(checked);
      return { boundDataset: checked };
    }
    case "applyPatch":
      applyPatchToDraft(draft, op.patch);
      return {};
    case "setSpec": {
      const s = studioDefinition.parse(op.spec);
      studioNodes(s);
      copySpecIntoDraft(draft, s);
      return {};
    }
    case "setArchetype": {
      const compiled = compileArchetype(op.archetype, op.lang ?? lang);
      copySpecIntoDraft(draft, compiled.spec);
      draft.archetype = { id: compiled.id, version: compiled.version };
      const v = compiled.view;
      if (v.order) draft.viewOverrides.order = v.order;
      if (Object.keys(v.filter).length)
        draft.viewOverrides.filter = {
          ...draft.viewOverrides.filter,
          ...v.filter,
        };
      if (v.search) draft.viewOverrides.search = v.search;
      if (v.month) draft.viewOverrides.month = v.month;
      if (v.limit !== undefined) draft.viewOverrides.limit = v.limit;
      if (v.hidden?.length) draft.hiddenBlocks = [...v.hidden];
      if (compiled.explicitLayout) draft.explicitLayout = compiled.explicitLayout;
      if (compiled.explicitDensity) draft.explicitDensity = compiled.explicitDensity;
      return {};
    }
    case "defineView":
      applyNavOpToDraft(draft, lang, op, { op: "upsertView", view: op.view });
      return {};
    case "defineOverlay":
      applyNavOpToDraft(draft, lang, op, {
        op: "upsertOverlay",
        overlay: op.overlay,
      });
      return {};
    case "setViewAction":
      applyNavOpToDraft(draft, lang, op, {
        op: "setViewAction",
        viewId: op.viewId,
        trigger: op.trigger,
      });
      return {};
    case "seedInitialRows": {
      const cleaned: InitialDatasetRow[] = [];
      for (const entry of op.entries) {
        if (cleaned.length >= 40 || !isPlainRecord(entry)) continue;
        const values: Record<string, string> = {};
        for (const [k, v] of Object.entries(entry)) {
          if (isPrototypeKey(k)) continue;
          const s = String(v ?? "").replace(/[\p{Cc}\p{Cf}<>]/gu, "").trim().slice(0, 2000);
          if (s) values[k] = s;
        }
        if (Object.keys(values).length) {
          cleaned.push({ id: `row-${(draft.initialRows?.length ?? 0) + cleaned.length + 1}`, values });
        }
      }
      if (cleaned.length) draft.initialRows = [...(draft.initialRows ?? []), ...cleaned].slice(0, 40);
      return {};
    }
    case "setQuestions":
      draft.paQuestions = op.questions.slice(0, 3) as PAQuestion[];
      return {};
    case "setNote":
      draft.paNote = op.note.replace(/[\p{Cc}\p{Cf}<>]/gu, "").trim().slice(0, 140);
      return {};
  }
}

function reject(
  session: StreamSession,
  reason: StreamRejectReason,
  detail?: string,
): StreamApplyResult {
  session.rejectedCount++;
  return detail !== undefined
    ? { accepted: false, reason, detail }
    : { accepted: false, reason };
}

export function applyStreamEvent(
  session: StreamSession,
  rawEvent: unknown,
): StreamApplyResult {
  if (isTerminal(session.status)) return reject(session, "terminal_session");
  if (isPlainRecord(rawEvent) && rawEvent.type === "op") {
    try {
      assertPureStreamOpRaw(rawEvent.op);
    } catch (err) {
      return reject(
        session,
        "invalid_op",
        err instanceof Error ? err.message : "Forbidden op payload",
      );
    }
  }
  const parsed = streamEventSchema.safeParse(rawEvent);
  if (!parsed.success)
    return reject(session, "invalid_event", parsed.error.issues[0]?.message);
  const event = parsed.data;
  if (event.runId !== session.runId) return reject(session, "stale_run");
  if (event.surfaceId !== session.surfaceId) return reject(session, "surface_mismatch");
  if (event.baseRevision !== session.baseRevision)
    return reject(session, "stale_revision");
  if (event.seq <= session.lastSeq) return reject(session, "out_of_order_seq");

  switch (event.type) {
    case "progress":
      session.lastSeq = event.seq;
      session.progressLabel = event.label;
      return { accepted: true, event };
    case "task_step":
      session.lastSeq = event.seq;
      session.progressLabel = event.step.label;
      return { accepted: true, event };
    case "task_approval_required":
      session.lastSeq = event.seq;
      return { accepted: true, event };
    case "task_status":
      session.lastSeq = event.seq;
      return { accepted: true, event };
    case "activity_step":
      session.lastSeq = event.seq;
      session.progressLabel = event.step.title;
      session.activitySteps = upsertActivityStep(session.activitySteps, event.step);
      return { accepted: true, event };
    case "computer_use_live":
      session.lastSeq = event.seq;
      session.computerUseSnapshot = event.snapshot;
      return { accepted: true, event };
    case "start":
      if (session.status !== "idle")
        return reject(session, "invalid_event", "Stream already started");
      session.status = "streaming";
      session.lastSeq = event.seq;
      session.provider = event.provider;
      if (event.title && !session.draft.title) session.draft.title = event.title;
      return { accepted: true, event };
    case "op": {
      if (session.status !== "streaming") return reject(session, "not_started");
      const nextDraft = structuredClone(session.draft);
      try {
        validateStreamOp(event.op);
        const { boundDataset } = applyOpToDraft(nextDraft, event.op, session.lang);
        session.draft = nextDraft;
        session.lastSeq = event.seq;
        const firstOp = session.opCount === 0;
        session.opCount++;
        return { accepted: true, event, firstOp, boundDataset };
      } catch (err) {
        return reject(
          session,
          "invalid_op",
          err instanceof Error ? err.message : "Invalid op",
        );
      }
    }
    case "text_delta": {
      if (session.status !== "streaming") return reject(session, "not_started");
      session.lastSeq = event.seq;
      session.streamedText += event.delta;
      return { accepted: true, event };
    }
    case "canvas_mode": {
      if (session.status !== "streaming") return reject(session, "not_started");
      session.lastSeq = event.seq;
      session.canvasMode = event.mode;
      return { accepted: true, event };
    }
    case "commit":
      if (session.status !== "streaming") return reject(session, "not_started");
      if (
        event.intent === undefined &&
        event.pappActions === undefined &&
        event.openuiProgram === undefined &&
        event.markdown === undefined
      ) {
        try {
          finalizeStreamSpec(session);
        } catch (err) {
          return reject(
            session,
            "invalid_commit",
            err instanceof Error ? err.message : "Incomplete draft",
          );
        }
      }
      session.status = "committed";
      session.lastSeq = event.seq;
      session.usage = event.usage;
      session.committedIntent = event.intent;
      if (typeof event.openuiProgram === "string")
        session.committedOpenUIProgram = event.openuiProgram;
      if (typeof event.markdown === "string")
        session.committedMarkdown = event.markdown;
      if (typeof event.title === "string" && event.title.trim())
        session.committedTitle = event.title.trim();
      if (event.canvasMode !== undefined) {
        session.committedCanvasMode = event.canvasMode;
        session.canvasMode = event.canvasMode;
      }
      if (event.research !== undefined) session.committedResearch = event.research;
      if (event.pappActions !== undefined) session.committedPAppActions = event.pappActions;
      if (Array.isArray(event.initialRows) && event.initialRows.length > 0) {
        session.committedInitialRows = event.initialRows as InitialDatasetRow[];
      }
      if (Array.isArray(event.paQuestions) && event.paQuestions.length > 0) {
        session.committedPaQuestions = event.paQuestions as PAQuestion[];
      }
      if (typeof event.paNote === "string" && event.paNote.trim()) {
        session.committedPaNote = event.paNote.trim();
      }
      if (event.evolutionMode !== undefined)
        session.committedEvolutionMode = event.evolutionMode;
      if (event.proactiveSnapshotTitle !== undefined)
        session.committedProactiveSnapshotTitle = event.proactiveSnapshotTitle;
      if (event.backendSession !== undefined)
        session.committedBackendSession = event.backendSession;
      if (event.contextUsage !== undefined)
        session.committedContextUsage = event.contextUsage;
      if (event.detectedRoutine !== undefined)
        session.committedDetectedRoutine = event.detectedRoutine;
      return { accepted: true, event };
    case "abort":
      session.status = "aborted";
      session.lastSeq = event.seq;
      session.abortReason = event.reason;
      return { accepted: true, event };
    case "error":
      session.status = "error";
      session.lastSeq = event.seq;
      session.errorCode = event.code;
      session.errorMessage = event.message;
      return { accepted: true, event };
  }
}

function buildCandidateSpec(
  draft: DraftState,
  lang: "en" | "zh",
  allowProvisionalMetric: boolean,
): StudioSpec | null {
  if (!draft.title || !draft.fields.length) return null;
  const fields =
    draft.fields.some((f) => f.required) || !allowProvisionalMetric
      ? draft.fields
      : draft.fields.map((f, i) => (i === 0 ? { ...f, required: true } : f));
  const metrics: StudioMetric[] = draft.metrics.length
    ? draft.metrics
    : allowProvisionalMetric
      ? [
          {
            id: "provisional_total",
            label: lang === "zh" ? "总条目" : "Total",
            op: "count",
            field: null,
            where: null,
            equals: null,
            minus: null,
          },
        ]
      : [];
  if (!metrics.length) return null;
  const checked = studioDefinition.safeParse({
    title: draft.title,
    layout: draft.layout,
    fields,
    month: draft.month,
    filters: draft.filters,
    metrics,
    chart: draft.chart,
    limit: draft.limit,
    progress: draft.progress,
  });
  if (!checked.success) return null;
  assertPureViewSpec(checked.data, "ProjectedStudioSpec");
  studioNodes(checked.data);
  return checked.data;
}

const snapshotDraft = (
  draft: DraftState,
  bindings: DataBinding[],
): DraftSnapshotFields => ({
  hiddenBlocks: [...draft.hiddenBlocks],
  hiddenFields: [...draft.hiddenFields],
  bindings,
  viewOverrides: {
    ...draft.viewOverrides,
    filter: { ...draft.viewOverrides.filter },
  },
  archetype: draft.archetype ? { ...draft.archetype } : undefined,
  navigation: draft.navigation ? parseNavigationConfig(draft.navigation) : undefined,
  explicitLayout: draft.explicitLayout,
  explicitDensity: draft.explicitDensity,
  ...(draft.initialRows?.length ? { initialRows: structuredClone(draft.initialRows) } : {}),
  ...(draft.paQuestions?.length ? { paQuestions: structuredClone(draft.paQuestions) } : {}),
  ...(draft.paNote ? { paNote: draft.paNote } : {}),
});

export function projectDraftSpec(session: StreamSession): DraftProjection {
  const completeSpec = buildCandidateSpec(session.draft, session.lang, false);
  const spec = completeSpec ?? buildCandidateSpec(session.draft, session.lang, true);
  return {
    ready: spec !== null,
    complete: completeSpec !== null,
    spec,
    ...snapshotDraft(
      session.draft,
      session.draft.bindings.map((b) => ({ ...b })),
    ),
  };
}

export function finalizeStreamSpec(session: StreamSession): StreamFinalized {
  const spec = buildCandidateSpec(session.draft, session.lang, false);
  if (!spec) throw Error("Stream draft is incomplete or invalid for commit");
  return {
    spec,
    ...snapshotDraft(
      session.draft,
      session.draft.bindings.map((b) => assertPureBinding(b)),
    ),
  };
}

export type ParsedSseMessage = { event: string; data: string; id?: string };

export class SseLineParser {
  private buffer = "";
  private eventName = "message";
  private dataLines: string[] = [];
  private lastId?: string;

  push(chunk: string): ParsedSseMessage[] {
    this.buffer += chunk.replace(/\r\n?/g, "\n");
    const out: ParsedSseMessage[] = [];
    for (let nl = this.buffer.indexOf("\n"); nl !== -1;) {
      const msg = this.consumeLine(this.buffer.slice(0, nl));
      this.buffer = this.buffer.slice(nl + 1);
      if (msg) out.push(msg);
      nl = this.buffer.indexOf("\n");
    }
    return out;
  }

  flush(): ParsedSseMessage[] {
    const out: ParsedSseMessage[] = [];
    if (this.buffer) {
      const msg = this.consumeLine(this.buffer);
      if (msg) out.push(msg);
      this.buffer = "";
    }
    const trailing = this.dispatch();
    if (trailing) out.push(trailing);
    return out;
  }

  private consumeLine(line: string): ParsedSseMessage | null {
    if (!line) return this.dispatch();
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const key = colon === -1 ? line : line.slice(0, colon);
    let val = colon === -1 ? "" : line.slice(colon + 1);
    if (val.startsWith(" ")) val = val.slice(1);
    if (key === "event") this.eventName = val || "message";
    else if (key === "data") this.dataLines.push(val);
    else if (key === "id") this.lastId = val;
    return null;
  }

  private dispatch(): ParsedSseMessage | null {
    if (!this.dataLines.length) {
      this.eventName = "message";
      return null;
    }
    const msg: ParsedSseMessage = {
      event: this.eventName,
      data: this.dataLines.join("\n"),
      ...(this.lastId !== undefined ? { id: this.lastId } : {}),
    };
    this.eventName = "message";
    this.dataLines = [];
    return msg;
  }
}

export type SubSurfaceStreamState = {
  readonly surfaceId: string;
  readonly runId: string;
  readonly slotId: string;
  readonly session: StreamSession;
  readonly controller: AbortController;
  readonly touchesGlobalCache: false;
  apply: (rawEvent: unknown) => StreamApplyResult;
  project: () => DraftProjection;
  abort: (reason?: string) => void;
};

export function createSubSurfaceStream(input: {
  parentSurfaceId: string;
  slotId: string;
  runId: string;
  lang?: "en" | "zh";
}): SubSurfaceStreamState {
  const slotId = input.slotId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "slot";
  const surfaceId = `${input.parentSurfaceId.slice(0, 48)}:sub:${slotId}`;
  const controller = new AbortController();
  const session = createStreamSession({
    runId: input.runId,
    surfaceId,
    baseRevision: 0,
    lang: input.lang ?? "en",
    mode: "create",
  });
  return {
    surfaceId,
    runId: input.runId,
    slotId,
    session,
    controller,
    touchesGlobalCache: false as const,
    apply: (rawEvent) =>
      controller.signal.aborted
        ? reject(session, "terminal_session")
        : applyStreamEvent(session, rawEvent),
    project: () => projectDraftSpec(session),
    abort(reason = "overlay_closed") {
      if (!controller.signal.aborted) controller.abort();
      if (!isTerminal(session.status)) {
        session.status = "aborted";
        session.abortReason = reason;
      }
    },
  };
}
