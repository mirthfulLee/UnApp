import { recordMiniHarnessTrace } from "./harness/trace";
import { mapFields } from "./progressive";
import { lang, tr, locale, local } from "./i18n.ts";
import {
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  ChartNoAxesCombined,
  CirclePlus,
  Columns2,
  ExternalLink,
  FilterX,
  Maximize2,
  PanelRightOpen,
  ListFilter,
  Pencil,
  Plus,
  Search,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Undo2,
  TriangleAlert,
} from "lucide-react";
import { active, iso } from "./model";
import { IconButton, Modal, type Update } from "./ui";
import { observe } from "./personal";
import { sceneOf } from "./scenes";
import { extensions } from "./extensions/index";
import {
  measure,
  removeRow,
  report,
  saveRow,
  tree,
  validAmount,
  type Field,
  type Metric,
  type Mini,
  type Row,
  type Spec,
} from "./studio";
import { isHidden, visibleFields, undoPatch, patchSummary } from "./studioPatch";
import { renderNode } from "./componentRegistry";
import { readMiniBinding } from "./data/store";
import {
  applyUiAction,
  canNavigateBack,
  canNavigateForward,
  createNavigationState,
  currentNavEntry,
  defaultNavigationForArchetype,
  ensureDefaultDetailView,
  navigateToBreadcrumb,
  type NavigationState,
  type NavParams,
  type UiAction,
  type ViewStateSnapshot,
} from "./ui/navigation";
import type { PAppRouteHandle } from "./pappRouter";
import { PAppRouteBar } from "./PAppRouteBar";
import type { ArchetypeId, HostConfirmAction, PatchOp } from "./ui/protocol";
import type { ReasoningEffort } from "./protocol";
import {
  RowDetailList,
  StudioFieldInput,
  TriageButtons,
  displayStudioValue as display,
  formatStudioNumber as format,
} from "./studioFields";
import { useViewport } from "./useViewport";
import { resolveAdaptivePresentation, type ViewportClass } from "./ui/responsive";
import { getEphemeralRevision, subscribeEphemeralStore } from "./attachments";
import type { LiveSurfaceState } from "./surfaceContext";
import type { PAppInteractionState } from "./crossAppResearchTypes";
import type { ChoiceApp } from "./uiChoices";
import "./studio.css";

const StudioOverlayHost = lazy(() =>
  import("./StudioOverlays").then((m) => ({ default: m.StudioOverlayHost })),
);
const StudioSubView = lazy(() =>
  import("./StudioOverlays").then((m) => ({ default: m.StudioSubView })),
);
const StudioMcpBar = lazy(() =>
  import("./StudioMcpBar").then((m) => ({ default: m.StudioMcpBar })),
);
const ScheduleSurface = lazy(() =>
  import("./StudioDailyViews").then((m) => ({ default: m.ScheduleSurface })),
);
const DocSurface = lazy(() =>
  import("./StudioDailyViews").then((m) => ({ default: m.DocSurface })),
);
const ChartSurface = lazy(() =>
  import("./StudioDailyViews").then((m) => ({ default: m.ChartSurface })),
);
const CrossAppBriefing = lazy(() =>
  import("./CrossAppBriefing").then((m) => ({ default: m.CrossAppBriefing })),
);

const tones = ["#11816a", "#4872bd", "#d38b2a", "#a06786", "#50888d"];
const navTitle = (raw: string | undefined, fallback: string) =>
  (raw ?? "")
    .replace(/[\p{Cc}\p{Cf}<>]/gu, "")
    .trim()
    .slice(0, 60) || fallback;

