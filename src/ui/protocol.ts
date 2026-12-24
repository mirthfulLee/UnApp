import { z } from "zod/v4";
import { safeIdSchema, safeTextSchema } from "./guards.ts";

// Pure UI component & capability protocol. Zero React, storage, i18n, or
// workspace side effects. Host renderers supply actions; capabilities declare
// requirements, never grants.
export const catalogId = "https://unapp.local/catalog/1";
export const catalogVersion = "v0.9.1";
export const archetypeProtocolVersion = 1 as const;

export const serviceCapabilities = [
  "mail",
  "calendar",
  "map",
  "files",
  "road",
  "local-files",
  "github",
] as const;
export const serviceCapability = z.enum(serviceCapabilities);
export type ServiceCapability = z.infer<typeof serviceCapability>;
export type Access = "local" | ServiceCapability;
export const permission = z.enum(["read", "write"]);
export type Permission = z.infer<typeof permission>;

export const label = safeTextSchema(1, 24);
export const id = safeIdSchema(30, /^[a-z][a-zA-Z0-9_]{0,29}$/);

export const field = z.strictObject({
  id,
  label,
  type: z.enum(["text", "choice", "date", "money", "number", "integer", "percent"]),
  required: z.boolean(),
  options: z.array(label).max(24),
});
export const metric = z.strictObject({
  id,
  label,
  op: z.enum(["count", "sum", "average", "difference"]),
  field: id.nullable(),
  where: id.nullable(),
  equals: label.nullable(),
  minus: label.nullable(),
});

export const blocks = z.enum(["filters", "metrics", "limit", "chart", "records", "form"]);
export const steps = z.enum(["inbox", "agenda", "routes", "sheet", "save"]);
export type Block = z.infer<typeof blocks>;
export type Step = z.infer<typeof steps>;
export type ComponentName = Block | Step;

export const validAmount = (v: string) => /^\d{1,9}(\.\d{1,2})?$/.test(v);

const chartSchema = z.strictObject({
  metric: id,
  group: id,
  style: z.enum(["bars", "columns"]),
});
const limitSchema = z.strictObject({
  metric: id,
  label,
  initial: z.number().min(0).max(999999999),
});
const progressSchema = z.strictObject({ current: id, total: id });
const fields = z.array(field).min(1).max(14);
const metricsSchema = z.array(metric).min(1).max(5);

export const studioSpec = z.strictObject({
  title: label,
  layout: z.enum(["table", "cards"]),
  fields,
  month: id.nullable(),
  filters: z.array(id).max(4),
  metrics: metricsSchema,
  chart: chartSchema.nullable(),
  limit: limitSchema.nullable(),
  progress: progressSchema.nullable(),
});
export type StudioSpec = z.infer<typeof studioSpec>;
export type StudioField = StudioSpec["fields"][number];
export type StudioMetric = StudioSpec["metrics"][number];

const numericField = (f?: StudioField) =>
  f && !["choice", "text", "date"].includes(f.type);
const uniqueKeys = (keys: string[]) => new Set(keys).size === keys.length;

export const studioDefinition = studioSpec.refine((s) => {
  const find = (k: string | null) => s.fields.find((f) => f.id === k);
  const hasMetric = (k: string) => s.metrics.some((m) => m.id === k);
  const p = s.progress;
  return (
    uniqueKeys(s.fields.map((f) => f.id)) &&
    uniqueKeys(s.fields.map((f) => f.label)) &&
    s.fields.some((f) => f.required) &&
    s.fields.every(
      (f) =>
        uniqueKeys(f.options) &&
        (f.type === "choice" ? f.options.length > 1 : !f.options.length),
    ) &&
    (!s.month || find(s.month)?.type === "date") &&
    uniqueKeys(s.filters) &&
    s.filters.every((k) => find(k)?.type === "choice") &&
    uniqueKeys(s.metrics.map((m) => m.id)) &&
    uniqueKeys(s.metrics.map((m) => m.label)) &&
    s.metrics.every((m) => {
      const options = find(m.where)?.options;
      return (
        (m.op === "count" ? m.field === null : numericField(find(m.field))) &&
        (m.where ? m.equals && options?.includes(m.equals) : m.equals === null) &&
        (m.op === "difference"
          ? m.minus && m.minus !== m.equals && options?.includes(m.minus)
          : m.minus === null)
      );
    }) &&
    (!s.chart ||
      (hasMetric(s.chart.metric) &&
        ["date", "choice", "text"].includes(find(s.chart.group)?.type ?? ""))) &&
    (!s.limit ||
      (hasMetric(s.limit.metric) &&
        Math.abs(s.limit.initial * 100 - Math.round(s.limit.initial * 100)) < 0.00001)) &&
    (!p ||
      (p.current !== p.total &&
        numericField(find(p.current)) &&
        find(p.current)?.type === find(p.total)?.type))
  );
});

