import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  createLibrary,
  defineComponent,
  FormNameContext,
  useFormName,
  useIsStreaming,
  useStateField,
  useTriggerAction,
  type ComponentRenderProps,
} from "@openuidev/react-lang";
import {
  ArrowDownUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  RotateCcw,
  Send,
} from "lucide-react";
import { local } from "../i18n.ts";
import { SafeMarkdown } from "../SafeMarkdown.tsx";
import {
  ActionConfirmCardSchema,
  ActionFieldSchema,
  ButtonSchema,
  CalloutSchema,
  CanvasSchema,
  CheckItemSchema,
  ChecklistSchema,
  ChartSchema,
  CodeBlockSchema,
  CollapsibleSchema,
  CompareItemSchema,
  ComparisonArenaSchema,
  ComputerUseViewportSchema,
  DataTableSchema,
  DeliverableCardSchema,
  DeliverableGroupSchema,
  DraftEditorSchema,
  EntityCardSchema,
  FormControlSchema,
  FormSchema,
  GridSchema,
  InputSchema,
  MapPinSchema,
  MarkdownSchema,
  MetricBentoSchema,
  MetricSchema,
  RatingSchema,
  ScenarioPickSchema,
  ScenarioPicksSchema,
  SectionSchema,
  SelectItemSchema,
  SelectSchema,
  SeriesSchema,
  SliderSchema,
  SourceItemSchema,
  SourcesSchema,
  SpatialMapSchema,
  SpecSchema,
  SplitSchema,
  StackSchema,
  SwitchSchema,
  TabSchema,
  TabsSchema,
  TaskProgressSchema,
  TaskStepSchema,
  TimelineSchema,
  TimelineStepSchema,
  UNAPP_CANVAS_MOODS,
  unappComponentGroups,
  unappFunctions,
  type UnAppCanvasMood,
} from "./spec.ts";
import {
  useOpenUICanvas,
  type OpenUIDrilldownRating,
  type OpenUIDrilldownSpec,
} from "./context.tsx";
import { ChartSvg, type ChartSeriesItem } from "./components/ChartSvg.tsx";
import {
  ComparisonArenaView,
  SafeCardImage,
  type CompareItemData,
} from "./components/ComparisonArenaView.tsx";
import {
  SpatialMapView,
  type SpatialMapPinData,
} from "./components/SpatialMapView.tsx";
import {
  OpenUIRouteBar,
  OpenUISecondaryScreenView,
} from "./components/SecondaryScreens.tsx";
import {
  ActionConfirmCardView,
  ComputerUseViewportView,
  TaskProgressView,
  type TaskStepItemData,
} from "./components/Layer4ActionBlocks.tsx";
import { DeliverableCardView } from "./components/DeliverableCardView.tsx";
import { CODING_OPENUI_COMPONENTS } from "./components/CodingSessionBlocks.tsx";

// Helper to unwrap OpenUI sub-component element nodes into their typed props
function unwrapProps<T extends Record<string, unknown>>(item: unknown): T | null {
  if (!item || typeof item !== "object") return null;
  const rec = item as Record<string, unknown>;
  if (rec.type === "element" && rec.props && typeof rec.props === "object") {
    return rec.props as T;
  }
  return rec as T;
}

function unwrapArray<T extends Record<string, unknown>>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const item of raw) {
    const p = unwrapProps<T>(item);
    if (p) out.push(p);
  }
  return out;
}

function safeHref(raw?: string): string | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
  } catch {
    return undefined;
  }
  return undefined;
}

function normalizeSpecs(raw: unknown): OpenUIDrilldownSpec[] {
  return unwrapArray<{ label?: unknown; value?: unknown }>(raw)
    .filter((s) => typeof s.label === "string" && s.label.trim())
    .map((s) => ({
      label: String(s.label).trim(),
      value: s.value === undefined || s.value === null ? "" : String(s.value),
    }))
    .filter((s) => s.value !== "");
}

function normalizeRatings(raw: unknown): OpenUIDrilldownRating[] {
  return unwrapArray<{
    dimension?: unknown;
    score?: unknown;
    maxScore?: unknown;
    note?: unknown;
  }>(raw)
    .filter(
      (r) =>
        typeof r.dimension === "string" &&
        r.dimension.trim() &&
        typeof r.score === "number" &&
        Number.isFinite(r.score),
    )
    .map((r) => ({
      dimension: String(r.dimension).trim(),
      score: Number(r.score),
      maxScore:
        typeof r.maxScore === "number" && Number.isFinite(r.maxScore) && r.maxScore > 0
          ? r.maxScore
          : 10,
      ...(typeof r.note === "string" && r.note.trim() ? { note: r.note.trim() } : {}),
    }));
}

// --- Value Sub-Component Definitions (consumed by parents) ---

const SpecComp = defineComponent({
  name: "Spec",
  props: SpecSchema,
  description: "Compact key-value spec chip.",
  component: ({ props }) => (
    <span className="ouiSpecChipInline">
      <small>{props.label}</small>
      <strong>{String(props.value)}</strong>
    </span>
  ),
});

const RatingComp = defineComponent({
  name: "Rating",
  props: RatingSchema,
  description: "Scored dimension rating.",
  component: () => null,
});

const SourceItemComp = defineComponent({
  name: "SourceItem",
  props: SourceItemSchema,
  description: "External citation link.",
  component: () => null,
});

