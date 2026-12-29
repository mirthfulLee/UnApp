import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Brain,
  Check,
  ChevronDown,
  Cpu,
  FolderOpen,
  Globe,
  KeyRound,
  Keyboard,
  Library,
  Lock,
  LogOut,
  Monitor,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Store,
  Trash2,
  X,
} from "lucide-react";
import {
  agentDisplayName,
  agentStatusLabel,
  agentSubtitle,
} from "./agentCatalogUi";
import { resolveProfileAvatar } from "./avatars";
import {
  clearPersistedAuthVault,
  logoutAccessSession,
  notifyAuthRequired,
} from "./authClient";
import { apiFetch, type SavedDesktopLink } from "./desktopLinkClient";
import { chooseLanguage, lang, local, tr } from "./i18n";
import type { Profile } from "./identity";
import type { PinRefreshInterval, Workspace } from "./model";
import { confirm, forget } from "./personal";
import type {
  ProviderStatusInfo,
  StreamProviderId,
  UnifiedAgentStatusInfo,
} from "./protocol";
import type { Policy } from "./queue";
import type { Service } from "./services/contracts";
import type { StorageControllerState } from "./storage/index";
import { clearTemplates } from "./templates";
import {
  fetchComputerUsePermissions,
  openComputerUsePermissionSettings,
  type ComputerUseConfigDto,
  type ComputerUsePermissionsDto,
} from "./computerUseClient";
import { IconButton, Modal, type Update } from "./ui";
import { ChoiceSettings } from "./UiChoices.tsx";
import "./runtimeSettings.css";

const ServiceStorePanel = lazy(() =>
  import("./ServiceStorePanel").then((m) => ({ default: m.ServiceStorePanel })),
);
const UiMetricsPanel = lazy(() =>
  import("./UiMetricsPanel").then((m) => ({ default: m.UiMetricsPanel })),
);
const AgentUsagePanel = lazy(() =>
  import("./AgentUsagePanel").then((m) => ({ default: m.AgentUsagePanel })),
);
const MobileCompanionSettings = lazy(() =>
  import("./MobileCompanionSettings").then((m) => ({
    default: m.MobileCompanionSettings,
  })),
);

export type SettingsTab =
  | "general"
  | "agents"
  | "computer-use"
  | "usage"
  | "connections"
  | "mobile"
  | "personalization";

type McpConnectorOverview = {
  id: Service;
  external: boolean;
  externalHost?: string;
  supportsTwoPhaseWrite: boolean;
  writeTools: string[];
};

export type RuntimeSettingsSnapshot = {
  activeAgentId: string;
  defaultAgentId: string;
  effectiveAgentId: string;
  enabledAgentIds: string[];
  activeProvider: StreamProviderId;
  effectiveProvider: StreamProviderId;
  envOverrides: {
    agent: boolean;
    provider: boolean;
    antigravityMode: boolean;
    antigravityModel: boolean;
    antigravityEffort: boolean;
    antigravityUrl: boolean;
    antigravityToken: boolean;
    agUiUrl: boolean;
    agUiToken: boolean;
    acpAgent: boolean;
    acpBin: boolean;
    acpModel: boolean;
    openaiBase: boolean;
    openaiModel: boolean;
    openaiKey: boolean;
    localFilesRoot: boolean;
  };
  antigravity: {
    mode: "cli" | "ag-ui";
    model: string;
    effort: "" | "low" | "medium" | "high" | "xhigh";
    endpointUrl: string;
    hasAuthToken: boolean;
    tokenSource: "env" | "config" | "none";
  };
  agUi: {
    endpointUrl: string;
    model: string;
    hasAuthToken: boolean;
    tokenSource: "env" | "config" | "none";
  };
  customAcp: {
    command: string;
    args: string[];
    model: string;
  };
  acp: {
    agentId: string;
    customCommand: string;
    customArgs: string[];
    model: string;
    installedCount: number;
    installedAgents: string[];
  };
  openaiCompatible: {
    apiBase: string;
    model: string;
    hasApiKey: boolean;
    keySource: "env" | "config" | "none";
  };
  localFiles: {
    configuredRoot: string | null;
    allowedDirs?: string[];
    effectiveLabel: string;
    mode: "custom" | "sample";
    source: "env" | "config" | "sample";
  };
  executionPolicy?: {
    allowScopedWorkspaceWrites: boolean;
    enableBackgroundMultiStepTasks: boolean;
  };
  computerUse?: ComputerUseConfigDto;
  isRemoteCompanion?: boolean;
  accessSecurity?: {
    mode: "loopback" | "token";
    required: boolean;
    authenticated: boolean;
    workspaceScope: string;
    unifiedScope: boolean;
  };
  vault?: {
    enabled: boolean;
    persistedMcpGrants: number;
    persistedGoogleTokens: number;
    scopes: number;
    corrupted: boolean;
  };
  agents: UnifiedAgentStatusInfo[];
  providers: Partial<Record<StreamProviderId, ProviderStatusInfo>>;
  mcpConnectors: McpConnectorOverview[];
};

