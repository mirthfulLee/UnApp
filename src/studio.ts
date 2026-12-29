import { tr, locale } from "./i18n.ts";
import { z } from "zod/v4";
import { iso, openTask, uid, type Workspace } from "./model.ts";
import { effective, type Lane } from "./personal.ts";
import { extensions, type ExtensionRegistry } from "./extensions/registry.ts";
import { ensureMiniDatasets, syncMiniRowsDataset } from "./data/store.ts";
import {
  getEphemeralMiniRows,
  updateEphemeralMiniRows,
  type EphemeralAttachmentMeta,
} from "./attachments.ts";
import {
  blocks as block,
  catalogId,
  catalogVersion as version,
  studioDefinition as definition,
  studioNodes,
  validAmount,
  type StudioField as Field,
  type StudioMetric as Metric,
  type ArchetypeRef,
  type StudioSpec as Spec,
} from "./ui/protocol.ts";

export { definition, validAmount, type Spec, type Field, type Metric };
export type Values = Record<string, string>;
export type Row = { id: string; values: Values };
const numeric = (f?: Field) => f && !["choice", "text", "date"].includes(f.type);
export const design = z.strictObject({ action: z.literal("design"), spec: definition });

// Compile a checked model definition into the same local A2UI catalog as MCP tasks.
// Only these nodes can be dispatched. Neither model text nor record values are markup.

