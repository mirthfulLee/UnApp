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
  CalendarClock,
  CalendarDays,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CirclePlus,
  ClipboardList,
  Command,
  Ellipsis,
  GitFork,
  History,
  Keyboard,
  Library,
  ListChecks,
  MapPinned,
  Menu,
  PanelLeft,
  PanelsTopLeft,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Route,
  Search,
  Settings,
  ShoppingBag,
  Sparkles,
  SquarePen,
  TriangleAlert,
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
import { clearTemplates } from "./templates";
import {
  chooseLanguage,
  getLanguage,
  local,
  subscribeLanguage,
  tr,
} from "./i18n";
import { useReflection } from "./useReflection";
import { useViewport } from "./useViewport";
import { useAgent } from "./runtime/agentContext";
import {
  active,
  openTask,
  seed,
  setWindowAgent,
  type PinRefreshInterval,
  type Task,
  type WindowModelSelection,
  type Workspace,
} from "./model";
import { adoptWorkspaceBaseline, saveWorkspace, readOnly } from "./agent";
import { migrate } from "./scenes";
import { hydrateChoices, onChoicesSaved } from "./uiChoices";
import { storageController, type StorageControllerState } from "./storage/index";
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
  labels,
  post,
  savedStreamMode,
  saveStreamMode,
  statuses,
  type Mode,
  type StreamMode,
} from "./protocol";
import {
  resolveWindowAgentState,
  type AgentPoolSnapshot,
} from "./agentCatalogUi";
import { ModePicker, modeKey, savedMode } from "./ModePicker";
import { IconButton, Modal, type Update } from "./ui";
import { Studio } from "./StudioView";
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
const AuthUnlockModal = lazy(() =>
  import("./AuthUnlockModal").then((m) => ({ default: m.AuthUnlockModal })),
);
const Lazy = ({ children }: { children: ReactNode }) => (
  <Suspense fallback={null}>{children}</Suspense>
);

type Overlay =
  | "team"
  | "library"
  | "transcript"
  | "sidebar"
  | "settings"
  | "commands"
  | "help"
  | "pin"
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

