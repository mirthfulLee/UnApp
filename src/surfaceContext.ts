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
import {
  SUPPORTED_PAPP_ACTIONS,
  defaultPAppInteractionState,
  type CrossAppPrefetchedData,
  type PAppInteractionState,
} from "./crossAppResearchTypes.ts";
import {
  createPAppRouteHistory,
  pushPAppRoute,
  summarizeActiveRoute,
} from "./pappRouter.ts";

export const MAX_SURFACE_RECENT_TURNS = 4;
export const MAX_SURFACE_TURN_CHARS = 120;
export const MAX_SURFACE_CONTEXT_BYTES = 4096;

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

const pappIdSchema = safeIdSchema(48, /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/);
const pappTitleSchema = safeShortText(48);
const pappCatSchema = safeShortText(24);
const pappDistSchema = z.number().min(0).max(500).optional();

export const pappItemOutlineSchema = z.strictObject({
  id: pappIdSchema,
  title: pappTitleSchema,
  category: pappCatSchema,
  environment: z.enum(["indoor", "outdoor", "mixed", "general"]).optional(),
  distanceKm: pappDistSchema,
});

export const pappSurfaceStateSchema = z.strictObject({
  sortBy: safeShortText(32),
  viewMode: z.enum(["cards", "map", "shortlist"]),
  shortlistedItems: z
    .array(
      z.strictObject({
        id: pappIdSchema,
        title: pappTitleSchema,
        category: pappCatSchema,
        distanceKm: pappDistSchema,
      }),
    )
    .max(12),
  activeDetailItem: z
    .strictObject({ id: pappIdSchema, title: pappTitleSchema })
    .nullable(),
  activeScenario: z
    .strictObject({
      label: pappTitleSchema,
      itemId: pappIdSchema,
    })
    .nullable()
    .optional(),
  activeRoute: z
    .strictObject({
      screen: safeIdSchema(32, /^[a-z][a-zA-Z0-9_-]{0,31}$/),
      title: pappTitleSchema,
      itemId: pappIdSchema.optional(),
      mode: z.enum(["driving", "cycling", "walking"]).optional(),
      breadcrumbs: z.array(pappTitleSchema).max(12),
      canGoBack: z.boolean(),
      canGoForward: z.boolean(),
    })
    .nullable(),
  anchor: z
    .strictObject({
      label: pappTitleSchema,
      city: pappCatSchema.optional(),
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    })
    .optional(),
  allItemsOutline: z.array(pappItemOutlineSchema).max(12),
  supportedPAppActions: z.array(z.enum(SUPPORTED_PAPP_ACTIONS)).max(16),
});

export type PAppSurfaceState = z.infer<typeof pappSurfaceStateSchema>;

export const surfaceContextSchema = z.strictObject({
  taskKind: z.enum(["canvas", "mini", "plan", "list", "flow", "discover", "decision"]),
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
      pappViewMode: z.enum(["cards", "map", "shortlist"]).optional(),
      pappSortBy: z.enum(["recommended", "distance"]).optional(),
    })
    .optional(),
  pappState: pappSurfaceStateSchema.optional(),
  answerSummary: safeShortText(600).optional(),
  confirmedPreferences: z.array(safeShortText(140)).max(3).optional(),
  hadPriorPaQuestions: z.boolean().optional(),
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
  pappInteraction?: PAppInteractionState;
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

