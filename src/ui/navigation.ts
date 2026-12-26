import { z } from "zod/v4";
import {
  hostConfirmActions,
  navigationProtocolVersion,
  overlayKinds,
  viewKinds,
  type ArchetypeId,
  type HostConfirmAction,
  type OverlayKind,
  type StudioSpec,
} from "./protocol.ts";
import { assertPureBinding, dataBindingSchema, type DataBinding } from "./datasets.ts";
import {
  CONTROL_MARKUP_RE,
  PURE_VIEW_FORBIDDEN_RULES,
  isPrototypeKey,
  safeIdSchema,
  walkSafePayload,
  wordSet,
} from "./guards.ts";

const FORBIDDEN_NAV_KEYS = wordSet(
  "onClick onSubmit onConfirm onClose onChange handler callback script code eval fn func function href url src redirect targetUrl externalUrl exec command sql rawSql bypassHost innerHTML dangerouslySetInnerHTML",
);

const DANGEROUS_SCHEME_RE = /\b(?:javascript|vbscript|data|blob|file)\s*:/i;
const EXTERNAL_URL_RE = /(?:https?:\/\/|(?:^|\s)\/\/[a-z0-9])/i;
const INLINE_JS_RE =
  /(?:\b(?:eval|Function|setTimeout|setInterval|fetch)\s*\(|\b(?:window|document|globalThis)\s*\.|\bon[a-z]+\s*=|=>\s*\{)/i;

export function assertSafeNavigationString(value: string, context = "Navigation"): void {
  if (CONTROL_MARKUP_RE.test(value))
    throw Error(`${context}: control characters or markup are forbidden`);
  if (DANGEROUS_SCHEME_RE.test(value))
    throw Error(`${context}: dangerous URI scheme is forbidden`);
  if (EXTERNAL_URL_RE.test(value))
    throw Error(`${context}: external URL injection is forbidden`);
  if (INLINE_JS_RE.test(value))
    throw Error(`${context}: inline JavaScript callback/code is forbidden`);
}

const NAV_FORBIDDEN_RULES = [
  {
    keys: FORBIDDEN_NAV_KEYS,
    message: (c: string, k: string) => `${c}: forbidden callback/URL key "${k}"`,
  },
  ...PURE_VIEW_FORBIDDEN_RULES,
];

export const assertSafeNavigationPayload = (raw: unknown, context = "Navigation"): void =>
  walkSafePayload(raw, {
    context,
    rejectExecutable: true,
    forbidden: NAV_FORBIDDEN_RULES,
    checkString: assertSafeNavigationString,
    allowFieldMap: true,
    validateFieldMapValues: true,
    protoMessage: (c, k) => `${c}: unsafe prototype key "${k}"`,
  });

const safeText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !CONTROL_MARKUP_RE.test(v), "Unsafe characters")
    .refine((v) => !DANGEROUS_SCHEME_RE.test(v), "Dangerous URI scheme")
    .refine((v) => !EXTERNAL_URL_RE.test(v), "External URL not allowed")
    .refine((v) => !INLINE_JS_RE.test(v), "Inline JS not allowed");

export const viewIdSchema = safeIdSchema(32, /^[a-z][a-zA-Z0-9_-]{0,31}$/);
export const safeTaskIdSchema = safeIdSchema(80, /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/);
export const safeTitleSchema = safeText(1, 60);
export const safeBodySchema = safeText(1, 240);
export const safePromptSchema = safeText(2, 240);
const safeParamKeySchema = safeIdSchema(30, /^[a-z][a-zA-Z0-9_]{0,29}$/);

export const navParamValueSchema = z.union([
  safeText(0, 160),
  z.number().finite(),
  z.boolean(),
]);
export type NavParamValue = z.infer<typeof navParamValueSchema>;
export const navParamsSchema = z
  .record(safeParamKeySchema, navParamValueSchema)
  .refine((r) => Object.keys(r).length <= 12, "Too many params");
export type NavParams = z.infer<typeof navParamsSchema>;

export const hostConfirmActionSchema = z.enum(hostConfirmActions);
export const overlayKindSchema = z.enum(overlayKinds);
export const viewKindSchema = z.enum(viewKinds);
const confirmOk = (o: {
  kind: OverlayKind;
  confirmHostAction?: HostConfirmAction | null;
}) => o.kind !== "confirm" || Boolean(o.confirmHostAction);
const confirmMsg = "Confirm overlay must declare a whitelisted confirmHostAction";

const overlayBaseFields = {
  kind: overlayKindSchema,
  title: safeTitleSchema,
  viewId: viewIdSchema.optional(),
  body: safeBodySchema.optional(),
  params: navParamsSchema.optional(),
  confirmHostAction: hostConfirmActionSchema.optional(),
  dynamicPrompt: safePromptSchema.optional(),
};

export const navigateActionSchema = z.strictObject({
  type: z.literal("navigate"),
  viewId: viewIdSchema,
  label: safeTitleSchema.optional(),
  params: navParamsSchema.optional(),
  dynamicPrompt: safePromptSchema.optional(),
});
export const backActionSchema = z.strictObject({ type: z.literal("back") });
export const forwardActionSchema = z.strictObject({ type: z.literal("forward") });
export const openOverlayActionSchema = z
  .strictObject({ type: z.literal("openOverlay"), ...overlayBaseFields })
  .refine(confirmOk, confirmMsg);
export const closeOverlayActionSchema = z.strictObject({
  type: z.literal("closeOverlay"),
});
export const openWorkspaceTaskActionSchema = z
  .strictObject({
    type: z.literal("openWorkspaceTask"),
    targetTaskId: safeTaskIdSchema.optional(),
    targetPinName: safeTitleSchema.optional(),
    params: navParamsSchema.optional(),
  })
  .refine(
    (a) => Boolean(a.targetTaskId || a.targetPinName),
    "openWorkspaceTask requires targetTaskId or targetPinName",
  );

export const uiActionSchema = z.discriminatedUnion("type", [
  navigateActionSchema,
  backActionSchema,
  forwardActionSchema,
  openOverlayActionSchema,
  closeOverlayActionSchema,
  openWorkspaceTaskActionSchema,
]);
export type UiAction = z.infer<typeof uiActionSchema>;

export const viewLayoutSchema = z.enum([
  "single",
  "split",
  "columns",
  "form",
  "cards",
  "table",
]);
export const viewSlotComponentSchema = z.enum([
  "filters",
  "metrics",
  "limit",
  "chart",
  "records",
  "form",
  "detailCard",
  "compareGrid",
  "triageBar",
  "dynamicSlot",
  "actionBar",
]);
export type ViewSlotComponent = z.infer<typeof viewSlotComponentSchema>;
const placementSchema = z.enum(["header", "row", "detail", "footer"]);
const variantSchema = z.enum(["primary", "secondary", "danger"]);

export const viewActionTriggerSchema = z.strictObject({
  id: viewIdSchema,
  label: safeTitleSchema,
  placement: placementSchema.default("header"),
  variant: variantSchema.default("secondary"),
  action: uiActionSchema,
});
export type ViewActionTrigger = z.infer<typeof viewActionTriggerSchema>;

export const viewDefinitionSchema = z.strictObject({
  id: viewIdSchema,
  kind: viewKindSchema.default("custom"),
  title: safeTitleSchema,
  layout: viewLayoutSchema.default("single"),
  components: z.array(viewSlotComponentSchema).min(1).max(8),
  bindings: z.array(dataBindingSchema).max(6).optional(),
  actions: z.array(viewActionTriggerSchema).max(8).optional(),
  dynamicPrompt: safePromptSchema.optional(),
});
export type ViewDefinition = z.infer<typeof viewDefinitionSchema>;

export const overlayPresetSchema = z
  .strictObject({ id: viewIdSchema, ...overlayBaseFields })
  .refine(confirmOk, confirmMsg);
export type OverlayPreset = z.infer<typeof overlayPresetSchema>;

export const navigationConfigSchema = z
  .strictObject({
    version: z.literal(navigationProtocolVersion).default(navigationProtocolVersion),
    initialViewId: viewIdSchema.default("main"),
    views: z.array(viewDefinitionSchema).min(1).max(12),
    overlays: z.array(overlayPresetSchema).max(12).optional(),
  })
  .refine((cfg) => {
    const viewIds = cfg.views.map((v) => v.id);
    if (new Set(viewIds).size !== viewIds.length || !viewIds.includes(cfg.initialViewId))
      return false;
    return (
      !cfg.overlays || new Set(cfg.overlays.map((o) => o.id)).size === cfg.overlays.length
    );
  }, "Invalid navigation config: duplicate IDs or missing initialViewId");
export type NavigationConfig = z.infer<typeof navigationConfigSchema>;

const strictParamList = z
  .array(z.strictObject({ key: safeParamKeySchema, value: navParamValueSchema }))
  .max(12)
  .nullable();
const strictOverlayBase = {
  kind: overlayKindSchema,
  title: safeTitleSchema,
  viewId: viewIdSchema.nullable(),
  body: safeBodySchema.nullable(),
  confirmHostAction: hostConfirmActionSchema.nullable(),
  dynamicPrompt: safePromptSchema.nullable(),
};

const strictUiActionSchema = z.union([
  z.strictObject({
    type: z.literal("navigate"),
    viewId: viewIdSchema,
    label: safeTitleSchema.nullable(),
    params: strictParamList,
    dynamicPrompt: safePromptSchema.nullable(),
  }),
  backActionSchema,
  forwardActionSchema,
  z
    .strictObject({
      type: z.literal("openOverlay"),
      ...strictOverlayBase,
      params: strictParamList,
    })
    .refine(confirmOk, confirmMsg),
  closeOverlayActionSchema,
  z
    .strictObject({
      type: z.literal("openWorkspaceTask"),
      targetTaskId: safeTaskIdSchema.nullable(),
      targetPinName: safeTitleSchema.nullable(),
      params: strictParamList,
    })
    .refine(
      (a) => Boolean(a.targetTaskId || a.targetPinName),
      "openWorkspaceTask requires targetTaskId or targetPinName",
    ),
]);

export const studioNavigationPatchOpSchema = z.union([
  z.strictObject({
    op: z.literal("upsertView"),
    view: z.strictObject({
      id: viewIdSchema,
      kind: viewKindSchema,
      title: safeTitleSchema,
      layout: viewLayoutSchema,
      components: z.array(viewSlotComponentSchema).min(1).max(8),
      dynamicPrompt: safePromptSchema.nullable(),
    }),
  }),
  z.strictObject({
    op: z.literal("upsertOverlay"),
    overlay: z
      .strictObject({ id: viewIdSchema, ...strictOverlayBase })
      .refine(confirmOk, confirmMsg),
  }),
  z.strictObject({
    op: z.literal("setViewAction"),
    viewId: viewIdSchema,
    trigger: z.strictObject({
      id: viewIdSchema,
      label: safeTitleSchema,
      placement: placementSchema,
      variant: variantSchema,
      action: strictUiActionSchema,
    }),
  }),
]);
export type StudioNavigationPatchOp = z.infer<typeof studioNavigationPatchOpSchema>;

export const navigationPatchOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("upsertView"), view: viewDefinitionSchema }),
  z.strictObject({
    op: z.literal("upsertOverlay"),
    overlay: overlayPresetSchema,
  }),
  z.strictObject({
    op: z.literal("setViewAction"),
    viewId: viewIdSchema,
    trigger: viewActionTriggerSchema,
  }),
]);
export type NavigationPatchOp = z.infer<typeof navigationPatchOpSchema>;

