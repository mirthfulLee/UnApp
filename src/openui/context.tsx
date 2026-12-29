import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  canGoBackRoute,
  canGoForwardRoute,
  createPAppRouteHistory,
  currentPAppRoute,
  goBackPAppRoute,
  goForwardPAppRoute,
  jumpToPAppBreadcrumb,
  pushPAppRoute,
  routeBreadcrumbs,
  updateCurrentPAppRoute,
  type PAppRouteEntry,
  type PAppRouteHandle,
  type PAppRouteHistory,
  type PAppRouteTravelMode,
} from "../pappRouter.ts";
import {
  fetchTaskRuns,
  type ApprovalReceipt,
  type PendingApprovalProposalDto,
  type TaskRunSnapshotDto,
} from "../taskRunnerClient.ts";
import {
  fetchComputerUseSessions,
  type ComputerUseSessionDto,
} from "../computerUseClient.ts";
import type { UnAppCanvasMood } from "./spec.ts";

export interface OpenUIDrilldownSpec {
  label: string;
  value: string;
}

export interface OpenUIDrilldownRating {
  dimension: string;
  score: number;
  maxScore: number;
  note?: string;
}

export interface OpenUIDrilldownItem {
  id: string;
  name: string;
  badge?: string;
  summary?: string;
  specs?: OpenUIDrilldownSpec[];
  ratings?: OpenUIDrilldownRating[];
  pros?: string[];
  tradeoffs?: string[];
  tags?: string[];
  imageUrl?: string;
  detailMarkdown?: string;
  sourceUrl?: string;
  lat?: number;
  lng?: number;
  address?: string;
}

export interface OpenUICanvasPersistedState {
  [key: string]: unknown;
  __checklists?: Record<string, Record<string, boolean>>;
  __drafts?: Record<string, string>;
  __approvals?: Record<string, ApprovalReceipt>;
  __activeScenario?: { scenario: string; targetId?: string; winnerName?: string } | null;
}

export interface OpenUICanvasContextValue {
  mood: UnAppCanvasMood;
  setMood: (m: UnAppCanvasMood) => void;
  // Secondary screen routing
  routeHistory: PAppRouteHistory;
  activeRoute: PAppRouteEntry;
  canGoBack: boolean;
  canGoForward: boolean;
  breadcrumbs: ReturnType<typeof routeBreadcrumbs>;
  openDetail: (item: OpenUIDrilldownItem) => void;
  openCompare: (itemIds: string[], items?: OpenUIDrilldownItem[]) => void;
  openRoute: (pin: OpenUIDrilldownItem, mode?: PAppRouteTravelMode) => void;
  openReader: (title: string, url: string, excerpt?: string) => void;
  setRouteTravelMode: (mode: PAppRouteTravelMode) => void;
  goBack: () => boolean;
  goForward: () => boolean;
  jumpBreadcrumb: (index: number) => void;
  // Item registry for drilldown / compare / map-card sync
  registerItem: (item: OpenUIDrilldownItem) => void;
  getItem: (id: string) => OpenUIDrilldownItem | undefined;
  getAllItems: () => OpenUIDrilldownItem[];
  // Map <-> Card hover sync
  hoveredItemId?: string;
  setHoveredItemId: (id: string | undefined) => void;
  // Scenario focus
  focusedScenario: { scenario: string; targetId?: string; winnerName?: string } | null;
  selectScenario: (pick: { scenario: string; targetId?: string; winnerName?: string } | null) => void;
  // Persisted stateful Layer 3 artifacts (Checklist & DraftEditor)
  getChecklistState: (checklistId: string) => Record<string, boolean>;
  toggleChecklistItem: (checklistId: string, itemId: string, nextChecked: boolean) => void;
  getDraftText: (draftId: string) => string | undefined;
  setDraftText: (draftId: string, text: string) => void;
  // Layer 4 · Action receipts, deliverables & live task runs
  taskId?: string;
  rootTitle: string;
  openuiProgram?: string;
  markdown?: string;
  localDir?: string;
  onMutationProposal?: (proposal: PendingApprovalProposalDto) => void;
  getApprovalReceipt: (proposalId: string) => ApprovalReceipt | undefined;
  recordApprovalReceipt: (proposalId: string, receipt: ApprovalReceipt) => void;
  liveRuns: TaskRunSnapshotDto[];
  refreshLiveRuns: () => Promise<void>;
  notifyTaskRunsUpdated: () => void;
  computerUseSessions: ComputerUseSessionDto[];
  refreshComputerUseSessions: () => Promise<void>;
  // Follow-up assistant dispatch
  dispatchToAssistant: (prompt: string, context?: Record<string, unknown>) => void;
}