function buildPAppSurfaceState(
  task: Task,
  live?: LiveSurfaceState,
): PAppSurfaceState | undefined {
  const research: CrossAppPrefetchedData | undefined =
    task.kind === "mini" || task.kind === "decision" ? task.research : undefined;
  if (!research) return undefined;

  const interaction = defaultPAppInteractionState({
    ...research,
    interactionState: live?.pappInteraction ?? research.interactionState,
  });

  const recs = research.recommendations ?? [];
  const safeRecId = (raw: string, fallbackIdx: number) => {
    const cleaned = raw.trim().replace(/[^a-zA-Z0-9_.:-]/g, "-").slice(0, 48);
    return /^[a-zA-Z0-9]/.test(cleaned) && !isPrototypeKey(cleaned)
      ? cleaned
      : `item-${fallbackIdx + 1}`;
  };

  const idToRec = new Map<string, (typeof recs)[number]>();
  const allItemsOutline: PAppSurfaceState["allItemsOutline"] = [];
  for (let i = 0; i < Math.min(12, recs.length); i += 1) {
    const r = recs[i];
    const safeId = safeRecId(r.id || `item-${i + 1}`, i);
    idToRec.set(r.id, r);
    idToRec.set(safeId, r);
    const title = redactSensitiveText(r.title || r.name || safeId, 48) || safeId;
    const category = redactSensitiveText(r.category || "Item", 24) || "Item";
    const env = r.environment ?? r.indoorOutdoor;
    allItemsOutline.push({
      id: safeId,
      title,
      category,
      ...(env ? { environment: env } : {}),
      ...(typeof r.distanceKm === "number" && Number.isFinite(r.distanceKm)
        ? { distanceKm: Number(r.distanceKm.toFixed(1)) }
        : {}),
    });
  }

  const shortlistedItems: PAppSurfaceState["shortlistedItems"] = [];
  for (const sid of interaction.shortlistedIds) {
    const r = idToRec.get(sid);
    if (!r) continue;
    const safeId = safeRecId(r.id, shortlistedItems.length);
    shortlistedItems.push({
      id: safeId,
      title: redactSensitiveText(r.title || r.name || safeId, 48) || safeId,
      category: redactSensitiveText(r.category || "Item", 24) || "Item",
      ...(typeof r.distanceKm === "number" && Number.isFinite(r.distanceKm)
        ? { distanceKm: Number(r.distanceKm.toFixed(1)) }
        : {}),
    });
    if (shortlistedItems.length >= 12) break;
  }

  const detailRec = interaction.activeDetailItemId
    ? idToRec.get(interaction.activeDetailItemId)
    : undefined;
  const activeDetailItem = detailRec
    ? {
        id: safeRecId(detailRec.id, 0),
        title: redactSensitiveText(detailRec.title || detailRec.name || detailRec.id, 48) || detailRec.id,
      }
    : null;

  const routeRec = interaction.activeRoute?.itemId
    ? idToRec.get(interaction.activeRoute.itemId)
    : undefined;
  const fallbackMapRoute =
    routeRec && interaction.activeRoute
      ? {
          itemId: safeRecId(routeRec.id, 0),
          mode: interaction.activeRoute.mode,
        }
      : null;

  const rawExistingRouteHistory =
    live?.pappInteraction?.routeHistory ?? research.interactionState?.routeHistory;
  const rootRouteTitle =
    redactSensitiveText(
      research.headline ||
        research.anchor?.displayName ||
        research.weather?.city ||
        "Overview",
      48,
    ) || "Overview";
  let effectiveRouteHistory = rawExistingRouteHistory
    ? interaction.routeHistory ?? createPAppRouteHistory(rootRouteTitle)
    : createPAppRouteHistory(rootRouteTitle);
  if (!rawExistingRouteHistory) {
    if (activeDetailItem) {
      effectiveRouteHistory = pushPAppRoute(effectiveRouteHistory, {
        kind: "detail",
        itemId: activeDetailItem.id,
        title: activeDetailItem.title,
      });
    }
    if (fallbackMapRoute && routeRec) {
      effectiveRouteHistory = pushPAppRoute(effectiveRouteHistory, {
        kind: "route",
        itemId: fallbackMapRoute.itemId,
        travelMode: fallbackMapRoute.mode,
        title:
          redactSensitiveText(routeRec.title || routeRec.name || fallbackMapRoute.itemId, 48) ||
          fallbackMapRoute.itemId,
      });
    }
  }
  const summarizedRoute = summarizeActiveRoute(effectiveRouteHistory, fallbackMapRoute);
  const safeBreadcrumbs = summarizedRoute.breadcrumbs
    .map((b) => redactSensitiveText(b, 48))
    .filter(Boolean)
    .slice(0, 8);
  const safeRouteScreen = /^[a-z][a-zA-Z0-9_-]{0,31}$/.test(summarizedRoute.screen)
    ? summarizedRoute.screen
    : "home";
  const safeRouteItemId = summarizedRoute.itemId
    ? safeRecId(summarizedRoute.itemId, 0)
    : undefined;
  const activeRoute: PAppSurfaceState["activeRoute"] = {
    screen: safeRouteScreen,
    title: redactSensitiveText(summarizedRoute.title, 48) || rootRouteTitle,
    ...(safeRouteItemId ? { itemId: safeRouteItemId } : {}),
    ...(summarizedRoute.mode ? { mode: summarizedRoute.mode } : {}),
    breadcrumbs: safeBreadcrumbs.length ? safeBreadcrumbs : [rootRouteTitle],
    canGoBack: summarizedRoute.canGoBack,
    canGoForward: summarizedRoute.canGoForward,
  };

  const anchor =
    research.anchor &&
    Number.isFinite(research.anchor.lat) &&
    Number.isFinite(research.anchor.lng)
      ? {
          label: redactSensitiveText(research.anchor.label || research.anchor.displayName, 48) || "Anchor",
          ...(research.anchor.city
            ? { city: redactSensitiveText(research.anchor.city, 24) || undefined }
            : {}),
          lat: Number(research.anchor.lat.toFixed(5)),
          lng: Number(research.anchor.lng.toFixed(5)),
        }
      : undefined;

  const scenarioRec = interaction.activeScenarioItemId
    ? idToRec.get(interaction.activeScenarioItemId)
    : undefined;
  const activeScenario =
    interaction.activeScenarioLabel && interaction.activeScenarioItemId
      ? {
          label: redactSensitiveText(interaction.activeScenarioLabel, 48) || "Scenario",
          itemId: safeRecId(
            scenarioRec?.id ?? interaction.activeScenarioItemId,
            0,
          ),
        }
      : undefined;

  return {
    sortBy: redactSensitiveText(interaction.sortBy || "recommended", 32) || "recommended",
    viewMode: interaction.viewMode,
    shortlistedItems,
    activeDetailItem,
    ...(activeScenario ? { activeScenario } : {}),
    activeRoute,
    ...(anchor ? { anchor } : {}),
    allItemsOutline,
    supportedPAppActions: [...SUPPORTED_PAPP_ACTIONS],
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
    defaults.layout ||
    defaults.density ||
    defaults.pappViewMode ||
    defaults.pappSortBy ||
    opts?.viewport
      ? {
          ...(opts?.viewport ? { viewport: opts.viewport } : {}),
          ...(defaults.layout ? { layout: defaults.layout } : {}),
          ...(defaults.density ? { density: defaults.density } : {}),
          ...(defaults.pappViewMode ? { pappViewMode: defaults.pappViewMode } : {}),
          ...(defaults.pappSortBy ? { pappSortBy: defaults.pappSortBy } : {}),
        }
      : undefined;

  const recentTurns = recordedTurns(task)
    .slice(-MAX_SURFACE_RECENT_TURNS)
    .map((turn) => ({
      user: redactSensitiveText(turn.user.replace(/\s+/g, " "), MAX_SURFACE_TURN_CHARS),
      answer: redactSensitiveText(turn.answer.replace(/\s+/g, " "), MAX_SURFACE_TURN_CHARS),
    }))
    .filter((t) => t.user.length > 0 && t.answer.length > 0);

  let answerSummary: string | undefined;
  if (task.kind === "canvas") {
    const rawAns = (task.markdown ?? task.note ?? "").replace(/\s+/g, " ").trim();
    const cleanAns = redactSensitiveText(rawAns, 600);
    if (cleanAns) answerSummary = cleanAns;
  } else if (task.kind === "decision") {
    const rawAns = (task.summary?.answer ?? task.plan.answer ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const cleanAns = redactSensitiveText(rawAns, 600);
    if (cleanAns) answerSummary = cleanAns;
    if (recentTurns.length === 0 && task.goal?.trim() && cleanAns) {
      const cleanGoal = redactSensitiveText(
        task.goal.replace(/\s+/g, " "),
        MAX_SURFACE_TURN_CHARS,
      );
      const cleanTurnAns = redactSensitiveText(rawAns, MAX_SURFACE_TURN_CHARS);
      if (cleanGoal && cleanTurnAns) {
        recentTurns.push({ user: cleanGoal, answer: cleanTurnAns });
      }
    }
  }

  const confirmedPreferences = (task.paQuestions ?? [])
    .filter((q) => q.status === "answered" && q.answerSummary?.trim())
    .slice(-3)
    .map((q) => redactSensitiveText(`${q.prompt}: ${q.answerSummary}`, 140))
    .filter((entry) => entry.length > 0);
  const hadPriorPaQuestions = Boolean(task.paQuestions?.length);

  const selected = resolveSelectedSummary(task, live);
  const pappState = buildPAppSurfaceState(task, live);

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
    ...(pappState ? { pappState } : {}),
    ...(answerSummary ? { answerSummary } : {}),
    ...(confirmedPreferences.length ? { confirmedPreferences } : {}),
    ...(hadPriorPaQuestions ? { hadPriorPaQuestions: true } : {}),
    ...(recentTurns.length ? { recentTurns } : {}),
  };

  // Enforce strict byte budget by dropping oldest turns first, then trimming answerSummary / allItemsOutline if needed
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
  if (
    candidate.answerSummary &&
    encoder.encode(JSON.stringify(candidate)).length > MAX_SURFACE_CONTEXT_BYTES
  ) {
    const trimmed = candidate.answerSummary.slice(0, 220).trim();
    if (trimmed) candidate.answerSummary = trimmed;
    else delete candidate.answerSummary;
  }
  while (
    candidate.pappState &&
    candidate.pappState.allItemsOutline.length > 4 &&
    encoder.encode(JSON.stringify(candidate)).length > MAX_SURFACE_CONTEXT_BYTES
  ) {
    candidate.pappState.allItemsOutline.pop();
  }
  while (
    candidate.confirmedPreferences?.length &&
    encoder.encode(JSON.stringify(candidate)).length > MAX_SURFACE_CONTEXT_BYTES
  ) {
    candidate.confirmedPreferences.shift();
  }
  if (candidate.confirmedPreferences && !candidate.confirmedPreferences.length) {
    delete candidate.confirmedPreferences;
  }

  return assertSafeSurfaceContext(candidate);
}