const omitNulls = (obj: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== null && v !== undefined),
  );

export function normalizeStudioNavigationPatchOp(
  op: StudioNavigationPatchOp,
): NavigationPatchOp {
  assertSafeNavigationPayload(op, "StudioNavigationPatchOp");
  if (op.op === "upsertView")
    return navigationPatchOpSchema.parse({
      op: "upsertView",
      view: omitNulls(op.view),
    });
  if (op.op === "upsertOverlay")
    return navigationPatchOpSchema.parse({
      op: "upsertOverlay",
      overlay: omitNulls(op.overlay),
    });
  const raw = op.trigger.action;
  const actionObj = omitNulls(raw);
  if ("params" in raw) {
    if (raw.params?.length) {
      const params: NavParams = {};
      for (const { key, value } of raw.params) {
        if (isPrototypeKey(key)) throw Error("Unsafe param key");
        params[key] = value;
      }
      actionObj.params = params;
    } else delete actionObj.params;
  }
  return navigationPatchOpSchema.parse({
    op: "setViewAction",
    viewId: op.viewId,
    trigger: { ...op.trigger, action: parseUiAction(actionObj) },
  });
}

export function parseUiAction(raw: unknown): UiAction {
  assertSafeNavigationPayload(raw, "UiAction");
  return uiActionSchema.parse(raw);
}
export function parseViewDefinition(raw: unknown): ViewDefinition {
  assertSafeNavigationPayload(raw, "ViewDefinition");
  const parsed = viewDefinitionSchema.parse(raw);
  parsed.bindings?.forEach((b) => assertPureBinding(b));
  return parsed;
}
export function parseOverlayPreset(raw: unknown): OverlayPreset {
  assertSafeNavigationPayload(raw, "OverlayPreset");
  return overlayPresetSchema.parse(raw);
}
export function parseNavigationConfig(raw: unknown): NavigationConfig {
  assertSafeNavigationPayload(raw, "NavigationConfig");
  const parsed = navigationConfigSchema.parse(raw);
  parsed.views.forEach((v) => v.bindings?.forEach((b) => assertPureBinding(b)));
  return parsed;
}