const OpenUICanvasContext = createContext<OpenUICanvasContextValue | null>(null);

export function useOpenUICanvas(): OpenUICanvasContextValue {
  const ctx = useContext(OpenUICanvasContext);
  if (!ctx) {
    throw new Error("useOpenUICanvas must be used inside <OpenUICanvasProvider>");
  }
  return ctx;
}

export function OpenUICanvasProvider({
  taskId,
  rootTitle,
  openuiProgram,
  markdown,
  localDir,
  onMutationProposal,
  initialMood = "neutral",
  persistedState,
  onPersistPatch,
  onDispatchToAssistant,
  onRegisterRouteController,
  onTaskRunsUpdated,
  getScrollTop,
  setScrollTop,
  children,
}: {
  taskId?: string;
  rootTitle: string;
  openuiProgram?: string;
  markdown?: string;
  localDir?: string;
  onMutationProposal?: (proposal: PendingApprovalProposalDto) => void;
  initialMood?: UnAppCanvasMood;
  persistedState?: OpenUICanvasPersistedState;
  onPersistPatch?: (patch: Partial<OpenUICanvasPersistedState>) => void;
  onDispatchToAssistant?: (prompt: string, context?: Record<string, unknown>) => void;
  onRegisterRouteController?: (handle: PAppRouteHandle | null) => void;
  onTaskRunsUpdated?: () => void;
  getScrollTop?: () => number;
  setScrollTop?: (top: number) => void;
  children: ReactNode;
}) {
  const [mood, setMood] = useState<UnAppCanvasMood>(initialMood);
  const [routeHistory, setRouteHistory] = useState<PAppRouteHistory>(() =>
    createPAppRouteHistory(rootTitle || "Overview"),
  );
  const [hoveredItemId, setHoveredItemId] = useState<string | undefined>();
  const [focusedScenario, setFocusedScenario] = useState<{
    scenario: string;
    targetId?: string;
    winnerName?: string;
  } | null>(() => persistedState?.__activeScenario ?? null);
  const [checklists, setChecklists] = useState<Record<string, Record<string, boolean>>>(
    () => (persistedState?.__checklists ? structuredClone(persistedState.__checklists) : {}),
  );
  const [drafts, setDrafts] = useState<Record<string, string>>(
    () => (persistedState?.__drafts ? { ...persistedState.__drafts } : {}),
  );
  const [approvals, setApprovals] = useState<Record<string, ApprovalReceipt>>(
    () => (persistedState?.__approvals ? structuredClone(persistedState.__approvals) : {}),
  );
  const [liveRuns, setLiveRuns] = useState<TaskRunSnapshotDto[]>([]);
  const [computerUseSessions, setComputerUseSessions] = useState<
    ComputerUseSessionDto[]
  >([]);

  // Sync external persistedState changes (e.g. switching tasks or history checkpoint preview)
  useEffect(() => {
    setChecklists(
      persistedState?.__checklists ? structuredClone(persistedState.__checklists) : {},
    );
    setDrafts(persistedState?.__drafts ? { ...persistedState.__drafts } : {});
    setApprovals(
      persistedState?.__approvals ? structuredClone(persistedState.__approvals) : {},
    );
    setFocusedScenario(persistedState?.__activeScenario ?? null);
  }, [persistedState]);

  const onTaskRunsUpdatedRef = useRef(onTaskRunsUpdated);
  onTaskRunsUpdatedRef.current = onTaskRunsUpdated;

  const refreshLiveRuns = useCallback(async () => {
    if (!taskId) return;
    try {
      const res = await fetchTaskRuns(taskId);
      setLiveRuns(res.runs);
    } catch {
      /* ignore hydration error on offline / preview */
    }
  }, [taskId]);

  const refreshComputerUseSessions = useCallback(async () => {
    try {
      const list = await fetchComputerUseSessions(
        taskId ? { taskId } : undefined,
      );
      setComputerUseSessions(list);
    } catch {
      /* ignore hydration error on offline / preview */
    }
  }, [taskId]);

  useEffect(() => {
    void refreshLiveRuns();
    void refreshComputerUseSessions();
  }, [refreshLiveRuns, refreshComputerUseSessions]);

  useEffect(() => {
    const onGlobalRefresh = () => {
      void refreshLiveRuns();
      void refreshComputerUseSessions();
    };
    window.addEventListener("unapp:computer-use-updated", onGlobalRefresh);
    return () =>
      window.removeEventListener("unapp:computer-use-updated", onGlobalRefresh);
  }, [refreshLiveRuns, refreshComputerUseSessions]);

  const notifyTaskRunsUpdated = useCallback(() => {
    onTaskRunsUpdatedRef.current?.();
  }, []);

  const itemsMapRef = useRef<Map<string, OpenUIDrilldownItem>>(new Map());
  const routeRef = useRef(routeHistory);
  routeRef.current = routeHistory;
  const getScrollRef = useRef(getScrollTop);
  getScrollRef.current = getScrollTop;
  const setScrollRef = useRef(setScrollTop);
  setScrollRef.current = setScrollTop;
  const persistRef = useRef(onPersistPatch);
  persistRef.current = onPersistPatch;
  const dispatchRef = useRef(onDispatchToAssistant);
  dispatchRef.current = onDispatchToAssistant;

  const registerItem = useCallback((item: OpenUIDrilldownItem) => {
    if (!item?.id) return;
    const prev = itemsMapRef.current.get(item.id);
    itemsMapRef.current.set(item.id, prev ? { ...prev, ...item } : item);
  }, []);

  const getItem = useCallback((id: string) => itemsMapRef.current.get(id), []);
  const getAllItems = useCallback(() => Array.from(itemsMapRef.current.values()), []);

  const restoreScroll = useCallback((scrollTop?: number) => {
    if (typeof scrollTop !== "number") return;
    requestAnimationFrame(() => setScrollRef.current?.(scrollTop));
  }, []);

  const openDetail = useCallback(
    (item: OpenUIDrilldownItem) => {
      registerItem(item);
      setRouteHistory((prev) =>
        pushPAppRoute(
          prev,
          { kind: "detail", title: item.name, itemId: item.id },
          { outgoingScrollTop: getScrollRef.current?.() },
        ),
      );
      restoreScroll(0);
    },
    [registerItem, restoreScroll],
  );

  const openCompare = useCallback(
    (itemIds: string[], items?: OpenUIDrilldownItem[]) => {
      if (items) {
        for (const it of items) registerItem(it);
      }
      const uniqueIds = Array.from(new Set(itemIds.filter(Boolean))).slice(0, 3);
      if (uniqueIds.length < 2) return;
      setRouteHistory((prev) =>
        pushPAppRoute(
          prev,
          {
            kind: "compare",
            title: `Compare (${uniqueIds.length})`,
            itemIds: uniqueIds,
          },
          { outgoingScrollTop: getScrollRef.current?.() },
        ),
      );
      restoreScroll(0);
    },
    [registerItem, restoreScroll],
  );

  const openRoute = useCallback(
    (pin: OpenUIDrilldownItem, mode: PAppRouteTravelMode = "driving") => {
      registerItem(pin);
      setRouteHistory((prev) =>
        pushPAppRoute(
          prev,
          {
            kind: "route",
            title: pin.name,
            itemId: pin.id,
            travelMode: mode,
          },
          { outgoingScrollTop: getScrollRef.current?.() },
        ),
      );
      restoreScroll(0);
    },
    [registerItem, restoreScroll],
  );

  const openReader = useCallback(
    (title: string, url: string, excerpt?: string) => {
      setRouteHistory((prev) =>
        pushPAppRoute(
          prev,
          { kind: "reader", title, url, excerpt },
          { outgoingScrollTop: getScrollRef.current?.() },
        ),
      );
      restoreScroll(0);
    },
    [restoreScroll],
  );

  const setRouteTravelMode = useCallback((mode: PAppRouteTravelMode) => {
    setRouteHistory((prev) => updateCurrentPAppRoute(prev, { travelMode: mode }));
  }, []);

  const goBack = useCallback(() => {
    const moved = goBackPAppRoute(routeRef.current, {
      outgoingScrollTop: getScrollRef.current?.(),
    });
    if (!moved.changed) return false;
    setRouteHistory(moved.history);
    restoreScroll(moved.entry.scrollTop);
    return true;
  }, [restoreScroll]);

  const goForward = useCallback(() => {
    const moved = goForwardPAppRoute(routeRef.current, {
      outgoingScrollTop: getScrollRef.current?.(),
    });
    if (!moved.changed) return false;
    setRouteHistory(moved.history);
    restoreScroll(moved.entry.scrollTop);
    return true;
  }, [restoreScroll]);

  const jumpBreadcrumb = useCallback(
    (index: number) => {
      const moved = jumpToPAppBreadcrumb(routeRef.current, index, {
        outgoingScrollTop: getScrollRef.current?.(),
      });
      if (!moved.changed) return;
      setRouteHistory(moved.history);
      restoreScroll(moved.entry.scrollTop);
    },
    [restoreScroll],
  );

  const activeRoute = currentPAppRoute(routeHistory);
  const canGoBack = canGoBackRoute(routeHistory);
  const canGoForward = canGoForwardRoute(routeHistory);
  const breadcrumbs = useMemo(() => routeBreadcrumbs(routeHistory), [routeHistory]);

  // Register route controller with App shell synchronously on commit so Cmd-[ / Cmd-] works immediately
  useLayoutEffect(() => {
    if (!onRegisterRouteController) return;
    onRegisterRouteController({
      canGoBack,
      canGoForward,
      goBack,
      goForward,
      activeScreen: activeRoute.kind,
      activeTitle: activeRoute.title,
    });
    return () => onRegisterRouteController(null);
  }, [
    onRegisterRouteController,
    canGoBack,
    canGoForward,
    goBack,
    goForward,
    activeRoute.kind,
    activeRoute.title,
  ]);

  const selectScenario = useCallback(
    (pick: { scenario: string; targetId?: string; winnerName?: string } | null) => {
      setFocusedScenario((prev) => {
        const next =
          prev && pick && prev.scenario === pick.scenario && prev.targetId === pick.targetId
            ? null
            : pick;
        persistRef.current?.({ __activeScenario: next });
        return next;
      });
    },
    [],
  );

  const getChecklistState = useCallback(
    (checklistId: string) => checklists[checklistId] ?? {},
    [checklists],
  );

  const toggleChecklistItem = useCallback(
    (checklistId: string, itemId: string, nextChecked: boolean) => {
      setChecklists((prev) => {
        const next = {
          ...prev,
          [checklistId]: {
            ...(prev[checklistId] ?? {}),
            [itemId]: nextChecked,
          },
        };
        persistRef.current?.({ __checklists: next });
        return next;
      });
    },
    [],
  );

  const getDraftText = useCallback((draftId: string) => drafts[draftId], [drafts]);

  const setDraftText = useCallback((draftId: string, text: string) => {
    setDrafts((prev) => {
      if (prev[draftId] === text) return prev;
      const next = { ...prev, [draftId]: text };
      persistRef.current?.({ __drafts: next });
      return next;
    });
  }, []);

  const getApprovalReceipt = useCallback(
    (proposalId: string) => approvals[proposalId],
    [approvals],
  );

  const recordApprovalReceipt = useCallback(
    (proposalId: string, receipt: ApprovalReceipt) => {
      setApprovals((prev) => {
        const next = { ...prev, [proposalId]: receipt };
        persistRef.current?.({ __approvals: next });
        return next;
      });
    },
    [],
  );

  const dispatchToAssistant = useCallback(
    (prompt: string, context?: Record<string, unknown>) => {
      const clean = prompt.trim();
      if (!clean) return;
      dispatchRef.current?.(clean, context);
    },
    [],
  );

  const value = useMemo<OpenUICanvasContextValue>(
    () => ({
      mood,
      setMood,
      routeHistory,
      activeRoute,
      canGoBack,
      canGoForward,
      breadcrumbs,
      openDetail,
      openCompare,
      openRoute,
      openReader,
      setRouteTravelMode,
      goBack,
      goForward,
      jumpBreadcrumb,
      registerItem,
      getItem,
      getAllItems,
      hoveredItemId,
      setHoveredItemId,
      focusedScenario,
      selectScenario,
      getChecklistState,
      toggleChecklistItem,
      getDraftText,
      setDraftText,
      taskId,
      rootTitle,
      openuiProgram,
      markdown,
      localDir,
      onMutationProposal,
      getApprovalReceipt,
      recordApprovalReceipt,
      liveRuns,
      refreshLiveRuns,
      notifyTaskRunsUpdated,
      computerUseSessions,
      refreshComputerUseSessions,
      dispatchToAssistant,
    }),
    [
      mood,
      routeHistory,
      activeRoute,
      canGoBack,
      canGoForward,
      breadcrumbs,
      openDetail,
      openCompare,
      openRoute,
      openReader,
      setRouteTravelMode,
      goBack,
      goForward,
      jumpBreadcrumb,
      registerItem,
      getItem,
      getAllItems,
      hoveredItemId,
      focusedScenario,
      selectScenario,
      getChecklistState,
      toggleChecklistItem,
      getDraftText,
      setDraftText,
      taskId,
      rootTitle,
      openuiProgram,
      markdown,
      localDir,
      onMutationProposal,
      getApprovalReceipt,
      recordApprovalReceipt,
      liveRuns,
      refreshLiveRuns,
      notifyTaskRunsUpdated,
      computerUseSessions,
      refreshComputerUseSessions,
      dispatchToAssistant,
    ],
  );

  return (
    <OpenUICanvasContext.Provider value={value}>
      {children}
    </OpenUICanvasContext.Provider>
  );
}