const opObj = <K extends string, T extends z.ZodRawShape>(op: K, shape: T) =>
  z.strictObject({ op: z.literal(op), ...shape });

export const patchBlock = z.enum(["metrics", "chart", "limit"]);
export const patchOp = z.union([
  opObj("layout", { value: studioSpec.shape.layout }),
  opObj("order", { value: z.enum(["newest", "oldest", "first"]) }),
  opObj("sort", { field: id, direction: z.enum(["asc", "desc"]) }),
  opObj("filter", { field: id, value: label.nullable() }),
  opObj("clearFilters", {}),
  opObj("search", {
    value: z
      .string()
      .max(80)
      .regex(/^[^\p{Cc}\p{Cf}<>]*$/u),
  }),
  opObj("month", {
    value: z
      .string()
      .regex(/^(19|20|21)\d\d-(0[1-9]|1[0-2])$/)
      .nullable(),
  }),
  opObj("addFilter", { field: id }),
  opObj("addField", { field: field.omit({ required: true }) }),
  opObj("renameField", { field: id, label }),
  opObj("addOption", { field: id, value: label }),
  opObj("title", { value: label }),
  opObj("addMetric", { metric }),
  opObj("chart", { chart: chartSchema }),
  opObj("budget", {
    value: z
      .number()
      .min(0)
      .max(999999999)
      .refine((x) => validAmount(String(x))),
  }),
  opObj("show", { block: patchBlock, visible: z.boolean() }),
  opObj("showField", { field: id, visible: z.boolean() }),
]);
export type PatchOp = z.infer<typeof patchOp>;

const none = z.strictObject({});
const register = <T extends z.ZodType>(
  params: T,
  capability: Access,
  perm: Permission = "read",
  revision = 1,
) => Object.freeze({ params, capability, permission: perm, revision });

export const registry = Object.freeze({
  filters: register(
    z.strictObject({ filters: z.array(id).max(4), month: id.nullable() }),
    "local",
  ),
  metrics: register(metricsSchema, "local"),
  limit: register(limitSchema, "local"),
  chart: register(chartSchema, "local"),
  records: register(
    z.strictObject({
      fields,
      layout: z.enum(["cards", "table"]),
      progress: progressSchema.nullable(),
    }),
    "local",
  ),
  form: register(fields, "local"),
  inbox: register(none, "mail"),
  agenda: register(none, "calendar"),
  routes: register(z.strictObject({ buffer: z.int().min(0).max(90) }), "map"),
  sheet: register(none, "files"),
  save: register(none, "calendar", "write"),
} satisfies Record<ComponentName, ReturnType<typeof register>>);

export const manifest = Object.freeze(
  Object.entries(registry).map(([name, x]) => [
    name,
    x.revision,
    x.capability,
    x.permission,
  ]),
);

export function checkComponent(
  name: ComponentName,
  revision: number,
  params: unknown,
  allowed: readonly Access[],
) {
  const entry = Object.hasOwn(registry, name) && registry[name];
  if (!entry || entry.revision !== revision || !allowed.includes(entry.capability))
    throw Error("Unsupported component or capability");
  return entry.params.parse(params);
}

