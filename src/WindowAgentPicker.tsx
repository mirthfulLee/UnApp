import { useEffect, useState } from "react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Settings } from "lucide-react";
import { agentDisplayName } from "./agentCatalogUi";
import { local } from "./i18n";
import {
  fetchAgentModels,
  type AgentModelCatalog,
  type ReasoningEffort,
  type UnifiedAgentStatusInfo,
} from "./protocol";

const catalogCache = new Map<string, AgentModelCatalog>();
const inflightCatalog = new Map<string, Promise<AgentModelCatalog>>();

export function clearAgentModelCatalogCache(): void {
  catalogCache.clear();
  inflightCatalog.clear();
}

export function effortDisplayLabel(
  effort?: ReasoningEffort | "default" | null,
): string {
  switch (effort) {
    case "low":
      return local("Low", "低");
    case "medium":
      return local("Medium", "中");
    case "high":
      return local("High", "高");
    case "xhigh":
      return local("Extra high", "极高");
    case "max":
      return local("Max", "最大");
    default:
      return local("Default", "默认");
  }
}

export type WindowAgentPickerProps = {
  candidates: UnifiedAgentStatusInfo[];
  selectedAgentId?: string;
  selectedAgent?: UnifiedAgentStatusInfo;
  selectedModelId?: string;
  selectedEffort?: ReasoningEffort;
  catalogRefreshKey?: number;
  disabled?: boolean;
  onSelectAgent: (agentId: string) => void;
  onSelectModel: (modelId: string | null) => void;
  onSelectEffort: (effort: ReasoningEffort | null) => void;
  onManageAgents: () => void;
};

