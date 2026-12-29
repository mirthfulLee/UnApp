import {
  action,
  createLibrary,
  defineComponent,
  defineFunction,
  tagSchemaId,
  type ComponentGroup,
  type DefinedComponent,
  type ToolSpec,
} from "@openuidev/lang-core";
import { reactive } from "@openuidev/lang-core/runtime";
import { z } from "zod/v4";

import {
  CODING_OPENUI_COMPONENT_NAMES,
  CODING_OPENUI_COMPONENT_SPECS,
  CODING_OPENUI_PROMPT_SPEC,
  CodeDiffFileSchema,
  CodeDiffViewerSchema,
  CodingQuickActionSchema,
  CodingSessionCardSchema,
  TestRunItemSchema,
  TestRunSummarySchema,
} from "./components/codingSessionHelpers.ts";

export {
  CODING_OPENUI_COMPONENT_NAMES,
  CODING_OPENUI_COMPONENT_SPECS,
  CODING_OPENUI_PROMPT_SPEC,
  CodeDiffFileSchema,
  CodeDiffViewerSchema,
  CodingQuickActionSchema,
  CodingSessionCardSchema,
  TestRunItemSchema,
  TestRunSummarySchema,
};

// 100% isomorphic OpenUI Lang 1.0 schema & specification module.
// ZERO React DOM or browser imports — safe to import from both Node (`bridge/`) and browser (`src/`).

export const UNAPP_CANVAS_MOODS = [
  "neutral",
  "warm-amber",
  "forest-sage",
  "ocean-indigo",
  "coral-rose",
  "clean-teal",
] as const;

export type UnAppCanvasMood = (typeof UNAPP_CANVAS_MOODS)[number];

const AnyBlock = z.any();
tagSchemaId(AnyBlock, "Block");

const AnyControl = z.any();
tagSchemaId(AnyControl, "Control");

const TableCellValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
tagSchemaId(TableCellValue, "CellValue");

// --- Value Sub-Components ---

export const SpecSchema = z.object({
  label: z.string(),
  value: z.union([z.string(), z.number()]),
});

export const RatingSchema = z.object({
  dimension: z.string(),
  score: z.number(),
  maxScore: z.number().optional(),
  note: z.string().optional(),
});

export const SourceItemSchema = z.object({
  title: z.string(),
  url: z.string(),
  domain: z.string().optional(),
});

export const TabSchema = z.object({
  id: z.string(),
  label: z.string(),
  content: z.array(AnyBlock),
});

export const ScenarioPickSchema = z.object({
  scenario: z.string(),
  winnerName: z.string(),
  metric: z.string(),
  verdict: z.string(),
  targetId: z.string().optional(),
});

export const CompareItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  badge: z.string().optional(),
  summary: z.string().optional(),
  specs: z.array(z.any()).optional(),
  ratings: z.array(z.any()).optional(),
  pros: z.array(z.string()).optional(),
  tradeoffs: z.array(z.string()).optional(),
  imageUrl: z.string().optional(),
  detailMarkdown: z.string().optional(),
  sourceUrl: z.string().optional(),
});

export const MetricSchema = z.object({
  label: z.string(),
  value: z.union([z.string(), z.number()]),
  delta: z.string().optional(),
  hint: z.string().optional(),
});

export const SeriesSchema = z.object({
  name: z.string(),
  values: z.array(z.number()),
  color: z.string().optional(),
});

export const TimelineStepSchema = z.object({
  phase: z.string(),
  title: z.string(),
  summary: z.string().optional(),
  badge: z.string().optional(),
  detail: z.string().optional(),
});

export const MapPinSchema = z.object({
  id: z.string(),
  name: z.string(),
  lat: z.number(),
  lng: z.number(),
  badge: z.string().optional(),
  summary: z.string().optional(),
  address: z.string().optional(),
});

export const CheckItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  hint: z.string().optional(),
  defaultChecked: z.boolean().optional(),
});

