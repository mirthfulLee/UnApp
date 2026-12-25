import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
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
  Plug,
  RefreshCw,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  agentDisplayName,
  agentStatusLabel,
  agentSubtitle,
} from "./agentCatalogUi";
import {
  clearPersistedAuthVault,
  logoutAccessSession,
  notifyAuthRequired,
} from "./authClient";
import { chooseLanguage, lang, local, tr } from "./i18n";
import type { PinRefreshInterval } from "./model";
import type {
  ProviderStatusInfo,
  StreamProviderId,
  UnifiedAgentStatusInfo,
} from "./protocol";
import type { Policy } from "./queue";
import type { Service } from "./services/contracts";
import type { StorageControllerState } from "./storage/index";
import { clearTemplates } from "./templates";
import { IconButton, Modal, type Update } from "./ui";
import { ChoiceSettings } from "./UiChoices.tsx";
import "./runtimeSettings.css";

const ConnectionsContent = lazy(() =>
  import("./FlowBoard").then((m) => ({ default: m.ConnectionsContent })),
);
const UiMetricsPanel = lazy(() =>
  import("./UiMetricsPanel").then((m) => ({ default: m.UiMetricsPanel })),
);

export type SettingsTab =
  | "general"
  | "agents"
  | "connections"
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
    effectiveLabel: string;
    mode: "custom" | "sample";
    source: "env" | "config" | "sample";
  };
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
  const res = await fetch("/api/runtime/settings", {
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
  const res = await fetch("/api/runtime/settings", {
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
  close: () => void;
  onSignedOut?: () => void;
  onRuntimeUpdated?: (snap: RuntimeSettingsSnapshot) => void;
  policy: Policy;
  onSelectPolicy: (p: Policy) => void;
  defaultPinRefresh: PinRefreshInterval;
  onSelectDefaultPinRefresh: (interval: PinRefreshInterval) => void;
  busy: boolean;
  saved: boolean;
  hasReview: boolean;
  hasSoul: boolean;
  hasHarness: boolean;
  testDemoUi: boolean;
  storageState: StorageControllerState;
  storageNotice: string;
  onMigrateStorage: () => Promise<void>;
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
  close,
  onSignedOut,
  onRuntimeUpdated,
  policy,
  onSelectPolicy,
  defaultPinRefresh,
  onSelectDefaultPinRefresh,
  busy,
  saved,
  hasReview,
  hasSoul,
  hasHarness,
  testDemoUi,
  storageState,
  storageNotice,
  onMigrateStorage,
  onToggleStorage,
  onOpenOverlay,
  update,
}: RuntimeSettingsPanelProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [data, setData] = useState<RuntimeSettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [cleared, setCleared] = useState("");
  const [showAllSubscriptions, setShowAllSubscriptions] = useState(false);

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
  const [customArgsText, setCustomArgsText] = useState("");
  const [customModel, setCustomModel] = useState("");

  // Connections: Local files folder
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
    setLocalFilesRoot(snap.localFiles.configuredRoot ?? "");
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
      label: local("Agents", "Agent 后端"),
      icon: Cpu,
    },
    {
      id: "connections",
      label: local("Connections", "服务连接"),
      icon: Plug,
    },
    {
      id: "personalization",
      label: local("Personalization", "个性化"),
      icon: Sparkles,
    },
  ];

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
                  <span>{local("While processing", "处理时发送")}</span>
                  <select
                    aria-label={local("While processing", "处理时发送")}
                    value={policy}
                    onChange={(e) =>
                      onSelectPolicy(
                        e.target.value === "interrupt" ? "interrupt" : "queue",
                      )
                    }
                  >
                    <option value="queue">{local("Queue", "排队")}</option>
                    <option value="interrupt">
                      {local("Interrupt and send", "打断并发送")}
                    </option>
                  </select>
                </label>
                <label className="settingsPrefRow">
                  <span>
                    {local(
                      "Pinned apps background refresh",
                      "固定应用后台刷新频率",
                    )}
                  </span>
                  <select
                    aria-label={local(
                      "Pinned apps background refresh",
                      "固定应用后台刷新频率",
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
              </div>

              <div className="rtSection">
                <ChoiceSettings />
              </div>

              <div className="rtSection">
                <div className="rtSectionHead">
                  <h3>
                    <FolderOpen size={15} />
                    {local("Workspace & Data", "工作区与本地数据")}
                  </h3>
                </div>
                <div className="settingsQuickList">
                  {storageState.serverAvailable && (
                    <>
                      <button
                        type="button"
                        data-storage-migrate=""
                        disabled={busy}
                        onClick={() => void onMigrateStorage()}
                      >
                        <FolderOpen size={15} />
                        <span>
                          {local(
                            "Sync browser data to local database",
                            "同步浏览器数据到本地保存",
                          )}
                        </span>
                        <small role="status" data-storage-notice="">
                          {storageNotice ||
                            (storageState.mode === "server"
                              ? local("Saved locally", "本地自动保存")
                              : local("Browser only", "仅浏览器"))}
                        </small>
                      </button>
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
                      </button>
                    </>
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
                    <span>{tr("恢复示例数据")}</span>
                  </button>
                </div>
              </div>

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
                    <span>{local("1-min Showcase", "1 分钟范式演示")}</span>
                  </button>
                  <button type="button" onClick={() => onOpenOverlay("goal")}>
                    <FolderOpen size={15} />
                    <span>{local("Examples & services", "示例与服务")}</span>
                  </button>
                  <button type="button" onClick={() => onOpenOverlay("help")}>
                    <Keyboard size={15} />
                    <span>{local("Keyboard shortcuts", "快捷键")}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === "agents" && (
            <div className="rtPanel">
              <div className="rtSection">
                <div className="rtSectionHead">
                  <h3>
                    <Cpu size={15} />
                    {local("Window Agent Candidates", "窗口候选 Agent 管理")}
                  </h3>
                  <IconButton
                    label={local("Refresh agent status", "刷新状态")}
                    disabled={loading || saving}
                    onClick={() => void load()}
                  >
                    <RefreshCw size={14} />
                  </IconButton>
                </div>
                <p className="rtHint">
                  {local(
                    "Turn on the agents you want to choose from in each window. Switching an agent in one window won't affect other windows.",
                    "勾选需要出现在窗口选择器中的候选 Agent；每个窗口均可独立切换，互不影响。",
                  )}
                </p>

                {data ? (
                  <>
                    {(data.envOverrides.agent || data.envOverrides.provider) && (
                      <p className="rtHint">
                        {local(
                          "An environment variable is pinning the default agent for this session.",
                          "当前会话由环境变量指定了默认 Agent。",
                        )}
                      </p>
                    )}

                    <label className="settingsPrefRow">
                      <span>
                        {local(
                          "Default agent for new windows",
                          "新窗口默认 Agent",
                        )}
                      </span>
                      <select
                        aria-label={local(
                          "Default agent for new windows",
                          "新窗口默认 Agent",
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

                    {/* Local Agents */}
                    <div className="rtGroup" data-runtime-group="subscription">
                      <div className="rtSectionHead">
                        <span className="rtAcpGroupLabel">
                          {local("Local Agents", "本地 Agent")}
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
                                  `Hide ${uninstalledSubs.length} uninstalled agents`,
                                  `收起未安装的 ${uninstalledSubs.length} 个本地 Agent`,
                                )
                              : local(
                                  `Show ${uninstalledSubs.length} more local agents`,
                                  `展开其余 ${uninstalledSubs.length} 个本地 Agent`,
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

                      <details
                        className="rtDetails"
                        data-runtime-subscription-config=""
                      >
                        <summary>
                          <span>
                            {local(
                              "Optional model overrides for local agents",
                              "本地 Agent 模型偏好（可选）",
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
                                "Antigravity reasoning effort",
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
                              <option value="low">low</option>
                              <option value="medium">medium</option>
                              <option value="high">high</option>
                              <option value="xhigh">xhigh</option>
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
                                "Other local agent model override",
                                "其他本地 Agent 模型覆盖",
                              )}
                            </span>
                            <input
                              className="field"
                              type="text"
                              placeholder={local(
                                "Leave blank for agent default",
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

                    {/* Remote & Custom Agents */}
                    <div className="rtGroup" data-runtime-group="protocol">
                      <div className="rtSectionHead">
                        <span className="rtAcpGroupLabel">
                          {local("Remote & Custom Endpoints", "远程与自定义端点")}
                        </span>
                      </div>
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
                            {local("Configure AG-UI Endpoint", "配置 AG-UI 远程端点")}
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
                            <span>{local("Model (optional)", "模型名称（可选）")}</span>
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
                                    "AG-UI endpoint saved.",
                                    "AG-UI 端点配置已保存。",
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
                            {local("Configure Custom Agent", "配置自定义本地 Agent")}
                          </span>
                          <ChevronDown size={14} />
                        </summary>
                        <div className="rtFormGrid">
                          <label>
                            <span>
                              {local(
                                "Local executable (command name or absolute path)",
                                "本地可执行文件（命令名或绝对路径）",
                              )}
                            </span>
                            <input
                              className="field"
                              type="text"
                              placeholder="/usr/local/bin/my-agent"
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
                                "Leave blank for agent default",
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
                                    "Custom agent settings saved.",
                                    "自定义 Agent 配置已保存。",
                                  ),
                                );
                              }}
                            >
                              {local("Save", "保存")}
                            </button>
                          </div>
                        </div>
                      </details>
                    </div>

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
                            "No ready agent detected yet. Sign in to a local agent or configure a remote endpoint above.",
                            "暂未检测到已就绪的 Agent，请登录本地 Agent 或在上方配置远程端点。",
                          )}
                        </p>
                      )}
                  </>
                ) : (
                  <p className="rtHint">
                    {loading
                      ? local("Loading agents…", "正在检测可用 Agent…")
                      : local("Could not load agents.", "无法读取 Agent 状态。")}
                  </p>
                )}
              </div>
            </div>
          )}

          {tab === "connections" && (
            <div className="rtPanel">
              <div className="rtSection">
                <div className="rtSectionHead">
                  <h3>
                    <FolderOpen size={15} />
                    {local("Local Files Folder", "本地文件夹范围")}
                  </h3>
                  {data && (
                    <span
                      className="rtBadge ok"
                      data-runtime-local-files-mode={data.localFiles.mode}
                    >
                      {data.localFiles.mode === "custom"
                        ? `${local("Folder", "已指定")}: ${data.localFiles.effectiveLabel}`
                        : local("Sample workspace", "内置样例目录")}
                    </span>
                  )}
                </div>
                <div className="rtFormGrid">
                  <label>
                    <span>
                      {local(
                        "Choose a folder UnApp can access (system and credential folders are automatically protected)",
                        "指定允许访问的本地文件夹（系统目录与敏感凭据目录自动隔离保护）",
                      )}
                    </span>
                    <input
                      className="field"
                      type="text"
                      placeholder={local(
                        "e.g. ~/Documents/notes (leave blank for sample workspace)",
                        "例如 ~/Documents/notes（留空使用内置样例目录）",
                      )}
                      value={localFilesRoot}
                      disabled={saving}
                      data-runtime-local-files-root=""
                      onChange={(e) => setLocalFilesRoot(e.target.value)}
                    />
                  </label>
                  <div className="rtInline">
                    <button
                      type="button"
                      className="primary"
                      disabled={saving}
                      data-runtime-save-root=""
                      onClick={() =>
                        void submitPatch(
                          { localFilesRoot: localFilesRoot.trim() || null },
                          local(
                            "Local folder updated and active immediately.",
                            "本地文件夹设置已保存并立即生效。",
                          ),
                        )
                      }
                    >
                      {local("Apply folder", "应用目录")}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={saving}
                      data-runtime-reset-root=""
                      onClick={() =>
                        void submitPatch(
                          { localFilesRoot: null },
                          local(
                            "Switched back to built-in sample workspace.",
                            "已恢复为内置样例目录。",
                          ),
                        )
                      }
                    >
                      {local("Use sample workspace", "恢复样例目录")}
                    </button>
                  </div>
                  {data?.envOverrides.localFilesRoot && (
                    <p className="rtHint">
                      {local(
                        "A folder path is currently pinned by environment configuration.",
                        "当前本地文件夹路径由环境变量优先指定。",
                      )}
                    </p>
                  )}
                </div>
              </div>

              <div className="rtSection">
                <div className="rtSectionHead">
                  <h3>
                    <Plug size={15} />
                    {local(
                      "Services & Authorizations",
                      "服务连接与授权",
                    )}
                  </h3>
                </div>
                <Suspense fallback={null}>
                  <ConnectionsContent update={update} onLaunched={close} />
                </Suspense>
              </div>

              {data?.accessSecurity && data?.vault && (
                <div className="rtSection" data-runtime-security-section="">
                  <div className="rtSectionHead">
                    <h3>
                      <Lock size={15} />
                      {local("Access & Saved Authorizations", "访问保护与已存授权")}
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
                          {local("Workspace sync profile", "工作区同步分组")}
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
                          {local("Saved authorizations", "已保存的服务授权")}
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
                                "Failed to clear saved authorizations.",
                                "清空已存授权失败。",
                              ),
                            );
                          } else {
                            await load();
                            setNotice(
                              local(
                                "Cleared all saved service authorizations.",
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
                      {local("Clear saved authorizations", "清空已存授权")}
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
              <div className="rtSection">
                <div className="rtSectionHead">
                  <h3>
                    <Sparkles size={15} />
                    {local("Personalization & Learning", "个性化与界面学习")}
                  </h3>
                </div>
                {hasSoul || hasHarness ? (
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
                ) : (
                  <p className="rtHint" data-personalization-pure-core="">
                    {local(
                      "Optional personalization extensions are disabled in this session. Basic layout defaults can still be adjusted under General.",
                      "当前会话未开启扩展个性化功能，基础布局与密度偏好仍可在「通用与外观」中调整。",
                    )}
                  </p>
                )}
              </div>

              <div className="rtSection">
                <Suspense fallback={null}>
                  <UiMetricsPanel />
                </Suspense>
              </div>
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
