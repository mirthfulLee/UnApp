import {
  studioNodes,
  type Access,
  type ServiceCapability,
  type Step,
  type StudioSpec,
} from "../ui/protocol.ts";
import {
  validateFlowSurface,
  type Invite,
  type Output,
  type Route,
} from "../services/contracts.ts";
import {
  assertPureBindings,
  beginDatasetLoad,
  createDataset,
  datasetRecordSchema,
  dependsOnCapability,
  failDataset,
  resetDataset,
  resolveBinding,
  resolveDataset,
  revokeDataset,
  type DataBinding,
  type DatasetMap,
  type DatasetRecord,
  type DatasetSchema,
  type DatasetSource,
  type ResolvedBinding,
  type TaskViewState,
} from "../ui/datasets.ts";
import { dataChannel } from "./channel.ts";
import { getEphemeralMiniRows, getEphemeralRevision } from "../attachments.ts";
import type { Task, Workspace } from "../model.ts";
import type { Mini, Row } from "../studio.ts";
import type { Flow } from "../services.ts";
import type { Data, Discover, Panel, View } from "../discover.ts";

export const MINI_RECORDS_DATASET_ID = "local:records" as const;

const flowMeta = (
  datasetId: DatasetSource,
  capability: ServiceCapability,
  slot: string,
  kind: string,
  keys?: string,
) => ({
  datasetId,
  source: datasetId,
  capability,
  slot,
  schema: (keys ? { kind, itemKeys: keys.split(" ") } : { kind }) as DatasetSchema,
});

export const FLOW_DATASET_META = {
  inbox: flowMeta(
    "mcp:mail:invites",
    "mail",
    "invites",
    "invites",
    "id title date start end from place",
  ),
  agenda: flowMeta(
    "mcp:calendar:events",
    "calendar",
    "events",
    "events",
    "title date start end",
  ),
  routes: flowMeta("mcp:map:compare", "map", "routes", "routes", "mode minutes detail"),
  road: flowMeta("mcp:road:driving", "road", "road", "routes", "mode minutes detail"),
  sheet: flowMeta("mcp:files:table", "files", "table", "table"),
} as const;
export type FlowDatasetSlot = keyof typeof FLOW_DATASET_META;

export type FlowSlotData = {
  inbox: Invite[];
  agenda: Output<"events">["items"];
  routes: Route[];
  road: Route[];
  sheet: Output<"table">["rows"];
};

const discoverMeta = <T extends string>(
  tool: T,
  nodeId: string,
  slot: string,
  keys: string,
) => ({
  tool,
  nodeId,
  slot,
  source: `discover:${tool}` as DatasetSource,
  schema: { kind: tool, itemKeys: keys.split(" ") } as DatasetSchema,
});

export const DISCOVER_DATASET_META = {
  repos: discoverMeta(
    "repositories",
    "repositories",
    "repos",
    "name description language stars forks pushed",
  ),
  web: discoverMeta("webSearch", "webResults", "web", "title summary url"),
  results: discoverMeta(
    "products",
    "shopping",
    "results",
    "title url store cents category detail",
  ),
  trip: discoverMeta("planRoute", "navigation", "trip", "meters seconds path steps"),
  fromMatches: discoverMeta(
    "findPlace",
    "navigationFrom",
    "fromMatches",
    "name address point",
  ),
  toMatches: discoverMeta("findPlace", "navigationTo", "toMatches", "name address point"),
} as const;
export type DiscoverDatasetSlot = keyof typeof DISCOVER_DATASET_META;

export type DiscoverSlotData = {
  repos: Data<"repositories">;
  web: Data<"webSearch">;
  results: Data<"products">;
  trip: Data<"planRoute">;
  fromMatches: Data<"findPlace">;
  toMatches: Data<"findPlace">;
};

type WithDatasets<T> = T & { datasets?: DatasetMap; bindings?: DataBinding[] };

export const discoverDatasetId = (mode: "live" | "mock", slot: DiscoverDatasetSlot) =>
  `discover:${mode}:${slot}`;

export const buildMiniSchema = (spec: StudioSpec): DatasetSchema => ({
  kind: "records",
  fields: spec.fields.map((f) => ({ id: f.id, type: f.type, label: f.label })),
});