export type ViewStateSnapshot = {
  search: string;
  filter: Record<string, string>;
  month: string;
  order?: string;
  layout?: "cards" | "table";
  scrollTop: number;
  selectedId?: string;
  selectedIds?: string[];
};
export type NavStackEntry = {
  viewId: string;
  title: string;
  params?: NavParams;
  savedState?: ViewStateSnapshot;
  dynamicPrompt?: string;
};
export type OverlayState = {
  id: string;
  kind: OverlayKind;
  title: string;
  viewId?: string;
  body?: string;
  params?: NavParams;
  confirmHostAction?: HostConfirmAction;
  dynamicPrompt?: string;
};
export type NavigationState = {
  stack: NavStackEntry[];
  forwardStack?: NavStackEntry[];
  overlay: OverlayState | null;
};
export type ApplyActionResult = {
  state: NavigationState;
  restoredState?: ViewStateSnapshot;
  crossAppAction?: Extract<UiAction, { type: "openWorkspaceTask" }>;
};
export type CrossAppEntry = {
  fromTaskId: string;
  fromTitle: string;
  fromViewState?: ViewStateSnapshot;
  toTaskId: string;
  toTitle: string;
  params?: NavParams;
};
export type ReadOnlyViewParams = {
  search?: string;
  filter: Record<string, string>;
  rowId?: string;
  compareIds?: string[];
};

