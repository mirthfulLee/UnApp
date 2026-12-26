import { useEffect, useRef, useState } from "react";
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
  const [open, setOpen] = useState(false);
  const [openBelow, setOpenBelow] = useState(false);
  const [catalog, setCatalog] = useState<AgentModelCatalog | null>(() =>
    selectedAgentId
      ? (catalogCache.get(`${selectedAgentId}::${catalogRefreshKey}`) ?? null)
      : null,
  );
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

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

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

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
    : undefined;

  const availableEfforts: ReasoningEffort[] = catalog?.supportsEffort
    ? activeModel?.efforts?.length
      ? activeModel.efforts
      : defaultModel?.efforts?.length
        ? defaultModel.efforts
        : []
    : [];
  const defaultEffort = activeModel?.defaultEffort ?? catalog?.defaultEffort;

  const summaryParts = [displayName];
  if (activeModelLabel) summaryParts.push(activeModelLabel);
  if (selectedEffort && availableEfforts.length > 0) {
    summaryParts.push(effortDisplayLabel(selectedEffort));
  }
  const pillLabel = summaryParts.join(" · ");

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
    <div className="agentModelPicker" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={"agentModelPill" + (open ? " open" : "")}
        disabled={disabled}
        data-agent-model-trigger=""
        data-selected-agent={selectedAgentId ?? ""}
        data-selected-model={selectedModelId ?? ""}
        data-selected-effort={selectedEffort ?? ""}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={local("Assistant & model", "AI 助手与模型") + ": " + pillLabel}
        title={pillLabel}
        onClick={() => {
          if (!open && triggerRef.current) {
            const rect = triggerRef.current.getBoundingClientRect();
            const spaceAbove = rect.top;
            const spaceBelow = window.innerHeight - rect.bottom;
            setOpenBelow(spaceAbove < 340 && spaceBelow > spaceAbove);
          }
          setOpen((v) => !v);
        }}
      >
        <span
          className={"agentDot" + (isReady ? " ready" : " warn")}
          aria-hidden="true"
        />
        <span className="agentModelPillText">{pillLabel}</span>
        <ChevronDown size={13} className="agentModelChevron" />
      </button>

      {open && (
        <div
          className={"agentModelPopover" + (openBelow ? " below" : "")}
          role="dialog"
          aria-label={local("Assistant & model", "选择 AI 助手与模型")}
          data-agent-model-popover=""
        >
          <div className="ampSection">
            <div className="ampSectionTitle">
              {local("AI assistant", "AI 助手")}
            </div>
            {candidates.length === 0 ? (
              <div className="ampEmpty">
                {local("No enabled assistants yet", "暂无已启用的 AI 助手")}
              </div>
            ) : (
              <div className="ampAgentGrid">
                {candidates.map((agent) => {
                  const isActive = agent.id === selectedAgentId;
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      className={"ampAgentChip" + (isActive ? " active" : "")}
                      data-window-agent-option={agent.id}
                      data-selected={String(isActive)}
                      onClick={() => onSelectAgent(agent.id)}
                    >
                      <span
                        className={
                          "agentDot" + (agent.available ? " ready" : " warn")
                        }
                        aria-hidden="true"
                      />
                      <span>{agentDisplayName(agent)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {models.length > 0 && (
            <div className="ampSection">
              <div className="ampSectionTitle">{local("Model", "模型")}</div>
              <div className="ampModelList">
                <button
                  type="button"
                  className={
                    "ampModelOption" + (!selectedModelId ? " active" : "")
                  }
                  data-window-model-option="default"
                  data-selected={String(!selectedModelId)}
                  onClick={() => handleModelChange(null)}
                >
                  <span className="ampModelLabel">
                    {defaultModel
                      ? `${local("Default", "默认")} (${defaultModel.label})`
                      : local("Default", "默认")}
                  </span>
                  {!selectedModelId && (
                    <Check size={14} className="windowAgentCheck" />
                  )}
                </button>
                {models.map((m) => {
                  const isActive = selectedModelId === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className={"ampModelOption" + (isActive ? " active" : "")}
                      data-window-model-option={m.id}
                      data-selected={String(isActive)}
                      onClick={() => handleModelChange(m.id)}
                    >
                      <span className="ampModelLabel">{m.label}</span>
                      {isActive && (
                        <Check size={14} className="windowAgentCheck" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {availableEfforts.length > 0 && (
            <div className="ampSection" data-agent-effort-section="">
              <div className="ampSectionTitle">
                {local("Thinking effort", "思考强度")}
              </div>
              <div className="ampEffortSeg" role="group">
                <button
                  type="button"
                  className={
                    "ampEffortBtn" + (!selectedEffort ? " active" : "")
                  }
                  data-window-effort-option="default"
                  data-selected={String(!selectedEffort)}
                  title={
                    defaultEffort
                      ? `${local("Default", "默认")} (${effortDisplayLabel(defaultEffort)})`
                      : local("Default", "默认")
                  }
                  onClick={() => onSelectEffort(null)}
                >
                  {local("Default", "默认")}
                </button>
                {availableEfforts.map((eff) => {
                  const isActive = selectedEffort === eff;
                  return (
                    <button
                      key={eff}
                      type="button"
                      className={"ampEffortBtn" + (isActive ? " active" : "")}
                      data-window-effort-option={eff}
                      data-selected={String(isActive)}
                      onClick={() => onSelectEffort(eff)}
                    >
                      {effortDisplayLabel(eff)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="ampFooter">
            <button
              type="button"
              className="ampManageLink"
              data-window-agent-manage="true"
              onClick={() => {
                setOpen(false);
                onManageAgents();
              }}
            >
              <Settings size={13} />
              <span>{local("Manage assistants…", "管理候选助手…")}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