const TabComp = defineComponent({
  name: "Tab",
  props: TabSchema,
  description: "Single tab panel.",
  component: () => null,
});

const ScenarioPickComp = defineComponent({
  name: "ScenarioPick",
  props: ScenarioPickSchema,
  description: "Scenario winner item.",
  component: () => null,
});

const CompareItemComp = defineComponent({
  name: "CompareItem",
  props: CompareItemSchema,
  description: "Candidate item inside ComparisonArena.",
  component: () => null,
});

const MetricComp = defineComponent({
  name: "Metric",
  props: MetricSchema,
  description: "Single KPI tile.",
  component: () => null,
});

const SeriesComp = defineComponent({
  name: "Series",
  props: SeriesSchema,
  description: "Numeric series inside Chart.",
  component: () => null,
});

const TimelineStepComp = defineComponent({
  name: "TimelineStep",
  props: TimelineStepSchema,
  description: "Step inside Timeline.",
  component: () => null,
});

const MapPinComp = defineComponent({
  name: "MapPin",
  props: MapPinSchema,
  description: "Pin inside SpatialMap.",
  component: () => null,
});

const CheckItemComp = defineComponent({
  name: "CheckItem",
  props: CheckItemSchema,
  description: "Item inside Checklist.",
  component: () => null,
});

const SelectItemComp = defineComponent({
  name: "SelectItem",
  props: SelectItemSchema,
  description: "Option inside Select.",
  component: () => null,
});

const TaskStepComp = defineComponent({
  name: "TaskStep",
  props: TaskStepSchema,
  description: "Single milestone step inside TaskProgress.",
  component: () => null,
});

const ActionFieldComp = defineComponent({
  name: "ActionField",
  props: ActionFieldSchema,
  description: "Field inside ActionConfirmCard.",
  component: () => null,
});

// --- Root & Layout Primitives ---

const CanvasComp = defineComponent({
  name: "Canvas",
  props: CanvasSchema,
  description: "Top-level adaptive canvas container.",
  component: ({ props, renderNode }) => {
    const canvas = useOpenUICanvas();
    const isStreaming = useIsStreaming();
    const mood: UnAppCanvasMood =
      props.mood && (UNAPP_CANVAS_MOODS as readonly string[]).includes(props.mood)
        ? props.mood
        : "neutral";

    useEffect(() => {
      canvas.setMood(mood);
    }, [mood, canvas]);

    const onHome = canvas.activeRoute.kind === "home";
    const followupMarkdown = canvas.markdown?.trim();

    return (
      <div
        className={`ouiCanvas mood-${mood}${isStreaming ? " is-streaming" : ""}`}
        data-openui-canvas="true"
        data-openui-mood={mood}
      >
        <OpenUIRouteBar />
        {onHome ? (
          <>
            <header className="ouiCanvasHeader">
              <h1 className="ouiCanvasTitle">{props.title}</h1>
              {props.subtitle && <p className="ouiCanvasSubtitle">{props.subtitle}</p>}
            </header>
            {followupMarkdown && (
              <aside
                className="ouiFollowupReply"
                data-openui-followup-reply="true"
              >
                <SafeMarkdown
                  text={followupMarkdown}
                  className="ouiFollowupReplyBody"
                />
              </aside>
            )}
            <div className="ouiCanvasBody">
              {Array.isArray(props.children)
                ? props.children.map((child, idx) => (
                    <div key={idx} className="ouiCanvasSlot">
                      {renderNode(child)}
                    </div>
                  ))
                : renderNode(props.children)}
            </div>
          </>
        ) : (
          <OpenUISecondaryScreenView />
        )}
      </div>
    );
  },
});

const StackComp = defineComponent({
  name: "Stack",
  props: StackSchema,
  description: "Vertical or horizontal flex stack.",
  component: ({ props, renderNode }) => {
    const dir = props.direction === "row" ? "row" : "col";
    const gap = props.gap ?? "md";
    return (
      <div className={`ouiStack dir-${dir} gap-${gap}`}>
        {Array.isArray(props.children)
          ? props.children.map((child, i) => <div key={i}>{renderNode(child)}</div>)
          : renderNode(props.children)}
      </div>
    );
  },
});

const GridComp = defineComponent({
  name: "Grid",
  props: GridSchema,
  description: "Responsive multi-column grid.",
  component: ({ props, renderNode }) => {
    const cols = Math.max(
      1,
      Math.min(4, Math.round(typeof props.columns === "number" ? props.columns : 2)),
    );
    return (
      <div className={`ouiGrid cols-${cols}`}>
        {Array.isArray(props.children)
          ? props.children.map((child, i) => (
              <div key={i} className="ouiGridCell">
                {renderNode(child)}
              </div>
            ))
          : renderNode(props.children)}
      </div>
    );
  },
});

const SplitComp = defineComponent({
  name: "Split",
  props: SplitSchema,
  description: "Two-column split layout.",
  component: ({ props, renderNode }) => {
    const ratio = props.ratio ?? "1:1";
    const ratioClass =
      ratio === "2:1" ? "ratio-2-1" : ratio === "1:2" ? "ratio-1-2" : "ratio-1-1";
    return (
      <div className={`ouiSplit ${ratioClass}`}>
        <div className="ouiSplitPane">
          {Array.isArray(props.left)
            ? props.left.map((c, i) => <div key={i}>{renderNode(c)}</div>)
            : renderNode(props.left)}
        </div>
        <div className="ouiSplitPane">
          {Array.isArray(props.right)
            ? props.right.map((c, i) => <div key={i}>{renderNode(c)}</div>)
            : renderNode(props.right)}
        </div>
      </div>
    );
  },
});

