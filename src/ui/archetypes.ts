import { z } from "zod/v4";
import { lang, type Language } from "../i18n.ts";
import { compile, tree, type Mini, type Spec } from "../studio.ts";
import { applyPatchOps } from "../studioPatch.ts";
import { CONTROL_MARKUP_RE } from "./guards.ts";
import {
  archetypeIds,
  archetypeParams,
  archetypeProtocolVersion,
  archetypeRecipeSchema,
  archetypeSelection,
  classicArchetypeIds,
  label as labelSchema,
  studioDefinition,
  studioNodes,
  type ArchetypeId,
  type ArchetypeParams,
  type ArchetypePreset,
  type ArchetypeRecipe,
  type ArchetypeSelection,
  type Block,
  type ClassicArchetypeId,
  type PatchOp,
  type StudioField,
  type StudioMetric,
} from "./protocol.ts";

export {
  archetypeIds,
  archetypeParams,
  archetypeProtocolVersion,
  archetypeRecipeSchema,
  archetypeSelection,
  classicArchetypeIds,
  type ArchetypeId,
  type ArchetypeParams,
  type ArchetypePreset,
  type ArchetypeRecipe,
  type ArchetypeSelection,
  type ClassicArchetypeId,
};

const pickLang = (l: Language) => (en: string, zh: string) => (l === "zh" ? zh : en);
const biList = (l: Language, pairs: string) =>
  pairs.split("|").map((p) => {
    const [en, zh] = p.split(":");
    return l === "zh" ? (zh ?? en) : en;
  });

const mkField = (
  id: string,
  type: StudioField["type"],
  label: string,
  required = true,
  options: string[] = [],
): StudioField => ({ id, type, label, required, options });

const mkMetric = (
  id: string,
  label: string,
  op: StudioMetric["op"],
  field: string | null = null,
  where: string | null = null,
  equals: string | null = null,
  minus: string | null = null,
): StudioMetric => ({ id, label, op, field, where, equals, minus });

export type ArchetypeInteraction =
  | { mode: "standard" }
  | { mode: "inbox"; statusField: "status"; detailField: "summary" }
  | { mode: "board"; statusField: "status" }
  | {
      mode: "explore";
      statusField: "status";
      quickSortFields: readonly ["price", "score"];
    }
  | {
      mode: "schedule";
      statusField: "status";
      dateField: "date";
      timeField: "time";
    }
  | {
      mode: "doc";
      statusField: "status";
      bodyField: "content";
    }
  | {
      mode: "chart";
      valueField: "value";
      groupField: "category";
      seriesField: "period";
    };

export type ArchetypeMeta = {
  id: ArchetypeId;
  version: typeof archetypeProtocolVersion;
  presets: readonly ArchetypePreset[];
  defaultPreset: ArchetypePreset;
  defaultLayout: "cards" | "table";
  supportsCeiling: boolean;
  slots: readonly Block[];
  interaction: ArchetypeInteraction;
  build: (preset: ArchetypePreset, targetLang: Language) => Spec;
};

function buildBudget(preset: ArchetypePreset, l: Language): Spec {
  const t = pickLang(l);
  const [title, cats] =
    preset === "travel"
      ? [
          t("Travel budget", "旅行预算"),
          biList(l, "Flights:机票|Hotel:住宿|Meals:餐饮|Other:其他"),
        ]
      : preset === "event"
        ? [
            t("Event budget", "活动预算"),
            biList(l, "Venue:场地|Supplies:物料|Catering:餐饮|Other:其他"),
          ]
        : [
            t("Home budget", "家庭收支"),
            biList(
              l,
              "Food:餐饮|Transit:交通|Home:居家|Shopping:购物|Health:医疗|Salary:工资|Other:其他",
            ),
          ];
  const [exp, inc] = biList(l, "Expense:支出|Income:收入");
  return {
    title,
    layout: "table",
    month: "date",
    filters: ["category", "type"],
    fields: [
      mkField("date", "date", t("Date", "日期")),
      mkField("type", "choice", t("Type", "类型"), true, [exp, inc]),
      mkField("category", "choice", t("Category", "分类"), true, cats),
      mkField("amount", "money", t("Amount", "金额")),
      mkField("memo", "text", t("Notes", "备注"), false),
    ],
    metrics: [
      mkMetric("income", inc, "sum", "amount", "type", inc),
      mkMetric("expense", exp, "sum", "amount", "type", exp),
      mkMetric("balance", t("Balance", "结余"), "difference", "amount", "type", inc, exp),
    ],
    chart: { metric: "expense", group: "category", style: "bars" },
    limit: {
      metric: "expense",
      label: t("Monthly budget", "月度预算"),
      initial: 3000,
    },
    progress: null,
  };
}

function buildProgress(preset: ArchetypePreset, l: Language): Spec {
  const states = biList(
    l,
    preset === "course" || preset === "project"
      ? "In progress:进行中|Planned:未开始|Completed:已完成"
      : "Reading:在读|To read:想读|Finished:读完",
  );
  const rows = biList(
    l,
    preset === "course"
      ? "Course progress:课程进度|Course:课程名|Status:状态|Lessons done:已学课时|Total lessons:总课时|Instructor:讲师|Courses:课程数|Lessons done:累计课时"
      : preset === "project"
        ? "Project progress:项目进度|Project:项目名|Status:状态|Tasks done:已完成任务|Total tasks:任务总数|Owner:负责人|Projects:项目数|Tasks done:累计完成任务"
        : "Reading progress:阅读进度|Book:书名|Status:状态|Pages read:已读页数|Total pages:总页数|Author:作者|Books:书目|Pages read in total:累计阅读页数|Books finished:已读完",
  );
  return {
    title: rows[0],
    layout: "cards",
    month: null,
    filters: ["state"],
    fields: [
      mkField("book", "text", rows[1]),
      mkField("state", "choice", rows[2], true, states),
      mkField("read", "integer", rows[3]),
      mkField("pages", "integer", rows[4]),
      mkField("writer", "text", rows[5], false),
    ],
    metrics: [
      mkMetric("books", rows[6], "count"),
      mkMetric("sum", rows[7], "sum", "read"),
      mkMetric("done", rows[8] ?? states[2], "count", null, "state", states[2]),
    ],
    chart: { metric: "books", group: "state", style: "columns" },
    limit: null,
    progress: { current: "read", total: "pages" },
  };
}