export function primaryMiniDatasetId(
  t: Pick<Mini, "bindings" | "datasets" | "mcpConnector">,
): string {
  if (t.mcpConnector?.datasetId?.startsWith("mcp:")) return t.mcpConnector.datasetId;
  const bound = t.bindings?.find((b) => b.nodeId === "records")?.datasetId;
  if (bound?.startsWith("mcp:")) return bound;
  const mcpKey = t.datasets && Object.keys(t.datasets).find((k) => k.startsWith("mcp:"));
  return mcpKey ?? MINI_RECORDS_DATASET_ID;
}

export function buildMiniBindings(
  spec: StudioSpec,
  datasetId: string = MINI_RECORDS_DATASET_ID,
  requiredCapability: Access = "local",
  refreshable = false,
): DataBinding[] {
  const fieldMap = Object.fromEntries(spec.fields.map((f) => [f.id, f.id]));
  return assertPureBindings(
    studioNodes(spec)
      .filter((n) => n !== "filters")
      .map((nodeId) => ({
        bindingId: `bind:${nodeId}`,
        nodeId,
        slot: "records",
        datasetId,
        ...(nodeId === "records" ? { fieldMap } : {}),
        refreshable,
        requiredCapability,
      })),
  );
}

function validStoredDataset(raw: unknown): DatasetRecord | undefined {
  const parsed = datasetRecordSchema.safeParse(raw);
  return parsed.success ? (parsed.data as DatasetRecord) : undefined;
}

function syncSlotDataset<T>(
  datasets: DatasetMap,
  opts: {
    datasetId: string;
    source: DatasetSource;
    schema: DatasetSchema;
    requiredCapability: Access;
    legacy: T | undefined;
    readKey: string | undefined;
    mirror: (value: T | undefined) => void;
    updatedAt?: string;
    stale?: boolean;
  },
): void {
  const existing = validStoredDataset(datasets[opts.datasetId]);
  if (existing) {
    if (existing.status === "revoked") opts.mirror(undefined);
    else if (existing.data !== undefined) opts.mirror(existing.data as T);
    else if (opts.legacy !== undefined) {
      datasets[opts.datasetId] = resolveDataset(existing, opts.legacy, {
        readKey: opts.readKey,
        ...(opts.updatedAt ? { updatedAt: opts.updatedAt } : {}),
      });
    }
    return;
  }
  const hasLegacy = opts.legacy !== undefined;
  datasets[opts.datasetId] = createDataset({
    datasetId: opts.datasetId,
    source: opts.source,
    schema: opts.schema,
    requiredCapability: opts.requiredCapability,
    readKey: hasLegacy ? opts.readKey : undefined,
    data: opts.legacy,
    status: hasLegacy ? (opts.stale ? "error" : "ready") : "idle",
    ...(opts.updatedAt !== undefined ? { updatedAt: opts.updatedAt ?? null } : {}),
  });
}

export function ensureMiniDatasets(
  t: WithDatasets<Mini>,
  spec?: StudioSpec,
): DatasetRecord<Row[]> {
  const resolvedSpec = spec ?? t.surface?.[1]?.updateComponents?.components?.[0]?.spec;
  const primaryId = primaryMiniDatasetId(t);
  const isMcp = primaryId.startsWith("mcp:");
  const existing = validStoredDataset(t.datasets?.[primaryId]);
  const cap: Access = isMcp
    ? (existing?.requiredCapability ?? t.mcpConnector?.service ?? "local")
    : "local";
  const schema: DatasetSchema = resolvedSpec
    ? {
        ...buildMiniSchema(resolvedSpec),
        kind: existing?.schema.kind ?? "records",
      }
    : (existing?.schema ?? { kind: "records" });
  if (resolvedSpec) t.bindings = buildMiniBindings(resolvedSpec, primaryId, cap, isMcp);

  if (existing && (isMcp || Array.isArray(existing.data))) {
    if (isMcp) {
      t.rows =
        existing.status !== "revoked" && Array.isArray(existing.data)
          ? (existing.data as Row[])
          : [];
    } else if (!Array.isArray(t.rows) || t.rows !== existing.data) {
      if (
        Array.isArray(t.rows) &&
        t.rows.length &&
        (existing.data as Row[]).length === 0
      ) {
        existing.data = t.rows;
        existing.revision += 1;
        existing.updatedAt = new Date().toISOString();
      } else {
        t.rows = existing.data as Row[];
      }
    }
    existing.schema = schema;
    t.datasets = { ...(t.datasets ?? {}), [primaryId]: existing };
    return existing as DatasetRecord<Row[]>;
  }

  const rows = isMcp ? [] : Array.isArray(t.rows) ? t.rows : [];
  t.rows = rows;
  const ds = createDataset<Row[]>({
    datasetId: primaryId,
    source: (isMcp ? primaryId : "local") as DatasetSource,
    schema,
    requiredCapability: cap,
    data: isMcp ? undefined : rows,
    status: isMcp ? "idle" : "ready",
    revision: !isMcp && rows.length > 0 ? 1 : 0,
    updatedAt: !isMcp && rows.length > 0 ? new Date().toISOString() : null,
  });
  t.datasets = { ...(t.datasets ?? {}), [primaryId]: ds };
  return ds;
}