async function fetchRuntimeSettings(): Promise<RuntimeSettingsSnapshot> {
  const res = await apiFetch("/api/runtime/settings", {
    method: "GET",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as RuntimeSettingsSnapshot & {
    detail?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail || local("Failed to load settings.", "无法读取设置。"),
    );
  }
  return data;
}

async function postRuntimeSettings(
  payload: Record<string, unknown>,
): Promise<RuntimeSettingsSnapshot> {
  const res = await apiFetch("/api/runtime/settings", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as RuntimeSettingsSnapshot & {
    detail?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail || local("Failed to save settings.", "无法保存设置。"),
    );
  }
  return data;
}

export type RuntimeSettingsPanelProps = {
  initialTab?: SettingsTab;
  onTabChange?: (tab: SettingsTab) => void;
  close: () => void;
  onSignedOut?: () => void;
  onCompanionDisconnected?: () => void;
  onCompanionOpenConnectGate?: (prefillUrl?: string) => void;
  onCompanionSwitchLink?: (link: SavedDesktopLink) => void;
  isRemoteCompanion?: boolean;
  onRuntimeUpdated?: (snap: RuntimeSettingsSnapshot) => void;
  currentProfile?: Profile;
  currentProfileIndex?: number;
  workspace?: Workspace;
  onEditProfile?: () => void;
  policy: Policy;
  onSelectPolicy: (p: Policy) => void;
  defaultPinRefresh: PinRefreshInterval;
  onSelectDefaultPinRefresh: (interval: PinRefreshInterval) => void;
  showContextUsage?: boolean;
  onToggleShowContextUsage?: (next: boolean) => void;
  enableSnapshots?: boolean;
  onToggleEnableSnapshots?: (next: boolean) => void;
  enableFork?: boolean;
  onToggleEnableFork?: (next: boolean) => void;
  busy: boolean;
  saved: boolean;
  hasReview: boolean;
  hasSoul: boolean;
  hasHarness: boolean;
  testDemoUi: boolean;
  storageState: StorageControllerState;
  storageNotice: string;
  onToggleStorage: () => Promise<void>;
  onOpenOverlay: (
    next:
      | "personal"
      | "library"
      | "harness"
      | "showcase"
      | "goal"
      | "help"
      | "reset"
      | "about",
  ) => void;
  update: Update;
};

export function RuntimeSettingsPanel({
  initialTab = "general",
  onTabChange,
  close,
  onSignedOut,
  onCompanionDisconnected,
  onCompanionOpenConnectGate,
  onCompanionSwitchLink,
  isRemoteCompanion,
  onRuntimeUpdated,
  currentProfile,
  currentProfileIndex = 0,
  workspace,
  onEditProfile,
  policy,
  onSelectPolicy,
  defaultPinRefresh,
  onSelectDefaultPinRefresh,
  showContextUsage = false,
  onToggleShowContextUsage,
  enableSnapshots = false,
  onToggleEnableSnapshots,
  enableFork = false,
  onToggleEnableFork,
  busy,
  saved,
  hasReview,
  hasSoul,
  hasHarness,
  testDemoUi,
  storageState,
  storageNotice,
  onToggleStorage,
  onOpenOverlay,
  update,
}: RuntimeSettingsPanelProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  const [data, setData] = useState<RuntimeSettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [cleared, setCleared] = useState("");
  const [showAllSubscriptions, setShowAllSubscriptions] = useState(false);
  const [newHabit, setNewHabit] = useState("");

  // Local agent optional tuning
  const [agModel, setAgModel] = useState("");
  const [agEffort, setAgEffort] = useState<
    "" | "low" | "medium" | "high" | "xhigh"
  >("");
  const [acpModel, setAcpModel] = useState("");

  // Remote: OpenAI-Compatible
  const [apiBase, setApiBase] = useState("");
  const [openaiModel, setOpenaiModel] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");

  // Remote: AG-UI Endpoint
  const [agUiUrl, setAgUiUrl] = useState("");
  const [agUiModel, setAgUiModel] = useState("");
  const [agUiTokenInput, setAgUiTokenInput] = useState("");

  // Remote/Custom: Custom Agent Command
  const [customCmd, setCustomCmd] = useState("");
  const [cuPermissions, setCuPermissions] =
    useState<ComputerUsePermissionsDto | null>(null);
  const [cuPermLoading, setCuPermLoading] = useState(false);
  const [cuAppDraft, setCuAppDraft] = useState("");
  const [customArgsText, setCustomArgsText] = useState("");
  const [customModel, setCustomModel] = useState("");

  // General: Allowed local folders
  const [localFilesRoot, setLocalFilesRoot] = useState("");

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const syncForm = (snap: RuntimeSettingsSnapshot) => {
    setData(snap);
    setAgModel(snap.antigravity.model);
    setAgEffort(snap.antigravity.effort);
    setAcpModel(snap.acp.model);
    setApiBase(snap.openaiCompatible.apiBase);
    setOpenaiModel(snap.openaiCompatible.model);
    setApiKeyInput("");
    setAgUiUrl(snap.agUi.endpointUrl);
    setAgUiModel(snap.agUi.model);
    setAgUiTokenInput("");
    setCustomCmd(snap.customAcp.command);
    setCustomArgsText(snap.customAcp.args.join(" "));
    setCustomModel(snap.customAcp.model);
    setLocalFilesRoot("");
  };

  const onRuntimeUpdatedRef = useRef(onRuntimeUpdated);
  onRuntimeUpdatedRef.current = onRuntimeUpdated;

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const snap = await fetchRuntimeSettings();
      syncForm(snap);
      onRuntimeUpdatedRef.current?.(snap);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Failed to load settings.", "无法读取设置。"),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const submitPatch = async (
    patch: Record<string, unknown>,
    successMsg: string,
  ) => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const updated = await postRuntimeSettings(patch);
      syncForm(updated);
      onRuntimeUpdatedRef.current?.(updated);
      setNotice(successMsg);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Failed to save settings.", "保存设置失败。"),
      );
    } finally {
      setSaving(false);
    }
  };

  const agents = data?.agents ?? [];
  const enabledIds = data?.enabledAgentIds ?? [];
  const enabledSet = new Set(enabledIds);
  const defaultAgentId = data?.defaultAgentId ?? data?.effectiveAgentId ?? "codex";

  const subscriptions = agents.filter((a) => a.category === "subscription");
  const installedSubs = subscriptions.filter((a) => a.available);
  const uninstalledSubs = subscriptions.filter((a) => !a.available);
  const remoteAgents = agents.filter((a) => a.category === "protocol");
  const demoAgents = agents.filter((a) => a.category === "demo");
  const enabledCandidateObjects = enabledIds
    .map((id) => agents.find((a) => a.id === id))
    .filter((a): a is UnifiedAgentStatusInfo => Boolean(a));

  const toggleAgentCandidate = (agent: UnifiedAgentStatusInfo, nextChecked: boolean) => {
    const nextList = nextChecked
      ? Array.from(new Set([...enabledIds, agent.id]))
      : enabledIds.filter((id) => id !== agent.id);
    const label = agentDisplayName(agent);
    void submitPatch(
      { enabledAgentIds: nextList },
      nextChecked
        ? local(
            `Enabled ${label} in window agent list.`,
            `已启用 ${label} 到窗口候选列表。`,
          )
        : local(
            `Removed ${label} from window agent list.`,
            `已从窗口候选列表移除 ${label}。`,
          ),
    );
  };

  const setDefaultAgent = (agent: UnifiedAgentStatusInfo) => {
    const label = agentDisplayName(agent);
    void submitPatch(
      { defaultAgentId: agent.id },
      local(
        `Default agent for new windows set to ${label}.`,
        `新窗口默认 Agent 已设为 ${label}。`,
      ),
    );
  };

  const renderAgentRow = (agent: UnifiedAgentStatusInfo) => {
    const isEnabled = enabledSet.has(agent.id);
    const isDefault = defaultAgentId === agent.id;
    const displayName = agentDisplayName(agent);
    const subtitle = agentSubtitle(agent);
    const statusText = agentStatusLabel(agent);
    const disabledByEnv = Boolean(data?.envOverrides.agent);

    return (
      <div
        key={agent.id}
        className={
          "rtAgentRow" +
          (isEnabled ? " enabled" : "") +
          (!agent.available ? " muted" : "")
        }
        data-runtime-agent={agent.id}
        data-runtime-agent-category={agent.category}
        data-agent-enabled={String(isEnabled)}
        data-agent-default={String(isDefault)}
      >
        <div className="rtAgentMain">
          <label
            className="rtSwitch"
            title={
              isEnabled
                ? local("Remove from window picker", "从窗口候选中移除")
                : local("Add to window picker", "添加到窗口候选")
            }
          >
            <input
              type="checkbox"
              role="switch"
              aria-label={
                local("Enable ", "启用 ") + displayName
              }
              checked={isEnabled}
              disabled={saving || disabledByEnv}
              data-agent-toggle={agent.id}
              onChange={(e) => toggleAgentCandidate(agent, e.target.checked)}
            />
            <span className="rtSwitchTrack" aria-hidden="true" />
          </label>
          <div className="rtAgentInfo">
            <div className="rtAgentTitle">
              <strong>{displayName}</strong>
              {isDefault && (
                <span className="rtBadge ok">
                  {local("Default", "默认")}
                </span>
              )}
            </div>
            <small>{subtitle}</small>
          </div>
        </div>
        <div className="rtAgentActions">
          {!isDefault && (
            <button
              type="button"
              className="rtDefaultBtn"
              disabled={saving || disabledByEnv}
              data-set-default-agent={agent.id}
              onClick={() => setDefaultAgent(agent)}
            >
              {local("Set default", "设为默认")}
            </button>
          )}
          <span className={"rtBadge" + (agent.available ? " ok" : " warn")}>
            {agent.available ? <Check size={11} /> : null}
            {statusText}
          </span>
        </div>
      </div>
    );
  };

  const formatLocalFolderError = (rawMsg: string): string => {
    if (
      /system directory|credential|configuration|cannot be exposed|home directory|blocked/i.test(
        rawMsg,
      )
    ) {
      return local(
        "Blocked for safety: system or private folders cannot be added. Please choose a regular folder (e.g. ~/Documents/notes).",
        "出于安全保护，不能添加系统或私密目录，请换一个普通文件夹（例如 ~/Documents/notes）。",
      );
    }
    if (/does not exist|not a directory|not found|ENOENT/i.test(rawMsg)) {
      return local(
        "Folder not found. Please check that the path exists and is a directory.",
        "找不到这个文件夹，请确认路径存在且是一个文件夹。",
      );
    }
    return rawMsg;
  };

  const allowedLocalDirs = data?.localFiles.allowedDirs ?? [];

  const handleAddLocalFolder = async () => {
    const candidate = localFilesRoot.trim();
    if (!candidate) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const nextDirs = Array.from(new Set([...allowedLocalDirs, candidate]));
      const updated = await postRuntimeSettings({ allowedLocalDirs: nextDirs });
      syncForm(updated);
      onRuntimeUpdatedRef.current?.(updated);
      setNotice(
        local(
          "Local folder added. You can now attach it from any window's input bar.",
          "已添加本地文件夹，现在可在任意窗口输入栏一键关联只读访问。",
        ),
      );
    } catch (err) {
      setError(
        formatLocalFolderError(
          err instanceof Error
            ? err.message
            : local("Failed to add folder.", "添加文件夹失败。"),
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveLocalFolder = async (dirToRemove: string) => {
    const nextDirs = allowedLocalDirs.filter((d) => d !== dirToRemove);
    await submitPatch(
      { allowedLocalDirs: nextDirs },
      local("Removed local folder access.", "已移除该本地文件夹访问权限。"),
    );
  };

  const folderShortName = (dirPath: string) => {
    const parts = dirPath.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || dirPath;
  };

  const refreshCuPermissions = useCallback(async () => {
    if (isRemoteCompanion || data?.isRemoteCompanion) return;
    setCuPermLoading(true);
    try {
      const res = await fetchComputerUsePermissions();
      setCuPermissions(res.permissions);
    } catch {
      /* ignore passive preflight failure */
    } finally {
      setCuPermLoading(false);
    }
  }, [isRemoteCompanion, data?.isRemoteCompanion]);

  useEffect(() => {
    if (tab === "computer-use" && !isRemoteCompanion && !data?.isRemoteCompanion) {
      void refreshCuPermissions();
    }
  }, [tab, isRemoteCompanion, data?.isRemoteCompanion, refreshCuPermissions]);

  const tabs: Array<{
    id: SettingsTab;
    label: string;
    icon: typeof SlidersHorizontal;
  }> = [
    {
      id: "general",
      label: local("General", "通用与外观"),
      icon: SlidersHorizontal,
    },
    {
      id: "agents",
      label: local("AI Assistants", "AI 助手"),
      icon: Cpu,
    },
    ...(!(isRemoteCompanion || data?.isRemoteCompanion)
      ? [
          {
            id: "computer-use" as const,
            label: local("Computer Use", "电脑操控"),
            icon: Monitor,
          },
        ]
      : []),
    {
      id: "usage",
      label: local("Usage", "用量"),
      icon: BarChart3,
    },
    {
      id: "connections",
      label: local("Service Market", "服务市场"),
      icon: Store,
    },
    {
      id: "mobile",
      label: local("Mobile", "移动端连接"),
      icon: Smartphone,
    },
    {
      id: "personalization",
      label: local("Personalization", "个性化"),
      icon: Sparkles,
    },
  ];
  const anyRemoteEnabled = remoteAgents.some(
    (a) => enabledSet.has(a.id) || a.available,
  );
  const rememberedHabits =
    workspace?.personal?.personal?.prefs.filter((p) => p.state === "confirmed") ??
    [];
  const profileAvatar = currentProfile
    ? resolveProfileAvatar(currentProfile, currentProfileIndex)
    : null;

  const langDisabled = busy || !saved || hasReview;

  return (
    <Modal
      title={local("Settings", "设置")}
      kind="settingsModal"
      close={close}
    >
      <div
        className="settingsShell"
        data-settings-panel=""
        data-runtime-settings-panel=""
        data-settings-tab={tab}
      >
        <div
          className="settingsNav"
          role="tablist"
          aria-label={local("Settings categories", "设置分栏")}
        >
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                className="settingsTabBtn"
                aria-selected={active}
                data-settings-tab-btn={item.id}
                onClick={() => {
                  setTab(item.id);
                  onTabChange?.(item.id);
                  setNotice("");
                  setError("");
                }}
              >
                <Icon />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="settingsBody" role="tabpanel" data-settings-tabpanel={tab}>
          {tab === "general" && (
            <div className="rtPanel">
              <div className="rtSection">
                <div className="rtSectionHead">
                  <h3>
                    <Globe size={15} />
                    {local("Language", "界面语言")}
                  </h3>
                  <div className="rtInline">
                    {(
                      [
                        ["en", "English"],
                        ["zh", "简体中文"],
                      ] as const
                    ).map(([code, label]) => (
                      <button
                        key={code}
                        type="button"
                        className={lang === code ? "primary" : "secondary"}
                        aria-pressed={lang === code}
                        disabled={langDisabled}
                        data-runtime-lang={code}
                        onClick={() => chooseLanguage(code)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="rtHint">
                  {local(
                    "Switch language immediately without reloading or losing your current draft.",
                    "即时切换中英文界面，无需刷新页面，保留当前草稿。",
                  )}
                </p>
              </div>

              <div className="rtSection">
                <div className="rtSectionHead">
                  <h3>
                    <SlidersHorizontal size={15} />
                    {local("Preferences", "交互偏好")}
                  </h3>
                </div>
                <label className="settingsPrefRow">
                  <span>
                    {local(
                      "When sending while generating",
                      "生成时发送新消息",
                    )}
                  </span>
                  <select
                    aria-label={local(
                      "When sending while generating",
                      "生成时发送新消息",
                    )}
                    value={policy}
                    onChange={(e) =>
                      onSelectPolicy(
                        e.target.value === "interrupt" ? "interrupt" : "queue",
                      )
                    }
                  >
                    <option value="queue">
                      {local("Wait in queue", "排队等待")}
                    </option>
                    <option value="interrupt">
                      {local("Switch immediately", "立即切换")}
                    </option>
                  </select>
                </label>
                <label className="settingsPrefRow">
                  <span>
                    {local(
                      "Auto-refresh pinned views",
                      "常用界面自动刷新",
                    )}
                  </span>
                  <select
                    aria-label={local(
                      "Auto-refresh pinned views",
                      "常用界面自动刷新",
                    )}
                    data-settings-pin-refresh=""
                    value={defaultPinRefresh}
                    onChange={(e) =>
                      onSelectDefaultPinRefresh(
                        e.target.value as PinRefreshInterval,
                      )
                    }
                  >
                    <option value="off">{local("Off", "关闭")}</option>
                    <option value="1m">
                      {local("Every 1 min", "每 1 分钟")}
                    </option>
                    <option value="5m">
                      {local("Every 5 min", "每 5 分钟")}
                    </option>
                    <option value="15m">
                      {local("Every 15 min", "每 15 分钟")}
                    </option>
                  </select>
                </label>
                {onToggleShowContextUsage && (
                  <label className="settingsPrefRow settingsToggleRow">
                    <span className="settingsPrefLabelBlock">
                      <span>
                        {local(
                          "Show context usage in input bar",
                          "在输入栏显示上下文占用比例",
                        )}
                      </span>
                      <small className="rtHint">
                        {local(
                          "Display a compact ring gauge for the current assistant session context usage",
                          "在输入栏以圆环展示当前助手会话的上下文已用比例",
                        )}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={local(
                        "Show context usage in input bar",
                        "在输入栏显示上下文占用比例",
                      )}
                      data-settings-show-context-usage=""
                      checked={showContextUsage}
                      onChange={(e) =>
                        onToggleShowContextUsage(e.target.checked)
                      }
                    />
                  </label>
                )}
                {onToggleEnableSnapshots && (
                  <label className="settingsPrefRow settingsToggleRow">
                    <span className="settingsPrefLabelBlock">
                      <span>
                        {local("Enable snapshots", "启用快照")}
                      </span>
                      <small className="rtHint">
                        {local(
                          "Save key milestones as named snapshots (including PA auto-snapshots) and highlight them on the timeline rail",
                          "允许将关键演进节点存为快照（含 PA 自动快照），并在历史刻度轨高亮标记",
                        )}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={local("Enable snapshots", "启用快照")}
                      data-settings-enable-snapshots=""
                      checked={enableSnapshots}
                      onChange={(e) =>
                        onToggleEnableSnapshots(e.target.checked)
                      }
                    />
                  </label>
                )}
                {onToggleEnableFork && (
                  <label className="settingsPrefRow settingsToggleRow">
                    <span className="settingsPrefLabelBlock">
                      <span>
                        {local("Enable fork", "启用分叉")}
                      </span>
                      <small className="rtHint">
                        {local(
                          "Branch the current session or any historical turn into a new independent copy",
                          "允许从当前内容或任意历史轮次分叉出独立的新副本",
                        )}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={local("Enable fork", "启用分叉")}
                      data-settings-enable-fork=""
                      checked={enableFork}
                      onChange={(e) => onToggleEnableFork(e.target.checked)}
                    />
                  </label>
                )}
              </div>

              <div className="rtSection">
                <ChoiceSettings />
              </div>

              {!(isRemoteCompanion || data?.isRemoteCompanion) && (
              <div className="rtSection" data-execution-safety-section="">
                <div className="rtSectionHead">
                  <h3>
                    <ShieldCheck size={15} />
                    {local("Execution & Safety", "执行与安全")}
                  </h3>
                </div>
                <label className="settingsPrefRow settingsToggleRow">
                  <span className="settingsPrefLabelBlock">
                    <span>
                      {local(
                        "Allow creating new drafts directly in linked folders",
                        "允许在已关联文件夹中直接创建新草稿",
                      )}
                    </span>
                    <small className="rtHint">
                      {local(
                        "Only applies to brand-new files inside your linked folders. Modifying or overwriting existing files and all external actions always ask for confirmation first.",
                        "仅允许在已关联文件夹中新建不重名的草稿文件；修改或覆盖已有文件以及所有外部操作始终会先弹窗向你确认。",
                      )}
                    </small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    disabled={saving || loading}
                    aria-label={local(
                      "Allow creating new drafts directly in linked folders",
                      "允许在已关联文件夹中直接创建新草稿",
                    )}
                    data-settings-scoped-writes=""
                    checked={Boolean(
                      data?.executionPolicy?.allowScopedWorkspaceWrites,
                    )}
                    onChange={(e) =>
                      void submitPatch(
                        {
                          executionPolicy: {
                            allowScopedWorkspaceWrites: e.target.checked,
                          },
                        },
                        e.target.checked
                          ? local(
                              "Direct new draft creation enabled for linked folders.",
                              "已开启已关联文件夹直接创建新草稿。",
                            )
                          : local(
                              "All local file creations will now ask for confirmation.",
                              "已恢复所有本地文件写入前均需确认。",
                            ),
                      )
                    }
                  />
                </label>
                <label className="settingsPrefRow settingsToggleRow">
                  <span className="settingsPrefLabelBlock">
                    <span>
                      {local(
                        "Enable multi-step background tasks",
                        "支持后台多步任务",
                      )}
                    </span>
                    <small className="rtHint">
                      {local(
                        "Allow long-horizon research and action tasks to run across milestones in the background and pause smoothly when human confirmation is needed.",
                        "允许研究与执行类任务在后台分步推进，遇到需要确认的操作时自动暂停等待，不阻塞其他任务。",
                      )}
                    </small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    disabled={saving || loading}
                    aria-label={local(
                      "Enable multi-step background tasks",
                      "支持后台多步任务",
                    )}
                    data-settings-background-tasks=""
                    checked={
                      data?.executionPolicy?.enableBackgroundMultiStepTasks !==
                      false
                    }
                    onChange={(e) =>
                      void submitPatch(
                        {
                          executionPolicy: {
                            enableBackgroundMultiStepTasks: e.target.checked,
                          },
                        },
                        e.target.checked
                          ? local(
                              "Multi-step background tasks enabled.",
                              "已开启后台多步任务支持。",
                            )
                          : local(
                              "Multi-step background tasks disabled.",
                              "已关闭后台多步任务支持。",
                            ),
                      )
                    }
                  />
                </label>
              </div>
              )}

              {!(isRemoteCompanion || data?.isRemoteCompanion) && (
              <div className="rtSection" data-allowed-local-dirs="">
                <div className="rtSectionHead">
                  <h3>
                    <FolderOpen size={15} />
                    {local("Allowed local folders", "允许助手读取的本地文件夹")}
                  </h3>
                  <span
                    className={"rtBadge" + (allowedLocalDirs.length > 0 ? " ok" : "")}
                    data-runtime-local-files-mode={
                      allowedLocalDirs.length > 0 ? "custom" : "sample"
                    }
                  >
                    {allowedLocalDirs.length > 0
                      ? local(
                          `${allowedLocalDirs.length} folder${allowedLocalDirs.length > 1 ? "s" : ""}`,
                          `已授权 ${allowedLocalDirs.length} 个文件夹`,
                        )
                      : local("None yet", "暂未添加")}
                  </span>
                </div>
                <p className="rtHint">
                  {local(
                    "Grant read-only access to specific folders on this device. System and private folders stay protected automatically.",
                    "添加本机文件夹后，可在任意窗口输入栏一键关联，让助手直接只读查看其中文件（系统与私密目录自动拦截保护）。",
                  )}
                </p>

                {allowedLocalDirs.length > 0 && (
                  <div className="rtFolderList" data-allowed-dir-list="">
                    {allowedLocalDirs.map((dir) => (
                      <div
                        key={dir}
                        className="rtFolderRow"
                        data-allowed-dir-item={dir}
                      >
                        <FolderOpen size={14} className="rtFolderIcon" />
                        <div className="rtFolderMeta">
                          <strong>{folderShortName(dir)}</strong>
                          <small title={dir}>{dir}</small>
                        </div>
                        <button
                          type="button"
                          className="rtHabitForget"
                          disabled={saving}
                          data-allowed-dir-remove={dir}
                          aria-label={local("Remove folder", "移除文件夹") + ": " + dir}
                          title={local("Remove", "移除")}
                          onClick={() => void handleRemoveLocalFolder(dir)}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <form
                  className="rtFolderForm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAddLocalFolder();
                  }}
                >
                  <input
                    className="field"
                    type="text"
                    placeholder={local(
                      "e.g. ~/Documents/notes",
                      "输入文件夹路径，例如 ~/Documents/notes",
                    )}
                    value={localFilesRoot}
                    disabled={saving}
                    data-allowed-dir-input=""
                    data-runtime-local-files-root=""
                    aria-label={local(
                      "Local folder path",
                      "本地文件夹路径",
                    )}
                    onChange={(e) => setLocalFilesRoot(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="primary"
                    disabled={saving || !localFilesRoot.trim()}
                    data-allowed-dir-add=""
                    data-runtime-save-root=""
                  >
                    <Plus size={14} />
                    <span>{local("Add folder", "添加文件夹")}</span>
                  </button>
                  {allowedLocalDirs.length > 0 && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={saving}
                      data-runtime-reset-root=""
                      onClick={() =>
                        void submitPatch(
                          { allowedLocalDirs: [] },
                          local(
                            "Cleared allowed local folders (back to sample folder).",
                            "已清空授权本地文件夹（恢复内置样例）。",
                          ),
                        )
                      }
                    >
                      {local("Clear all", "清空全部")}
                    </button>
                  )}
                </form>

                {data?.envOverrides.localFilesRoot && (
                  <p className="rtHint">
                    {local(
                      "A folder path is currently pinned by environment configuration.",
                      "当前本地文件夹路径由环境变量优先指定。",
                    )}
                  </p>
                )}
              </div>
              )}

              <div className="rtSection">
                <div className="rtSectionHead">
                  <h3>{local("More", "更多")}</h3>
                </div>
                <div className="settingsQuickList">
                  {testDemoUi && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onOpenOverlay("about")}
                    >
                      <Monitor size={15} />
                      <span>{tr("模型设置")}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenOverlay("showcase")}
                  >
                    <Sparkles size={15} />
                    <span>{local("Explore examples", "看看示例")}</span>
                  </button>
                  <button type="button" onClick={() => onOpenOverlay("help")}>
                    <Keyboard size={15} />
                    <span>{local("Keyboard shortcuts", "快捷键")}</span>
                  </button>
                </div>
              </div>

              <details className="rtDetails" data-settings-advanced="">
                <summary>
                  <span>{local("Advanced options", "高级选项")}</span>
                  <ChevronDown size={14} />
                </summary>
                <div className="settingsQuickList">
                  {storageState.serverAvailable && (
                    <button
                      type="button"
                      data-storage-toggle=""
                      disabled={busy}
                      onClick={() => void onToggleStorage()}
                    >
                      <Settings size={15} />
                      <span>
                        {storageState.mode === "server"
                          ? local("Switch to browser-only storage", "切换为仅浏览器存储")
                          : local("Enable automatic local save", "启用本地自动保存")}
                      </span>
                      <small role="status" data-storage-notice="">
                        {storageNotice ||
                          (storageState.mode === "server"
                            ? local("Auto-saving locally", "本地自动保存中")
                            : local("Browser only", "仅浏览器"))}
                      </small>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        clearTemplates();
                        setCleared(local("Cleared", "已清除"));
                      } catch {
                        setCleared(local("Unavailable", "不可用"));
                      }
                    }}
                  >
                    <Trash2 size={15} />
                    <span>{local("Clear interface cache", "清除界面缓存")}</span>
                    <small role="status">{cleared}</small>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onOpenOverlay("reset")}
                  >
                    <RotateCcw size={15} />
                    <span>{local("Reset workspace", "清空工作区")}</span>
                  </button>
                </div>
              </details>
            </div>
          )}

          {tab === "agents" && (
            <div className="rtPanel">
              <div className="rtSection">
                <div className="rtSectionHead">
                  <h3>
                    <Cpu size={15} />
                    {local("AI Assistants", "AI 助手")}
                  </h3>
                  <IconButton
                    label={local("Refresh status", "刷新状态")}
                    disabled={loading || saving}
                    onClick={() => void load()}
                  >
                    <RefreshCw size={14} />
                  </IconButton>
                </div>
                <p className="rtHint">
                  {local(
                    "Choose which AI assistants can be picked in each session. Switching in one won't affect others.",
                    "选择可切换的 AI 助手；每项任务均可独立切换，互不影响。",
                  )}
                </p>

                {data ? (
                  <>
                    {(data.envOverrides.agent || data.envOverrides.provider) && (
                      <p className="rtHint">
                        {local(
                          "An environment variable is pinning the default assistant for this session.",
                          "当前会话由环境变量指定了默认助手。",
                        )}
                      </p>
                    )}

                    <label className="settingsPrefRow">
                      <span>
                        {local(
                          "Default assistant for new tasks",
                          "新建时的默认助手",
                        )}
                      </span>
                      <select
                        aria-label={local(
                          "Default assistant for new tasks",
                          "新建时的默认助手",
                        )}
                        data-default-agent-select=""
                        disabled={
                          saving ||
                          Boolean(data.envOverrides.agent) ||
                          enabledCandidateObjects.length === 0
                        }
                        value={defaultAgentId}
                        onChange={(e) => {
                          const target = agents.find(
                            (a) => a.id === e.target.value,
                          );
                          if (target) setDefaultAgent(target);
                        }}
                      >
                        {(enabledCandidateObjects.length > 0
                          ? enabledCandidateObjects
                          : agents.slice(0, 3)
                        ).map((agent) => (
                          <option key={agent.id} value={agent.id}>
                            {agentDisplayName(agent)}
                          </option>
                        ))}
                      </select>
                    </label>

                    {/* Ready local assistants */}
                    <div className="rtGroup" data-runtime-group="subscription">
                      <div className="rtSectionHead">
                        <span className="rtAcpGroupLabel">
                          {local("Ready on this device", "本机已就绪的助手")}
                        </span>
                        <span
                          className={
                            "rtBadge" + (installedSubs.length > 0 ? " ok" : "")
                          }
                          data-runtime-subscription-count={String(
                            installedSubs.length,
                          )}
                        >
                          {local(
                            `${installedSubs.length} ready`,
                            `已就绪 ${installedSubs.length} 个`,
                          )}
                        </span>
                      </div>

                      <div className="rtProviders">
                        {(installedSubs.length > 0
                          ? installedSubs
                          : subscriptions.slice(0, 3)
                        ).map(renderAgentRow)}
                      </div>

                      {uninstalledSubs.length > 0 && (
                        <div className="rtMoreBlock">
                          <button
                            type="button"
                            className="secondary rtToggleMore"
                            data-runtime-toggle-more-subs=""
                            onClick={() =>
                              setShowAllSubscriptions((prev) => !prev)
                            }
                          >
                            {showAllSubscriptions
                              ? local(
                                  `Hide ${uninstalledSubs.length} uninstalled assistants`,
                                  `收起其余 ${uninstalledSubs.length} 个未安装的助手`,
                                )
                              : local(
                                  `More uninstalled assistants (${uninstalledSubs.length})`,
                                  `更多未安装的助手 (${uninstalledSubs.length})`,
                                )}
                          </button>
                          {showAllSubscriptions && (
                            <div
                              className="rtProviders"
                              data-runtime-more-subs=""
                            >
                              {uninstalledSubs.map(renderAgentRow)}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Custom API & Remote Endpoints — collapsed by default unless enabled */}
                    <details
                      className="rtDetails"
                      data-runtime-custom-endpoints=""
                      data-runtime-group="protocol"
                      open={anyRemoteEnabled || undefined}
                    >
                      <summary>
                        <span>
                          {local(
                            "Connect custom API & endpoints",
                            "连接自定义接口与端点",
                          )}
                        </span>
                        <ChevronDown size={14} />
                      </summary>
                      <div className="rtPanel">
                        <div className="rtProviders">
                          {remoteAgents.map(renderAgentRow)}
                        </div>

                        <details
                          className="rtDetails"
                          data-runtime-openai-section=""
                        >
                          <summary>
                            <span>
                              {local(
                                "Configure OpenAI-Compatible API",
                                "配置 OpenAI 兼容接口",
                              )}
                            </span>
                            <ChevronDown size={14} />
                          </summary>
                          <div className="rtFormGrid">
                            <label>
                              <span>{local("API Base URL", "接口地址")}</span>
                              <input
                                className="field"
                                type="url"
                                placeholder="https://api.openai.com/v1"
                                value={apiBase}
                                disabled={saving || data.envOverrides.openaiBase}
                                data-runtime-openai-base=""
                                onChange={(e) => setApiBase(e.target.value)}
                              />
                            </label>
                            <label>
                              <span>{local("Model ID", "模型名称")}</span>
                              <input
                                className="field"
                                type="text"
                                placeholder="gpt-4.1-mini"
                                value={openaiModel}
                                disabled={saving || data.envOverrides.openaiModel}
                                data-runtime-openai-model=""
                                onChange={(e) => setOpenaiModel(e.target.value)}
                              />
                            </label>
                            <label>
                              <span className="rtInline">
                                <KeyRound size={13} />
                                {local("API Key (optional)", "API Key（可选）")}
                                <span
                                  className={
                                    "rtBadge" +
                                    (data.openaiCompatible.hasApiKey ? " ok" : "")
                                  }
                                  data-runtime-has-api-key={String(
                                    data.openaiCompatible.hasApiKey,
                                  )}
                                >
                                  {data.openaiCompatible.hasApiKey
                                    ? data.openaiCompatible.keySource === "env"
                                      ? local("From env", "来自环境变量")
                                      : local("Saved", "已保存")
                                    : local("Not set", "未设置")}
                                </span>
                              </span>
                              <input
                                className="field"
                                type="password"
                                autoComplete="off"
                                placeholder={
                                  data.openaiCompatible.hasApiKey
                                    ? local(
                                        "Leave blank to keep existing key",
                                        "留空则保留已保存的 Key",
                                      )
                                    : local(
                                        "Enter API key (never shown again)",
                                        "输入 API Key（不会明文显示）",
                                      )
                                }
                                value={apiKeyInput}
                                disabled={saving || data.envOverrides.openaiKey}
                                data-runtime-openai-key=""
                                onChange={(e) => setApiKeyInput(e.target.value)}
                              />
                            </label>
                            <div className="rtInline">
                              <button
                                type="button"
                                className="primary"
                                disabled={saving}
                                data-runtime-save-openai=""
                                onClick={() =>
                                  void submitPatch(
                                    {
                                      openaiCompatible: {
                                        apiBase,
                                        model: openaiModel,
                                        ...(apiKeyInput.trim()
                                          ? { apiKey: apiKeyInput.trim() }
                                          : {}),
                                      },
                                    },
                                    local(
                                      "OpenAI-compatible endpoint saved.",
                                      "OpenAI 兼容接口配置已保存。",
                                    ),
                                  )
                                }
                              >
                                {local("Save", "保存")}
                              </button>
                              {data.openaiCompatible.keySource === "config" && (
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={saving}
                                  data-runtime-clear-key=""
                                  onClick={() =>
                                    void submitPatch(
                                      { openaiCompatible: { clearApiKey: true } },
                                      local(
                                        "Saved API key removed.",
                                        "已清除保存的 API Key。",
                                      ),
                                    )
                                  }
                                >
                                  {local("Clear saved key", "清除已存 Key")}
                                </button>
                              )}
                            </div>
                          </div>
                        </details>

                        <details
                          className="rtDetails"
                          data-runtime-agui-section=""
                        >
                          <summary>
                            <span>
                              {local(
                                "Configure Remote Assistant Endpoint",
                                "配置远程助手端点",
                              )}
                            </span>
                            <ChevronDown size={14} />
                          </summary>
                          <div className="rtFormGrid">
                            <label>
                              <span>
                                {local(
                                  "Endpoint URL (http:// or https://)",
                                  "端点地址（http:// 或 https://）",
                                )}
                              </span>
                              <input
                                className="field"
                                type="url"
                                placeholder="http://127.0.0.1:8009/agentic_chat"
                                value={agUiUrl}
                                disabled={saving || data.envOverrides.agUiUrl}
                                data-runtime-ag-url=""
                                onChange={(e) => setAgUiUrl(e.target.value)}
                              />
                            </label>
                            <label>
                              <span>
                                {local("Model (optional)", "模型名称（可选）")}
                              </span>
                              <input
                                className="field"
                                type="text"
                                placeholder="gemini-4-neon"
                                value={agUiModel}
                                disabled={saving}
                                data-runtime-agui-model=""
                                onChange={(e) => setAgUiModel(e.target.value)}
                              />
                            </label>
                            <label>
                              <span className="rtInline">
                                <KeyRound size={13} />
                                {local("Auth Token (optional)", "鉴权令牌（可选）")}
                                <span
                                  className={
                                    "rtBadge" +
                                    (data.agUi.hasAuthToken ? " ok" : "")
                                  }
                                  data-runtime-has-ag-token={String(
                                    data.agUi.hasAuthToken,
                                  )}
                                >
                                  {data.agUi.hasAuthToken
                                    ? data.agUi.tokenSource === "env"
                                      ? local("From env", "来自环境变量")
                                      : local("Saved", "已保存")
                                    : local("Not set", "未设置")}
                                </span>
                              </span>
                              <input
                                className="field"
                                type="password"
                                autoComplete="off"
                                placeholder={
                                  data.agUi.hasAuthToken
                                    ? local(
                                        "Leave blank to keep existing token",
                                        "留空则保留已保存的令牌",
                                      )
                                    : local(
                                        "Enter auth token (never shown again)",
                                        "输入鉴权令牌（不会明文显示）",
                                      )
                                }
                                value={agUiTokenInput}
                                disabled={saving || data.envOverrides.agUiToken}
                                data-runtime-ag-token=""
                                onChange={(e) =>
                                  setAgUiTokenInput(e.target.value)
                                }
                              />
                            </label>
                            <div className="rtInline">
                              <button
                                type="button"
                                className="primary"
                                disabled={saving}
                                data-runtime-save-agui=""
                                onClick={() =>
                                  void submitPatch(
                                    {
                                      agUi: {
                                        endpointUrl: agUiUrl,
                                        model: agUiModel,
                                        ...(agUiTokenInput.trim()
                                          ? { authToken: agUiTokenInput.trim() }
                                          : {}),
                                      },
                                    },
                                    local(
                                      "Remote endpoint saved.",
                                      "远程端点配置已保存。",
                                    ),
                                  )
                                }
                              >
                                {local("Save", "保存")}
                              </button>
                              {data.agUi.tokenSource === "config" && (
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={saving}
                                  data-runtime-clear-ag-token=""
                                  onClick={() =>
                                    void submitPatch(
                                      { agUi: { clearAuthToken: true } },
                                      local(
                                        "Saved auth token removed.",
                                        "已清除保存的令牌。",
                                      ),
                                    )
                                  }
                                >
                                  {local("Clear saved token", "清除已存令牌")}
                                </button>
                              )}
                            </div>
                          </div>
                        </details>

                        <details
                          className="rtDetails"
                          data-runtime-custom-acp-section=""
                        >
                          <summary>
                            <span>
                              {local(
                                "Configure Custom Local Assistant",
                                "配置自定义本地助手",
                              )}
                            </span>
                            <ChevronDown size={14} />
                          </summary>
                          <div className="rtFormGrid">
                            <label>
                              <span>
                                {local(
                                  "Local executable (command name or path)",
                                  "本地可执行文件（命令名或路径）",
                                )}
                              </span>
                              <input
                                className="field"
                                type="text"
                                placeholder="/usr/local/bin/my-assistant"
                                value={customCmd}
                                disabled={saving || data.envOverrides.acpBin}
                                data-runtime-acp-custom-cmd=""
                                onChange={(e) => setCustomCmd(e.target.value)}
                              />
                            </label>
                            <label>
                              <span>
                                {local(
                                  "Arguments (optional, space-separated)",
                                  "启动参数（可选，空格分隔）",
                                )}
                              </span>
                              <input
                                className="field"
                                type="text"
                                placeholder="--stdio"
                                value={customArgsText}
                                disabled={saving}
                                data-runtime-acp-custom-args=""
                                onChange={(e) =>
                                  setCustomArgsText(e.target.value)
                                }
                              />
                            </label>
                            <label>
                              <span>
                                {local("Model override (optional)", "模型覆盖（可选）")}
                              </span>
                              <input
                                className="field"
                                type="text"
                                placeholder={local(
                                  "Leave blank for default",
                                  "留空使用默认模型",
                                )}
                                value={customModel}
                                disabled={saving || data.envOverrides.acpModel}
                                data-runtime-custom-acp-model=""
                                onChange={(e) => setCustomModel(e.target.value)}
                              />
                            </label>
                            <div className="rtInline">
                              <button
                                type="button"
                                className="primary"
                                disabled={saving}
                                data-runtime-save-custom-acp=""
                                onClick={() => {
                                  const parsedArgs = customArgsText
                                    .trim()
                                    .split(/\s+/)
                                    .filter(Boolean);
                                  void submitPatch(
                                    {
                                      customAcp: {
                                        command: customCmd,
                                        args: parsedArgs,
                                        model: customModel,
                                      },
                                    },
                                    local(
                                      "Custom assistant settings saved.",
                                      "自定义助手配置已保存。",
                                    ),
                                  );
                                }}
                              >
                                {local("Save", "保存")}
                              </button>
                            </div>
                          </div>
                        </details>

                        <details
                          className="rtDetails"
                          data-runtime-subscription-config=""
                        >
                          <summary>
                            <span>
                              {local(
                                "Default model overrides for local assistants",
                                "本地助手默认模型偏好（可选）",
                              )}
                            </span>
                            <ChevronDown size={14} />
                          </summary>
                          <div className="rtFormGrid">
                            <label>
                              <span>
                                {local(
                                  "Antigravity model (leave blank for default)",
                                  "Antigravity 模型（留空使用默认）",
                                )}
                              </span>
                              <input
                                className="field"
                                type="text"
                                placeholder="gemini-4-neon"
                                value={agModel}
                                disabled={
                                  saving || data.envOverrides.antigravityModel
                                }
                                data-runtime-ag-model=""
                                onChange={(e) => setAgModel(e.target.value)}
                              />
                            </label>
                            <label>
                              <span>
                                {local(
                                  "Antigravity thinking effort",
                                  "Antigravity 思考强度",
                                )}
                              </span>
                              <select
                                className="field"
                                value={agEffort}
                                disabled={
                                  saving || data.envOverrides.antigravityEffort
                                }
                                data-runtime-ag-effort=""
                                onChange={(e) =>
                                  setAgEffort(
                                    e.target.value as
                                      | ""
                                      | "low"
                                      | "medium"
                                      | "high"
                                      | "xhigh",
                                  )
                                }
                              >
                                <option value="">
                                  {local("Default", "默认")}
                                </option>
                                <option value="low">{local("Low", "低")}</option>
                                <option value="medium">{local("Medium", "中")}</option>
                                <option value="high">{local("High", "高")}</option>
                                <option value="xhigh">
                                  {local("Extra high", "极高")}
                                </option>
                              </select>
                            </label>
                            <div className="rtInline">
                              <button
                                type="button"
                                className="primary"
                                disabled={saving}
                                data-runtime-save-antigravity=""
                                onClick={() =>
                                  void submitPatch(
                                    {
                                      antigravity: {
                                        mode: "cli",
                                        model: agModel,
                                        effort: agEffort,
                                      },
                                    },
                                    local(
                                      "Antigravity preferences saved.",
                                      "Antigravity 偏好已保存。",
                                    ),
                                  )
                                }
                              >
                                {local("Save Antigravity", "保存 Antigravity 设置")}
                              </button>
                            </div>

                            <label>
                              <span>
                                {local(
                                  "Other local assistant model override",
                                  "其他本地助手模型覆盖",
                                )}
                              </span>
                              <input
                                className="field"
                                type="text"
                                placeholder={local(
                                  "Leave blank for default",
                                  "留空使用默认模型",
                                )}
                                value={acpModel}
                                disabled={saving || data.envOverrides.acpModel}
                                data-runtime-acp-model=""
                                onChange={(e) => setAcpModel(e.target.value)}
                              />
                            </label>
                            <div className="rtInline">
                              <button
                                type="button"
                                className="secondary"
                                disabled={saving}
                                data-runtime-save-acp-model=""
                                onClick={() =>
                                  void submitPatch(
                                    { acp: { model: acpModel } },
                                    local(
                                      "Model preference saved.",
                                      "模型偏好已保存。",
                                    ),
                                  )
                                }
                              >
                                {local("Save model override", "保存模型覆盖")}
                              </button>
                            </div>
                          </div>
                        </details>
                      </div>
                    </details>

                    {/* Automated test demo group (hidden in product mode) */}
                    {demoAgents.length > 0 && (
                      <div className="rtGroup" data-runtime-group="demo">
                        <div className="rtSectionHead">
                          <span className="rtAcpGroupLabel">
                            {local("Test Mode", "测试模式")}
                          </span>
                        </div>
                        <div className="rtProviders">
                          {demoAgents.map(renderAgentRow)}
                        </div>
                      </div>
                    )}

                    {demoAgents.length === 0 &&
                      installedSubs.length === 0 &&
                      remoteAgents.every((a) => !a.available) && (
                        <p className="rtHint" data-runtime-no-ready-agent="">
                          {local(
                            "No ready assistant detected yet. Sign in to a local assistant or connect a custom API above.",
                            "暂未检测到已就绪的助手，请登录本地助手或在上方连接自定义接口。",
                          )}
                        </p>
                      )}
                  </>
                ) : (
                  <p className="rtHint">
                    {loading
                      ? local("Checking available assistants…", "正在检测可用助手…")
                      : local("Could not load assistants.", "无法读取助手状态。")}
                  </p>
                )}
              </div>
            </div>
          )}

          {tab === "computer-use" && !(isRemoteCompanion || data?.isRemoteCompanion) && (() => {
            const cu: ComputerUseConfigDto = data?.computerUse ?? {
              enabled: false,
              scopeMode: "allowlist",
              allowedApps: [
                "Safari",
                "Google Chrome",
                "Notes",
                "Reminders",
                "Calendar",
              ],
              approvalMode: "terminal_only",
            };
            const handleAddAllowedApp = async () => {
              const name = cuAppDraft.trim();
              if (!name) return;
              const nextApps = Array.from(new Set([...cu.allowedApps, name]));
              await submitPatch(
                { computerUse: { allowedApps: nextApps } },
                local(`Added "${name}" to allowed apps.`, `已添加「${name}」到允许操控列表。`),
              );
              setCuAppDraft("");
            };
            const handleRemoveAllowedApp = async (targetApp: string) => {
              const nextApps = cu.allowedApps.filter((a) => a !== targetApp);
              await submitPatch(
                { computerUse: { allowedApps: nextApps } },
                local(`Removed "${targetApp}".`, `已移除「${targetApp}」。`),
              );
            };
            const handleOpenOsSettings = async (
              target: "accessibility" | "screenRecording",
            ) => {
              try {
                const res = await openComputerUsePermissionSettings(target);
                setNotice(
                  res.note ||
                    local("Opened OS permission settings.", "已打开系统权限设置。"),
                );
              } catch (err) {
                setError(
                  err instanceof Error
                    ? err.message
                    : local("Failed to open OS settings.", "打开系统设置失败。"),
                );
              }
            };
            return (
              <div className="rtPanel" data-computer-use-settings="">
                <div className="rtSection">
                  <div className="rtSectionHead">
                    <h3>
                      <Monitor size={15} />
                      {local("Computer Use (Desktop Automation)", "电脑操控（跨平台桌面自动化）")}
                    </h3>
                    <span
                      className={"rtBadge" + (cu.enabled ? " ok" : "")}
                      data-cu-enabled-badge={cu.enabled ? "on" : "off"}
                    >
                      {cu.enabled
                        ? local("Enabled", "已开启")
                        : local("Off by default", "默认关闭")}
                    </span>
                  </div>
                  <p className="rtHint">
                    {local(
                      "Accessibility-first background control on macOS and Windows. Password managers, Keychain, and OS security prompts are always blocked, and CAPTCHA/login gates automatically pause for human takeover.",
                      "优先通过系统辅助功能 / UI 自动化在后台操控桌面应用，不抢占鼠标。密码管理器、钥匙串和系统认证弹窗永久屏蔽，遇到人机验证或登录自动暂停交由你接管。",
                    )}
                  </p>
                  <label className="settingsPrefRow settingsToggleRow">
                    <span className="settingsPrefLabelBlock">
                      <span>
                        {local("Enable Computer Use", "启用电脑操控")}
                      </span>
                      <small className="rtHint">
                        {local(
                          "Emergency stop shortcut: Cmd+Shift+. (macOS) or Ctrl+Shift+. (Windows).",
                          "全局紧急停止快捷键：Cmd+Shift+.（macOS）或 Ctrl+Shift+.（Windows）。",
                        )}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      disabled={saving || loading}
                      aria-label={local("Enable Computer Use", "启用电脑操控")}
                      data-settings-computer-use-toggle=""
                      checked={Boolean(cu.enabled)}
                      onChange={(e) =>
                        void submitPatch(
                          { computerUse: { enabled: e.target.checked } },
                          e.target.checked
                            ? local("Computer Use enabled.", "已开启电脑操控。")
                            : local("Computer Use disabled.", "已关闭电脑操控。"),
                        )
                      }
                    />
                  </label>
                </div>

                <div className="rtSection" data-cu-permissions-section="">
                  <div className="rtSectionHead">
                    <h3>
                      <ShieldCheck size={15} />
                      {local("OS Permissions (Passive Check)", "系统权限状态")}
                    </h3>
                    <button
                      type="button"
                      className="rtMiniBtn"
                      disabled={cuPermLoading}
                      data-cu-refresh-perms=""
                      onClick={() => void refreshCuPermissions()}
                    >
                      <RefreshCw size={12} />
                      {local("Refresh", "刷新")}
                    </button>
                  </div>
                  <div className="rtConnectors">
                    <div className="rtConnectorRow">
                      <span>
                        <strong>
                          {cuPermissions?.platform === "win32"
                            ? local("Windows UI Automation", "Windows UI 自动化")
                            : local("Accessibility", "辅助功能")}
                        </strong>
                      </span>
                      <div className="rtRowActions">
                        <span
                          className={
                            "rtBadge" +
                            (cuPermissions?.accessibility === "granted" ? " ok" : "")
                          }
                          data-cu-perm-ax={cuPermissions?.accessibility ?? "unknown"}
                        >
                          {cuPermissions?.accessibility === "granted"
                            ? local("Granted", "已授权")
                            : cuPermissions?.accessibility === "denied"
                              ? local("Not granted", "未授权")
                              : local("Checking…", "检查中…")}
                        </span>
                        <button
                          type="button"
                          className="rtMiniBtn"
                          data-cu-open-ax-settings=""
                          onClick={() => void handleOpenOsSettings("accessibility")}
                        >
                          {local("Open System Settings", "打开系统设置")}
                        </button>
                      </div>
                    </div>
                    {cuPermissions?.platform !== "win32" && (
                      <div className="rtConnectorRow">
                        <span>
                          <strong>
                            {local("Screen Recording (Window Preview)", "屏幕录制（单窗口预览）")}
                          </strong>
                        </span>
                        <div className="rtRowActions">
                          <span
                            className={
                              "rtBadge" +
                              (cuPermissions?.screenRecording === "granted" ? " ok" : "")
                            }
                            data-cu-perm-sr={cuPermissions?.screenRecording ?? "unknown"}
                          >
                            {cuPermissions?.screenRecording === "granted"
                              ? local("Granted", "已授权")
                              : cuPermissions?.screenRecording === "denied"
                                ? local("Not granted", "未授权")
                                : local("Checking…", "检查中…")}
                          </span>
                          <button
                            type="button"
                            className="rtMiniBtn"
                            data-cu-open-sr-settings=""
                            onClick={() => void handleOpenOsSettings("screenRecording")}
                          >
                            {local("Open System Settings", "打开系统设置")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="rtSection" data-cu-scope-section="">
                  <div className="rtSectionHead">
                    <h3>{local("Allowed Applications", "允许操控的应用")}</h3>
                  </div>
                  <div className="rtInlineField">
                    <select
                      className="rtInput"
                      aria-label={local("Application scope mode", "应用范围模式")}
                      data-cu-scope-mode=""
                      disabled={saving || loading}
                      value={cu.scopeMode}
                      onChange={(e) =>
                        void submitPatch(
                          {
                            computerUse: {
                              scopeMode: e.target.value as "allowlist" | "all_standard",
                            },
                          },
                          local("Updated application scope.", "已更新允许操控的应用范围。"),
                        )
                      }
                    >
                      <option value="allowlist">
                        {local(
                          "Only apps in allowlist (Recommended)",
                          "仅允许白名单中的应用（推荐）",
                        )}
                      </option>
                      <option value="all_standard">
                        {local(
                          "All standard apps (password managers & OS auth still blocked)",
                          "所有常规应用（密码管理器与系统安全弹窗仍永久屏蔽）",
                        )}
                      </option>
                    </select>
                  </div>

                  {cu.scopeMode === "allowlist" && (
                    <>
                      <div
                        className="rtChipList"
                        style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "8px" }}
                        data-cu-allowed-apps=""
                      >
                        {cu.allowedApps.map((app) => (
                          <span
                            key={app}
                            className="rtBadge ok"
                            style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
                            data-cu-allowed-app-chip={app}
                          >
                            <span>{app}</span>
                            <button
                              type="button"
                              aria-label={local(`Remove ${app}`, `移除 ${app}`)}
                              disabled={saving}
                              style={{
                                border: "none",
                                background: "transparent",
                                padding: 0,
                                cursor: "pointer",
                                color: "inherit",
                                display: "inline-flex",
                              }}
                              onClick={() => void handleRemoveAllowedApp(app)}
                            >
                              <X size={11} />
                            </button>
                          </span>
                        ))}
                      </div>
                      <div
                        className="rtInlineField"
                        style={{ display: "flex", gap: "6px", marginTop: "8px" }}
                      >
                        <input
                          type="text"
                          className="rtInput"
                          placeholder={local(
                            "Add app name (e.g. WeChat, Slack, Excel)",
                            "输入应用名称（如 WeChat、Slack、Notion）",
                          )}
                          data-cu-add-app-input=""
                          value={cuAppDraft}
                          onChange={(e) => setCuAppDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleAddAllowedApp();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="rtMiniBtn"
                          disabled={saving || !cuAppDraft.trim()}
                          data-cu-add-app-btn=""
                          onClick={() => void handleAddAllowedApp()}
                        >
                          <Plus size={12} />
                          {local("Add", "添加")}
                        </button>
                      </div>
                    </>
                  )}
                </div>

                <div className="rtSection" data-cu-approval-section="">
                  <div className="rtSectionHead">
                    <h3>{local("Confirmation Strictness", "操作确认严格度")}</h3>
                  </div>
                  <select
                    className="rtInput"
                    aria-label={local("Approval strictness", "确认严格度")}
                    data-cu-approval-mode=""
                    disabled={saving || loading}
                    value={cu.approvalMode}
                    onChange={(e) =>
                      void submitPatch(
                        {
                          computerUse: {
                            approvalMode: e.target.value as
                              | "terminal_only"
                              | "every_action",
                          },
                        },
                        local("Updated confirmation rule.", "已更新电脑操控确认策略。"),
                      )
                    }
                  >
                    <option value="terminal_only">
                      {local(
                        "Confirm before send, submit, payment, or delete (Recommended)",
                        "仅在发送、提交、删除、支付等关键动作前确认（推荐）",
                      )}
                    </option>
                    <option value="every_action">
                      {local(
                        "Confirm before every click or input",
                        "每一步点击或输入前均需确认",
                      )}
                    </option>
                  </select>
                </div>
              </div>
            );
          })()}

          {tab === "usage" && (
            <div className="rtPanel">
              <Suspense fallback={null}>
                <AgentUsagePanel />
              </Suspense>
            </div>
          )}

          {tab === "mobile" && (
            <Suspense fallback={null}>
              <MobileCompanionSettings
                isRemoteCompanion={
                  Boolean(isRemoteCompanion || data?.isRemoteCompanion)
                }
                onDisconnectedSelf={() => {
                  close();
                  onCompanionDisconnected?.();
                }}
                onOpenConnectGate={(prefillUrl) => {
                  onCompanionOpenConnectGate?.(prefillUrl);
                }}
                onSwitchSavedLink={(link) => {
                  onCompanionSwitchLink?.(link);
                }}
              />
            </Suspense>
          )}

          {tab === "connections" && (
            <div className="rtPanel">
              <div className="rtSection">
                <Suspense fallback={null}>
                  <ServiceStorePanel compact />
                </Suspense>
              </div>

              {data?.accessSecurity && data?.vault && (
                <div className="rtSection" data-runtime-security-section="">
                  <div className="rtSectionHead">
                    <h3>
                      <Lock size={15} />
                      {local("Access & Saved Permissions", "访问保护与已存授权")}
                    </h3>
                    <span
                      className={
                        "rtBadge" +
                        (data.accessSecurity.mode === "token" ? " ok" : "")
                      }
                      data-runtime-access-mode={data.accessSecurity.mode}
                    >
                      {data.accessSecurity.mode === "token"
                        ? local("Passphrase protected", "口令保护")
                        : local("Local device only", "仅限本机访问")}
                    </span>
                  </div>
                  <div className="rtConnectors">
                    <div className="rtConnectorRow">
                      <span>
                        <strong>
                          {local("Sync group", "跨端同步分组")}
                        </strong>
                      </span>
                      <span
                        className="rtBadge ok"
                        data-runtime-workspace-scope=""
                      >
                        {data.accessSecurity.workspaceScope}
                        {data.accessSecurity.unifiedScope
                          ? " · " + local("Unified", "跨端统一")
                          : ""}
                      </span>
                    </div>
                    <div className="rtConnectorRow">
                      <span>
                        <strong>
                          {local("Saved permissions", "已保存的服务授权")}
                        </strong>
                        <small>
                          {" · "}
                          {data.vault.enabled
                            ? local(
                                `${data.vault.persistedMcpGrants} services · ${data.vault.persistedGoogleTokens} Google accounts`,
                                `${data.vault.persistedMcpGrants} 个服务 · ${data.vault.persistedGoogleTokens} 个 Google 账号`,
                              )
                            : local("Session only", "仅本次会话")}
                        </small>
                      </span>
                      <span
                        className={
                          "rtBadge" + (data.vault.enabled ? " ok" : " warn")
                        }
                        data-runtime-vault-enabled={String(data.vault.enabled)}
                        data-runtime-vault-mcp={String(
                          data.vault.persistedMcpGrants,
                        )}
                      >
                        {data.vault.enabled
                          ? local("Remembered", "重启保留")
                          : local("Off", "未开启")}
                      </span>
                    </div>
                  </div>
                  <div className="rtInline">
                    <button
                      type="button"
                      className="secondary"
                      disabled={saving}
                      data-runtime-clear-vault=""
                      onClick={async () => {
                        setSaving(true);
                        setError("");
                        setNotice("");
                        try {
                          const clearedVault = await clearPersistedAuthVault();
                          if (!clearedVault) {
                            setError(
                              local(
                                "Failed to clear saved permissions.",
                                "清空已存授权失败。",
                              ),
                            );
                          } else {
                            await load();
                            setNotice(
                              local(
                                "Cleared all saved service permissions.",
                                "已清空所有保存的服务授权。",
                              ),
                            );
                          }
                        } finally {
                          setSaving(false);
                        }
                      }}
                    >
                      <Trash2 size={14} />
                      {local("Clear saved permissions", "清空已存授权")}
                    </button>
                    {data.accessSecurity.required &&
                      data.accessSecurity.authenticated && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={saving}
                          data-runtime-logout=""
                          onClick={async () => {
                            setSaving(true);
                            try {
                              await logoutAccessSession();
                              close();
                              onSignedOut?.();
                            } finally {
                              setSaving(false);
                            }
                          }}
                        >
                          <LogOut size={14} />
                          {local("Sign out", "退出登录")}
                        </button>
                      )}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "personalization" && (
            <div className="rtPanel">
              {currentProfile && profileAvatar && (
                <div className="rtSection" data-personalization-profile="">
                  <div className="rtProfileCard">
                    <img
                      className="rtProfileAvatar"
                      src={profileAvatar.src}
                      alt={currentProfile.name}
                      width={48}
                      height={48}
                    />
                    <div className="rtProfileInfo">
                      <strong>{currentProfile.name}</strong>
                      <small>{currentProfile.role}</small>
                    </div>
                    {onEditProfile && (
                      <button
                        type="button"
                        className="secondary rtEditProfileBtn"
                        onClick={onEditProfile}
                      >
                        <Pencil size={13} />
                        <span>{local("Edit", "编辑")}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {hasSoul ? (
                <div className="rtSection" data-personalization-habits="">
                  <div className="rtSectionHead">
                    <h3>
                      <Sparkles size={15} />
                      {local("Habits it remembers", "它记住的你的习惯")}
                    </h3>
                  </div>
                  <p className="rtHint">
                    {local(
                      "Tell your assistant how you like things done, or remove any remembered habit with one click.",
                      "在这里告诉助手你的日常偏好，不需要的习惯随时点 × 就能忘掉。",
                    )}
                  </p>
                  <form
                    className="rtHabitForm"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const text = newHabit.trim();
                      if (!text) return;
                      update((n) =>
                        confirm(n.personal.personal, {
                          scope: "全局",
                          key: "habit",
                          value: text,
                        }),
                      );
                      setNewHabit("");
                    }}
                  >
                    <input
                      className="field"
                      maxLength={96}
                      value={newHabit}
                      data-personalization-habit-input=""
                      placeholder={local(
                        "e.g. Keep answers brief and start with key takeaways",
                        "例如：回答尽量简短，先给结论",
                      )}
                      onChange={(e) => setNewHabit(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="primary"
                      disabled={!newHabit.trim()}
                    >
                      <Plus size={14} />
                      <span>{local("Add", "添加")}</span>
                    </button>
                  </form>
                  {rememberedHabits.length > 0 ? (
                    <div className="rtHabitList">
                      {rememberedHabits.map((p) => (
                        <div key={p.id} className="rtHabitChip">
                          <span>{p.value}</span>
                          <button
                            type="button"
                            className="rtHabitForget"
                            data-habit-forget={p.id}
                            aria-label={local("Forget", "忘掉") + ": " + p.value}
                            title={local("Forget", "忘掉")}
                            onClick={() =>
                              update((n) => forget(n.personal.personal, p.id))
                            }
                          >
                            <X size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="rtHint">
                      {local(
                        "No habits saved yet. Add a note above whenever you like.",
                        "还没有记住的习惯，随时可以在上方添加一句偏好叮嘱。",
                      )}
                    </p>
                  )}
                </div>
              ) : (
                <div className="rtSection">
                  <p className="rtHint" data-personalization-pure-core="">
                    {local(
                      "Optional personalization extensions are disabled in this session. Basic layout defaults can still be adjusted under General.",
                      "当前会话未开启扩展个性化功能，基础布局与密度偏好仍可在「通用与外观」中调整。",
                    )}
                  </p>
                </div>
              )}

              <details
                className="rtDetails"
                data-personalization-advanced=""
              >
                <summary>
                  <span>{local("Advanced details", "高级详情")}</span>
                  <ChevronDown size={14} />
                </summary>
                <div className="rtPanel">
                  {(hasSoul || hasHarness) && (
                    <div className="settingsQuickList">
                      {hasSoul && (
                        <>
                          <button
                            type="button"
                            onClick={() => onOpenOverlay("personal")}
                          >
                            <Brain size={15} />
                            <span>{tr("个人智能")}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenOverlay("library")}
                          >
                            <Library size={15} />
                            <span>{tr("场景库")}</span>
                          </button>
                        </>
                      )}
                      {hasHarness && (
                        <button
                          type="button"
                          data-open-harness="true"
                          onClick={() => onOpenOverlay("harness")}
                        >
                          <Sparkles size={15} />
                          <span>
                            {local("Adaptive layout rules", "界面自演化规则")}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                  <Suspense fallback={null}>
                    <UiMetricsPanel />
                  </Suspense>
                </div>
              </details>
            </div>
          )}

          {notice && (
            <p className="rtNotice" role="status" data-runtime-notice="">
              {notice}
            </p>
          )}
          {error && (
            <p className="rtError" role="alert" data-runtime-error="">
              {error}
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}