function buildInbox(preset: ArchetypePreset, l: Language): Spec {
  const t = pickLang(l);
  const statuses = biList(l, "Unread:未读|In Review:处理中|Done:已完成|Snoozed:稍后处理");
  const defaultCats = "Action:待办|Mention:提及|Update:更新|FYI:知悉";
  const table: Partial<Record<ArchetypePreset, [string, string]>> = {
    github: [
      "GitHub Notifications:GitHub 通知|Notification:通知标题|Repository:仓库",
      "Review:评审|Mention:提及|CI:CI|Issue:Issue",
    ],
    support: [
      "Support Queue:客服工单|Ticket:工单标题|Customer:客户",
      "Bug:故障|Billing:账单|Feature:需求|Question:咨询",
    ],
    mail: ["Mail Triage:邮件分诊|Subject:邮件主题|Sender:发件人", defaultCats],
    messages: ["Message Digest:消息汇总|Topic:消息主题|Channel:频道", defaultCats],
  };
  const [headStr, catStr] = table[preset] ?? [
    "Inbox:收件箱|Subject:主题|Sender:来源",
    defaultCats,
  ];
  const [title, subject, sender] = biList(l, headStr);
  return {
    title,
    layout: "cards",
    month: null,
    filters: ["status", "category"],
    fields: [
      mkField("subject", "text", subject),
      mkField("sender", "text", sender, false),
      mkField("status", "choice", t("Status", "状态"), true, statuses),
      mkField("category", "choice", t("Category", "分类"), true, biList(l, catStr)),
      mkField(
        "priority",
        "choice",
        t("Priority", "优先级"),
        false,
        biList(l, "High:高|Medium:中|Low:低"),
      ),
      mkField("received", "date", t("Date", "日期"), false),
      mkField("summary", "text", t("Summary", "摘要"), false),
    ],
    metrics: [
      mkMetric("total", t("Items", "总计"), "count"),
      mkMetric("unread", statuses[0], "count", null, "status", statuses[0]),
      mkMetric("done", statuses[2], "count", null, "status", statuses[2]),
    ],
    chart: { metric: "total", group: "category", style: "bars" },
    limit: null,
    progress: null,
  };
}

function buildBoard(preset: ArchetypePreset, l: Language): Spec {
  const t = pickLang(l);
  const statuses = biList(l, "Backlog:待办|In Progress:进行中|Review:评审中|Done:已完成");
  const priorities =
    preset === "issues"
      ? ["P0", "P1", "P2", "P3"]
      : biList(l, "High:高|Medium:中|Low:低");
  const table: Partial<Record<ArchetypePreset, string>> = {
    issues: "Issue Tracker:Issue 追踪|Issue:问题",
    project: "Project Board:项目看板|Task:任务",
    research: "Paper Repro:论文复现|Experiment:实验项",
  };
  const [title, item] = biList(l, table[preset] ?? "Task Board:任务看板|Title:标题");
  return {
    title,
    layout: "cards",
    month: null,
    filters: ["status", "priority", "owner"],
    fields: [
      mkField("title", "text", item),
      mkField("status", "choice", t("Status", "状态"), true, statuses),
      mkField("priority", "choice", t("Priority", "优先级"), true, priorities),
      mkField(
        "owner",
        "choice",
        t("Owner", "负责人"),
        false,
        biList(l, "Me:我|Team:团队|Unassigned:未分配"),
      ),
      mkField("due", "date", t("Due Date", "截止日期"), false),
      mkField("points", "integer", t("Points", "工时点"), false),
      mkField("notes", "text", t("Notes", "备注"), false),
    ],
    metrics: [
      mkMetric("total", t("Items", "总项数"), "count"),
      mkMetric("active", statuses[1], "count", null, "status", statuses[1]),
      mkMetric("done", statuses[3], "count", null, "status", statuses[3]),
      mkMetric("points", t("Total Points", "总工时点"), "sum", "points"),
    ],
    chart: { metric: "total", group: "status", style: "columns" },
    limit: null,
    progress: null,
  };
}

function buildExplore(preset: ArchetypePreset, l: Language): Spec {
  const t = pickLang(l);
  const statuses = biList(l, "Shortlist:精选|Candidate:候选|Picked:已选定|Excluded:排除");
  const table: Partial<Record<ArchetypePreset, [string, string]>> = {
    products: [
      "Price Compare:商品比价|Product:商品名|Price:价格",
      "Flagship:旗舰|Value:性价比|Compact:轻便|Other:其他",
    ],
    oss: [
      "OSS Compare:开源项目筛选|Project:项目名|Cost:成本",
      "Framework:框架|Library:库|Tool:工具|Platform:平台",
    ],
    hotels: [
      "Hotel Compare:酒店对比|Hotel:酒店名|Nightly:房价",
      "Downtown:市中心|Resort:度假|Business:商务|Boutique:精品",
    ],
  };
  const [headStr, catStr] = table[preset] ?? [
    "Option Compare:方案对比|Option:方案名称|Price:价格",
    "Core:主力|Alternative:备选|Premium:高配|Budget:经济",
  ];
  const [title, item, price] = biList(l, headStr);
  return {
    title,
    layout: "cards",
    month: null,
    filters: ["category", "status"],
    fields: [
      mkField("name", "text", item),
      mkField("category", "choice", t("Category", "分类"), true, biList(l, catStr)),
      mkField("status", "choice", t("Decision", "筛选状态"), true, statuses),
      mkField("price", "money", price),
      mkField("score", "number", t("Score", "评分"), false),
      mkField("notes", "text", t("Highlights", "亮点备注"), false),
    ],
    metrics: [
      mkMetric("count", t("Options", "候选项"), "count"),
      mkMetric("shortlist", statuses[0], "count", null, "status", statuses[0]),
      mkMetric("avgPrice", t("Avg Price", "均价"), "average", "price"),
      mkMetric("avgScore", t("Avg Score", "均分"), "average", "score"),
    ],
    chart: { metric: "avgPrice", group: "category", style: "bars" },
    limit: null,
    progress: null,
  };
}