export function hydrateMiniMcpDataset(
  t: WithDatasets<Mini>,
  opts: {
    datasetId: string;
    source: DatasetSource;
    capability: ServiceCapability;
    rows: Row[];
    readKey: string;
    schemaKind: "workspaceFiles" | "githubItems" | "records";
  },
): DatasetRecord<Row[]> {
  const resolvedSpec = t.surface?.[1]?.updateComponents?.components?.[0]?.spec;
  const schema: DatasetSchema = resolvedSpec
    ? { ...buildMiniSchema(resolvedSpec), kind: opts.schemaKind }
    : { kind: opts.schemaKind };
  if (resolvedSpec)
    t.bindings = buildMiniBindings(resolvedSpec, opts.datasetId, opts.capability, true);
  const existing = validStoredDataset(t.datasets?.[opts.datasetId]) as
    DatasetRecord<Row[]> | undefined;
  const base =
    existing ??
    createDataset<Row[]>({
      datasetId: opts.datasetId,
      source: opts.source,
      schema,
      requiredCapability: opts.capability,
      status: "idle",
      revision: 0,
      updatedAt: null,
    });
  const ready = resolveDataset<Row[]>(beginDatasetLoad(base, opts.readKey), opts.rows, {
    readKey: opts.readKey,
    schema,
  });
  t.rows = opts.rows;
  t.datasets = { ...(t.datasets ?? {}), [opts.datasetId]: ready };
  dataChannel.emitDatasetUpdate(t.id, ready);
  return ready;
}

export function readMiniBinding(
  t: WithDatasets<Mini>,
  nodeId: "records" | "metrics" | "limit" | "chart" | "form" = "records",
): ResolvedBinding<Row[]> {
  ensureMiniDatasets(t);
  const datasetId = primaryMiniDatasetId(t);
  const isMcp = datasetId.startsWith("mcp:");
  const binding: DataBinding = t.bindings?.find((b) => b.nodeId === nodeId) ?? {
    bindingId: `bind:${nodeId}`,
    nodeId,
    slot: "records",
    datasetId,
    refreshable: isMcp,
    requiredCapability: isMcp ? (t.mcpConnector?.service ?? "local") : "local",
  };
  const resolved = resolveBinding<Row[]>(binding, t.datasets);
  const ephemeralRows = getEphemeralMiniRows(t.id);
  if (ephemeralRows) {
    return {
      ...resolved,
      status: "ready",
      data: ephemeralRows,
      revision: Math.max(resolved.revision, getEphemeralRevision(t.id)),
      revoked: false,
    };
  }
  return resolved;
}

export function syncMiniRowsDataset(
  t: WithDatasets<Mini>,
  rows: Row[],
  spec?: StudioSpec,
): DatasetRecord<Row[]> {
  const current = ensureMiniDatasets(t, spec);
  if (current.status === "revoked") {
    t.rows = [];
    return current;
  }
  t.rows = rows;
  const next = resolveDataset<Row[]>(current, rows, {
    schema: spec
      ? { ...buildMiniSchema(spec), kind: current.schema.kind }
      : current.schema,
  });
  t.datasets = { ...(t.datasets ?? {}), [current.datasetId]: next };
  dataChannel.emitDatasetUpdate(t.id, next);
  return next;
}

