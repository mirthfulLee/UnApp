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
import type { ProviderStatusInfo, StreamProviderId } from "./protocol";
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

type AcpPresetOverview = {
  id: string;
  name: string;
  vendor: string;
  registryId: string;
  installed: boolean;
  transport: "acp" | "claude-cli" | null;
  resolvedCommand: string;
  installHint: string;
};

export type RuntimeSettingsSnapshot = {
  activeProvider: StreamProviderId;
  effectiveProvider: StreamProviderId;
  envOverrides: {
    provider: boolean;
    antigravityMode: boolean;
    antigravityModel: boolean;
    antigravityEffort: boolean;
    antigravityUrl: boolean;
    antigravityToken: boolean;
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
  acp: {
    agentId: string;
    customCommand: string;
    customArgs: string[];
    model: string;
    installedCount: number;
    installedAgents: string[];
    presets: AcpPresetOverview[];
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
  providers: Record<StreamProviderId, ProviderStatusInfo>;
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

const PROVIDER_ORDER: readonly StreamProviderId[] = [
  "codex",
  "antigravity",
  "acp",
  "openai-compatible",
  "demo-stream",
];

function providerDisplayName(id: StreamProviderId): string {
  if (id === "acp") return "ACP (Universal)";
  return id;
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

  const [agMode, setAgMode] = useState<"cli" | "ag-ui">("cli");
  const [agModel, setAgModel] = useState("");
  const [agEffort, setAgEffort] = useState<"" | "low" | "medium" | "high" | "xhigh">("");
  const [agEndpointUrl, setAgEndpointUrl] = useState("");
  const [agAuthTokenInput, setAgAuthTokenInput] = useState("");

  const [acpAgentId, setAcpAgentId] = useState("claude-acp");
  const [acpCustomCommand, setAcpCustomCommand] = useState("");
  const [acpCustomArgsText, setAcpCustomArgsText] = useState("");
  const [acpModel, setAcpModel] = useState("");

  const [apiBase, setApiBase] = useState("");
  const [model, setModel] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [localFilesRoot, setLocalFilesRoot] = useState("");

  const syncForm = (snap: RuntimeSettingsSnapshot) => {
    setData(snap);
    setAgMode(snap.antigravity.mode);
    setAgModel(snap.antigravity.model);
    setAgEffort(snap.antigravity.effort);
    setAgEndpointUrl(snap.antigravity.endpointUrl);
    setAgAuthTokenInput("");
    setAcpAgentId(snap.acp.agentId);
    setAcpCustomCommand(snap.acp.customCommand);
    setAcpCustomArgsText(snap.acp.customArgs.join(" "));
    setAcpModel(snap.acp.model);
    setApiBase(snap.openaiCompatible.apiBase);
    setModel(snap.openaiCompatible.model);
    setApiKeyInput("");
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

  const statusMap = new Map(mcpStatuses.map((s) => [s.id, s]));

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
              {local("Model Providers", "模型 Provider 配置")}
            </h3>
            <IconButton
              label={local("Refresh provider status", "刷新 Provider 状态")}
              disabled={loading || saving}
              onClick={() => void load()}
            >
              <RefreshCw size={14} />
            </IconButton>
          </div>

          {data ? (
            <>
              <div className="rtProviders">
                {PROVIDER_ORDER.map((id) => {
                  const info = data.providers[id];
                  const isActive = data.effectiveProvider === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      className="rtProviderBtn"
                      aria-pressed={isActive}
                      disabled={saving}
                      data-runtime-provider={id}
                      onClick={() =>
                        void submitPatch(
                          { activeProvider: id },
                          local(
                            `Active provider switched to ${id}.`,
                            `已切换活动 Provider 为 ${id}。`,
                          ),
                        )
                      }
                    >
                      <span className="rtProviderInfo">
                        <strong>
                          {providerDisplayName(id)}{" "}
                          {isActive ? "· " + local("Active", "当前") : ""}
                        </strong>
                        <small>{info?.detail ?? ""}</small>
                      </span>
                      <span
                        className={"rtBadge" + (info?.available ? " ok" : " warn")}
                      >
                        {info?.available ? <Check size={12} /> : null}
                        {info?.available
                          ? local("Available", "可用")
                          : local("Unavailable", "不可用")}
                      </span>
                    </button>
                  );
                })}
              </div>
              {data.envOverrides.provider && (
                <p className="rtHint">
                  {local(
                    "UNAPP_PROVIDER environment variable is active and overrides UI selection.",
                    "当前检测到 UNAPP_PROVIDER 环境变量，优先于界面切换。",
                  )}
                </p>
              )}

              <div className="rtSubCard" data-runtime-antigravity-section="">
                <div className="rtSectionHead">
                  <strong>
                    {local(
                      "Antigravity Configuration",
                      "Antigravity 适配配置",
                    )}
                  </strong>
                  <div className="rtInline" role="tablist" aria-label={local("Antigravity mode", "Antigravity 运行模式")}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={agMode === "cli"}
                      className={agMode === "cli" ? "primary" : "secondary"}
                      disabled={saving || data.envOverrides.antigravityMode}
                      data-runtime-ag-mode="cli"
                      onClick={() => setAgMode("cli")}
                    >
                      {local("Local agy CLI", "本机 agy CLI")}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={agMode === "ag-ui"}
                      className={agMode === "ag-ui" ? "primary" : "secondary"}
                      disabled={saving || data.envOverrides.antigravityMode}
                      data-runtime-ag-mode="ag-ui"
                      onClick={() => setAgMode("ag-ui")}
                    >
                      {local("AG-UI Endpoint (@ag-ui/antigravity)", "AG-UI 端点（@ag-ui/antigravity）")}
                    </button>
                  </div>
                </div>
                <p className="rtHint">
                  {agMode === "cli"
                    ? local(
                        "Reuses your local Antigravity subscription via sandboxed `agy -p --output-format stream-json --sandbox --disable-slash-commands` with zero API keys.",
                        "零配置复用本机已登录的 Antigravity 订阅，以只读沙箱与流式 NDJSON 执行本地 `agy` CLI，无需额外 API Key。",
                      )
                    : local(
                        "Connects to an AG-UI Antigravity HTTP SSE server (`ag-ui-antigravity`) directly via the MIT `@ag-ui/antigravity` client.",
                        "直接复用 MIT 官方 `@ag-ui/antigravity` 客户端连接标准 `ag-ui-antigravity` HTTP SSE 端点。",
                      )}
                </p>
                <div className="rtFormGrid">
                  {agMode === "cli" ? (
                    <>
                      <label>
                        <span>
                          {local(
                            "Model (optional, blank uses CLI default)",
                            "模型名称（可选，留空使用 CLI 默认）",
                          )}
                        </span>
                        <input
                          className="field"
                          type="text"
                          placeholder="gemini-4-neon-high"
                          value={agModel}
                          disabled={saving || data.envOverrides.antigravityModel}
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
                          disabled={saving || data.envOverrides.antigravityEffort}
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
                            {local("CLI default", "CLI 默认")}
                          </option>
                          <option value="low">low</option>
                          <option value="medium">medium</option>
                          <option value="high">high</option>
                          <option value="xhigh">xhigh</option>
                        </select>
                      </label>
                    </>
                  ) : (
                    <>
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
                          value={agEndpointUrl}
                          disabled={saving || data.envOverrides.antigravityUrl}
                          data-runtime-ag-url=""
                          onChange={(e) => setAgEndpointUrl(e.target.value)}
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
                              "rtBadge" +
                              (data.antigravity.hasAuthToken ? " ok" : "")
                            }
                            data-runtime-has-ag-token={String(
                              data.antigravity.hasAuthToken,
                            )}
                          >
                            {data.antigravity.hasAuthToken
                              ? data.antigravity.tokenSource === "env"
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
                            data.antigravity.hasAuthToken
                              ? local(
                                  "Leave blank to keep existing token",
                                  "留空则保留已保存的令牌",
                                )
                              : local(
                                  "Enter Bearer token (never echoed)",
                                  "输入 Bearer 令牌（绝不回显）",
                                )
                          }
                          value={agAuthTokenInput}
                          disabled={saving || data.envOverrides.antigravityToken}
                          data-runtime-ag-token=""
                          onChange={(e) => setAgAuthTokenInput(e.target.value)}
                        />
                      </label>
                    </>
                  )}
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
                              mode: agMode,
                              model: agModel,
                              effort: agEffort,
                              endpointUrl: agEndpointUrl,
                              ...(agAuthTokenInput.trim()
                                ? { authToken: agAuthTokenInput.trim() }
                                : {}),
                            },
                          },
                          local(
                            "Antigravity settings saved to host runtime.json (0600).",
                            "Antigravity 配置已保存到本机 runtime.json (0600)。",
                          ),
                        )
                      }
                    >
                      {local("Save Antigravity config", "保存 Antigravity 配置")}
                    </button>
                    {data.antigravity.tokenSource === "config" && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={saving}
                        data-runtime-clear-ag-token=""
                        onClick={() =>
                          void submitPatch(
                            { antigravity: { clearAuthToken: true } },
                            local(
                              "Saved Antigravity auth token removed.",
                              "已清除保存的 Antigravity 令牌。",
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

              <div className="rtSubCard" data-runtime-acp-section="">
                {(() => {
                  const detectedPresets = data.acp.presets.filter((p) => p.installed);
                  const morePresets = data.acp.presets.filter((p) => !p.installed);
                  const selectedPreset = data.acp.presets.find(
                    (p) => p.id === acpAgentId,
                  );
                  return (
                    <>
                      <div className="rtSectionHead">
                        <strong>
                          {local(
                            "ACP (Universal) Subscriptions",
                            "通用 ACP 订阅通道",
                          )}
                        </strong>
                        <span
                          className={
                            "rtBadge" + (data.acp.installedCount > 0 ? " ok" : "")
                          }
                          data-runtime-acp-detected-count={String(
                            data.acp.installedCount,
                          )}
                        >
                          {local(
                            `${data.acp.installedCount} detected locally`,
                            `本机已就绪 ${data.acp.installedCount} 个`,
                          )}
                        </span>
                      </div>
                      <p className="rtHint">
                        {local(
                          "Unified Agent Client Protocol (`@agentclientprotocol/sdk`) host in strict read-only isolation (no FS/terminal capabilities, fail-closed permission denial). Reuses local subscription CLIs with zero silent npx downloads.",
                          "基于官方 `@agentclientprotocol/sdk` 的通用只读隔离 ACP 宿主（禁用文件/终端能力、fail-closed 拒绝一切写权限），复用本机已安装订阅 Agent，严禁静默 npx 拉包。",
                        )}
                      </p>

                      {detectedPresets.length > 0 && (
                        <div className="rtAcpGroup">
                          <span className="rtAcpGroupLabel">
                            {local("Detected locally", "本机已就绪")}
                          </span>
                          <div className="rtChipRow" data-runtime-acp-detected-list="">
                            {detectedPresets.map((preset) => (
                              <button
                                key={preset.id}
                                type="button"
                                className={
                                  "rtChip" +
                                  (acpAgentId === preset.id ? " active" : "")
                                }
                                aria-pressed={acpAgentId === preset.id}
                                disabled={saving || data.envOverrides.acpAgent}
                                data-runtime-acp-chip={preset.id}
                                onClick={() => setAcpAgentId(preset.id)}
                              >
                                <Check size={12} />
                                <span>{preset.name}</span>
                                <small>
                                  {preset.transport === "claude-cli"
                                    ? local("CLI fallback", "CLI 回退")
                                    : "ACP"}
                                </small>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="rtFormGrid">
                        <label>
                          <span>
                            {local(
                              "ACP Agent Preset or Custom Command",
                              "选择官方 ACP 预设或自定义命令",
                            )}
                          </span>
                          <select
                            className="field"
                            value={acpAgentId}
                            disabled={saving || data.envOverrides.acpAgent}
                            data-runtime-acp-agent=""
                            onChange={(e) => setAcpAgentId(e.target.value)}
                          >
                            {detectedPresets.length > 0 && (
                              <optgroup
                                label={local(
                                  "Detected locally (Ready)",
                                  "本机已就绪（立即可用）",
                                )}
                              >
                                {detectedPresets.map((preset) => (
                                  <option key={preset.id} value={preset.id}>
                                    {preset.name} ({preset.vendor}) ·{" "}
                                    {preset.resolvedCommand}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            <optgroup
                              label={local(
                                "More Official ACP Presets (install on demand)",
                                "更多官方 ACP 预设（按需安装）",
                              )}
                            >
                              {morePresets.map((preset) => (
                                <option key={preset.id} value={preset.id}>
                                  {preset.name} ({preset.vendor}) ·{" "}
                                  {preset.resolvedCommand}
                                </option>
                              ))}
                            </optgroup>
                            <optgroup
                              label={local("Custom ACP Command", "自定义 ACP 命令")}
                            >
                              <option value="custom">
                                {local(
                                  "Custom ACP Command (local binary + safe args)",
                                  "自定义 ACP 命令（本地可执行文件 + 安全参数）",
                                )}
                              </option>
                            </optgroup>
                          </select>
                        </label>

                        {selectedPreset && (
                          <p
                            className="rtHint"
                            data-runtime-acp-preset-hint={selectedPreset.id}
                          >
                            {selectedPreset.installed ? (
                              <>
                                <strong>{local("Ready:", "已就绪：")}</strong>{" "}
                                <code>{selectedPreset.resolvedCommand}</code>
                              </>
                            ) : (
                              <>
                                <strong>
                                  {local("Install on demand:", "按需安装提示：")}
                                </strong>{" "}
                                <code>{selectedPreset.installHint}</code>
                              </>
                            )}
                          </p>
                        )}

                        {acpAgentId === "custom" && (
                          <>
                            <label>
                              <span>
                                {local(
                                  "Custom ACP Executable (binary name or absolute path; shell metacharacters, .., and npx/uvx are blocked)",
                                  "自定义 ACP 可执行文件（命令名或绝对路径；严格拒绝 shell 元字符、.. 与 npx/uvx）",
                                )}
                              </span>
                              <input
                                className="field"
                                type="text"
                                placeholder="/usr/local/bin/my-acp-agent"
                                value={acpCustomCommand}
                                disabled={saving || data.envOverrides.acpBin}
                                data-runtime-acp-custom-cmd=""
                                onChange={(e) =>
                                  setAcpCustomCommand(e.target.value)
                                }
                              />
                            </label>
                            <label>
                              <span>
                                {local(
                                  "Custom Arguments (optional, space-separated safe flags)",
                                  "自定义参数（可选，空格分隔的安全参数数组）",
                                )}
                              </span>
                              <input
                                className="field"
                                type="text"
                                placeholder="--acp"
                                value={acpCustomArgsText}
                                disabled={saving}
                                data-runtime-acp-custom-args=""
                                onChange={(e) =>
                                  setAcpCustomArgsText(e.target.value)
                                }
                              />
                            </label>
                          </>
                        )}

                        <label>
                          <span>
                            {local(
                              "Model override (optional, forwarded when supported)",
                              "模型覆盖（可选，支持时透传给 ACP 会话或 Claude CLI）",
                            )}
                          </span>
                          <input
                            className="field"
                            type="text"
                            placeholder={local(
                              "Leave blank for agent default",
                              "留空则使用 Agent 默认模型",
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
                            data-runtime-save-acp=""
                            onClick={() => {
                              const parsedArgs = acpCustomArgsText
                                .trim()
                                .split(/\s+/)
                                .filter(Boolean);
                              void submitPatch(
                                {
                                  acp: {
                                    agentId: acpAgentId,
                                    model: acpModel,
                                    ...(acpAgentId === "custom"
                                      ? {
                                          customCommand: acpCustomCommand,
                                          customArgs: parsedArgs,
                                        }
                                      : {}),
                                  },
                                },
                                local(
                                  "ACP settings saved to host runtime.json (0600).",
                                  "ACP 配置已保存到本机 runtime.json (0600)。",
                                ),
                              );
                            }}
                          >
                            {local("Save ACP config", "保存 ACP 配置")}
                          </button>
                        </div>

                        <p className="rtHint">
                          {local(
                            "Tools not yet listed in the official ACP Registry (e.g. ZCode, Mimo Code) can connect via Custom ACP Command once they expose ACP stdio, or via the OpenAI-compatible provider.",
                            "暂未入驻官方 ACP Registry 的工具（如 ZCode、Mimo Code），可在提供标准 ACP stdio 后通过「自定义 ACP 命令」接入，或直接使用 OpenAI-compatible 通道。",
                          )}
                        </p>
                      </div>
                    </>
                  );
                })()}
              </div>

              <div className="rtSubCard">
                <strong>
                  {local(
                    "OpenAI-compatible Configuration",
                    "OpenAI-compatible 配置",
                  )}
                </strong>
                <div className="rtFormGrid">
                <label>
                  <span>
                    {local("OpenAI-compatible Base URL", "OpenAI-compatible 接口地址")}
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
                    value={model}
                    disabled={saving || data.envOverrides.openaiModel}
                    data-runtime-openai-model=""
                    onChange={(e) => setModel(e.target.value)}
                  />
                </label>
                <label>
                  <span className="rtInline">
                    <KeyRound size={13} />
                    {local("API Key (optional, write-only)", "API Key（可选，仅写入不回显）")}
                    <span
                      className={
                        "rtBadge" + (data.openaiCompatible.hasApiKey ? " ok" : "")
                      }
                      data-runtime-has-api-key={String(data.openaiCompatible.hasApiKey)}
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
                        : local("Enter API key (never echoed)", "输入 API Key（绝不回显）")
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
                            model,
                            ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
                          },
                        },
                        local(
                          "OpenAI-compatible settings saved to host runtime.json (0600).",
                          "OpenAI-compatible 配置已保存到本机 runtime.json (0600)。",
                        ),
                      )
                    }
                  >
                    {local("Save provider config", "保存 Provider 配置")}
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
                          local("Saved API key removed.", "已清除保存的 API Key。"),
                        )
                      }
                    >
                      {local("Clear saved key", "清除已存 Key")}
                    </button>
                  )}
                </div>
                <p className="rtHint">
                  <ShieldCheck size={12} style={{ verticalAlign: "middle" }} />{" "}
                  {local(
                    "Credentials are stored only in host ~/.config/unapp/runtime.json (0600), never in SQLite workspace state or browser storage.",
                    "凭据仅写入本机 ~/.config/unapp/runtime.json (0600)，严禁写入 SQLite 工作区或浏览器存储，也不在接口明文回显。",
                  )}
                </p>
                </div>
              </div>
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
              <span className="rtBadge ok" data-runtime-local-files-mode={data.localFiles.mode}>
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
                  <strong>{local("Workspace sync scope", "工作区同步 Scope")}</strong>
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
                    {local("Encrypted authorization vault", "加密授权库 (AES-256-GCM)")}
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
              {data.accessSecurity.required && data.accessSecurity.authenticated && (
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