export const SelectItemSchema = z.object({
  value: z.string(),
  label: z.string(),
});

// --- Layer 4 · Action, Execution & Human Approval Schemas ---

export const TaskStepSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum([
    "pending",
    "running",
    "waiting_approval",
    "done",
    "skipped",
    "error",
  ]),
  detail: z.string().optional(),
  duration: z.string().optional(),
});

export const TaskProgressSchema = z.object({
  title: z.string(),
  steps: z.array(z.any()),
  status: z
    .enum([
      "running",
      "waiting_approval",
      "paused",
      "completed",
      "cancelled",
      "failed",
    ])
    .optional(),
  runId: z.string().optional(),
  summary: z.string().optional(),
});

export const ActionFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  value: z.string(),
  editable: z.boolean().optional(),
  multiline: z.boolean().optional(),
});

export const ActionConfirmCardSchema = z.object({
  proposalId: z.string(),
  title: z.string(),
  summary: z.string(),
  fields: z.array(z.any()).optional(),
  actionKind: z.string().optional(),
  riskLevel: z.enum(["normal", "high"]).optional(),
  confirmLabel: z.string().optional(),
  previewFrameUrl: z.string().optional(),
  targetElementLabel: z.string().optional(),
});

export const ComputerUseViewportSchema = z.object({
  sessionId: z.string(),
  appName: z.string(),
  windowTitle: z.string().optional(),
  status: z
    .enum([
      "active",
      "paused",
      "takeover",
      "waiting_approval",
      "completed",
      "stopped",
    ])
    .optional(),
  lastAction: z.string().optional(),
  verification: z
    .enum([
      "verified",
      "unverified_noop",
      "unverified_mismatch",
      "unverified_synthetic",
    ])
    .optional(),
  frameUrl: z.string().optional(),
  note: z.string().optional(),
});

export const DeliverableCardSchema = z.object({
  title: z.string(),
  format: z.enum(["xlsx", "pptx", "pdf", "md", "csv"]),
  filename: z.string().optional(),
  metaLabel: z.string().optional(),
  summary: z.string().optional(),
  downloadPath: z.string().optional(),
  artifactId: z.string().optional(),
  sizeBytes: z.number().optional(),
  status: z.enum(["ready", "generating", "error"]).optional(),
});

export const DeliverableGroupSchema = z.object({
  items: z.array(AnyBlock),
  title: z.string().optional(),
});

// --- Primary Block & Container Schemas ---

export const CanvasSchema = z.object({
  title: z.string(),
  children: z.array(AnyBlock),
  subtitle: z.string().optional(),
  mood: z.enum(UNAPP_CANVAS_MOODS).optional(),
  paNote: z.string().optional(),
});

export const StackSchema = z.object({
  children: z.array(AnyBlock),
  direction: z.enum(["col", "row"]).optional(),
  gap: z.enum(["sm", "md", "lg"]).optional(),
});

export const GridSchema = z.object({
  children: z.array(AnyBlock),
  columns: z.number().optional(),
});

export const SplitSchema = z.object({
  left: z.array(AnyBlock),
  right: z.array(AnyBlock),
  ratio: z.enum(["1:1", "2:1", "1:2"]).optional(),
});

export const TabsSchema = z.object({
  items: z.array(z.any()),
  defaultTab: z.string().optional(),
});

export const SectionSchema = z.object({
  title: z.string(),
  children: z.array(AnyBlock),
  subtitle: z.string().optional(),
  badge: z.string().optional(),
});

export const CollapsibleSchema = z.object({
  title: z.string(),
  children: z.array(AnyBlock),
  defaultOpen: z.boolean().optional(),
});

export const SourcesSchema = z.object({
  items: z.array(z.any()),
});

export const MarkdownSchema = z.object({
  text: z.string(),
});

export const CalloutSchema = z.object({
  text: z.string(),
  title: z.string().optional(),
  tone: z.enum(["verdict", "info", "tip", "warning"]).optional(),
});