const flowBinding = (slot: FlowDatasetSlot): DataBinding => {
  const meta = FLOW_DATASET_META[slot];
  return {
    bindingId: `bind:${slot}`,
    nodeId: slot === "road" ? "routes" : slot,
    slot: meta.slot,
    datasetId: meta.datasetId,
    refreshable: true,
    requiredCapability: meta.capability,
  };
};

export const buildFlowBindings = (plan: Step[]): DataBinding[] =>
  assertPureBindings(
    plan.flatMap((step) =>
      step === "save"
        ? []
        : step === "routes"
          ? [flowBinding("routes"), flowBinding("road")]
          : [flowBinding(step)],
    ),
  );

export function flowReadKey(f: Flow, slot: FlowDatasetSlot): string {
  switch (slot) {
    case "inbox":
      return `mcp:mail:invites:${f.date}`;
    case "agenda":
      return `mcp:calendar:events:${f.date}`;
    case "routes":
      return `mcp:map:compare:${f.origin}->${f.place}`;
    case "road":
      return `mcp:road:driving:${f.origin}->${f.place}`;
    case "sheet":
      return "mcp:files:table";
  }
}

const FLOW_LEGACY_KEY: Record<FlowDatasetSlot, keyof Flow> = {
  inbox: "invites",
  agenda: "events",
  routes: "routes",
  road: "road",
  sheet: "rows",
};

function mirrorFlowLegacy<K extends FlowDatasetSlot>(
  f: Flow,
  slot: K,
  value: FlowSlotData[K] | undefined,
): void {
  const key = FLOW_LEGACY_KEY[slot];
  if (value !== undefined) {
    (f as Record<string, unknown>)[key] = value;
    return;
  }
  delete (f as Record<string, unknown>)[key];
  if (slot === "inbox") delete f.selected;
  else if (slot === "routes" && (f.via === "map" || !f.road)) {
    delete f.choice;
    if (f.via === "map") delete f.via;
  } else if (slot === "road" && f.via === "road") {
    delete f.choice;
    delete f.via;
  }
}

export function ensureFlowDatasets(f: WithDatasets<Flow>): DatasetMap {
  let plan: Step[] = [];
  try {
    plan = validateFlowSurface(f.id, f.buffer, f.surface);
  } catch {
    plan = [];
  }
  f.bindings = buildFlowBindings(plan);
  const datasets: DatasetMap = { ...(f.datasets ?? {}) };
  const slots: FlowDatasetSlot[] = plan.flatMap((s) =>
    s === "save" ? [] : s === "routes" ? ["routes", "road"] : [s],
  );
  for (const slot of slots) {
    const meta = FLOW_DATASET_META[slot];
    syncSlotDataset(datasets, {
      datasetId: meta.datasetId,
      source: meta.source,
      schema: meta.schema,
      requiredCapability: meta.capability,
      legacy: f[FLOW_LEGACY_KEY[slot]] as FlowSlotData[typeof slot] | undefined,
      readKey: flowReadKey(f, slot),
      mirror: (v) => mirrorFlowLegacy(f, slot, v),
    });
  }
  f.datasets = datasets;
  return datasets;
}

export function readFlowBinding<K extends FlowDatasetSlot>(
  f: WithDatasets<Flow>,
  slot: K,
): ResolvedBinding<FlowSlotData[K]> {
  ensureFlowDatasets(f);
  const datasetId = FLOW_DATASET_META[slot].datasetId;
  const binding = f.bindings?.find((b) => b.datasetId === datasetId) ?? flowBinding(slot);
  return resolveBinding<FlowSlotData[K]>(binding, f.datasets);
}

function updateFlowSlot<K extends FlowDatasetSlot>(
  f: WithDatasets<Flow>,
  slot: K,
  transform: (cur: DatasetRecord<FlowSlotData[K]>) => DatasetRecord<FlowSlotData[K]>,
): DatasetRecord<FlowSlotData[K]> {
  const datasets = ensureFlowDatasets(f);
  const id = FLOW_DATASET_META[slot].datasetId;
  const next = transform(datasets[id] as DatasetRecord<FlowSlotData[K]>);
  f.datasets = { ...datasets, [id]: next };
  mirrorFlowLegacy(f, slot, next.data);
  dataChannel.emitDatasetUpdate(f.id, next);
  return next;
}

