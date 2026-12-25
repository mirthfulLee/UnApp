import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Cpu,
  FolderOpen,
  Globe,
  KeyRound,
  Lock,
  LogOut,
  Plug,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { chooseLanguage, lang, local } from "./i18n";
import {
  clearPersistedAuthVault,
  logoutAccessSession,
  notifyAuthRequired,
} from "./authClient";
import { mcpRpc } from "./mcpClient";
import type {
  ProviderStatusInfo,
  StreamProviderId,
  UnifiedAgentStatusInfo,
} from "./protocol";
import type { Service, Status } from "./services/contracts";
import { IconButton, Modal } from "./ui";
import "./runtimeSettings.css";

type McpConnectorOverview = {
  id: Service;
  external: boolean;
  externalHost?: string;
  supportsTwoPhaseWrite: boolean;
  writeTools: string[];
};

export type RuntimeSettingsSnapshot = {
  activeAgentId: string;
  effectiveAgentId: string;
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
      data.detail ||
        local("Failed to load runtime settings.", "无法读取运行时配置。"),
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
      data.detail ||
        local("Failed to save runtime settings.", "无法保存运行时配置。"),
    );
  }
  return data;
}

function transportBadgeLabel(
  transport: UnifiedAgentStatusInfo["detectedTransport"],
): string {
  switch (transport) {
    case "acp":
      return "ACP";
    case "app-server":
      return "App Server";
    case "codex-exec":
      return "Native CLI";
    case "claude-cli":
      return "Native CLI";
    case "agy-cli":
      return "Native CLI";
    case "http-sse":
      return "HTTP SSE";
    case "ag-ui":
      return "AG-UI";
    case "offline-demo":
      return local("Offline", "离线");
    default:
      return "";
  }
}

function isolationBadgeLabel(
  isolation: UnifiedAgentStatusInfo["capabilities"]["readOnlyIsolation"],
): string {
  switch (isolation) {
    case "protocol":
      return local("Protocol Read-Only", "协议只读");
    case "sandbox":
      return local("Sandboxed", "沙箱隔离");
    case "endpoint":
      return local("Remote Endpoint", "远程端点");
    case "offline":
      return local("Zero Network", "零外网");
  }
}