function buildSchedule(preset: ArchetypePreset, l: Language): Spec {
  const t = pickLang(l);
  const statuses = biList(l, "In Progress:进行中|Upcoming:待办|Conflict:冲突|Done:已完成");
  const table: Partial<Record<ArchetypePreset, [string, string]>> = {
    daily: [
      "Daily Schedule:每日日程|Event:日程标题",
      "Work:工作|Meeting:会议|Focus:专注|Personal:个人",
    ],
    weekly: [
      "Weekly Timeline:周日程时间轴|Event:日程事项",
      "Meeting:会议|Milestone:里程碑|Focus:专注|Errand:事务",
    ],
    meeting: [
      "Meeting Agenda:会议日程表|Meeting:会议主题",
      "Sync:例会|Review:评审|Interview:面试|Workshop:研讨",
    ],
    sprint: [
      "Sprint Schedule:迭代排期表|Session:排期事项",
      "Standup:站会|Review:评审|Demo:演示|Planning:规划",
    ],
  };
  const [headStr, catStr] = table[preset] ?? [
    "Schedule Timeline:日程时间线|Event:日程标题",
    "Work:工作|Meeting:会议|Focus:专注|Personal:个人",
  ];
  const [title, eventLabel] = biList(l, headStr);
  return {
    title,
    layout: "cards",
    month: "date",
    filters: ["status", "category"],
    fields: [
      mkField("title", "text", eventLabel),
      mkField("date", "date", t("Date", "日期")),
      mkField("time", "text", t("Time Slot", "时间段")),
      mkField("status", "choice", t("Status", "状态"), true, statuses),
      mkField("category", "choice", t("Category", "分类"), true, biList(l, catStr)),
      mkField("attendees", "text", t("Attendees", "参与人"), false),
      mkField("notes", "text", t("Agenda Notes", "议程与建议"), false),
    ],
    metrics: [
      mkMetric("total", t("Events", "总日程"), "count"),
      mkMetric("active", statuses[0], "count", null, "status", statuses[0]),
      mkMetric("conflicts", statuses[2], "count", null, "status", statuses[2]),
    ],
    chart: { metric: "total", group: "category", style: "bars" },
    limit: null,
    progress: null,
  };
}

function buildDoc(preset: ArchetypePreset, l: Language): Spec {
  const t = pickLang(l);
  const levels = biList(l, "H1:一级标题|H2:二级标题|H3:三级标题|Note:补充段落");
  const statuses = biList(l, "Draft:草稿|Review:待审|Pinned:重点|Final:定稿");
  const table: Partial<Record<ArchetypePreset, [string, string]>> = {
    markdown: [
      "Markdown Reader:Markdown 文档阅读|Section:章节标题",
      "Overview:概览|Detail:正文|Code:代码|Quote:引用|Action:行动项",
    ],
    spec: [
      "Spec Review:设计文档审阅|Section:规格章节",
      "Goal:目标|Design:方案|API:接口|Risk:风险|Decision:决议",
    ],
    notes: [
      "Reading Notes:长文批注笔记|Topic:段落主题",
      "Summary:摘要|Excerpt:摘录|Question:疑问|Idea:灵感",
    ],
    brief: [
      "Doc Brief:文档简报与导出|Heading:要点标题",
      "Highlight:亮点|Context:背景|Data:数据|Next:下一步",
    ],
  };
  const [headStr, tagStr] = table[preset] ?? [
    "Document Reader:长文档阅读与批注|Section:章节标题",
    "Overview:概览|Detail:正文|Code:代码|Quote:引用|Action:行动项",
  ];
  const [title, headingLabel] = biList(l, headStr);
  return {
    title,
    layout: "cards",
    month: null,
    filters: ["status", "tag"],
    fields: [
      mkField("heading", "text", headingLabel),
      mkField("level", "choice", t("Level", "层级"), true, levels),
      mkField("status", "choice", t("Status", "状态"), true, statuses),
      mkField("tag", "choice", t("Tag", "标签"), true, biList(l, tagStr)),
      mkField("content", "text", t("Content", "正文内容")),
      mkField("annotation", "text", t("Annotation", "批注草稿"), false),
    ],
    metrics: [
      mkMetric("sections", t("Sections", "章节数"), "count"),
      mkMetric("pinned", statuses[2], "count", null, "status", statuses[2]),
      mkMetric("review", statuses[1], "count", null, "status", statuses[1]),
    ],
    chart: { metric: "sections", group: "tag", style: "bars" },
    limit: null,
    progress: null,
  };
}

function buildChart(preset: ArchetypePreset, l: Language): Spec {
  const t = pickLang(l);
  const statuses = biList(l, "On Track:达标|Watch:关注|Alert:预警");
  const table: Partial<Record<ArchetypePreset, [string, string]>> = {
    kpi: [
      "KPI Dashboard:KPI 指标对比|Metric:指标名称",
      "Growth:增长|Revenue:营收|Retention:留存|Efficiency:效率",
    ],
    trend: [
      "Trend Chart:趋势分析图表|Series:指标项",
      "Traffic:流量|Conversion:转化|Active:活跃|Latency:耗时",
    ],
    revenue: [
      "Revenue Metrics:营收指标视图|Item:收入项",
      "Direct:直客|Partner:渠道|Renewal:续费|Services:服务",
    ],
    metrics: [
      "Metrics Compare:数据指标看板|Metric:指标项",
      "Core:核心|Quality:质量|Speed:速度|Cost:成本",
    ],
  };
  const [headStr, catStr] = table[preset] ?? [
    "Chart Insights:指标对比与趋势图|Metric:指标项",
    "Growth:增长|Revenue:营收|Retention:留存|Efficiency:效率",
  ];
  const [title, labelText] = biList(l, headStr);
  return {
    title,
    layout: "cards",
    month: null,
    filters: ["category", "status"],
    fields: [
      mkField("label", "text", labelText),
      mkField("category", "choice", t("Category", "维度"), true, biList(l, catStr)),
      mkField("period", "text", t("Period", "周期")),
      mkField("value", "number", t("Value", "数值")),
      mkField("target", "number", t("Target", "目标值"), false),
      mkField("status", "choice", t("Status", "状态"), true, statuses),
      mkField("notes", "text", t("Insight", "指标说明"), false),
    ],
    metrics: [
      mkMetric("points", t("Data Points", "数据点数"), "count"),
      mkMetric("totalValue", t("Total", "合计"), "sum", "value"),
      mkMetric("avgValue", t("Average", "均值"), "average", "value"),
      mkMetric("alerts", statuses[2], "count", null, "status", statuses[2]),
    ],
    chart: { metric: "totalValue", group: "category", style: "columns" },
    limit: null,
    progress: null,
  };
}