export const CodeBlockSchema = z.object({
  code: z.string(),
  language: z.string().optional(),
  title: z.string().optional(),
});

export const ScenarioPicksSchema = z.object({
  picks: z.array(z.any()),
});

export const ComparisonArenaSchema = z.object({
  items: z.array(z.any()),
  defaultSortDimension: z.string().optional(),
});

export const EntityCardSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string().optional(),
  badge: z.string().optional(),
  specs: z.array(z.any()).optional(),
  tags: z.array(z.string()).optional(),
  imageUrl: z.string().optional(),
  detailMarkdown: z.string().optional(),
  sourceUrl: z.string().optional(),
});

export const MetricBentoSchema = z.object({
  metrics: z.array(z.any()),
});

export const ChartSchema = z.object({
  kind: z.enum(["bar", "line", "area", "donut"]),
  labels: z.array(z.string()),
  series: z.array(z.any()),
  title: z.string().optional(),
  unit: z.string().optional(),
});

export const DataTableSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(TableCellValue)),
  title: z.string().optional(),
  filterable: z.boolean().optional(),
});

export const TimelineSchema = z.object({
  steps: z.array(z.any()),
  title: z.string().optional(),
});

export const SpatialMapSchema = z.object({
  pins: z.array(z.any()),
  title: z.string().optional(),
});

export const ChecklistSchema = z.object({
  id: z.string(),
  items: z.array(z.any()),
  title: z.string().optional(),
});

export const DraftEditorSchema = z.object({
  id: z.string(),
  title: z.string(),
  initialText: z.string(),
  placeholder: z.string().optional(),
  actionLabel: z.string().optional(),
});

export const FormSchema = z.object({
  name: z.string(),
  buttons: z.array(AnyBlock),
  fields: z.array(AnyBlock),
});

export const FormControlSchema = z.object({
  label: z.string(),
  control: AnyControl,
  hint: z.string().optional(),
});

export const InputSchema = z.object({
  name: z.string(),
  placeholder: z.string().optional(),
  type: z.enum(["text", "number", "email", "url", "date", "textarea"]).optional(),
  rules: z.record(z.string(), z.unknown()).optional(),
  value: reactive(z.string().optional()),
});

export const SelectSchema = z.object({
  name: z.string(),
  items: z.array(z.any()),
  placeholder: z.string().optional(),
  value: reactive(z.string().optional()),
});

export const SliderSchema = z.object({
  name: z.string(),
  min: z.number(),
  max: z.number(),
  step: z.number().optional(),
  unit: z.string().optional(),
  value: reactive(z.number().optional()),
});

export const SwitchSchema = z.object({
  name: z.string(),
  label: z.string(),
  value: reactive(z.boolean().optional()),
});

export const ButtonSchema = z.object({
  label: z.string(),
  action: action().optional(),
  variant: z.enum(["primary", "secondary", "ghost"]).optional(),
});

// --- Pure Helper Functions for Reactive $var Expressions ---
// Note: @Round, @Count, @Sum, @Avg, @Min, @Max are already built into @openuidev/lang-core.

