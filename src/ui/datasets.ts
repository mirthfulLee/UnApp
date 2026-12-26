import { z } from "zod/v4";
import { serviceCapability, type Access, type ServiceCapability } from "./protocol.ts";
import {
  PURE_VIEW_FORBIDDEN_RULES,
  isPrototypeKey,
  safeIdSchema,
  walkSafePayload,
} from "./guards.ts";

const safeFieldKey = safeIdSchema(40, /^[a-zA-Z][a-zA-Z0-9_]*$/);
export const datasetIdSchema = safeIdSchema(80);
export const bindingIdSchema = safeIdSchema(80);
export const nodeIdSchema = safeIdSchema(64);
export const slotIdSchema = safeIdSchema(40);
export const datasetStatuses = ["idle", "loading", "ready", "error", "revoked"] as const;
export const datasetStatusSchema = z.enum(datasetStatuses);
export type DatasetStatus = z.infer<typeof datasetStatusSchema>;

export const datasetSourceSchema = z
  .string()
  .regex(
    /^(?:local|research:bundle|mcp:(?:mail|calendar|map|files|road|local-files|github):[a-z][a-zA-Z0-9_-]{0,39}|discover:(?:repositories|webSearch|findPlace|planRoute|products))$/,
  );
export type DatasetSource = z.infer<typeof datasetSourceSchema>;

export const datasetSchemaKind = z.enum([
  "records",
  "invites",
  "events",
  "routes",
  "table",
  "repositories",
  "webSearch",
  "findPlace",
  "planRoute",
  "products",
  "workspaceFiles",
  "githubItems",
  "research",
]);

export const datasetSchemaSummary = z.strictObject({
  kind: datasetSchemaKind,
  fields: z
    .array(
      z.strictObject({
        id: safeFieldKey,
        type: z.string().min(1).max(24),
        label: z.string().max(64).optional(),
      }),
    )
    .max(24)
    .optional(),
  itemKeys: z.array(safeFieldKey).max(24).optional(),
});
export type DatasetSchema = z.infer<typeof datasetSchemaSummary>;

export const accessCapabilitySchema = z.union([z.literal("local"), serviceCapability]);
export const datasetRecordSchema = z
  .strictObject({
    datasetId: datasetIdSchema,
    source: datasetSourceSchema,
    schema: datasetSchemaSummary,
    revision: z.int().nonnegative(),
    status: datasetStatusSchema,
    updatedAt: z.iso.datetime().nullable(),
    readKey: z.string().max(1024).optional(),
    requiredCapability: accessCapabilitySchema.optional(),
    data: z.unknown().optional(),
    error: z.string().max(400).optional(),
  })
  .refine(
    (d) => d.status !== "revoked" || (d.data === undefined && d.readKey === undefined),
    {
      message: "Revoked dataset must not retain data or readKey",
    },
  );

export type DatasetRecord<T = unknown> = Omit<
  z.infer<typeof datasetRecordSchema>,
  "data"
> & { data?: T };
export type DatasetMap = Record<string, DatasetRecord>;
export const fieldMapSchema = z.record(safeFieldKey, safeFieldKey);
export type FieldMap = z.infer<typeof fieldMapSchema>;

export const dataBindingSchema = z.strictObject({
  bindingId: bindingIdSchema,
  nodeId: nodeIdSchema,
  slot: slotIdSchema,
  datasetId: datasetIdSchema,
  fieldMap: fieldMapSchema.optional(),
  readKey: z.string().max(1024).optional(),
  refreshable: z.boolean().optional(),
  requiredCapability: accessCapabilitySchema.optional(),
});
export type DataBinding = z.infer<typeof dataBindingSchema>;

export type ResolvedBinding<T = unknown> = {
  binding: DataBinding;
  dataset?: DatasetRecord<T>;
  status: DatasetStatus;
  revision: number;
  data?: T;
  error?: string;
  stale: boolean;
  revoked: boolean;
  updatedAt: string | null;
};

export type MiniViewState = {
  kind: "mini";
  month: string;
  filter: Record<string, string>;
  search: string;
  limit: string;
  layout?: "cards" | "table";
  order?: string;
  hidden?: string[];
  density?: "compact" | "comfortable";
};
export type FlowViewState = {
  kind: "flow";
  date: string;
  start: string;
  origin: string;
  place: string;
  buffer: number;
  order?: string;
  selectedInviteId?: string;
  via?: "map" | "road";
};
export type DiscoverViewState = {
  kind: "discover";
  view: "repos" | "web" | "nav" | "shop" | "mail";
  mode: "live" | "mock";
  query: string;
  count: number;
  fromQuery: string;
  toQuery: string;
  store: string;
  budget: string;
  sort: string;
  display?: {
    layout: "cards" | "list";
    filter: string;
    language: string;
    sort: "stars" | "forks" | "pushed";
  };
};
export type TaskViewState = MiniViewState | FlowViewState | DiscoverViewState;

