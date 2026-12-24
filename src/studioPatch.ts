import { z } from "zod/v4";
import { english } from "./catalog.ts";
import { local } from "./i18n.ts";
import {
  compile,
  definition,
  rollback,
  tree,
  validAmount,
  type Field,
  type Mini,
  type Spec,
} from "./studio.ts";
import { patchOp as baseOperation, type PatchOp as BaseOp } from "./ui/protocol.ts";
import {
  applyNavigationPatchOp,
  assertSafeNavigationPayload,
  defaultNavigationForArchetype,
  normalizeStudioNavigationPatchOp,
  parseNavigationConfig,
  studioNavigationPatchOpSchema,
  type NavigationConfig,
  type StudioNavigationPatchOp,
} from "./ui/navigation.ts";

const operation = z.union([baseOperation, studioNavigationPatchOpSchema]);
type Op = BaseOp | StudioNavigationPatchOp;

export const patchIntent = z.strictObject({
  action: z.literal("patch"),
  ops: z.array(operation).min(1).max(8),
});
export type PatchIntent = z.infer<typeof patchIntent>;
export const patchPrompt =
  "With app present use patch only for requested changes (1-8 ordered operations) or clarify if unsafe/ambiguous. Reference exact field/metric IDs and choice values. New fields are optional, options [] except choice. No data, code, deletion or full redesign. Filter null clears one choice. Budget adjusts an existing limit. Without app never use patch.";

function invalid(): never {
  throw Error(
    local(
      "Invalid change. Check field names, options and limits. Nothing was changed.",
      "调整无效，请检查字段、选项和上限。未应用任何更改。",
    ),
  );
}
function stale(): never {
  throw Error(
    local("This app changed. Review it and try again.", "应用已变化，请核对后重试。"),
  );
}

type View = Pick<
  Mini,
  "layout" | "order" | "filter" | "search" | "month" | "limit" | "navigation"
> & { hidden?: string[] };
type History = {
  before: View;
  after: View;
  summary: string;
  taskId: string;
  revision: string;
};
type Editable = Mini & {
  hidden?: string[];
  patchRevision?: string;
  previous?: { patch?: History };
};

function view(t: Editable): View {
  const { layout, order, filter, search, month, limit, hidden, navigation } = t;
  return {
    layout,
    order,
    filter: { ...filter },
    search,
    month,
    limit,
    hidden: hidden?.slice(),
    navigation: navigation ? structuredClone(navigation) : undefined,
  };
}
export const patchGuard = (t: Editable): string =>
  JSON.stringify([t.id, t.patchRevision, t.surface, view(t)]);
export const patchSummary = (t: Editable): string => t.previous?.patch?.summary ?? "";
export const isHidden = (t: Editable, key: string): boolean =>
  t.hidden?.includes(key) ?? false;
export const visibleFields = (t: Editable, s: Spec) =>
  s.fields.filter((f) => !isHidden(t, "field:" + f.id));

const orders = { newest: "最新录入", oldest: "最早录入", first: "首列升序" } as const;
const captions = {
  get metrics() {
    return local("Metrics", "统计");
  },
  get chart() {
    return local("Chart", "图表");
  },
  get limit() {
    return local("Budget", "预算");
  },
};