export function studioNodes(s: StudioSpec) {
  const bindings: Record<Block, unknown> = {
    filters: { filters: s.filters, month: s.month },
    metrics: s.metrics,
    limit: s.limit,
    chart: s.chart,
    records: { fields: s.fields, layout: s.layout, progress: s.progress },
    form: s.fields,
  };
  return blocks.options.filter((k) => {
    if (bindings[k] === null) return false;
    checkComponent(k, 1, bindings[k], ["local"]);
    return true;
  });
}

export function validateFlow(plan: Step[], buffer: number) {
  for (const k of plan)
    checkComponent(k, 1, k === "routes" ? { buffer } : {}, [
      "calendar",
      "mail",
      "files",
      "map",
    ]);
}

export const serviceFor = (name: Step) => registry[name].capability as ServiceCapability;
export const needsWrite = (plan: Step[], service: ServiceCapability) =>
  plan.some(
    (name) => serviceFor(name) === service && registry[name].permission === "write",
  );

export function renderNode<K extends ComponentName, T>(
  name: K,
  renderers: Record<K, () => T>,
) {
  if (!Object.hasOwn(registry, name) || !Object.hasOwn(renderers, name))
    throw Error("Unknown component");
  return renderers[name]();
}

export const archetypeIds = [
  "progress",
  "budget",
  "inbox",
  "board",
  "explore",
  "schedule",
  "doc",
  "chart",
] as const;
export type ArchetypeId = (typeof archetypeIds)[number];
export const classicArchetypeIds = [
  "inbox",
  "board",
  "explore",
  "schedule",
  "doc",
  "chart",
] as const;
export type ClassicArchetypeId = (typeof classicArchetypeIds)[number];

export const archetypePresets = [
  "general",
  "reading",
  "course",
  "project",
  "home",
  "travel",
  "event",
  "mail",
  "github",
  "support",
  "messages",
  "issues",
  "research",
  "products",
  "oss",
  "hotels",
  "daily",
  "weekly",
  "meeting",
  "sprint",
  "markdown",
  "spec",
  "notes",
  "brief",
  "kpi",
  "trend",
  "revenue",
  "metrics",
] as const;
export type ArchetypePreset = (typeof archetypePresets)[number];

export const archetypeRef = z.strictObject({
  id: z.enum(archetypeIds),
  version: z.literal(archetypeProtocolVersion),
});
export type ArchetypeRef = z.infer<typeof archetypeRef>;

export const archetypeParams = z.strictObject({
  preset: z.enum(archetypePresets).nullable(),
  layout: z.enum(["cards", "table"]).nullable(),
  chart: z.boolean().nullable(),
  ceiling: z.number().int().min(1).max(999999999).nullable(),
  density: z.enum(["compact", "comfortable"]).nullable(),
  fieldLabels: z.array(z.strictObject({ field: id, label })).max(8),
});
export type ArchetypeParams = z.infer<typeof archetypeParams>;

export const archetypeSelection = z.strictObject({
  id: z.enum(archetypeIds),
  version: z.literal(archetypeProtocolVersion),
  title: label.nullable(),
  params: archetypeParams,
  delta: z.array(patchOp).max(8),
});
export type ArchetypeSelection = z.infer<typeof archetypeSelection>;

export const archetypeRecipeSchema = z.strictObject({
  revision: z.literal(archetypeProtocolVersion),
  family: z.enum(archetypeIds),
  nodes: z.array(blocks).max(6),
  actions: z.literal("studio"),
});
export type ArchetypeRecipe = z.infer<typeof archetypeRecipeSchema>;

export const navigationProtocolVersion = 1 as const;
export const uiActionTypes = [
  "navigate",
  "back",
  "openOverlay",
  "closeOverlay",
  "openWorkspaceTask",
] as const;
export const overlayKinds = ["modal", "drawer", "confirm"] as const;
export type OverlayKind = (typeof overlayKinds)[number];
export const hostConfirmActions = [
  "saveRow",
  "removeRow",
  "undoPatch",
  "triageRow",
  "mcpConfirm",
] as const;
export type HostConfirmAction = (typeof hostConfirmActions)[number];
export const viewKinds = ["main", "detail", "compare", "editor", "custom"] as const;