const TabsComp = defineComponent({
  name: "Tabs",
  props: TabsSchema,
  description: "Tabbed view switcher.",
  component: ({ props, renderNode }) => {
    const tabs = unwrapArray<{ id?: string; label?: string; content?: unknown[] }>(
      props.items,
    ).filter((t) => typeof t.id === "string" && typeof t.label === "string");
    const [activeId, setActiveId] = useState<string>(
      props.defaultTab || tabs[0]?.id || "",
    );

    const current = tabs.find((t) => t.id === activeId) ?? tabs[0];
    if (!tabs.length) return null;

    return (
      <div className="ouiTabs" data-openui-tabs="true">
        <div className="ouiTabsBar" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={current?.id === t.id}
              className={current?.id === t.id ? "ouiTabBtn on" : "ouiTabBtn"}
              onClick={() => setActiveId(t.id!)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="ouiTabPanel" role="tabpanel">
          {Array.isArray(current?.content)
            ? current.content.map((c, i) => <div key={i}>{renderNode(c)}</div>)
            : renderNode(current?.content)}
        </div>
      </div>
    );
  },
});

const SectionComp = defineComponent({
  name: "Section",
  props: SectionSchema,
  description: "Titled section block.",
  component: ({ props, renderNode }) => (
    <section className="ouiSection">
      <header className="ouiSectionHead">
        <div className="ouiSectionTitleRow">
          <h2 className="ouiSectionTitle">{props.title}</h2>
          {props.badge && <span className="ouiBadge">{props.badge}</span>}
        </div>
        {props.subtitle && <p className="ouiSectionSubtitle">{props.subtitle}</p>}
      </header>
      <div className="ouiSectionBody">
        {Array.isArray(props.children)
          ? props.children.map((c, i) => <div key={i}>{renderNode(c)}</div>)
          : renderNode(props.children)}
      </div>
    </section>
  ),
});

const CollapsibleComp = defineComponent({
  name: "Collapsible",
  props: CollapsibleSchema,
  description: "Expandable disclosure container.",
  component: ({ props, renderNode }) => {
    const [open, setOpen] = useState(Boolean(props.defaultOpen));
    return (
      <div className="ouiCollapsible" data-open={open}>
        <button
          type="button"
          className="ouiCollapsibleTrigger"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <span>{props.title}</span>
        </button>
        {open && (
          <div className="ouiCollapsibleBody">
            {Array.isArray(props.children)
              ? props.children.map((c, i) => <div key={i}>{renderNode(c)}</div>)
              : renderNode(props.children)}
          </div>
        )}
      </div>
    );
  },
});

const SourcesComp = defineComponent({
  name: "Sources",
  props: SourcesSchema,
  description: "Compact citations footer.",
  component: ({ props }) => {
    const items = unwrapArray<{ title?: string; url?: string; domain?: string }>(
      props.items,
    )
      .map((s) => ({
        title: String(s.title ?? "").trim(),
        url: safeHref(s.url),
        domain: s.domain?.trim(),
      }))
      .filter((s) => s.title && s.url);
    if (!items.length) return null;
    return (
      <footer className="ouiSources" data-openui-sources="true">
        <span className="ouiSourcesLabel">{local("Sources", "参考来源")}</span>
        <div className="ouiSourcesList">
          {items.map((s, i) => (
            <a
              key={i}
              href={s.url}
              target="_blank"
              rel="noopener noreferrer"
              className="ouiSourceChip"
            >
              <span>{s.title}</span>
              {s.domain && <small>{s.domain}</small>}
              <ExternalLink size={11} />
            </a>
          ))}
        </div>
      </footer>
    );
  },
});

// --- Layer 1 · Narrative & Explanation ---

const MarkdownComp = defineComponent({
  name: "Markdown",
  props: MarkdownSchema,
  description: "Rich GFM Markdown narrative.",
  component: ({ props }) =>
    props.text?.trim() ? <SafeMarkdown text={props.text} className="ouiMarkdown" /> : null,
});

const CalloutComp = defineComponent({
  name: "Callout",
  props: CalloutSchema,
  description: "Highlighted summary/verdict/tip/warning block.",
  component: ({ props }) => {
    const tone = props.tone ?? "info";
    return (
      <aside className={`ouiCallout tone-${tone}`} data-openui-callout={tone}>
        {props.title && <strong className="ouiCalloutTitle">{props.title}</strong>}
        <SafeMarkdown text={props.text} />
      </aside>
    );
  },
});

const CodeBlockComp = defineComponent({
  name: "CodeBlock",
  props: CodeBlockSchema,
  description: "Formatted code block with 1-click Copy.",
  component: ({ props }) => {
    const [copied, setCopied] = useState(false);
    const handleCopy = () => {
      try {
        navigator.clipboard?.writeText(props.code);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      } catch {
        /* ignore clipboard failure */
      }
    };
    return (
      <div className="ouiCodeBlock" data-openui-codeblock="true">
        <div className="ouiCodeHead">
          <span>{props.title || props.language || "code"}</span>
          <button type="button" className="ouiCopyBtn" onClick={handleCopy}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? local("Copied", "已复制") : local("Copy", "复制")}
          </button>
        </div>
        <pre className="ouiCodePre">
          <code>{props.code}</code>
        </pre>
      </div>
    );
  },
});