function defineArchetype(
  id: ArchetypeId,
  presets: readonly ArchetypePreset[],
  defaultLayout: "cards" | "table",
  supportsCeiling: boolean,
  interaction: ArchetypeInteraction,
  build: (preset: ArchetypePreset, targetLang: Language) => Spec,
): ArchetypeMeta {
  return Object.freeze({
    id,
    version: archetypeProtocolVersion,
    presets,
    defaultPreset: presets[0],
    defaultLayout,
    supportsCeiling,
    slots: Object.freeze(studioNodes(build(presets[0], "en"))),
    interaction: Object.freeze(interaction),
    build,
  });
}

export const archetypeCatalog: Readonly<Record<ArchetypeId, ArchetypeMeta>> =
  Object.freeze({
    progress: defineArchetype(
      "progress",
      ["reading", "course", "project"],
      "cards",
      false,
      { mode: "standard" },
      buildProgress,
    ),
    budget: defineArchetype(
      "budget",
      ["home", "travel", "event"],
      "table",
      true,
      { mode: "standard" },
      buildBudget,
    ),
    inbox: defineArchetype(
      "inbox",
      ["general", "mail", "github", "support", "messages"],
      "cards",
      false,
      { mode: "inbox", statusField: "status", detailField: "summary" },
      buildInbox,
    ),
    board: defineArchetype(
      "board",
      ["general", "issues", "project", "research"],
      "cards",
      false,
      { mode: "board", statusField: "status" },
      buildBoard,
    ),
    explore: defineArchetype(
      "explore",
      ["general", "products", "oss", "hotels"],
      "cards",
      true,
      {
        mode: "explore",
        statusField: "status",
        quickSortFields: ["price", "score"],
      },
      buildExplore,
    ),
    schedule: defineArchetype(
      "schedule",
      ["general", "daily", "weekly", "meeting", "sprint"],
      "cards",
      false,
      {
        mode: "schedule",
        statusField: "status",
        dateField: "date",
        timeField: "time",
      },
      buildSchedule,
    ),
    doc: defineArchetype(
      "doc",
      ["general", "markdown", "spec", "notes", "brief"],
      "cards",
      false,
      {
        mode: "doc",
        statusField: "status",
        bodyField: "content",
      },
      buildDoc,
    ),
    chart: defineArchetype(
      "chart",
      ["general", "kpi", "trend", "revenue", "metrics"],
      "cards",
      true,
      {
        mode: "chart",
        valueField: "value",
        groupField: "category",
        seriesField: "period",
      },
      buildChart,
    ),
  });

export const archetypeManifest = Object.freeze(
  archetypeIds.map((id) => {
    const a = archetypeCatalog[id];
    return [a.id, a.version, a.defaultLayout, a.slots, a.presets] as const;
  }),
);

export function archetypeBlueprint(key: ArchetypeId): ArchetypeRecipe {
  const meta = archetypeCatalog[key];
  return archetypeRecipeSchema.parse({
    revision: meta.version,
    family: meta.id,
    nodes: [...meta.slots],
    actions: "studio",
  });
}

export function makeArchetypeSelection(input: {
  id: ArchetypeId;
  version?: typeof archetypeProtocolVersion;
  title?: string | null;
  params?: Partial<ArchetypeParams>;
  delta?: PatchOp[];
}): ArchetypeSelection {
  return archetypeSelection.parse({
    id: input.id,
    version: input.version ?? archetypeProtocolVersion,
    title: input.title ?? null,
    params: {
      preset: input.params?.preset ?? null,
      layout: input.params?.layout ?? null,
      chart: input.params?.chart ?? null,
      ceiling: input.params?.ceiling ?? null,
      density: input.params?.density ?? null,
      fieldLabels: input.params?.fieldLabels ?? [],
    },
    delta: input.delta ?? [],
  });
}

export type CompiledView = {
  layout?: "cards" | "table";
  density?: "compact" | "comfortable";
  order?: Mini["order"];
  filter: Record<string, string>;
  search: string;
  month: string;
  limit?: string;
  hidden?: string[];
};
export type CompiledArchetype = {
  id: ArchetypeId;
  version: typeof archetypeProtocolVersion;
  spec: Spec;
  nodes: Block[];
  view: CompiledView;
  explicitLayout?: "cards" | "table";
  explicitDensity?: "compact" | "comfortable";
};

export class ArchetypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchetypeError";
  }
}

const EPHEMERAL_ID = "00000000-0000-4000-8000-000000000001";