function edit(t: Editable, s: Spec, op: Op): string {
  const find = (k: string) => s.fields.find((f) => f.id === k) ?? invalid();
  switch (op.op) {
    case "layout":
      s.layout = op.value;
      delete t.layout;
      return op.value === "cards" ? local("Cards", "卡片") : local("Table", "表格");
    case "order":
      t.order = orders[op.value];
      return local(
        {
          newest: "Newest first",
          oldest: "Oldest first",
          first: "First column ascending",
        }[op.value],
        t.order,
      );
    case "sort":
      t.order = `${op.direction}:${op.field}`;
      return find(op.field).label + (op.direction === "asc" ? " ↑" : " ↓");
    case "filter": {
      const f = find(op.field);
      if (f.type !== "choice" || (op.value !== null && !f.options.includes(op.value)))
        invalid();
      if (!s.filters.includes(f.id)) {
        if (op.value === null) invalid();
        s.filters.push(f.id);
      }
      if (op.value === null) delete t.filter[f.id];
      else t.filter[f.id] = op.value;
      return f.label + " → " + (op.value ?? local("All", "全部"));
    }
    case "clearFilters":
      t.filter = {};
      t.search = "";
      return local("Cleared filters", "清空筛选");
    case "search":
      t.search = op.value;
      return op.value
        ? local("Updated search", "更新搜索")
        : local("Cleared search", "清空搜索");
    case "month":
      if (!s.month) invalid();
      t.month = op.value ?? "";
      return op.value ?? local("All months", "全部月份");
    case "addFilter":
      s.filters.push(op.field);
      return local("Filter", "筛选") + " + " + find(op.field).label;
    case "addField":
      if (t.rows.some((r) => Object.hasOwn(r.values, op.field.id))) invalid();
      s.fields.push({ ...op.field, required: false });
      return local("Field", "字段") + " + " + op.field.label;
    case "renameField": {
      const f = find(op.field);
      const before = f.label;
      f.label = op.label;
      return before + " → " + f.label;
    }
    case "addOption": {
      const f = find(op.field);
      if (f.type !== "choice") invalid();
      f.options.push(op.value);
      return f.label + " + " + op.value;
    }
    case "title": {
      const before = s.title;
      s.title = op.value;
      return before + " → " + s.title;
    }
    case "addMetric":
      s.metrics.push(op.metric);
      return local("Metric", "统计") + " + " + op.metric.label;
    case "chart":
      s.chart = op.chart;
      return captions.chart + " → " + find(op.chart.group).label;
    case "budget":
      if (!s.limit) invalid();
      t.limit = String(op.value);
      return s.limit.label + " → " + t.limit;
    case "show":
    case "showField": {
      if (op.op === "show" && !s[op.block]) invalid();
      const k = op.op === "show" ? op.block : "field:" + op.field;
      const name = op.op === "show" ? captions[op.block] : find(op.field).label;
      const hidden = new Set(t.hidden);
      if (op.visible) hidden.delete(k);
      else hidden.add(k);
      t.hidden = [...hidden];
      if (!t.hidden.length) delete t.hidden;
      return (op.visible ? local("Show ", "显示") : local("Hide ", "隐藏")) + name;
    }
    case "upsertView":
    case "upsertOverlay":
    case "setViewAction": {
      assertSafeNavigationPayload(op, "StudioPatchOp");
      const currentNav: NavigationConfig = t.navigation
        ? parseNavigationConfig(t.navigation)
        : defaultNavigationForArchetype(t.archetype?.id, s);
      t.navigation = applyNavigationPatchOp(
        currentNav,
        normalizeStudioNavigationPatchOp(op),
      );
      return op.op === "upsertView"
        ? local("View", "子视图") + " · " + op.view.title
        : op.op === "upsertOverlay"
          ? local("Overlay", "弹窗") + " · " + op.overlay.title
          : local("Action", "动作") + " · " + op.trigger.label;
    }
  }
}

const localGuards = new WeakMap<PatchIntent, string>();

export function applyPatchOps(
  t: Editable,
  ops: readonly Op[],
  options: { allowNoop?: boolean; recordHistory?: boolean; source?: string } = {},
): string {
  const before = tree(t).spec;
  const spec = structuredClone(before);
  const next = { ...t, ...view(t) };
  const summary = ops.map((op) => edit(next, spec, op)).join(" · ");
  const checked = definition.safeParse(spec);
  if (!checked.success || !visibleFields(next, spec).length) invalid();
  for (const f of spec.fields) {
    if (before.fields.some((old) => old.id === f.id && old.label === f.label)) continue;
    if (
      spec.fields.some(
        (other) =>
          other.id !== f.id && other.label.toLowerCase() === f.label.toLowerCase(),
      )
    )
      invalid();
  }
  if (JSON.stringify(before) !== JSON.stringify(checked.data)) {
    next.surface = compile(t.id, checked.data);
    next.title = checked.data.title;
  }
  if (!options.allowNoop && patchGuard(next) === patchGuard(t))
    throw Error(local("No change to apply.", "没有可应用的变化。"));
  if (options.recordHistory !== false) {
    const revision = crypto.randomUUID();
    next.patchRevision = revision;
    next.previous = {
      spec: before,
      source: t.source,
      limit: t.limit,
      patch: { before: view(t), after: view(next), summary, taskId: t.id, revision },
    };
  }
  next.source = options.source ?? t.source;
  Object.assign(t, next);
  if (!next.layout) delete t.layout;
  if (!next.hidden) delete t.hidden;
  return summary;
}