const shortcuts = { repos: GitFork, web: Search, nav: MapPinned, shop: ShoppingBag };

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
  const currentLang = useSyncExternalStore(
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
  const [epoch, reopen] = useState(0);
  const [rename, setRename] = useState("");
  const [steps, chooseSteps] = useState<Step[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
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
                "Version conflict (409): workspace changed elsewhere. Reload to sync.",
                "版本冲突 (409)：工作区已在别处更新，请刷新同步。",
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
    return {
      ...(resolved.effectiveAgentId ? { agentId: resolved.effectiveAgentId } : {}),
      ...(modelId ? { modelId } : {}),
      ...(effort ? { effort } : {}),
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
  const viewedTask = s.tasks.find((t) => t.id === viewed?.id);
  const readConversation = (t: Task, past = false) => {
    view({ id: t.id, past });
    show("transcript");
  };
  const plan = task?.kind === "plan";
  const update: Update = queue.edit;
  const close = () => show(null);

  function go(id: string) {
    const op = crypto.randomUUID();
    beginUi(op);
    markUi(op, "render");
    requestAnimationFrame(() => finishUi(op, "reopen"));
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

  const currentStoredWindowAgentId = task ? task.agentId : s.draftAgentId;
  const windowAgentState = resolveWindowAgentState(
    currentStoredWindowAgentId,
    agentPool,
  );
  const selectWindowAgent = (nextAgentId: string) => {
    update((n) => {
      const cur = active(n);
      setWindowAgent(n, cur?.id, nextAgentId);
    });
  };
  const composer = () => (
    <Composer
      s={s}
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
              disabled: busy,
              onSelectAgent: selectWindowAgent,
              onManageAgents: () => openSettings("agents"),
            }
          : undefined
      }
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

  const workspace = local("Workspace", "工作区");
  const pinned = local("Pinned", "已固定");
  const history = local("History", "历史记录");
  const opened = s.tasks.filter((t) => !t.archived);
  const ordered = [...opened].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const archived = historyOf(s);
  const pins = s.tasks.filter((t) => t.pin);
  const hasRefreshablePins = pins.some(isRefreshablePin);
  const scenes = hasSoul ? s.personal.scenes.filter((x) => x.pinned) : [];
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
  const pinLabel = task?.pin || pinnedScene ? tr("取消固定") : local("Pin", "固定");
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
      label: tr("新任务"),
      run: () => {
        update(openHome);
        close();
        focus();
      },
    },
    { id: "focus", label: local("Focus PA input", "聚焦 PA 输入"), key: "/", run: focus },
    {
      id: "previous",
      label: local("Previous app", "上一个应用"),
      key: "ArrowUp",
      run: () => cycle(-1),
      disabled: opened.length < (task ? 2 : 1),
    },
    {
      id: "next",
      label: local("Next app", "下一个应用"),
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
    ...(hasMultiPa
      ? [{ id: "team", label: local("Switch PA", "切换 PA"), run: openTeam }]
      : []),
    openAction("history", history),
    { id: "settings", label: settings, run: () => openSettings("general") },
    {
      id: "agents",
      label: local("Manage agents", "管理候选 Agent"),
      run: () => openSettings("agents"),
    },
    ...(hasSoul
      ? [openAction("personal", tr("个人智能")), openAction("library", tr("场景库"))]
      : []),
    ...(hasHarness
      ? [openAction("harness", local("Harness evolution", "Harness 自演化"))]
      : []),
    {
      id: "services",
      label: tr("MCP 服务"),
      run: () => openSettings("connections"),
    },
    ...(testDemoUi ? [openAction("about", tr("模型设置"), { disabled: busy })] : []),
    openAction("showcase", local("1-min Showcase", "1 分钟范式演示")),
    openAction("goal", local("Examples & services", "示例与服务")),
    openAction("help", help, { key: "?" }),
    ...s.tasks
      .filter((t) => t.pin || !t.archived)
      .map((t) => ({
        id: t.id,
        label: displayName(t),
        group: t.pin ? pinned : workspace,
        run: () => go(t.id),
      })),
    ...scenes.map((x) => ({
      id: x.id,
      label: x.name,
      group: pinned,
      disabled: !s.tasks.some((t) => t.id === x.original),
      run: () => go(x.original),
    })),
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
    return (
      <button
        key={t.id}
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
  }

  const nav = (
    <nav>
      <div className="brand">
        <img width="31" height="31" src="/mark.svg" alt="" />
        Personal Agent
      </div>
      <button className="new" {...bind("new")}>
        <Plus />
        {tr("新任务")}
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
              aria-label={local("Refresh all pinned", "全部刷新已固定视图")}
              title={local("Refresh all pinned", "全部刷新已固定视图")}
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
          <small>{local("Nothing pinned", "暂无固定项")}</small>
        )}
        <div className="spaceTitle">
          <h2>{workspace}</h2>
          <button {...bind("previous")} aria-label={command("previous").label}>
            <ChevronUp />
          </button>
          <button {...bind("next")} aria-label={command("next").label}>
            <ChevronDown />
          </button>
        </div>
        {ordered.map((t) => row(t))}
        {!opened.length && <small>{local("No open apps", "暂无活跃应用")}</small>}
      </div>
      <button {...bind("history")}>
        <History />
        {history}
      </button>
      <button {...bind("settings")}>
        <Settings />
        {settings}
      </button>
    </nav>
  );

  const language = (
    <select
      className="language"
      aria-label="Language / 语言"
      disabled={busy || !saved || !!review}
      value={currentLang}
      onChange={(e) => chooseLanguage(e.target.value)}
    >
      <option value="en">English</option>
      <option value="zh">{tr("简体中文")}</option>
    </select>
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

  return (
    <div
      className={"shell" + (closed ? " collapsed" : "")}
      data-viewport={viewport}
      data-extensions={extensions.ids().join(",") || "none"}
      data-storage={storageState.mode}
      data-storage-version={String(storageState.version)}
    >
      <Hotkeys actions={actions} blocked={!!overlay || !!review} />
      <aside>{nav}</aside>
      <main tabIndex={-1}>
        <header>
          <IconButton
            className="desktop"
            {...bind("sidebar")}
            label={closed ? tr("展开侧栏") : tr("收起侧栏")}
          >
            <PanelLeft />
          </IconButton>
          <IconButton className="mobile" {...bind("sidebar")} label={tr("打开侧栏")}>
            <Menu />
          </IconButton>
          {hasMultiPa && (
            <button
              className="paSwitch"
              title={team.me.role}
              aria-label={local("Switch PA", "切换 PA") + " · " + team.me.name}
              onClick={openTeam}
            >
              <span>{team.me.name}</span>
              {team.attention > 0 && <b>{team.attention}</b>}
              <ChevronDown />
            </button>
          )}
          <span className="crumb">{task ? workspace : local("New", "新建")}</span>
          {task && (
            <>
              <ChevronRight className="divider" size={14} />
              <strong className="crumbName">{displayName(task)}</strong>
            </>
          )}
          <span className="space" />
          <button
            className="showcaseBtn"
            data-showcase-trigger=""
            aria-label={local("1-min Showcase", "1 分钟范式演示")}
            title={local("1-minute zero-config paradigm tour", "1 分钟零配置范式体验")}
            onClick={command("showcase").run}
          >
            <Sparkles size={15} />
            <span>{local("Showcase", "范式演示")}</span>
          </button>
          {language}
          {testDemoUi ? (
            <button
              className="currentMode"
              disabled={busy}
              aria-label={tr("切换模型：") + labels[mode]}
              onClick={command("about").run}
            >
              {labels[mode]}
              <ChevronDown />
            </button>
          ) : (
            <IconButton
              label={local("Open settings", "打开设置")}
              data-header-settings-btn=""
              onClick={() => openSettings("general")}
            >
              <Settings />
            </IconButton>
          )}
          <IconButton className="mobile" label={tr("新任务")} {...bind("new")}>
            <Plus />
          </IconButton>
          {task && (
            <IconButton label={pinLabel} {...bind("pin")}>
              {task.pin || pinnedScene ? <PinOff /> : <Pin />}
            </IconButton>
          )}
          <span className={"save" + (saved ? "" : " error")}>
            {saved ? <CheckCheck /> : <TriangleAlert />}
            {saved ? tr("已保存到本机") : tr("仅本次有效")}
          </span>
          {plan && (
            <IconButton
              className="narrow"
              label={tr("查看日程")}
              onClick={() => show("timeline")}
            >
              <CalendarDays />
            </IconButton>
          )}
          <Dropdown.Root>
            <Dropdown.Trigger asChild>
              <button className="icon" aria-label={tr("更多选项")}>
                <Ellipsis />
              </button>
            </Dropdown.Trigger>
            <Dropdown.Portal>
              <Dropdown.Content align="end" sideOffset={6} className="drop">
                {task && (
                  <>
                    <Dropdown.Item {...bind("rename")}>
                      <SquarePen />
                      {command("rename").label}
                    </Dropdown.Item>
                    <Dropdown.Item {...bind("archive")}>
                      <Archive />
                      {closeTask}
                    </Dropdown.Item>
                  </>
                )}
                <Dropdown.Item {...bind("palette")}>
                  <Command />
                  {palette}
                </Dropdown.Item>
                <Dropdown.Item {...bind("help")}>
                  <Keyboard />
                  {help}
                </Dropdown.Item>
                <Dropdown.Item {...bind("settings")}>
                  <Settings />
                  {settings}
                </Dropdown.Item>
              </Dropdown.Content>
            </Dropdown.Portal>
          </Dropdown.Root>
        </header>
        <div className="columns">
          <section className="board" aria-label={tr("当前任务")}>
            <div className="scroller" ref={scroller}>
              {!displayTask ? (
                <div className="home">
                  <img width="48" height="48" src="/mark.svg" alt="" />
                  <h1>{local("What would you like to do?", "今天想做什么？")}</h1>
                  {composer()}
                  <PreparePanel queue={queue} mode={mode} />
                  {hasMultiPa &&
                    advisor &&
                    mode === "codex" &&
                    advisor.isTeamEnabled(team.directory.profiles, team.me.id) && (
                      <button className="coordHint" onClick={openTeam}>
                        {local(
                          "Solo by default · Collaborate on request or when needed",
                          "默认独立完成 · 按要求或确有需要时协作",
                        )}
                      </button>
                    )}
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
                  className={displayTask.kind === "mini" ? "inner studioInner" : "inner"}
                >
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
                        {typeof activeCrossAppReturn.params?.search === "string" &&
                          activeCrossAppReturn.params.search && (
                            <span className="stBadge">
                              {local("Filter:", "预设筛选：")}{" "}
                              {activeCrossAppReturn.params.search}
                            </span>
                          )}
                      </span>
                    </div>
                  )}
                  {displayTask.kind === "decision" ? (
                    hasMultiPa ? (
                      <Lazy>
                        <DecisionBoard task={displayTask} update={update} />
                      </Lazy>
                    ) : (
                      <div className="empty">
                        {local("Multi-PA extension is disabled.", "多 PA 扩展已关闭。")}
                      </div>
                    )
                  ) : displayTask.kind === "plan" ? (
                    <Lazy>
                      <Schedule
                        s={s}
                        p={displayTask}
                        update={update}
                        open={() => show("timeline")}
                      />
                    </Lazy>
                  ) : displayTask.kind === "discover" ? (
                    <Lazy>
                      <Explorer
                        key={displayTask.id + epoch}
                        task={displayTask}
                        update={update}
                      />
                    </Lazy>
                  ) : displayTask.kind === "mini" ? (
                    <Studio
                      key={displayTask.id}
                      task={displayTask}
                      viewport={viewport}
                      update={isStreamingSurface ? streamUpdate : update}
                      progressive={queue.progressiveId === displayTask.id}
                      streaming={isStreamingSurface}
                      streamOpCount={
                        isStreamingSurface ? queue.streaming?.opCount : undefined
                      }
                      onStopStream={isStreamingSurface ? queue.stop : undefined}
                      formDraft={queue.formDraft}
                      onDraftFieldChange={queue.markDraftField}
                      onClearFormDraft={queue.clearFormDraft}
                      onSelectedChange={queue.markSelected}
                      onSurfaceStateChange={queue.reportSurfaceState}
                      workspaceTargets={workspaceJumpTargets}
                      onOpenWorkspaceTask={handleOpenWorkspaceTask}
                      getScrollTop={() => scroller.current?.scrollTop ?? 0}
                      setScrollTop={(top) => {
                        if (scroller.current) scroller.current.scrollTop = top;
                      }}
                      windowAgentId={windowAgentState.effectiveAgentId}
                    />
                  ) : displayTask.kind === "flow" ? (
                    <Lazy>
                      <FlowBoard
                        key={displayTask.id}
                        task={displayTask}
                        update={update}
                      />
                    </Lazy>
                  ) : (
                    <Lazy>
                      <Checklist
                        key={displayTask.id}
                        list={displayTask}
                        update={update}
                      />
                    </Lazy>
                  )}
                </div>
              )}
            </div>
            {displayTask && (
              <footer>
                {task && (
                  <ConversationButton task={task} open={() => readConversation(task)} />
                )}
                {composer()}
              </footer>
            )}
          </section>
          {task?.kind === "plan" && (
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
      {overlay === "sidebar" && (
        <Modal title={tr("任务导航")} kind="drawer" close={close}>
          {nav}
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
              if (ok) setStorageNotice(local("SQLite enabled", "已启用 SQLite"));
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
      {overlay === "settings" && (
        <Lazy>
          <RuntimeSettingsPanel
            initialTab={settingsTab}
            close={close}
            onSignedOut={() => setAuthLocked(true)}
            onRuntimeUpdated={(snap: RuntimeSettingsSnapshot) => {
              setAgentPool({
                agents: snap.agents,
                enabledAgentIds: snap.enabledAgentIds,
                defaultAgentId: snap.defaultAgentId ?? snap.effectiveAgentId,
              });
            }}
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