export const capabilityForSource = (source: DatasetSource): Access =>
  source.startsWith("mcp:") ? serviceCapability.parse(source.split(":")[1]) : "local";

export const dependsOnCapability = (
  ds: Pick<DatasetRecord, "source" | "requiredCapability">,
  capability: ServiceCapability,
): boolean =>
  ds.requiredCapability === capability || capabilityForSource(ds.source) === capability;

const stepBase = <T>(
  ds: DatasetRecord<T>,
  status: DatasetStatus,
  updatedAt: string | null,
  schema: DatasetSchema = ds.schema,
): DatasetRecord<T> => ({
  datasetId: ds.datasetId,
  source: ds.source,
  schema,
  revision: ds.revision + 1,
  status,
  updatedAt,
  requiredCapability: ds.requiredCapability,
});

export function createDataset<T = unknown>(init: {
  datasetId: string;
  source: DatasetSource;
  schema: DatasetSchema;
  requiredCapability?: Access;
  readKey?: string;
  data?: T;
  updatedAt?: string | null;
  status?: DatasetStatus;
  revision?: number;
  error?: string;
}): DatasetRecord<T> {
  const source = datasetSourceSchema.parse(init.source);
  const status: DatasetStatus =
    init.status ?? (init.data !== undefined ? "ready" : "idle");
  const record: DatasetRecord<T> = {
    datasetId: datasetIdSchema.parse(init.datasetId),
    source,
    schema: datasetSchemaSummary.parse(init.schema),
    revision:
      init.revision !== undefined
        ? z.int().nonnegative().parse(init.revision)
        : status === "idle"
          ? 0
          : 1,
    status,
    updatedAt:
      init.updatedAt !== undefined
        ? init.updatedAt
        : status === "ready"
          ? new Date().toISOString()
          : null,
    requiredCapability: init.requiredCapability ?? capabilityForSource(source),
  };
  if (init.error !== undefined) record.error = init.error.slice(0, 400);
  if (status !== "revoked") {
    if (init.readKey !== undefined) record.readKey = init.readKey;
    if (init.data !== undefined) record.data = init.data;
  }
  return record;
}

export function beginDatasetLoad<T = unknown>(
  ds: DatasetRecord<T>,
  readKey?: string,
): DatasetRecord<T> {
  const keep =
    ds.status !== "revoked" &&
    ds.data !== undefined &&
    (readKey === undefined || ds.readKey === undefined || ds.readKey === readKey);
  const next = stepBase(ds, "loading", keep ? ds.updatedAt : null);
  const rk = readKey ?? ds.readKey;
  if (rk !== undefined) next.readKey = rk;
  if (keep) next.data = ds.data;
  return next;
}

export function resolveDataset<T = unknown>(
  ds: DatasetRecord<T>,
  data: T,
  opts?: { readKey?: string; updatedAt?: string; schema?: DatasetSchema },
): DatasetRecord<T> {
  const next = stepBase(
    ds,
    "ready",
    opts?.updatedAt ?? new Date().toISOString(),
    opts?.schema ? datasetSchemaSummary.parse(opts.schema) : ds.schema,
  );
  next.data = data;
  const rk = opts?.readKey ?? ds.readKey;
  if (rk !== undefined) next.readKey = rk;
  return next;
}

export function failDataset<T = unknown>(
  ds: DatasetRecord<T>,
  error: string,
  readKey?: string,
): DatasetRecord<T> {
  const sameKey =
    readKey === undefined ? ds.readKey === undefined : ds.readKey === readKey;
  const keep = ds.status !== "revoked" && sameKey && ds.data !== undefined;
  const next = stepBase(ds, "error", keep ? ds.updatedAt : null);
  next.error = error.slice(0, 400);
  if (keep) {
    next.data = ds.data;
    if (ds.readKey !== undefined) next.readKey = ds.readKey;
  } else if (readKey !== undefined) {
    next.readKey = readKey;
  }
  return next;
}