export function applyPatch(
  t: Editable,
  raw: unknown,
  source?: string,
  expected?: string,
): void {
  const bound = localGuards.get(raw as PatchIntent);
  if (
    (expected !== undefined && expected !== patchGuard(t)) ||
    (bound !== undefined && bound !== patchGuard(t))
  )
    stale();
  const parsed = patchIntent.safeParse(raw);
  if (!parsed.success) invalid();
  applyPatchOps(t, parsed.data.ops, { allowNoop: false, recordHistory: true, source });
}

const UNDO_KEYS = [
  "layout",
  "order",
  "search",
  "month",
  "limit",
  "hidden",
  "navigation",
] as const;

export function undoPatch(t: Editable): void {
  if (!t.previous) return;
  const h = t.previous.patch;
  if (h && (h.taskId !== t.id || h.revision !== t.patchRevision)) stale();
  const next = { ...t, ...view(t) };
  rollback(next);
  const spec = tree(next).spec;
  const current = view(t);
  if (h) {
    const { before, after } = h;
    for (const k of UNDO_KEYS) {
      if (JSON.stringify(current[k]) === JSON.stringify(after[k]))
        Object.assign(current, { [k]: before[k] });
    }
    for (const k of new Set([
      ...Object.keys(before.filter),
      ...Object.keys(after.filter),
    ])) {
      if (current.filter[k] !== after.filter[k]) continue;
      if (Object.hasOwn(before.filter, k)) current.filter[k] = before.filter[k];
      else delete current.filter[k];
    }
  } else current.limit = next.limit;
  Object.assign(next, current);
  const ordered = next.order?.split(":")[1];
  if (
    (ordered && !spec.fields.some((f) => f.id === ordered)) ||
    Object.entries(next.filter).some(
      ([k, v]) =>
        v &&
        (!spec.filters.includes(k) ||
          !spec.fields.find((f) => f.id === k)?.options.includes(v)),
    ) ||
    !visibleFields(next, spec).length
  )
    stale();
  next.patchRevision = crypto.randomUUID();
  Object.assign(t, next);
  delete t.previous;
  for (const k of ["hidden", "layout", "navigation"] as const) if (!next[k]) delete t[k];
}