export const unappFunctions = [
  defineFunction({
    name: "FormatNumber",
    description: "Format a number with thousands separators and optional decimals.",
    params: z.object({
      value: z.number(),
      decimals: z.number().optional(),
    }),
    returns: z.string(),
    fn: ({ value, decimals }) => {
      if (!Number.isFinite(value)) return "0";
      const d =
        decimals === undefined
          ? Number.isInteger(value)
            ? 0
            : 2
          : Math.max(0, Math.min(6, Math.round(decimals)));
      return value.toLocaleString("en-US", {
        minimumFractionDigits: d,
        maximumFractionDigits: d,
      });
    },
  }),
  defineFunction({
    name: "Currency",
    description: 'Format a numeric amount with currency symbol (default "$").',
    params: z.object({
      value: z.number(),
      symbol: z.string().optional(),
      decimals: z.number().optional(),
    }),
    returns: z.string(),
    fn: ({ value, symbol = "$", decimals }) => {
      if (!Number.isFinite(value)) return `${symbol}0`;
      const d =
        decimals === undefined
          ? Number.isInteger(value)
            ? 0
            : 2
          : Math.max(0, Math.min(4, Math.round(decimals)));
      const sign = value < 0 ? "-" : "";
      const abs = Math.abs(value).toLocaleString("en-US", {
        minimumFractionDigits: d,
        maximumFractionDigits: d,
      });
      return `${sign}${symbol}${abs}`;
    },
  }),
  defineFunction({
    name: "Percent",
    description: "Format a ratio (0..1) or percentage (>1) as a percent string.",
    params: z.object({
      value: z.number(),
      decimals: z.number().optional(),
    }),
    returns: z.string(),
    fn: ({ value, decimals = 1 }) => {
      if (!Number.isFinite(value)) return "0%";
      const pct = Math.abs(value) <= 1 ? value * 100 : value;
      const d = Math.max(0, Math.min(4, Math.round(decimals)));
      const rounded = Number(pct.toFixed(d));
      return `${rounded}%`;
    },
  }),
];

// --- Safe Read-Only Query Tools ---

export const UNAPP_QUERY_TOOLS: ToolSpec[] = [
  {
    name: "weather",
    description: "Fetch live weather forecast for a city or location.",
    inputSchema: {
      type: "object",
      properties: {
        location: { type: "string", description: "City or place name" },
        days: { type: "number", description: "Forecast days (1-7)" },
      },
      required: ["location"],
    },
    outputSchema: {
      type: "object",
      properties: {
        location: { type: "string" },
        summary: { type: "string" },
        tempMin: { type: "number" },
        tempMax: { type: "number" },
        days: { type: "array" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "web_search",
    description: "Search public web sources for fresh facts or updates.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number" },
      },
      required: ["query"],
    },
    outputSchema: {
      type: "object",
      properties: {
        items: { type: "array" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "github",
    description: "Read-only lookup of public GitHub repositories, issues, or PRs.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        repo: { type: "string" },
        kind: { type: "string", enum: ["repos", "issues", "prs"] },
      },
    },
    outputSchema: {
      type: "object",
      properties: {
        items: { type: "array" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "local_files",
    description: "Read-only listing of files inside the user-authorized local folder.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        path: { type: "string" },
      },
    },
    outputSchema: {
      type: "object",
      properties: {
        items: { type: "array" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
];

// --- Policy-Gated Personal Agent Action / Mutation Tools ---

export const UNAPP_MUTATION_TOOLS: ToolSpec[] = [
  {
    name: "local_files.save_file",
    description:
      "Save or create a text/Markdown file inside a user-linked authorized folder (Tier 1 if new draft enabled, otherwise Tier 2 confirmation).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path inside linked folder, e.g. report.md" },
        content: { type: "string", description: "UTF-8 text or Markdown content" },
        overwrite: { type: "boolean" },
      },
      required: ["path", "content"],
    },
    outputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        path: { type: "string" },
        bytes: { type: "number" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "local_files.append_file",
    description: "Append text to an existing file inside a user-linked folder (Tier 2 confirmation).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["path", "content"],
    },
    outputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        path: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "local_files.organize_rename",
    description: "Rename or move a file inside the same user-linked folder (Tier 2 confirmation).",
    inputSchema: {
      type: "object",
      properties: {
        fromPath: { type: "string" },
        toPath: { type: "string" },
      },
      required: ["fromPath", "toPath"],
    },
    outputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        fromPath: { type: "string" },
        toPath: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "github.comment_issue",
    description: "Post a comment on a GitHub issue or PR (Tier 2 mandatory human confirmation).",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/name" },
        issueNumber: { type: "number" },
        body: { type: "string" },
      },
      required: ["repo", "issueNumber", "body"],
    },
    outputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        url: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "github.create_issue",
    description: "Create a new GitHub issue (Tier 2 mandatory human confirmation).",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/name" },
        title: { type: "string" },
        body: { type: "string" },
      },
      required: ["repo", "title", "body"],
    },
    outputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        issueNumber: { type: "number" },
        url: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "clipboard_or_export",
    description: "Export formatted report or content artifact (Tier 2 confirmation).",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string" },
        path: { type: "string" },
        format: { type: "string" },
      },
      required: ["content"],
    },
    outputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
];

