import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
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

import {
  computePopoverPosition,
  type PopoverGeometry,
} from "./popoverPosition";

export { computePopoverPosition, type PopoverGeometry };

function sameGeometry(
  a: PopoverGeometry | null,
  b: PopoverGeometry,
): boolean {
  return (
    a !== null &&
    a.placement === b.placement &&
    a.left === b.left &&
    a.width === b.width &&
    a.maxHeight === b.maxHeight &&
    a.top === b.top &&
    a.bottom === b.bottom
  );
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
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [popoverPos, setPopoverPos] = useState<PopoverGeometry | null>(null);
  const [catalog, setCatalog] = useState<AgentModelCatalog | null>(() =>
    selectedAgentId
      ? (catalogCache.get(`${selectedAgentId}::${catalogRefreshKey}`) ?? null)
      : null,
  );

  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const agentTriggerRef = useRef<HTMLButtonElement>(null);
  const agentListRef = useRef<HTMLDivElement>(null);
  const agentMenuOpenRef = useRef(agentMenuOpen);
  agentMenuOpenRef.current = agentMenuOpen;

  const agentListId = useId();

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

  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl) return;
    const triggerRect = triggerEl.getBoundingClientRect();
    const popEl = popoverRef.current;
    const measuredHeight = popEl
      ? Math.max(popEl.scrollHeight + 2, 160)
      : 340;
    const next = computePopoverPosition({
      triggerRect,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      desiredHeight: measuredHeight,
    });
    setPopoverPos((prev) => (sameGeometry(prev, next) ? prev : next));
  }, []);

  useEffect(() => {
    if (!open) {
      setAgentMenuOpen(false);
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        !target ||
        wrapRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (agentMenuOpenRef.current) {
          setAgentMenuOpen(false);
          agentTriggerRef.current?.focus();
        } else {
          setOpen(false);
          triggerRef.current?.focus();
        }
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
  const totalEffortCount = availableEfforts.length + 1;

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [
    open,
    updatePosition,
    agentMenuOpen,
    candidates.length,
    models.length,
    availableEfforts.length,
    selectedAgentId,
  ]);

  useEffect(() => {
    if (!open) return;
    const onViewportChange = () => updatePosition();
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => updatePosition())
        : null;
    if (ro) {
      if (popoverRef.current) ro.observe(popoverRef.current);
      if (triggerRef.current) ro.observe(triggerRef.current);
    }

    return () => {
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
      ro?.disconnect();
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!agentMenuOpen || !agentListRef.current) return;
    const item = agentListRef.current.querySelector<HTMLElement>(
      `[data-agent-idx="${highlightedIdx}"]`,
    );
    item?.scrollIntoView({ block: "nearest" });
  }, [agentMenuOpen, highlightedIdx]);

  const summaryParts = [displayName];
  if (activeModelLabel) summaryParts.push(activeModelLabel);
  if (selectedEffort && availableEfforts.length > 0) {
    summaryParts.push(effortDisplayLabel(selectedEffort));
  }
  const pillLabel = summaryParts.join(" · ");

  const handleModelChange = (nextModelId: string | null) => {
    setAgentMenuOpen(false);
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

  const openAgentDropdown = () => {
    const activeIdx = candidates.findIndex((c) => c.id === selectedAgentId);
    setHighlightedIdx(activeIdx >= 0 ? activeIdx : 0);
    setAgentMenuOpen(true);
  };

  const selectAgentAt = (agentId: string) => {
    onSelectAgent(agentId);
    setAgentMenuOpen(false);
    agentTriggerRef.current?.focus();
  };

  const onAgentDropdownKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (candidates.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      if (!agentMenuOpen) {
        openAgentDropdown();
      } else {
        setHighlightedIdx((prev) => (prev + 1) % candidates.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (!agentMenuOpen) {
        openAgentDropdown();
      } else {
        setHighlightedIdx(
          (prev) => (prev - 1 + candidates.length) % candidates.length,
        );
      }
    } else if (e.key === "Home" && agentMenuOpen) {
      e.preventDefault();
      e.stopPropagation();
      setHighlightedIdx(0);
    } else if (e.key === "End" && agentMenuOpen) {
      e.preventDefault();
      e.stopPropagation();
      setHighlightedIdx(candidates.length - 1);
    } else if ((e.key === "Enter" || e.key === " ") && agentMenuOpen) {
      e.preventDefault();
      e.stopPropagation();
      const target = candidates[highlightedIdx];
      if (target) selectAgentAt(target.id);
    } else if (e.key === "Escape" && agentMenuOpen) {
      e.preventDefault();
      e.stopPropagation();
      setAgentMenuOpen(false);
      agentTriggerRef.current?.focus();
    }
  };

  const popoverStyle: React.CSSProperties = popoverPos
    ? {
        position: "fixed",
        left: `${popoverPos.left}px`,
        width: `${popoverPos.width}px`,
        maxHeight: `${popoverPos.maxHeight}px`,
        top: popoverPos.top !== undefined ? `${popoverPos.top}px` : "auto",
        bottom:
          popoverPos.bottom !== undefined ? `${popoverPos.bottom}px` : "auto",
      }
    : {
        position: "fixed",
        visibility: "hidden",
      };

  const popoverNode =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            className={
              "agentModelPopover" +
              (popoverPos?.placement === "bottom" ? " below" : "")
            }
            style={popoverStyle}
            role="dialog"
            aria-label={local("Assistant & model", "选择 AI 助手与模型")}
            data-agent-model-popover=""
            data-placement={popoverPos?.placement ?? "top"}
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
                <div className="ampAgentDropdown">
                  <button
                    ref={agentTriggerRef}
                    type="button"
                    className={
                      "ampAgentTrigger" + (agentMenuOpen ? " open" : "")
                    }
                    data-agent-dropdown-trigger=""
                    aria-haspopup="listbox"
                    aria-expanded={agentMenuOpen}
                    aria-controls={agentMenuOpen ? agentListId : undefined}
                    onClick={() => {
                      if (agentMenuOpen) {
                        setAgentMenuOpen(false);
                      } else {
                        openAgentDropdown();
                      }
                    }}
                    onKeyDown={onAgentDropdownKeyDown}
                  >
                    <span
                      className={"agentDot" + (isReady ? " ready" : " warn")}
                      aria-hidden="true"
                    />
                    <span className="ampAgentTriggerLabel">{displayName}</span>
                    <ChevronDown
                      size={14}
                      className={
                        "ampAgentChevron" + (agentMenuOpen ? " open" : "")
                      }
                      aria-hidden="true"
                    />
                  </button>

                  {agentMenuOpen && (
                    <div
                      ref={agentListRef}
                      id={agentListId}
                      className="ampAgentList"
                      role="listbox"
                      aria-label={local("Enabled assistants", "已启用的 AI 助手")}
                      data-agent-dropdown-list=""
                      onKeyDown={onAgentDropdownKeyDown}
                    >
                      {candidates.map((agent, idx) => {
                        const isActive = agent.id === selectedAgentId;
                        const isHighlighted = idx === highlightedIdx;
                        return (
                          <button
                            key={agent.id}
                            type="button"
                            role="option"
                            aria-selected={isActive}
                            className={
                              "ampAgentOption" +
                              (isActive ? " active" : "") +
                              (isHighlighted ? " highlighted" : "")
                            }
                            data-agent-idx={idx}
                            data-agent-option={agent.id}
                            data-window-agent-option={agent.id}
                            data-selected={String(isActive)}
                            data-highlighted={String(isHighlighted)}
                            onMouseEnter={() => setHighlightedIdx(idx)}
                            onClick={() => selectAgentAt(agent.id)}
                          >
                            <span
                              className={
                                "agentDot" +
                                (agent.available ? " ready" : " warn")
                              }
                              aria-hidden="true"
                            />
                            <span className="ampAgentOptionLabel">
                              {agentDisplayName(agent)}
                            </span>
                            {isActive && (
                              <Check size={14} className="windowAgentCheck" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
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
                        className={
                          "ampModelOption" + (isActive ? " active" : "")
                        }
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
                <div
                  className={
                    "ampEffortSeg" +
                    (totalEffortCount >= 5 ? " grid3" : " rowFit")
                  }
                  role="group"
                  data-effort-count={totalEffortCount}
                  style={
                    totalEffortCount < 5
                      ? ({
                          "--effort-cols": totalEffortCount,
                        } as React.CSSProperties)
                      : undefined
                  }
                >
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
                    onClick={() => {
                      setAgentMenuOpen(false);
                      onSelectEffort(null);
                    }}
                  >
                    {local("Default", "默认")}
                  </button>
                  {availableEfforts.map((eff) => {
                    const isActive = selectedEffort === eff;
                    return (
                      <button
                        key={eff}
                        type="button"
                        className={
                          "ampEffortBtn" + (isActive ? " active" : "")
                        }
                        data-window-effort-option={eff}
                        data-selected={String(isActive)}
                        onClick={() => {
                          setAgentMenuOpen(false);
                          onSelectEffort(eff);
                        }}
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
          </div>,
          document.body,
        )
      : null;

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
        aria-label={
          local("Assistant & model", "AI 助手与模型") + ": " + pillLabel
        }
        title={pillLabel}
        onClick={() => {
          if (!open && triggerRef.current) {
            const triggerRect = triggerRef.current.getBoundingClientRect();
            setPopoverPos(
              computePopoverPosition({
                triggerRect,
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
                desiredHeight: 320,
              }),
            );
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

      {popoverNode}
    </div>
  );
}