export const cloneViewState = (
  state?: ViewStateSnapshot,
): ViewStateSnapshot | undefined =>
  state && {
    ...state,
    filter: { ...state.filter },
    scrollTop: Number.isFinite(state.scrollTop) ? Math.max(0, state.scrollTop) : 0,
    selectedIds: state.selectedIds?.slice(),
  };

export const createNavigationState = (
  config?: NavigationConfig,
  rootTitle = "Main",
): NavigationState => {
  const initialId = config?.initialViewId ?? "main";
  return {
    stack: [
      {
        viewId: initialId,
        title: config?.views.find((v) => v.id === initialId)?.title ?? rootTitle,
      },
    ],
    forwardStack: [],
    overlay: null,
  };
};

export const currentNavEntry = (state: NavigationState): NavStackEntry =>
  state.stack[state.stack.length - 1] ?? { viewId: "main", title: "Main" };

export const canNavigateBack = (state: NavigationState): boolean =>
  state.stack.length > 1;

export const canNavigateForward = (state: NavigationState): boolean =>
  (state.forwardStack?.length ?? 0) > 0;

export function navigateForward(
  state: NavigationState,
  currentViewState?: ViewStateSnapshot,
): { state: NavigationState; restoredState?: ViewStateSnapshot } {
  const fwd = state.forwardStack ?? [];
  if (fwd.length === 0) return { state };
  const [nextEntry, ...restForward] = fwd;
  const nextStack = state.stack.map((e, i) =>
    i === state.stack.length - 1 && currentViewState
      ? { ...e, savedState: cloneViewState(currentViewState) ?? e.savedState }
      : e,
  );
  nextStack.push(nextEntry);
  return {
    state: { stack: nextStack, forwardStack: restForward, overlay: null },
    restoredState: cloneViewState(nextEntry.savedState),
  };
}