export function compileArchetype(
  raw: unknown,
  targetLang: Language = lang,
  recipe?: ArchetypeRecipe,
): CompiledArchetype {
  const parsed = archetypeSelection.safeParse(raw);
  if (!parsed.success) throw new ArchetypeError("Invalid archetype selection");
  const sel = parsed.data;
  const meta = Object.hasOwn(archetypeCatalog, sel.id)
    ? archetypeCatalog[sel.id]
    : undefined;
  if (!meta || sel.version !== meta.version)
    throw new ArchetypeError("Unsupported archetype or version");
  if (recipe) {
    const shape = archetypeRecipeSchema.safeParse(recipe);
    if (!shape.success || shape.data.family !== sel.id)
      throw new ArchetypeError("Incompatible archetype recipe");
    if (JSON.stringify(shape.data.nodes) !== JSON.stringify(meta.slots))
      throw new ArchetypeError("Invalid archetype recipe");
  }
  const preset = sel.params.preset ?? meta.defaultPreset;
  if (!meta.presets.includes(preset))
    throw new ArchetypeError("Incompatible archetype preset");
  if (sel.params.ceiling !== null && !meta.supportsCeiling)
    throw new ArchetypeError("Archetype does not support a budget ceiling");

  const baseSpec = structuredClone(meta.build(preset, targetLang));
  if (JSON.stringify(studioNodes(baseSpec)) !== JSON.stringify(meta.slots))
    throw new ArchetypeError("Corrupt archetype slot manifest");
  if (sel.title !== null) baseSpec.title = sel.title;
  if (sel.params.fieldLabels.length) {
    const seen = new Set<string>();
    for (const override of sel.params.fieldLabels) {
      if (seen.has(override.field))
        throw new ArchetypeError("Duplicate field label override");
      seen.add(override.field);
      const target = baseSpec.fields.find((f) => f.id === override.field);
      if (!target) throw new ArchetypeError("Unknown field in fieldLabels");
      target.label = override.label;
    }
    const lowered = baseSpec.fields.map((f) => f.label.toLowerCase());
    if (new Set(lowered).size !== lowered.length)
      throw new ArchetypeError("Duplicate field labels after override");
  }
  if (sel.params.layout !== null) baseSpec.layout = sel.params.layout;
  if (sel.params.chart === false) baseSpec.chart = null;
  if (sel.params.ceiling !== null) {
    if (!baseSpec.limit) {
      if (sel.id === "explore") {
        baseSpec.limit = {
          metric: "avgPrice",
          label: targetLang === "zh" ? "目标预算" : "Target Budget",
          initial: sel.params.ceiling,
        };
      } else if (sel.id === "chart") {
        baseSpec.limit = {
          metric: "totalValue",
          label: targetLang === "zh" ? "目标总量" : "Target Goal",
          initial: sel.params.ceiling,
        };
      } else {
        throw new ArchetypeError("Invalid ceiling target");
      }
    } else {
      baseSpec.limit.initial = sel.params.ceiling;
    }
  }

  const checkedBase = studioDefinition.safeParse(baseSpec);
  if (!checkedBase.success) throw new ArchetypeError("Invalid compiled archetype spec");

  const draft: Mini & { hidden?: string[] } = {
    kind: "mini",
    id: EPHEMERAL_ID,
    title: checkedBase.data.title,
    input: "",
    note: "",
    source: "archetype",
    archetype: { id: sel.id, version: sel.version },
    surface: compile(EPHEMERAL_ID, checkedBase.data),
    rows: [],
    month: "",
    filter: {},
    search: "",
    limit: String(checkedBase.data.limit?.initial ?? 0),
  };

  if (sel.delta.length) {
    try {
      applyPatchOps(draft, sel.delta, {
        allowNoop: true,
        recordHistory: false,
        source: "archetype",
      });
    } catch (e) {
      throw new ArchetypeError(
        e instanceof Error ? e.message : "Invalid archetype delta",
      );
    }
  }

  const finalSpec = studioDefinition.parse(tree(draft).spec);
  const deltaLayout = [...sel.delta]
    .reverse()
    .find((op): op is Extract<PatchOp, { op: "layout" }> => op.op === "layout")?.value;
  const explicitLayout = deltaLayout ?? sel.params.layout ?? undefined;
  const explicitDensity = sel.params.density ?? undefined;
  const initialLimit = String(finalSpec.limit?.initial ?? 0);

  return {
    id: sel.id,
    version: sel.version,
    spec: finalSpec,
    nodes: studioNodes(finalSpec),
    view: {
      layout: explicitLayout,
      density: explicitDensity,
      order: draft.order,
      filter: { ...draft.filter },
      search: draft.search,
      month: draft.month,
      limit: draft.limit !== initialLimit ? draft.limit : undefined,
      hidden: draft.hidden?.slice(),
    },
    explicitLayout,
    explicitDensity,
  };
}

export function tryCompileArchetype(
  raw: unknown,
  targetLang: Language = lang,
  recipe?: ArchetypeRecipe,
) {
  try {
    return {
      ok: true as const,
      compiled: compileArchetype(raw, targetLang, recipe),
    };
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : "Invalid archetype",
    };
  }
}

export function resolveArchetypeWithFallback(
  raw: unknown,
  fallbackSpec?: Spec,
  targetLang: Language = lang,
) {
  const attempt = tryCompileArchetype(raw, targetLang);
  if (attempt.ok) return { source: "archetype" as const, compiled: attempt.compiled };
  if (fallbackSpec) {
    const checked = studioDefinition.parse(fallbackSpec);
    studioNodes(checked);
    return {
      source: "fallback" as const,
      spec: checked,
      reason: attempt.error,
    };
  }
  throw new ArchetypeError(attempt.error);
}

export const archetypeIntent = z
  .strictObject({
    action: z.literal("archetype"),
    archetype: archetypeSelection,
  })
  .refine(
    (v) =>
      tryCompileArchetype(v.archetype, "en").ok ||
      tryCompileArchetype(v.archetype, "zh").ok,
    {
      message: "Invalid archetype or delta",
    },
  );
export type ArchetypeIntent = z.infer<typeof archetypeIntent>;

export function measureArchetypeSavings(
  selection: ArchetypeSelection,
  targetLang: Language = lang,
) {
  const compiled = compileArchetype(selection, targetLang);
  const enc = new TextEncoder();
  const archetypeBytes = enc.encode(
    JSON.stringify({ action: "archetype", archetype: selection }),
  ).length;
  const designBytes = enc.encode(
    JSON.stringify({ action: "design", spec: compiled.spec }),
  ).length;
  const savedBytes = designBytes - archetypeBytes;
  const archetypeEstTokens = Math.ceil(archetypeBytes / 4);
  const designEstTokens = Math.ceil(designBytes / 4);
  return {
    archetypeBytes,
    designBytes,
    savedBytes,
    byteReductionPct: Number(((savedBytes / designBytes) * 100).toFixed(1)),
    archetypeEstTokens,
    designEstTokens,
    tokenReductionPct: Number(
      (((designEstTokens - archetypeEstTokens) / designEstTokens) * 100).toFixed(1),
    ),
  };
}

function parseAliasTable(spec: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of spec.split(";")) {
    const [id, names] = row.split(":");
    for (const n of names.split("|")) out[n] = id;
  }
  return out;
}