export function Studio({
  task: t,
  update,
  viewport: viewportProp,
  progressive,
  streaming,
  streamOpCount,
  onStopStream,
  formDraft,
  onDraftFieldChange,
  onClearFormDraft,
  onSelectedChange,
  onSurfaceStateChange,
  onAskPa,
  workspaceTargets,
  onOpenWorkspaceTask,
  getScrollTop,
  setScrollTop,
  windowAgentId,
  onRegisterRouteController,
}: {
  task: Mini;
  update: Update;
  viewport?: ViewportClass;
  progressive?: boolean;
  streaming?: boolean;
  streamOpCount?: number;
  onStopStream?: () => void;
  formDraft?: Record<string, string>;
  onDraftFieldChange?: (fieldId: string, value: string) => void;
  onClearFormDraft?: () => void;
  onSelectedChange?: (rowId: string | undefined) => void;
  onSurfaceStateChange?: (state: LiveSurfaceState) => void;
  onAskPa?: (prompt: string) => void;
  workspaceTargets?: { id: string; title: string; pinned: boolean }[];
  onOpenWorkspaceTask?: (
    action: Extract<UiAction, { type: "openWorkspaceTask" }>,
    fromViewState: ViewStateSnapshot,
  ) => void;
  getScrollTop?: () => number;
  setScrollTop?: (top: number) => void;
  windowAgentId?: string;
  onRegisterRouteController?: (handle: PAppRouteHandle | null) => void;
}) {
  const reports = useDeferredValue(true, !progressive);
  const [dialog, set] = useState<"limit" | "remove" | "row" | "undo">();
  const [reviewing, reviewDraft] = useState(false);
  const [selected, select] = useState<Row>();
  const [inspectedId, inspectRow] = useState<string>();
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [error, warn] = useState("");
  const [size, more] = useState(30);
  const [navState, setNavState] = useState<NavigationState>(() =>
    createNavigationState(t.navigation, t.title),
  );
  const briefingHandleRef = useRef<PAppRouteHandle | null>(null);
  const [briefingNavRev, setBriefingNavRev] = useState(0);
  const handleBriefingRouteController = useCallback(
    (handle: PAppRouteHandle | null) => {
      const prev = briefingHandleRef.current;
      briefingHandleRef.current = handle;
      if (
        Boolean(prev?.canGoBack) !== Boolean(handle?.canGoBack) ||
        Boolean(prev?.canGoForward) !== Boolean(handle?.canGoForward) ||
        prev?.activeScreen !== handle?.activeScreen ||
        prev?.activeTitle !== handle?.activeTitle
      ) {
        setBriefingNavRev((n) => n + 1);
      }
    },
    [],
  );
  const hasResearch = Boolean(t.research);
  const prevHasResearchRef = useRef(hasResearch);
  useEffect(() => {
    if (prevHasResearchRef.current !== hasResearch) {
      prevHasResearchRef.current = hasResearch;
      setNavState(createNavigationState(t.navigation, t.title));
    }
  }, [hasResearch, t.navigation, t.title]);
  const detectedViewport = useViewport();
  const viewport = viewportProp ?? detectedViewport;
  const [boardLane, setBoardLane] = useState("");
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const ephemeralRev = useSyncExternalStore(
    subscribeEphemeralStore,
    () => getEphemeralRevision(t.id),
    () => 0,
  );
  useEffect(() => {
    if (viewport !== "mobile" && filterDrawerOpen) setFilterDrawerOpen(false);
  }, [viewport, filterDrawerOpen]);

  let checked;
  try {
    checked = tree(t);
  } catch {
    return <p role="alert">{tr("应用结构异常，原数据仍保留。请切换到其他任务。")}</p>;
  }
  const { spec: s, nodes } = checked;
  void ephemeralRev;
  const recordsBinding = readMiniBinding(t, "records");
  const allRows = recordsBinding.data ?? t.rows;
  const draft = t.earlyFields
    ? mapFields(s, t.earlyFields)
    : { values: {} as Record<string, string>, unmatched: [] };
  const visible = visibleFields(t, s);
  const layout = t.layout ?? s.layout;
  const archetypeId = t.archetype?.id;
  const statusField = s.fields.find((f) => f.id === "status" && f.type === "choice");
  const categoryField = s.fields.find((f) => f.id === "category" && f.type === "choice");
  const navConfig = useMemo(
    () =>
      ensureDefaultDetailView(
        t.navigation ?? defaultNavigationForArchetype(archetypeId, s, lang),
        lang,
      ),
    [t.navigation, archetypeId, s.title, s.layout],
  );
  const activeNav = currentNavEntry(navState);
  const isMainView = activeNav.viewId === navConfig.initialViewId;

  useEffect(() => {
    if (!onSurfaceStateChange) return;
    const overlayRowId =
      typeof navState.overlay?.params?.rowId === "string"
        ? navState.overlay.params.rowId
        : undefined;
    const navRowId =
      typeof activeNav.params?.rowId === "string" ? activeNav.params.rowId : undefined;
    const selectedId = overlayRowId ?? navRowId ?? inspectedId;
    const selectedRow = selectedId
      ? allRows.find((r) => r.id === selectedId)
      : undefined;
    const selectedTitle = selectedRow ? selectedRow.values[s.fields[0].id] : undefined;
    onSurfaceStateChange({
      taskId: t.id,
      viewId: activeNav.viewId,
      overlayKind: navState.overlay?.kind ?? null,
      overlayViewId: navState.overlay?.viewId,
      selectedId,
      selectedTitle,
      selectedFieldNames: s.fields.map((f) => f.id).slice(0, 6),
      ...(t.research?.interactionState
        ? { pappInteraction: t.research.interactionState }
        : {}),
    });
  }, [
    onSurfaceStateChange,
    t.id,
    t.research?.interactionState,
    activeNav.viewId,
    activeNav.params?.rowId,
    navState.overlay?.kind,
    navState.overlay?.viewId,
    navState.overlay?.params?.rowId,
    inspectedId,
    allRows,
    s.fields,
  ]);

  const handlePAppInteractionChange = (next: PAppInteractionState) => {
    update((state) => {
      const app = active(state);
      if (app.kind === "mini" && app.id === t.id && app.research) {
        app.research = { ...app.research, interactionState: next };
      }
    });
    onSurfaceStateChange?.({
      taskId: t.id,
      viewId: activeNav.viewId,
      overlayKind: navState.overlay?.kind ?? null,
      overlayViewId: navState.overlay?.viewId,
      selectedFieldNames: s.fields.map((f) => f.id).slice(0, 6),
      pappInteraction: next,
    });
  };
  const presentation = resolveAdaptivePresentation(
    viewport,
    archetypeId,
    layout,
    navState.overlay?.kind ?? null,
  );
  const tableClass =
    layout === "table"
      ? "stTable" +
        (presentation.table === "stacked-cards"
          ? " stStackedCards"
          : presentation.table === "compact-table"
            ? " stCompactTable"
            : "")
      : "stCards";

  const captureViewState = (): ViewStateSnapshot => ({
    search: t.search,
    filter: { ...t.filter },
    month: t.month,
    order: t.order,
    layout: t.layout,
    scrollTop: getScrollTop?.() ?? 0,
    selectedId: inspectedId,
    selectedIds: compareIds.slice(),
  });

  function restoreViewState(saved?: ViewStateSnapshot) {
    if (!saved) return;
    if (saved.selectedId !== undefined) inspectRow(saved.selectedId);
    if (saved.selectedIds) setCompareIds(saved.selectedIds.slice());
    if (
      saved.search !== t.search ||
      saved.month !== t.month ||
      saved.order !== t.order ||
      JSON.stringify(saved.filter) !== JSON.stringify(t.filter)
    ) {
      change((a) => {
        a.search = saved.search;
        a.month = saved.month;
        a.filter = { ...saved.filter };
        if (saved.order !== undefined) a.order = saved.order as Mini["order"];
      });
    }
    requestAnimationFrame(() => setScrollTop?.(saved.scrollTop));
  }

  const harnessOpenMode = extensions
    .getHarness()
    ?.getNavigationDefault(archetypeId)?.openItemMode;

  function recordUndoTrace(targetMini: Mini) {
    const h = extensions.getHarness();
    if (!h) return;
    const prevSpec = targetMini.previous?.spec;
    const curSpec = tree(targetMini).spec;
    const revertedOps: PatchOp[] = [];
    if (prevSpec) {
      if ((targetMini.layout ?? curSpec.layout) !== prevSpec.layout) {
        revertedOps.push({
          op: "layout",
          value: targetMini.layout ?? curSpec.layout,
        });
      }
      const prevIds = new Set(prevSpec.fields.map((f) => f.id));
      for (const f of curSpec.fields) {
        if (!prevIds.has(f.id)) {
          revertedOps.push({
            op: "addField",
            field: {
              id: f.id,
              label: f.label,
              type: f.type,
              options: f.options,
            },
          });
        }
      }
    }
    const finalLayout = prevSpec?.layout ?? curSpec.layout;
    recordMiniHarnessTrace(h, {
      taskId: targetMini.id,
      fallbackCue: targetMini.title,
      archetypeId: targetMini.archetype?.id,
      spec: prevSpec ?? curSpec,
      initialLayout: finalLayout,
      correction: { kind: "undoPatch", ...(revertedOps.length ? { revertedOps } : {}) },
      outcome: { finalLayout, undone: true },
    });
  }

  function executeUiAction(rawAction: UiAction) {
    try {
      const h = extensions.getHarness();
      if (
        h &&
        archetypeId &&
        rawAction.type === "navigate" &&
        rawAction.viewId === "detail" &&
        navState.overlay?.kind === "drawer"
      ) {
        recordMiniHarnessTrace(h, {
          taskId: t.id,
          fallbackCue: t.title,
          archetypeId,
          spec: s,
          initialLayout: t.layout ?? s.layout,
          initialOpenMode: "drawer",
          correction: { kind: "navigation", from: "drawer", to: "detail" },
          outcome: { finalLayout: t.layout ?? s.layout, openItemMode: "detail" },
        });
      }
      const result = applyUiAction(navState, rawAction, {
        config: navConfig,
        currentViewState: captureViewState(),
      });
      if (result.crossAppAction) {
        onOpenWorkspaceTask?.(result.crossAppAction, captureViewState());
        return;
      }
      setNavState(result.state);
      if (rawAction.type === "navigate") requestAnimationFrame(() => setScrollTop?.(0));
      if (result.restoredState) restoreViewState(result.restoredState);
    } catch (e) {
      warn(e instanceof Error ? e.message : tr("操作无效"));
    }
  }

  function handleBreadcrumb(index: number) {
    const result = navigateToBreadcrumb(navState, index, captureViewState());
    setNavState(result.state);
    if (result.restoredState) restoreViewState(result.restoredState);
  }

  const executeUiActionRef = useRef(executeUiAction);
  executeUiActionRef.current = executeUiAction;
  const navStateRef = useRef(navState);
  navStateRef.current = navState;
  const studioCanBack = canNavigateBack(navState);
  const studioCanForward = canNavigateForward(navState);

  useLayoutEffect(() => {
    if (!onRegisterRouteController) return;
    if (hasResearch && isMainView && briefingHandleRef.current) {
      onRegisterRouteController(briefingHandleRef.current);
      return;
    }
    onRegisterRouteController({
      canGoBack: studioCanBack,
      canGoForward: studioCanForward,
      goBack: () => {
        if (!canNavigateBack(navStateRef.current)) return false;
        executeUiActionRef.current({ type: "back" });
        return true;
      },
      goForward: () => {
        if (!canNavigateForward(navStateRef.current)) return false;
        executeUiActionRef.current({ type: "forward" });
        return true;
      },
      activeScreen: activeNav.viewId,
      activeTitle: activeNav.title,
    });
  }, [
    onRegisterRouteController,
    hasResearch,
    isMainView,
    briefingNavRev,
    studioCanBack,
    studioCanForward,
    activeNav.viewId,
    activeNav.title,
  ]);

  useEffect(() => {
    return () => {
      onRegisterRouteController?.(null);
    };
  }, [onRegisterRouteController]);

  const streamBusyMsg = local(
    "Finishing interface build… Your draft stays intact and can be saved once ready.",
    "界面正在定型，草稿已保留，完成后即可保存。",
  );

  function handleOverlaySaveRow(
    values: Record<string, string>,
    rowId?: string,
  ): string | null {
    if (streaming) return streamBusyMsg;
    try {
      change((a) => saveRow(a, values, rowId));
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : tr("未保存，请检查输入。");
    }
  }

  function handleConfirmHostAction(action: HostConfirmAction, params?: NavParams) {
    if (streaming) return;
    const targetId = typeof params?.rowId === "string" ? params.rowId : undefined;
    if (action === "removeRow" && targetId) {
      commit((a) => removeRow(a, targetId));
      setCompareIds((prev) => prev.filter((id) => id !== targetId));
      if (inspectedId === targetId) inspectRow(undefined);
      if (activeNav.viewId === "detail" && activeNav.params?.rowId === targetId)
        executeUiAction({ type: "back" });
    } else if (action === "undoPatch") {
      commit((a) => {
        recordUndoTrace(a);
        undoPatch(a);
      });
    } else if (action === "triageRow" && targetId && typeof params?.status === "string") {
      const row = allRows.find((r) => r.id === targetId);
      if (row) quickSetStatus(row, params.status);
    }
  }

  const toggleCompareRow = (rowId: string) =>
    setCompareIds((prev) =>
      prev.includes(rowId)
        ? prev.filter((id) => id !== rowId)
        : prev.length < 6
          ? [...prev, rowId]
          : prev,
    );

  const activeCompareIds = (): string[] => {
    const valid = compareIds.filter((id) => allRows.some((r) => r.id === id));
    return valid.length ? valid : rows.slice(0, 4).map((r) => r.id);
  };

  const compareViewDef = navConfig.views.find((v) => v.id === "compare");
  const mainViewDef = navConfig.views.find((v) => v.id === navConfig.initialViewId);
  const customMainActions = (mainViewDef?.actions ?? []).filter(
    (trig) =>
      trig.placement === "header" &&
      !["openCompareView", "openCompareModal"].includes(trig.id),
  );
  function choose(key: string, value: string, edit: (a: Mini) => void) {
    update((state) => {
      const a = active(state);
      if (a.kind !== "mini" || a.id !== t.id) return;
      edit(a);
      const { scope, lane } = sceneOf(a);
      if (!/^(asc|desc):/.test(value))
        observe(state.personal[lane], scope, key, value, a.title, a.id);
    });
  }
  const { rows, limited, series, metric } = report(t, s);
  const field = (k: string) => s.fields.find((f) => f.id === k)!;
  const amount = (m: Metric, cents: number) =>
    format(cents / 100, m.field ? field(m.field).type : undefined);
  function change(edit: (task: Mini) => void) {
    update((state) => {
      const app = active(state);
      if (app.kind === "mini" && app.id === t.id) edit(app);
    });
  }
  function commit(edit: (task: Mini) => void) {
    try {
      change(edit);
      set(undefined);
      warn("");
    } catch (e) {
      warn(e instanceof Error ? e.message : tr("未保存，请检查输入。"));
    }
  }
  function open(kind: typeof dialog, row?: Row) {
    warn("");
    reviewDraft(false);
    select(row);
    set(kind);
  }
  const visibleMetrics = useMemo(
    () =>
      s.metrics.filter((m) => {
        if (archetypeId === "budget" || m.op === "count") return true;
        if (!m.field) return true;
        const mf = s.fields.find((f) => f.id === m.field);
        if (mf?.type === "money" && !rows.some((r) => Boolean(r.values[m.field!]))) {
          return false;
        }
        return true;
      }),
    [s.metrics, s.fields, rows, archetypeId],
  );
  const isExplicitDemoSource = [
    "本地演示",
    "本地模板",
    "Demo",
    "Local template",
  ].includes(t.source);
  const isAdvisoryArchetype =
    archetypeId === "explore" ||
    archetypeId === "doc" ||
    archetypeId === "chart";
  const isCuratedGuideView = Boolean(
    t.research ||
      (allRows.length > 0 && isAdvisoryArchetype && !isExplicitDemoSource),
  );
  const filtered = !!(t.search || Object.values(t.filter).some(Boolean));
  const hideCompactFilterChrome =
    isCuratedGuideView && allRows.length <= 6 && !filtered;
  const inspected =
    archetypeId === "inbox"
      ? (rows.find((r) => r.id === inspectedId) ?? rows[0])
      : undefined;
  const quickSetStatus = (r: Row, nextStatus: string) =>
    commit((a) => {
      const target = a.rows.find((x) => x.id === r.id);
      if (target) saveRow(a, { ...target.values, status: nextStatus }, r.id);
    });
  const max = Math.max(1, ...series.map((x) => Math.abs(x.value)));
  const threshold = Math.round(Number(t.limit) * 100);
  const over = limited > threshold;
  const p = s.progress;
  const clearFilters = () =>
    change((a) => {
      a.search = "";
      a.filter = {};
    });
  const confirmDeleteRow = (r: Row, body: string) =>
    executeUiAction({
      type: "openOverlay",
      kind: "confirm",
      title: tr("删除这条记录？"),
      body,
      confirmHostAction: "removeRow",
      params: { rowId: r.id },
    });
  const openRowDetail = (r: Row, mode: "drawer" | "detail", fallback: string) => {
    const label = navTitle(r.values[s.fields[0].id], fallback);
    executeUiAction(
      mode === "detail"
        ? { type: "navigate", viewId: "detail", label, params: { rowId: r.id } }
        : {
            type: "openOverlay",
            kind: "drawer",
            title: label,
            viewId: "detail",
            params: { rowId: r.id },
            dynamicPrompt: navConfig.views.find((v) => v.id === "detail")?.dynamicPrompt,
          },
    );
  };
  function shiftMonth(n: number) {
    const [y, m] = (t.month || iso()).split("-").map(Number);
    const next = iso(new Date(y, m - 1 + n, 1)).slice(0, 7);
    if (next >= "1900-01" && next <= "2199-12") change((a) => (a.month = next));
  }
  const initial = (f: Field) =>
    selected
      ? (selected.values[f.id] ?? "")
      : formDraft && Object.hasOwn(formDraft, f.id)
        ? formDraft[f.id]
        : reviewing
          ? (draft.values[f.id] ?? "")
          : t.filter[f.id] ||
            (f.type === "date"
              ? s.month === f.id && t.month && !iso().startsWith(t.month)
                ? t.month + "-01"
                : iso()
              : f.type === "choice" && f.required
                ? f.options[0]
                : "");

  function quickAction(r: Row) {
    if (!statusField || statusField.options.length < 2) return null;
    const opts = statusField.options;
    const cur = r.values[statusField.id] ?? opts[0];
    let specAction: { next: string; text: string; aria?: string } | null = null;
    if (archetypeId === "inbox" && opts.length >= 3) {
      const isDone = cur === opts[2];
      specAction = {
        next: isDone ? opts[0] : opts[2],
        text: isDone ? local("Reopen", "重新打开") : local("Done", "标为已处理"),
      };
    } else if (archetypeId === "board") {
      const next = opts[(opts.indexOf(cur) + 1) % opts.length];
      specAction = {
        next,
        text: `→ ${next}`,
        aria: local("Move to ", "移至") + next,
      };
    } else if (archetypeId === "explore") {
      const next = cur === opts[0] ? (opts[2] ?? opts[1]) : opts[0];
      specAction = { next, text: next };
    }
    if (!specAction) return null;
    return (
      <button
        type="button"
        className="stQuickBtn"
        aria-label={specAction.aria}
        onClick={(e) => {
          e.stopPropagation();
          quickSetStatus(r, specAction.next);
        }}
      >
        {specAction.text}
      </button>
    );
  }

  function record(r: Row) {
    const pct =
      p && r.values[p.total] && r.values[p.current]
        ? (100 * Number(r.values[p.current])) / Number(r.values[p.total])
        : null;
    const onRowClick =
      archetypeId === "inbox"
        ? () => {
            inspectRow(r.id);
            onSelectedChange?.(r.id);
            const mode =
              harnessOpenMode ??
              (presentation.inbox === "subview"
                ? "detail"
                : presentation.inbox === "drawer"
                  ? "drawer"
                  : undefined);
            if (mode) openRowDetail(r, mode, local("Item detail", "条目详情"));
          }
        : archetypeId === "board"
          ? () => {
              onSelectedChange?.(r.id);
              openRowDetail(
                r,
                harnessOpenMode === "detail" ? "detail" : "drawer",
                local("Task detail", "任务详情"),
              );
            }
          : () => {
              inspectRow(r.id);
              onSelectedChange?.(r.id);
              openRowDetail(
                r,
                "detail",
                archetypeId === "explore"
                  ? local("Product detail", "商品详情")
                  : local("Item detail", "条目详情"),
              );
            };
    return (
      <article
        key={r.id}
        className={
          "stRow stRowClickable" + (inspected?.id === r.id ? " active" : "")
        }
        data-row-id={r.id}
        data-row-drilldown="true"
        onClick={onRowClick}
      >
        {visible.map((f) => (
          <div key={f.id} className={"stCell " + f.type}>
            <small>{f.label}</small>
            <span>{display(f, r.values[f.id])}</span>
          </div>
        ))}
        {p && (
          <div className="stCell stRatio">
            <small>{tr("进度")}</small>
            {pct === null ? (
              tr("暂无")
            ) : (
              <>
                <b>{+pct.toFixed(1)}%</b>
                <progress value={pct} max="100" />
              </>
            )}
          </div>
        )}
        {(!isCuratedGuideView || archetypeId === "explore") && (
          <div className="stTools">
            {archetypeId === "explore" && (
              <label className="stCompareToggle" onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  className="stCompareCheck"
                  aria-label={
                    local("Select for compare ", "选择对比 ") +
                    (r.values[s.fields[0].id] || r.id)
                  }
                  checked={compareIds.includes(r.id)}
                  onChange={() => toggleCompareRow(r.id)}
                />
              </label>
            )}
            {!isCuratedGuideView && quickAction(r)}
            {!isCuratedGuideView && (
              <>
                <IconButton
                  label={tr("编辑记录")}
                  onClick={(e) => {
                    e.stopPropagation();
                    open("row", r);
                  }}
                >
                  <Pencil />
                </IconButton>
                <IconButton
                  label={tr("删除记录")}
                  onClick={(e) => {
                    e.stopPropagation();
                    confirmDeleteRow(
                      r,
                      s.fields
                        .map((f) => r.values[f.id])
                        .filter(Boolean)
                        .join(" · ") || tr("删除这条记录？"),
                    );
                  }}
                >
                  <Trash2 />
                </IconButton>
              </>
            )}
          </div>
        )}
      </article>
    );
  }

  const sortControl = (
    <label>
      {tr("排序")}{" "}
      <select
        aria-label={tr("记录排序")}
        value={t.order ?? "最新录入"}
        onChange={(e) =>
          choose(
            "order",
            e.target.value,
            (a) => (a.order = e.target.value as Mini["order"]),
          )
        }
      >
        <option value="最新录入">{tr("最新录入")}</option>
        <option value="最早录入">{tr("最早录入")}</option>
        <option value="首列升序">{tr("首列升序")}</option>
        {s.fields.flatMap((f) =>
          ["asc", "desc"].map((d) => (
            <option key={d + f.id} value={d + ":" + f.id}>
              {f.label} {d === "asc" ? "↑" : "↓"}
            </option>
          )),
        )}
      </select>
    </label>
  );
  const activeFilterCount =
    Object.values(t.filter).filter(Boolean).length +
    (t.search.trim() ? 1 : 0) +
    (t.order && t.order !== "最新录入" ? 1 : 0);

  const renderFilterControls = (inDrawer = false) => (
    <>
      {archetypeId === "inbox" && statusField && s.filters.includes(statusField.id) && (
        <div className="stStatusTabs" role="tablist" aria-label={statusField.label}>
          {[
            { key: "", label: local("All", "全部"), count: allRows.length },
            ...statusField.options.map((opt) => ({
              key: opt,
              label: opt,
              count: allRows.filter((r) => r.values[statusField.id] === opt).length,
            })),
          ].map((tab) => {
            const activeTab = (t.filter[statusField.id] || "") === tab.key;
            const nextVal = tab.key && activeTab ? "" : tab.key;
            return (
              <button
                key={tab.key || "__all"}
                type="button"
                role="tab"
                aria-selected={activeTab}
                className={"stTab" + (activeTab ? " on" : "")}
                onClick={() =>
                  choose(
                    "filter:" + statusField.id,
                    nextVal,
                    (a) => (a.filter[statusField.id] = nextVal),
                  )
                }
              >
                {tab.label} <small>{tab.count}</small>
              </button>
            );
          })}
        </div>
      )}
      {s.month && (
        <div className="stMonth">
          <IconButton label={tr("上个月")} onClick={() => shiftMonth(-1)}>
            <ArrowLeft />
          </IconButton>
          <label className="stDate">
            {t.month
              ? new Date(t.month + "-01T12:00").toLocaleDateString(locale, {
                  month: "short",
                  year: "numeric",
                })
              : tr("全部月份")}
            <CalendarDays size={16} />
            <input
              aria-label={tr("统计月份")}
              type="month"
              value={t.month}
              min="1900-01"
              max="2199-12"
              onChange={(e) => {
                if (e.target.validity.valid) change((a) => (a.month = e.target.value));
              }}
            />
          </label>
          <IconButton label={tr("下个月")} onClick={() => shiftMonth(1)}>
            <ArrowRight />
          </IconButton>
          <button
            className="stAll"
            onClick={() => change((a) => (a.month = t.month ? "" : iso().slice(0, 7)))}
          >
            {t.month ? tr("全部月份") : tr("本月")}
          </button>
        </div>
      )}
      {s.filters.map((k) => (
        <select
          className="field"
          key={k}
          aria-label={local("Filter ", "筛选") + field(k).label}
          value={t.filter[k] ?? ""}
          onChange={(e) =>
            choose("filter:" + k, e.target.value, (a) => (a.filter[k] = e.target.value))
          }
        >
          <option value="">
            {local("All ", "全部")}
            {field(k).label}
          </option>
          {field(k).options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      ))}
      <label className="stSearch">
        <Search size={16} />
        <input
          type="search"
          aria-label={tr("搜索记录")}
          maxLength={80}
          placeholder={tr("搜索记录")}
          value={t.search}
          onChange={(e) => change((a) => (a.search = e.target.value))}
        />
      </label>
      {filtered && (
        <IconButton label={tr("清空筛选")} onClick={clearFilters}>
          <FilterX />
        </IconButton>
      )}
      {archetypeId === "explore" && (
        <div className="stQuickSort" aria-label={local("Quick sort", "快捷排序")}>
          {(
            [
              ["price", "asc:price", "↑"],
              ["score", "desc:score", "↓"],
            ] as const
          ).map(([fid, val, arrow]) => {
            const f = s.fields.find((x) => x.id === fid);
            if (!f) return null;
            const next = t.order === val ? "最新录入" : val;
            return (
              <button
                key={fid}
                type="button"
                className={"stTab" + (t.order === val ? " on" : "")}
                onClick={() =>
                  choose("order", next, (a) => {
                    a.order = next;
                  })
                }
              >
                {f.label} {arrow}
              </button>
            );
          })}
        </div>
      )}
      {inDrawer && <div className="stFilterDrawerSort">{sortControl}</div>}
    </>
  );

  const visibleRows = rows.slice(0, size);
  const renderRecordList = () => (
    <div
      className={tableClass}
      data-table-presentation={layout === "table" ? presentation.table : undefined}
      style={{ "--cells": visible.length + (p ? 1 : 0) } as React.CSSProperties}
    >
      {visibleRows.map(record)}
    </div>
  );
  const renderBoardLane = (lane: string) => {
    const laneRows = visibleRows.filter((r) => r.values[statusField!.id] === lane);
    return (
      <section key={lane} className="stLane" data-status={lane}>
        <header className="stLaneHead">
          <h3>{lane}</h3>
          <small>{laneRows.length}</small>
        </header>
        <div className="stLaneBody">
          {laneRows.length ? (
            laneRows.map(record)
          ) : (
            <p className="stLaneEmpty">{local("Empty", "暂无")}</p>
          )}
        </div>
      </section>
    );
  };

  const blocks: Record<(typeof nodes)[number]["component"], () => ReactNode> = {
    filters: () =>
      hideCompactFilterChrome ? null : presentation.filters === "drawer-trigger" ? (
        <div
          className="stFilters stFiltersMobile"
          data-filters-presentation="drawer-trigger"
        >
          <div className="stMobileFilterBar">
            <button
              type="button"
              className={
                "secondary stFilterTrigger" + (activeFilterCount > 0 ? " active" : "")
              }
              data-filter-trigger="true"
              aria-expanded={filterDrawerOpen}
              aria-haspopup="dialog"
              onClick={() => setFilterDrawerOpen(true)}
            >
              <SlidersHorizontal size={15} />
              <span>{local("Filters", "筛选")}</span>
              {activeFilterCount > 0 && (
                <span className="stFilterBadge" data-filter-count={activeFilterCount}>
                  {activeFilterCount}
                </span>
              )}
            </button>
            {filtered && (
              <IconButton label={tr("清空筛选")} onClick={clearFilters}>
                <FilterX />
              </IconButton>
            )}
          </div>
          {filterDrawerOpen && (
            <Modal
              title={local("Filters & sort", "筛选与排序")}
              close={() => setFilterDrawerOpen(false)}
              kind="stFilterSheet"
              viewport={viewport}
              presentation="bottom-sheet"
              contentProps={{ "data-filter-drawer": "true" }}
            >
              <div className="stFilterSheetBody">{renderFilterControls(true)}</div>
              <div className="actions">
                {filtered && (
                  <button type="button" className="secondary" onClick={clearFilters}>
                    {tr("清空筛选")}
                  </button>
                )}
                <button
                  type="button"
                  className="primary"
                  onClick={() => setFilterDrawerOpen(false)}
                >
                  {local("Done", "完成")}
                </button>
              </div>
            </Modal>
          )}
        </div>
      ) : (
        <div
          className={
            "stFilters" +
            (presentation.filters === "compact-wrap" ? " stFiltersCompact" : "")
          }
          data-filters-presentation={presentation.filters}
        >
          {renderFilterControls(false)}
        </div>
      ),
    metrics: () =>
      visibleMetrics.length > 0 ? (
        <div className="stMetrics">
          {visibleMetrics.map((m) => {
            const n = measure(m, rows);
            return (
              <div key={m.id}>
                <span>{m.label}</span>
                <strong className={n < 0 ? "error" : ""}>{amount(m, n)}</strong>
              </div>
            );
          })}
        </div>
      ) : null,
    limit: () => {
      if (!s.limit || (s.month && !t.month)) return null;
      if (threshold <= 0) return null;
      if (
        archetypeId !== "budget" &&
        !rows.some((r) => {
          const lmField = metric(s.limit!.metric).field;
          return lmField ? Boolean(r.values[lmField]) : false;
        }) &&
        s.limit.initial === 1000 &&
        Number(t.limit) === 1000
      ) {
        return null;
      }
      const lm = metric(s.limit.metric);
      return (
        <div className={"stLimit" + (over ? " over" : "")}>
          <div>
            <b>{s.limit.label}</b>{" "}
            <span>
              {s.month ? tr("整月") : tr("全部")} · {amount(lm, limited)} /{" "}
              {amount(lm, threshold)}
            </span>
          </div>
          <progress
            value={Math.max(0, Math.min(limited, threshold || 1))}
            max={threshold || 1}
          />
          {over ? (
            <b role="alert">
              <TriangleAlert size={16} />
              {tr("超出")} {amount(lm, limited - threshold)}
            </b>
          ) : (
            <span>
              {tr("剩余")} {amount(lm, threshold - limited)}
            </span>
          )}
          <IconButton
            label={local("Set ", "设置") + s.limit.label}
            onClick={() => open("limit")}
          >
            <Settings2 />
          </IconButton>
        </div>
      );
    },
    chart: () =>
      s.chart && !(archetypeId === "chart" && layout === "cards") && (
        <div className="stChart">
          <h2>
            <ChartNoAxesCombined />
            {field(s.chart.group).label} · {metric(s.chart.metric).label}
          </h2>
          {series.length ? (
            <div className={"stSeries " + s.chart.style}>
              {series.map(({ label, value }, i) => {
                const interactive =
                  s.filters.includes(s.chart!.group) &&
                  field(s.chart!.group).options.includes(label);
                return (
                  <button
                    key={label}
                    disabled={!interactive}
                    className="stBar"
                    onClick={() =>
                      change(
                        (a) =>
                          (a.filter[s.chart!.group] =
                            a.filter[s.chart!.group] === label ? "" : label),
                      )
                    }
                  >
                    <span>{label}</span>
                    <b>{amount(metric(s.chart!.metric), value)}</b>
                    <div>
                      <i
                        style={{
                          background: value < 0 ? "#b44030" : tones[i % tones.length],
                          [s.chart!.style === "bars" ? "width" : "height"]:
                            (100 * Math.abs(value)) / max + "%",
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <p>{tr("暂无统计")}</p>
          )}
        </div>
      ),
    records: () => (
      <div className="stRecords">
        <h2>
          <ListFilter />
          {tr("记录明细")}{" "}
          <small>
            {rows.length} {tr("条")}
          </small>
        </h2>
        {rows.length ? (
          archetypeId === "schedule" && layout === "cards" ? (
            <Suspense fallback={null}>
              <ScheduleSurface
                rows={visibleRows}
                allRows={allRows}
                spec={s}
                statusField={statusField}
                presentation={presentation}
                activeStatusFilter={statusField ? (t.filter[statusField.id] ?? "") : ""}
                onStatusFilterChange={(val) => {
                  if (!statusField) return;
                  choose(
                    "filter:" + statusField.id,
                    val,
                    (a) => (a.filter[statusField.id] = val),
                  );
                }}
                onSelectRow={(rowId) => {
                  inspectRow(rowId);
                  onSelectedChange?.(rowId);
                }}
                onOpenDetail={(r, mode) =>
                  openRowDetail(r, mode, local("Agenda detail", "日程详情"))
                }
                onEditRow={(r) => open("row", r)}
                onDeleteRow={(r) =>
                  confirmDeleteRow(
                    r,
                    r.values[s.fields[0].id] || local("Delete this event?", "删除该日程？"),
                  )
                }
              />
            </Suspense>
          ) : archetypeId === "doc" && layout === "cards" ? (
            <Suspense fallback={null}>
              <DocSurface
                task={t}
                rows={visibleRows}
                spec={s}
                presentation={presentation}
                viewport={viewport}
                formDraft={formDraft}
                onDraftFieldChange={onDraftFieldChange}
                onSaveAnnotation={(r, note) =>
                  commit((a) => saveRow(a, { ...r.values, annotation: note }, r.id))
                }
                onSelectRow={(rowId) => {
                  inspectRow(rowId);
                  onSelectedChange?.(rowId);
                }}
                onOpenDetail={(r, mode) =>
                  openRowDetail(r, mode, local("Section detail", "章节详情"))
                }
                onEditRow={(r) => open("row", r)}
                onDeleteRow={(r) =>
                  confirmDeleteRow(
                    r,
                    r.values[s.fields[0].id] || local("Delete this section?", "删除该章节？"),
                  )
                }
              />
            </Suspense>
          ) : archetypeId === "chart" && layout === "cards" ? (
            <Suspense fallback={null}>
              <ChartSurface
                task={t}
                rows={visibleRows}
                allRows={allRows}
                spec={s}
                categoryField={categoryField}
                presentation={presentation}
                activeCategoryFilter={
                  categoryField ? (t.filter[categoryField.id] ?? "") : ""
                }
                onCategoryFilterChange={(val) => {
                  if (!categoryField) return;
                  choose(
                    "filter:" + categoryField.id,
                    val,
                    (a) => (a.filter[categoryField.id] = val),
                  );
                }}
                onSelectRow={(rowId) => {
                  inspectRow(rowId);
                  onSelectedChange?.(rowId);
                }}
                onOpenDetail={(r, mode) =>
                  openRowDetail(r, mode, local("Data point detail", "指标点详情"))
                }
                onEditRow={(r) => open("row", r)}
                onDeleteRow={(r) =>
                  confirmDeleteRow(
                    r,
                    r.values[s.fields[0].id] ||
                      local("Delete this data point?", "删除该指标点？"),
                  )
                }
              />
            </Suspense>
          ) : archetypeId === "board" && layout === "cards" && statusField ? (
            presentation.board === "status-tabs" ? (
              (() => {
                const activeLane = statusField.options.includes(boardLane)
                  ? boardLane
                  : statusField.options[0];
                return (
                  <div
                    className="stBoard stBoardTabs"
                    data-board-presentation="status-tabs"
                    aria-label={local("Status board", "状态分组看板")}
                  >
                    <div
                      className="stBoardTabBar"
                      role="tablist"
                      aria-label={local("Status lanes", "状态分组切换")}
                    >
                      {statusField.options.map((lane) => {
                        const count = visibleRows.filter(
                          (r) => r.values[statusField.id] === lane,
                        ).length;
                        const activeTab = lane === activeLane;
                        return (
                          <button
                            key={lane}
                            type="button"
                            role="tab"
                            aria-selected={activeTab}
                            data-board-tab={lane}
                            className={"stTab" + (activeTab ? " on" : "")}
                            onClick={() => setBoardLane(lane)}
                          >
                            {lane} <small>{count}</small>
                          </button>
                        );
                      })}
                    </div>
                    {renderBoardLane(activeLane)}
                  </div>
                );
              })()
            ) : (
              <div
                className={
                  "stBoard" +
                  (presentation.board === "compact-columns" ? " stBoardCompact" : "")
                }
                data-board-presentation={presentation.board}
                aria-label={local("Status board", "状态分组看板")}
              >
                {statusField.options.map(renderBoardLane)}
              </div>
            )
          ) : archetypeId === "inbox" && inspected ? (
            presentation.inbox !== "split" ? (
              <div className="stInboxList" data-inbox-presentation={presentation.inbox}>
                {renderRecordList()}
              </div>
            ) : (
              <div className="stInboxShell" data-inbox-presentation="split">
                {renderRecordList()}
                <aside className="stDetail" aria-label={local("Item detail", "条目详情")}>
                  <div className="stDetailHead">
                    <h3>
                      {inspected.values[s.fields[0].id] || local("Untitled", "未命名")}
                    </h3>
                    {statusField && (
                      <span className="stBadge">{inspected.values[statusField.id]}</span>
                    )}
                  </div>
                  <RowDetailList spec={s} row={inspected} />
                  {statusField && (
                    <TriageButtons
                      row={inspected}
                      statusField={statusField}
                      onTriageRow={quickSetStatus}
                      labelled
                    />
                  )}
                  <div className="stDetailActions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        openRowDetail(
                          inspected,
                          "drawer",
                          local("Item detail", "条目详情"),
                        )
                      }
                    >
                      <PanelRightOpen size={14} />
                      {local("Detail drawer", "详情抽屉")}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        openRowDetail(
                          inspected,
                          "detail",
                          local("Item detail", "条目详情"),
                        )
                      }
                    >
                      <Maximize2 size={14} />
                      {local("Full view", "全页详情")}
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() =>
                        confirmDeleteRow(
                          inspected,
                          inspected.values[s.fields[0].id] ||
                            local("Delete this item?", "删除该条目？"),
                        )
                      }
                    >
                      <Trash2 size={14} />
                      {local("Delete", "删除")}
                    </button>
                  </div>
                </aside>
              </div>
            )
          ) : (
            renderRecordList()
          )
        ) : (
          <div className="stEmpty">
            {filtered ? (
              tr("未找到匹配记录")
            ) : (
              <button className="secondary" onClick={() => open("row")}>
                <CirclePlus />
                {tr("添加第一条记录")}{" "}
              </button>
            )}
          </div>
        )}
        {rows.length > size && (
          <button className="secondary" onClick={() => more(size + 30)}>
            {tr("更多记录")}{" "}
          </button>
        )}
      </div>
    ),
    form: () =>
      dialog && (
        <Modal
          title={
            {
              row: selected ? tr("编辑记录") : tr("新增记录"),
              limit: local("Set ", "设置") + (s.limit?.label ?? ""),
              undo: tr("撤销上次调整？"),
              remove: tr("删除这条记录？"),
            }[dialog]
          }
          close={() => set(undefined)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (streaming && dialog !== "limit") {
                warn(streamBusyMsg);
                return;
              }
              const data = new FormData(e.currentTarget);
              commit((a) => {
                if (dialog === "row") {
                  onClearFormDraft?.();
                  saveRow(
                    a,
                    Object.fromEntries(
                      s.fields.map((f) => [f.id, String(data.get(f.id))]),
                    ),
                    selected?.id,
                  );
                  if (reviewing) {
                    if (draft.unmatched.length) a.earlyFields = draft.unmatched;
                    else delete a.earlyFields;
                  }
                } else if (dialog === "limit") {
                  const val = String(data.get("threshold"));
                  if (!validAmount(val)) throw Error(tr("请输入非负数，最多两位小数。"));
                  a.limit = val;
                } else if (dialog === "remove") removeRow(a, selected!.id);
                else if (dialog === "undo") {
                  recordUndoTrace(a);
                  undoPatch(a);
                }
              });
            }}
          >
            {dialog === "row" && (
              <div className="stForm">
                {s.fields.map((f) => (
                  <StudioFieldInput
                    key={f.id}
                    field={f}
                    defaultValue={initial(f)}
                    onChange={
                      selected || !onDraftFieldChange
                        ? undefined
                        : (val) => onDraftFieldChange(f.id, val)
                    }
                  />
                ))}
              </div>
            )}
            {dialog === "limit" && (
              <label>
                {s.limit!.label}
                <input
                  autoFocus
                  className="field"
                  aria-label={tr("预警上限")}
                  type="number"
                  required
                  min="0"
                  step="0.01"
                  max="999999999"
                  name="threshold"
                  defaultValue={t.limit}
                />
              </label>
            )}
            {dialog === "remove" && (
              <p className="stConfirm">
                {s.fields
                  .map((f) => selected?.values[f.id])
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            {dialog === "undo" && (
              <p>
                {patchSummary(t)} {tr("恢复到上一版界面和设置，保留记录。")}
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="actions">
              <button type="button" className="secondary" onClick={() => set(undefined)}>
                {tr("取消")}{" "}
              </button>
              <button className={dialog === "remove" ? "danger" : "primary"}>
                {
                  {
                    remove: tr("确认删除"),
                    undo: tr("确认撤销"),
                    row: tr("保存"),
                    limit: tr("保存"),
                  }[dialog]
                }
              </button>
            </div>
          </form>
        </Modal>
      ),
  };

  return (
    <div
      className={"studio " + layout}
      data-viewport={viewport}
      data-surface-id={t.id}
      data-streaming={streaming ? "true" : "false"}
      data-stream-ops={streamOpCount ?? 0}
      data-archetype={archetypeId}
      data-dataset-id={recordsBinding.binding.datasetId}
      data-dataset-status={recordsBinding.status}
      data-dataset-rev={recordsBinding.revision}
      data-active-view={activeNav.viewId}
      data-nav-depth={navState.stack.length}
      data-overlay-open={navState.overlay ? navState.overlay.kind : "none"}
    >
      <div className="stMainSurface" hidden={!isMainView}>
        {!t.research && studioCanForward && (
          <PAppRouteBar
            breadcrumbs={navState.stack.map((entry, idx) => ({
              title: entry.title,
              index: idx,
              isCurrent: idx === navState.stack.length - 1,
            }))}
            canGoBack={studioCanBack}
            canGoForward={studioCanForward}
            hasHistory
            backClassName="stBackBtn"
            crumbsClassName="stBreadcrumbs"
            crumbBtnClassName="stCrumbBtn"
            backAriaLabel={local("Back", "返回")}
            onBack={() => executeUiAction({ type: "back" })}
            onForward={() => executeUiAction({ type: "forward" })}
            onBreadcrumb={handleBreadcrumb}
          />
        )}
        {streaming && (
          <div className="stStreamBanner" role="status" data-stream-status="streaming">
            <span>
              {local("Refining interface progressively…", "正在逐步完善界面…")}{" "}
              {streamOpCount ? <small>({streamOpCount} ops)</small> : null}
            </span>
            {onStopStream && (
              <button type="button" className="secondary" onClick={onStopStream}>
                {local("Stop", "停止")}
              </button>
            )}
          </div>
        )}
        {t.research && (
          <Suspense fallback={null}>
            <CrossAppBriefing
              research={t.research}
              density={(t as ChoiceApp).density}
              onInteractionStateChange={handlePAppInteractionChange}
              onAskPa={onAskPa}
              onRegisterRouteController={handleBriefingRouteController}
              getScrollTop={getScrollTop}
              setScrollTop={setScrollTop}
            />
          </Suspense>
        )}
        {t.research ? (
          <details className="stRawRecordsToggle">
            <summary
              style={{
                cursor: "pointer",
                fontSize: 12.5,
                color: "var(--sub)",
                padding: "6px 2px",
                userSelect: "none",
              }}
            >
              {local(
                `Raw data records (${allRows.length})`,
                `展开结构化记录表（${allRows.length} 条）`,
              )}
            </summary>
            <div style={{ marginTop: 10 }}>
              <div className="stTop">
                <div>
                  <h1>{(t as Mini & { alias?: string }).alias || s.title}</h1>
                  <small>
                    {tr(t.source)} · {allRows.length} {tr("条记录")}{" "}
                  </small>
                </div>
                {t.previous && (
                  <IconButton label={tr("撤销上次调整")} onClick={() => open("undo")}>
                    <Undo2 />
                  </IconButton>
                )}
              </div>
              {nodes.map((n) => {
                if (!reports && ["metrics", "limit", "chart"].includes(n.component))
                  return null;
                if (isHidden(t, n.component)) return null;
                const block = renderNode(n.component, blocks);
                return (
                  block && (
                    <div key={n.id} className={"stBlock st-" + n.id} data-node-id={n.id}>
                      {block}
                    </div>
                  )
                );
              })}
            </div>
          </details>
        ) : (
        <>
        <div className="stTop">
          <div>
            <h1>{(t as Mini & { alias?: string }).alias || s.title}</h1>
            <small>
              {tr(t.source)} · {allRows.length} {tr("条记录")}{" "}
            </small>
          </div>
          {archetypeId === "explore" &&
            allRows.length > 0 &&
            (!isCuratedGuideView || compareIds.length >= 2) && (
            <>
              <button
                type="button"
                className="secondary stCompareBtn"
                onClick={() =>
                  executeUiAction({
                    type: "navigate",
                    viewId: "compare",
                    label: local("Compare items", "方案对比"),
                    params: { compareIds: activeCompareIds().join(",") },
                    dynamicPrompt: compareViewDef?.dynamicPrompt,
                  })
                }
              >
                <Columns2 size={15} />
                {local("Compare view", "对比子视图")}
                {compareIds.length > 0 ? ` (${compareIds.length})` : ""}
              </button>
              {!isCuratedGuideView && (
                <button
                  type="button"
                  className="secondary stCompareModalBtn"
                  onClick={() =>
                    executeUiAction({
                      type: "openOverlay",
                      kind: "modal",
                      title: local("Side-by-side compare", "并排对比"),
                      viewId: "compare",
                      params: { compareIds: activeCompareIds().join(",") },
                      dynamicPrompt:
                        compareViewDef?.dynamicPrompt ??
                        local(
                          "Dynamic comparison analysis: compare price, score, and value tradeoffs",
                          "动态对比分析：对比所选候选的价格、评分与性价比建议",
                        ),
                    })
                  }
                >
                  <Columns2 size={15} />
                  {local("Compare modal", "对比弹窗")}
                </button>
              )}
            </>
          )}
          {customMainActions.map((trig) => (
            <button
              key={trig.id}
              type="button"
              className={trig.variant}
              data-declared-action={trig.id}
              onClick={() => executeUiAction(trig.action)}
            >
              {trig.label}
            </button>
          ))}
          {t.previous && (
            <IconButton label={tr("撤销上次调整")} onClick={() => open("undo")}>
              <Undo2 />
            </IconButton>
          )}
          {!isCuratedGuideView && (
            <button className="primary" onClick={() => open("row")}>
              <Plus />
              {tr("新增记录")}{" "}
            </button>
          )}
        </div>
        {t.mcpConnector && (
          <Suspense fallback={null}>
            <StudioMcpBar
              task={t}
              connector={t.mcpConnector}
              binding={recordsBinding}
              inspectedRow={inspected}
              update={update}
            />
          </Suspense>
        )}
        {((presentation.filters !== "drawer-trigger" && !hideCompactFilterChrome) ||
          (workspaceTargets && workspaceTargets.length > 0 && onOpenWorkspaceTask)) && (
          <div className="habitBar">
            {presentation.filters !== "drawer-trigger" &&
              !hideCompactFilterChrome &&
              sortControl}
            {workspaceTargets && workspaceTargets.length > 0 && onOpenWorkspaceTask && (
              <label className="stCrossJumpWrap">
                <ExternalLink size={14} />
                <select
                  className="field stCrossJump"
                  aria-label={local("Jump to workspace app", "跨应用跳转")}
                  value=""
                  onChange={(e) => {
                    const targetId = e.target.value;
                    if (!targetId) return;
                    executeUiAction({
                      type: "openWorkspaceTask",
                      targetTaskId: targetId,
                      params: t.search ? { search: t.search } : undefined,
                    });
                  }}
                >
                  <option value="">{local("Jump to app…", "跳转到其他应用…")}</option>
                  {workspaceTargets.map((wt) => (
                    <option key={wt.id} value={wt.id}>
                      {wt.title}
                      {wt.pinned ? (lang === "zh" ? "（已固定）" : " (Pinned)") : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        {t.earlyFields && (
          <section className="earlyRecord">
            <h2>{local("Record draft", "记录草稿")}</h2>
            <p>
              {local(
                "Only matching fields are filled in. Review before saving.",
                "仅预填匹配的字段，请核对后保存。",
              )}
            </p>
            {Object.entries(draft.values).map(([id, v]) => (
              <span key={id}>
                {field(id).label} · {v}　
              </span>
            ))}
            {draft.unmatched.length > 0 && (
              <p>
                {local("Unmatched · copy manually", "未匹配 · 请手动复制")}{" "}
                {draft.unmatched.map((f) => f.label + " · " + f.value).join(" / ")}
              </p>
            )}
            <div>
              <button
                className="primary"
                onClick={() => {
                  open("row");
                  reviewDraft(true);
                }}
              >
                {local("Review record", "核对记录")}
              </button>
              <button
                className="secondary"
                onClick={() =>
                  change((a) => {
                    delete a.earlyFields;
                  })
                }
              >
                {local("Discard draft", "丢弃草稿")}
              </button>
            </div>
          </section>
        )}
        {nodes.map((n) => {
          if (!reports && ["metrics", "limit", "chart"].includes(n.component))
            return null;
          if (isHidden(t, n.component)) return null;
          const block = renderNode(n.component, blocks);
          return (
            block && (
              <div key={n.id} className={"stBlock st-" + n.id} data-node-id={n.id}>
                {block}
              </div>
            )
          );
        })}
        </>
        )}
      </div>
      {!isMainView && (
        <Suspense fallback={null}>
          <StudioSubView
            surfaceId={t.id}
            archetypeId={archetypeId}
            spec={s}
            navState={navState}
            navConfig={navConfig}
            allRows={allRows}
            statusField={statusField}
            compareIds={compareIds}
            onToggleCompare={archetypeId === "explore" ? toggleCompareRow : undefined}
            onOpenCompare={
              archetypeId === "explore"
                ? () =>
                    executeUiAction({
                      type: "navigate",
                      viewId: "compare",
                      label: local("Compare items", "方案对比"),
                      params: { compareIds: activeCompareIds().join(",") },
                      dynamicPrompt: compareViewDef?.dynamicPrompt,
                    })
                : undefined
            }
            agentId={(t as Mini & { agentId?: string }).agentId ?? windowAgentId}
            modelId={(t as Mini & { modelId?: string }).modelId}
            effort={(t as Mini & { effort?: ReasoningEffort }).effort}
            onAction={executeUiAction}
            onBreadcrumb={handleBreadcrumb}
            onTriageRow={quickSetStatus}
            canGoForward={studioCanForward}
          />
        </Suspense>
      )}
      {navState.overlay && (
        <Suspense fallback={null}>
          <StudioOverlayHost
            surfaceId={t.id}
            spec={s}
            overlay={navState.overlay}
            allRows={allRows}
            statusField={statusField}
            agentId={(t as Mini & { agentId?: string }).agentId ?? windowAgentId}
            modelId={(t as Mini & { modelId?: string }).modelId}
            effort={(t as Mini & { effort?: ReasoningEffort }).effort}
            viewport={viewport}
            onClose={() => executeUiAction({ type: "closeOverlay" })}
            onAction={executeUiAction}
            onTriageRow={quickSetStatus}
            onSaveRow={handleOverlaySaveRow}
            onConfirmHostAction={handleConfirmHostAction}
          />
        </Suspense>
      )}
    </div>
  );
}