export function WindowAgentPicker({
  candidates,
  selectedAgentId,
  selectedAgent,
  selectedModelId,
  selectedEffort,
  catalogRefreshKey = 0,
  disabled,
  onSelectAgent,
  onSelectModel,
  onSelectEffort,
  onManageAgents,
}: WindowAgentPickerProps) {
  const [catalog, setCatalog] = useState<AgentModelCatalog | null>(() =>
    selectedAgentId ? (catalogCache.get(selectedAgentId) ?? null) : null,
  );

  useEffect(() => {
    if (!selectedAgentId) {
      setCatalog(null);
      return;
    }
    const cacheKey = `${selectedAgentId}::${catalogRefreshKey}`;
    const cached = catalogCache.get(cacheKey);
    if (cached) {
      setCatalog(cached);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const promise =
      inflightCatalog.get(cacheKey) ??
      fetchAgentModels(selectedAgentId, controller.signal).then((res) => {
        catalogCache.set(cacheKey, res);
        return res;
      });
    inflightCatalog.set(cacheKey, promise);
    void promise
      .then((res) => {
        if (!cancelled) setCatalog(res);
      })
      .catch(() => {
        if (!cancelled) setCatalog(null);
      })
      .finally(() => {
        if (inflightCatalog.get(cacheKey) === promise) {
          inflightCatalog.delete(cacheKey);
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedAgentId, catalogRefreshKey]);

  const displayName = selectedAgent
    ? agentDisplayName(selectedAgent)
    : selectedAgentId || local("Select assistant", "选择 AI 助手");
  const isReady = selectedAgent ? selectedAgent.available : true;

  const models = catalog?.models ?? [];
  const defaultModel =
    models.find((m) => m.id === catalog?.defaultModelId) ??
    models.find((m) => m.isDefault);
  const activeModel = selectedModelId
    ? models.find((m) => m.id === selectedModelId)
    : defaultModel;
  const activeModelLabel = selectedModelId
    ? (activeModel?.label ?? selectedModelId)
    : (defaultModel?.label ?? local("Default", "默认"));

  const availableEfforts: ReasoningEffort[] = catalog?.supportsEffort
    ? (activeModel?.efforts?.length
        ? activeModel.efforts
        : defaultModel?.efforts?.length
          ? defaultModel.efforts
          : [])
    : [];
  const defaultEffort = activeModel?.defaultEffort ?? catalog?.defaultEffort;

  const handleModelChange = (nextModelId: string | null) => {
    onSelectModel(nextModelId);
    if (selectedEffort && catalog?.supportsEffort) {
      const targetModel = nextModelId
        ? models.find((m) => m.id === nextModelId)
        : defaultModel;
      const nextEfforts = targetModel?.efforts ?? defaultModel?.efforts ?? [];
      if (nextEfforts.length > 0 && !nextEfforts.includes(selectedEffort)) {
        onSelectEffort(null);
      }
    }
  };

  return (
    <div className="windowTriplet" data-window-triplet="">
      <Dropdown.Root>
        <Dropdown.Trigger asChild>
          <button
            type="button"
            className="windowAgentBtn"
            disabled={disabled}
            data-window-agent-picker=""
            data-selected-agent={selectedAgentId ?? ""}
            aria-label={
              local("Window assistant", "当前窗口助手") + ": " + displayName
            }
            title={local(
              "Switch AI assistant for this window",
              "切换当前窗口使用的 AI 助手",
            )}
          >
            <span
              className={"agentDot" + (isReady ? " ready" : " warn")}
              aria-hidden="true"
            />
            <span className="windowAgentName">{displayName}</span>
            <ChevronDown size={13} />
          </button>
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content
            align="start"
            sideOffset={6}
            className="drop windowAgentMenu"
            data-window-agent-menu=""
          >
            <div className="windowAgentHead">
              {local("AI assistant for this window", "当前窗口 AI 助手")}
            </div>
            {candidates.length === 0 ? (
              <div className="windowAgentEmpty">
                {local("No enabled assistants yet", "暂无已启用的 AI 助手")}
              </div>
            ) : (
              candidates.map((agent) => {
                const isActive = agent.id === selectedAgentId;
                return (
                  <Dropdown.Item
                    key={agent.id}
                    className="windowAgentItem"
                    data-window-agent-option={agent.id}
                    data-selected={String(isActive)}
                    onSelect={() => onSelectAgent(agent.id)}
                  >
                    <span
                      className={
                        "agentDot" + (agent.available ? " ready" : " warn")
                      }
                      aria-hidden="true"
                    />
                    <span className="windowAgentOptionLabel">
                      {agentDisplayName(agent)}
                    </span>
                    {isActive && <Check size={14} className="windowAgentCheck" />}
                  </Dropdown.Item>
                );
              })
            )}
            <Dropdown.Separator className="dropSep" />
            <Dropdown.Item
              className="windowAgentItem windowAgentManage"
              data-window-agent-manage="true"
              onSelect={onManageAgents}
            >
              <Settings size={14} />
              <span>{local("Manage assistants…", "管理候选助手…")}</span>
            </Dropdown.Item>
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>

      {models.length > 0 && (
        <Dropdown.Root>
          <Dropdown.Trigger asChild>
            <button
              type="button"
              className="windowAgentBtn windowModelBtn"
              disabled={disabled}
              data-window-model-picker=""
              data-selected-model={selectedModelId ?? ""}
              aria-label={
                local("Model", "模型") + ": " + activeModelLabel
              }
              title={local(
                "Choose model for this window",
                "选择当前窗口使用的模型",
              )}
            >
              <span className="windowAgentName">{activeModelLabel}</span>
              <ChevronDown size={13} />
            </button>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content
              align="start"
              sideOffset={6}
              className="drop windowAgentMenu"
              data-window-model-menu=""
            >
              <div className="windowAgentHead">
                {local("Model", "选择模型")}
              </div>
              <Dropdown.Item
                className="windowAgentItem"
                data-window-model-option="default"
                data-selected={String(!selectedModelId)}
                onSelect={() => handleModelChange(null)}
              >
                <span className="windowAgentOptionLabel">
                  {defaultModel
                    ? `${local("Default", "默认")} (${defaultModel.label})`
                    : local("Default", "默认")}
                </span>
                {!selectedModelId && (
                  <Check size={14} className="windowAgentCheck" />
                )}
              </Dropdown.Item>
              <Dropdown.Separator className="dropSep" />
              {models.map((m) => {
                const isActive = selectedModelId === m.id;
                return (
                  <Dropdown.Item
                    key={m.id}
                    className="windowAgentItem"
                    data-window-model-option={m.id}
                    data-selected={String(isActive)}
                    onSelect={() => handleModelChange(m.id)}
                  >
                    <span className="windowAgentOptionLabel">{m.label}</span>
                    {isActive && (
                      <Check size={14} className="windowAgentCheck" />
                    )}
                  </Dropdown.Item>
                );
              })}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      )}

      {availableEfforts.length > 0 && (
        <Dropdown.Root>
          <Dropdown.Trigger asChild>
            <button
              type="button"
              className="windowAgentBtn windowEffortBtn"
              disabled={disabled}
              data-window-effort-picker=""
              data-selected-effort={selectedEffort ?? ""}
              aria-label={
                local("Thinking effort", "思考强度") +
                ": " +
                effortDisplayLabel(selectedEffort ?? "default")
              }
              title={local(
                "Adjust thinking depth for this window",
                "调节当前窗口的思考深度",
              )}
            >
              <span className="windowAgentName">
                {selectedEffort
                  ? `${local("Thinking", "思考")}: ${effortDisplayLabel(selectedEffort)}`
                  : `${local("Thinking", "思考")}: ${effortDisplayLabel(defaultEffort ?? "default")}`}
              </span>
              <ChevronDown size={13} />
            </button>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content
              align="start"
              sideOffset={6}
              className="drop windowAgentMenu windowEffortMenu"
              data-window-effort-menu=""
            >
              <div className="windowAgentHead">
                {local("Thinking effort", "思考强度")}
              </div>
              <Dropdown.Item
                className="windowAgentItem"
                data-window-effort-option="default"
                data-selected={String(!selectedEffort)}
                onSelect={() => onSelectEffort(null)}
              >
                <span className="windowAgentOptionLabel">
                  {defaultEffort
                    ? `${local("Default", "默认")} (${effortDisplayLabel(defaultEffort)})`
                    : local("Default", "默认")}
                </span>
                {!selectedEffort && (
                  <Check size={14} className="windowAgentCheck" />
                )}
              </Dropdown.Item>
              <Dropdown.Separator className="dropSep" />
              {availableEfforts.map((eff) => {
                const isActive = selectedEffort === eff;
                return (
                  <Dropdown.Item
                    key={eff}
                    className="windowAgentItem"
                    data-window-effort-option={eff}
                    data-selected={String(isActive)}
                    onSelect={() => onSelectEffort(eff)}
                  >
                    <span className="windowAgentOptionLabel">
                      {effortDisplayLabel(eff)}
                    </span>
                    {isActive && (
                      <Check size={14} className="windowAgentCheck" />
                    )}
                  </Dropdown.Item>
                );
              })}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      )}
    </div>
  );
}