export const beginFlowDataset = <K extends FlowDatasetSlot>(
  f: WithDatasets<Flow>,
  slot: K,
  readKey = flowReadKey(f, slot),
) => updateFlowSlot(f, slot, (cur) => beginDatasetLoad(cur, readKey));

export const resolveFlowDataset = <K extends FlowDatasetSlot>(
  f: WithDatasets<Flow>,
  slot: K,
  data: FlowSlotData[K],
  readKey = flowReadKey(f, slot),
) => updateFlowSlot(f, slot, (cur) => resolveDataset(cur, data, { readKey }));

export const failFlowDataset = <K extends FlowDatasetSlot>(
  f: WithDatasets<Flow>,
  slot: K,
  error: string,
  readKey = flowReadKey(f, slot),
) => updateFlowSlot(f, slot, (cur) => failDataset(cur, error, readKey));

export function resetFlowDataset<K extends FlowDatasetSlot>(
  f: WithDatasets<Flow>,
  slot: K,
): DatasetRecord<FlowSlotData[K]> {
  const datasets = ensureFlowDatasets(f);
  const meta = FLOW_DATASET_META[slot];
  if (!datasets[meta.datasetId]) {
    const fresh = createDataset<FlowSlotData[K]>({
      datasetId: meta.datasetId,
      source: meta.source,
      schema: meta.schema,
      requiredCapability: meta.capability,
      status: "idle",
    });
    f.datasets = { ...datasets, [meta.datasetId]: fresh };
    mirrorFlowLegacy(f, slot, undefined);
    return fresh;
  }
  return updateFlowSlot(f, slot, resetDataset);
}

const DISCOVER_VIEW_SLOTS: Record<View, readonly DiscoverDatasetSlot[]> = {
  repos: ["repos"],
  web: ["web"],
  shop: ["results"],
  nav: ["fromMatches", "toMatches", "trip"],
  mail: ["web"],
};

export function discoverSlotReadKey(
  mode: "live" | "mock",
  slot: DiscoverDatasetSlot,
  p: Panel,
): string | undefined {
  const key = (tool: string, args: unknown) => JSON.stringify([mode, { tool, args }]);
  switch (slot) {
    case "repos":
      return p.query ? key("repositories", { topic: p.query }) : undefined;
    case "web":
      return p.query.trim() ? key("webSearch", { q: p.query }) : undefined;
    case "results":
      return p.query.trim() ? key("products", { q: p.query, store: p.store }) : undefined;
    case "trip":
      return p.from.choice && p.to.choice
        ? key("planRoute", { from: p.from.choice.point, to: p.to.choice.point })
        : undefined;
    case "fromMatches":
      return p.from.q.trim() ? key("findPlace", { q: p.from.q }) : undefined;
    case "toMatches":
      return p.to.q.trim() ? key("findPlace", { q: p.to.q }) : undefined;
  }
}

const discoverBinding = (
  mode: "live" | "mock",
  slot: DiscoverDatasetSlot,
  readKey?: string,
): DataBinding => {
  const meta = DISCOVER_DATASET_META[slot];
  return {
    bindingId: `bind:${mode}:${slot}`,
    nodeId: meta.nodeId,
    slot: meta.slot,
    datasetId: discoverDatasetId(mode, slot),
    ...(readKey ? { readKey } : {}),
    refreshable: slot !== "fromMatches" && slot !== "toMatches",
    requiredCapability: "local",
  };
};

export const buildDiscoverBindings = (t: Discover): DataBinding[] =>
  assertPureBindings(
    (["live", "mock"] as const).flatMap((mode) =>
      DISCOVER_VIEW_SLOTS[t.view].map((slot) =>
        discoverBinding(mode, slot, t.datasets?.[discoverDatasetId(mode, slot)]?.readKey),
      ),
    ),
  );