export const UNAPP_ALL_TOOLS: ToolSpec[] = [
  ...UNAPP_QUERY_TOOLS,
  ...UNAPP_MUTATION_TOOLS,
];

// --- Component Metadata Registry (Single Source of Truth) ---

export interface UnAppComponentMeta {
  name: string;
  props: z.ZodObject<any>;
  description: string;
}

export const UNAPP_COMPONENT_SPECS: readonly UnAppComponentMeta[] = [
  // Root & Layout
  {
    name: "Canvas",
    props: CanvasSchema,
    description:
      'Top-level canvas container. mood: "neutral"|"warm-amber"|"forest-sage"|"ocean-indigo"|"coral-rose"|"clean-teal". paNote: optional warm 1-line companion note.',
  },
  {
    name: "Stack",
    props: StackSchema,
    description: 'Vertical ("col") or horizontal ("row") flex layout.',
  },
  {
    name: "Grid",
    props: GridSchema,
    description: "Responsive multi-column grid (1-4 cols; collapses to 1 col on mobile).",
  },
  {
    name: "Split",
    props: SplitSchema,
    description: 'Two-column split layout ("1:1", "2:1", or "1:2").',
  },
  {
    name: "Tabs",
    props: TabsSchema,
    description: "Tabbed view switcher taking Tab(...) items.",
  },
  {
    name: "Tab",
    props: TabSchema,
    description: "Single tab inside Tabs(items).",
  },
  {
    name: "Section",
    props: SectionSchema,
    description: "Titled section grouping related blocks.",
  },
  {
    name: "Collapsible",
    props: CollapsibleSchema,
    description: "Expandable disclosure container for secondary details.",
  },
  {
    name: "Sources",
    props: SourcesSchema,
    description: "Compact footer list of SourceItem(...) citations.",
  },
  {
    name: "SourceItem",
    props: SourceItemSchema,
    description: "Single external citation link inside Sources(items).",
  },

  // Layer 1 · Narrative & Explanation
  {
    name: "Markdown",
    props: MarkdownSchema,
    description: "Rich GFM Markdown narrative, lists, tables, or inline code.",
  },
  {
    name: "Callout",
    props: CalloutSchema,
    description: 'Highlighted summary/verdict/tip/warning block (tone: "verdict"|"info"|"tip"|"warning").',
  },
  {
    name: "CodeBlock",
    props: CodeBlockSchema,
    description: "Formatted code snippet with 1-click Copy.",
  },

  // Layer 2 · Visual Cognition & Decision
  {
    name: "ScenarioPicks",
    props: ScenarioPicksSchema,
    description: "Bento row of ScenarioPick(...) winners; clicking focuses the matching candidate.",
  },
  {
    name: "ScenarioPick",
    props: ScenarioPickSchema,
    description: "Best choice for a specific user scenario; targetId matches CompareItem.id.",
  },
  {
    name: "ComparisonArena",
    props: ComparisonArenaSchema,
    description:
      "Interactive candidate comparison with spec chips, rating bars, dimension sorting, 2-3 item head-to-head compare, and card drilldown.",
  },
  {
    name: "CompareItem",
    props: CompareItemSchema,
    description:
      "Candidate inside ComparisonArena with Spec(...), Rating(...), deduplicated pros/tradeoffs, optional verified imageUrl, and detailMarkdown.",
  },
  {
    name: "Spec",
    props: SpecSchema,
    description: "Compact key-value spec chip (e.g. Price, Range, Latency).",
  },
  {
    name: "Rating",
    props: RatingSchema,
    description: "Scored dimension bar (e.g. score 8.8, maxScore 10).",
  },
  {
    name: "EntityCard",
    props: EntityCardSchema,
    description: "Direct-click entity card opening a dedicated detail screen.",
  },
  {
    name: "MetricBento",
    props: MetricBentoSchema,
    description: "Row of high-signal Metric(...) KPI tiles.",
  },
  {
    name: "Metric",
    props: MetricSchema,
    description: "Single KPI value with optional delta and hint.",
  },
  {
    name: "Chart",
    props: ChartSchema,
    description: 'Interactive SVG chart ("bar"|"line"|"area"|"donut") with labels and Series(...).',
  },
  {
    name: "Series",
    props: SeriesSchema,
    description: "Numeric data series inside Chart.",
  },
  {
    name: "DataTable",
    props: DataTableSchema,
    description: "Sortable, searchable table (adapts to stacked cards on mobile).",
  },
  {
    name: "Timeline",
    props: TimelineSchema,
    description: "Step-by-step itinerary, plan, or workflow taking TimelineStep(...).",
  },
  {
    name: "TimelineStep",
    props: TimelineStepSchema,
    description: "Single phase/day/step inside Timeline.",
  },
  {
    name: "SpatialMap",
    props: SpatialMapSchema,
    description:
      "Interactive map with collision-free labels & route drilldown. Use ONLY when real lat/lng coordinates exist.",
  },
  {
    name: "MapPin",
    props: MapPinSchema,
    description: "Geographic pin inside SpatialMap with real lat/lng.",
  },

  // Layer 3 · Editable & Persistent Stateful Artifacts
  {
    name: "Checklist",
    props: ChecklistSchema,
    description: "Interactive checkable task list whose checked state persists across reloads.",
  },
  {
    name: "CheckItem",
    props: CheckItemSchema,
    description: "Checkable item inside Checklist.",
  },
  {
    name: "DraftEditor",
    props: DraftEditorSchema,
    description:
      "Co-editable text workspace (emails, docs, messages) with Copy, Reset, and Send-to-PA action.",
  },
  {
    name: "Form",
    props: FormSchema,
    description: "Interactive form/calculator container grouping FormControl fields and Button actions.",
  },
  {
    name: "FormControl",
    props: FormControlSchema,
    description: "Labeled wrapper around Input, Select, Slider, or Switch.",
  },
  {
    name: "Input",
    props: InputSchema,
    description: "Text/number/date input supporting reactive $var binding.",
  },
  {
    name: "Select",
    props: SelectSchema,
    description: "Dropdown select taking SelectItem(...) options and reactive $var binding.",
  },
  {
    name: "SelectItem",
    props: SelectItemSchema,
    description: "Option inside Select.",
  },
  {
    name: "Slider",
    props: SliderSchema,
    description: "Range slider supporting reactive $var binding for instant 0ms calculators.",
  },
  {
    name: "Switch",
    props: SwitchSchema,
    description: "Toggle switch supporting reactive $var binding.",
  },
  {
    name: "Button",
    props: ButtonSchema,
    description: "Action button supporting @ToAssistant, @Set, @Reset, @Run, @OpenUrl.",
  },

  // Layer 4 · Action, Execution & Human Approval
  {
    name: "TaskProgress",
    props: TaskProgressSchema,
    description:
      'Collapsible multi-step milestone progress card (status: "running"|"waiting_approval"|"paused"|"completed"|"cancelled"|"failed") taking TaskStep(...) items and optional live runId.',
  },
  {
    name: "TaskStep",
    props: TaskStepSchema,
    description:
      'Single milestone step inside TaskProgress (status: "pending"|"running"|"waiting_approval"|"done"|"skipped"|"error").',
  },
  {
    name: "ActionConfirmCard",
    props: ActionConfirmCardSchema,
    description:
      'Human-in-the-loop approval card for gated actions (saving/modifying files, posting GitHub comments/issues, exports). Takes ActionField(...) items where editable=true allows inline user edits before Confirm & Run.',
  },
  {
    name: "ActionField",
    props: ActionFieldSchema,
    description:
      "Key-value field inside ActionConfirmCard; set editable=true (and multiline=true for Markdown/messages) so the user can tweak values before confirming.",
  },
  {
    name: "ComputerUseViewport",
    props: ComputerUseViewportSchema,
    description:
      'Live desktop automation viewport for Computer Use sessions (status: "active"|"paused"|"takeover"|"waiting_approval"|"completed"|"stopped", verification: "verified"|"unverified_noop"|"unverified_mismatch"|"unverified_synthetic"). Shows window preview frame, verified action badge, and 1-click Take Over / Resume / Stop controls.',
  },
  {
    name: "DeliverableCard",
    props: DeliverableCardSchema,
    description:
      'Portable downloadable file card (format: "xlsx"|"pptx"|"pdf"|"md"|"csv"). Emit ONLY when the user explicitly asks to generate or export a downloadable file (Excel, PPT, PDF, Markdown, CSV), never unsolicited on ordinary Q&A.',
  },
  {
    name: "DeliverableGroup",
    props: DeliverableGroupSchema,
    description:
      "Optional compact row grouping 2+ DeliverableCard(...) items when the user explicitly requests multiple export files at once.",
  },
  ...CODING_OPENUI_COMPONENT_SPECS,
];

