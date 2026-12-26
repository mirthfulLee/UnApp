import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import { ChevronDown } from "lucide-react";
import { agentDisplayName } from "./agentCatalogUi";
import { local } from "./i18n";
import {
  fetchAgentModels,
  type AgentModelCatalog,
  type ReasoningEffort,
  type UnifiedAgentStatusInfo,
} from "./protocol";
import {
  computePopoverPosition,
  type PopoverGeometry,
} from "./popoverPosition";

export { computePopoverPosition, type PopoverGeometry };

const WindowAgentPickerPopover = lazy(() =>
  import("./WindowAgentPickerPopover").then((m) => ({
    default: m.WindowAgentPickerPopover,
  })),
);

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
  onOpenUsage?: () => void;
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
  onOpenUsage,
}: WindowAgentPickerProps) {
  const [open, setOpen] = useState(false);
  const [initialPos, setInitialPos] = useState<PopoverGeometry | null>(null);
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

  const summaryParts = [displayName];
  if (activeModelLabel) summaryParts.push(activeModelLabel);
  if (selectedEffort && availableEfforts.length > 0) {
    summaryParts.push(effortDisplayLabel(selectedEffort));
  }
  const pillLabel = summaryParts.join(" · ");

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
            setInitialPos(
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

      {open && (
        <Suspense fallback={null}>
          <WindowAgentPickerPopover
            wrapRef={wrapRef}
            triggerRef={triggerRef}
            initialPos={initialPos}
            candidates={candidates}
            selectedAgentId={selectedAgentId}
            selectedModelId={selectedModelId}
            selectedEffort={selectedEffort}
            displayName={displayName}
            isReady={isReady}
            catalog={catalog}
            onSelectAgent={onSelectAgent}
            onSelectModel={onSelectModel}
            onSelectEffort={onSelectEffort}
            onManageAgents={onManageAgents}
            onOpenUsage={onOpenUsage}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