const unquote = (s: string) =>
  s
    .trim()
    .replace(/^[「“"'](.+)[」”"']$/u, "$1")
    .trim();
const key = (s: string) => unquote(s).toLowerCase();
const same = (a: string, b: string) => key(a) === key(b);
const equivalent = (a: string, b: string) =>
  same(a, b) ||
  (Object.hasOwn(english, a) && same(english[a], b)) ||
  (Object.hasOwn(english, b) && same(english[b], a));

const types: Record<string, Field["type"]> = {
  text: "text",
  文本: "text",
  文字: "text",
  date: "date",
  日期: "date",
  money: "money",
  金额: "money",
  integer: "integer",
  整数: "integer",
  number: "number",
  numeric: "number",
  数字: "number",
  数值: "number",
  percent: "percent",
  百分比: "percent",
};
const EN_TYPES = "text|number|integer|numeric|percent|money|date";
const ZH_TYPES = "文本|文字|数值|数字|整数|金额|日期|百分比";
const ADD_FIELD_RES = [
  new RegExp(
    `^add (?:an? )?(?:new )?(?:optional )?(?:(${EN_TYPES}) )?(?:field|column)(?: named| called)?(?:\\s*:\\s*|\\s+)(.+)$`,
    "i",
  ),
  new RegExp(
    `^add (?:an? )?(?:new )?(?:optional )?(?:(${EN_TYPES}) )?(.+?) (?:column|field)$`,
    "i",
  ),
  new RegExp(
    `^(?:新增|添加|增加|追加|加)(?:一个|一列|个)?(?:可选的?|非必填的?)?(${ZH_TYPES})?(?:字段|列)(?:名为|叫)?\\s*[：:]?\\s*(.+)$`,
  ),
  new RegExp(
    `^(?:新增|添加|增加|追加|加)(?:一个|个)?(?:可选的?|非必填的?)?(${ZH_TYPES})?(.+?)(?:字段|列)$`,
  ),
];
const EN_SUFFIX_RE = new RegExp(`^(.+?) (${EN_TYPES})$`, "i");
const ZH_SUFFIX_RE = new RegExp(`^(?:名为)?(.+?)的(?:可选|非必填)(${ZH_TYPES})?$`);

const ORDER_RULES: readonly [RegExp, "newest" | "oldest" | "first"][] = [
  [
    /^(?:(?:sort|order)(?: by)? )?(?:newest|latest)(?: first)?$|^(?:按)?(?:最新录入|最新优先|最新)(?:排序)?$/i,
    "newest",
  ],
  [
    /^(?:(?:sort|order)(?: by)? )?oldest(?: first)?$|^(?:按)?(?:最早录入|最早优先|最早)(?:排序)?$/i,
    "oldest",
  ],
  [
    /^(?:(?:sort|order) by )?(?:the )?first column(?: asc(?:ending)?)?$|^(?:按)?首列(?:升序)?(?:排序)?$/i,
    "first",
  ],
];
const BLOCK_RULES: readonly [RegExp, "chart" | "metrics" | "limit"][] = [
  [/^(?:图表|统计图|chart|graph)$/i, "chart"],
  [/^(?:统计|指标|统计指标|metrics|summary)$/i, "metrics"],
  [/^(?:预算|预算预警|月度预算|budget|limit)$/i, "limit"],
];

function parseOne(s: Spec, text: string): Op | undefined {
  const t = text
    .trim()
    .replace(/^(?:please\s+|请(?:帮我)?|帮我)\s*/i, "")
    .replace(/[。.!！]$/, "")
    .trim();
  const resolve = (name: string) => {
    const fs = s.fields.filter(
      (f) => same(f.id, name) || equivalent(f.label, unquote(name)),
    );
    if (fs.length > 1) invalid();
    return fs[0];
  };
  let m =
    t.match(
      /^(?:(?:switch|change|set)(?: (?:the )?(?:view|layout))? to |use |show (?:as )?|view as )?(?:a |the )?(cards?|table|list)(?: view| layout)?$/i,
    ) ??
    t.match(
      /^(?:[把将]?(?:视图|布局))?(?:切换(?:为|到|成)?|改成|改为|换成|用|使用|显示为)?(卡片|表格|列表)(?:式|模式|视图|布局|展示)?$/,
    );
  if (m) return { op: "layout", value: /card|卡片/i.test(m[1]) ? "cards" : "table" };
  for (const [re, value] of ORDER_RULES) if (re.test(t)) return { op: "order", value };
  m =
    t.match(
      /^(?:sort|order)(?: records)? by (.+?)(?: (ascending|descending|asc|desc|high to low|low to high))?$/i,
    ) ??
    t.match(
      /^(?:按照?)?(.+?)(升序|降序|从高到低|从低到高|从大到小|从小到大|从新到旧|从旧到新)(?:排列|排序)?$/,
    ) ??
    t.match(/^按照?(.+?)排序$/);
  if (m) {
    const f = resolve(m[1]);
    if (f)
      return {
        op: "sort",
        field: f.id,
        direction: /desc|high to low|降序|从高|从大|从新/i.test(m[2] ?? "")
          ? "desc"
          : "asc",
      };
  }
  if (
    /^(?:clear|reset|remove) (?:all )?filters?$|^(?:清空|清除|重置|取消)(?:所有|全部)?筛选(?:条件)?$/i.test(
      t,
    )
  )
    return { op: "clearFilters" };
  if (/^(?:show )?all months$|^(?:显示)?全部月份$/i.test(t))
    return { op: "month", value: null };
  m = t.match(
    /^(?:show|month|filter by month|显示|筛选月份|月份)\s*[:：=]?\s*(\d{4}-\d{2})$/i,
  );
  if (m) return { op: "month", value: m[1] };
  m = t.match(/^(?:search(?: for)?\s+|搜索\s*[:：]?\s*)(.+)$/i);
  if (m) return { op: "search", value: unquote(m[1]) };
  if (/^(?:clear search|清空搜索)$/i.test(t)) return { op: "search", value: "" };
  m =
    t.match(
      /^(?:(?:set|change|adjust|update) (?:the )?)?(?:monthly )?(?:budget|limit)\s*(?:to|=|:)?\s*[$¥￥]?(\d+(?:\.\d+)?)$/i,
    ) ??
    t.match(
      /^(?:把|将|设置|调整|修改)?(?:月度|每月|月)?预算(?:上限)?\s*(?:调整到|调整为|调到|调为|改成|改为|设置为|设为|为|到|[:：=])?\s*[¥￥]?(\d+(?:\.\d+)?)\s*元?$/,
    );
  if (m) {
    if (!validAmount(m[1])) invalid();
    return { op: "budget", value: Number(m[1]) };
  }
  m =
    t.match(/^(?:add (?:a )?filter (?:by|for|on) (.+)|add (?:a )?(.+?) filter)$/i) ??
    t.match(/^(?:增加|新增|添加|加)?按?(.+?)筛选(?:器|条件)?$/);
  if (m) {
    const f = resolve(m[1] || m[2]);
    if (f) return { op: "addFilter", field: f.id };
  }
  m =
    t.match(/^(?:clear|reset|remove) (.+?) filter$/i) ??
    t.match(/^(?:清空|清除|取消)(.+?)筛选$/);
  if (m) {
    const f = resolve(m[1]);
    if (f) return { op: "filter", field: f.id, value: null };
  }
  m = t.match(/^(hide|show|隐藏|显示)\s*(?:the )?(.+)$/i);
  if (m) {
    const visible = /show|显示/i.test(m[1]);
    const name = m[2];
    for (const [re, block] of BLOCK_RULES)
      if (re.test(name)) return { op: "show", block, visible };
    const f = resolve(
      name.replace(/^(?:(?:field|column) |字段|列)|(?: (?:column|field)|字段|列)$/gi, ""),
    );
    if (f) return { op: "showField", field: f.id, visible };
  }
  m =
    t.match(
      /^(?:filter(?: records)?(?: by| for| to)?\s+|show (?:only )?|只(?:显示|看)|仅显示|筛选(?:出|为)?\s*[:：]?\s*)(.+)$/i,
    ) ?? t.match(/^按(.+?)筛选(?:为)?(.+)$/);
  if (m) {
    const name = (m[2] ? m[1] + "=" + m[2] : m[1]).replace(/(?: only|的记录)$/i, "");
    const prefixed =
      name.match(/^(.+?)\s*(?:[:：=]|为|是|\s(?:is|to)\s)\s*(.+)$/i) ??
      name.match(/^(.+?)\s+(.+)$/);
    const target = prefixed && resolve(prefixed[1]);
    const matches: Op[] = [];
    for (const f of s.fields.filter((x) => x.type === "choice")) {
      for (const option of f.options) {
        if (
          equivalent(option, unquote(name)) ||
          (prefixed && target === f && equivalent(option, unquote(prefixed[2])))
        )
          matches.push({ op: "filter", field: f.id, value: option });
      }
    }
    if (matches.length > 1) invalid();
    if (matches.length) return matches[0];
  }
  for (const re of ADD_FIELD_RES) {
    m = t.match(re);
    if (m) break;
  }
  if (m) {
    const suffix =
      (/ (?:field|column)$/i.test(t) ? m[2].match(EN_SUFFIX_RE) : null) ??
      m[2].match(ZH_SUFFIX_RE);
    const name = unquote(suffix?.[1] ?? m[2]);
    if (
      !/^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(name) ||
      /必填|并|然后|\b(?:required|and|then|with|as|to)\b/i.test(name)
    )
      return;
    let n = s.fields.length;
    while (s.fields.some((f) => f.id === "extra" + n)) n++;
    return {
      op: "addField",
      field: {
        id: "extra" + n,
        label: name,
        type: types[(m[1] ?? suffix?.[2])?.toLowerCase()] ?? "text",
        options: [],
      },
    };
  }
}

export function localPatch(t: Mini, text: string): PatchIntent | undefined {
  if (text.length > 280 || /[\p{Cc}\p{Cf}]/u.test(text)) return;
  const s = tree(t).spec;
  const ops: Op[] = [];
  for (const clause of text.split(
    /\s*(?:[;；，,]|然后|并且|并(?=切换|改成|添加|增加|隐藏|显示|按)|\s+and(?: then)?\s+)\s*/i,
  )) {
    const op = parseOne(s, clause);
    if (!op) return;
    ops.push(op);
    if (op.op === "addField") s.fields.push({ ...op.field, required: false });
  }
  const result = patchIntent.safeParse({ action: "patch", ops });
  if (!result.success) invalid();
  localGuards.set(result.data, patchGuard(t));
  return result.data;
}