const surface = z.tuple([
  z.strictObject({
    version: z.literal(version),
    createSurface: z.strictObject({ surfaceId: z.uuid(), catalogId: z.literal(catalogId) }),
  }),
  z.strictObject({
    version: z.literal(version),
    updateComponents: z.strictObject({
      surfaceId: z.uuid(),
      components: z.tuple(
        [
          z.strictObject({
            id: z.literal("root"),
            component: z.literal("Column"),
            children: z.array(block).max(6),
            spec: definition,
          }),
        ],
        z.strictObject({ id: block, component: block }),
      ),
    }),
  }),
]);
export function compile(surfaceId: string, s: Spec) {
  const children = studioNodes(s);
  return surface.parse([
    { version, createSurface: { surfaceId, catalogId } },
    {
      version,
      updateComponents: {
        surfaceId,
        components: [
          { id: "root", component: "Column", children, spec: s },
          ...children.map((component) => ({ id: component, component })),
        ],
      },
    },
  ]);
}
export type MiniMcpConnector = {
  service: "local-files" | "github";
  tool: "list_files" | "list_issues" | "list_prs";
  datasetId: string;
  mode?: "mock" | "live" | "sample" | "custom";
  repo?: string;
  dir?: string;
  rootLabel?: string;
  authenticated?: boolean;
};
export type Mini = {
  archetype?: ArchetypeRef;
  earlyFields?: import("./progressive.ts").EarlyField[];
  scope?: string;
  lane?: Lane;
  layout?: "cards" | "table";
  order?: "最新录入" | "最早录入" | "首列升序" | `asc:${string}` | `desc:${string}`;
  kind: "mini";
  id: string;
  title: string;
  input: string;
  note: string;
  source: string;
  surface: z.infer<typeof surface>;
  rows: Row[];
  month: string;
  filter: Values;
  search: string;
  limit: string;
  previous?: { spec: Spec; source: string; limit: string };
  datasets?: import("./ui/datasets.ts").DatasetMap;
  bindings?: import("./ui/datasets.ts").DataBinding[];
  navigation?: import("./ui/navigation.ts").NavigationConfig;
  mcpConnector?: MiniMcpConnector;
  ephemeralSource?: EphemeralAttachmentMeta;
  research?: import("./crossAppResearchTypes.ts").CrossAppPrefetchedData;
};
export function tree(t: Mini) {
  const parsed = surface.parse(t.surface);
  const [root, ...nodes] = parsed[1].updateComponents.components;
  if (JSON.stringify(parsed) !== JSON.stringify(compile(t.id, root.spec)))
    throw Error(tr("无效的应用结构"));
  return { spec: root.spec, nodes };
}
export function install(
  s: Workspace,
  raw: Spec,
  source: string,
  task?: Mini,
  request = "",
  lane: Lane = source === "Codex" ? "personal" : "demo",
  surfaceId?: string,
  registry: ExtensionRegistry = extensions,
) {
  const next = definition.safeParse(raw);
  if (!next.success) throw Error(tr("应用定义无效，请简化指令。原记录未改动。"));
  const spec = next.data;
  const key = task?.id ?? surfaceId ?? uid();
  const built = compile(key, spec);
  const limit = String(spec.limit?.initial ?? 0);
  if (!task) {
    const scope = "应用 · " + spec.title;
    const get = (key: string) =>
      registry.configured
        ? registry.resolvePreference(s, lane, scope, key)
        : effective(s.personal[lane], scope, key)?.value;
    const layout = get("layout"),
      order = request.match(/最新录入|最早录入|首列升序/)?.[0] ?? get("order");
    const filter: Values = {};
    for (const id of spec.filters) {
      const v = get("filter:" + id);
      if (v && spec.fields.find((f) => f.id === id)?.options.includes(v) && !request.includes(v))
        filter[id] = v;
    }
    const created: Mini = {
      scope,
      lane,
      layout: /卡片|表格|列表|\b(cards?|table|list)\b/i.test(request)
        ? undefined
        : layout === "卡片"
          ? "cards"
          : layout === "表格"
            ? "table"
            : undefined,
      order: order === "最早录入" || order === "首列升序" ? order : "最新录入",
      kind: "mini",
      id: key,
      title: spec.title,
      input: "",
      note: "",
      source,
      surface: built,
      rows: [],
      month: iso().slice(0, 7),
      filter,
      search: "",
      limit,
    };
    ensureMiniDatasets(created, spec);
    s.tasks.push(created);
    openTask(s, key);
    return;
  }
  const before = tree(task).spec;
  if (JSON.stringify(before) === JSON.stringify(spec))
    throw Error(tr("没有可应用的变化，请说明要修改的字段或布局。"));
  for (const old of before.fields) {
    const f = spec.fields.find((f) => f.id === old.id);
    if (!f || old.type !== f.type || old.options.some((o) => !f.options.includes(o)))
      throw Error(tr("不能移除已有字段、选项或改变类型。请改为追加字段。"));
  }
  if (spec.progress && task.rows.some((r) => !validProgress(spec, r.values)))
    throw Error(tr("新进度规则与已有记录冲突。"));
  task.previous = { spec: before, source: task.source, limit: task.limit };
  if (before.layout !== spec.layout || /卡片|表格/.test(request)) delete task.layout;
  if (spec.month && before.month !== spec.month && task.rows.length) task.month = "";
  if (before.limit?.metric !== spec.limit?.metric || before.limit?.initial !== spec.limit?.initial)
    task.limit = limit;
  task.filter = Object.fromEntries(
    spec.filters.filter((k) => task.filter[k]).map((k) => [k, task.filter[k]]),
  );
  Object.assign(task, { surface: built, title: spec.title, source });
  ensureMiniDatasets(task, spec);
}
export function rollback(t: Mini) {
  const old = t.previous;
  if (!old) return;
  // Allow a layout undo, but never drop data entered since the change.
  if (
    t.rows.some(
      (r) =>
        !validProgress(old.spec, r.values) ||
        Object.entries(r.values).some(([k, v]) => {
          const f = old.spec.fields.find((f) => f.id === k);
          return v && (!f || (f.type === "choice" && !f.options.includes(v)));
        }),
    )
  )
    throw Error(tr("新字段或选项已有数据，不能撤销。"));
  Object.assign(t, {
    surface: compile(t.id, old.spec),
    title: old.spec.title,
    source: old.source,
    limit: old.limit,
    filter: {},
  });
  delete t.previous;
  delete (t as { backendSession?: unknown }).backendSession;
  delete (t as { contextUsage?: unknown }).contextUsage;
  ensureMiniDatasets(t, old.spec);
}
function validProgress(s: Spec, v: Values) {
  const p = s.progress;
  return (
    !p ||
    ((!v[p.total] || Number(v[p.total]) > 0) &&
      (!v[p.current] || !v[p.total] || Number(v[p.current]) <= Number(v[p.total])))
  );
}
export function saveRow(t: Mini, values: Values, rowId?: string) {
  const { spec } = tree(t);
  ensureMiniDatasets(t, spec);
  const ephemeral = getEphemeralMiniRows(t.id);
  const currentRows = ephemeral ?? t.rows;
  const row = currentRows.find((r) => r.id === rowId);
  if (rowId && !row) throw Error(tr("找不到记录。"));
  if (!row && currentRows.length >= 3000) throw Error(tr("当前应用已达 3000 条上限。"));
  const data: Values = {};
  for (const f of spec.fields) {
    const v = values[f.id]?.trim() || "";
    if (!v && !f.required) continue;
    const maxLen =
      f.type === "text" && (f.id === "content" || f.id === "annotation") ? 4000 : 160;
    if (
      !v ||
      v.length > maxLen ||
      (f.type === "choice" && !f.options.includes(v)) ||
      (f.type === "date" &&
        (!z.iso.date().safeParse(v).success || v < "1900-01-01" || v > "2199-12-31")) ||
      (numeric(f) &&
        (!validAmount(v) ||
          (f.type === "integer" && v.includes(".")) ||
          (f.type === "percent" && Number(v) > 100)))
    )
      throw Error(tr("请检查「") + f.label + "」。");
    data[f.id] = v;
  }
  if (!validProgress(spec, data)) throw Error(tr("总量须大于零，进度不能超过总量。"));
  if (ephemeral) {
    updateEphemeralMiniRows(t.id, (rows) =>
      row
        ? rows.map((r) => (r.id === row.id ? { ...r, values: data } : r))
        : [{ id: uid(), values: data }, ...rows],
    );
  } else {
    if (row) row.values = data;
    else t.rows.unshift({ id: uid(), values: data });
    syncMiniRowsDataset(t, t.rows, spec);
  }
  if (spec.month && data[spec.month] && t.month) t.month = data[spec.month].slice(0, 7);
  if (spec.month && !data[spec.month]) t.month = "";
  if (!matches(t, spec, data)) {
    t.filter = {};
    t.search = "";
  }
}
export function removeRow(t: Mini, rowId: string) {
  ensureMiniDatasets(t);
  if (getEphemeralMiniRows(t.id)) {
    updateEphemeralMiniRows(t.id, (rows) => rows.filter((r) => r.id !== rowId));
    return;
  }
  const next = t.rows.filter((r) => r.id !== rowId);
  syncMiniRowsDataset(t, next);
}
function matches(t: Mini, s: Spec, v: Values) {
  return (
    s.filters.every((k) => !t.filter[k] || v[k] === t.filter[k]) &&
    (!t.search.trim() ||
      Object.values(v).join(" ").toLowerCase().includes(t.search.trim().toLowerCase()))
  );
}
// Integer hundredths throughout sums and comparisons, including monetary thresholds.
export function measure(m: Metric, rows: Row[]) {
  let sum = 0,
    count = 0;
  for (const { values: v } of rows) {
    const sign =
      !m.where || v[m.where] === m.equals ? 1 : m.minus && v[m.where] === m.minus ? -1 : 0;
    if (!sign || (m.field && !v[m.field])) continue;
    count++;
    sum += m.field ? sign * Math.round(Number(v[m.field]) * 100) : 100;
  }
  return m.op === "average" && count ? Math.round(sum / count) : sum;
}
export function report(t: Mini, s: Spec) {
  const ephemeralRows = getEphemeralMiniRows(t.id);
  const ds = t.datasets?.["local:records"];
  const sourceRows = ephemeralRows
    ? ephemeralRows
    : ds && ds.status !== "revoked" && Array.isArray(ds.data) && (!t.rows.length || t.rows === ds.data)
      ? (ds.data as Row[])
      : t.rows;
  const period = sourceRows.filter(
    ({ values: v }) => !s.month || !t.month || v[s.month]?.slice(0, 7) === t.month,
  );
  const rows = period.filter((r) => matches(t, s, r.values));
  if (t.order === "最早录入") rows.reverse();
  if (t.order === "首列升序" || /^(asc|desc):/.test(t.order ?? "")) {
    const key = t.order === "首列升序" ? s.fields[0].id : t.order!.split(":")[1];
    const column = s.fields.find((f) => f.id === key);
    const direction = t.order?.startsWith("desc:") ? -1 : 1;
    if (column)
      rows.sort((a, b) => {
        const x = a.values[key] ?? "",
          y = b.values[key] ?? "";
        return (
          direction *
          (numeric(column) ? Number(x) - Number(y) : x.localeCompare(y, locale, { numeric: true }))
        );
      });
  }
  const metric = (k: string) => s.metrics.find((m) => m.id === k)!;
  const limited = s.limit ? measure(metric(s.limit.metric), period) : 0;
  const groups = new Map<string, Row[]>();
  if (s.chart)
    for (const row of rows) {
      const m = metric(s.chart.metric);
      if (m.where && row.values[m.where] !== m.equals && row.values[m.where] !== m.minus) continue;
      const raw = row.values[s.chart.group] || tr("未填写");
      const key =
        s.fields.find((f) => f.id === s.chart!.group)?.type === "date" ? raw.slice(0, 7) : raw;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    }
  const series = [...groups].map(([label, list]) => ({
    label,
    value: measure(metric(s.chart!.metric), list),
  }));
  if (s.chart && s.fields.find((f) => f.id === s.chart!.group)?.type === "date")
    series.sort((a, b) => a.label.localeCompare(b.label));
  else series.sort((a, b) => b.value - a.value);
  return { rows, series, limited, metric };
}

