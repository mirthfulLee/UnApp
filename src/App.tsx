import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  BarChart3,
  CalendarClock,
  ClipboardList,
  Ellipsis,
  Eye,
  GitFork,
  Library,
  ListChecks,
  LoaderCircle,
  Mail,
  MapPinned,
  Monitor,
  OctagonX,
  PanelLeft,
  PanelsTopLeft,
  Pause,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Route,
  Search,
  Settings,
  Share2,
  ShoppingBag,
  Sparkles,
  Store,
  TriangleAlert,
  X,
} from "lucide-react";
import { beginUi, markUi, finishUi } from "./uiMetrics";
import { useTeam } from "./useTeam";
import type { Proposal } from "./team";
import { extensions } from "./extensions/index";
import { Composer } from "./Composer";
import { useRequests, type PersistOptions } from "./useRequests";
import type {
  PendingApprovalProposalDto,
  TaskRunSnapshotDto,
} from "./taskRunnerClient";
const loadTaskRunnerClient = () => import("./taskRunnerClient");
import {
  deriveSidebarTaskMicroStatus,
  type ComputerUseLiveSnapshot,
} from "./liveActivity";
import type { ComputerUseSessionDto } from "./computerUseClient";
const loadComputerUseClient = () => import("./computerUseClient");
import type { TaskRoutine } from "./routines";

const ROUTINE_DOW_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const ROUTINE_DOW_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function formatRoutinePillLabel(routine: TaskRoutine, locale: "en" | "zh"): string {
  if (!routine.enabled) {
    return locale === "zh" ? "已暂停" : "Paused";
  }
  const c = routine.cadence;
  let base: string;
  if (c.kind === "interval_hours") {
    base =
      locale === "zh"
        ? c.hours === 1
          ? "每小时"
          : `每 ${c.hours} 小时`
        : c.hours === 1
          ? "Every hour"
          : `Every ${c.hours} hours`;
  } else if (c.kind === "daily") {
    base = locale === "zh" ? `每天 ${c.time}` : `Daily at ${c.time}`;
  } else if (c.kind === "weekdays") {
    base = locale === "zh" ? `每个工作日 ${c.time}` : `Weekdays at ${c.time}`;
  } else {
    const dow = Math.max(0, Math.min(6, Math.trunc(c.dayOfWeek)));
    base =
      locale === "zh"
        ? `每${ROUTINE_DOW_ZH[dow]} ${c.time}`
        : `Every ${ROUTINE_DOW_EN[dow]} at ${c.time}`;
  }
  if (routine.condition?.trim()) {
    return locale === "zh" ? `${base}监控` : `${base} watch`;
  }
  return base;
}

import { Hotkeys, hint, type Action } from "./Commands";
import {
  archive,
  defaultPin,
  deleteTasks,
  displayName,
  historyOf,
  openHome,
  restoreDeletedTasks,
  type DeletedPAppBatch,
} from "./workspace";
import {
  getCheckpointSnapshotName,
  getTaskCheckpoints,
  getTaskSnapshots,
  materializeCheckpointTask,
  removeTaskSnapshot,
  saveTaskSnapshot,
} from "./checkpoints";
import {
  getHistoryEntryLabel,
  readEnableFork,
  readEnableSnapshots,
  readShowContextUsage,
  writeEnableFork,
  writeEnableSnapshots,
  writeShowContextUsage,
} from "./powerPrefs";
import { clearEphemeralMiniRows } from "./attachments";
import {
  getLanguage,
  local,
  subscribeLanguage,
  tr,
} from "./i18n";
import { resolveProfileAvatar } from "./avatars";
import {
  canDeleteProfile,
  deleteProfile,
  setProfilePaused,
  switchTo,
} from "./identity";
import { clearAgentModelCatalogCache } from "./WindowAgentPicker";
import { useReflection } from "./useReflection";
import { useViewport } from "./useViewport";
import { useAgent } from "./runtime/agentContext";
import {
  active,
  blankWorkspace,
  isCurrentSchemaWorkspace,
  openTask,
  setWindowAgent,
  setWindowLocalDir,
  setWindowModelSelection,
  type PinRefreshInterval,
  type Task,
  type WindowModelSelection,
  type Workspace,
} from "./model";
import { adoptWorkspaceBaseline, saveWorkspace, readOnly } from "./agent";
import { migrate } from "./scenes";
import { hydrateChoices, onChoicesSaved } from "./uiChoices";
import {
  shouldPersistWorkspaceToServer,
  storageController,
  type StorageControllerState,
} from "./storage/index";
import {
  fetchAuthStatus,
  onAuthRequired,
  readAuthBootMeta,
  type AuthStatusInfo,
} from "./authClient";
import {
  fetchCompanionInfo,
  isExplicitCompanionShellUrl,
  readCompanionBootMeta,
  stripUrlPairTicket,
} from "./companionBoot";
import {
  getActiveDesktopLink,
  setActiveDesktopLink,
  type SavedDesktopLink,
} from "./desktopLinkClient";
import type {
  MiniTask,
  PinUnreadEntry,
  PinnedRefreshCoordinator,
} from "./pinnedRefresh";
import {
  evictBackendSessions,
  isTestDemoUiEnabled,
  post,
  savedMode,
  savedStreamMode,
  statuses,
  type Mode,
  type ReasoningEffort,
  type StreamMode,
} from "./protocol";
import {
  resolveWindowAgentState,
  type AgentPoolSnapshot,
} from "./agentCatalogUi";
import { IconButton, type Update } from "./ui";
import {
  extractReadOnlyParams,
  popCrossAppReturn,
  pushCrossAppReturn,
  resolveWorkspaceTarget,
  type CrossAppEntry,
  type UiAction,
  type ViewStateSnapshot,
} from "./ui/navigation";
import type {
  RuntimeSettingsSnapshot,
  SettingsTab,
} from "./RuntimeSettingsPanel";
import type { ContextMenuAnchor } from "./SidebarContextMenus";
import type { DeleteConfirmTarget } from "./DeleteConfirmModal";
import type { PAppRouteCapabilities, PAppRouteHandle } from "./pappRouter";

import type { AppOverlayId } from "./AppOverlays";
import { ErrorBoundary } from "./ErrorBoundary";

const AppOverlays = lazy(() =>
  import("./AppOverlays").then((m) => ({ default: m.AppOverlays })),
);
const PreparePanel = lazy(() =>
  import("./PreparePanelView").then((m) => ({ default: m.PreparePanel })),
);
const DecisionBoard = lazy(() =>
  import("./DecisionBoard").then((m) => ({ default: m.DecisionBoard })),
);

const Explorer = lazy(() => import("./Explorer").then((m) => ({ default: m.Explorer })));
const Schedule = lazy(() => import("./Schedule").then((m) => ({ default: m.Schedule })));
const Timeline = lazy(() => import("./Schedule").then((m) => ({ default: m.Timeline })));
const Checklist = lazy(() =>
  import("./Checklist").then((m) => ({ default: m.Checklist })),
);
const FlowBoard = lazy(() =>
  import("./FlowBoard").then((m) => ({ default: m.FlowBoard })),
);
const Studio = lazy(() =>
  import("./StudioView").then((m) => ({ default: m.Studio })),
);
const OpenUICanvas = lazy(() =>
  import("./openui/OpenUICanvas").then((m) => ({
    default: m.OpenUICanvas,
  })),
);
const LiveExecutionStage = lazy(() =>
  import("./LiveExecutionStage").then((m) => ({
    default: m.LiveExecutionStage,
  })),
);
const ExecutionTraceBar = lazy(() =>
  import("./LiveExecutionStage").then((m) => ({
    default: m.ExecutionTraceBar,
  })),
);
const SentRequestDisclosure = lazy(() =>
  import("./LiveExecutionStage").then((m) => ({
    default: m.SentRequestDisclosure,
  })),
);
const PAppTimelineRail = lazy(() =>
  import("./PAppTimelineRail").then((m) => ({
    default: m.PAppTimelineRail,
  })),
);
const SurfaceBanners = lazy(() =>
  import("./SurfaceBanners").then((m) => ({
    default: m.SurfaceBanners,
  })),
);
const SplitPaneRight = lazy(() =>
  import("./SplitPaneRight").then((m) => ({
    default: m.SplitPaneRight,
  })),
);
const SurfaceActionMenu = lazy(() =>
  import("./SurfaceActionMenu").then((m) => ({
    default: m.SurfaceActionMenu,
  })),
);
const loadShareSnapshot = () => import("./shareSnapshot");
const Lazy = ({ children }: { children: ReactNode }) => (
  <Suspense fallback={null}>{children}</Suspense>
);

type SplitPaneTarget =
  | { kind: "task"; taskId: string }
  | { kind: "bookmark"; taskId: string; checkpointId: string };

type Overlay = AppOverlayId;

const defaultPinRefreshKey = "personal-agent.pin-refresh-default.1";
function readDefaultPinRefresh(): PinRefreshInterval {
  try {
    const v = localStorage.getItem(defaultPinRefreshKey);
    return v === "1m" || v === "5m" || v === "15m" ? v : "off";
  } catch {
    return "off";
  }
}

const isRefreshablePin = (t: Task): t is MiniTask =>
  Boolean(
    t.pin &&
      !t.archived &&
      t.kind === "mini" &&
      t.mcpConnector &&
      t.datasets?.[t.mcpConnector.datasetId]?.status !== "revoked",
  );
const pinIntervalOf = (t: Task): PinRefreshInterval => {
  const v = t.pin?.refresh?.interval;
  return v === "1m" || v === "5m" || v === "15m" ? v : "off";
};
const hasPendingPaQuestions = (t: Task): boolean =>
  Boolean(
    !t.archived &&
      !t.building &&
      t.paQuestions?.some(
        (q) => q.status !== "answered" && q.status !== "dismissed",
      ),
  );
function otherPaHasPendingQuestions(paId: string): boolean {
  try {
    const raw = localStorage.getItem(
      paId === "default"
        ? "personal-agent.workspace.1"
        : `personal-agent.workspace.1.${paId}`,
    );
    if (!raw || !raw.includes('"paQuestions"')) return false;
    const parsed = JSON.parse(raw) as { tasks?: Task[] };
    return Array.isArray(parsed.tasks) && parsed.tasks.some(hasPendingPaQuestions);
  } catch {
    return false;
  }
}
const loadPinnedRefresh = () => import("./pinnedRefresh");

const shortcuts = {
  repos: GitFork,
  web: Search,
  nav: MapPinned,
  shop: ShoppingBag,
  mail: Mail,
};