export function revokeDataset<T = unknown>(
  ds: DatasetRecord<T>,
  reason?: string,
): DatasetRecord<T> {
  const next = stepBase(ds, "revoked", null);
  if (reason) next.error = reason.slice(0, 400);
  return next;
}

export const resetDataset = <T = unknown>(ds: DatasetRecord<T>): DatasetRecord<T> =>
  stepBase(ds, "idle", null);

export function resolveBinding<T = unknown>(
  binding: DataBinding,
  datasets?: DatasetMap,
): ResolvedBinding<T> {
  const checked = dataBindingSchema.parse(binding);
  const raw =
    datasets && Object.hasOwn(datasets, checked.datasetId)
      ? (datasets[checked.datasetId] as DatasetRecord<T>)
      : undefined;
  const base: ResolvedBinding<T> = {
    binding: checked,
    dataset: raw,
    status: "idle",
    revision: raw?.revision ?? 0,
    stale: false,
    revoked: false,
    updatedAt: null,
  };
  if (!raw) return base;
  if (raw.status === "revoked")
    return { ...base, status: "revoked", error: raw.error, revoked: true };
  if (
    checked.requiredCapability &&
    checked.requiredCapability !==
      (raw.requiredCapability ?? capabilityForSource(raw.source))
  ) {
    return { ...base, status: "error", error: "Binding capability mismatch" };
  }
  return {
    ...base,
    status: raw.status,
    data: raw.data,
    error: raw.error,
    stale: raw.status === "error" && raw.data !== undefined,
    updatedAt: raw.updatedAt,
  };
}

export function projectRecord(
  record: Record<string, string>,
  fieldMap?: FieldMap,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fieldMap) {
    for (const [k, v] of Object.entries(record)) if (!isPrototypeKey(k)) out[k] = v;
    return out;
  }
  for (const [vk, sk] of Object.entries(fieldMapSchema.parse(fieldMap))) {
    if (Object.hasOwn(record, sk)) out[vk] = record[sk];
  }
  return out;
}

export function projectRecords<R extends { id: string; values: Record<string, string> }>(
  rows: readonly R[],
  fieldMap?: FieldMap,
): R[] {
  if (!fieldMap) return rows.slice();
  const checked = fieldMapSchema.parse(fieldMap);
  return rows.map((row) => ({
    ...row,
    values: projectRecord(row.values, checked),
  }));
}

export const assertPureViewSpec = (raw: unknown, context = "ViewSpec"): void =>
  walkSafePayload(raw, { context, forbidden: PURE_VIEW_FORBIDDEN_RULES });

export function assertPureBinding(raw: unknown): DataBinding {
  walkSafePayload(raw, {
    context: "DataBinding",
    forbidden: PURE_VIEW_FORBIDDEN_RULES,
    allowFieldMap: true,
    validateFieldMapValues: true,
  });
  return dataBindingSchema.parse(raw);
}

export function assertPureBindings(raw: unknown): DataBinding[] {
  if (!Array.isArray(raw)) throw Error("DataBindings must be an array");
  const seen = new Set<string>();
  return raw.map((item) => {
    const parsed = assertPureBinding(item);
    if (seen.has(parsed.bindingId))
      throw Error(`Duplicate bindingId "${parsed.bindingId}"`);
    seen.add(parsed.bindingId);
    return parsed;
  });
}

export function canRefreshBinding(input: {
  binding: DataBinding;
  dataset?: DatasetRecord;
  expectedReadKey?: string;
  grantedCapabilities?: ReadonlySet<Access>;
}): {
  allowed: boolean;
  reason?: "not_refreshable" | "revoked" | "capability_denied" | "read_key_mismatch";
} {
  const binding = assertPureBinding(input.binding);
  if (binding.refreshable === false) return { allowed: false, reason: "not_refreshable" };
  const ds = input.dataset;
  if (ds?.status === "revoked") return { allowed: false, reason: "revoked" };
  const cap: Access =
    binding.requiredCapability ??
    ds?.requiredCapability ??
    (ds ? capabilityForSource(ds.source) : "local");
  if (cap !== "local" && !input.grantedCapabilities?.has(cap))
    return { allowed: false, reason: "capability_denied" };
  if (input.expectedReadKey !== undefined) {
    const actualKey = binding.readKey ?? ds?.readKey;
    if (!actualKey || actualKey !== input.expectedReadKey)
      return { allowed: false, reason: "read_key_mismatch" };
  }
  return { allowed: true };
}
