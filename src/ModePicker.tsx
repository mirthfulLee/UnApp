import { scoped } from "./identity.ts";
import { local, tr } from "./i18n.ts";
import { useEffect, useState } from "react";
import { Check, Monitor, RefreshCw, Sparkles } from "lucide-react";
import {
  isTestDemoUiEnabled,
  messages,
  post,
  statuses,
  type Access,
  type Mode,
  type ProviderStatusInfo,
  type StreamMode,
} from "./protocol";
import { IconButton, Modal } from "./ui";

// A previous choice of subscription-only mode is not consent to the configured provider's rates.
export const modeKey = scoped("personal-agent.model.2");
export function savedMode(): Mode {
  if (!isTestDemoUiEnabled()) return "codex";
  try {
    return localStorage.getItem(modeKey) === "codex" ? "codex" : "demo";
  } catch {
    return "demo";
  }
}

export function ModePicker({
  mode,
  choose,
  streamMode = "off",
  chooseStream,
  onOpenRuntimeSettings,
  close,
}: {
  mode: Mode;
  choose: (m: Mode) => void;
  streamMode?: StreamMode;
  chooseStream?: (s: StreamMode) => void;
  onOpenRuntimeSettings?: () => void;
  close: () => void;
}) {
  const testDemoUi = isTestDemoUiEnabled();
  const [status, setStatus] = useState<Access>();
  const [providerInfo, setProviderInfo] = useState<ProviderStatusInfo>();
  const [activeAgentName, setActiveAgentName] = useState<string>("Codex");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(24000),
    ]);
    setStatus(undefined);
    setProviderInfo(undefined);
    void post("status", {}, signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          const parsed = statuses.parse(data);
          setStatus(parsed.codex);
          setProviderInfo(parsed.provider);
          const matched = parsed.agents?.find(
            (a) => a.id === parsed.activeAgentId,
          );
          if (matched?.name) setActiveAgentName(matched.name);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setStatus({
            available: false,
            detail:
              e.message === messages.busy
                ? messages.busy
                : e.message === messages.timeout
                  ? messages.timeout
                  : messages.offline,
          });
      });
    return () => controller.abort();
  }, [retry]);
  return (
    <Modal title={tr("模型设置")} close={close}>
      <div className="row between">
        <h3>{tr("指令处理方式")}</h3>
        <IconButton
          label={tr("重新检查客户端")}
          disabled={!status}
          onClick={() => setRetry((x) => x + 1)}
        >
          <RefreshCw />
        </IconButton>
      </div>
      <div className="modelChoices">
        <button
          aria-pressed={mode === "codex"}
          disabled={!status?.available}
          onClick={() => choose("codex")}
        >
          <Sparkles />
          <span>
            <strong>{testDemoUi ? "Codex" : activeAgentName}</strong>
            <small>{status?.detail ?? tr("正在检查 WSL 客户端…")}</small>
          </span>
          {mode === "codex" && <Check />}
        </button>
        {testDemoUi && (
          <button aria-pressed={mode === "demo"} onClick={() => choose("demo")}>
            <Monitor />
            <span>
              <strong>{tr("本地演示")}</strong>
              <small>{tr("离线中文规则，不调用模型")}</small>
            </span>
            {mode === "demo" && <Check />}
          </button>
        )}
      </div>
      {chooseStream && (
        <div className="streamSettings" style={{ marginTop: 12 }}>
          <label
            style={{
              display: "grid",
              gap: 4,
              fontSize: 13,
            }}
          >
            <span>
              {local("Progressive streaming UI", "流式渐进渲染")}
            </span>
            <select
              className="field"
              aria-label={local("Progressive streaming UI", "流式渐进渲染")}
              value={streamMode === "demo-stream" && !testDemoUi ? "off" : streamMode}
              onChange={(e) => chooseStream(e.target.value as StreamMode)}
            >
              <option value="off">
                {local(
                  "Standard (instant local / single-shot API)",
                  "标准模式（本地快路 / 整包接口）",
                )}
              </option>
              <option value="stream">
                {local(
                  "Stream Ops (/api/intent/stream)",
                  "流式 Op 通道（/api/intent/stream）",
                )}
              </option>
              {testDemoUi && (
                <option value="demo-stream">
                  {local(
                    "Stream Demo (offline progressive SSE)",
                    "离线流式演示（零外网可控 SSE）",
                  )}
                </option>
              )}
            </select>
          </label>
          {providerInfo && (
            <p style={{ fontSize: 12, marginTop: 6 }}>
              {local("Active provider", "当前服务端 Provider")}:{" "}
              <strong>{providerInfo.id}</strong> ·{" "}
              {providerInfo.streamingOps
                ? local(
                    "True incremental Op streaming",
                    "支持真增量 Op 流式输出",
                  )
                : local(
                    "Single-shot output wrapped into Op Stream",
                    "整包输出校验后封装为统一 Op 流",
                  )}
            </p>
          )}
          {onOpenRuntimeSettings && (
            <button
              type="button"
              className="secondary"
              style={{ marginTop: 8 }}
              data-open-runtime-from-mode=""
              onClick={onOpenRuntimeSettings}
            >
              {local(
                "Configure providers & local-files root…",
                "配置 Provider 与本地目录…",
              )}
            </button>
          )}
        </div>
      )}
      <p>
        {tr(
          "Codex 使用部署机 WSL 中已配置的服务商、模型和认证。附带个人空间的基础人格和适用的已确认文字偏好，以及日程待办上下文；修改小应用只附带定义和个性化上下文，不含记录。可能按调用量计费。",
        )}{" "}
      </p>
      <p>
        {tr(
          "跨服务数据不发给模型。任务缓存在此浏览器，MCP 示例日历另存于 WSL。请只使用示例信息。",
        )}
      </p>
    </Modal>
  );
}
