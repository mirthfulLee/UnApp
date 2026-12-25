import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  Archive,
  ArrowLeft,
  ArrowLeftRight,
  Bookmark,
  CalendarClock,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CirclePlus,
  ClipboardList,
  Columns2,
  Ellipsis,
  GitBranch,
  GitFork,
  History,
  Library,
  ListChecks,
  Mail,
  MapPinned,
  PanelLeft,
  PanelsTopLeft,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Route,
  Search,
  Settings,
  Share2,
  ShoppingBag,
  Sparkles,
  SquarePen,
  Store,
  TriangleAlert,
  X,
} from "lucide-react";
import { beginUi, markUi, finishUi } from "./uiMetrics";
import { PreparePanel } from "./Preparation";
import { useTeam } from "./useTeam";
import type { Proposal } from "./team";
import { extensions } from "./extensions/index";
import { ConversationButton, Transcript } from "./Transcript.tsx";
import { Composer } from "./Composer";
import { useRequests } from "./useRequests";
import { Commands, Hotkeys, hint, type Action } from "./Commands";
import {
  archive,
  defaultPin,
  displayName,
  historyOf,
  openHome,
  readKey,
} from "./workspace";
import {
  bookmarkTaskState,
  forkTaskFromWorkspace,
  getTaskBookmarks,
  getTaskCheckpoints,
  materializeCheckpointTask,
  removeTaskBookmark,
  renameTaskBookmark,
} from "./checkpoints";
import { clearTemplates } from "./templates";
import {
  getLanguage,
  local,
  subscribeLanguage,
  tr,
} from "./i18n";
import { resolveProfileAvatar } from "./avatars";
import { switchTo } from "./identity";
import { clearAgentModelCatalogCache } from "./WindowAgentPicker";
import { useReflection } from "./useReflection";
import { useViewport } from "./useViewport";
import { useAgent } from "./runtime/agentContext";
import {
  active,
  openTask,
  seed,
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
  hasMeaningfulWorkspaceData,
  storageController,
  type StorageControllerState,
} from "./storage/index";
import {
  fetchAuthStatus,
  onAuthRequired,
  readAuthBootMeta,
  type AuthStatusInfo,
} from "./authClient";
import type {
  MiniTask,
  PinUnreadEntry,
  PinnedRefreshCoordinator,
} from "./pinnedRefresh";
import { views, startDiscovery, type View } from "./discover";
import {
  isTestDemoUiEnabled,
  modeKey,
  post,
  savedMode,
  savedStreamMode,
  saveStreamMode,
  statuses,
  type Mode,
  type ReasoningEffort,
  type StreamMode,
} from "./protocol";
import {
  resolveWindowAgentState,
  type AgentPoolSnapshot,
} from "./agentCatalogUi";
import { IconButton, Modal, type Update } from "./ui";
import {
  extractReadOnlyParams,
  popCrossAppReturn,
  pushCrossAppReturn,
  resolveWorkspaceTarget,
  type CrossAppEntry,
  type UiAction,
  type ViewStateSnapshot,
} from "./ui/navigation";
import { pickHiddenBlocks, recordMiniHarnessTrace } from "./harness/trace";
import { getPrompts } from "./demoDesign";
import { compose, meeting, stepNames, type Step } from "./services";
import type { Mini } from "./studio";
import type {
  RuntimeSettingsSnapshot,
  SettingsTab,
} from "./RuntimeSettingsPanel";