const fieldAliases: Record<ClassicArchetypeId, Record<string, string>> = {
  inbox: parseAliasTable(
    "subject:subject|notification|ticket|topic|主题|通知|工单;sender:sender|repo|repository|customer|channel|来源|发件人|仓库|客户;status:status|状态;category:category|分类;priority:priority|优先级;received:date|received|日期;summary:summary|摘要",
  ),
  board: parseAliasTable(
    "title:title|issue|task|experiment|标题|问题|任务|实验项;status:status|状态;priority:priority|优先级;owner:owner|assignee|负责人;due:due|due date|截止日期;points:points|工时点;notes:notes|备注",
  ),
  explore: parseAliasTable(
    "name:name|option|product|project|hotel|方案|方案名称|商品|商品名|项目|项目名|酒店|酒店名;category:category|分类;status:status|decision|状态|筛选状态;price:price|cost|nightly|价格|成本|房价;score:score|rating|评分;notes:notes|highlights|亮点|备注",
  ),
  schedule: parseAliasTable(
    "title:title|event|meeting|session|日程|标题|会议|事项;date:date|day|日期;time:time|slot|time slot|时间|时间段;status:status|状态;category:category|分类;attendees:attendees|people|参与人|参会人;notes:notes|agenda|议程|备注",
  ),
  doc: parseAliasTable(
    "heading:heading|section|topic|title|章节|标题|主题;level:level|层级;status:status|状态;tag:tag|category|标签|分类;content:content|body|text|正文|内容;annotation:annotation|note|comment|批注|批注草稿|笔记",
  ),
  chart: parseAliasTable(
    "label:label|metric|item|series|指标|指标项|名称;category:category|dimension|维度|分类;period:period|date|month|week|周期|时间;value:value|amount|数值|指标值;target:target|goal|目标|目标值;status:status|状态;notes:notes|insight|说明|洞察",
  ),
};

const fieldTypeMap = parseAliasTable(
  "text:text|文本|文字;number:number|numeric|数值|数字;integer:integer|整数;percent:percent|百分比;money:money|金额;date:date|日期",
) as Record<string, "text" | "number" | "integer" | "percent" | "money" | "date">;

const CLASSIC_HEAD_PATTERNS: readonly [RegExp, ClassicArchetypeId, ArchetypePreset][] = [
  [
    /^(?:github (?:notification|notifications) (?:inbox|triage)(?: app| tool)?|github\s*通知(?:收件箱|分诊)(?:应用|工具)?)$/i,
    "inbox",
    "github",
  ],
  [
    /^(?:(?:email|mail) (?:triage|inbox)(?: app| tool)?|(?:邮件|邮箱)(?:分诊|处理)?(?:收件箱|工具|应用))$/i,
    "inbox",
    "mail",
  ],
  [
    /^(?:(?:customer )?support (?:ticket )?(?:inbox|queue|triage)(?: app| tool)?|客服工单(?:收件箱|处理|分诊)?(?:应用|工具)?)$/i,
    "inbox",
    "support",
  ],
  [
    /^(?:message(?:s)? (?:digest|inbox)(?: app| tool)?|消息汇总(?:收件箱|工具|应用)?)$/i,
    "inbox",
    "messages",
  ],
  [
    /^(?:(?:notification|notifications)? ?inbox(?: triage)?(?: app| tool)?|(?:通知)?收件箱(?:处理|分诊)?(?:应用|工具)?)$/i,
    "inbox",
    "general",
  ],
  [
    /^(?:(?:github )?issue(?:s)? (?:tracker|board|tracking)(?: board| app| tool)?|issue\s*(?:追踪|管理|看板)(?:看板|应用|工具)?)$/i,
    "board",
    "issues",
  ],
  [
    /^(?:paper repro(?:duction)? (?:board|tracker)(?: app| tool)?|论文复现(?:看板|追踪|管理)(?:应用|工具)?)$/i,
    "board",
    "research",
  ],
  [
    /^(?:project (?:kanban |issue )?board(?: app| tool)?|项目看板(?:应用|工具)?)$/i,
    "board",
    "project",
  ],
  [
    /^(?:(?:task|todo|kanban) board(?: app| tool)?|(?:任务|待办)看板(?:应用|工具)?)$/i,
    "board",
    "general",
  ],
  [
    /^(?:(?:product|price) compar(?:e|ison)(?: app| tool| board| grid)?|商品比价(?:工具|应用|看板)?)$/i,
    "explore",
    "products",
  ],
  [
    /^(?:(?:open[- ]source|oss)(?: project)? (?:compar(?:e|ison)|explorer|selector|filter)(?: app| tool| board)?|开源项目(?:筛选|对比|比价|评估)(?:工具|应用|看板)?)$/i,
    "explore",
    "oss",
  ],
  [
    /^(?:hotel (?:compar(?:e|ison)|explorer|finder)(?: app| tool)?|酒店(?:对比|比价|筛选|评估)(?:工具|应用)?)$/i,
    "explore",
    "hotels",
  ],
  [
    /^(?:(?:option|plan|solution) (?:compar(?:e|ison)|evaluator|explorer)(?: app| tool)?|(?:方案|选型)(?:对比|评估|筛选|比价)(?:工具|应用)?)$/i,
    "explore",
    "general",
  ],
  [
    /^(?:daily (?:schedule(?: timeline| agenda)?|timeline|agenda)(?: view| app| board| tool)?|每日(?:日程|时间线|时间轴)(?:时间线|时间轴)?(?:视图|应用|看板|工具)?)$/i,
    "schedule",
    "daily",
  ],
  [
    /^(?:weekly (?:schedule(?: timeline| agenda)?|timeline|agenda)(?: view| app| board| tool)?|(?:每周|周)(?:日程|时间线|时间轴)(?:时间线|时间轴)?(?:视图|应用|看板|工具)?)$/i,
    "schedule",
    "weekly",
  ],
  [
    /^(?:meeting (?:schedule(?: timeline| agenda)?|timeline|agenda)(?: view| app| board| tool)?|会议(?:日程|时间线|议程)(?:视图|应用|表|工具)?)$/i,
    "schedule",
    "meeting",
  ],
  [
    /^(?:sprint (?:schedule(?: timeline)?|timeline)(?: view| app| board| tool)?|迭代(?:排期|日程|时间线)(?:视图|应用|表|工具)?)$/i,
    "schedule",
    "sprint",
  ],
  [
    /^(?:(?:schedule|agenda) (?:timeline|view|app|board|planner)|日程(?:时间线|时间轴|视图|管理)(?:应用|视图|工具)?|时间线(?:日程|视图)(?:应用|工具)?)$/i,
    "schedule",
    "general",
  ],
  [
    /^(?:markdown (?:doc(?:ument)?(?: reader| viewer| review)?|reader|viewer)(?: view| app| tool)?|markdown\s*(?:文档|阅读|批注)(?:阅读|批注)?(?:视图|应用|器|工具)?)$/i,
    "doc",
    "markdown",
  ],
  [
    /^(?:spec (?:doc(?:ument)?(?: review| reader)?|review|reader)(?: view| app| tool)?|(?:设计|规格)文档(?:审阅|阅读|批注)(?:视图|应用|工具)?)$/i,
    "doc",
    "spec",
  ],
  [
    /^(?:reading notes(?: doc| reader| view| app| tool)?|长文(?:阅读|批注|笔记)(?:视图|应用|工具)?)$/i,
    "doc",
    "notes",
  ],
  [
    /^(?:doc(?:ument)? (?:reader|viewer|review|notes|workspace)(?: view| app| tool)?|(?:长)?文档(?:阅读|批注|导览|导出)(?:与批注)?(?:视图|应用|工具)?)$/i,
    "doc",
    "general",
  ],
  [
    /^(?:kpi (?:chart(?: dashboard| view)?|dashboard|metrics(?: chart| dashboard)?|compare)(?: view| app| tool)?|kpi\s*(?:指标|对比|图表|看板)(?:对比|图表|看板)?(?:视图|应用|工具)?)$/i,
    "chart",
    "kpi",
  ],
  [
    /^(?:trend (?:chart(?: dashboard| view)?|dashboard|analytics|view)(?: app| tool)?|趋势(?:分析)?(?:图表|视图|看板)(?:应用|工具)?)$/i,
    "chart",
    "trend",
  ],
  [
    /^(?:revenue (?:chart(?: dashboard| view)?|metrics(?: chart| dashboard)?|dashboard)(?: view| app| tool)?|营收(?:指标|图表|趋势)(?:视图|应用|看板|工具)?)$/i,
    "chart",
    "revenue",
  ],
  [
    /^(?:(?:metrics?|data|svg) (?:chart(?: dashboard| view)?|compare|trend)(?: view| dashboard| app| tool)?|(?:指标|数据)(?:对比|趋势)(?:与趋势)?(?:图表|视图|看板){1,2}(?:应用|工具)?|图表(?:对比|趋势)?(?:视图|看板)(?:应用|工具)?)$/i,
    "chart",
    "general",
  ],
];