export const unappComponentGroups: ComponentGroup[] = [
  {
    name: "Layout & Root",
    components: [
      "Canvas",
      "Stack",
      "Grid",
      "Split",
      "Tabs",
      "Tab",
      "Section",
      "Collapsible",
      "Sources",
      "SourceItem",
    ],
  },
  {
    name: "Layer 1 · Narrative",
    components: ["Markdown", "Callout", "CodeBlock"],
  },
  {
    name: "Layer 2 · Visual & Decision",
    components: [
      "ScenarioPicks",
      "ScenarioPick",
      "ComparisonArena",
      "CompareItem",
      "Spec",
      "Rating",
      "EntityCard",
      "MetricBento",
      "Metric",
      "Chart",
      "Series",
      "DataTable",
      "Timeline",
      "TimelineStep",
      "SpatialMap",
      "MapPin",
    ],
  },
  {
    name: "Layer 3 · Editable & Reactive",
    components: [
      "Checklist",
      "CheckItem",
      "DraftEditor",
      "Form",
      "FormControl",
      "Input",
      "Select",
      "SelectItem",
      "Slider",
      "Switch",
      "Button",
    ],
  },
  {
    name: "Layer 4 · Action & Approval",
    components: [
      "TaskProgress",
      "TaskStep",
      "ActionConfirmCard",
      "ActionField",
      "ComputerUseViewport",
      "DeliverableCard",
      "DeliverableGroup",
    ],
  },
  {
    name: "Layer 4 · Coding & Review",
    components: [
      "CodingSessionCard",
      "CodingQuickAction",
      "CodeDiffViewer",
      "CodeDiffFile",
      "TestRunSummary",
      "TestRunItem",
    ],
  },
];

const noopRenderer = () => null;

const specComponents: DefinedComponent<any, () => null>[] =
  UNAPP_COMPONENT_SPECS.map((spec) =>
    defineComponent({
      name: spec.name,
      props: spec.props,
      description: spec.description,
      component: noopRenderer,
    }),
  );

/**
 * Isomorphic library spec for Node (`bridge/`) prompt synthesis, schema validation,
 * and offline parsing without pulling React DOM.
 */
export const unappSpecLibrary = createLibrary({
  id: "unapp",
  root: "Canvas",
  components: specComponents,
  componentGroups: unappComponentGroups,
  functions: unappFunctions,
});

export const unappLibraryJSONSchema = unappSpecLibrary.toJSONSchema();

export const UNAPP_COMPONENT_NAMES = new Set(
  UNAPP_COMPONENT_SPECS.map((c) => c.name),
);