function legacyDiscoverData<K extends DiscoverDatasetSlot>(
  p: Panel,
  slot: K,
): DiscoverSlotData[K] | undefined {
  const raw =
    slot === "fromMatches"
      ? p.from.matches
      : slot === "toMatches"
        ? p.to.matches
        : (p as Record<string, unknown>)[slot];
  return raw as DiscoverSlotData[K] | undefined;
}

function mirrorDiscoverLegacy<K extends DiscoverDatasetSlot>(
  p: Panel,
  slot: K,
  value: DiscoverSlotData[K] | undefined,
): void {
  if (slot === "fromMatches" || slot === "toMatches") {
    const place = slot === "fromMatches" ? p.from : p.to;
    if (value === undefined) delete place.matches;
    else place.matches = value as Data<"findPlace">;
  } else if (value === undefined) {
    delete (p as Record<string, unknown>)[slot];
  } else {
    (p as Record<string, unknown>)[slot] = value;
  }
}

const dataAt = (data: unknown): string | undefined =>
  data && typeof (data as { at?: string }).at === "string"
    ? (data as { at: string }).at
    : undefined;

export function ensureDiscoverDatasets(t: WithDatasets<Discover>): DatasetMap {
  const datasets: DatasetMap = { ...(t.datasets ?? {}) };
  for (const mode of ["live", "mock"] as const) {
    const panel = t[mode];
    for (const slot of DISCOVER_VIEW_SLOTS[t.view]) {
      const meta = DISCOVER_DATASET_META[slot];
      const legacy = legacyDiscoverData(panel, slot);
      syncSlotDataset(datasets, {
        datasetId: discoverDatasetId(mode, slot),
        source: meta.source,
        schema: meta.schema,
        requiredCapability: "local",
        legacy,
        readKey: discoverSlotReadKey(mode, slot, panel),
        mirror: (v) => mirrorDiscoverLegacy(panel, slot, v),
        updatedAt: dataAt(legacy),
        stale: !!panel.stale,
      });
    }
  }
  t.datasets = datasets;
  t.bindings = buildDiscoverBindings(t);
  return datasets;
}

export function readDiscoverBinding<K extends DiscoverDatasetSlot>(
  t: WithDatasets<Discover>,
  mode: "live" | "mock",
  slot: K,
): ResolvedBinding<DiscoverSlotData[K]> {
  ensureDiscoverDatasets(t);
  const id = discoverDatasetId(mode, slot);
  const binding =
    t.bindings?.find((b) => b.datasetId === id) ??
    discoverBinding(mode, slot, discoverSlotReadKey(mode, slot, t[mode]));
  return resolveBinding<DiscoverSlotData[K]>(binding, t.datasets);
}

function updateDiscoverSlot<K extends DiscoverDatasetSlot>(
  t: WithDatasets<Discover>,
  mode: "live" | "mock",
  slot: K,
  transform: (
    cur: DatasetRecord<DiscoverSlotData[K]>,
  ) => DatasetRecord<DiscoverSlotData[K]>,
  opts?: { staleMode?: "clear" | "fromData"; rebuildBindings?: boolean },
): DatasetRecord<DiscoverSlotData[K]> {
  const datasets = ensureDiscoverDatasets(t);
  const id = discoverDatasetId(mode, slot);
  const next = transform(datasets[id] as DatasetRecord<DiscoverSlotData[K]>);
  t.datasets = { ...datasets, [id]: next };
  mirrorDiscoverLegacy(t[mode], slot, next.data);
  if (opts?.staleMode === "clear") delete t[mode].stale;
  else if (opts?.staleMode === "fromData") {
    if (next.data !== undefined) t[mode].stale = true;
    else delete t[mode].stale;
  }
  if (opts?.rebuildBindings) t.bindings = buildDiscoverBindings(t);
  dataChannel.emitDatasetUpdate(t.id, next);
  return next;
}

export const beginDiscoverDataset = <K extends DiscoverDatasetSlot>(
  t: WithDatasets<Discover>,
  mode: "live" | "mock",
  slot: K,
  readKey = discoverSlotReadKey(mode, slot, t[mode]),
) => updateDiscoverSlot(t, mode, slot, (cur) => beginDatasetLoad(cur, readKey));