// --- Layer 2 · Visual Cognition & Decision ---

const ScenarioPicksComp = defineComponent({
  name: "ScenarioPicks",
  props: ScenarioPicksSchema,
  description: "Interactive scenario winner Bento strip.",
  component: ({ props }) => {
    const canvas = useOpenUICanvas();
    const picks = unwrapArray<{
      scenario?: string;
      winnerName?: string;
      metric?: string;
      verdict?: string;
      targetId?: string;
    }>(props.picks).filter((p) => p.scenario && p.winnerName);

    if (!picks.length) return null;

    return (
      <section className="ouiScenarioStrip" data-openui-scenario-picks="true">
        {picks.map((p, i) => {
          const isSelected =
            canvas.focusedScenario?.scenario === p.scenario &&
            canvas.focusedScenario?.targetId === p.targetId;
          return (
            <button
              key={i}
              type="button"
              className={isSelected ? "ouiScenarioCard on" : "ouiScenarioCard"}
              aria-pressed={isSelected}
              onClick={() =>
                canvas.selectScenario({
                  scenario: p.scenario!,
                  targetId: p.targetId,
                  winnerName: p.winnerName,
                })
              }
            >
              <span className="ouiScenarioLabel">{p.scenario}</span>
              <strong className="ouiScenarioWinner">{p.winnerName}</strong>
              {p.metric && <span className="ouiScenarioMetric">{p.metric}</span>}
              {p.verdict && <p className="ouiScenarioVerdict">{p.verdict}</p>}
            </button>
          );
        })}
      </section>
    );
  },
});

const ComparisonArenaComp = defineComponent({
  name: "ComparisonArena",
  props: ComparisonArenaSchema,
  description: "Interactive candidate comparison arena.",
  component: ({ props }) => {
    const rawItems = unwrapArray<Record<string, unknown>>(props.items);
    const items: CompareItemData[] = rawItems
      .filter((it) => typeof it.name === "string" && it.name.trim())
      .map((it, idx) => ({
        id:
          typeof it.id === "string" && it.id.trim()
            ? it.id.trim()
            : `item-${idx + 1}`,
        name: String(it.name).trim(),
        badge: typeof it.badge === "string" ? it.badge.trim() : undefined,
        summary: typeof it.summary === "string" ? it.summary.trim() : undefined,
        specs: normalizeSpecs(it.specs),
        ratings: normalizeRatings(it.ratings),
        pros: Array.isArray(it.pros) ? it.pros.map(String) : [],
        tradeoffs: Array.isArray(it.tradeoffs) ? it.tradeoffs.map(String) : [],
        imageUrl: typeof it.imageUrl === "string" ? it.imageUrl : undefined,
        detailMarkdown:
          typeof it.detailMarkdown === "string" ? it.detailMarkdown : undefined,
        sourceUrl: typeof it.sourceUrl === "string" ? it.sourceUrl : undefined,
      }));
    return (
      <ComparisonArenaView
        items={items}
        defaultSortDimension={props.defaultSortDimension}
      />
    );
  },
});