function matchClassicHead(head: string) {
  const s = head.trim();
  const hit = CLASSIC_HEAD_PATTERNS.find(([re]) => re.test(s));
  return hit ? { id: hit[1], preset: hit[2] } : undefined;
}

export function parseClassicArchetype(
  raw: string,
  targetLang: Language = lang,
):
  | {
      selection: ArchetypeSelection;
      open: boolean;
      fresh: boolean;
      explicitLayout?: "cards" | "table";
    }
  | undefined {
  if (!raw || raw.length > 280 || CONTROL_MARKUP_RE.test(raw)) return;
  let text = raw
    .trim()
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .replace(/[.!。！]$/, "")
    .replace(/^(?:please |请|帮我|给我)+/i, "");
  const fresh =
    /^(?:(?:create|build|make|start) )?(?:a new |another |a separate |new |an independent )|^(?:再|另|独立|新建|全新)|^(?:创建|做|制作)(?:一个|一份|个)(?:新|独立)/i.test(
      text,
    );
  const open = /^(?:open |show |launch |reopen |打开|启动|查看)/i.test(text);
  if (
    /^(?:add |delete |remove |modify |edit |update |switch |change |send |confirm |schedule |mark |move |cancel |添加|修改|改成|删除|确认|取消|完成|勾选|发送|移动|切换)/i.test(
      text,
    )
  )
    return;

  text = text
    .replace(
      /^(?:(?:create|build|make|start|open|show|launch|reopen) )?(?:a new |another |a separate |new |an independent |an? |the |my )?/i,
      "",
    )
    .replace(
      /^(?:再|另|另外|独立)?(?:新建|创建|制作|做|打开|启动|查看)?(?:一个|一份|个)?(?:全新|新|独立)?的?/,
      "",
    )
    .trim();

  const rawClauses = text
    .split(/\s*[,，;；]\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!rawClauses.length) return;
  let [headText, ...clauses] = rawClauses;
  const inlineSplit =
    headText.match(
      /^(.+?)\s+(?=(?:with |without |in |as |using |and |add |hide |show |sort |budget |limit ))(.+)$/i,
    ) ??
    headText.match(
      /^(.+?)(?=(?:不带|隐藏|显示|加一个|增加|新增|按|用|带|上限|预算))(.+)$/,
    );
  if (inlineSplit && matchClassicHead(inlineSplit[1])) {
    headText = inlineSplit[1].trim();
    clauses.unshift(inlineSplit[2].trim());
  }

  const head = matchClassicHead(headText);
  if (!head) return;
  const meta = archetypeCatalog[head.id];
  const baseSpec = meta.build(head.preset, targetLang);
  const aliases = fieldAliases[head.id];
  const params: Partial<ArchetypeParams> = { preset: head.preset };
  const delta: PatchOp[] = [];
  let titleOverride: string | null = null;
  let extraCounter = baseSpec.fields.length;

  const unquote = (s: string) => s.trim().replace(/^["'「“]|["'」”]$/g, "");
  const resolveField = (name: string) => {
    const clean = unquote(name).toLowerCase();
    return Object.hasOwn(aliases, clean)
      ? aliases[clean]
      : baseSpec.fields.find(
          (f) => f.label.toLowerCase() === clean || f.id.toLowerCase() === clean,
        )?.id;
  };

  for (const rawClause of clauses.flatMap((c) =>
    c
      .split(/\s+(?:and(?: then)?)\s+|\s*(?:并且|然后)\s*/i)
      .map((x) => x.trim())
      .filter(Boolean),
  )) {
    const clause = rawClause
      .replace(/^(?:with |using |in |as |show (?:as |in )?|display (?:as |in )?)/i, "")
      .trim();
    if (!clause) continue;

    const layoutM =
      clause.match(
        /^(?:a )?(?:(compact|comfortable|spacious) )?(cards?|table|board)(?: layout| view)?$/i,
      ) ??
      clause.match(
        /^(?:按|用|以|切换(?:为|到)?|显示为?)?(紧凑|舒展|宽松)?(?:的)?(表格|卡片|看板)(?:布局|视图|展示|显示)?$/,
      );
    if (layoutM) {
      const nextLayout = /table|表格/i.test(layoutM[2]) ? "table" : "cards";
      if (params.layout && params.layout !== nextLayout) return;
      params.layout = nextLayout;
      if (layoutM[1]) {
        const nextDensity = /compact|紧凑/i.test(layoutM[1]) ? "compact" : "comfortable";
        if (params.density && params.density !== nextDensity) return;
        params.density = nextDensity;
      }
      continue;
    }

    if (
      /^(?:compact|comfortable|spacious)(?: density| view)?$/i.test(clause) ||
      /^(?:按|用)?(紧凑|舒展|宽松)(?:密度|模式|视图|展示)?$/.test(clause)
    ) {
      const nextDensity = /compact|紧凑/i.test(clause) ? "compact" : "comfortable";
      if (params.density && params.density !== nextDensity) return;
      params.density = nextDensity;
      continue;
    }

    if (
      /^(?:without a chart|no chart|hide(?: the)? chart|不带图表|隐藏图表)$/i.test(clause)
    ) {
      if (params.chart !== undefined) return;
      params.chart = false;
      continue;
    }
    if (/^(?:a )?chart$/i.test(clause) || /^(?:带|显示)?图表$/.test(clause)) {
      if (params.chart !== undefined) return;
      params.chart = true;
      continue;
    }

    let m = clause.match(
      /^(?:hide|隐藏)\s*(?:the )?(metrics|summary|limit|budget|统计|指标|预算)$/i,
    );
    if (m) {
      delta.push({
        op: "show",
        block: /metrics|summary|统计|指标/i.test(m[1]) ? "metrics" : "limit",
        visible: false,
      });
      continue;
    }

    m =
      clause.match(/^(?:(?:a )?(?:budget|limit|cap|ceiling)(?: of)?\s*)(\d{1,9})$/i) ??
      clause.match(/^(?:预算|上限|限额)(?:为|是)?\s*(\d{1,9})\s*元?$/);
    if (m) {
      const amount = Number(m[1]);
      if (!meta.supportsCeiling || !amount || params.ceiling !== undefined) return;
      params.ceiling = amount;
      continue;
    }

    m =
      clause.match(/^(?:add )?(?:a )?(.+?) filter$/i) ??
      clause.match(/^(?:加|添加|增加|新增)(?:一个|个)?(.+?)(?:筛选|过滤)(?:器|条)?$/) ??
      clause.match(/^按(.+?)筛选$/);
    if (m) {
      const fid = resolveField(m[1]);
      if (!fid || baseSpec.fields.find((f) => f.id === fid)?.type !== "choice") return;
      if (
        !baseSpec.filters.includes(fid) &&
        !delta.some((d) => d.op === "addFilter" && d.field === fid)
      )
        delta.push({ op: "addFilter", field: fid });
      continue;
    }

    m =
      clause.match(
        /^add (?:an? )?(?:(?:optional )?(text|number|integer|numeric|percent|money|date) )?(?:field|column)(?: named| called)?\s*:?\s*(.+)$/i,
      ) ??
      clause.match(
        /^add (?:an? )?(?:(?:optional )?(text|number|integer|numeric|percent|money|date) )?(.+?) (?:field|column)$/i,
      ) ??
      clause.match(
        /^(?:加|添加|增加|新增|追加)(?:一个|一列|个)?(?:可选的?)?(文本|文字|数值|数字|整数|金额|日期|百分比)?(?:字段|列)(?:名为|叫)?\s*[：:]?\s*(.+)$/,
      ) ??
      clause.match(
        /^(?:加|添加|增加|新增|追加)(?:一个|一列|个)?(?:可选的?)?(文本|文字|数值|数字|整数|金额|日期|百分比)?(.+?)(?:字段|列)$/,
      );
    if (m) {
      const rawName = unquote(m[2]);
      if (
        !labelSchema.safeParse(rawName).success ||
        /\b(?:and|then|email|send|delete|with)\b|并且|发送|删除/.test(
          rawName.toLowerCase(),
        )
      )
        return;
      delta.push({
        op: "addField",
        field: {
          id: "extra" + extraCounter++,
          label: rawName,
          type: (m[1] && fieldTypeMap[m[1].toLowerCase()]) || "text",
          options: [],
        },
      });
      continue;
    }

    m =
      clause.match(/^hide (?:the )?(.+?)(?: field| column)?$/i) ??
      clause.match(/^隐藏(.+?)(?:字段|列)?$/);
    if (m) {
      const fid = resolveField(m[1]);
      if (!fid) return;
      delta.push({ op: "showField", field: fid, visible: false });
      continue;
    }

    m =
      clause.match(/^sort(?: by)? (.+?)(?: (asc|ascending|desc|descending))?$/i) ??
      clause.match(/^按(.+?)(升序|降序|从低到高|从高到低)(?:排序|排列)?$/);
    if (m) {
      const fid = resolveField(m[1]);
      if (!fid) return;
      delta.push({
        op: "sort",
        field: fid,
        direction: /desc|降序|从高到低/i.test(m[2] ?? "asc") ? "desc" : "asc",
      });
      continue;
    }

    m =
      clause.match(/^(?:titled|named|called)\s+(.+)$/i) ??
      clause.match(/^(?:标题为|命名为|名为)\s*[：:]?\s*(.+)$/);
    if (m) {
      const clean = unquote(m[1]);
      if (!labelSchema.safeParse(clean).success) return;
      titleOverride = clean;
      continue;
    }
    return;
  }

  if (delta.length > 8) return;
  try {
    const selection = makeArchetypeSelection({
      id: head.id,
      title: titleOverride,
      params,
      delta,
    });
    return {
      selection,
      open,
      fresh,
      explicitLayout: compileArchetype(selection, targetLang).explicitLayout,
    };
  } catch {
    return;
  }
}