export const resolveDiscoverDataset = <K extends DiscoverDatasetSlot>(
  t: WithDatasets<Discover>,
  mode: "live" | "mock",
  slot: K,
  data: DiscoverSlotData[K],
  readKey = discoverSlotReadKey(mode, slot, t[mode]),
) =>
  updateDiscoverSlot(
    t,
    mode,
    slot,
    (cur) => resolveDataset(cur, data, { readKey, updatedAt: dataAt(data) }),
    { staleMode: "clear", rebuildBindings: true },
  );

export const failDiscoverDataset = <K extends DiscoverDatasetSlot>(
  t: WithDatasets<Discover>,
  mode: "live" | "mock",
  slot: K,
  error: string,
  readKey = discoverSlotReadKey(mode, slot, t[mode]),
) =>
  updateDiscoverSlot(t, mode, slot, (cur) => failDataset(cur, error, readKey), {
    staleMode: "fromData",
  });

export const resetDiscoverDataset = <K extends DiscoverDatasetSlot>(
  t: WithDatasets<Discover>,
  mode: "live" | "mock",
  slot: K,
) =>
  updateDiscoverSlot(t, mode, slot, resetDataset, {
    staleMode: "clear",
    rebuildBindings: true,
  });

export function revokeCapabilityInWorkspace(
  s: Workspace,
  capability: ServiceCapability,
  reason = "Authorization revoked",
): Array<{ taskId: string; datasetId: string }> {
  const affected: Array<{ taskId: string; datasetId: string }> = [];
  for (const task of s.tasks) {
    if (task.kind === "flow") ensureFlowDatasets(task);
    if (!task.datasets) continue;
    let changed = false;
    const nextMap: DatasetMap = { ...task.datasets };
    for (const [id, ds] of Object.entries(task.datasets)) {
      if (!dependsOnCapability(ds, capability)) continue;
      const revoked = revokeDataset(ds, reason);
      nextMap[id] = revoked;
      affected.push({ taskId: task.id, datasetId: id });
      changed = true;
      dataChannel.emitDatasetUpdate(task.id, revoked);
    }
    if (!changed) continue;
    task.datasets = nextMap;
    if (task.kind === "flow") {
      for (const slot of Object.keys(FLOW_DATASET_META) as FlowDatasetSlot[]) {
        if (FLOW_DATASET_META[slot].capability === capability)
          mirrorFlowLegacy(task, slot, undefined);
      }
    } else if (
      task.kind === "mini" &&
      nextMap[primaryMiniDatasetId(task)]?.status === "revoked"
    ) {
      task.rows = [];
    }
  }
  dataChannel.emitCapabilityRevoked(capability, affected, reason);
  return affected;
}

export function migrateWorkspaceDatasets(s: Workspace): Workspace {
  if (!Array.isArray(s.tasks)) return s;
  for (const task of s.tasks) {
    try {
      if (task.kind === "mini") ensureMiniDatasets(task);
      else if (task.kind === "flow") ensureFlowDatasets(task);
      else if (task.kind === "discover") ensureDiscoverDatasets(task);
    } catch {
      /* preserve fallback on malformed tasks */
    }
  }
  return s;
}

export function extractViewState(task: Task): TaskViewState | undefined {
  if (task.kind === "mini") {
    const ext = task as Mini & {
      hidden?: string[];
      density?: "compact" | "comfortable";
    };
    return {
      kind: "mini",
      month: task.month,
      filter: { ...task.filter },
      search: task.search,
      limit: task.limit,
      layout: task.layout,
      order: task.order,
      hidden: ext.hidden ? [...ext.hidden] : undefined,
      density: ext.density,
    };
  }
  if (task.kind === "flow") {
    return {
      kind: "flow",
      date: task.date,
      start: task.start,
      origin: task.origin,
      place: task.place,
      buffer: task.buffer,
      order: task.order,
      selectedInviteId: task.selected?.id,
      via: task.via,
    };
  }
  if (task.kind === "discover") {
    const p = task[task.mode];
    return {
      kind: "discover",
      view: task.view,
      mode: task.mode,
      query: p.query,
      count: p.count,
      fromQuery: p.from.q,
      toQuery: p.to.q,
      store: p.store,
      budget: p.budget,
      sort: p.sort,
      display: p.display ? { ...p.display } : undefined,
    };
  }
  return undefined;
}