export function App() {
  useSyncExternalStore(
    subscribeLanguage,
    getLanguage,
    getLanguage,
  );
  const { agent, isReady } = useAgent({ agentId: "personal", throttleMs: 0 });
  const [overlay, show] = useState<Overlay>(
    ["#google", "#google-mock"].includes(location.hash) ? "services" : null,
  );
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const openSettings = (nextTab: SettingsTab = "general") => {
    setSettingsTab(nextTab);
    show("settings");
  };
  const hasSoul = extensions.has("soul");
  const hasMultiPa = extensions.has("multi-pa");
  const hasHarness = extensions.hasSlot("harnessPanel");
  const advisor = extensions.getRoutingAdvisor();
  const [viewed, view] = useState<{ id: string; past: boolean }>();
  const team = useTeam();
  const [proposal, propose] = useState<Proposal & { source: string; original: string }>();
  const openTeam = () => {
    propose(undefined);
    show("team");
  };
  const viewport = useViewport();
  const [closed, collapse] = useState(false);
  const [saved, setSaved] = useState(true);
  const [storageState, setStorageState] = useState<StorageControllerState>(
    () => storageController.snapshot,
  );
  const [storageNotice, setStorageNotice] = useState("");
  const serverHydratedRef = useRef(false);
  const userMutatedRef = useRef(false);
  const hydratedWorkspaceRef = useRef<Workspace | null>(null);
  const lastServerPersistedRef = useRef<Workspace | null>(null);
  const pendingServerSyncRef = useRef<Workspace | null>(null);
  const [authLocked, setAuthLocked] = useState(false);
  const [companionMode, setCompanionMode] = useState(() =>
    readCompanionBootMeta(),
  );
  const [companionLocked, setCompanionLocked] = useState(() =>
    readCompanionBootMeta(),
  );
  const [companionGatePrefill, setCompanionGatePrefill] = useState<string | null>(
    null,
  );
  const [companionGateCanCancel, setCompanionGateCanCancel] = useState(false);
  const companionModeRef = useRef(companionMode);
  companionModeRef.current = companionMode;
  const [pinUnread, setPinUnread] = useState<Record<string, PinUnreadEntry>>({});
  const [refreshingPins, setRefreshingPins] = useState(false);
  const [defaultPinRefresh, setDefaultPinRefresh] = useState<PinRefreshInterval>(
    readDefaultPinRefresh,
  );
  const [showContextUsage, setShowContextUsage] = useState<boolean>(
    readShowContextUsage,
  );
  const [enableSnapshots, setEnableSnapshots] = useState<boolean>(
    readEnableSnapshots,
  );
  const [enableFork, setEnableFork] = useState<boolean>(readEnableFork);
  const [pinIntervalDraft, setPinIntervalDraft] =
    useState<PinRefreshInterval>(readDefaultPinRefresh);
  const pinCoordinatorRef = useRef<PinnedRefreshCoordinator | null>(null);
  const testDemoUi = isTestDemoUiEnabled();
  const [mode, setMode] = useState<Mode>(savedMode);
  const [streamMode, setStreamMode] = useState<StreamMode>(savedStreamMode);
  const [agentPool, setAgentPool] = useState<AgentPoolSnapshot | null>(null);
  const agentPoolRef = useRef<AgentPoolSnapshot | null>(null);
  agentPoolRef.current = agentPool;
  const [allowedLocalDirs, setAllowedLocalDirs] = useState<string[]>([]);
  const allowedLocalDirsRef = useRef<string[]>([]);
  allowedLocalDirsRef.current = allowedLocalDirs;
  const [epoch, reopen] = useState(0);
  const [renameInitial, setRenameInitial] = useState("");
  const [modalTaskId, setModalTaskId] = useState<string | null>(null);
  const [editingPaId, setEditingPaId] = useState<string | null>(null);
  const [pappMenu, setPappMenu] = useState<{
    taskId: string;
    anchor: ContextMenuAnchor;
  } | null>(null);
  const [paMenu, setPaMenu] = useState<{
    paId: string;
    anchor: ContextMenuAnchor;
  } | null>(null);
  const [deleteConfirm, setDeleteConfirm] =
    useState<DeleteConfirmTarget | null>(null);
  const [deletedUndo, setDeletedUndo] = useState<DeletedPAppBatch | null>(null);
  const deletedUndoTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (deletedUndoTimerRef.current !== null) {
        window.clearTimeout(deletedUndoTimerRef.current);
      }
    },
    [],
  );
  const scroller = useRef<HTMLDivElement>(null);
  const rightScroller = useRef<HTMLDivElement>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [leftPreview, setLeftPreview] = useState<{
    taskId: string;
    checkpointId: string;
  } | null>(null);
  const [splitRight, setSplitRight] = useState<SplitPaneTarget | null>(null);
  const [focusedPane, setFocusedPane] = useState<"left" | "right">("left");
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [mobileSplitTab, setMobileSplitTab] = useState<"left" | "right">("left");
  const [shareNotice, setShareNotice] = useState("");
  const [shareExportTarget, setShareExportTarget] = useState<{
    task: Task;
    snapshotName?: string;
  } | null>(null);
  const [crossAppStack, setCrossAppStack] = useState<CrossAppEntry[]>([]);
  const pendingCrossAppScroll = useRef<number | null>(null);
  const paneRouteHandlesRef = useRef<{
    left: PAppRouteHandle | null;
    right: PAppRouteHandle | null;
  }>({ left: null, right: null });
  const [paneRouteCaps, setPaneRouteCaps] = useState<{
    left: PAppRouteCapabilities;
    right: PAppRouteCapabilities;
  }>({
    left: { canGoBack: false, canGoForward: false },
    right: { canGoBack: false, canGoForward: false },
  });
  const registerPaneRouteController = useCallback(
    (pane: "left" | "right", handle: PAppRouteHandle | null) => {
      paneRouteHandlesRef.current[pane] = handle;
      const next = {
        canGoBack: Boolean(handle?.canGoBack),
        canGoForward: Boolean(handle?.canGoForward),
      };
      setPaneRouteCaps((prev) =>
        prev[pane].canGoBack === next.canGoBack &&
        prev[pane].canGoForward === next.canGoForward
          ? prev
          : { ...prev, [pane]: next },
      );
    },
    [],
  );
  const registerLeftRouteController = useCallback(
    (handle: PAppRouteHandle | null) => registerPaneRouteController("left", handle),
    [registerPaneRouteController],
  );
  const registerRightRouteController = useCallback(
    (handle: PAppRouteHandle | null) => registerPaneRouteController("right", handle),
    [registerPaneRouteController],
  );
  const s = agent.state as Workspace;

  const persist = (next: Workspace, opts?: PersistOptions) => {
    if (readOnly) {
      setSaved(false);
      return false;
    }
    try {
      saveWorkspace(next);
      setSaved(true);
      if (next === hydratedWorkspaceRef.current) {
        return true;
      }
      if (opts?.userMutated) {
        userMutatedRef.current = true;
      }
      const canPersistServer =
        storageController.snapshot.mode === "server" &&
        shouldPersistWorkspaceToServer(next, {
          hydrated: serverHydratedRef.current,
          userMutated: userMutatedRef.current,
          forceEmpty: opts?.forceEmpty,
        });
      if (canPersistServer) {
        if (lastServerPersistedRef.current !== next) {
          lastServerPersistedRef.current = next;
          pendingServerSyncRef.current = null;
          void storageController.persistWorkspace(next).then((res) => {
            if (res && !res.ok && res.conflict) {
              setSaved(false);
              setStorageNotice(
                local(
                  "Version conflict (409): saved data changed elsewhere. Reload to sync.",
                  "版本冲突 (409)：数据已在别处更新，请刷新同步。",
                ),
              );
            }
          });
        }
      } else if (opts?.userMutated || opts?.forceEmpty) {
        pendingServerSyncRef.current = next;
      }
      return true;
    } catch {
      setSaved(false);
      return false;
    }
  };

  const resolveWindowSelectionForSource = (
    sourceTaskId: string,
  ): WindowModelSelection => {
    const curState = sRef.current;
    const target = sourceTaskId
      ? curState.tasks?.find((t) => t.id === sourceTaskId)
      : undefined;
    const storedAgentId = target ? target.agentId : curState.draftAgentId;
    const resolved = resolveWindowAgentState(storedAgentId, agentPoolRef.current);
    const modelId = resolved.fellBack
      ? undefined
      : target
        ? target.modelId
        : curState.draftModelId;
    const effort = resolved.fellBack
      ? undefined
      : target
        ? target.effort
        : curState.draftEffort;
    const storedLocalDir = target ? target.localDir : curState.draftLocalDir;
    const localDir =
      storedLocalDir && allowedLocalDirsRef.current.includes(storedLocalDir)
        ? storedLocalDir
        : undefined;
    return {
      ...(resolved.effectiveAgentId ? { agentId: resolved.effectiveAgentId } : {}),
      ...(modelId ? { modelId } : {}),
      ...(effort ? { effort } : {}),
      ...(localDir ? { localDir } : {}),
    };
  };
  const [pendingApprovalsByTask, setPendingApprovalsByTask] = useState<
    Record<string, number>
  >({});
  const [pendingProposalListByTask, setPendingProposalListByTask] = useState<
    Record<string, PendingApprovalProposalDto[]>
  >({});
  const [taskRunsByTask, setTaskRunsByTask] = useState<
    Record<string, TaskRunSnapshotDto>
  >({});
  const [backgroundRunningByTask, setBackgroundRunningByTask] = useState<
    Record<string, boolean>
  >({});
  const [activeCuSessions, setActiveCuSessions] = useState<
    ComputerUseSessionDto[]
  >([]);
  const [cuBannerBusy, setCuBannerBusy] = useState(false);
  const [sidebarNow, setSidebarNow] = useState(() => Date.now());

  const refreshActiveCuSessions = useCallback(() => {
    void loadComputerUseClient()
      .then((m) => m.fetchComputerUseSessions({ activeOnly: true }))
      .then((sessions) => {
        setActiveCuSessions(sessions);
      })
      .catch(() => {
        /* ignore offline/unauth */
      });
  }, []);

  const refreshTaskRunBadges = useCallback(() => {
    void loadTaskRunnerClient()
      .then((m) => m.fetchTaskRuns())
      .then(({ runs, pendingApprovalsByTask: byTask }) => {
        const counts: Record<string, number> = {};
        const proposalMap: Record<string, PendingApprovalProposalDto[]> = {};
        for (const [tid, list] of Object.entries(byTask)) {
          if (Array.isArray(list) && list.length > 0) {
            counts[tid] = list.length;
            proposalMap[tid] = list;
          }
        }
        const runningMap: Record<string, boolean> = {};
        const latestRuns: Record<string, TaskRunSnapshotDto> = {};
        for (const r of runs) {
          if (!latestRuns[r.taskId]) latestRuns[r.taskId] = r;
          if (r.status === "running") runningMap[r.taskId] = true;
          if (r.status === "waiting_approval" && !(counts[r.taskId] > 0)) {
            counts[r.taskId] = Math.max(1, r.pendingProposals.length);
            if (r.pendingProposals.length > 0) {
              proposalMap[r.taskId] = r.pendingProposals;
            }
          }
        }
        setPendingApprovalsByTask(counts);
        setPendingProposalListByTask(proposalMap);
        setTaskRunsByTask(latestRuns);
        setBackgroundRunningByTask(runningMap);
      })
      .catch(() => {
        /* ignore offline/unauth badge fetch */
      });
    refreshActiveCuSessions();
  }, [refreshActiveCuSessions]);

  const handleGlobalEmergencyStop = useCallback(async () => {
    setCuBannerBusy(true);
    try {
      const m = await loadComputerUseClient();
      await m.triggerGlobalComputerUseEmergencyStop();
      refreshTaskRunBadges();
      window.dispatchEvent(new CustomEvent("unapp:computer-use-updated"));
    } catch {
      /* ignore */
    } finally {
      setCuBannerBusy(false);
    }
  }, [refreshTaskRunBadges]);

  const handleBannerCuControl = useCallback(
    async (
      sessionId: string,
      action: "takeover" | "resume" | "emergency_stop",
    ) => {
      setCuBannerBusy(true);
      try {
        const m = await loadComputerUseClient();
        await m.controlComputerUseSession(sessionId, action);
        refreshTaskRunBadges();
        window.dispatchEvent(new CustomEvent("unapp:computer-use-updated"));
      } catch {
        /* ignore */
      } finally {
        setCuBannerBusy(false);
      }
    },
    [refreshTaskRunBadges],
  );

  useEffect(() => {
    const onCuUpdated = () => refreshActiveCuSessions();
    window.addEventListener("unapp:computer-use-updated", onCuUpdated);
    return () =>
      window.removeEventListener("unapp:computer-use-updated", onCuUpdated);
  }, [refreshActiveCuSessions]);

  useEffect(() => {
    const onEmergencyKeyDown = (e: KeyboardEvent) => {
      const isEmergencyCombo =
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        (e.key === "." || e.key === ">" || e.code === "Period");
      if (!isEmergencyCombo) return;
      e.preventDefault();
      e.stopPropagation();
      void handleGlobalEmergencyStop();
    };
    window.addEventListener("keydown", onEmergencyKeyDown, true);
    return () =>
      window.removeEventListener("keydown", onEmergencyKeyDown, true);
  }, [handleGlobalEmergencyStop]);

  const queue = useRequests(
    agent,
    !!(isReady && s.tasks),
    mode,
    persist,
    streamMode,
    resolveWindowSelectionForSource,
    enableSnapshots,
    (ev) => {
      if (ev.type === "task_approval_required") {
        setPendingApprovalsByTask((prev) => ({
          ...prev,
          [ev.taskId]: Math.max(1, (prev[ev.taskId] ?? 0) + 1),
        }));
      }
      refreshTaskRunBadges();
    },
  );

  useEffect(() => {
    if (!isReady || authLocked) return;
    refreshTaskRunBadges();
  }, [isReady, authLocked, s.tasks.length, refreshTaskRunBadges]);

  const hasAnyActiveSidebarProgress =
    queue.runningJobs.length > 0 ||
    Object.keys(backgroundRunningByTask).length > 0 ||
    activeCuSessions.some((x) => x.status === "active");

  useEffect(() => {
    if (!hasAnyActiveSidebarProgress) return;
    setSidebarNow(Date.now());
    const timer = window.setInterval(() => {
      setSidebarNow(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasAnyActiveSidebarProgress]);
  const busy = queue.jobs.length > 0;
  const review = queue.review;
  const isPaPaused = Boolean(team.me.paused);
  const reflection = useReflection(
    agent,
    !isPaPaused &&
      !!(hasSoul && isReady && s.personal && saved && !busy && !review && mode === "codex"),
  );

  useEffect(() => {
    const hydrateEnvelope = (
      env: Awaited<ReturnType<typeof storageController.init>>,
      harnessHook: ReturnType<typeof extensions.getHarness>,
    ) => {
      serverHydratedRef.current = true;
      if (
        userMutatedRef.current &&
        pendingServerSyncRef.current &&
        storageController.snapshot.mode === "server"
      ) {
        const toFlush = pendingServerSyncRef.current;
        pendingServerSyncRef.current = null;
        lastServerPersistedRef.current = toFlush;
        void storageController.persistWorkspace(toFlush);
        return;
      }
      if (!env || env.source !== "server") return;
      if (env.uiChoices) hydrateChoices(env.uiChoices);
      if (env.harness && harnessHook) harnessHook.hydrate(env.harness);
      if (env.exists && env.version > 0) {
        const nextWs =
          env.workspace && isCurrentSchemaWorkspace(env.workspace)
            ? env.workspace
            : env.legacyReset
              ? blankWorkspace()
              : null;
        if (nextWs) {
          try {
            const hydrated = migrate(nextWs);
            adoptWorkspaceBaseline(hydrated);
            storageController.markWorkspaceSynced(hydrated);
            hydratedWorkspaceRef.current = hydrated;
            lastServerPersistedRef.current = hydrated;
            agent.setState(hydrated);
            setSaved(true);
          } catch {}
        }
      }
    };
    const unsubStorage = storageController.subscribe(setStorageState);
    const unsubChoices = onChoicesSaved((nextChoices) => {
      if (storageController.snapshot.mode === "server")
        void storageController.persistUiChoices(nextChoices);
    });
    const harnessHook = extensions.getHarness();
    const unsubHarness = harnessHook
      ? harnessHook.onStateSaved((nextHarness) => {
          if (storageController.snapshot.mode === "server")
            void storageController.persistHarness(nextHarness);
        })
      : () => {};
    const unsubAuth = onAuthRequired(() => {
      if (companionModeRef.current || getActiveDesktopLink()) {
        const activeLink = getActiveDesktopLink();
        setCompanionGatePrefill(activeLink?.origin ?? null);
        setCompanionGateCanCancel(false);
        setCompanionMode(true);
        setCompanionLocked(true);
      } else {
        setAuthLocked(true);
      }
    });
    let cancelled = false;
    const bootCompanion = readCompanionBootMeta();
    const explicitShell = isExplicitCompanionShellUrl();
    const savedActiveLink = getActiveDesktopLink();
    const bootAuth = readAuthBootMeta();
    if (bootCompanion) {
      if (savedActiveLink && savedActiveLink.origin) {
        void fetchCompanionInfo(
          savedActiveLink.origin,
          savedActiveLink.deviceToken || null,
        ).then(async (info) => {
          if (cancelled) return;
          setCompanionMode(true);
          if (!info || !info.paired) {
            setCompanionGatePrefill(savedActiveLink.origin);
            setCompanionGateCanCancel(false);
            setCompanionLocked(true);
            return;
          }
          stripUrlPairTicket();
          setCompanionLocked(false);
          const env = await storageController.resetForHostSwitch({
            scopeId: "default",
            remoteAuthoritative: true,
          });
          if (!cancelled) {
            serverHydratedRef.current = true;
            if (env && env.source === "server") {
              if (env.uiChoices) hydrateChoices(env.uiChoices);
              if (env.harness && harnessHook) harnessHook.hydrate(env.harness);
              const targetWs =
                env.workspace && isCurrentSchemaWorkspace(env.workspace)
                  ? env.workspace
                  : blankWorkspace();
              try {
                const hydrated = migrate(targetWs);
                adoptWorkspaceBaseline(hydrated);
                storageController.markWorkspaceSynced(hydrated);
                hydratedWorkspaceRef.current = hydrated;
                lastServerPersistedRef.current = hydrated;
                agent.setState(hydrated);
                setSaved(true);
              } catch {}
            }
          }
        });
      } else if (explicitShell) {
        setCompanionMode(true);
        setCompanionGateCanCancel(false);
        setCompanionLocked(true);
      } else {
        void fetchCompanionInfo().then(async (info) => {
          if (cancelled) return;
          if (info?.isDesktopHost) {
            setCompanionMode(false);
            setCompanionLocked(false);
            stripUrlPairTicket();
            const env = await storageController.init();
            if (!cancelled) hydrateEnvelope(env, harnessHook);
            return;
          }
          setCompanionMode(true);
          if (!info || !info.paired) {
            setCompanionLocked(true);
            return;
          }
          stripUrlPairTicket();
          setCompanionLocked(false);
          const env = await storageController.resetForHostSwitch({
            scopeId: "default",
            remoteAuthoritative: true,
          });
          if (!cancelled) hydrateEnvelope(env, harnessHook);
        });
      }
    } else if (bootAuth) {
      void fetchAuthStatus().then(async (status) => {
        if (cancelled) return;
        if (status?.required && !status.authenticated) {
          setAuthLocked(true);
          return;
        }
        setAuthLocked(false);
        if (status?.workspaceScope) {
          const env = await storageController.applyUnifiedScope(status.workspaceScope);
          if (!cancelled) hydrateEnvelope(env, harnessHook);
        } else {
          const env = await storageController.init();
          if (!cancelled) hydrateEnvelope(env, harnessHook);
        }
      });
    } else {
      void storageController.init().then((env) => {
        if (!cancelled) hydrateEnvelope(env, harnessHook);
      });
    }
    return () => {
      cancelled = true;
      unsubStorage();
      unsubChoices();
      unsubHarness();
      unsubAuth();
    };
  }, [agent]);

  // R80: Live `/api/routines/events` SSE subscription for background living-canvas updates
  const goRef = useRef<(id: string, preservePreview?: boolean) => void>(() => {});
  const applyServerTaskInPlace = useCallback(
    (incomingTask: Task) => {
      const currentWs = agent.state as Workspace;
      if (!currentWs || !Array.isArray(currentWs.tasks)) return;
      const idx = currentWs.tasks.findIndex((t) => t.id === incomingTask.id);
      if (idx < 0) return;
      const next = structuredClone(currentWs);
      next.tasks[idx] = structuredClone(incomingTask);
      hydratedWorkspaceRef.current = next;
      lastServerPersistedRef.current = next;
      storageController.markWorkspaceSynced(next);
      agent.setState(next);
    },
    [agent],
  );
  const applyRoutineMetaInPlace = useCallback(
    (taskId: string, routine: TaskRoutine | null) => {
      const currentWs = agent.state as Workspace;
      if (!currentWs || !Array.isArray(currentWs.tasks)) return;
      const idx = currentWs.tasks.findIndex((t) => t.id === taskId);
      if (idx < 0) return;
      const next = structuredClone(currentWs);
      if (routine) next.tasks[idx].routine = structuredClone(routine);
      else delete next.tasks[idx].routine;
      hydratedWorkspaceRef.current = next;
      lastServerPersistedRef.current = next;
      storageController.markWorkspaceSynced(next);
      agent.setState(next);
    },
    [agent],
  );
  const ackRoutineIfUnread = useCallback(
    (targetTaskId: string) => {
      const currentWs = agent.state as Workspace;
      const target = currentWs?.tasks?.find((t) => t.id === targetTaskId);
      if (!target?.routine?.unreadUpdate) return;
      applyRoutineMetaInPlace(targetTaskId, {
        ...target.routine,
        unreadUpdate: false,
      });
      void import("./routinesClient")
        .then((m) => m.ackTaskRoutineUpdate(targetTaskId))
        .then(() => storageController.reloadServerWorkspace())
        .catch(() => {
          /* ignore offline ack errors */
        });
    },
    [agent, applyRoutineMetaInPlace],
  );

  const hasAnyRoutine = s.tasks.some((t) => Boolean(t.routine));

  useEffect(() => {
    if (authLocked || companionLocked || !hasAnyRoutine) return;
    let disposed = false;
    let unsubSse: (() => void) | null = null;
    void import("./routinesClient").then(({ subscribeRoutineEvents }) => {
      if (disposed) return;
      unsubSse = subscribeRoutineEvents((ev) => {
        if (disposed) return;
        if (ev.outcome === "updated") {
          void storageController
            .reloadServerWorkspace()
            .then((env) => {
              if (disposed) return;
              const freshTask = env?.workspace?.tasks?.find(
                (t) => t.id === ev.taskId,
              );
              if (freshTask) {
                applyServerTaskInPlace(freshTask);
              } else {
                applyRoutineMetaInPlace(ev.taskId, ev.routine);
              }
            })
            .catch(() => {
              applyRoutineMetaInPlace(ev.taskId, ev.routine);
            });
        } else {
          applyRoutineMetaInPlace(ev.taskId, ev.routine);
          void storageController.reloadServerWorkspace().catch(() => {});
        }
        if (
          ev.shouldNotify &&
          typeof Notification !== "undefined" &&
          Notification.permission === "granted"
        ) {
          try {
            const notif = new Notification(ev.taskTitle || "UnApp", {
              body:
                ev.digest ||
                local(
                  "Your living canvas has a new update.",
                  "你的画布已有新变化并自动更新。",
                ),
            });
            notif.onclick = () => {
              try {
                window.focus();
              } catch {
                /* ignore */
              }
              goRef.current(ev.taskId);
              notif.close();
            };
          } catch {
            /* ignore Notification API failure */
          }
        }
      });
    });
    return () => {
      disposed = true;
      unsubSse?.();
    };
  }, [
    authLocked,
    companionLocked,
    hasAnyRoutine,
    storageState.scopeId,
    team.me.id,
    applyServerTaskInPlace,
    applyRoutineMetaInPlace,
  ]);

  useEffect(() => {
    if (!companionMode || companionLocked) return;
    let cancelled = false;
    const recheckCompanion = () => {
      if (cancelled || document.visibilityState === "hidden") return;
      const activeLink = getActiveDesktopLink();
      void fetchCompanionInfo(
        activeLink?.origin ?? null,
        activeLink?.deviceToken ?? null,
      ).then((info) => {
        if (cancelled || !info) return;
        if (!info.isDesktopHost && !info.paired) {
          setCompanionGatePrefill(activeLink?.origin ?? null);
          setCompanionGateCanCancel(false);
          setCompanionLocked(true);
        }
      });
    };
    const timer = setInterval(recheckCompanion, 20_000);
    window.addEventListener("focus", recheckCompanion);
    document.addEventListener("visibilitychange", recheckCompanion);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener("focus", recheckCompanion);
      document.removeEventListener("visibilitychange", recheckCompanion);
    };
  }, [companionMode, companionLocked]);

  const sRef = useRef(s);
  sRef.current = s;
  const activeIdRef = useRef(s.active);
  activeIdRef.current = s.active;

  const applyOutcomes = (
    mod: Awaited<ReturnType<typeof loadPinnedRefresh>>,
    outcomes: Awaited<ReturnType<PinnedRefreshCoordinator["refreshBatch"]>>,
  ) => {
    if (!outcomes.length) return;
    const nextUnreadUpdates: Record<string, PinUnreadEntry | null> = {};
    queue.edit((next) => {
      for (const outcome of outcomes) {
        if (!outcome.ok) continue;
        const target = next.tasks.find(
          (x): x is MiniTask => x.kind === "mini" && x.id === outcome.taskId,
        );
        if (!target) continue;
        const isActiveNow = next.active === target.id;
        const entry = mod.applyPinnedRefreshOutcome(target, outcome, isActiveNow);
        if (entry) {
          nextUnreadUpdates[target.id] = entry.changed && !isActiveNow ? entry : null;
        }
      }
    });
    if (Object.keys(nextUnreadUpdates).length > 0) {
      setPinUnread((prev) => {
        const merged = { ...prev };
        for (const [id, entry] of Object.entries(nextUnreadUpdates)) {
          if (entry) merged[id] = entry;
          else delete merged[id];
        }
        return merged;
      });
    }
  };

  const handleRefreshAllPinned = async () => {
    if (isPaPaused) return;
    const refreshables = (sRef.current.tasks ?? []).filter(isRefreshablePin);
    if (!refreshables.length) return;
    const mod = await loadPinnedRefresh();
    const coord =
      pinCoordinatorRef.current ??
      (pinCoordinatorRef.current = new mod.PinnedRefreshCoordinator());
    if (coord.isBatchRunning) return;
    setRefreshingPins(true);
    try {
      const outcomes = await coord.refreshBatch(refreshables);
      applyOutcomes(mod, outcomes);
    } finally {
      setRefreshingPins(false);
    }
  };

  const autoRefreshKey = (s.tasks ?? [])
    .filter(isRefreshablePin)
    .map((t) => `${t.id}:${pinIntervalOf(t)}`)
    .join("|");

  useEffect(() => {
    if (!isReady || authLocked || isPaPaused || !autoRefreshKey) return;
    const hasScheduled = (sRef.current.tasks ?? []).some(
      (t) => isRefreshablePin(t) && pinIntervalOf(t) !== "off",
    );
    if (!hasScheduled) return;

    const runDue = async () => {
      if (isPaPaused || document.visibilityState !== "visible") return;
      const mod = await loadPinnedRefresh();
      const coord =
        pinCoordinatorRef.current ??
        (pinCoordinatorRef.current = new mod.PinnedRefreshCoordinator());
      if (coord.isBatchRunning) return;
      const overrideMs = mod.readTestRefreshIntervalOverride();
      const now = Date.now();
      const due = (sRef.current.tasks ?? []).filter((t): t is MiniTask =>
        mod.shouldAutoRefreshPin(
          t,
          now,
          document.visibilityState,
          overrideMs,
          isPaPaused,
        ),
      );
      if (!due.length) return;
      setRefreshingPins(true);
      try {
        const outcomes = await coord.refreshBatch(due);
        applyOutcomes(mod, outcomes);
      } finally {
        setRefreshingPins(false);
      }
    };

    const rawOverride = (
      globalThis as unknown as { __UNAPP_PIN_REFRESH_MS__?: unknown }
    ).__UNAPP_PIN_REFRESH_MS__;
    const overrideMs =
      typeof rawOverride === "number" && Number.isFinite(rawOverride) && rawOverride >= 50
        ? Math.floor(rawOverride)
        : undefined;
    const tickMs = overrideMs ? Math.max(50, Math.min(overrideMs, 500)) : 15_000;
    const timer = setInterval(() => void runDue(), tickMs);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void runDue();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isReady, authLocked, isPaPaused, autoRefreshKey]);

  useEffect(() => {
    if (!isReady || !s.active) return;
    const currentId = s.active;
    if (pinUnread[currentId]) {
      setPinUnread((prev) => {
        if (!prev[currentId]) return prev;
        const copy = { ...prev };
        delete copy[currentId];
        return copy;
      });
      void loadPinnedRefresh().then((mod) => {
        queue.edit((next) => {
          const cur = next.tasks.find(
            (x): x is MiniTask => x.kind === "mini" && x.id === currentId,
          );
          if (cur?.pin) mod.capturePinnedBaseline(cur);
        });
      });
    }
  }, [isReady, s.active, pinUnread]);

  useEffect(() => {
    if (overlay === "settings" || overlay === "showcase")
      void storageController.probeServer();
  }, [overlay]);
  const prevOverlayRef = useRef<Overlay>(overlay);
  const [statusTick, setStatusTick] = useState(0);
  useEffect(() => {
    if (prevOverlayRef.current === "settings" && overlay !== "settings") {
      setStatusTick((n) => n + 1);
    }
    prevOverlayRef.current = overlay;
  }, [overlay]);
  useEffect(() => {
    if (authLocked || companionLocked) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(12000),
    ]);
    void post("status", {}, signal)
      .then((raw) => {
        if (controller.signal.aborted) return;
        const parsed = statuses.parse(raw);
        if (!parsed.agents?.length) return;
        const effDefault =
          parsed.defaultAgentId ?? parsed.activeAgentId ?? parsed.provider?.id ?? "codex";
        const enabled =
          parsed.enabledAgentIds ??
          parsed.agents
            .filter((a) => a.category !== "demo" && a.available)
            .map((a) => a.id);
        setAgentPool({
          agents: parsed.agents,
          enabledAgentIds: enabled,
          defaultAgentId: effDefault,
        });
        if (Array.isArray(parsed.allowedLocalDirs)) {
          setAllowedLocalDirs(parsed.allowedLocalDirs);
        }
      })
      .catch(() => {
        /* ignore offline/unauthenticated background probe */
      });
    return () => controller.abort();
  }, [authLocked, companionLocked, statusTick]);
  useEffect(() => {
    if (isReady && s.tasks) persist(s, { userMutated: false });
  }, [isReady, s]);
  useEffect(() => {
    const restoreTop = pendingCrossAppScroll.current;
    if (restoreTop !== null) {
      pendingCrossAppScroll.current = null;
      requestAnimationFrame(() => scroller.current?.scrollTo(0, restoreTop));
    } else scroller.current?.scrollTo(0, 0);
    if (document.activeElement === document.body)
      document.querySelector("main")?.focus({ preventScroll: true });
  }, [s.active, isReady]);

  if (!isReady || !s.tasks)
    return <div className="loading">{tr("正在打开个人空间…")}</div>;

  const task = active(s);
  const activeStreaming = task ? queue.getStreamingFor(task.id) : null;
  const isStreamingSurface = Boolean(
    task && activeStreaming && activeStreaming.opCount > 0,
  );
  const displayTask = isStreamingSurface ? activeStreaming!.task : task;
  const taskSnapshots = task ? getTaskSnapshots(task) : [];
  const activeLeftCheckpoint =
    task && leftPreview && leftPreview.taskId === task.id
      ? getTaskCheckpoints(task).find((cp) => cp.id === leftPreview.checkpointId)
      : undefined;
  const activePaAutoSnapshot =
    enableSnapshots &&
    task &&
    !activeLeftCheckpoint &&
    !task.building &&
    task.lastPaAutoSnapshot &&
    getTaskCheckpoints(task).some(
      (cp) => cp.id === task.lastPaAutoSnapshot?.checkpointId,
    )
      ? task.lastPaAutoSnapshot
      : undefined;
  const leftRenderedTask =
    activeLeftCheckpoint && task
      ? materializeCheckpointTask(task, activeLeftCheckpoint)
      : displayTask;
  const rightLiveTask = splitRight
    ? s.tasks.find((t) => t.id === splitRight.taskId && !t.archived)
    : undefined;
  const rightCheckpoint =
    splitRight?.kind === "bookmark" && rightLiveTask
      ? getTaskCheckpoints(rightLiveTask).find(
          (cp) => cp.id === splitRight.checkpointId,
        )
      : undefined;
  const rightRenderedTask =
    splitRight?.kind === "bookmark"
      ? rightLiveTask && rightCheckpoint
        ? materializeCheckpointTask(rightLiveTask, rightCheckpoint)
        : undefined
      : rightLiveTask;
  const isSplitOpen = Boolean(leftRenderedTask && rightRenderedTask);
  const effectiveFocusedPane: "left" | "right" =
    isSplitOpen && focusedPane === "right" ? "right" : "left";
  const focusedLiveTask =
    effectiveFocusedPane === "right" ? rightLiveTask : task;
  const focusedPreviewCheckpoint =
    effectiveFocusedPane === "right" ? rightCheckpoint : activeLeftCheckpoint;

  const viewedTask = s.tasks.find((t) => t.id === viewed?.id);
  const readConversation = (t: Task, past = false) => {
    view({ id: t.id, past });
    show("transcript");
  };
  const plan = task?.kind === "plan";
  const update: Update = queue.edit;
  const close = () => {
    setModalTaskId(null);
    setEditingPaId(null);
    show(null);
  };

  const makeTaskUpdate = (
    targetTaskId: string,
    readOnlyPreview = false,
  ): Update => (fn) => {
    if (readOnlyPreview) return;
    update((next) => {
      const prevActive = next.active;
      next.active = targetTaskId;
      try {
        fn(next);
      } finally {
        if (next.active === targetTaskId) next.active = prevActive;
      }
    });
  };

  function go(id: string, preservePreview = false) {
    const op = crypto.randomUUID();
    beginUi(op);
    markUi(op, "render");
    requestAnimationFrame(() => finishUi(op, "reopen"));
    if (!preservePreview) setLeftPreview(null);
    setFocusedPane("left");
    setMobileSplitTab("left");
    if (id === s.active) reopen((n) => n + 1);
    if (pinUnread[id]) {
      setPinUnread((prev) => {
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
    }
    update((next) => {
      openTask(next, id);
    });
    ackRoutineIfUnread(id);
    if (pinUnread[id]) {
      void loadPinnedRefresh().then((mod) => {
        update((next) => {
          const openedTarget = next.tasks.find(
            (x): x is MiniTask => x.kind === "mini" && x.id === id,
          );
          if (openedTarget?.pin) mod.capturePinnedBaseline(openedTarget);
        });
      });
    }
    close();
  }

  function handleOpenBookmark(taskId: string, checkpointId: string) {
    setLeftPreview({ taskId, checkpointId });
    go(taskId, true);
  }

  function handleForkTask(
    sourceTaskId: string,
    opts?: { checkpointId?: string; openInSplit?: boolean },
  ) {
    if (!enableFork) return;
    void import("./checkpointsFork").then(({ forkTaskFromWorkspace }) => {
      let forkedId = "";
      update((next) => {
        const forked = forkTaskFromWorkspace(next, sourceTaskId, {
          checkpointId: opts?.checkpointId,
          open: !opts?.openInSplit,
        });
        if (forked) forkedId = forked.id;
      });
      if (!forkedId) return;
      if (opts?.openInSplit) {
        setSplitRight({ kind: "task", taskId: forkedId });
        setFocusedPane("right");
        setMobileSplitTab("right");
      } else {
        setLeftPreview(null);
        setFocusedPane("left");
        setMobileSplitTab("left");
      }
      close();
    });
  }

  function handleOpenInSplit(target: SplitPaneTarget) {
    setSplitRight(target);
    setFocusedPane("right");
    setMobileSplitTab("right");
    close();
  }

  function handleSwapSplit() {
    if (!splitRight || !task) return;
    if (splitRight.kind === "task") {
      const rightId = splitRight.taskId;
      const leftId = task.id;
      const prevLeftPreview = activeLeftCheckpoint
        ? {
            kind: "bookmark" as const,
            taskId: leftId,
            checkpointId: activeLeftCheckpoint.id,
          }
        : { kind: "task" as const, taskId: leftId };
      setLeftPreview(null);
      setSplitRight(prevLeftPreview);
      update((next) => openTask(next, rightId));
      setFocusedPane((p) => (p === "left" ? "right" : "left"));
    } else if (splitRight.kind === "bookmark") {
      const prevRightCp = splitRight.checkpointId;
      const prevRightTask = splitRight.taskId;
      const prevLeftTask = task.id;
      setLeftPreview({ taskId: prevRightTask, checkpointId: prevRightCp });
      setSplitRight({ kind: "task", taskId: prevLeftTask });
      if (prevRightTask !== prevLeftTask) {
        update((next) => openTask(next, prevRightTask));
      }
      setFocusedPane((p) => (p === "left" ? "right" : "left"));
    }
  }

  function handleCloseSplit() {
    setSplitRight(null);
    setFocusedPane("left");
    setMobileSplitTab("left");
  }

  function requestDeletePApp(targetTask: Task) {
    setPappMenu(null);
    setPaMenu(null);
    setDeleteConfirm({
      kind: "papp",
      taskId: targetTask.id,
      title: displayName(targetTask),
    });
  }

  function requestDeletePa(targetPaId: string) {
    if (!canDeleteProfile(team.directory.profiles)) return;
    const target = team.directory.profiles.find((p) => p.id === targetPaId);
    if (!target) return;
    setPappMenu(null);
    setPaMenu(null);
    setDeleteConfirm({
      kind: "pa",
      paId: target.id,
      name: target.name,
    });
  }

  function handleTogglePaPause(targetPaId: string) {
    const target = team.directory.profiles.find((p) => p.id === targetPaId);
    if (!target) return;
    const nextPaused = !target.paused;
    if (nextPaused && targetPaId === team.me.id) {
      queue.abortAll();
      void evictBackendSessions({ clearAll: true });
    }
    void setProfilePaused(targetPaId, nextPaused);
  }

  function executeDeletePAppConfirmed(taskId: string) {
    if (!taskId) return;

    const doomed = s.tasks.find((t) => t.id === taskId);
    if (doomed?.backendSession) {
      void evictBackendSessions({
        pappId: taskId,
        sessionId: doomed.backendSession.sessionId,
        agentId: doomed.backendSession.agentId,
      });
    } else {
      void evictBackendSessions({ pappId: taskId });
    }

    // 1. Immediately abort any in-flight requests & purge queued prompts for deleted PApp
    queue.purgeTasks([taskId]);

    // 2. Release memory-only ephemeral attachment rows
    clearEphemeralMiniRows(taskId);

    // 3. Clean up secondary UI state & safely resolve Split View
    setPinUnread((prev) => {
      if (!(taskId in prev)) return prev;
      const copy = { ...prev };
      delete copy[taskId];
      return copy;
    });
    if (leftPreview && leftPreview.taskId === taskId) {
      setLeftPreview(null);
    }
    setCrossAppStack((prev) =>
      prev.filter(
        (entry) => entry.fromTaskId !== taskId && entry.toTaskId !== taskId,
      ),
    );
    if (viewed && viewed.id === taskId) {
      view(undefined);
      if (overlay === "transcript") close();
    }
    if (
      (task?.id === taskId || modalTaskId === taskId) &&
      (overlay === "bookmarks" ||
        overlay === "pin" ||
        overlay === "rename" ||
        overlay === "timeline")
    ) {
      close();
    }

    let promoteSplitTaskId = "";
    if (splitRight) {
      const rightDeleted = splitRight.taskId === taskId;
      const leftDeleted = Boolean(task && task.id === taskId);
      if (rightDeleted) {
        handleCloseSplit();
      } else if (leftDeleted) {
        if (splitRight.kind === "task") {
          promoteSplitTaskId = splitRight.taskId;
        }
        handleCloseSplit();
      }
    }

    // 4. Delete from workspace & force-persist even when deleting the very last item
    let batch: DeletedPAppBatch | null = null;
    queue.editAndForcePersist((next) => {
      batch = deleteTasks(next, [taskId]);
      if (
        promoteSplitTaskId &&
        next.tasks.some((t) => t.id === promoteSplitTaskId && !t.archived)
      ) {
        openTask(next, promoteSplitTaskId);
      }
    });
    if (batch) {
      if (deletedUndoTimerRef.current !== null) {
        window.clearTimeout(deletedUndoTimerRef.current);
      }
      setDeletedUndo(batch);
      deletedUndoTimerRef.current = window.setTimeout(() => {
        deletedUndoTimerRef.current = null;
        setDeletedUndo(null);
      }, 5000);
    }
  }

  function handleUndoDelete() {
    if (!deletedUndo) return;
    const batch = deletedUndo;
    if (deletedUndoTimerRef.current !== null) {
      window.clearTimeout(deletedUndoTimerRef.current);
      deletedUndoTimerRef.current = null;
    }
    setDeletedUndo(null);
    queue.editAndForcePersist((next) => {
      restoreDeletedTasks(next, batch);
    });
  }

  async function executeDeletePaConfirmed(targetPaId: string) {
    if (!canDeleteProfile(team.directory.profiles)) return;
    const profiles = team.directory.profiles;
    const idx = profiles.findIndex((p) => p.id === targetPaId);
    const fallback =
      profiles[idx + 1] ??
      profiles[idx - 1] ??
      profiles.find((p) => p.id !== targetPaId);
    if (targetPaId === team.me.id) {
      queue.abortAll(local("Assistant deleted", "此 PA 已删除"));
      void evictBackendSessions({ clearAll: true });
    }
    await storageController.deletePaWorkspace(targetPaId);
    await deleteProfile(targetPaId);
    if (targetPaId === team.me.id && fallback) {
      switchTo(fallback.id);
    }
  }

  function handleStartSplitResize(e: React.PointerEvent<HTMLDivElement>) {
    const container = splitContainerRef.current;
    if (!container) return;
    e.preventDefault();
    const rect = container.getBoundingClientRect();
    const onMove = (ev: PointerEvent) => {
      if (rect.width <= 0) return;
      const ratio = (ev.clientX - rect.left) / rect.width;
      setSplitRatio(Math.min(0.72, Math.max(0.28, ratio)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function showExportNotice(message: string) {
    setShareNotice(message);
    setTimeout(() => {
      setShareNotice((cur) => (cur === message ? "" : cur));
    }, 3200);
  }

  function openShareExport(targetTask: Task, snapshotName?: string) {
    setShareExportTarget({ task: targetTask, snapshotName });
    show("shareExport");
  }

  async function handleShareTask(targetTask: Task, snapshotName?: string) {
    const mod = await loadShareSnapshot();
    const { filename } = mod.downloadShareSnapshotHtml(targetTask, {
      snapshotName,
    });
    showExportNotice(
      local(`Exported ${filename}`, `已导出独立网页：${filename}`),
    );
  }

  function handleRoutineSaved(taskId: string, routine: TaskRoutine | null) {
    if (storageController.snapshot.mode === "server") {
      applyRoutineMetaInPlace(taskId, routine);
      void storageController.reloadServerWorkspace().catch(() => {});
    } else {
      update((n) => {
        const cur = n.tasks.find((x) => x.id === taskId);
        if (!cur) return;
        if (routine) cur.routine = routine;
        else delete cur.routine;
      });
    }
  }

  function handleRoutineTaskUpdated(updatedTask: Task, routine: TaskRoutine) {
    const merged: Task = { ...updatedTask, routine };
    applyServerTaskInPlace(merged);
    if (storageController.snapshot.mode === "server") {
      void storageController.reloadServerWorkspace().catch(() => {});
    }
  }

  function handleOpenWorkspaceTask(
    action: Extract<UiAction, { type: "openWorkspaceTask" }>,
    fromViewState: ViewStateSnapshot,
  ) {
    if (!task) return;
    const target = resolveWorkspaceTarget(s.tasks, action);
    if (!target || target.id === task.id) return;
    const roParams = extractReadOnlyParams(action.params);
    setCrossAppStack((prev) =>
      pushCrossAppReturn(prev, {
        fromTaskId: task.id,
        fromTitle: displayName(task),
        fromViewState,
        toTaskId: target.id,
        toTitle: displayName(target),
        params: action.params,
      }),
    );
    update((next) => {
      const dest = next.tasks.find((x) => x.id === target.id && !x.archived);
      if (!dest) return;
      if (dest.kind === "mini") {
        if (roParams.search !== undefined) dest.search = roParams.search;
        if (Object.keys(roParams.filter).length)
          dest.filter = { ...dest.filter, ...roParams.filter };
      }
      openTask(next, dest.id);
    });
    close();
  }

  function handleCrossAppBack() {
    const { entry, stack } = popCrossAppReturn(crossAppStack);
    setCrossAppStack(stack);
    if (!entry) return;
    if (entry.fromViewState)
      pendingCrossAppScroll.current = entry.fromViewState.scrollTop;
    update((next) => {
      const origin = next.tasks.find((x) => x.id === entry.fromTaskId && !x.archived);
      if (!origin) return;
      if (origin.kind === "mini" && entry.fromViewState) {
        origin.search = entry.fromViewState.search;
        origin.filter = { ...entry.fromViewState.filter };
        origin.month = entry.fromViewState.month;
        if (entry.fromViewState.order !== undefined)
          origin.order = entry.fromViewState.order as typeof origin.order;
      }
      openTask(next, origin.id);
    });
  }

  const activeCrossAppReturn =
    crossAppStack.length &&
    displayTask &&
    crossAppStack[crossAppStack.length - 1].toTaskId === displayTask.id
      ? crossAppStack[crossAppStack.length - 1]
      : null;
  const workspaceJumpTargets = s.tasks
    .filter((x) => !x.archived && x.id !== displayTask?.id)
    .map((x) => ({ id: x.id, title: displayName(x), pinned: Boolean(x.pin) }));

  const currentStoredWindowAgentId = focusedLiveTask
    ? focusedLiveTask.agentId
    : s.draftAgentId;
  const windowAgentState = resolveWindowAgentState(
    currentStoredWindowAgentId,
    agentPool,
  );
  const currentWindowModelId = windowAgentState.fellBack
    ? undefined
    : focusedLiveTask
      ? focusedLiveTask.modelId
      : s.draftModelId;
  const currentWindowEffort = windowAgentState.fellBack
    ? undefined
    : focusedLiveTask
      ? focusedLiveTask.effort
      : s.draftEffort;
  const selectWindowAgent = (nextAgentId: string) => {
    const targetId = focusedLiveTask?.id;
    const prevSession = focusedLiveTask?.backendSession;
    if (targetId && prevSession && prevSession.agentId !== nextAgentId) {
      void evictBackendSessions({
        pappId: targetId,
        sessionId: prevSession.sessionId,
        agentId: prevSession.agentId,
      });
    }
    update((n) => {
      setWindowAgent(n, targetId, nextAgentId);
    });
  };
  const selectWindowModel = (nextModelId: string | null) => {
    const targetId = focusedLiveTask?.id;
    update((n) => {
      setWindowModelSelection(n, targetId, { modelId: nextModelId });
    });
  };
  const selectWindowEffort = (nextEffort: ReasoningEffort | null) => {
    const targetId = focusedLiveTask?.id;
    update((n) => {
      setWindowModelSelection(n, targetId, { effort: nextEffort });
    });
  };
  const currentStoredLocalDir = focusedLiveTask
    ? focusedLiveTask.localDir
    : s.draftLocalDir;
  const effectiveLocalDir =
    currentStoredLocalDir && allowedLocalDirs.includes(currentStoredLocalDir)
      ? currentStoredLocalDir
      : undefined;
  const selectWindowLocalDir = (nextDir: string | null) => {
    const targetId = focusedLiveTask?.id;
    const prevSession = focusedLiveTask?.backendSession;
    if (targetId && prevSession && (focusedLiveTask?.localDir ?? null) !== nextDir) {
      void evictBackendSessions({
        pappId: targetId,
        sessionId: prevSession.sessionId,
        agentId: prevSession.agentId,
      });
    }
    update((n) => {
      setWindowLocalDir(n, targetId, nextDir);
    });
  };
  const resetFocusedTaskContext = () => {
    const target = focusedLiveTask;
    if (!target?.backendSession && !target?.contextUsage) return;
    const prev = target.backendSession;
    update((n) => {
      const cur = n.tasks.find((t) => t.id === target.id);
      if (cur) {
        delete cur.backendSession;
        delete cur.contextUsage;
      }
    });
    if (prev) {
      void evictBackendSessions({
        pappId: target.id,
        sessionId: prev.sessionId,
        agentId: prev.agentId,
      });
    }
  };
  const composer = () => (
    <Composer
      s={s}
      targetTaskId={isSplitOpen ? focusedLiveTask?.id : undefined}
      paAvatar={{ src: meAvatar.src, name: team.me.name }}
      paPaused={
        isPaPaused
          ? {
              name: team.me.name,
              onResume: () => void setProfilePaused(team.me.id, false),
            }
          : undefined
      }
      focusTargetLabel={
        isSplitOpen && focusedLiveTask
          ? (effectiveFocusedPane === "right"
              ? local("Right pane", "右侧窗格")
              : local("Left pane", "左侧窗格")) +
            " · " +
            displayName(focusedLiveTask)
          : undefined
      }
      readOnlyNotice={
        focusedPreviewCheckpoint && focusedLiveTask
          ? (() => {
              const snapLabel = enableSnapshots
                ? getCheckpointSnapshotName(focusedPreviewCheckpoint)
                : undefined;
              return {
                label: snapLabel
                  ? enableFork
                    ? local(
                        `Viewing snapshot "${snapLabel}" (read-only). Back to latest or fork to edit.`,
                        `正在查看快照「${snapLabel}」（只读），请返回最新或分叉后修改。`,
                      )
                    : local(
                        `Viewing snapshot "${snapLabel}" (read-only). Back to latest to continue.`,
                        `正在查看快照「${snapLabel}」（只读），请返回最新继续。`,
                      )
                  : enableFork
                    ? local(
                        `Previewing historical turn (read-only). Back to latest or fork to edit.`,
                        `正在预览历史会话（只读），请返回最新或分叉后修改。`,
                      )
                    : local(
                        `Previewing historical turn (read-only). Back to latest to continue.`,
                        `正在预览历史会话（只读），请返回最新继续。`,
                      ),
                onBackToLatest: () => {
                  if (effectiveFocusedPane === "right" && rightLiveTask) {
                    setSplitRight({ kind: "task", taskId: rightLiveTask.id });
                  } else {
                    setLeftPreview(null);
                  }
                },
                ...(enableFork
                  ? {
                      onForkToEdit: () =>
                        handleForkTask(focusedLiveTask.id, {
                          checkpointId: focusedPreviewCheckpoint.id,
                          openInSplit: effectiveFocusedPane === "right",
                        }),
                    }
                  : {}),
              };
            })()
          : undefined
      }
      q={{
        ...queue,
        submit: (text, source, ...rest) => {
          const target =
            hasMultiPa && advisor
              ? advisor.parseProposal(text, team.directory.profiles)
              : undefined;
          if (target) {
            propose({ ...target, source, original: text });
            show("team");
            return;
          }
          queue.submit(text, source, ...rest);
        },
      }}
      mode={mode}
      agentPicker={
        agentPool && agentPool.agents.length > 0
          ? {
              candidates: windowAgentState.candidates,
              selectedAgentId: windowAgentState.effectiveAgentId,
              selectedAgent: windowAgentState.effectiveAgent,
              selectedModelId: currentWindowModelId,
              selectedEffort: currentWindowEffort,
              catalogRefreshKey: statusTick,
              disabled: busy,
              onSelectAgent: selectWindowAgent,
              onSelectModel: selectWindowModel,
              onSelectEffort: selectWindowEffort,
              onManageAgents: () => openSettings("agents"),
              onOpenUsage: () => openSettings("usage"),
            }
          : undefined
      }
      showContextUsage={showContextUsage}
      onResetContext={resetFocusedTaskContext}
      folderPicker={{
        allowedDirs: allowedLocalDirs,
        selectedDir: effectiveLocalDir,
        disabled: busy,
        onSelectDir: selectWindowLocalDir,
        onManageFolders: () => openSettings("general"),
      }}
    />
  );

  const newLabel = local("New", "新建");
  const history = local("History", "历史记录");
  const opened = s.tasks.filter((t) => !t.archived);
  const sidebarTasks = s.tasks.filter((t) => !t.archived || Boolean(t.pin));
  const ordered = [...sidebarTasks].sort((a, b) => {
    const aPin = Boolean(a.pin);
    const bPin = Boolean(b.pin);
    if (aPin !== bPin) return aPin ? -1 : 1;
    if (aPin && bPin) {
      return (
        (b.pin?.pinnedAt ?? b.position ?? 0) -
        (a.pin?.pinnedAt ?? a.position ?? 0)
      );
    }
    return (b.position ?? 0) - (a.position ?? 0);
  });
  const archived = historyOf(s);
  const pins = s.tasks.filter((t) => t.pin);
  const hasRefreshablePins = pins.some(isRefreshablePin);
  const scenes = hasSoul ? s.personal.scenes.filter((x) => x.pinned) : [];
  const railProfiles = hasMultiPa ? team.directory.profiles : [team.me];
  const meHasPendingQuestions = opened.some(hasPendingPaQuestions);
  const pendingQLabel = local("Pending question", "有待确认问题");
  const pendingApprovalLabel = local("Needs approval", "待确认");
  const paHasPendingQuestions = (paId: string) =>
    paId === team.me.id ? meHasPendingQuestions : otherPaHasPendingQuestions(paId);
  const meIndex = Math.max(
    0,
    team.directory.profiles.findIndex((p) => p.id === team.me.id),
  );
  const meAvatar = resolveProfileAvatar(team.me, meIndex);
  const canSwitchPa = saved && !review && !queue.revision;
  const focus = () =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>("[data-pa]")?.focus(),
    );
  const focusedRouteCaps =
    effectiveFocusedPane === "right" ? paneRouteCaps.right : paneRouteCaps.left;
  const handleFocusedPaneBack = () => {
    paneRouteHandlesRef.current[effectiveFocusedPane]?.goBack();
  };
  const handleFocusedPaneForward = () => {
    paneRouteHandlesRef.current[effectiveFocusedPane]?.goForward();
  };
  const palette = local("Command palette", "命令面板");
  const help = local("Keyboard shortcuts", "快捷键");
  const pinnedScene = scenes.find((x) => x.original === task?.id);
  const pinLabel =
    task?.pin || pinnedScene
      ? local("Unpin", "取消置顶")
      : local("Pin", "置顶");
  const settings = local("Settings", "设置");
  const closeTask = local("Close to history", "关闭并归档");

  const openAction = (
    id: Exclude<Overlay, null>,
    label: string,
    extra?: Partial<Action>,
  ): Action => ({ id, label, run: () => show(id), ...extra });
  const actions: Action[] = [
    { id: "palette", label: palette, key: "K", run: () => show("commands") },
    {
      id: "new",
      key: "N",
      label: newLabel,
      run: () => {
        update(openHome);
        close();
        focus();
      },
    },
    { id: "focus", label: local("Focus input", "聚焦输入框"), key: "/", run: focus },
    {
      id: "previous",
      label: local("Previous screen", "上一个界面"),
      key: "[",
      showWhenDisabled: true,
      run: handleFocusedPaneBack,
      disabled: !focusedRouteCaps.canGoBack,
    },
    {
      id: "next",
      label: local("Next screen", "下一个界面"),
      key: "]",
      showWhenDisabled: true,
      run: handleFocusedPaneForward,
      disabled: !focusedRouteCaps.canGoForward,
    },
    {
      id: "pin",
      label: pinLabel,
      key: "P",
      disabled: !task,
      run: () => {
        if (!task) return;
        if (task.pin || pinnedScene) {
          update((n) => {
            if (task.pin) delete active(n).pin;
            else if (pinnedScene)
              n.personal.scenes.find((x) => x.id === pinnedScene.id)!.pinned = false;
          });
        } else if (task.kind === "mini" && task.mcpConnector) {
          setModalTaskId(task.id);
          show("pin");
        } else {
          update((n) => {
            const cur = active(n);
            if (!cur) return;
            cur.pin = { ...defaultPin(cur), pinnedAt: Date.now() };
          });
        }
      },
    },
    {
      id: "sidebar",
      label: local("Toggle sidebar", "切换侧栏"),
      key: "B",
      run: () =>
        matchMedia("(max-width:1030px)").matches ? show("sidebar") : collapse(!closed),
    },
    {
      id: "restore",
      label: local("Reopen last closed", "恢复最近关闭"),
      key: "R",
      disabled: !archived.length,
      run: () => go(archived[0].id),
    },
    {
      id: "rename",
      label: local("Rename", "重命名"),
      disabled: !task,
      run: () => {
        setRenameInitial(displayName(task));
        show("rename");
      },
    },
    {
      id: "deletePApp",
      label: local("Delete", "删除"),
      disabled: !task,
      run: () => {
        if (task) requestDeletePApp(task);
      },
    },
    {
      id: "bookmarks",
      label: getHistoryEntryLabel(enableSnapshots),
      disabled: !task,
      run: () => show("bookmarks"),
    },
    ...(enableFork
      ? [
          {
            id: "fork",
            label: local("Fork", "分叉"),
            disabled: !task,
            run: () =>
              task &&
              handleForkTask(task.id, {
                checkpointId: activeLeftCheckpoint?.id,
              }),
          },
          {
            id: "forkSplit",
            label: local("Fork in split view", "分叉并在分屏中打开"),
            disabled: !task,
            run: () =>
              task &&
              handleForkTask(task.id, {
                checkpointId: activeLeftCheckpoint?.id,
                openInSplit: true,
              }),
          },
        ]
      : []),
    {
      id: "routine",
      label: local("Auto-update…", "自动更新…"),
      disabled: !task,
      run: () => {
        if (!task) return;
        setModalTaskId(task.id);
        show("routine");
      },
    },
    {
      id: "share",
      label: local("Share", "分享"),
      disabled: !leftRenderedTask,
      run: () => {
        if (leftRenderedTask) {
          openShareExport(
            leftRenderedTask,
            enableSnapshots && activeLeftCheckpoint
              ? getCheckpointSnapshotName(activeLeftCheckpoint)
              : undefined,
          );
        }
      },
    },
    ...(isSplitOpen
      ? [
          {
            id: "closeSplit",
            label: local("Close split view", "关闭左右分屏"),
            run: handleCloseSplit,
          },
        ]
      : []),
    ...(hasMultiPa
      ? [
          {
            id: "paCreate",
            label: local("New assistant", "新建助手"),
            run: () => show("paCreate"),
          },
          {
            id: "paEdit",
            label: local("Edit current assistant", "编辑当前助手"),
            run: () => show("paEdit"),
          },
          {
            id: "team",
            label: local("Assistant collaboration", "助手协作"),
            run: openTeam,
          },
        ]
      : [
          {
            id: "paEdit",
            label: local("Edit current assistant", "编辑当前助手"),
            run: () => show("paEdit"),
          },
        ]),
    openAction("history", history),
    {
      id: "settings",
      label: settings,
      key: ",",
      run: () => openSettings("general"),
    },
    {
      id: "agents",
      label: local("Manage AI assistants", "管理 AI 助手"),
      run: () => openSettings("agents"),
    },
    {
      id: "usage",
      label: local("Usage & quotas", "用量与额度"),
      run: () => openSettings("usage"),
    },
    ...(hasSoul
      ? [openAction("personal", tr("个人智能")), openAction("library", tr("场景库"))]
      : []),
    ...(hasHarness
      ? [openAction("harness", local("Adaptive layout rules", "界面自演化规则"))]
      : []),
    {
      id: "services",
      label: local("Service Market", "服务市场"),
      run: () => show("serviceStore"),
    },
    ...(testDemoUi ? [openAction("about", tr("模型设置"), { disabled: busy })] : []),
    openAction("showcase", local("Explore examples", "看看示例")),
    openAction("goal", local("Examples & services", "示例与服务")),
    openAction("help", help, { key: "?" }),
    ...s.tasks
      .filter((t) => t.pin || !t.archived)
      .map((t) => ({
        id: t.id,
        label: displayName(t),
        group: t.pin ? local("Pinned", "已置顶") : local("Items", "记录"),
        run: () => go(t.id),
      })),
    ...scenes.map((x) => ({
      id: x.id,
      label: x.name,
      group: local("Pinned", "已置顶"),
      disabled: !s.tasks.some((t) => t.id === x.original),
      run: () => go(x.original),
    })),
    ...(enableSnapshots
      ? s.tasks.flatMap((t) =>
          getTaskSnapshots(t).map((cp) => ({
            id: `bookmark:${t.id}:${cp.id}`,
            label: `${getCheckpointSnapshotName(cp) ?? cp.summary} · ${displayName(t)}`,
            group: local("Snapshots", "快照"),
            run: () => handleOpenBookmark(t.id, cp.id),
          })),
        )
      : []),
  ];
  const registry = new Map(actions.map((a) => [a.id, a]));
  goRef.current = go;
  const desktopActionRef = useRef<(action: string) => void>(() => {});
  desktopActionRef.current = (action: string) => {
    if (action === "new-papp") {
      registry.get("new")?.run();
    } else if (action === "open-mobile-companion") {
      openSettings("mobile");
    } else if (action === "go-back") {
      handleFocusedPaneBack();
    } else if (action === "go-forward") {
      handleFocusedPaneForward();
    }
  };
  useEffect(() => {
    const onDesktopAction = (ev: Event) => {
      const action = (ev as CustomEvent<{ action?: string }>).detail?.action;
      if (typeof action === "string") desktopActionRef.current(action);
    };
    window.addEventListener("unapp:desktop-action", onDesktopAction);
    return () => window.removeEventListener("unapp:desktop-action", onDesktopAction);
  }, []);
  const command = (id: string) => registry.get(id)!;
  const bind = (id: string) => {
    const a = command(id);
    return {
      onClick: a.run,
      disabled: !!a.disabled,
      title: a.label + (a.key ? " · " + hint(a.key) : ""),
    };
  };

  function row(t: Task, isPin = Boolean(t.pin)) {
    const Icon =
      t.kind === "canvas"
        ? Sparkles
        : t.kind === "mini"
          ? PanelsTopLeft
        : t.kind === "flow"
          ? Route
          : t.kind === "discover"
            ? shortcuts[t.view]
            : t.kind === "plan"
              ? CalendarClock
              : ClipboardList;
    const unread = isPin ? pinUnread[t.id] : undefined;
    const lastRefreshed = isPin ? (unread?.lastRefreshedAt ?? t.pin?.refresh?.lastRefreshedAt) : undefined;
    const rowTitle = lastRefreshed
      ? `${displayName(t)} · ${local("Last refreshed", "最近刷新")}: ${new Date(lastRefreshed).toLocaleTimeString()}`
      : displayName(t);
    const isRowRunning =
      queue.isTaskRunning(t.id) || Boolean(backgroundRunningByTask[t.id]);
    const isRowBuilding = Boolean(
      t.building?.status === "building" && isRowRunning,
    );
    const hasPendingApproval = Boolean(pendingApprovalsByTask[t.id] > 0);
    const hasPendingQ = !isRowRunning && !hasPendingApproval && hasPendingPaQuestions(t);
    const rowRun = taskRunsByTask[t.id];
    const rowCuSession = activeCuSessions.find((cs) => cs.taskId === t.id);
    const rowLiveSteps = queue.getActivityStepsFor(t.id);
    const rowSteps =
      rowLiveSteps.length > 0
        ? rowLiveSteps
        : (rowRun?.activitySteps ?? []);
    const rowLiveCu =
      queue.getComputerUseLiveFor(t.id) ??
      rowRun?.computerUseSnapshot ??
      null;
    const rowStartedAt =
      queue.getRunStartedAtFor(t.id) ??
      t.building?.startedAt ??
      (rowRun?.createdAt ? Date.parse(rowRun.createdAt) : undefined);
    const rowMicroStatus = deriveSidebarTaskMicroStatus({
      lang: getLanguage() === "zh" ? "zh" : "en",
      isRunning: isRowRunning,
      pendingApprovalCount: pendingApprovalsByTask[t.id] ?? 0,
      runStatus: rowRun?.status,
      activitySteps: rowSteps,
      computerUse: rowLiveCu,
      cuSession: rowCuSession ?? null,
      streamProgress: queue.getStreamProgressFor(t.id),
      startedAt: rowStartedAt,
      now: sidebarNow,
    });
    const hasRoutineUnread = Boolean(t.routine?.unreadUpdate);
    const routineDigestText = hasRoutineUnread
      ? t.routine?.lastChangeDigest?.trim()
        ? local(
            `Updated · ${t.routine.lastChangeDigest.trim()}`,
            `刚刚更新 · ${t.routine.lastChangeDigest.trim()}`,
          )
        : local("Just updated", "刚刚更新")
      : undefined;
    const mainButton = (
      <button
        key={t.archived && !isPin ? t.id : undefined}
        title={rowTitle}
        data-current={s.active === t.id}
        data-pinned-item={isPin ? t.id : undefined}
        data-papp-running={isRowRunning ? "true" : undefined}
        data-papp-building={isRowBuilding ? "true" : undefined}
        data-task-waiting-approval={hasPendingApproval ? "true" : undefined}
        data-routine-has-unread={hasRoutineUnread ? "true" : undefined}
        onClick={t.archived && !t.pin ? () => go(t.id) : command(t.id).run}
      >
        {isRowRunning ? <LoaderCircle className="spin" /> : <Icon />}
        {rowMicroStatus ? (
          <span className="sidebarRowLabelCol">
            <span className="sidebarRowTitle">{displayName(t)}</span>
            <span
              className={`sidebarTaskProgress tone-${rowMicroStatus.tone}`}
              data-sidebar-task-progress={t.id}
              data-sidebar-progress-tone={rowMicroStatus.tone}
            >
              {rowMicroStatus.text}
            </span>
          </span>
        ) : routineDigestText ? (
          <span className="sidebarRowLabelCol">
            <span className="sidebarRowTitle">{displayName(t)}</span>
            <span
              className="sidebarRoutineDigest"
              data-routine-digest={t.id}
            >
              {routineDigestText}
            </span>
          </span>
        ) : (
          <span>{displayName(t)}</span>
        )}
        {hasRoutineUnread && (
          <span
            className="routineUnreadDot"
            data-routine-unread={t.id}
            role="status"
            aria-label={routineDigestText}
            title={routineDigestText}
          />
        )}
        {isPin && (
          <Pin
            size={12}
            className="sidebarPinIcon"
            data-pinned-badge={t.id}
            aria-label={local("Pinned", "已置顶")}
          />
        )}
        {hasPendingApproval && (
          <span
            className="paApprovalDot"
            data-task-approval-dot={t.id}
            role="status"
            aria-label={pendingApprovalLabel}
            title={pendingApprovalLabel}
          />
        )}
        {hasPendingQ && (
          <span
            className="paQuestionDot"
            data-pa-question-dot={t.id}
            role="status"
            aria-label={pendingQLabel}
            title={pendingQLabel}
          />
        )}
        {isPin && unread?.changed && s.active !== t.id && (
          <b
            className="pinBadge"
            data-pin-unread={t.id}
            title={
              local("Updated at ", "最近刷新：") +
              new Date(unread.lastRefreshedAt).toLocaleTimeString()
            }
          >
            {unread.count > 0 ? `+${unread.count}` : "•"}
          </b>
        )}
        {t.kind === "plan" && t.status === "draft" && <i title={tr("待确认")} />}
      </button>
    );
    if (t.archived && !isPin) return mainButton;
    const isMenuOpen = pappMenu?.taskId === t.id;
    return (
      <div
        key={t.id}
        className={
          "sidebarRow" +
          (isPin ? " pinned" : "") +
          (isMenuOpen ? " menuOpen" : "")
        }
        data-sidebar-row={t.id}
        data-sidebar-pinned={isPin ? "true" : "false"}
        onContextMenu={(e) => {
          e.preventDefault();
          setPaMenu(null);
          setPappMenu({
            taskId: t.id,
            anchor: { kind: "point", x: e.clientX, y: e.clientY },
          });
        }}
      >
        {mainButton}
        <div className="sidebarRowActions">
          <button
            type="button"
            className="sidebarRowMore"
            data-papp-menu-trigger={t.id}
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            aria-label={local("More actions", "更多操作") + " · " + displayName(t)}
            onClick={(e) => {
              e.stopPropagation();
              setPaMenu(null);
              const rect = e.currentTarget.getBoundingClientRect();
              setPappMenu((cur) =>
                cur?.taskId === t.id
                  ? null
                  : {
                      taskId: t.id,
                      anchor: {
                        kind: "rect",
                        top: rect.top,
                        bottom: rect.bottom,
                        left: rect.left,
                        right: rect.right,
                        width: rect.width,
                      },
                    },
              );
            }}
          >
            <Ellipsis size={14} />
          </button>
        </div>
      </div>
    );
  }

  const renderSidebar = (inDrawer = false) => (
    <nav>
      {inDrawer && (
        <div className="paRailMobile" data-pa-rail-mobile="">
          <div className="paRailMobileList">
            {railProfiles.map((p, idx) => {
              const av = resolveProfileAvatar(p, idx);
              const isMe = p.id === team.me.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={
                    "paRailBtn" +
                    (isMe ? " active" : "") +
                    (p.paused ? " paused" : "")
                  }
                  data-pa-rail-item={p.id}
                  data-pa-active={String(isMe)}
                  data-pa-paused={p.paused ? "true" : undefined}
                  aria-current={isMe ? "page" : undefined}
                  aria-label={
                    p.paused ? `${p.name} (${local("Paused", "已暂停")})` : p.name
                  }
                  title={
                    p.paused ? `${p.name} · ${local("Paused", "已暂停")}` : p.name
                  }
                  disabled={!isMe && !canSwitchPa}
                  onClick={() => {
                    if (!isMe && canSwitchPa) switchTo(p.id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setPappMenu(null);
                    setPaMenu({
                      paId: p.id,
                      anchor: { kind: "point", x: e.clientX, y: e.clientY },
                    });
                  }}
                >
                  <img
                    className="paRailAvatar"
                    src={av.src}
                    alt={p.name}
                    width={32}
                    height={32}
                  />
                  {!p.paused && paHasPendingQuestions(p.id) && (
                    <span
                      className="paRailQuestionDot"
                      data-pa-rail-question-dot={p.id}
                      aria-label={pendingQLabel}
                      title={pendingQLabel}
                    />
                  )}
                  {p.paused && (
                    <span className="paRailPausedBadge" aria-hidden="true">
                      <Pause size={8} fill="currentColor" />
                    </span>
                  )}
                </button>
              );
            })}
            {hasMultiPa && (
              <button
                type="button"
                className="paRailAdd"
                data-pa-rail-add=""
                aria-label={local("New assistant", "新建助手")}
                title={local("New assistant", "新建助手")}
                onClick={() => show("paCreate")}
              >
                <Plus size={16} />
              </button>
            )}
          </div>
          <div className="paRailMobileActions">
            <button
              type="button"
              className="paRailService"
              data-services-trigger-mobile=""
              aria-label={local("Service Market", "服务市场")}
              title={local("Service Market", "服务市场")}
              onClick={() => show("serviceStore")}
            >
              <Store size={17} />
            </button>
            <button
              type="button"
              className="paRailUsage"
              data-pa-rail-usage-mobile=""
              aria-label={local("Usage", "用量")}
              title={local("Usage & quotas", "用量与额度")}
              onClick={() => openSettings("usage")}
            >
              <BarChart3 size={17} />
            </button>
            <button
              type="button"
              className="paRailSettings"
              data-settings-trigger-mobile=""
              aria-label={settings}
              title={settings}
              onClick={() => openSettings("general")}
            >
              <Settings size={17} />
            </button>
          </div>
        </div>
      )}
      <div className="paSidebarHead">
        <button
          type="button"
          className="paIdentityBtn"
          data-pa-edit-trigger=""
          title={local("Edit assistant", "编辑当前助手") + " · " + team.me.role}
          aria-label={team.me.name}
          onClick={() => {
            setEditingPaId(team.me.id);
            show("paEdit");
          }}
        >
          <span className="paSidebarName">{team.me.name}</span>
          {team.me.paused && (
            <span className="paSidebarPausedPill" data-pa-sidebar-paused="">
              {local("Paused", "已暂停")}
            </span>
          )}
          {hasMultiPa && team.attention > 0 && (
            <b className="paAttentionBadge">{team.attention}</b>
          )}
        </button>
        {!inDrawer && (
          <IconButton
            className="paCollapseBtn"
            data-sidebar-collapse=""
            label={tr("收起侧栏")}
            onClick={() => collapse(true)}
          >
            <PanelLeft size={17} />
          </IconButton>
        )}
      </div>
      <button className="new" data-new-view="" {...bind("new")}>
        <Plus />
        {newLabel}
      </button>
      <button className="findCmd" {...bind("palette")} aria-label={palette}>
        <Search />
        {local("Search", "搜索")}
        <kbd>{hint("K")}</kbd>
      </button>
      <div className="recents" data-sidebar-list="">
        {hasRefreshablePins && (
          <div className="sidebarListTools">
            <button
              type="button"
              disabled={refreshingPins || isPaPaused}
              data-pinned-refresh-all=""
              aria-label={local("Refresh pinned items", "刷新已置顶项")}
              title={local("Refresh pinned items", "刷新已置顶项")}
              onClick={() => void handleRefreshAllPinned()}
            >
              <RefreshCw className={refreshingPins ? "spin" : ""} size={13} />
              <span>{local("Refresh", "刷新")}</span>
            </button>
          </div>
        )}
        {ordered.map((t) => row(t, Boolean(t.pin)))}
        {scenes.map((x) => (
          <button key={x.id} {...bind(x.id)}>
            <Library />
            <span>{x.name}</span>
          </button>
        ))}
        {!ordered.length && !scenes.length && (
          <small className="sidebarEmptyHint" data-sidebar-empty="">
            {local("No tasks yet", "暂无记录")}
          </small>
        )}
      </div>
    </nav>
  );

  const streamUpdate: Update = (fn) =>
    queue.editStreaming((draftMini) => {
      const tempWorkspace: Workspace = {
        ...structuredClone(s),
        active: draftMini.id,
        tasks: [draftMini],
      };
      fn(tempWorkspace);
      const updated = tempWorkspace.tasks[0];
      if (updated?.kind === "mini") Object.assign(draftMini, updated);
    });

  const renderSurfaceBody = (
    surfaceTask: Task,
    surfaceUpdate: Update,
    panePrefix: string,
    paneScrollerRef: React.RefObject<HTMLDivElement | null>,
    isPaneStreaming: boolean,
  ) => {
    const registerPaneRoute = panePrefix.startsWith("right")
      ? registerRightRouteController
      : registerLeftRouteController;
    const surfaceRunningJob = queue.getRunningFor(surfaceTask.id);
    const surfaceStreaming = queue.getStreamingFor(surfaceTask.id);
    const surfaceServerRun = taskRunsByTask[surfaceTask.id];
    const surfaceLiveSteps = queue.getActivityStepsFor(surfaceTask.id);
    const effectiveActivitySteps =
      surfaceLiveSteps.length > 0
        ? surfaceLiveSteps
        : (surfaceServerRun?.activitySteps ?? []);
    const matchedCuSession = activeCuSessions.find(
      (cs) => cs.taskId === surfaceTask.id,
    );
    const effectiveCuSnapshot: ComputerUseLiveSnapshot | null =
      queue.getComputerUseLiveFor(surfaceTask.id) ??
      surfaceServerRun?.computerUseSnapshot ??
      (matchedCuSession
        ? {
            sessionId: matchedCuSession.sessionId,
            taskId: matchedCuSession.taskId,
            appName: matchedCuSession.appName,
            ...(matchedCuSession.windowTitle
              ? { windowTitle: matchedCuSession.windowTitle }
              : {}),
            ...(matchedCuSession.windowBounds
              ? { windowBounds: matchedCuSession.windowBounds }
              : {}),
            status: matchedCuSession.status,
            ...(matchedCuSession.frameUrl
              ? { frameUrl: matchedCuSession.frameUrl }
              : {}),
            ...(matchedCuSession.frameWidth
              ? { frameWidth: matchedCuSession.frameWidth }
              : {}),
            ...(matchedCuSession.frameHeight
              ? { frameHeight: matchedCuSession.frameHeight }
              : {}),
            ...(matchedCuSession.targetElement
              ? { targetElement: matchedCuSession.targetElement }
              : {}),
            ...(matchedCuSession.verification
              ? { verification: matchedCuSession.verification }
              : {}),
            recentActions: matchedCuSession.recentActions ?? [],
            ...(matchedCuSession.pendingProposalId
              ? { pendingProposalId: matchedCuSession.pendingProposalId }
              : {}),
          }
        : null);
    const effectivePendingProposal =
      queue.getLiveProposalFor(surfaceTask.id) ??
      pendingProposalListByTask[surfaceTask.id]?.[0] ??
      surfaceServerRun?.pendingProposals?.[0];
    const effectiveStartedAt =
      queue.getRunStartedAtFor(surfaceTask.id) ??
      surfaceTask.building?.startedAt ??
      (surfaceServerRun?.createdAt
        ? Date.parse(surfaceServerRun.createdAt)
        : undefined);

    const activeRunPrompt =
      surfaceRunningJob?.text ?? surfaceTask.building?.prompt;
    const latestTurnPrompt =
      surfaceTask.turns?.at(-1)?.user ?? surfaceTask.building?.prompt;
    const baseTask =
      (isPaneStreaming ? s.tasks.find((t) => t.id === surfaceTask.id) : undefined) ??
      surfaceTask;
    const hasCommittedCanvas =
      baseTask.kind === "canvas" &&
      Boolean(baseTask.openuiProgram?.trim() || baseTask.markdown?.trim());
    const liveStreamingCanvas =
      isPaneStreaming && surfaceStreaming?.task.kind === "canvas"
        ? surfaceStreaming.task
        : null;
    const activeCanvasMode =
      (isPaneStreaming ? surfaceStreaming?.canvasMode : undefined) ??
      queue.getCanvasModeFor(surfaceTask.id);
    const isRedrawStreaming = Boolean(
      hasCommittedCanvas &&
        (surfaceRunningJob || liveStreamingCanvas) &&
        activeCanvasMode === "redraw",
    );
    const hasFreshRedrawContent = Boolean(
      liveStreamingCanvas &&
        (liveStreamingCanvas.mode === "openui"
          ? liveStreamingCanvas.openuiProgram?.trim()
          : liveStreamingCanvas.markdown?.trim()),
    );
    const isInitialBuildingStage =
      Boolean(surfaceTask.building) &&
      !hasCommittedCanvas &&
      !liveStreamingCanvas;

    if (isInitialBuildingStage || (isRedrawStreaming && !hasFreshRedrawContent)) {
      return (
        <Lazy>
          <div
            className="canvasSurfaceHost"
            data-canvas-evolution-mode={isRedrawStreaming ? "redraw" : undefined}
            data-canvas-redraw-clearing={isRedrawStreaming ? "true" : undefined}
          >
            <LiveExecutionStage
              task={surfaceTask}
              building={surfaceTask.building}
              liveStages={queue.buildingStages[surfaceTask.id]}
              activitySteps={effectiveActivitySteps}
              computerUseSnapshot={effectiveCuSnapshot}
              pendingProposal={effectivePendingProposal}
              startedAt={effectiveStartedAt}
              activePrompt={activeRunPrompt}
              isFollowUp={isRedrawStreaming}
              isActivelyRunning={Boolean(surfaceRunningJob || isRedrawStreaming)}
              isQueued={queue.isTaskRunning(surfaceTask.id)}
              onStop={
                surfaceRunningJob ? () => queue.stop(surfaceTask.id) : undefined
              }
              onRetry={() => queue.retryBuildingTask(surfaceTask.id)}
              onDelete={() => requestDeletePApp(surfaceTask)}
              onTaskRunsUpdated={refreshTaskRunBadges}
            />
          </div>
        </Lazy>
      );
    }

    if (surfaceTask.kind === "canvas" || liveStreamingCanvas) {
      const committedCanvas =
        baseTask.kind === "canvas" ? baseTask : undefined;
      const effectiveMode = liveStreamingCanvas
        ? liveStreamingCanvas.mode
        : committedCanvas!.mode;
      const effectiveProgram = liveStreamingCanvas
        ? isRedrawStreaming
          ? liveStreamingCanvas.openuiProgram
          : liveStreamingCanvas.openuiProgram || committedCanvas?.openuiProgram
        : committedCanvas?.openuiProgram;
      const effectiveMarkdown = liveStreamingCanvas
        ? isRedrawStreaming
          ? liveStreamingCanvas.markdown
          : liveStreamingCanvas.mode === "openui"
            ? liveStreamingCanvas.markdown
            : liveStreamingCanvas.markdown || committedCanvas?.markdown
        : committedCanvas?.markdown;
      const effectiveTitle = liveStreamingCanvas
        ? liveStreamingCanvas.title ||
          (isRedrawStreaming ? activeRunPrompt?.slice(0, 48) : committedCanvas?.title)
        : committedCanvas?.title;
      const effectiveState = isRedrawStreaming
        ? undefined
        : liveStreamingCanvas
          ? (liveStreamingCanvas.openuiState ?? committedCanvas?.openuiState)
          : committedCanvas?.openuiState;
      const isFollowUpRunning = Boolean(
        hasCommittedCanvas && (surfaceRunningJob || liveStreamingCanvas),
      );
      const redrawEpoch = queue.getRedrawEpochFor(surfaceTask.id);
      const showCompactLiveStage =
        Boolean(surfaceRunningJob) ||
        Boolean(
          liveStreamingCanvas &&
            (effectiveActivitySteps.length > 0 ||
              Boolean(effectiveCuSnapshot) ||
              Boolean(effectivePendingProposal)),
        );

      const canvasHasOwnCuUi =
        effectiveMode === "openui" &&
        Boolean(
          effectiveProgram?.includes("ComputerUseViewport") ||
            effectiveProgram?.includes("ActionConfirmCard"),
        );
      const barLiveCu =
        !canvasHasOwnCuUi &&
        effectiveCuSnapshot &&
        effectiveCuSnapshot.status !== "completed" &&
        effectiveCuSnapshot.status !== "stopped"
          ? effectiveCuSnapshot
          : null;
      const barProposal = !canvasHasOwnCuUi
        ? effectivePendingProposal
        : undefined;
      const showTraceBar =
        !showCompactLiveStage &&
        Boolean(committedCanvas?.executionTrace || barLiveCu || barProposal);
      const isFollowUpTurn = (surfaceTask.turns?.length ?? 0) > 1;

      const topStageBanner = showCompactLiveStage ? (
        <LiveExecutionStage
          task={surfaceTask}
          building={surfaceTask.building}
          liveStages={queue.buildingStages[surfaceTask.id]}
          activitySteps={effectiveActivitySteps}
          computerUseSnapshot={effectiveCuSnapshot}
          pendingProposal={effectivePendingProposal}
          startedAt={effectiveStartedAt}
          activePrompt={activeRunPrompt}
          isFollowUp={hasCommittedCanvas}
          isActivelyRunning={true}
          isQueued={false}
          compact={true}
          onStop={
            surfaceRunningJob ? () => queue.stop(surfaceTask.id) : undefined
          }
          onTaskRunsUpdated={refreshTaskRunBadges}
        />
      ) : showTraceBar ? (
        <ExecutionTraceBar
          trace={committedCanvas?.executionTrace}
          liveComputerUseSnapshot={barLiveCu}
          pendingProposal={barProposal}
          latestPrompt={latestTurnPrompt}
          displayedTitle={effectiveTitle}
          isFollowUp={isFollowUpTurn}
          onTaskRunsUpdated={refreshTaskRunBadges}
        />
      ) : latestTurnPrompt ? (
        <SentRequestDisclosure
          prompt={latestTurnPrompt}
          displayedTitle={effectiveTitle}
          isFollowUp={isFollowUpTurn}
          standalone={true}
          requireExpandable={true}
        />
      ) : null;

      return (
        <Lazy>
          <div
            className={
              "canvasSurfaceHost" + (isFollowUpRunning ? " is-updating" : "")
            }
            data-canvas-updating={isFollowUpRunning ? "true" : "false"}
            data-canvas-evolution-mode={
              isFollowUpRunning ? (activeCanvasMode ?? "patch") : undefined
            }
          >
            {topStageBanner}
            <OpenUICanvas
              key={`${panePrefix}${surfaceTask.id}:${redrawEpoch}`}
              taskId={surfaceTask.id}
              mode={effectiveMode}
              program={effectiveProgram}
              markdown={effectiveMarkdown}
              title={effectiveTitle}
              paNote={isRedrawStreaming ? undefined : committedCanvas?.paNote}
              localDir={surfaceTask.localDir || effectiveLocalDir}
              initialState={effectiveState}
              isStreaming={Boolean(liveStreamingCanvas)}
              onStateChange={(nextState) => {
                surfaceUpdate((draft) => {
                  const target = draft.tasks.find((x) => x.id === surfaceTask.id);
                  if (target?.kind === "canvas") {
                    target.openuiState = nextState;
                  }
                });
              }}
              onAskPa={
                panePrefix === "left:"
                  ? (prompt) => queue.submit(prompt, surfaceTask.id)
                  : undefined
              }
              onRegisterRouteController={registerPaneRoute}
              onTaskRunsUpdated={refreshTaskRunBadges}
              getScrollTop={() => paneScrollerRef.current?.scrollTop ?? 0}
              setScrollTop={(top) => {
                if (paneScrollerRef.current) paneScrollerRef.current.scrollTop = top;
              }}
            />
          </div>
        </Lazy>
      );
    }

    return surfaceTask.kind === "decision" ? (
      hasMultiPa ? (
        <Lazy>
          <DecisionBoard
            task={surfaceTask}
            update={surfaceUpdate}
            onSurfaceStateChange={
              panePrefix === "left:" ? queue.reportSurfaceState : undefined
            }
            onAskPa={
              panePrefix === "left:"
                ? (prompt) => queue.submit(prompt, surfaceTask.id)
                : undefined
            }
            onRegisterRouteController={registerPaneRoute}
            getScrollTop={() => paneScrollerRef.current?.scrollTop ?? 0}
            setScrollTop={(top) => {
              if (paneScrollerRef.current) paneScrollerRef.current.scrollTop = top;
            }}
          />
        </Lazy>
      ) : (
        <div className="empty">
          {local("Multi-PA extension is disabled.", "多 PA 扩展已关闭。")}
        </div>
      )
    ) : surfaceTask.kind === "plan" ? (
      <Lazy>
        <Schedule
          s={s}
          p={surfaceTask}
          update={surfaceUpdate}
          open={() => show("timeline")}
        />
      </Lazy>
    ) : surfaceTask.kind === "discover" ? (
      <Lazy>
        <Explorer
          key={panePrefix + surfaceTask.id + epoch}
          task={surfaceTask}
          update={surfaceUpdate}
          onRegisterRouteController={registerPaneRoute}
        />
      </Lazy>
    ) : surfaceTask.kind === "mini" ? (
      <Lazy>
        <Studio
          key={panePrefix + surfaceTask.id}
          task={surfaceTask}
          viewport={viewport}
          update={isPaneStreaming ? streamUpdate : surfaceUpdate}
          progressive={queue.progressiveId === surfaceTask.id}
          streaming={isPaneStreaming}
          streamOpCount={
            isPaneStreaming ? surfaceStreaming?.opCount : undefined
          }
          onStopStream={
            isPaneStreaming ? () => queue.stop(surfaceTask.id) : undefined
          }
          formDraft={panePrefix === "left:" ? queue.formDraft : undefined}
          onDraftFieldChange={
            panePrefix === "left:" ? queue.markDraftField : undefined
          }
          onClearFormDraft={
            panePrefix === "left:" ? queue.clearFormDraft : undefined
          }
          onSelectedChange={
            panePrefix === "left:" ? queue.markSelected : undefined
          }
          onSurfaceStateChange={
            panePrefix === "left:" ? queue.reportSurfaceState : undefined
          }
          onAskPa={
            panePrefix === "left:"
              ? (prompt) => queue.submit(prompt, surfaceTask.id)
              : undefined
          }
          workspaceTargets={workspaceJumpTargets}
          onOpenWorkspaceTask={handleOpenWorkspaceTask}
          getScrollTop={() => paneScrollerRef.current?.scrollTop ?? 0}
          setScrollTop={(top) => {
            if (paneScrollerRef.current) paneScrollerRef.current.scrollTop = top;
          }}
          windowAgentId={windowAgentState.effectiveAgentId}
          onRegisterRouteController={registerPaneRoute}
        />
      </Lazy>
    ) : surfaceTask.kind === "flow" ? (
      <Lazy>
        <FlowBoard
          key={panePrefix + surfaceTask.id}
          task={surfaceTask}
          update={surfaceUpdate}
        />
      </Lazy>
    ) : (
      <Lazy>
        <Checklist
          key={panePrefix + surfaceTask.id}
          list={surfaceTask}
          update={surfaceUpdate}
        />
      </Lazy>
    );
  };

  const otherSplitCandidates = opened.filter((x) => x.id !== task?.id);

  return (
    <div
      className={"shell" + (closed ? " collapsed" : "")}
      data-viewport={viewport}
      data-extensions={extensions.ids().join(",") || "none"}
      data-storage={storageState.mode}
      data-storage-version={String(storageState.version)}
      data-active-pa={team.me.id}
    >
      <Hotkeys
        actions={actions}
        blocked={!!overlay || !!review || !!deleteConfirm}
      />
      <div
        className="paRail"
        data-pa-rail=""
        role="navigation"
        aria-label={local("Assistants", "个人助手")}
      >
        <div className="paRailList">
          {railProfiles.map((p, idx) => {
            const av = resolveProfileAvatar(p, idx);
            const isMe = p.id === team.me.id;
            return (
              <button
                key={p.id}
                type="button"
                className={
                  "paRailBtn" +
                  (isMe ? " active" : "") +
                  (p.paused ? " paused" : "")
                }
                data-pa-rail-item={p.id}
                data-pa-active={String(isMe)}
                data-pa-paused={p.paused ? "true" : undefined}
                aria-current={isMe ? "page" : undefined}
                aria-label={
                  p.paused ? `${p.name} (${local("Paused", "已暂停")})` : p.name
                }
                title={
                  p.paused ? `${p.name} · ${local("Paused", "已暂停")}` : p.name
                }
                disabled={!isMe && !canSwitchPa}
                onClick={() => {
                  if (!isMe && canSwitchPa) switchTo(p.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setPappMenu(null);
                  setPaMenu({
                    paId: p.id,
                    anchor: { kind: "point", x: e.clientX, y: e.clientY },
                  });
                }}
              >
                <img
                  className="paRailAvatar"
                  src={av.src}
                  alt={p.name}
                  width={36}
                  height={36}
                />
                {!p.paused && paHasPendingQuestions(p.id) && (
                  <span
                    className="paRailQuestionDot"
                    data-pa-rail-question-dot={p.id}
                    aria-label={pendingQLabel}
                    title={pendingQLabel}
                  />
                )}
                {p.paused && (
                  <span className="paRailPausedBadge" aria-hidden="true">
                    <Pause size={9} fill="currentColor" />
                  </span>
                )}
              </button>
            );
          })}
          {hasMultiPa && (
            <button
              type="button"
              className="paRailAdd"
              data-pa-rail-add=""
              aria-label={local("New assistant", "新建助手")}
              title={local("New assistant", "新建助手")}
              onClick={() => show("paCreate")}
            >
              <Plus size={18} />
            </button>
          )}
        </div>
        <div className="paRailBottom">
          <button
            type="button"
            className={
              "paRailService" + (overlay === "serviceStore" ? " active" : "")
            }
            data-services-trigger=""
            aria-label={local("Service Market", "服务市场")}
            title={local("Service Market", "服务市场")}
            onClick={() => show("serviceStore")}
          >
            <Store size={18} />
          </button>
          <button
            type="button"
            className={
              "paRailUsage" +
              (overlay === "settings" && settingsTab === "usage" ? " active" : "")
            }
            data-pa-rail-usage=""
            aria-label={local("Usage", "用量")}
            title={local("Usage & quotas", "用量与额度")}
            onClick={() => openSettings("usage")}
          >
            <BarChart3 size={18} />
          </button>
          <button
            type="button"
            className="paRailSettings"
            data-settings-trigger=""
            aria-label={settings}
            title={settings + " · " + hint(",")}
            onClick={() => openSettings("general")}
          >
            <Settings size={18} />
          </button>
        </div>
      </div>
      <aside className="paSidebar" data-pa-sidebar="">
        {renderSidebar(false)}
      </aside>
      <main tabIndex={-1}>
        <button
          type="button"
          className={"floatingSidebarBtn" + (closed ? " alwaysShow" : "")}
          data-sidebar-expand=""
          aria-label={local("Expand sidebar", "展开侧栏")}
          title={local("Expand sidebar", "展开侧栏") + " · " + hint("B")}
          onClick={() =>
            matchMedia("(max-width:1030px)").matches
              ? show("sidebar")
              : collapse(false)
          }
        >
          <PanelLeft size={18} />
        </button>
        {!saved && (
          <div className="saveErrorToast" role="alert" data-save-error="">
            <TriangleAlert size={15} />
            <span>
              {storageNotice ||
                local("Changes not saved locally", "更改暂未保存到本机")}
            </span>
          </div>
        )}
        {shareNotice && (
          <div className="shareToast" role="status" data-share-toast="">
            <Share2 size={14} />
            <span>{shareNotice}</span>
          </div>
        )}
        {deletedUndo && (
          <div className="undoToast" role="status" data-undo-toast="">
            <span>
              {local(
                `Deleted "${deletedUndo.label}"`,
                `已删除「${deletedUndo.label}」`,
              )}
            </span>
            <button
              type="button"
              className="undoToastBtn"
              data-undo-delete-btn=""
              onClick={handleUndoDelete}
            >
              {local("Undo", "撤销")}
            </button>
          </div>
        )}
        <div className="columns">
          <section className="board" aria-label={tr("当前任务")}>
            {isSplitOpen && leftRenderedTask && rightRenderedTask && (
              <div className="splitMobileTabs" data-split-mobile-tabs="">
                <button
                  type="button"
                  data-split-mobile-tab="left"
                  aria-pressed={mobileSplitTab === "left"}
                  onClick={() => {
                    setMobileSplitTab("left");
                    setFocusedPane("left");
                  }}
                >
                  {local("Left", "左")} · {displayName(leftRenderedTask)}
                </button>
                <button
                  type="button"
                  data-split-mobile-tab="right"
                  aria-pressed={mobileSplitTab === "right"}
                  onClick={() => {
                    setMobileSplitTab("right");
                    setFocusedPane("right");
                  }}
                >
                  {local("Right", "右")} ·{" "}
                  {(enableSnapshots && rightCheckpoint
                    ? getCheckpointSnapshotName(rightCheckpoint)
                    : undefined) || displayName(rightRenderedTask)}
                </button>
                <button
                  type="button"
                  className="icon splitMobileClose"
                  aria-label={local("Close split view", "关闭分屏")}
                  onClick={handleCloseSplit}
                >
                  <X size={15} />
                </button>
              </div>
            )}
            <div
              ref={splitContainerRef}
              className={isSplitOpen ? "splitWorkspace" : "singleWorkspace"}
              data-split-view={isSplitOpen ? "true" : "false"}
              data-focused-pane={effectiveFocusedPane}
            >
              <div
                className={
                  "splitPane splitPaneLeft" +
                  (isSplitOpen && effectiveFocusedPane === "left"
                    ? " focused"
                    : "") +
                  (isSplitOpen && mobileSplitTab !== "left"
                    ? " mobileHidden"
                    : "")
                }
                data-split-pane="left"
                data-pane-focused={String(effectiveFocusedPane === "left")}
                style={
                  isSplitOpen
                    ? { flexBasis: `${(splitRatio * 100).toFixed(2)}%` }
                    : undefined
                }
                onMouseDown={() => {
                  if (isSplitOpen && focusedPane !== "left") {
                    setFocusedPane("left");
                  }
                }}
              >
                <div className="scroller" ref={scroller}>
                  {!leftRenderedTask ? (
                    <div className="home">
                      <img
                        className="homeAvatar"
                        width="56"
                        height="56"
                        src={meAvatar.src}
                        alt={team.me.name}
                      />
                      <h1>{local("What would you like to do?", "今天想做什么？")}</h1>
                      {composer()}
                      {(queue.early.active || queue.early.drafts.length > 0) && (
                        <Lazy>
                          <PreparePanel queue={queue} mode={mode} />
                        </Lazy>
                      )}
                      <div className="suggestions" data-welcome-starters="">
                        {(
                          [
                            [
                              local(
                                "Plan a Shanghai weekend trip with weather, map & guide",
                                "规划上海周末出行：天气、攻略与地图路线",
                              ),
                              MapPinned,
                            ],
                            [
                              local(
                                "Compare noise-cancelling headphones under 1500 CNY",
                                "对比 1500 元内降噪耳机，支持筛选与详情对比",
                              ),
                              ShoppingBag,
                            ],
                            [
                              local(
                                "Build an interactive project & schedule tracker",
                                "做一个交互式项目进度与日程看板",
                              ),
                              PanelsTopLeft,
                            ],
                          ] as const
                        ).map(([x, Icon]) => (
                          <button
                            key={x}
                            disabled={busy}
                            onClick={() => {
                              update((n) => {
                                n.goal = x;
                                n.question = "";
                              });
                              focus();
                            }}
                          >
                            <Icon />
                            {x}
                          </button>
                        ))}
                      </div>
                      <div className="welcomeExploreRow" data-welcome-explore-row="">
                        <button
                          type="button"
                          className="showcaseChip"
                          data-showcase-trigger=""
                          onClick={command("showcase").run}
                        >
                          <Sparkles size={15} />
                          <span>{local("Explore examples", "看看示例")}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      className={
                        leftRenderedTask.kind === "mini"
                          ? "inner studioInner"
                          : "inner"
                      }
                    >
                      {task && (
                        <Suspense fallback={<div className="surfaceActionStrip" />}>
                          <SurfaceActionMenu
                            isPinned={Boolean(task.pin || pinnedScene)}
                            pinLabel={pinLabel}
                            pinDisabled={command("pin").disabled}
                            onPin={command("pin").run}
                            hasRoutine={Boolean(task.routine?.enabled)}
                            onRoutine={() => {
                              setModalTaskId(task.id);
                              show("routine");
                            }}
                            bookmarkCount={taskSnapshots.length}
                            onBookmarks={() => {
                              setModalTaskId(task.id);
                              show("bookmarks");
                            }}
                            onTranscript={() => readConversation(task)}
                            onFork={() =>
                              handleForkTask(task.id, {
                                checkpointId: activeLeftCheckpoint?.id,
                              })
                            }
                            isSplitOpen={isSplitOpen}
                            onCloseSplit={handleCloseSplit}
                            onForkInSplit={() =>
                              handleForkTask(task.id, {
                                checkpointId: activeLeftCheckpoint?.id,
                                openInSplit: true,
                              })
                            }
                            taskBookmarks={taskSnapshots}
                            onCompareBookmark={(cpId) =>
                              handleOpenInSplit({
                                kind: "bookmark",
                                taskId: task.id,
                                checkpointId: cpId,
                              })
                            }
                            otherSplitCandidates={otherSplitCandidates.map((cand) => ({
                              id: cand.id,
                              title: displayName(cand),
                            }))}
                            onOpenTaskInSplit={(candId) =>
                              handleOpenInSplit({
                                kind: "task",
                                taskId: candId,
                              })
                            }
                            onShare={() =>
                              openShareExport(
                                leftRenderedTask,
                                enableSnapshots && activeLeftCheckpoint
                                  ? getCheckpointSnapshotName(activeLeftCheckpoint)
                                  : undefined,
                              )
                            }
                            renameLabel={command("rename").label}
                            renameDisabled={command("rename").disabled}
                            onRename={command("rename").run}
                            closeLabel={closeTask}
                            closeDisabled={!task}
                            onClose={() => update(archive)}
                            deleteDisabled={!task}
                            onDelete={() => {
                              if (task) requestDeletePApp(task);
                            }}
                            showTimeline={Boolean(plan)}
                            onTimeline={() => show("timeline")}
                            enableSnapshots={enableSnapshots}
                            enableFork={enableFork}
                          />
                        </Suspense>
                      )}
                      {(() => {
                        const activeRoutine =
                          "routine" in leftRenderedTask
                            ? leftRenderedTask.routine
                            : task?.routine;
                        if (!activeRoutine) return null;
                        return (
                          <div className="routineHeaderBar">
                            <button
                              type="button"
                              className={
                                "routineStatusPill" +
                                (activeRoutine.enabled ? "" : " paused")
                              }
                              data-testid="routine-status-pill"
                              data-routine-enabled={String(activeRoutine.enabled)}
                              title={
                                activeRoutine.lastChangeDigest ||
                                activeRoutine.condition ||
                                local("Configure auto-update", "设置自动更新")
                              }
                              onClick={() => {
                                if (!task) return;
                                setModalTaskId(task.id);
                                show("routine");
                              }}
                            >
                              {!activeRoutine.enabled ? (
                                <Pause size={12} />
                              ) : activeRoutine.condition ? (
                                <Eye size={12} />
                              ) : (
                                <RefreshCw size={12} />
                              )}
                              <span className="routineStatusPillText">
                                {formatRoutinePillLabel(
                                  activeRoutine,
                                  getLanguage() === "zh" ? "zh" : "en",
                                )}
                              </span>
                              {activeRoutine.condition &&
                                activeRoutine.enabled && (
                                  <span className="routineStatusPillHint">
                                    · {activeRoutine.condition}
                                  </span>
                                )}
                            </button>
                          </div>
                        );
                      })()}
                      {(task?.forkedFrom ||
                        (enableSnapshots &&
                          (activePaAutoSnapshot || taskSnapshots.length > 0)) ||
                        activeLeftCheckpoint ||
                        activeCrossAppReturn) && (
                        <Lazy>
                          <SurfaceBanners
                            task={task}
                            allTasks={s.tasks}
                            taskSnapshots={taskSnapshots}
                            activeLeftCheckpoint={activeLeftCheckpoint}
                            activePaAutoSnapshot={activePaAutoSnapshot}
                            activeCrossAppReturn={activeCrossAppReturn}
                            enableSnapshots={enableSnapshots}
                            enableFork={enableFork}
                            onGoTask={(id) => go(id)}
                            onSelectPreview={(cpId) =>
                              setLeftPreview(
                                cpId && task
                                  ? { taskId: task.id, checkpointId: cpId }
                                  : null,
                              )
                            }
                            onDismissPaAutoSnapshot={() => {
                              if (!task) return;
                              update((n) => {
                                const cur = n.tasks.find((x) => x.id === task.id);
                                if (cur) delete cur.lastPaAutoSnapshot;
                              });
                            }}
                            onOpenSnapshotModal={() => show("bookmarks")}
                            onForkSnapshot={(cpId) => {
                              if (task) handleForkTask(task.id, { checkpointId: cpId });
                            }}
                            onCompareSnapshotInSplit={(cpId) => {
                              if (!task) return;
                              setLeftPreview(null);
                              handleOpenInSplit({
                                kind: "bookmark",
                                taskId: task.id,
                                checkpointId: cpId,
                              });
                            }}
                            onCrossAppBack={handleCrossAppBack}
                          />
                        </Lazy>
                      )}
                      <ErrorBoundary
                        key={`surface:${leftRenderedTask.id}:${activeLeftCheckpoint?.id ?? "live"}`}
                        scope="surface"
                        onReset={() => setLeftPreview(null)}
                      >
                        {renderSurfaceBody(
                          leftRenderedTask,
                          makeTaskUpdate(
                            leftRenderedTask.id,
                            Boolean(activeLeftCheckpoint),
                          ),
                          activeLeftCheckpoint
                            ? `left-bm:${activeLeftCheckpoint.id}:`
                            : "left:",
                          scroller,
                          isStreamingSurface && !activeLeftCheckpoint,
                        )}
                      </ErrorBoundary>
                    </div>
                  )}
                </div>
                {task &&
                  leftRenderedTask &&
                  !task.building &&
                  ((task.turns?.length ?? 0) > 0 ||
                    (task.checkpoints?.length ?? 0) > 0 ||
                    Boolean(queue.getRunningFor(task.id))) && (
                    <Lazy>
                      <PAppTimelineRail
                        task={task}
                        pane="left"
                        inFlightTurn={(() => {
                          const runningJob = queue.getRunningFor(task.id);
                          return runningJob
                            ? { id: runningJob.id, prompt: runningJob.text }
                            : null;
                        })()}
                        activePreviewId={activeLeftCheckpoint?.id}
                        enableSnapshots={enableSnapshots}
                        enableFork={enableFork}
                        onSelectPreview={(cpId) =>
                          setLeftPreview(
                            cpId ? { taskId: task.id, checkpointId: cpId } : null,
                          )
                        }
                        onSaveSnapshot={(cpId, name) => {
                          update((n) => {
                            const cur = n.tasks.find((x) => x.id === task.id);
                            if (cur)
                              saveTaskSnapshot(cur, name, {
                                checkpointId: cpId,
                                source: "user",
                              });
                          });
                        }}
                        onRemoveSnapshot={(cpId) => {
                          if (
                            leftPreview?.taskId === task.id &&
                            leftPreview.checkpointId === cpId
                          ) {
                            setLeftPreview(null);
                          }
                          if (
                            splitRight?.kind === "bookmark" &&
                            splitRight.taskId === task.id &&
                            splitRight.checkpointId === cpId
                          ) {
                            handleCloseSplit();
                          }
                          update((n) => {
                            const cur = n.tasks.find((x) => x.id === task.id);
                            if (cur) removeTaskSnapshot(cur, cpId);
                          });
                        }}
                        onForkCheckpoint={(cpId) =>
                          handleForkTask(task.id, { checkpointId: cpId })
                        }
                      />
                    </Lazy>
                  )}
              </div>
              {isSplitOpen && rightRenderedTask && rightLiveTask && (
                <Suspense
                  fallback={
                    <>
                      <div className="splitResizer" aria-hidden="true" />
                      <div
                        className="splitPane splitPaneRight"
                        style={{
                          flexBasis: `${((1 - splitRatio) * 100).toFixed(2)}%`,
                        }}
                      />
                    </>
                  }
                >
                  <SplitPaneRight
                    rightRenderedTask={rightRenderedTask}
                    rightLiveTask={rightLiveTask}
                    rightCheckpoint={rightCheckpoint}
                    enableSnapshots={enableSnapshots}
                    enableFork={enableFork}
                    isFocused={effectiveFocusedPane === "right"}
                    mobileHidden={mobileSplitTab !== "right"}
                    splitRatio={splitRatio}
                    rightScrollerRef={rightScroller}
                    onStartResize={handleStartSplitResize}
                    onResetRatio={() => setSplitRatio(0.5)}
                    onFocusRight={() => {
                      if (focusedPane !== "right") setFocusedPane("right");
                    }}
                    onForkRightSnapshot={() => {
                      if (rightCheckpoint) {
                        handleForkTask(rightLiveTask.id, {
                          checkpointId: rightCheckpoint.id,
                          openInSplit: true,
                        });
                      }
                    }}
                    onSwapSplit={handleSwapSplit}
                    onCloseSplit={handleCloseSplit}
                    rail={
                      !rightLiveTask.building &&
                      ((rightLiveTask.turns?.length ?? 0) > 0 ||
                        (rightLiveTask.checkpoints?.length ?? 0) > 0 ||
                        Boolean(queue.getRunningFor(rightLiveTask.id))) ? (
                        <Lazy>
                          <PAppTimelineRail
                            task={rightLiveTask}
                            pane="right"
                            inFlightTurn={(() => {
                              const runningJob = queue.getRunningFor(rightLiveTask.id);
                              return runningJob
                                ? { id: runningJob.id, prompt: runningJob.text }
                                : null;
                            })()}
                            activePreviewId={rightCheckpoint?.id}
                            enableSnapshots={enableSnapshots}
                            enableFork={enableFork}
                            onSelectPreview={(cpId) =>
                              setSplitRight(
                                cpId
                                  ? {
                                      kind: "bookmark",
                                      taskId: rightLiveTask.id,
                                      checkpointId: cpId,
                                    }
                                  : {
                                      kind: "task",
                                      taskId: rightLiveTask.id,
                                    },
                              )
                            }
                            onSaveSnapshot={(cpId, name) => {
                              update((n) => {
                                const cur = n.tasks.find(
                                  (x) => x.id === rightLiveTask.id,
                                );
                                if (cur)
                                  saveTaskSnapshot(cur, name, {
                                    checkpointId: cpId,
                                    source: "user",
                                  });
                              });
                            }}
                            onRemoveSnapshot={(cpId) => {
                              if (
                                leftPreview?.taskId === rightLiveTask.id &&
                                leftPreview.checkpointId === cpId
                              ) {
                                setLeftPreview(null);
                              }
                              if (
                                splitRight?.kind === "bookmark" &&
                                splitRight.taskId === rightLiveTask.id &&
                                splitRight.checkpointId === cpId
                              ) {
                                setSplitRight({
                                  kind: "task",
                                  taskId: rightLiveTask.id,
                                });
                              }
                              update((n) => {
                                const cur = n.tasks.find(
                                  (x) => x.id === rightLiveTask.id,
                                );
                                if (cur) removeTaskSnapshot(cur, cpId);
                              });
                            }}
                            onForkCheckpoint={(cpId) =>
                              handleForkTask(rightLiveTask.id, {
                                checkpointId: cpId,
                                openInSplit: true,
                              })
                            }
                          />
                        </Lazy>
                      ) : undefined
                    }
                  >
                    {renderSurfaceBody(
                      rightRenderedTask,
                      makeTaskUpdate(rightLiveTask.id, Boolean(rightCheckpoint)),
                      rightCheckpoint
                        ? `right-bm:${rightCheckpoint.id}:`
                        : "right:",
                      rightScroller,
                      false,
                    )}
                  </SplitPaneRight>
                </Suspense>
              )}
            </div>
            {activeCuSessions.length > 0 && (() => {
              const primaryCu = activeCuSessions[0];
              const isTakeover =
                primaryCu.status === "takeover" ||
                primaryCu.status === "paused";
              return (
                <div
                  className={`cuLiveBanner status-${primaryCu.status}`}
                  role="status"
                  data-computer-use-banner={primaryCu.sessionId}
                  data-cu-banner-status={primaryCu.status}
                >
                  <div className="cuLiveBannerInfo">
                    <Monitor size={14} />
                    <span>
                      {isTakeover
                        ? local(
                            `You took over ${primaryCu.appName}`,
                            `你已接管 ${primaryCu.appName}`,
                          )
                        : primaryCu.status === "waiting_approval"
                          ? local(
                              `Waiting for confirmation in ${primaryCu.appName}`,
                              `${primaryCu.appName} 等待你确认操作`,
                            )
                          : local(
                              `Controlling ${primaryCu.appName}`,
                              `正在操控 ${primaryCu.appName}`,
                            )}
                    </span>
                  </div>
                  <div className="cuLiveBannerActions">
                    {isTakeover ? (
                      <button
                        type="button"
                        className="cuBannerBtn primary"
                        disabled={cuBannerBusy}
                        data-cu-banner-resume=""
                        onClick={() =>
                          void handleBannerCuControl(
                            primaryCu.sessionId,
                            "resume",
                          )
                        }
                      >
                        <Play size={12} />
                        {local("Resume", "交回继续")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="cuBannerBtn"
                        disabled={cuBannerBusy}
                        data-cu-banner-takeover=""
                        onClick={() =>
                          void handleBannerCuControl(
                            primaryCu.sessionId,
                            "takeover",
                          )
                        }
                      >
                        <Pause size={12} />
                        {local("Take over", "我来接管")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="cuBannerBtn danger"
                      disabled={cuBannerBusy}
                      data-cu-emergency-stop=""
                      onClick={() => void handleGlobalEmergencyStop()}
                    >
                      <OctagonX size={12} />
                      {local("Stop ⌘⇧.", "急停 ⌘⇧.")}
                    </button>
                  </div>
                </div>
              );
            })()}
            {leftRenderedTask && <footer>{composer()}</footer>}
          </section>
          {!isSplitOpen && task?.kind === "plan" && (
            <div className="rail">
              <Lazy>
                <Timeline s={s} p={task} update={update} close={close} />
              </Lazy>
            </div>
          )}
        </div>
      </main>
      {(overlay || review || pappMenu || paMenu || deleteConfirm || authLocked || companionLocked) && (
        <ErrorBoundary
          key={`overlay:${overlay ?? "modal"}`}
          scope="overlay"
          onReset={close}
        >
          <Lazy>
            <AppOverlays
              overlay={overlay}
              show={show}
              close={close}
              openSettings={openSettings}
              settingsTab={settingsTab}
              onSettingsTabChange={setSettingsTab}
            s={s}
            task={task}
            archived={archived}
            scenes={scenes}
            actions={actions}
            goalLabel={command("goal").label}
            renameLabel={command("rename").label}
            historyLabel={history}
            hasMultiPa={hasMultiPa}
            hasSoul={hasSoul}
            hasHarness={hasHarness}
            testDemoUi={testDemoUi}
            busy={busy}
            saved={saved}
            canSwitchPa={canSwitchPa}
            mode={mode}
            setMode={setMode}
            streamMode={streamMode}
            setStreamMode={setStreamMode}
            setSaved={setSaved}
            team={team}
            meIndex={meIndex}
            openTeam={openTeam}
            proposal={proposal}
            propose={propose}
            queue={queue}
            review={review}
            reflection={reflection}
            storageState={storageState}
            storageNotice={storageNotice}
            setStorageNotice={setStorageNotice}
            onServerHydrated={() => {
              serverHydratedRef.current = true;
            }}
            authLocked={authLocked}
            setAuthLocked={setAuthLocked}
            companionMode={companionMode}
            companionLocked={companionLocked}
            companionGatePrefill={companionGatePrefill}
            companionGateCanCancel={companionGateCanCancel}
            onCompanionCancelGate={() => {
              setCompanionLocked(false);
              setCompanionGateCanCancel(false);
              setCompanionGatePrefill(null);
            }}
            onCompanionOpenConnectGate={(prefillUrl?: string) => {
              setCompanionGatePrefill(prefillUrl ?? null);
              setCompanionGateCanCancel(true);
              setCompanionLocked(true);
            }}
            onCompanionPaired={() => {
              serverHydratedRef.current = false;
              userMutatedRef.current = false;
              pendingServerSyncRef.current = null;
              lastServerPersistedRef.current = null;
              hydratedWorkspaceRef.current = null;
              setCompanionMode(true);
              setCompanionLocked(false);
              setCompanionGateCanCancel(false);
              setCompanionGatePrefill(null);
              setStatusTick((n) => n + 1);
              const harnessHook = extensions.getHarness();
              void storageController
                .resetForHostSwitch({
                  scopeId: "default",
                  remoteAuthoritative: true,
                })
                .then((env) => {
                  serverHydratedRef.current = true;
                  if (!env || env.source !== "server") return;
                  if (env.uiChoices) hydrateChoices(env.uiChoices);
                  if (env.harness && harnessHook) harnessHook.hydrate(env.harness);
                  const nextWs =
                    env.workspace &&
                    Array.isArray(env.workspace.tasks) &&
                    Array.isArray(env.workspace.events)
                      ? env.workspace
                      : blankWorkspace();
                  try {
                    const hydrated = migrate(nextWs);
                    adoptWorkspaceBaseline(hydrated);
                    storageController.markWorkspaceSynced(hydrated);
                    hydratedWorkspaceRef.current = hydrated;
                    lastServerPersistedRef.current = hydrated;
                    agent.setState(hydrated);
                    setSaved(true);
                  } catch {}
                });
            }}
            onCompanionSwitchLink={(link: SavedDesktopLink) => {
              serverHydratedRef.current = false;
              userMutatedRef.current = false;
              pendingServerSyncRef.current = null;
              lastServerPersistedRef.current = null;
              hydratedWorkspaceRef.current = null;
              setActiveDesktopLink(link.id);
              void fetchCompanionInfo(link.origin, link.deviceToken).then((info) => {
                if (!info || !info.paired) {
                  setCompanionGatePrefill(link.origin);
                  setCompanionGateCanCancel(false);
                  setCompanionMode(true);
                  setCompanionLocked(true);
                  return;
                }
                setCompanionMode(true);
                setCompanionLocked(false);
                setCompanionGateCanCancel(false);
                setCompanionGatePrefill(null);
                setStatusTick((n) => n + 1);
                const harnessHook = extensions.getHarness();
                void storageController
                  .resetForHostSwitch({
                    scopeId: "default",
                    remoteAuthoritative: true,
                  })
                  .then((env) => {
                    serverHydratedRef.current = true;
                    if (!env || env.source !== "server") return;
                    if (env.uiChoices) hydrateChoices(env.uiChoices);
                    if (env.harness && harnessHook) harnessHook.hydrate(env.harness);
                    const nextWs =
                      env.workspace &&
                      Array.isArray(env.workspace.tasks) &&
                      Array.isArray(env.workspace.events)
                        ? env.workspace
                        : blankWorkspace();
                    try {
                      const hydrated = migrate(nextWs);
                      adoptWorkspaceBaseline(hydrated);
                      storageController.markWorkspaceSynced(hydrated);
                      hydratedWorkspaceRef.current = hydrated;
                      lastServerPersistedRef.current = hydrated;
                      agent.setState(hydrated);
                      setSaved(true);
                    } catch {}
                  });
              });
            }}
            onCompanionDisconnected={() => {
              const prevActive = getActiveDesktopLink();
              serverHydratedRef.current = false;
              userMutatedRef.current = false;
              pendingServerSyncRef.current = null;
              lastServerPersistedRef.current = null;
              hydratedWorkspaceRef.current = null;
              if (prevActive) {
                setActiveDesktopLink(null);
              }
              void storageController.resetForHostSwitch({
                scopeId: "default",
                remoteAuthoritative: true,
                skipHydrate: true,
              });
              try {
                const fresh = migrate(blankWorkspace());
                adoptWorkspaceBaseline(fresh);
                hydratedWorkspaceRef.current = fresh;
                lastServerPersistedRef.current = fresh;
                agent.setState(fresh);
              } catch {}
              setCompanionGatePrefill(prevActive?.origin ?? null);
              setCompanionGateCanCancel(false);
              setCompanionLocked(true);
            }}
            onUnlockedAuth={(status: AuthStatusInfo) => {
              setAuthLocked(false);
              const harnessHook = extensions.getHarness();
              if (status.workspaceScope) {
                void storageController
                  .applyUnifiedScope(status.workspaceScope)
                  .then((env) => {
                    if (!env || env.source !== "server") return;
                    if (env.uiChoices) hydrateChoices(env.uiChoices);
                    if (env.harness && harnessHook) harnessHook.hydrate(env.harness);
                    if (
                      env.workspace &&
                      Array.isArray(env.workspace.tasks) &&
                      Array.isArray(env.workspace.events)
                    ) {
                      try {
                        const hydrated = migrate(env.workspace);
                        adoptWorkspaceBaseline(hydrated);
                        storageController.markWorkspaceSynced(hydrated);
                        serverHydratedRef.current = true;
                        hydratedWorkspaceRef.current = hydrated;
                        lastServerPersistedRef.current = hydrated;
                        agent.setState(hydrated);
                        setSaved(true);
                      } catch {}
                    }
                  });
              }
            }}
            defaultPinRefresh={defaultPinRefresh}
            showContextUsage={showContextUsage}
            onToggleShowContextUsage={(nextVal) => {
              setShowContextUsage(nextVal);
              writeShowContextUsage(nextVal);
            }}
            enableSnapshots={enableSnapshots}
            onToggleEnableSnapshots={(nextVal) => {
              setEnableSnapshots(nextVal);
              writeEnableSnapshots(nextVal);
            }}
            enableFork={enableFork}
            onToggleEnableFork={(nextVal) => {
              setEnableFork(nextVal);
              writeEnableFork(nextVal);
            }}
            pinIntervalDraft={pinIntervalDraft}
            setPinIntervalDraft={setPinIntervalDraft}
            onSelectDefaultPinRefresh={(nextInterval) => {
              setDefaultPinRefresh(nextInterval);
              setPinIntervalDraft(nextInterval);
              try {
                localStorage.setItem(defaultPinRefreshKey, nextInterval);
              } catch {
                /* ignore */
              }
              const hasPins = s.tasks.some(isRefreshablePin);
              if (hasPins) {
                void loadPinnedRefresh().then((mod) => {
                  update((n) => {
                    for (const t of n.tasks) {
                      if (isRefreshablePin(t) && t.pin) {
                        mod.setPinnedRefreshInterval(t, nextInterval);
                      }
                    }
                  });
                });
              }
            }}
            viewed={viewed}
            viewedTask={viewedTask}
            modalTaskId={modalTaskId}
            setModalTaskId={setModalTaskId}
            editingPaId={editingPaId}
            setEditingPaId={setEditingPaId}
            renameInitial={renameInitial}
            setRenameInitial={setRenameInitial}
            activeLeftCheckpoint={activeLeftCheckpoint}
            leftPreview={leftPreview}
            setLeftPreview={setLeftPreview}
            splitRight={splitRight}
            handleCloseSplit={handleCloseSplit}
            handleOpenBookmark={handleOpenBookmark}
            handleForkTask={handleForkTask}
            handleShareTask={handleShareTask}
            shareExportTarget={shareExportTarget}
            openShareExport={openShareExport}
            onExportNotice={showExportNotice}
            onRoutineSaved={handleRoutineSaved}
            onRoutineTaskUpdated={handleRoutineTaskUpdated}
            handleOpenInSplit={handleOpenInSplit}
            onRuntimeUpdated={(snap: RuntimeSettingsSnapshot) => {
              setStatusTick((n) => n + 1);
              setAgentPool({
                agents: snap.agents,
                enabledAgentIds: snap.enabledAgentIds,
                defaultAgentId: snap.defaultAgentId ?? snap.effectiveAgentId,
              });
              setAllowedLocalDirs(snap.localFiles.allowedDirs ?? []);
            }}
            readConversation={readConversation}
            renderSidebar={renderSidebar}
            renderRow={row}
            pappMenu={pappMenu}
            setPappMenu={setPappMenu}
            paMenu={paMenu}
            setPaMenu={setPaMenu}
            handleTogglePaPause={handleTogglePaPause}
            requestDeletePApp={requestDeletePApp}
            requestDeletePa={requestDeletePa}
            deleteConfirm={deleteConfirm}
            setDeleteConfirm={setDeleteConfirm}
            executeDeletePAppConfirmed={executeDeletePAppConfirmed}
            executeDeletePaConfirmed={executeDeletePaConfirmed}
            update={update}
            />
          </Lazy>
        </ErrorBoundary>
      )}
    </div>
  );
}