export function buildProvisionalMini(
  surfaceId: string,
  rawSpec: Spec,
  opts?: {
    source?: string;
    lane?: Lane;
    existing?: Mini;
    bindings?: import("./ui/datasets.ts").DataBinding[];
    hiddenBlocks?: string[];
    hiddenFields?: string[];
    archetype?: ArchetypeRef;
    navigation?: import("./ui/navigation.ts").NavigationConfig;
    viewOverrides?: {
      search?: string;
      filter?: Values;
      month?: string;
      order?: string;
      layout?: "cards" | "table";
      limit?: string;
      density?: "compact" | "comfortable";
    };
    dirty?: import("./ui/stream.ts").DirtyStateTracker;
  },
): Mini {
  const spec = definition.parse(rawSpec);
  const built = compile(surfaceId, spec);
  const existing = opts?.existing;
  const baseFilter: Values = { ...(existing?.filter ?? {}) };
  if (opts?.viewOverrides?.filter) {
    for (const [k, v] of Object.entries(opts.viewOverrides.filter)) {
      if (v) baseFilter[k] = v;
      else delete baseFilter[k];
    }
  }
  const base: Mini & {
    hidden?: string[];
    hiddenFields?: string[];
    density?: "compact" | "comfortable";
  } = {
    ...(existing ? structuredClone(existing) : {}),
    kind: "mini",
    id: surfaceId,
    title: spec.title,
    input: existing?.input ?? "",
    note: existing?.note ?? "",
    source: opts?.source ?? existing?.source ?? "Stream",
    lane: opts?.lane ?? existing?.lane ?? "demo",
    surface: built,
    rows: existing ? existing.rows.slice() : [],
    month: opts?.viewOverrides?.month ?? existing?.month ?? iso().slice(0, 7),
    filter: baseFilter,
    search: opts?.viewOverrides?.search ?? existing?.search ?? "",
    limit:
      opts?.viewOverrides?.limit ??
      existing?.limit ??
      String(spec.limit?.initial ?? 0),
    layout: opts?.viewOverrides?.layout ?? existing?.layout,
    order: (opts?.viewOverrides?.order ??
      existing?.order ??
      "最新录入") as Mini["order"],
  };
  if (opts?.archetype) base.archetype = { ...opts.archetype };
  if (opts?.navigation) base.navigation = structuredClone(opts.navigation);
  if (opts?.hiddenBlocks?.length) base.hidden = opts.hiddenBlocks.slice();
  if (opts?.hiddenFields?.length) base.hiddenFields = opts.hiddenFields.slice();
  if (opts?.viewOverrides?.density) base.density = opts.viewOverrides.density;
  if (existing?.datasets) {
    base.datasets = structuredClone(existing.datasets);
  }
  ensureMiniDatasets(base, spec);
  if (opts?.bindings?.length) {
    const existingIds = new Set((base.bindings ?? []).map((b) => b.bindingId));
    const mergedBindings = (base.bindings ?? []).slice();
    for (const b of opts.bindings) {
      if (existingIds.has(b.bindingId)) {
        const idx = mergedBindings.findIndex((x) => x.bindingId === b.bindingId);
        if (idx >= 0) mergedBindings[idx] = { ...b };
      } else {
        mergedBindings.push({ ...b });
      }
    }
    base.bindings = mergedBindings;
  }
  return opts?.dirty ? opts.dirty.mergeInto(base) : base;
}