const EntityCardComp = defineComponent({
  name: "EntityCard",
  props: EntityCardSchema,
  description: "Clean direct-click entity card.",
  component: ({ props }) => {
    const canvas = useOpenUICanvas();
    const specs = useMemo(() => normalizeSpecs(props.specs), [props.specs]);
    const item = useMemo(
      () => ({
        id: props.id,
        name: props.title,
        badge: props.badge,
        summary: props.summary,
        specs,
        tags: props.tags,
        imageUrl: props.imageUrl,
        detailMarkdown: props.detailMarkdown,
        sourceUrl: props.sourceUrl,
      }),
      [props, specs],
    );

    useEffect(() => {
      canvas.registerItem(item);
    }, [item, canvas]);

    const isHovered = canvas.hoveredItemId === props.id;

    return (
      <article
        className={isHovered ? "ouiEntityCard hovered" : "ouiEntityCard"}
        data-entity-card-id={props.id}
        role="button"
        tabIndex={0}
        onClick={() => canvas.openDetail(item)}
        onMouseEnter={() => canvas.setHoveredItemId(props.id)}
        onMouseLeave={() => canvas.setHoveredItemId(undefined)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            canvas.openDetail(item);
          }
        }}
      >
        <SafeCardImage url={props.imageUrl} alt={props.title} />
        <div className="ouiEntityCardBody">
          <div className="ouiEntityCardHead">
            <h3>{props.title}</h3>
            {props.badge && <span className="ouiBadge">{props.badge}</span>}
          </div>
          {props.summary && <p className="ouiEntitySummary">{props.summary}</p>}
          {specs.length > 0 && (
            <dl className="ouiSpecChips">
              {specs.slice(0, 4).map((sp, i) => (
                <div key={i} className="ouiSpecChip">
                  <dt>{sp.label}</dt>
                  <dd>{sp.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {Array.isArray(props.tags) && props.tags.length > 0 && (
            <div className="ouiTagRow">
              {props.tags.slice(0, 3).map((t, i) => (
                <span key={i} className="ouiTagPill">
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>
      </article>
    );
  },
});

const MetricBentoComp = defineComponent({
  name: "MetricBento",
  props: MetricBentoSchema,
  description: "High-signal KPI Bento cards.",
  component: ({ props }) => {
    const metrics = unwrapArray<{
      label?: string;
      value?: string | number;
      delta?: string;
      hint?: string;
    }>(props.metrics).filter((m) => m.label && m.value !== undefined);
    if (!metrics.length) return null;
    return (
      <div className="ouiMetricBento" data-openui-metric-bento="true">
        {metrics.map((m, i) => (
          <div key={i} className="ouiMetricTile">
            <span className="ouiMetricLabel">{m.label}</span>
            <strong className="ouiMetricValue">{String(m.value)}</strong>
            {(m.delta || m.hint) && (
              <div className="ouiMetricFoot">
                {m.delta && <span className="ouiMetricDelta">{m.delta}</span>}
                {m.hint && <span className="ouiMetricHint">{m.hint}</span>}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  },
});

const ChartComp = defineComponent({
  name: "Chart",
  props: ChartSchema,
  description: "Pure-SVG bar/line/area/donut chart.",
  component: ({ props }) => {
    const series: ChartSeriesItem[] = unwrapArray<{
      name?: string;
      values?: number[];
      color?: string;
    }>(props.series)
      .filter((s) => typeof s.name === "string" && Array.isArray(s.values))
      .map((s) => ({
        name: s.name!,
        values: s.values!,
        color: s.color,
      }));
    return (
      <ChartSvg
        kind={props.kind}
        labels={props.labels}
        series={series}
        title={props.title}
        unit={props.unit}
      />
    );
  },
});

const DataTableComp = defineComponent({
  name: "DataTable",
  props: DataTableSchema,
  description: "Sortable, searchable table adapting to stacked cards on mobile.",
  component: ({ props }) => {
    const [query, setQuery] = useState("");
    const [sortCol, setSortCol] = useState<number | null>(null);
    const [sortAsc, setSortAsc] = useState(true);

    const cols = Array.isArray(props.columns) ? props.columns : [];
    const rows = Array.isArray(props.rows) ? props.rows : [];

    const filteredRows = useMemo(() => {
      const q = query.trim().toLowerCase();
      let list = q
        ? rows.filter((r) =>
            r.some((cell) => String(cell ?? "").toLowerCase().includes(q)),
          )
        : rows.slice();
      if (sortCol !== null) {
        list.sort((a, b) => {
          const av = a[sortCol];
          const bv = b[sortCol];
          if (typeof av === "number" && typeof bv === "number") {
            return sortAsc ? av - bv : bv - av;
          }
          const cmp = String(av ?? "").localeCompare(String(bv ?? ""), undefined, {
            numeric: true,
          });
          return sortAsc ? cmp : -cmp;
        });
      }
      return list;
    }, [rows, query, sortCol, sortAsc]);

    if (!cols.length) return null;

    const toggleSort = (colIdx: number) => {
      if (sortCol === colIdx) setSortAsc((v) => !v);
      else {
        setSortCol(colIdx);
        setSortAsc(true);
      }
    };

    return (
      <section className="ouiTableCard" data-openui-table="true">
        {(props.title || props.filterable) && (
          <div className="ouiTableHead">
            {props.title && <h3 className="ouiTableTitle">{props.title}</h3>}
            {props.filterable && (
              <input
                type="search"
                className="ouiTableSearch"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={local("Filter rows…", "筛选行…")}
              />
            )}
          </div>
        )}
        <div className="ouiTableWrap">
          <table className="ouiTable">
            <thead>
              <tr>
                {cols.map((c, idx) => (
                  <th key={idx}>
                    <button
                      type="button"
                      className="ouiTableSortBtn"
                      onClick={() => toggleSort(idx)}
                    >
                      <span>{c}</span>
                      <ArrowDownUp size={12} />
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {cols.map((colName, cIdx) => (
                    <td key={cIdx} data-label={colName}>
                      {row[cIdx] === null || row[cIdx] === undefined
                        ? "—"
                        : String(row[cIdx])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  },
});

const TimelineComp = defineComponent({
  name: "Timeline",
  props: TimelineSchema,
  description: "Day-by-day or step-by-step itinerary/workflow timeline.",
  component: ({ props }) => {
    const steps = unwrapArray<{
      phase?: string;
      title?: string;
      summary?: string;
      badge?: string;
      detail?: string;
    }>(props.steps).filter((s) => s.phase || s.title);
    if (!steps.length) return null;
    return (
      <section className="ouiTimelineCard" data-openui-timeline="true">
        {props.title && <h3 className="ouiTimelineTitle">{props.title}</h3>}
        <ol className="ouiTimelineList">
          {steps.map((st, i) => (
            <li key={i} className="ouiTimelineItem">
              <div className="ouiTimelineMarker">{i + 1}</div>
              <div className="ouiTimelineContent">
                <div className="ouiTimelineRowHead">
                  {st.phase && <span className="ouiTimelinePhase">{st.phase}</span>}
                  {st.badge && <span className="ouiBadge">{st.badge}</span>}
                </div>
                {st.title && <strong className="ouiTimelineStepTitle">{st.title}</strong>}
                {st.summary && <p className="ouiTimelineSummary">{st.summary}</p>}
                {st.detail && <p className="ouiTimelineDetail">{st.detail}</p>}
              </div>
            </li>
          ))}
        </ol>
      </section>
    );
  },
});

const SpatialMapComp = defineComponent({
  name: "SpatialMap",
  props: SpatialMapSchema,
  description: "Interactive map with collision-free labels.",
  component: ({ props }) => {
    const pins: SpatialMapPinData[] = unwrapArray<Record<string, unknown>>(props.pins)
      .filter(
        (p) =>
          typeof p.name === "string" &&
          typeof p.lat === "number" &&
          typeof p.lng === "number",
      )
      .map((p, idx) => ({
        id:
          typeof p.id === "string" && p.id.trim() ? p.id.trim() : `pin-${idx + 1}`,
        name: String(p.name).trim(),
        lat: Number(p.lat),
        lng: Number(p.lng),
        badge: typeof p.badge === "string" ? p.badge.trim() : undefined,
        summary: typeof p.summary === "string" ? p.summary.trim() : undefined,
        address: typeof p.address === "string" ? p.address.trim() : undefined,
      }));
    return <SpatialMapView pins={pins} title={props.title} />;
  },
});

// --- Layer 3 · Editable & Persistent Stateful Artifacts ---

const ChecklistComp = defineComponent({
  name: "Checklist",
  props: ChecklistSchema,
  description: "Persistent interactive checklist.",
  component: ({ props }) => {
    const canvas = useOpenUICanvas();
    const saved = canvas.getChecklistState(props.id);
    const items = unwrapArray<{
      id?: string;
      label?: string;
      hint?: string;
      defaultChecked?: boolean;
    }>(props.items).filter((it) => it.id && it.label);

    if (!items.length) return null;

    const doneCount = items.filter((it) =>
      it.id! in saved ? Boolean(saved[it.id!]) : Boolean(it.defaultChecked),
    ).length;

    return (
      <section className="ouiChecklistCard" data-openui-checklist={props.id}>
        <header className="ouiChecklistHead">
          {props.title && <h3>{props.title}</h3>}
          <span className="ouiChecklistProgress">
            {doneCount}/{items.length}
          </span>
        </header>
        <ul className="ouiChecklistList">
          {items.map((it) => {
            const checked =
              it.id! in saved ? Boolean(saved[it.id!]) : Boolean(it.defaultChecked);
            return (
              <li key={it.id} className={checked ? "ouiCheckRow done" : "ouiCheckRow"}>
                <label className="ouiCheckLabel">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      canvas.toggleChecklistItem(props.id, it.id!, e.target.checked)
                    }
                  />
                  <span className="ouiCheckText">
                    <span>{it.label}</span>
                    {it.hint && <small className="ouiCheckHint">{it.hint}</small>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </section>
    );
  },
});

const DraftEditorComp = defineComponent({
  name: "DraftEditor",
  props: DraftEditorSchema,
  description: "Co-editable draft workspace with Copy, Reset, and Send-to-PA.",
  component: ({ props }) => {
    const canvas = useOpenUICanvas();
    const isStreaming = useIsStreaming();
    const savedText = canvas.getDraftText(props.id);
    const value = savedText !== undefined ? savedText : props.initialText;
    const [copied, setCopied] = useState(false);

    const handleCopy = () => {
      try {
        navigator.clipboard?.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      } catch {
        /* ignore */
      }
    };

    const handleReset = () => {
      canvas.setDraftText(props.id, props.initialText);
    };

    const handleSendToPa = () => {
      const label =
        props.actionLabel?.trim() ||
        local("Refine this edited draft", "根据我编辑后的草稿继续完善");
      canvas.dispatchToAssistant(label, {
        draftId: props.id,
        draftTitle: props.title,
        editedText: value,
      });
    };

    return (
      <section className="ouiDraftCard" data-openui-draft={props.id}>
        <header className="ouiDraftHead">
          <h3>{props.title}</h3>
          <div className="ouiDraftActions">
            <button type="button" className="ouiCopyBtn" onClick={handleCopy}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? local("Copied", "已复制") : local("Copy", "复制")}
            </button>
            <button
              type="button"
              className="ouiCopyBtn"
              disabled={value === props.initialText}
              onClick={handleReset}
            >
              <RotateCcw size={13} />
              {local("Reset", "重置")}
            </button>
          </div>
        </header>
        <textarea
          className="ouiDraftTextarea"
          value={value}
          placeholder={props.placeholder}
          disabled={isStreaming}
          rows={Math.max(4, Math.min(14, value.split("\n").length + 1))}
          onChange={(e) => canvas.setDraftText(props.id, e.target.value)}
        />
        {props.actionLabel && (
          <div className="ouiDraftFoot">
            <button
              type="button"
              className="ouiBtn primary"
              disabled={isStreaming}
              onClick={handleSendToPa}
            >
              <Send size={13} />
              {props.actionLabel}
            </button>
          </div>
        )}
      </section>
    );
  },
});

const FormComp = defineComponent({
  name: "Form",
  props: FormSchema,
  description: "Interactive form/calculator container.",
  component: ({ props, renderNode }) => (
    <FormNameContext.Provider value={props.name}>
      <form
        className="ouiForm"
        data-openui-form={props.name}
        onSubmit={(e) => e.preventDefault()}
      >
        <div className="ouiFormFields">
          {Array.isArray(props.fields)
            ? props.fields.map((f, i) => <div key={i}>{renderNode(f)}</div>)
            : renderNode(props.fields)}
        </div>
        {Array.isArray(props.buttons) && props.buttons.length > 0 && (
          <div className="ouiFormButtons">
            {props.buttons.map((b, i) => (
              <span key={i}>{renderNode(b)}</span>
            ))}
          </div>
        )}
      </form>
    </FormNameContext.Provider>
  ),
});

const FormControlComp = defineComponent({
  name: "FormControl",
  props: FormControlSchema,
  description: "Labeled form control wrapper.",
  component: ({ props, renderNode }) => (
    <div className="ouiFormControl">
      <label className="ouiControlLabel">{props.label}</label>
      <div className="ouiControlSlot">{renderNode(props.control)}</div>
      {props.hint && <small className="ouiControlHint">{props.hint}</small>}
    </div>
  ),
});

const InputComp = defineComponent({
  name: "Input",
  props: InputSchema,
  description: "Reactive text/number/date input.",
  component: ({ props }) => {
    const isStreaming = useIsStreaming();
    const field = useStateField<string>(props.name, props.value as any);
    const val = field.value === undefined || field.value === null ? "" : String(field.value);

    if (props.type === "textarea") {
      return (
        <textarea
          className="ouiInput ouiTextarea"
          name={props.name}
          placeholder={props.placeholder}
          value={val}
          disabled={isStreaming}
          rows={3}
          onChange={(e) => field.setValue(e.target.value)}
        />
      );
    }
    return (
      <input
        className="ouiInput"
        type={props.type ?? "text"}
        name={props.name}
        placeholder={props.placeholder}
        value={val}
        disabled={isStreaming}
        onChange={(e) => field.setValue(e.target.value)}
      />
    );
  },
});

const SelectComp = defineComponent({
  name: "Select",
  props: SelectSchema,
  description: "Reactive select dropdown.",
  component: ({ props }) => {
    const isStreaming = useIsStreaming();
    const field = useStateField<string>(props.name, props.value as any);
    const options = unwrapArray<{ value?: string; label?: string }>(props.items).filter(
      (o) => typeof o.value === "string" && typeof o.label === "string",
    );
    const val = field.value === undefined || field.value === null ? "" : String(field.value);
    return (
      <select
        className="ouiSelect"
        name={props.name}
        value={val}
        disabled={isStreaming}
        onChange={(e) => field.setValue(e.target.value)}
      >
        {props.placeholder && <option value="">{props.placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  },
});

const SliderComp = defineComponent({
  name: "Slider",
  props: SliderSchema,
  description: "Reactive range slider for 0ms live calculations.",
  component: ({ props }) => {
    const isStreaming = useIsStreaming();
    const field = useStateField<number>(props.name, props.value as any);
    const numVal =
      typeof field.value === "number" && Number.isFinite(field.value)
        ? field.value
        : props.min;
    return (
      <div className="ouiSliderWrap">
        <input
          type="range"
          className="ouiSlider"
          name={props.name}
          min={props.min}
          max={props.max}
          step={props.step ?? 1}
          value={numVal}
          disabled={isStreaming}
          onChange={(e) => field.setValue(Number(e.target.value))}
        />
        <span className="ouiSliderReadout">
          {numVal}
          {props.unit ? ` ${props.unit}` : ""}
        </span>
      </div>
    );
  },
});

const SwitchComp = defineComponent({
  name: "Switch",
  props: SwitchSchema,
  description: "Reactive boolean toggle switch.",
  component: ({ props }) => {
    const isStreaming = useIsStreaming();
    const field = useStateField<boolean>(props.name, props.value as any);
    const checked = Boolean(field.value);
    return (
      <label className="ouiSwitchWrap">
        <input
          type="checkbox"
          className="ouiSwitchInput"
          checked={checked}
          disabled={isStreaming}
          onChange={(e) => field.setValue(e.target.checked)}
        />
        <span className="ouiSwitchTrack" aria-hidden="true" />
        <span className="ouiSwitchLabel">{props.label}</span>
      </label>
    );
  },
});

const ButtonComp = defineComponent({
  name: "Button",
  props: ButtonSchema,
  description: "Interactive action button.",
  component: ({ props }) => {
    const isStreaming = useIsStreaming();
    const formName = useFormName();
    const triggerAction = useTriggerAction();
    const variant = props.variant ?? "primary";
    return (
      <button
        type="button"
        className={`ouiBtn ${variant}`}
        disabled={isStreaming}
        onClick={() => triggerAction(props.label, formName, props.action as any)}
      >
        {props.label}
      </button>
    );
  },
});

// --- Layer 4 · Action, Execution & Human Approval ---

const TaskProgressComp = defineComponent({
  name: "TaskProgress",
  props: TaskProgressSchema,
  description: "Collapsible multi-step milestone progress card with pause/resume/cancel.",
  component: ({ props }) => {
    const steps: TaskStepItemData[] = unwrapArray<{
      id?: string;
      label?: string;
      status?: TaskStepItemData["status"];
      detail?: string;
      duration?: string;
    }>(props.steps)
      .filter((s) => typeof s.label === "string" && s.label.trim())
      .map((s, idx) => ({
        id: typeof s.id === "string" && s.id.trim() ? s.id.trim() : `step-${idx + 1}`,
        label: String(s.label).trim(),
        status:
          s.status === "running" ||
          s.status === "waiting_approval" ||
          s.status === "done" ||
          s.status === "skipped" ||
          s.status === "error"
            ? s.status
            : "pending",
        ...(typeof s.detail === "string" && s.detail.trim()
          ? { detail: s.detail.trim() }
          : {}),
        ...(typeof s.duration === "string" && s.duration.trim()
          ? { duration: s.duration.trim() }
          : {}),
      }));
    return (
      <TaskProgressView
        title={props.title}
        steps={steps}
        status={props.status}
        runId={props.runId}
        summary={props.summary}
      />
    );
  },
});

const ActionConfirmCardComp = defineComponent({
  name: "ActionConfirmCard",
  props: ActionConfirmCardSchema,
  description: "Human-in-the-loop approval card with inline editable fields.",
  component: ({ props }) => {
    const fields = unwrapArray<{
      key?: string;
      label?: string;
      value?: unknown;
      editable?: boolean;
      multiline?: boolean;
    }>(props.fields)
      .filter((f) => typeof f.key === "string" && f.key.trim())
      .map((f) => ({
        key: String(f.key).trim(),
        label:
          typeof f.label === "string" && f.label.trim()
            ? f.label.trim()
            : String(f.key).trim(),
        value: f.value === undefined || f.value === null ? "" : String(f.value),
        editable: Boolean(f.editable),
        multiline: Boolean(f.multiline),
      }));
    return (
      <ActionConfirmCardView
        proposalId={props.proposalId}
        title={props.title}
        summary={props.summary}
        fields={fields}
        actionKind={props.actionKind}
        riskLevel={props.riskLevel}
        confirmLabel={props.confirmLabel}
        previewFrameUrl={props.previewFrameUrl}
        targetElementLabel={props.targetElementLabel}
      />
    );
  },
});

const ComputerUseViewportComp = defineComponent({
  name: "ComputerUseViewport",
  props: ComputerUseViewportSchema,
  description:
    "Live Computer Use viewport with window preview thumbnail, verified badge, and 1-click Take Over / Resume / Stop.",
  component: ({ props }) => (
    <ComputerUseViewportView
      sessionId={props.sessionId}
      appName={props.appName}
      windowTitle={props.windowTitle}
      status={props.status}
      lastAction={props.lastAction}
      verification={props.verification}
      frameUrl={props.frameUrl}
      note={props.note}
    />
  ),
});

const DeliverableCardComp = defineComponent({
  name: "DeliverableCard",
  props: DeliverableCardSchema,
  description: "Portable downloadable deliverable card.",
  component: ({ props }) => (
    <DeliverableCardView
      title={props.title}
      format={props.format}
      filename={props.filename}
      metaLabel={props.metaLabel}
      summary={props.summary}
      downloadPath={props.downloadPath}
      artifactId={props.artifactId}
      sizeBytes={props.sizeBytes}
      status={props.status}
    />
  ),
});

const DeliverableGroupComp = defineComponent({
  name: "DeliverableGroup",
  props: DeliverableGroupSchema,
  description: "Grouped grid of DeliverableCard items.",
  component: ({ props, renderNode }) => (
    <section className="ouiDeliverableGroup" data-openui-deliverable-group="true">
      {props.title && <h3 className="ouiDeliverableGroupTitle">{props.title}</h3>}
      <div className="ouiDeliverableGrid">
        {Array.isArray(props.items)
          ? props.items.map((item, i) => (
              <div key={i} className="ouiDeliverableGridCell">
                {renderNode(item)}
              </div>
            ))
          : renderNode(props.items)}
      </div>
    </section>
  ),
});

/**
 * Full React OpenUI Lang 1.0 component library for UnApp (`unappLibrary`).
 */
export const unappLibrary = createLibrary({
  id: "unapp",
  root: "Canvas",
  components: [
    // Root & Layout
    CanvasComp,
    StackComp,
    GridComp,
    SplitComp,
    TabsComp,
    TabComp,
    SectionComp,
    CollapsibleComp,
    SourcesComp,
    SourceItemComp,
    // Layer 1 · Narrative
    MarkdownComp,
    CalloutComp,
    CodeBlockComp,
    // Layer 2 · Visual Cognition & Decision
    ScenarioPicksComp,
    ScenarioPickComp,
    ComparisonArenaComp,
    CompareItemComp,
    SpecComp,
    RatingComp,
    EntityCardComp,
    MetricBentoComp,
    MetricComp,
    ChartComp,
    SeriesComp,
    DataTableComp,
    TimelineComp,
    TimelineStepComp,
    SpatialMapComp,
    MapPinComp,
    // Layer 3 · Editable & Persistent Stateful Artifacts
    ChecklistComp,
    CheckItemComp,
    DraftEditorComp,
    FormComp,
    FormControlComp,
    InputComp,
    SelectComp,
    SelectItemComp,
    SliderComp,
    SwitchComp,
    ButtonComp,
    // Layer 4 · Action, Execution & Human Approval
    TaskProgressComp,
    TaskStepComp,
    ActionConfirmCardComp,
    ActionFieldComp,
    ComputerUseViewportComp,
    DeliverableCardComp,
    DeliverableGroupComp,
    ...CODING_OPENUI_COMPONENTS,
  ],
  componentGroups: unappComponentGroups,
  functions: unappFunctions,
});