export function applyUiAction(
  state: NavigationState,
  rawAction: unknown,
  opts?: { config?: NavigationConfig; currentViewState?: ViewStateSnapshot },
): ApplyActionResult {
  const action = parseUiAction(rawAction);
  if (action.type === "openWorkspaceTask") return { state, crossAppAction: action };
  if (action.type === "closeOverlay")
    return state.overlay
      ? {
          state: {
            stack: state.stack,
            forwardStack: state.forwardStack ?? [],
            overlay: null,
          },
        }
      : { state };
  if (action.type === "back")
    return navigateToBreadcrumb(
      state,
      state.stack.length - 2,
      opts?.currentViewState,
    );
  if (action.type === "forward")
    return navigateForward(state, opts?.currentViewState);
  if (action.type === "navigate") {
    const target = opts?.config?.views.find((v) => v.id === action.viewId);
    if (opts?.config && !target) throw Error(`Unknown target view "${action.viewId}"`);
    const nextStack = state.stack.map((e, i) =>
      i === state.stack.length - 1
        ? {
            ...e,
            savedState: cloneViewState(opts?.currentViewState) ?? e.savedState,
          }
        : e,
    );
    const entry: NavStackEntry = {
      viewId: action.viewId,
      title: action.label ?? target?.title ?? action.viewId,
      params: action.params ? { ...action.params } : undefined,
      dynamicPrompt: action.dynamicPrompt ?? target?.dynamicPrompt,
    };
    if (nextStack.length >= 12) nextStack[nextStack.length - 1] = entry;
    else nextStack.push(entry);
    return { state: { stack: nextStack, forwardStack: [], overlay: null } };
  }
  const target = action.viewId
    ? opts?.config?.views.find((v) => v.id === action.viewId)
    : undefined;
  if (opts?.config && action.viewId && !target)
    throw Error(`Unknown overlay view "${action.viewId}"`);
  return {
    state: {
      stack: state.stack,
      forwardStack: state.forwardStack ?? [],
      overlay: {
        id: `${action.kind}:${action.viewId ?? "panel"}:${Date.now()}`,
        kind: action.kind,
        title: action.title,
        viewId: action.viewId,
        body: action.body,
        params: action.params ? { ...action.params } : undefined,
        confirmHostAction: action.confirmHostAction,
        dynamicPrompt: action.dynamicPrompt ?? target?.dynamicPrompt,
      },
    },
  };
}

export function navigateToBreadcrumb(
  state: NavigationState,
  index: number,
  currentViewState?: ViewStateSnapshot,
): { state: NavigationState; restoredState?: ViewStateSnapshot } {
  if (index < 0 || index >= state.stack.length - 1) return { state };
  const withSavedTop = state.stack.map((e, i) =>
    i === state.stack.length - 1 && currentViewState
      ? { ...e, savedState: cloneViewState(currentViewState) ?? e.savedState }
      : e,
  );
  const stack = withSavedTop.slice(0, index + 1);
  const popped = withSavedTop.slice(index + 1);
  const forwardStack = [...popped, ...(state.forwardStack ?? [])].slice(0, 12);
  return {
    state: { stack, forwardStack, overlay: null },
    restoredState: cloneViewState(stack[stack.length - 1]?.savedState),
  };
}

export function pushCrossAppReturn(
  stack: readonly CrossAppEntry[],
  entry: CrossAppEntry,
): CrossAppEntry[] {
  if (!entry.fromTaskId || !entry.toTaskId || entry.fromTaskId === entry.toTaskId)
    return stack.slice();
  return [
    ...stack.slice(-11),
    {
      ...entry,
      fromViewState: cloneViewState(entry.fromViewState),
      params: entry.params ? { ...entry.params } : undefined,
    },
  ];
}

export const popCrossAppReturn = (stack: readonly CrossAppEntry[]) =>
  stack.length
    ? { entry: stack[stack.length - 1], stack: stack.slice(0, -1) }
    : { stack: [] };

export function resolveWorkspaceTarget<
  T extends {
    id: string;
    title: string;
    alias?: string;
    archived?: number;
    pin?: { kind: string };
  },
>(tasks: readonly T[], rawAction: unknown): T | undefined {
  const action = parseUiAction(rawAction);
  if (action.type !== "openWorkspaceTask") return undefined;
  const activeTasks = tasks.filter((t) => !t.archived);
  if (action.targetTaskId) return activeTasks.find((t) => t.id === action.targetTaskId);
  if (!action.targetPinName) return undefined;
  const wanted = action.targetPinName.trim().toLowerCase();
  const match = (t: T) =>
    t.alias?.trim().toLowerCase() === wanted || t.title.trim().toLowerCase() === wanted;
  return activeTasks.find((t) => Boolean(t.pin) && match(t)) ?? activeTasks.find(match);
}

export function extractReadOnlyParams(rawParams?: NavParams): ReadOnlyViewParams {
  const out: ReadOnlyViewParams = { filter: {} };
  if (!rawParams) return out;
  for (const [k, v] of Object.entries(navParamsSchema.parse(rawParams))) {
    if (typeof v !== "string") continue;
    if (k === "search") out.search = v.slice(0, 80);
    else if (k === "rowId") out.rowId = v;
    else if (k === "compareIds")
      out.compareIds = v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 6);
    else if (k.startsWith("filter_") && k.length > 7 && !isPrototypeKey(k.slice(7)))
      out.filter[k.slice(7)] = v;
  }
  return out;
}