export function RuntimeSettingsPanel({
  close,
  onSignedOut,
}: {
  close: () => void;
  onSignedOut?: () => void;
}) {
  const [data, setData] = useState<RuntimeSettingsSnapshot | null>(null);
  const [mcpStatuses, setMcpStatuses] = useState<Status[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [showAllSubscriptions, setShowAllSubscriptions] = useState(false);

  // Subscription options
  const [agModel, setAgModel] = useState("");
  const [agEffort, setAgEffort] = useState<
    "" | "low" | "medium" | "high" | "xhigh"
  >("");
  const [acpModel, setAcpModel] = useState("");

  // Protocol: OpenAI-Compatible
  const [apiBase, setApiBase] = useState("");
  const [openaiModel, setOpenaiModel] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");

  // Protocol: AG-UI Endpoint
  const [agUiUrl, setAgUiUrl] = useState("");
  const [agUiModel, setAgUiModel] = useState("");
  const [agUiTokenInput, setAgUiTokenInput] = useState("");

  // Protocol: Custom ACP Command
  const [customAcpCmd, setCustomAcpCmd] = useState("");
  const [customAcpArgsText, setCustomAcpArgsText] = useState("");
  const [customAcpModel, setCustomAcpModel] = useState("");

  // Local files
  const [localFilesRoot, setLocalFilesRoot] = useState("");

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
    setCustomAcpCmd(snap.customAcp.command);
    setCustomAcpArgsText(snap.customAcp.args.join(" "));
    setCustomAcpModel(snap.customAcp.model);
    setLocalFilesRoot(snap.localFiles.configuredRoot ?? "");
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [snap, mcp] = await Promise.all([
        fetchRuntimeSettings(),
        mcpRpc<Status[]>({ op: "status" }).catch(() => [] as Status[]),
      ]);
      syncForm(snap);
      setMcpStatuses(mcp);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Failed to load runtime settings.", "无法读取运行时配置。"),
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
      const mcp = await mcpRpc<Status[]>({ op: "status" }).catch(
        () => [] as Status[],
      );
      setMcpStatuses(mcp);
      setNotice(successMsg);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Failed to update settings.", "保存配置失败。"),
      );
    } finally {
      setSaving(false);
    }
  };

  const selectAgent = (agent: UnifiedAgentStatusInfo) =>
    submitPatch(
      { activeAgentId: agent.id },
      local(
        `Active backend switched to ${agent.name} (${agent.id}).`,
        `已切换当前后端为 ${agent.name} (${agent.id})。`,
      ),
    );

  const statusMap = new Map(mcpStatuses.map((s) => [s.id, s]));
  const agents = data?.agents ?? [];
  const subscriptions = agents.filter((a) => a.category === "subscription");
  const installedSubs = subscriptions.filter((a) => a.available);
  const uninstalledSubs = subscriptions.filter((a) => !a.available);
  const protocolEndpoints = agents.filter((a) => a.category === "protocol");
  const demoAgents = agents.filter((a) => a.category === "demo");
  const activeAgent = agents.find((a) => a.id === data?.effectiveAgentId);

  const renderAgentRow = (agent: UnifiedAgentStatusInfo) => {
    const isActive = data?.effectiveAgentId === agent.id;
    const transportLabel = transportBadgeLabel(agent.detectedTransport);
    return (
      <button
        key={agent.id}
        type="button"
        className="rtProviderBtn"
        aria-pressed={isActive}
        disabled={saving || Boolean(data?.envOverrides.agent)}
        data-runtime-agent={agent.id}
        data-runtime-provider={agent.id}
        data-runtime-agent-category={agent.category}
        onClick={() => void selectAgent(agent)}
      >
        <span className="rtProviderInfo">
          <strong>
            {agent.name}
            {isActive ? " · " + local("Active", "当前") : ""}
          </strong>
          <small>{agent.detail}</small>
          <span className="rtCapRow">
            {transportLabel && (
              <span
                className="rtCapTag transport"
                data-runtime-agent-transport={agent.detectedTransport ?? ""}
              >
                {transportLabel}
              </span>
            )}
            {agent.capabilities.streaming && (
              <span className="rtCapTag">
                {local("Streaming", "流式")}
              </span>
            )}
            {agent.capabilities.jsonSchema && (
              <span className="rtCapTag">Schema</span>
            )}
            <span className="rtCapTag">
              {isolationBadgeLabel(agent.capabilities.readOnlyIsolation)}
            </span>
          </span>
        </span>
        <span className={"rtBadge" + (agent.available ? " ok" : " warn")}>
          {agent.available ? <Check size={12} /> : null}
          {agent.available
            ? local("Available", "可用")
            : local("Not ready", "未就绪")}
        </span>
      </button>
    );
  };

  return (
    <Modal
      title={local("Runtime & Connectors", "运行时与连接器设置")}
      close={close}
    >
      <div className="rtPanel" data-runtime-settings-panel="">
        <div className="rtSection">
          <div className="rtSectionHead">
            <h3>
              <Globe size={15} />
              {local("Language (instant switch)", "界面语言（热切换不刷新）")}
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
              "Switches UI language immediately while preserving your active workspace and uncommitted drafts.",
              "即时切换界面中英文，无需刷新页面，保留当前工作区与未提交草稿。",
            )}
          </p>
        </div>

        <div className="rtSection">
          <div className="rtSectionHead">
            <h3>
              <Cpu size={15} />
              {local("Model Providers & Agents", "模型后端与 Agent 目录")}
            </h3>
            <IconButton
              label={local("Refresh agent status", "刷新后端状态")}
              disabled={loading || saving}
              onClick={() => void load()}
            >
              <RefreshCw size={14} />
            </IconButton>
          </div>

          {data ? (
            <>
              {(data.envOverrides.agent || data.envOverrides.provider) && (
                <p className="rtHint">
                  {local(
                    "UNAPP_AGENT / UNAPP_PROVIDER environment variable is active and takes precedence over UI selection.",
                    "当前检测到 UNAPP_AGENT / UNAPP_PROVIDER 环境变量，优先于界面切换。",
                  )}
                </p>
              )}

              {/* Group 1: Local Subscription Agents */}
              <div
                className="rtGroup"
                data-runtime-group="subscription"
              >
                <div className="rtSectionHead">
                  <span className="rtAcpGroupLabel">
                    {local("Local Subscription Agents", "本地订阅 Agent")}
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
                      `${installedSubs.length} of ${subscriptions.length} detected`,
                      `本机已就绪 ${installedSubs.length} / ${subscriptions.length}`,
                    )}
                  </span>
                </div>
                <p className="rtHint">
                  {local(
                    "Each local CLI agent appears once with strict read-only isolation (zero API keys, zero silent npx/uvx downloads).",
                    "每个本地订阅 Agent 仅呈现一次，统一运行于只读隔离环境（无需额外 API Key，严禁静默 npx/uvx 拉包）。",
                  )}
                </p>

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
                            `收起未安装的 ${uninstalledSubs.length} 个订阅 Agent`,
                          )
                        : local(
                            `Show ${uninstalledSubs.length} more official agents (install on demand)`,
                            `展开其余 ${uninstalledSubs.length} 个官方订阅 Agent（按需安装）`,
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

                {activeAgent?.category === "subscription" && (
                  <div
                    className="rtSubCard"
                    data-runtime-subscription-config=""
                  >
                    <strong>
                      {local(
                        `${activeAgent.name} Options`,
                        `${activeAgent.name} 运行参数`,
                      )}
                    </strong>
                    {activeAgent.installHint && !activeAgent.available && (
                      <p className="rtHint">
                        <strong>
                          {local("Install hint:", "安装提示：")}
                        </strong>{" "}
                        <code>{activeAgent.installHint}</code>
                      </p>
                    )}
                    {activeAgent.id === "antigravity" ? (
                      <div className="rtFormGrid">
                        <label>
                          <span>
                            {local(
                              "Model override (optional, blank uses CLI default)",
                              "模型名称（可选，留空使用默认模型）",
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
                              "Reasoning Effort (optional)",
                              "思考档位 Effort（可选）",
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
                                  "Antigravity options saved to host runtime.json (0600).",
                                  "Antigravity 参数已保存到本机 runtime.json (0600)。",
                                ),
                              )
                            }
                          >
                            {local("Save Antigravity options", "保存 Antigravity 参数")}
                          </button>
                        </div>
                      </div>
                    ) : activeAgent.id !== "codex" ? (
                      <div className="rtFormGrid">
                        <label>
                          <span>
                            {local(
                              "Model override (optional, forwarded when supported)",
                              "模型覆盖（可选，支持时透传给 Agent）",
                            )}
                          </span>
                          <input
                            className="field"
                            type="text"
                            placeholder={local(
                              "Leave blank for agent default",
                              "留空使用 Agent 默认模型",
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
                            className="primary"
                            disabled={saving}
                            data-runtime-save-acp-model=""
                            onClick={() =>
                              void submitPatch(
                                { acp: { model: acpModel } },
                                local(
                                  "Agent model override saved to host runtime.json (0600).",
                                  "Agent 模型覆盖已保存到本机 runtime.json (0600)。",
                                ),
                              )
                            }
                          >
                            {local("Save model override", "保存模型覆盖")}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="rtHint">
                        {local(
                          "Codex uses your local CLI account and model config via read-only app-server streaming with bundled desktop MCP tools isolated.",
                          "Codex 直接复用本机 CLI 登录与模型配置，通过只读 app-server 增量流式协议运行，并自动隔离桌面内置 MCP 工具。",
                        )}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Group 2: Protocol Endpoints */}
              <div className="rtGroup" data-runtime-group="protocol">
                <div className="rtSectionHead">
                  <span className="rtAcpGroupLabel">
                    {local("Protocol Endpoints", "协议端点")}
                  </span>
                </div>
                <div className="rtProviders">
                  {protocolEndpoints.map(renderAgentRow)}
                </div>

                {/* OpenAI-Compatible Endpoint Config */}
                <div className="rtSubCard" data-runtime-openai-section="">
                  <strong>
                    {local(
                      "OpenAI-Compatible API (HTTP SSE)",
                      "OpenAI-Compatible 接口配置（HTTP SSE）",
                    )}
                  </strong>
                  <div className="rtFormGrid">
                    <label>
                      <span>
                        {local(
                          "OpenAI-compatible Base URL",
                          "OpenAI-compatible 接口地址",
                        )}
                      </span>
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
                        {local(
                          "API Key (optional, write-only)",
                          "API Key（可选，仅写入不回显）",
                        )}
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
                              ? local("Set via env", "来自环境变量")
                              : local("Saved (0600)", "已保存 (0600)")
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
                                "Enter API key (never echoed)",
                                "输入 API Key（绝不回显）",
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
                              "OpenAI-compatible settings saved to host runtime.json (0600).",
                              "OpenAI-compatible 配置已保存到本机 runtime.json (0600)。",
                            ),
                          )
                        }
                      >
                        {local("Save OpenAI config", "保存 OpenAI 配置")}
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
                </div>

                {/* Standalone AG-UI Endpoint Config */}
                <div className="rtSubCard" data-runtime-agui-section="">
                  <strong>
                    {local(
                      "AG-UI Protocol Endpoint (@ag-ui/antigravity)",
                      "AG-UI 协议端点（@ag-ui/antigravity）",
                    )}
                  </strong>
                  <p className="rtHint">
                    {local(
                      "Connects to any standard AG-UI HTTP SSE endpoint using the MIT @ag-ui/antigravity client.",
                      "直接复用 MIT 官方 @ag-ui/antigravity 客户端连接标准 AG-UI HTTP SSE 端点。",
                    )}
                  </p>
                  <div className="rtFormGrid">
                    <label>
                      <span>
                        {local(
                          "AG-UI Endpoint URL (http:// or https://)",
                          "AG-UI 端点地址（仅支持 http:// 或 https://）",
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
                        {local(
                          "Bearer Auth Token (optional, write-only)",
                          "Bearer 鉴权令牌（可选，仅写入不回显）",
                        )}
                        <span
                          className={
                            "rtBadge" + (data.agUi.hasAuthToken ? " ok" : "")
                          }
                          data-runtime-has-ag-token={String(
                            data.agUi.hasAuthToken,
                          )}
                        >
                          {data.agUi.hasAuthToken
                            ? data.agUi.tokenSource === "env"
                              ? local("Set via env", "来自环境变量")
                              : local("Saved (0600)", "已保存 (0600)")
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
                                "Enter Bearer token (never echoed)",
                                "输入 Bearer 令牌（绝不回显）",
                              )
                        }
                        value={agUiTokenInput}
                        disabled={saving || data.envOverrides.agUiToken}
                        data-runtime-ag-token=""
                        onChange={(e) => setAgUiTokenInput(e.target.value)}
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
                              "AG-UI endpoint settings saved to host runtime.json (0600).",
                              "AG-UI 端点配置已保存到本机 runtime.json (0600)。",
                            ),
                          )
                        }
                      >
                        {local("Save AG-UI config", "保存 AG-UI 配置")}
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
                                "Saved AG-UI auth token removed.",
                                "已清除保存的 AG-UI 令牌。",
                              ),
                            )
                          }
                        >
                          {local("Clear saved token", "清除已存令牌")}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Custom ACP Command Config */}
                <div className="rtSubCard" data-runtime-custom-acp-section="">
                  <strong>
                    {local(
                      "Custom ACP Command (Read-Only Local Stdio)",
                      "自定义 ACP 命令（本地只读 Stdio）",
                    )}
                  </strong>
                  <p className="rtHint">
                    {local(
                      "Connect any local ACP-compatible binary (strictly rejects shell metacharacters, .., and implicit npx/uvx runners).",
                      "接入任意本地标准 ACP 可执行文件（严格拒绝 shell 元字符、.. 及 npx/uvx 自动拉包）。",
                    )}
                  </p>
                  <div className="rtFormGrid">
                    <label>
                      <span>
                        {local(
                          "Custom ACP Executable (binary name or absolute path)",
                          "自定义 ACP 可执行文件（命令名或绝对路径）",
                        )}
                      </span>
                      <input
                        className="field"
                        type="text"
                        placeholder="/usr/local/bin/my-acp-agent"
                        value={customAcpCmd}
                        disabled={saving || data.envOverrides.acpBin}
                        data-runtime-acp-custom-cmd=""
                        onChange={(e) => setCustomAcpCmd(e.target.value)}
                      />
                    </label>
                    <label>
                      <span>
                        {local(
                          "Custom Arguments (optional, space-separated safe flags)",
                          "自定义参数（可选，空格分隔的安全参数）",
                        )}
                      </span>
                      <input
                        className="field"
                        type="text"
                        placeholder="--acp --stdio"
                        value={customAcpArgsText}
                        disabled={saving}
                        data-runtime-acp-custom-args=""
                        onChange={(e) => setCustomAcpArgsText(e.target.value)}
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
                        value={customAcpModel}
                        disabled={saving || data.envOverrides.acpModel}
                        data-runtime-custom-acp-model=""
                        onChange={(e) => setCustomAcpModel(e.target.value)}
                      />
                    </label>
                    <div className="rtInline">
                      <button
                        type="button"
                        className="primary"
                        disabled={saving}
                        data-runtime-save-custom-acp=""
                        onClick={() => {
                          const parsedArgs = customAcpArgsText
                            .trim()
                            .split(/\s+/)
                            .filter(Boolean);
                          void submitPatch(
                            {
                              customAcp: {
                                command: customAcpCmd,
                                args: parsedArgs,
                                model: customAcpModel,
                              },
                            },
                            local(
                              "Custom ACP settings saved to host runtime.json (0600).",
                              "自定义 ACP 配置已保存到本机 runtime.json (0600)。",
                            ),
                          );
                        }}
                      >
                        {local("Save Custom ACP", "保存自定义 ACP")}
                      </button>
                    </div>
                  </div>
                </div>

                <p className="rtHint">
                  <ShieldCheck size={12} style={{ verticalAlign: "middle" }} />{" "}
                  {local(
                    "Credentials are stored only in host ~/.config/unapp/runtime.json (0600), never in SQLite workspace state or browser storage.",
                    "凭据仅写入本机 ~/.config/unapp/runtime.json (0600)，严禁写入 SQLite 工作区或浏览器存储，也不在接口明文回显。",
                  )}
                </p>
              </div>

              {/* Group 3: Offline Demo (automated test mode only) */}
              {demoAgents.length > 0 && (
                <div className="rtGroup" data-runtime-group="demo">
                  <div className="rtSectionHead">
                    <span className="rtAcpGroupLabel">
                      {local("Offline Demo", "离线演示")}
                    </span>
                  </div>
                  <div className="rtProviders">
                    {demoAgents.map(renderAgentRow)}
                  </div>
                </div>
              )}
              {demoAgents.length === 0 &&
                installedSubs.length === 0 &&
                protocolEndpoints.every((a) => !a.available) && (
                  <p className="rtHint" data-runtime-no-ready-agent="">
                    {local(
                      "No ready backend agent detected. Sign in to a local CLI or configure a protocol endpoint above.",
                      "未检测到已就绪的后端 Agent，请在上方登录本地 CLI 或配置协议端点。",
                    )}
                  </p>
                )}
            </>
          ) : (
            <p className="rtHint">
              {loading
                ? local("Loading runtime settings…", "正在读取运行时配置…")
                : local("Runtime settings unavailable.", "无法读取运行时配置。")}
            </p>
          )}
        </div>

        <div className="rtSection">
          <div className="rtSectionHead">
            <h3>
              <FolderOpen size={15} />
              {local("local-files Whitelist Root", "local-files 白名单根目录")}
            </h3>
            {data && (
              <span
                className="rtBadge ok"
                data-runtime-local-files-mode={data.localFiles.mode}
              >
                {data.localFiles.mode === "custom"
                  ? `${local("Custom", "自定义")}: ${data.localFiles.effectiveLabel}`
                  : local("Sample workspace", "内置样例目录")}
              </span>
            )}
          </div>
          <div className="rtFormGrid">
            <label>
              <span>
                {local(
                  "Allowed local directory (realpath verified; / and ~/.ssh, ~/.aws, ~/.gnupg, ~/.config are blocked)",
                  "允许访问的本地目录（realpath 校验；严格拒绝 / 及 ~/.ssh、~/.aws、~/.gnupg、~/.config 等敏感目录）",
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
                      "local-files whitelist root updated and active immediately.",
                      "local-files 白名单根目录已保存并立即生效。",
                    ),
                  )
                }
              >
                {local("Apply root directory", "应用根目录")}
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
                      "Reset local-files to built-in sample workspace.",
                      "已恢复 local-files 为内置样例目录。",
                    ),
                  )
                }
              >
                {local("Use sample workspace", "恢复内置样例目录")}
              </button>
            </div>
            {data?.envOverrides.localFilesRoot && (
              <p className="rtHint">
                {local(
                  "UNAPP_LOCAL_FILES_ROOT environment variable is active and takes precedence.",
                  "当前已设置 UNAPP_LOCAL_FILES_ROOT 环境变量，优先于界面配置。",
                )}
              </p>
            )}
          </div>
        </div>

        {data?.accessSecurity && data?.vault && (
          <div className="rtSection" data-runtime-security-section="">
            <div className="rtSectionHead">
              <h3>
                <Lock size={15} />
                {local(
                  "Access Security & Encrypted Vault",
                  "访问安全与加密授权库",
                )}
              </h3>
              <span
                className={
                  "rtBadge" +
                  (data.accessSecurity.mode === "token" ? " ok" : "")
                }
                data-runtime-access-mode={data.accessSecurity.mode}
              >
                {data.accessSecurity.mode === "token"
                  ? local("Multi-device token", "多端口令保护")
                  : local("Local loopback", "本机回环")}
              </span>
            </div>
            <div className="rtConnectors">
              <div className="rtConnectorRow">
                <span>
                  <strong>
                    {local("Workspace sync scope", "工作区同步 Scope")}
                  </strong>
                </span>
                <span className="rtBadge ok" data-runtime-workspace-scope="">
                  {data.accessSecurity.workspaceScope}
                  {data.accessSecurity.unifiedScope
                    ? " · " + local("Unified", "跨端统一")
                    : ""}
                </span>
              </div>
              <div className="rtConnectorRow">
                <span>
                  <strong>
                    {local(
                      "Encrypted authorization vault",
                      "加密授权库 (AES-256-GCM)",
                    )}
                  </strong>
                  <small>
                    {" "}
                    ·{" "}
                    {data.vault.enabled
                      ? local(
                          `${data.vault.persistedMcpGrants} MCP · ${data.vault.persistedGoogleTokens} OAuth persisted`,
                          `已保存 ${data.vault.persistedMcpGrants} 个 MCP · ${data.vault.persistedGoogleTokens} 个 OAuth 授权`,
                        )
                      : local("Disabled via env", "已通过环境变量关闭")}
                  </small>
                </span>
                <span
                  className={"rtBadge" + (data.vault.enabled ? " ok" : " warn")}
                  data-runtime-vault-enabled={String(data.vault.enabled)}
                  data-runtime-vault-mcp={String(data.vault.persistedMcpGrants)}
                >
                  {data.vault.enabled
                    ? local("Restart-persistent", "重启持久化已启用")
                    : local("Disabled", "未启用")}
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
                          "Failed to clear persisted authorizations.",
                          "清空持久化授权失败。",
                        ),
                      );
                    } else {
                      await load();
                      setNotice(
                        local(
                          "Cleared all persisted MCP & OAuth authorizations.",
                          "已清空所有持久化的 MCP 与 OAuth 授权。",
                        ),
                      );
                    }
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                <Trash2 size={14} />
                {local("Clear persisted authorizations", "清空持久化授权")}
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
            <p className="rtHint">
              {local(
                "Authorizations are encrypted with AES-256-GCM (0600) on the host. One-time write confirmation tokens are never persisted.",
                "已授权连接与 OAuth 令牌以本机 AES-256-GCM (0600) 加密落盘；一次性写确认 token 绝不持久化，重启即作废。",
              )}
            </p>
          </div>
        )}

        <div className="rtSection">
          <div className="rtSectionHead">
            <h3>
              <Plug size={15} />
              {local("MCP Connectors Overview", "MCP 连接器概览")}
            </h3>
          </div>
          <div className="rtConnectors" data-runtime-mcp-list="">
            {(data?.mcpConnectors ?? []).map((item) => {
              const live = statusMap.get(item.id);
              return (
                <div key={item.id} className="rtConnectorRow">
                  <span>
                    <code>{item.id}</code>{" "}
                    <small>
                      {item.external
                        ? `${local("External HTTPS", "外部 HTTPS")} (${item.externalHost})`
                        : item.supportsTwoPhaseWrite
                          ? `${local("Built-in · Read + 2-phase write", "内置 · 只读 + 两阶段写确认")} (${item.writeTools.join(", ")})`
                          : local("Built-in · Read-only", "内置 · 只读")}
                    </small>
                  </span>
                  <span
                    className={
                      "rtBadge" +
                      (live?.connected && live.grant !== "none" ? " ok" : "")
                    }
                  >
                    {live?.connected
                      ? live.grant === "none"
                        ? local("Connected · No grant", "已连接 · 未授权")
                        : `${local("Connected", "已连接")} · ${live.grant}`
                      : local("Idle", "未连接")}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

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
    </Modal>
  );
}