const PersonalCenter = lazy(() =>
  import("./PersonalCenter").then((m) => ({ default: m.PersonalCenter })),
);
const DecisionBoard = lazy(() =>
  import("./DecisionBoard").then((m) => ({ default: m.DecisionBoard })),
);
const TeamPanel = lazy(() =>
  import("./TeamPanel").then((m) => ({ default: m.TeamPanel })),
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
const Connections = lazy(() =>
  import("./FlowBoard").then((m) => ({ default: m.Connections })),
);
const ShowcasePanel = lazy(() =>
  import("./ShowcasePanel").then((m) => ({ default: m.ShowcasePanel })),
);
const HarnessPanel = lazy(() =>
  import("./HarnessPanel").then((m) => ({ default: m.HarnessPanel })),
);
const RuntimeSettingsPanel = lazy(() =>
  import("./RuntimeSettingsPanel").then((m) => ({ default: m.RuntimeSettingsPanel })),
);
const ServiceStoreModal = lazy(() =>
  import("./ServiceStorePanel").then((m) => ({ default: m.ServiceStoreModal })),
);
const AuthUnlockModal = lazy(() =>
  import("./AuthUnlockModal").then((m) => ({ default: m.AuthUnlockModal })),
);
const ModePicker = lazy(() =>
  import("./ModePicker").then((m) => ({ default: m.ModePicker })),
);
const Studio = lazy(() =>
  import("./StudioView").then((m) => ({ default: m.Studio })),
);
const PaProfileModal = lazy(() =>
  import("./PaProfileModal").then((m) => ({ default: m.PaProfileModal })),
);
const BookmarkHistoryModal = lazy(() =>
  import("./BookmarkHistoryModal").then((m) => ({
    default: m.BookmarkHistoryModal,
  })),
);
const loadShareSnapshot = () => import("./shareSnapshot");
const Lazy = ({ children }: { children: ReactNode }) => (
  <Suspense fallback={null}>{children}</Suspense>
);

type SplitPaneTarget =
  | { kind: "task"; taskId: string }
  | { kind: "bookmark"; taskId: string; checkpointId: string };

type Overlay =
  | "team"
  | "paCreate"
  | "paEdit"
  | "library"
  | "transcript"
  | "sidebar"
  | "settings"
  | "serviceStore"
  | "commands"
  | "help"
  | "pin"
  | "bookmarks"
  | "history"
  | "goal"
  | "about"
  | "reset"
  | "rename"
  | "timeline"
  | "services"
  | "personal"
  | "showcase"
  | "harness"
  | null;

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
const loadPinnedRefresh = () => import("./pinnedRefresh");

const shortcuts = {
  repos: GitFork,
  web: Search,
  nav: MapPinned,
  shop: ShoppingBag,
  mail: Mail,
};

function recordPinTrace(cur: Mini, kind: "app" | "task" | "view") {
  const h = extensions.getHarness();
  if (!h) return;
  const spec = cur.surface?.[1]?.updateComponents?.components?.[0]?.spec;
  const finalLayout = cur.layout ?? spec?.layout ?? "cards";
  const hidden = pickHiddenBlocks((cur as { hidden?: string[] }).hidden);
  recordMiniHarnessTrace(h, {
    taskId: cur.id,
    fallbackCue: cur.title,
    archetypeId: cur.archetype?.id,
    spec,
    initialLayout: finalLayout,
    initialHidden: hidden,
    correction: {
      kind: "pin",
      pinKind: kind,
      finalLayout,
      finalFieldIds: spec?.fields.map((f) => f.id) ?? [],
      finalHiddenBlocks: hidden,
    },
    outcome: {
      finalLayout,
      ...(hidden.length ? { hiddenBlocks: hidden } : {}),
      pinned: true,
    },
  });
}

export function App() {
  useSyncExternalStore(
    subscribeLanguage,
    getLanguage,
    getLanguage,
  );
  const promptList = getPrompts();
  const examples = [
    ...promptList,
    tr("把项目评审会改到下午三点"),
    tr("新建旅行清单：订机票、收拾行李"),
    tr("明天上午十点半安排牙医复诊"),
    tr("从邮件邀请规划参会，查冲突、比较路线并加入日历"),
    tr("查看预算表格"),
  ];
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
  const hydratingRef = useRef(false);
  const [authLocked, setAuthLocked] = useState(false);
  const [pinUnread, setPinUnread] = useState<Record<string, PinUnreadEntry>>({});
  const [refreshingPins, setRefreshingPins] = useState(false);
  const [defaultPinRefresh, setDefaultPinRefresh] = useState<PinRefreshInterval>(
    readDefaultPinRefresh,
  );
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
  const [rename, setRename] = useState("");
  const [steps, chooseSteps] = useState<Step[]>([]);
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
  const [crossAppStack, setCrossAppStack] = useState<CrossAppEntry[]>([]);
  const pendingCrossAppScroll = useRef<number | null>(null);
  const s = agent.state as Workspace;

  const persist = (next: Workspace) => {
    if (readOnly) {
      setSaved(false);
      return false;
    }
    try {
      saveWorkspace(next);
      setSaved(true);
      if (hydratingRef.current) {
        hydratingRef.current = false;
      } else if (storageController.snapshot.mode === "server") {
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
  const queue = useRequests(
    agent,
    !!(isReady && s.tasks),
    mode,
    persist,
    streamMode,
    resolveWindowSelectionForSource,
  );
  const busy = queue.jobs.length > 0;
  const review = queue.review;
  const reflection = useReflection(
    agent,
    !!(hasSoul && isReady && s.personal && saved && !busy && !review && mode === "codex"),
  );

  useEffect(() => {
    const hydrateEnvelope = (
      env: Awaited<ReturnType<typeof storageController.init>>,
      harnessHook: ReturnType<typeof extensions.getHarness>,
    ) => {
      if (!env || env.source !== "server") return;
      if (env.uiChoices) hydrateChoices(env.uiChoices);
      if (env.harness && harnessHook) harnessHook.hydrate(env.harness);
      if (
        env.workspace &&
        Array.isArray(env.workspace.tasks) &&
        Array.isArray(env.workspace.events) &&
        !hasMeaningfulWorkspaceData(sRef.current)
      ) {
        try {
          const hydrated = migrate(env.workspace);
          adoptWorkspaceBaseline(hydrated);
          hydratingRef.current = true;
          agent.setState(hydrated);
          setSaved(true);
        } catch {}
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
      setAuthLocked(true);
    });
    let cancelled = false;
    const bootAuth = readAuthBootMeta();
    if (bootAuth) {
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
    if (!isReady || authLocked || !autoRefreshKey) return;
    const hasScheduled = (sRef.current.tasks ?? []).some(
      (t) => isRefreshablePin(t) && pinIntervalOf(t) !== "off",
    );
    if (!hasScheduled) return;

    const runDue = async () => {
      if (document.visibilityState !== "visible") return;
      const mod = await loadPinnedRefresh();
      const coord =
        pinCoordinatorRef.current ??
        (pinCoordinatorRef.current = new mod.PinnedRefreshCoordinator());
      if (coord.isBatchRunning) return;
      const overrideMs = mod.readTestRefreshIntervalOverride();
      const now = Date.now();
      const due = (sRef.current.tasks ?? []).filter((t): t is MiniTask =>
        mod.shouldAutoRefreshPin(t, now, document.visibilityState, overrideMs),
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
  }, [isReady, authLocked, autoRefreshKey]);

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
    if (authLocked) return;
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
  }, [authLocked, statusTick]);
  useEffect(() => {
    if (isReady && s.tasks) persist(s);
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
  const isStreamingSurface =
    !!queue.streaming && (!task || task.id === queue.streaming.task.id);
  const displayTask = isStreamingSurface ? queue.streaming!.task : task;
  const taskBookmarks = task ? getTaskBookmarks(task) : [];
  const activeLeftCheckpoint =
    task && leftPreview && leftPreview.taskId === task.id
      ? getTaskCheckpoints(task).find((cp) => cp.id === leftPreview.checkpointId)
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
  const close = () => show(null);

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

  async function handleShareTask(targetTask: Task, bookmarkName?: string) {
    const mod = await loadShareSnapshot();
    const { filename } = mod.downloadShareSnapshotHtml(targetTask, {
      bookmarkName,
    });
    setShareNotice(
      local(`Exported ${filename}`, `已导出独立网页：${filename}`),
    );
    setTimeout(() => {
      setShareNotice((cur) => (cur.includes(filename) ? "" : cur));
    }, 3200);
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
    update((n) => {
      setWindowLocalDir(n, targetId, nextDir);
    });
  };
  const composer = () => (
    <Composer
      s={s}
      targetTaskId={isSplitOpen ? focusedLiveTask?.id : undefined}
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
          ? {
              label: local(
                `Viewing bookmark "${focusedPreviewCheckpoint.bookmarkName || focusedPreviewCheckpoint.summary}" (read-only). Return to latest or fork to edit.`,
                `正在预览书签「${focusedPreviewCheckpoint.bookmarkName || focusedPreviewCheckpoint.summary}」（只读），请返回最新状态或分叉后修改。`,
              ),
              onBackToLatest: () => {
                if (effectiveFocusedPane === "right" && rightLiveTask) {
                  setSplitRight({ kind: "task", taskId: rightLiveTask.id });
                } else {
                  setLeftPreview(null);
                }
              },
              onForkToEdit: () =>
                handleForkTask(focusedLiveTask.id, {
                  checkpointId: focusedPreviewCheckpoint.id,
                  openInSplit: effectiveFocusedPane === "right",
                }),
            }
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
            }
          : undefined
      }
      folderPicker={{
        allowedDirs: allowedLocalDirs,
        selectedDir: effectiveLocalDir,
        disabled: busy,
        onSelectDir: selectWindowLocalDir,
        onManageFolders: () => openSettings("general"),
      }}
    />
  );

  const quick = (fresh = false) =>
    (Object.keys(views) as View[]).map((view) => {
      const Icon = shortcuts[view];
      return (
        <button
          key={view}
          disabled={busy}
          className={fresh ? "secondary" : ""}
          aria-current={
            !fresh && task?.kind === "discover" && task.view === view ? "page" : undefined
          }
          onClick={() => {
            update((n) => {
              const last = n.tasks.find((t) => t.kind === "discover" && t.view === view);
              if (last) openTask(n, last.id);
              else startDiscovery(n, view);
            });
            close();
          }}
        >
          <Icon />
          {tr(views[view])}
        </button>
      );
    });

  const recentLabel = local("Recent", "最近");
  const pinned = local("Pinned", "常用");
  const newLabel = local("New", "新建");
  const history = local("History", "历史记录");
  const opened = s.tasks.filter((t) => !t.archived);
  const ordered = [...opened].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const archived = historyOf(s);
  const pins = s.tasks.filter((t) => t.pin);
  const hasRefreshablePins = pins.some(isRefreshablePin);
  const scenes = hasSoul ? s.personal.scenes.filter((x) => x.pinned) : [];
  const railProfiles = hasMultiPa ? team.directory.profiles : [team.me];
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
  const cycle = (dir: number) => {
    const index = ordered.findIndex((t) => t.id === s.active);
    go(
      ordered[
        index < 0
          ? dir > 0
            ? 0
            : ordered.length - 1
          : (index + dir + ordered.length) % ordered.length
      ].id,
    );
  };
  const palette = local("Command palette", "命令面板");
  const help = local("Keyboard shortcuts", "快捷键");
  const pinnedScene = scenes.find((x) => x.original === task?.id);
  const pinLabel =
    task?.pin || pinnedScene
      ? local("Unpin", "取消固定")
      : local("Pin", "固定到常用");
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
      label: local("Previous view", "上一个界面"),
      key: "ArrowUp",
      run: () => cycle(-1),
      disabled: opened.length < (task ? 2 : 1),
    },
    {
      id: "next",
      label: local("Next view", "下一个界面"),
      key: "ArrowDown",
      run: () => cycle(1),
      disabled: opened.length < (task ? 2 : 1),
    },
    {
      id: "pin",
      label: pinLabel,
      key: "P",
      disabled: !task,
      run: () =>
        task.pin || pinnedScene
          ? update((n) => {
              if (task.pin) delete active(n).pin;
              else if (pinnedScene)
                n.personal.scenes.find((x) => x.id === pinnedScene.id)!.pinned = false;
            })
          : show("pin"),
    },
    {
      id: "sidebar",
      label: local("Toggle sidebar", "切换侧栏"),
      key: "B",
      run: () =>
        matchMedia("(max-width:1030px)").matches ? show("sidebar") : collapse(!closed),
    },
    {
      id: "archive",
      label: closeTask,
      key: "X",
      disabled: !task,
      run: () => update(archive),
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
        setRename(displayName(task));
        show("rename");
      },
    },
    {
      id: "bookmarks",
      label: local("Bookmarks & history", "书签与历史节点"),
      disabled: !task,
      run: () => show("bookmarks"),
    },
    {
      id: "fork",
      label: local("Fork current view", "分叉当前界面"),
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
    {
      id: "share",
      label: local("Share standalone HTML", "分享独立交互网页 (.html)"),
      disabled: !leftRenderedTask,
      run: () => {
        if (leftRenderedTask) {
          void handleShareTask(
            leftRenderedTask,
            activeLeftCheckpoint?.bookmarkName,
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
        group: t.pin ? pinned : recentLabel,
        run: () => go(t.id),
      })),
    ...scenes.map((x) => ({
      id: x.id,
      label: x.name,
      group: pinned,
      disabled: !s.tasks.some((t) => t.id === x.original),
      run: () => go(x.original),
    })),
    ...s.tasks.flatMap((t) =>
      getTaskBookmarks(t).map((cp) => ({
        id: `bookmark:${t.id}:${cp.id}`,
        label: `${cp.bookmarkName} · ${displayName(t)}`,
        group: local("Bookmarks", "书签"),
        run: () => handleOpenBookmark(t.id, cp.id),
      })),
    ),
  ];
  const registry = new Map(actions.map((a) => [a.id, a]));
  const command = (id: string) => registry.get(id)!;
  const bind = (id: string) => {
    const a = command(id);
    return {
      onClick: a.run,
      disabled: !!a.disabled,
      title: a.label + (a.key ? " · " + hint(a.key) : ""),
    };
  };

  function row(t: Task, isPin = false) {
    const Icon = isPin
      ? Pin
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
    const mainButton = (
      <button
        key={t.archived && !isPin ? t.id : undefined}
        title={rowTitle}
        data-current={s.active === t.id}
        data-pinned-item={isPin ? t.id : undefined}
        onClick={t.archived && !t.pin ? () => go(t.id) : command(t.id).run}
      >
        <Icon />
        <span>{displayName(t)}</span>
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
    return (
      <div key={t.id} className="sidebarRow" data-sidebar-row={t.id}>
        {mainButton}
        <Dropdown.Root>
          <Dropdown.Trigger asChild>
            <button
              type="button"
              className="sidebarRowMore"
              data-sidebar-item-menu={t.id}
              aria-label={local("More actions", "更多操作") + " · " + displayName(t)}
              onClick={(e) => e.stopPropagation()}
            >
              <Ellipsis size={14} />
            </button>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content align="end" sideOffset={4} className="drop">
              <Dropdown.Item
                data-sidebar-split={t.id}
                onSelect={() => handleOpenInSplit({ kind: "task", taskId: t.id })}
              >
                <Columns2 size={15} />
                {local("Open in split view", "在分屏中打开")}
              </Dropdown.Item>
              <Dropdown.Item
                data-sidebar-fork={t.id}
                onSelect={() => handleForkTask(t.id)}
              >
                <GitBranch size={15} />
                {local("Fork view", "分叉为新分支")}
              </Dropdown.Item>
              <Dropdown.Item
                data-sidebar-fork-split={t.id}
                onSelect={() => handleForkTask(t.id, { openInSplit: true })}
              >
                <Columns2 size={15} />
                {local("Fork in split view", "分叉并在右侧对比")}
              </Dropdown.Item>
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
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
                  className={"paRailBtn" + (isMe ? " active" : "")}
                  data-pa-rail-item={p.id}
                  data-pa-active={String(isMe)}
                  aria-current={isMe ? "page" : undefined}
                  aria-label={p.name}
                  title={p.name}
                  disabled={!isMe && !canSwitchPa}
                  onClick={() => {
                    if (!isMe && canSwitchPa) switchTo(p.id);
                  }}
                >
                  <img
                    className="paRailAvatar"
                    src={av.src}
                    alt={p.name}
                    width={32}
                    height={32}
                  />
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
          onClick={() => show("paEdit")}
        >
          <img
            className="paSidebarAvatar"
            src={meAvatar.src}
            alt={team.me.name}
            width={28}
            height={28}
          />
          <span className="paSidebarName">{team.me.name}</span>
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
      <div className="recents">
        <div className="spaceTitle pinTitle">
          <h2>{pinned}</h2>
          {hasRefreshablePins && (
            <button
              type="button"
              disabled={refreshingPins}
              data-pinned-refresh-all=""
              aria-label={local("Refresh all pinned", "全部刷新常用界面")}
              title={local("Refresh all pinned", "全部刷新常用界面")}
              onClick={() => void handleRefreshAllPinned()}
            >
              <RefreshCw className={refreshingPins ? "spin" : ""} />
            </button>
          )}
        </div>
        {pins.map((t) => row(t, true))}
        {scenes.map((x) => (
          <button key={x.id} {...bind(x.id)}>
            <Library />
            <span>{x.name}</span>
          </button>
        ))}
        {!pins.length && !scenes.length && (
          <small>{local("Nothing pinned yet", "还没有固定常用界面")}</small>
        )}
        <div className="spaceTitle">
          <h2>{recentLabel}</h2>
          <button {...bind("previous")} aria-label={command("previous").label}>
            <ChevronUp />
          </button>
          <button {...bind("next")} aria-label={command("next").label}>
            <ChevronDown />
          </button>
        </div>
        {ordered.map((t) => row(t))}
        {!opened.length && (
          <small>{local("No recent views", "暂无最近打开")}</small>
        )}
      </div>
      <button {...bind("history")}>
        <History />
        {history}
      </button>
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
  ) =>
    surfaceTask.kind === "decision" ? (
      hasMultiPa ? (
        <Lazy>
          <DecisionBoard task={surfaceTask} update={surfaceUpdate} />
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
            isPaneStreaming ? queue.streaming?.opCount : undefined
          }
          onStopStream={isPaneStreaming ? queue.stop : undefined}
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
          workspaceTargets={workspaceJumpTargets}
          onOpenWorkspaceTask={handleOpenWorkspaceTask}
          getScrollTop={() => paneScrollerRef.current?.scrollTop ?? 0}
          setScrollTop={(top) => {
            if (paneScrollerRef.current) paneScrollerRef.current.scrollTop = top;
          }}
          windowAgentId={windowAgentState.effectiveAgentId}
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
      <Hotkeys actions={actions} blocked={!!overlay || !!review} />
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
                className={"paRailBtn" + (isMe ? " active" : "")}
                data-pa-rail-item={p.id}
                data-pa-active={String(isMe)}
                aria-current={isMe ? "page" : undefined}
                aria-label={p.name}
                title={p.name}
                disabled={!isMe && !canSwitchPa}
                onClick={() => {
                  if (!isMe && canSwitchPa) switchTo(p.id);
                }}
              >
                <img
                  className="paRailAvatar"
                  src={av.src}
                  alt={p.name}
                  width={36}
                  height={36}
                />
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
                  {rightCheckpoint?.bookmarkName || displayName(rightRenderedTask)}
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
                      <PreparePanel queue={queue} mode={mode} />
                      <div className="suggestions">
                        {(
                          [
                            [
                              local(
                                "Track popular AI agent projects on GitHub",
                                "关注 GitHub 热门 Agent 项目",
                              ),
                              GitFork,
                            ],
                            [
                              local("Build a reading tracker", "做一个阅读进度应用"),
                              PanelsTopLeft,
                            ],
                            [
                              local(
                                "Create a travel list: Passport, Tickets",
                                "新建旅行清单：机票、护照",
                              ),
                              ListChecks,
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
                        <button
                          type="button"
                          className="showcaseChip"
                          data-showcase-trigger=""
                          onClick={command("showcase").run}
                        >
                          <Sparkles size={15} />
                          <span>{local("Explore examples", "看看示例")}</span>
                        </button>
                        <button {...bind("goal")}>
                          <Ellipsis />
                          {command("goal").label}
                        </button>
                      </div>
                      {opened.length > 0 && (
                        <button className="homeBack" onClick={() => go(opened[0].id)}>
                          <ArrowLeft />
                          {displayName(opened[0])}
                        </button>
                      )}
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
                        <div className="surfaceActionStrip" data-surface-actions="">
                          <button
                            type="button"
                            className={
                              "surfacePillBtn" +
                              (taskBookmarks.length ? " active" : "")
                            }
                            data-surface-bookmark=""
                            aria-label={local("Bookmarks", "书签")}
                            title={local("Bookmarks & history", "书签与历史节点")}
                            onClick={() => show("bookmarks")}
                          >
                            <Bookmark size={14} />
                            <span>{local("Bookmark", "书签")}</span>
                            {taskBookmarks.length > 0 && (
                              <b className="surfacePillCount">
                                {taskBookmarks.length}
                              </b>
                            )}
                          </button>
                          <button
                            type="button"
                            className="surfacePillBtn"
                            data-surface-fork=""
                            aria-label={local("Fork view", "分叉")}
                            title={local("Fork into an independent branch", "分叉为独立新窗口")}
                            onClick={() =>
                              handleForkTask(task.id, {
                                checkpointId: activeLeftCheckpoint?.id,
                              })
                            }
                          >
                            <GitBranch size={14} />
                            <span>{local("Fork", "分叉")}</span>
                          </button>
                          <Dropdown.Root>
                            <Dropdown.Trigger asChild>
                              <button
                                type="button"
                                className={
                                  "surfacePillBtn" + (isSplitOpen ? " active" : "")
                                }
                                data-surface-split=""
                                aria-label={local("Split view", "分屏")}
                                title={local("Side-by-side split view", "左右分屏对比")}
                              >
                                <Columns2 size={14} />
                                <span>{local("Split", "分屏")}</span>
                              </button>
                            </Dropdown.Trigger>
                            <Dropdown.Portal>
                              <Dropdown.Content
                                align="end"
                                sideOffset={6}
                                className="drop splitMenu"
                                data-split-menu=""
                              >
                                {isSplitOpen && (
                                  <>
                                    <Dropdown.Item
                                      data-split-menu-close=""
                                      onSelect={handleCloseSplit}
                                    >
                                      <X size={15} />
                                      {local("Close split view", "关闭左右分屏")}
                                    </Dropdown.Item>
                                    <Dropdown.Separator className="dropSep" />
                                  </>
                                )}
                                <Dropdown.Item
                                  data-split-option-fork=""
                                  onSelect={() =>
                                    handleForkTask(task.id, {
                                      checkpointId: activeLeftCheckpoint?.id,
                                      openInSplit: true,
                                    })
                                  }
                                >
                                  <GitBranch size={15} />
                                  {local(
                                    "Fork & open on right",
                                    "分叉并在右侧分屏打开",
                                  )}
                                </Dropdown.Item>
                                {taskBookmarks.length > 0 && (
                                  <>
                                    <Dropdown.Separator className="dropSep" />
                                    <div className="splitMenuHead">
                                      {local(
                                        "Compare with bookmark",
                                        "与本窗口书签对比",
                                      )}
                                    </div>
                                    {taskBookmarks.map((cp) => (
                                      <Dropdown.Item
                                        key={cp.id}
                                        data-split-option-bookmark={cp.id}
                                        onSelect={() =>
                                          handleOpenInSplit({
                                            kind: "bookmark",
                                            taskId: task.id,
                                            checkpointId: cp.id,
                                          })
                                        }
                                      >
                                        <Bookmark size={14} />
                                        {cp.bookmarkName}
                                      </Dropdown.Item>
                                    ))}
                                  </>
                                )}
                                {otherSplitCandidates.length > 0 && (
                                  <>
                                    <Dropdown.Separator className="dropSep" />
                                    <div className="splitMenuHead">
                                      {local(
                                        "Open another view on right",
                                        "在右侧打开其他界面",
                                      )}
                                    </div>
                                    {otherSplitCandidates.slice(0, 8).map((cand) => (
                                      <Dropdown.Item
                                        key={cand.id}
                                        data-split-option-task={cand.id}
                                        onSelect={() =>
                                          handleOpenInSplit({
                                            kind: "task",
                                            taskId: cand.id,
                                          })
                                        }
                                      >
                                        <PanelsTopLeft size={14} />
                                        {displayName(cand)}
                                      </Dropdown.Item>
                                    ))}
                                  </>
                                )}
                              </Dropdown.Content>
                            </Dropdown.Portal>
                          </Dropdown.Root>
                          <button
                            type="button"
                            className="surfacePillBtn"
                            data-surface-share=""
                            aria-label={local("Share", "分享")}
                            title={local(
                              "Download standalone interactive .html page",
                              "一键脱敏导出独立可交互 .html 小网页",
                            )}
                            onClick={() =>
                              void handleShareTask(
                                leftRenderedTask,
                                activeLeftCheckpoint?.bookmarkName,
                              )
                            }
                          >
                            <Share2 size={14} />
                            <span>{local("Share", "分享")}</span>
                          </button>
                          <IconButton
                            data-surface-pin=""
                            label={pinLabel}
                            {...bind("pin")}
                          >
                            {task.pin || pinnedScene ? (
                              <PinOff size={16} />
                            ) : (
                              <Pin size={16} />
                            )}
                          </IconButton>
                          {plan && (
                            <IconButton
                              className="narrow"
                              label={tr("查看日程")}
                              onClick={() => show("timeline")}
                            >
                              <CalendarDays size={16} />
                            </IconButton>
                          )}
                          <Dropdown.Root>
                            <Dropdown.Trigger asChild>
                              <button
                                type="button"
                                className="icon"
                                data-surface-more=""
                                aria-label={tr("更多选项")}
                              >
                                <Ellipsis size={16} />
                              </button>
                            </Dropdown.Trigger>
                            <Dropdown.Portal>
                              <Dropdown.Content
                                align="end"
                                sideOffset={6}
                                className="drop"
                              >
                                <Dropdown.Item
                                  onSelect={() => show("bookmarks")}
                                >
                                  <Bookmark />
                                  {local("Bookmarks & history", "书签与历史节点")}
                                </Dropdown.Item>
                                <Dropdown.Item
                                  onSelect={() =>
                                    handleForkTask(task.id, {
                                      checkpointId: activeLeftCheckpoint?.id,
                                    })
                                  }
                                >
                                  <GitBranch />
                                  {local("Fork view", "分叉当前界面")}
                                </Dropdown.Item>
                                <Dropdown.Item
                                  onSelect={() =>
                                    void handleShareTask(
                                      leftRenderedTask,
                                      activeLeftCheckpoint?.bookmarkName,
                                    )
                                  }
                                >
                                  <Share2 />
                                  {local("Share standalone HTML", "分享独立网页 (.html)")}
                                </Dropdown.Item>
                                <Dropdown.Separator className="dropSep" />
                                <Dropdown.Item {...bind("pin")}>
                                  {task.pin || pinnedScene ? <PinOff /> : <Pin />}
                                  {task.pin || pinnedScene
                                    ? local("Unpin", "取消固定")
                                    : local("Pin to favorites", "固定到常用")}
                                </Dropdown.Item>
                                <Dropdown.Item {...bind("rename")}>
                                  <SquarePen />
                                  {command("rename").label}
                                </Dropdown.Item>
                                <Dropdown.Item {...bind("archive")}>
                                  <Archive />
                                  {closeTask}
                                </Dropdown.Item>
                              </Dropdown.Content>
                            </Dropdown.Portal>
                          </Dropdown.Root>
                        </div>
                      )}
                      {task?.forkedFrom && (
                        <div
                          className="forkOriginBar"
                          data-forked-from={task.forkedFrom.taskId}
                        >
                          <GitBranch size={13} />
                          {s.tasks.some((x) => x.id === task.forkedFrom!.taskId) ? (
                            <button
                              type="button"
                              className="forkOriginLink"
                              data-forked-from-link={task.forkedFrom.taskId}
                              onClick={() => go(task.forkedFrom!.taskId)}
                            >
                              {local("Forked from: ", "分叉自：")}
                              {task.forkedFrom.title}
                              {task.forkedFrom.label
                                ? ` · ${task.forkedFrom.label}`
                                : ""}
                            </button>
                          ) : (
                            <span
                              className="forkOriginDeleted"
                              data-forked-from-deleted="true"
                            >
                              {local("Forked from: ", "分叉自：")}
                              {task.forkedFrom.title}
                              {task.forkedFrom.label
                                ? ` · ${task.forkedFrom.label}`
                                : ""}
                            </span>
                          )}
                        </div>
                      )}
                      {task && taskBookmarks.length > 0 && (
                        <div
                          className="bookmarkCapsuleStrip"
                          data-bookmark-strip=""
                          aria-label={local("Named bookmarks", "命名书签")}
                        >
                          <span className="bmStripLabel">
                            <Bookmark size={12} />
                            {local("Bookmarks", "书签")}
                          </span>
                          {taskBookmarks.map((cp) => {
                            const isSelected = activeLeftCheckpoint?.id === cp.id;
                            return (
                              <button
                                key={cp.id}
                                type="button"
                                className={
                                  "bmCapsule" + (isSelected ? " active" : "")
                                }
                                data-bookmark-pill={cp.id}
                                aria-pressed={isSelected}
                                onClick={() =>
                                  isSelected
                                    ? setLeftPreview(null)
                                    : setLeftPreview({
                                        taskId: task.id,
                                        checkpointId: cp.id,
                                      })
                                }
                              >
                                {cp.bookmarkName}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            className="bmCapsuleManage"
                            data-bookmark-manage=""
                            onClick={() => show("bookmarks")}
                          >
                            <Plus size={12} />
                            {local("Manage", "管理")}
                          </button>
                        </div>
                      )}
                      {task && activeLeftCheckpoint && (
                        <div
                          className="bookmarkPreviewBanner"
                          role="status"
                          data-bookmark-preview-banner=""
                        >
                          <div className="bmPreviewText">
                            <Bookmark size={15} />
                            <span>
                              {activeLeftCheckpoint.bookmarkName
                                ? local(
                                    `Viewing bookmark: ${activeLeftCheckpoint.bookmarkName}`,
                                    `正在查看书签：${activeLeftCheckpoint.bookmarkName}`,
                                  )
                                : local(
                                    `Viewing snapshot: ${activeLeftCheckpoint.summary}`,
                                    `正在查看历史快照：${activeLeftCheckpoint.summary}`,
                                  )}
                            </span>
                          </div>
                          <div className="bmPreviewActions">
                            <button
                              type="button"
                              className="primary bmPreviewBtn"
                              data-bookmark-exit-preview=""
                              onClick={() => setLeftPreview(null)}
                            >
                              {local("Back to latest", "返回最新状态")}
                            </button>
                            <button
                              type="button"
                              className="secondary bmPreviewBtn"
                              data-bookmark-fork=""
                              onClick={() =>
                                handleForkTask(task.id, {
                                  checkpointId: activeLeftCheckpoint.id,
                                })
                              }
                            >
                              <GitBranch size={13} />
                              {local("Fork from bookmark", "从此书签分叉")}
                            </button>
                            <button
                              type="button"
                              className="secondary bmPreviewBtn"
                              data-bookmark-split-compare=""
                              onClick={() => {
                                const cpId = activeLeftCheckpoint.id;
                                setLeftPreview(null);
                                handleOpenInSplit({
                                  kind: "bookmark",
                                  taskId: task.id,
                                  checkpointId: cpId,
                                });
                              }}
                            >
                              <Columns2 size={13} />
                              {local("Compare in split", "在分屏中对比")}
                            </button>
                          </div>
                        </div>
                      )}
                      {activeCrossAppReturn && (
                        <div
                          className="crossAppBanner"
                          data-cross-app-return="true"
                          data-from-task-id={activeCrossAppReturn.fromTaskId}
                          role="region"
                          aria-label={local("Cross-app navigation", "跨应用返回路径")}
                        >
                          <button
                            type="button"
                            className="secondary crossAppBackBtn"
                            onClick={handleCrossAppBack}
                          >
                            <ArrowLeft size={15} />
                            {local(
                              `Back to ${activeCrossAppReturn.fromTitle}`,
                              `返回上一应用：${activeCrossAppReturn.fromTitle}`,
                            )}
                          </button>
                          <span className="crossAppMeta">
                            {local(
                              `Opened from ${activeCrossAppReturn.fromTitle}`,
                              `由「${activeCrossAppReturn.fromTitle}」跳转而来`,
                            )}
                            {typeof activeCrossAppReturn.params?.search ===
                              "string" &&
                              activeCrossAppReturn.params.search && (
                                <span className="stBadge">
                                  {local("Filter:", "预设筛选：")}{" "}
                                  {activeCrossAppReturn.params.search}
                                </span>
                              )}
                          </span>
                        </div>
                      )}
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
                    </div>
                  )}
                </div>
              </div>
              {isSplitOpen && rightRenderedTask && rightLiveTask && (
                <>
                  <div
                    className="splitResizer"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={local("Resize split panes", "拖拽调整分屏宽度")}
                    data-split-resizer=""
                    onPointerDown={handleStartSplitResize}
                    onDoubleClick={() => setSplitRatio(0.5)}
                  />
                  <div
                    className={
                      "splitPane splitPaneRight" +
                      (effectiveFocusedPane === "right" ? " focused" : "") +
                      (mobileSplitTab !== "right" ? " mobileHidden" : "")
                    }
                    data-split-pane="right"
                    data-pane-focused={String(effectiveFocusedPane === "right")}
                    style={{
                      flexBasis: `${((1 - splitRatio) * 100).toFixed(2)}%`,
                    }}
                    onMouseDown={() => {
                      if (focusedPane !== "right") setFocusedPane("right");
                    }}
                  >
                    <div
                      className="splitPaneHeader"
                      data-split-pane-header="right"
                    >
                      <div className="splitPaneTitle">
                        {rightCheckpoint && <Bookmark size={13} />}
                        <strong>
                          {rightCheckpoint?.bookmarkName
                            ? `${displayName(rightLiveTask)} · ${rightCheckpoint.bookmarkName}`
                            : displayName(rightRenderedTask)}
                        </strong>
                        {rightCheckpoint && (
                          <span className="splitBookmarkTag">
                            {local("Bookmark", "书签对比")}
                          </span>
                        )}
                      </div>
                      <div className="splitPaneControls">
                        {rightCheckpoint && (
                          <button
                            type="button"
                            className="secondary bmMiniBtn"
                            data-split-right-fork=""
                            onClick={() =>
                              handleForkTask(rightLiveTask.id, {
                                checkpointId: rightCheckpoint.id,
                                openInSplit: true,
                              })
                            }
                          >
                            <GitBranch size={13} />
                            {local("Fork", "分叉")}
                          </button>
                        )}
                        <IconButton
                          data-split-swap=""
                          label={local("Swap left and right", "交换左右")}
                          onClick={handleSwapSplit}
                        >
                          <ArrowLeftRight size={15} />
                        </IconButton>
                        <IconButton
                          data-split-close=""
                          label={local("Close split view", "关闭分屏")}
                          onClick={handleCloseSplit}
                        >
                          <X size={15} />
                        </IconButton>
                      </div>
                    </div>
                    <div className="scroller" ref={rightScroller}>
                      <div
                        className={
                          rightRenderedTask.kind === "mini"
                            ? "inner studioInner"
                            : "inner"
                        }
                      >
                        {renderSurfaceBody(
                          rightRenderedTask,
                          makeTaskUpdate(
                            rightLiveTask.id,
                            Boolean(rightCheckpoint),
                          ),
                          rightCheckpoint
                            ? `right-bm:${rightCheckpoint.id}:`
                            : "right:",
                          rightScroller,
                          false,
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
            {leftRenderedTask && (
              <footer>
                {focusedLiveTask && (
                  <ConversationButton
                    task={focusedLiveTask}
                    open={() => readConversation(focusedLiveTask)}
                  />
                )}
                {composer()}
              </footer>
            )}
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
      {hasMultiPa && overlay === "team" && (
        <Lazy>
          <TeamPanel
            team={team}
            close={close}
            mode={mode}
            s={s}
            proposal={proposal}
            canSwitch={saved && !review && !queue.revision}
            busy={busy}
            soul={() => show("personal")}
            clear={() => {
              if (proposal)
                update((n) => {
                  const t = n.tasks.find((x) => x.id === proposal.source);
                  if (t?.input === proposal.original) t.input = "";
                  if (!proposal.source && n.goal === proposal.original) n.goal = "";
                });
              propose(undefined);
            }}
          />
        </Lazy>
      )}
      {(overlay === "paCreate" || overlay === "paEdit") && (
        <Lazy>
          <PaProfileModal
            mode={overlay === "paCreate" ? "create" : "edit"}
            profiles={team.directory.profiles}
            currentProfile={team.me}
            canSwitch={canSwitchPa}
            hasMultiPa={hasMultiPa}
            onOpenTeam={openTeam}
            close={close}
          />
        </Lazy>
      )}
      {overlay === "sidebar" && (
        <Modal title={tr("任务导航")} kind="drawer" close={close}>
          {renderSidebar(true)}
        </Modal>
      )}
      {overlay === "services" && (
        <Lazy>
          <Connections close={close} update={update} />
        </Lazy>
      )}
      {overlay === "showcase" && (
        <Lazy>
          <ShowcasePanel
            close={close}
            task={task}
            busy={busy}
            extensionsIds={extensions.ids()}
            storageState={storageState}
            onEnableSqlite={async () => {
              const ok = await storageController.setServerMode(true, s);
              if (ok)
                setStorageNotice(
                  local("Local auto-save enabled", "已启用本地自动保存"),
                );
              return ok;
            }}
            onRunPrompt={(prompt) => queue.submit(prompt, "", "queue", true)}
            onRunDemoStream={(prompt) => {
              const targetStream: StreamMode = testDemoUi
                ? "demo-stream"
                : "stream";
              saveStreamMode(targetStream);
              setStreamMode(targetStream);
              update(openHome);
              setTimeout(() => queue.submit(prompt, "", "queue", true), 30);
            }}
            onOpenServices={() => openSettings("connections")}
            onOpenPin={() => {
              setPinIntervalDraft(defaultPinRefresh);
              if (task) show("pin");
            }}
            update={update}
          />
        </Lazy>
      )}
      {(overlay === "commands" || overlay === "help") && (
        <Commands
          key={overlay}
          actions={
            overlay === "help" ? actions : actions.filter((a) => a.id !== "palette")
          }
          help={overlay === "help"}
          close={close}
        />
      )}
      {overlay === "transcript" && viewedTask && (
        <Transcript
          task={viewedTask}
          close={() => show(viewed?.past ? "history" : null)}
        />
      )}
      {overlay === "bookmarks" && task && (
        <Lazy>
          <BookmarkHistoryModal
            task={task}
            activePreviewId={activeLeftCheckpoint?.id}
            onSaveBookmark={(name) => {
              update((n) => {
                const cur = n.tasks.find((x) => x.id === task.id);
                if (cur) bookmarkTaskState(cur, name);
              });
            }}
            onBookmarkStep={(checkpointId, name) => {
              update((n) => {
                const cur = n.tasks.find((x) => x.id === task.id);
                if (cur) bookmarkTaskState(cur, name, checkpointId);
              });
            }}
            onRenameBookmark={(checkpointId, nextName) => {
              update((n) => {
                const cur = n.tasks.find((x) => x.id === task.id);
                if (cur) renameTaskBookmark(cur, checkpointId, nextName);
              });
            }}
            onRemoveBookmark={(checkpointId) => {
              if (leftPreview?.checkpointId === checkpointId) {
                setLeftPreview(null);
              }
              if (
                splitRight?.kind === "bookmark" &&
                splitRight.checkpointId === checkpointId
              ) {
                handleCloseSplit();
              }
              update((n) => {
                const cur = n.tasks.find((x) => x.id === task.id);
                if (cur) removeTaskBookmark(cur, checkpointId);
              });
            }}
            onPreviewCheckpoint={(checkpointId) => {
              setLeftPreview({ taskId: task.id, checkpointId });
              setFocusedPane("left");
              setMobileSplitTab("left");
            }}
            onForkCheckpoint={(checkpointId) => {
              handleForkTask(task.id, { checkpointId });
            }}
            onCompareCheckpoint={(checkpointId) => {
              handleOpenInSplit({
                kind: "bookmark",
                taskId: task.id,
                checkpointId,
              });
            }}
            close={close}
          />
        </Lazy>
      )}
      {overlay === "history" && (
        <Modal title={history} close={close}>
          <div className="recents historyList">
            {archived.map((t) => (
              <div className="past" key={t.id}>
                {row(t)}
                <ConversationButton
                  task={t}
                  open={() => readConversation(t, true)}
                  compact
                />
              </div>
            ))}
            {!archived.length && <p>{local("No closed apps", "暂无关闭的应用")}</p>}
          </div>
        </Modal>
      )}
      {overlay === "serviceStore" && (
        <Lazy>
          <ServiceStoreModal close={close} />
        </Lazy>
      )}
      {overlay === "settings" && (
        <Lazy>
          <RuntimeSettingsPanel
            initialTab={settingsTab}
            close={close}
            onSignedOut={() => setAuthLocked(true)}
            onRuntimeUpdated={(snap: RuntimeSettingsSnapshot) => {
              clearAgentModelCatalogCache();
              setStatusTick((n) => n + 1);
              setAgentPool({
                agents: snap.agents,
                enabledAgentIds: snap.enabledAgentIds,
                defaultAgentId: snap.defaultAgentId ?? snap.effectiveAgentId,
              });
              setAllowedLocalDirs(snap.localFiles.allowedDirs ?? []);
            }}
            currentProfile={team.me}
            currentProfileIndex={meIndex}
            workspace={s}
            onEditProfile={() => show("paEdit")}
            policy={queue.policy}
            onSelectPolicy={queue.select}
            defaultPinRefresh={defaultPinRefresh}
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
            busy={busy}
            saved={saved}
            hasReview={!!review}
            hasSoul={hasSoul}
            hasHarness={hasHarness}
            testDemoUi={testDemoUi}
            storageState={storageState}
            storageNotice={storageNotice}
            onMigrateStorage={async () => {
              const rep = await storageController.migrateToServer();
              setStorageNotice(
                rep.ok
                  ? local(
                      `Synced to local database (v${rep.version})`,
                      `已同步到本地保存 (v${rep.version})`,
                    )
                  : local("Sync failed", "同步失败"),
              );
            }}
            onToggleStorage={async () => {
              const nextEnabled = storageState.mode !== "server";
              const ok = await storageController.setServerMode(nextEnabled, s);
              if (ok) {
                setStorageNotice(
                  nextEnabled
                    ? local("Automatic local save enabled", "已启用本地自动保存")
                    : local("Browser-only storage", "仅浏览器存储"),
                );
              }
            }}
            onOpenOverlay={(next) => show(next)}
            update={update}
          />
        </Lazy>
      )}
      {overlay === "pin" && task && (
        <Modal title={local("Pin", "固定") + " · " + displayName(task)} close={close}>
          <div className="settingsList">
            {task.kind === "mini" && task.mcpConnector && (
              <label className="row between">
                <span>{local("Background auto-refresh", "后台自动刷新")}</span>
                <select
                  aria-label={local("Background auto-refresh", "后台自动刷新")}
                  data-pin-modal-interval=""
                  value={pinIntervalDraft}
                  onChange={(e) =>
                    setPinIntervalDraft(e.target.value as PinRefreshInterval)
                  }
                >
                  <option value="off">{local("Off (default)", "关闭（默认）")}</option>
                  <option value="1m">1m</option>
                  <option value="5m">5m</option>
                  <option value="15m">15m</option>
                </select>
              </label>
            )}
            {([defaultPin(task).kind, "task", "view"] as const)
              .filter(
                (k, i, a) => a.indexOf(k) === i && (k !== "view" || !!readKey(task)),
              )
              .map((k) => (
                <button
                  key={k}
                  onClick={() => {
                    const chosenInterval = pinIntervalDraft;
                    const taskIdToPin = task.id;
                    const isMcpMini = Boolean(task.kind === "mini" && task.mcpConnector);
                    update((n) => {
                      const cur = active(n);
                      cur.pin =
                        k === "view"
                          ? { kind: k, read: readKey(task) }
                          : {
                              kind: k,
                              ...(isMcpMini ? { refresh: { interval: chosenInterval } } : {}),
                            };
                      if (cur.kind === "mini") recordPinTrace(cur, k);
                    });
                    if (isMcpMini) {
                      void loadPinnedRefresh().then((mod) => {
                        update((n) => {
                          const target = n.tasks.find(
                            (x): x is MiniTask => x.kind === "mini" && x.id === taskIdToPin,
                          );
                          if (target?.pin) {
                            mod.setPinnedRefreshInterval(target, chosenInterval);
                          }
                        });
                      });
                    }
                    setPinIntervalDraft("off");
                    close();
                  }}
                >
                  {k === "view" ? (
                    <RefreshCw />
                  ) : k === "app" ? (
                    <PanelsTopLeft />
                  ) : (
                    <Pin />
                  )}
                  {
                    {
                      view: local("Refresh on open", "打开时刷新"),
                      app: local("App with records", "应用及记录"),
                      task: local("Resume task", "继续当前任务"),
                    }[k]
                  }
                  {k === defaultPin(task).kind && (
                    <small>{local("Default", "默认")}</small>
                  )}
                </button>
              ))}
          </div>
          {task.kind === "discover" && readKey(task) && (
            <p>
              {task.mode === "mock"
                ? tr("离线模拟")
                : local(
                    "Refresh sends this query on each open",
                    "刷新会在每次打开时发送此查询",
                  )}{" "}
              · {Object.values(JSON.parse(readKey(task)!)[1].args).join(" · ")}
            </p>
          )}
        </Modal>
      )}
      {hasSoul && (overlay === "personal" || overlay === "library") && (
        <Lazy>
          <PersonalCenter
            library={overlay === "library"}
            s={s}
            update={update}
            close={close}
            control={reflection}
            onOpenHarness={hasHarness ? () => show("harness") : undefined}
          />
        </Lazy>
      )}
      {authLocked && (
        <Lazy>
          <AuthUnlockModal
            onUnlocked={(status: AuthStatusInfo) => {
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
                        hydratingRef.current = true;
                        agent.setState(hydrated);
                        setSaved(true);
                      } catch {}
                    }
                  });
              }
            }}
          />
        </Lazy>
      )}
      {hasHarness && overlay === "harness" && (
        <Lazy>
          <HarnessPanel close={close} />
        </Lazy>
      )}
      {overlay === "timeline" && task?.kind === "plan" && (
        <Modal title={tr("日程预览")} kind="agendaModal" close={close}>
          <Lazy>
            <Timeline s={s} p={task} update={update} close={close} />
          </Lazy>
        </Modal>
      )}
      {overlay === "goal" && (
        <Modal title={command("goal").label} close={close}>
          <button
            className="secondary"
            onClick={() => {
              update((n) => {
                const t = n.tasks.find(
                  (x) => x.kind === "flow" && !x.saved && x.title === meeting.title,
                );
                if (t) openTask(n, t.id);
                else compose(n, meeting, "手动");
              });
              close();
            }}
          >
            <Route />
            {tr("规划参会")}
          </button>
          <div className="habitBar">{quick(true)}</div>
          <details className="manualFlow">
            <summary>{tr("手动组合服务 · 不调用模型")}</summary>
            <div className="flowActions">
              {(Object.keys(stepNames) as Step[]).map((step) => (
                <label key={step}>
                  <input
                    type="checkbox"
                    checked={steps.includes(step)}
                    disabled={
                      busy ||
                      (steps.includes("save") && (step === "inbox" || step === "agenda"))
                    }
                    onChange={(e) =>
                      chooseSteps(
                        e.target.checked
                          ? Array.from(
                              new Set<Step>([
                                ...steps,
                                ...(step === "save"
                                  ? (["inbox", "agenda"] as const)
                                  : []),
                                step,
                              ]),
                            )
                          : steps.filter((x) => x !== step),
                      )
                    }
                  />
                  {stepNames[step]}
                </label>
              ))}
            </div>
            <button
              className="secondary"
              disabled={busy || !steps.length}
              onClick={() => {
                update((n) =>
                  compose(
                    n,
                    {
                      ...meeting,
                      title: steps.map((k) => stepNames[k]).join(" · "),
                      steps,
                    },
                    "手动",
                  ),
                );
                chooseSteps([]);
                close();
              }}
            >
              {tr("创建组合任务")}{" "}
            </button>
          </details>
          <div className="examples">
            {examples.map((eg, i) => (
              <button
                key={eg}
                disabled={busy}
                onClick={() => {
                  update(openHome);
                  close();
                  queue.submit(eg, "", "queue", true);
                }}
              >
                {i < promptList.length ? (
                  <PanelsTopLeft />
                ) : i === 3 ? (
                  <CirclePlus />
                ) : (
                  <CalendarClock />
                )}
                <span>{eg}</span>
                <ChevronRight />
              </button>
            ))}
          </div>
        </Modal>
      )}
      {overlay === "about" && (
        <Lazy>
          <ModePicker
            mode={mode}
            streamMode={streamMode}
            chooseStream={(nextStream) => {
              setStreamMode(nextStream);
              saveStreamMode(nextStream);
            }}
            onOpenRuntimeSettings={() => openSettings("agents")}
            close={close}
            choose={(value) => {
              setMode(value);
              try {
                localStorage.setItem(modeKey, value);
              } catch {
                setSaved(false);
              }
              close();
            }}
          />
        </Lazy>
      )}
      {review && !overlay && (
        <Modal title={tr("确认待办改动")} close={() => queue.resolve(false)}>
          <p className="changes">{review.review}</p>
          <div className="actions">
            <button className="secondary" onClick={() => queue.resolve(false)}>
              {tr("取消")}{" "}
            </button>
            <button className="primary" onClick={() => queue.resolve(true)}>
              {tr("确认改动")}{" "}
            </button>
          </div>
        </Modal>
      )}
      {overlay === "reset" && (
        <Modal title={tr("恢复示例数据？")} close={close}>
          <p>
            {tr(
              "此浏览器中的任务、个人智能设置、记忆、场景、小应用及其记录、日程、待办和草稿都将替换为初始示例，无法撤销。WSL 上的 MCP 示例日历和服务授权不变。",
            )}{" "}
          </p>
          <div className="actions">
            <button className="secondary" onClick={close}>
              {tr("取消")}{" "}
            </button>
            <button
              className="danger"
              onClick={() => {
                try {
                  clearTemplates();
                } catch {}
                queue.early.clear();
                update((n) => Object.assign(n, seed()));
                close();
              }}
            >
              {tr("确认恢复")}{" "}
            </button>
          </div>
        </Modal>
      )}
      {overlay === "rename" && (
        <Modal title={command("rename").label} close={close}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (rename.trim()) {
                update((n) => {
                  const t = active(n);
                  if (t.kind === "list") t.title = rename.trim();
                  else t.alias = rename.trim();
                });
                close();
              }
            }}
          >
            <input
              className="field"
              value={rename}
              aria-label={local("Name", "名称")}
              autoFocus
              maxLength={50}
              onChange={(e) => setRename(e.target.value)}
            />
            <div className="actions">
              <button className="primary" disabled={!rename.trim()}>
                {tr("保存")}{" "}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