function upsertById<T extends { id: string }>(list: T[], item: T) {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) list[i] = item;
  else list.push(item);
}

export function applyNavigationPatchOp(
  config: NavigationConfig,
  rawOp: unknown,
): NavigationConfig {
  assertSafeNavigationPayload(rawOp, "NavigationPatchOp");
  const op = navigationPatchOpSchema.parse(rawOp);
  const next: NavigationConfig = structuredClone(config);
  if (op.op === "upsertView") upsertById(next.views, parseViewDefinition(op.view));
  else if (op.op === "upsertOverlay")
    upsertById((next.overlays ??= []), parseOverlayPreset(op.overlay));
  else {
    const target = next.views.find((v) => v.id === op.viewId);
    if (!target) throw Error(`Unknown view "${op.viewId}"`);
    upsertById((target.actions ??= []), op.trigger);
  }
  return parseNavigationConfig(next);
}

export function defaultNavigationForArchetype(
  archetypeId: ArchetypeId | undefined,
  spec: Pick<StudioSpec, "title" | "layout">,
  lang: "en" | "zh" = "en",
  opts?: { defaultOpenItemMode?: "drawer" | "detail" },
): NavigationConfig {
  const t = (en: string, cn: string) => (lang === "zh" ? cn : en);
  const bindings: DataBinding[] = [
    {
      bindingId: "mini:records",
      nodeId: "records",
      slot: "rows",
      datasetId: "mini.records",
      requiredCapability: "local",
    },
  ];
  const mkView = (
    id: string,
    kind: ViewDefinition["kind"],
    title: string,
    layout: ViewDefinition["layout"],
    components: ViewSlotComponent[],
    extra?: { actions?: ViewActionTrigger[]; dynamicPrompt?: string },
  ): ViewDefinition => ({ id, kind, title, layout, components, bindings, ...extra });
  const mainView = (actions?: ViewActionTrigger[]) =>
    mkView(
      "main",
      "main",
      spec.title,
      spec.layout,
      ["filters", "metrics", "records"],
      actions ? { actions } : undefined,
    );
  const trig = (
    id: string,
    label: string,
    placement: ViewActionTrigger["placement"],
    action: UiAction,
    variant: ViewActionTrigger["variant"] = "secondary",
  ): ViewActionTrigger => ({ id, label, placement, variant, action });
  const confirmDel = (title: string, body: string): OverlayPreset => ({
    id: "deleteConfirm",
    kind: "confirm",
    title,
    body,
    confirmHostAction: "removeRow",
  });
  const finish = (views: ViewDefinition[], overlays: OverlayPreset[]) =>
    parseNavigationConfig({
      version: navigationProtocolVersion,
      initialViewId: "main",
      views,
      overlays,
    });

  if (archetypeId === "inbox") {
    const dTitle = t("Item detail", "条目详情");
    const preferDetail = opts?.defaultOpenItemMode === "detail";
    const toDetail: UiAction = { type: "navigate", viewId: "detail", label: dTitle };
    return finish(
      [
        mainView([
          trig(
            "openDrawer",
            preferDetail ? t("Full view", "全页详情") : t("Detail drawer", "详情抽屉"),
            "row",
            preferDetail
              ? toDetail
              : { type: "openOverlay", kind: "drawer", title: dTitle, viewId: "detail" },
          ),
          trig("openDetailPage", t("Full view", "全页详情"), "detail", toDetail),
        ]),
        mkView(
          "detail",
          "detail",
          dTitle,
          "single",
          ["detailCard", "triageBar", "dynamicSlot"],
          {
            dynamicPrompt: t(
              "Deep detail analysis: summarize item context, triage priority, and next actions",
              "深度详情分析：提炼条目背景、优先级建议与后续处理步骤",
            ),
          },
        ),
      ],
      [
        { id: "detailDrawer", kind: "drawer", title: dTitle, viewId: "detail" },
        {
          id: "editModal",
          kind: "modal",
          title: t("Edit item", "编辑条目"),
          viewId: "detail",
          confirmHostAction: "saveRow",
        },
        confirmDel(
          t("Confirm delete item", "确认删除条目"),
          t("Delete this item permanently?", "删除后将无法恢复该条目，是否继续？"),
        ),
      ],
    );
  }
  if (archetypeId === "board") {
    const dTitle = t("Task detail", "任务详情");
    const editTitle = t("Edit task", "编辑任务");
    return finish(
      [
        mainView([
          trig("openCardDrawer", t("Card detail", "任务详情"), "row", {
            type: "openOverlay",
            kind: "drawer",
            title: dTitle,
            viewId: "detail",
          }),
          trig("openCardEditor", editTitle, "row", {
            type: "openOverlay",
            kind: "modal",
            title: editTitle,
            confirmHostAction: "saveRow",
          }),
        ]),
        mkView(
          "detail",
          "detail",
          dTitle,
          "single",
          ["detailCard", "triageBar", "dynamicSlot"],
          {
            dynamicPrompt: t(
              "Deep detail analysis: break down blockers, checklist items, and next steps",
              "深度详情分析：拆解任务阻塞点、交付检查项与推进建议",
            ),
          },
        ),
      ],
      [
        { id: "cardDrawer", kind: "drawer", title: dTitle, viewId: "detail" },
        {
          id: "editModal",
          kind: "modal",
          title: editTitle,
          confirmHostAction: "saveRow",
        },
        confirmDel(
          t("Confirm delete task", "确认删除任务"),
          t("Delete this task card?", "确定删除该任务卡片？"),
        ),
      ],
    );
  }
  if (archetypeId === "explore") {
    const comparePrompt = t(
      "Dynamic comparison analysis: compare price, score, and value tradeoffs",
      "动态对比分析：对比所选候选的价格、评分与性价比建议",
    );
    const compareTitle = t("Compare items", "方案对比");
    const sideTitle = t("Side-by-side compare", "并排对比");
    return finish(
      [
        mainView([
          trig(
            "openCompareView",
            t("Compare view", "对比子视图"),
            "header",
            { type: "navigate", viewId: "compare", label: compareTitle },
            "primary",
          ),
          trig("openCompareModal", t("Compare modal", "对比弹窗"), "header", {
            type: "openOverlay",
            kind: "modal",
            title: sideTitle,
            viewId: "compare",
            dynamicPrompt: comparePrompt,
          }),
        ]),
        mkView(
          "compare",
          "compare",
          compareTitle,
          "columns",
          ["compareGrid", "dynamicSlot"],
          { dynamicPrompt: comparePrompt },
        ),
        mkView(
          "detail",
          "detail",
          t("Item detail", "商品 / 候选项详情"),
          "single",
          ["detailCard", "triageBar", "dynamicSlot"],
          {
            dynamicPrompt: t(
              "AI buying advice: evaluate tradeoffs, key strengths, and ideal users for this item",
              "AI 深度选购建议：围绕该单品核心亮点、优缺点与性价比给出选购建议",
            ),
          },
        ),
      ],
      [
        {
          id: "compareModal",
          kind: "modal",
          title: sideTitle,
          viewId: "compare",
          dynamicPrompt: comparePrompt,
        },
        confirmDel(
          t("Confirm remove item", "确认移除候选项"),
          t("Delete this candidate item?", "确认删除该候选项？"),
        ),
      ],
    );
  }
  if (archetypeId === "schedule") {
    const dTitle = t("Agenda detail", "日程详情");
    const editTitle = t("Edit event", "编辑日程");
    return finish(
      [
        mainView([
          trig("openAgendaDrawer", dTitle, "row", {
            type: "openOverlay",
            kind: "drawer",
            title: dTitle,
            viewId: "detail",
          }),
          trig("openAgendaEditor", editTitle, "row", {
            type: "openOverlay",
            kind: "modal",
            title: editTitle,
            confirmHostAction: "saveRow",
          }),
        ]),
        mkView(
          "detail",
          "detail",
          dTitle,
          "single",
          ["detailCard", "triageBar", "dynamicSlot"],
          {
            dynamicPrompt: t(
              "Agenda assistant: check overlap conflicts, summarize attendees, and suggest rescheduling slots",
              "日程助手：检查时间冲突、汇总参与人与议程要点，并给出顺延调整建议",
            ),
          },
        ),
      ],
      [
        { id: "agendaDrawer", kind: "drawer", title: dTitle, viewId: "detail" },
        {
          id: "editModal",
          kind: "modal",
          title: editTitle,
          confirmHostAction: "saveRow",
        },
        confirmDel(
          t("Confirm delete event", "确认删除日程"),
          t("Delete this scheduled item?", "确定删除该条日程安排？"),
        ),
      ],
    );
  }
  if (archetypeId === "doc") {
    const dTitle = t("Section detail", "章节详情");
    const editTitle = t("Edit section", "编辑章节");
    return finish(
      [
        mainView([
          trig("openSectionDrawer", dTitle, "row", {
            type: "openOverlay",
            kind: "drawer",
            title: dTitle,
            viewId: "detail",
          }),
          trig("openSectionEditor", editTitle, "row", {
            type: "openOverlay",
            kind: "modal",
            title: editTitle,
            confirmHostAction: "saveRow",
          }),
        ]),
        mkView(
          "detail",
          "detail",
          dTitle,
          "single",
          ["detailCard", "triageBar", "dynamicSlot"],
          {
            dynamicPrompt: t(
              "Document review: distill key takeaways, open questions, and action items from this section",
              "文档审阅：提炼本节核心结论、待确认问题与可执行行动项",
            ),
          },
        ),
      ],
      [
        { id: "sectionDrawer", kind: "drawer", title: dTitle, viewId: "detail" },
        {
          id: "editModal",
          kind: "modal",
          title: editTitle,
          confirmHostAction: "saveRow",
        },
        confirmDel(
          t("Confirm delete section", "确认删除章节"),
          t("Delete this document section?", "确定删除该文档章节？"),
        ),
      ],
    );
  }
  if (archetypeId === "chart") {
    const dTitle = t("Data point detail", "指标点详情");
    const editTitle = t("Edit data point", "编辑指标点");
    return finish(
      [
        mainView([
          trig("openPointDrawer", dTitle, "row", {
            type: "openOverlay",
            kind: "drawer",
            title: dTitle,
            viewId: "detail",
          }),
          trig("openPointEditor", editTitle, "row", {
            type: "openOverlay",
            kind: "modal",
            title: editTitle,
            confirmHostAction: "saveRow",
          }),
        ]),
        mkView(
          "detail",
          "detail",
          dTitle,
          "single",
          ["detailCard", "triageBar", "dynamicSlot"],
          {
            dynamicPrompt: t(
              "Metric insight: explain variance against target, anomalies, and trend drivers",
              "指标解读：分析与目标值的偏差、异常波动与趋势驱动因素",
            ),
          },
        ),
      ],
      [
        { id: "pointDrawer", kind: "drawer", title: dTitle, viewId: "detail" },
        {
          id: "editModal",
          kind: "modal",
          title: editTitle,
          confirmHostAction: "saveRow",
        },
        confirmDel(
          t("Confirm delete data point", "确认删除指标点"),
          t("Delete this metric data point?", "确定删除该条指标数据？"),
        ),
      ],
    );
  }
  const dTitle = t("Record detail", "记录详情");
  return finish(
    [
      mainView(),
      mkView("detail", "detail", dTitle, "single", ["detailCard", "dynamicSlot"], {
        dynamicPrompt: t(
          "Expand more details: provide deeper analysis, context, and actionable next steps for this record",
          "展开更多详情：基于该条目全部字段补充深度解读与实用建议",
        ),
      }),
    ],
    [
      { id: "detailDrawer", kind: "drawer", title: dTitle, viewId: "detail" },
      confirmDel(
        t("Confirm delete", "确认删除"),
        t("Delete this record?", "确定删除该记录？"),
      ),
    ],
  );
}

/**
 * Universal default drill-down contract:
 * Ensures any Studio surface (even custom Agent-generated lists/cards/tables
 * without explicit routes) always has a valid "detail" view with on-demand AI expand.
 */
export function ensureDefaultDetailView(
  config: NavigationConfig,
  lang: "en" | "zh" = "en",
): NavigationConfig {
  const hasDetail = config.views.some((v) => v.id === "detail");
  if (hasDetail) return config;
  const t = (en: string, cn: string) => (lang === "zh" ? cn : en);
  const detailView = parseViewDefinition({
    id: "detail",
    kind: "detail",
    title: t("Item detail", "条目详情"),
    layout: "single",
    components: ["detailCard", "dynamicSlot"],
    dynamicPrompt: t(
      "Expand more details: provide deeper analysis, context, and actionable next steps for this record",
      "展开更多详情：基于该条目全部字段补充深度解读与实用建议",
    ),
  });
  return parseNavigationConfig({
    ...config,
    views: [...config.views, detailView],
  });
}
