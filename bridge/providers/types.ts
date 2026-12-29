import { normalizeStudioNavigationPatchOp } from "../../src/ui/navigation.ts";
import type { Request as Collaboration } from "../../src/collaboration.ts";
import type { Batch } from "../../src/reflection.ts";
import type {
  Assignment,
  BackendSessionRef,
  Command,
  InitialDatasetRow,
  Intent,
  PAQuestion,
} from "../../src/protocol.ts";
import type { BridgeInferData } from "../codex.ts";
import type { ViewportClass } from "../../src/ui/responsive.ts";
import {
  streamEventSchema,
  validateStreamOp,
  type StreamEvent,
  type StreamOp,
} from "../../src/ui/stream.ts";
import type {
  ActivityStep,
  ComputerUseLiveSnapshot,
} from "../../src/liveActivity.ts";
import { MINI_RECORDS_DATASET_ID } from "../../src/data/store.ts";

export type ModelProviderId =
  | "codex"
  | "antigravity"
  | "acp"
  | "ag-ui"
  | "openai-compatible"
  | "demo-stream";
export type ModelProviderCapabilities = { readonly streamingOps: boolean };
export type ProviderStatus = {
  id: ModelProviderId;
  available: boolean;
  detail: string;
  streamingOps: boolean;
};
export type StreamFaultMode =
  "none" | "out_of_order" | "duplicate" | "abort" | "error" | "malicious";
export type StreamContext = {
  runId: string;
  surfaceId: string;
  baseRevision: number;
  lang: "en" | "zh";
  viewport?: ViewportClass;
  delayMs?: number;
  fault?: StreamFaultMode;
  onBackendSession?: (session: BackendSessionRef) => void;
  onActivityStep?: (step: ActivityStep) => void;
  onComputerUseLive?: (snapshot: ComputerUseLiveSnapshot) => void;
  internalBridge?: {
    url: string;
    token: string;
    taskId: string;
    runId: string;
  };
};
export type StreamEmit = (event: StreamEvent) => void;

export interface ModelProvider {
  readonly id: ModelProviderId;
  readonly capabilities: ModelProviderCapabilities;
  status(signal: AbortSignal): Promise<ProviderStatus>;
  infer(
    data: BridgeInferData,
    signal: AbortSignal,
    reportUsage?: (header: string) => void,
  ): Promise<unknown>;
  inferStream(
    data: Command,
    ctx: StreamContext,
    emit: StreamEmit,
    signal: AbortSignal,
    reportUsage?: (header: string) => void,
  ): Promise<void>;
}

const LOCAL_RECORDS_BINDING = {
  bindingId: "mini:records",
  nodeId: "records",
  slot: "rows",
  datasetId: MINI_RECORDS_DATASET_ID,
  requiredCapability: "local" as const,
};

export function intentToStreamEvents(
  intent: Intent,
  ctx: StreamContext,
  provider: ModelProviderId,
  usage?: string,
  extras?: {
    initialRows?: InitialDatasetRow[];
    paQuestions?: PAQuestion[];
    paNote?: string;
  },
): StreamEvent[] {
  const events: StreamEvent[] = [];
  let seq = 0;
  const env = () => ({
    runId: ctx.runId,
    surfaceId: ctx.surfaceId,
    baseRevision: ctx.baseRevision,
    seq: ++seq,
  });
  const push = (ev: StreamEvent) => {
    events.push(streamEventSchema.parse(ev));
  };
  const pushOp = (op: StreamOp) =>
    push({ type: "op", ...env(), op: validateStreamOp(op) });
  const commit = (extra?: { intent?: Intent }) =>
    push({
      type: "commit",
      ...env(),
      ...(usage ? { usage } : {}),
      ...(extras?.initialRows?.length ? { initialRows: extras.initialRows } : {}),
      ...(extras?.paQuestions?.length ? { paQuestions: extras.paQuestions } : {}),
      ...(extras?.paNote ? { paNote: extras.paNote } : {}),
      ...extra,
    });

  if (intent.action === "design") {
    const s = intent.spec;
    push({ type: "start", ...env(), mode: "create", provider, title: s.title });
    const firstRequired = s.fields.find((f) => f.required) ?? s.fields[0];
    pushOp({
      op: "initSkeleton",
      title: s.title,
      layout: s.layout,
      fields: [firstRequired],
    });
    for (const f of s.fields)
      if (f.id !== firstRequired.id) pushOp({ op: "addField", field: f });
    if (s.filters.length || s.month)
      pushOp({ op: "setFilters", filters: s.filters, month: s.month });
    pushOp({ op: "bindDataset", binding: LOCAL_RECORDS_BINDING });
    for (const m of s.metrics) pushOp({ op: "addMetric", metric: m });
    if (s.chart) pushOp({ op: "setChart", chart: s.chart });
    if (s.limit) pushOp({ op: "setLimit", limit: s.limit });
    if (s.progress) pushOp({ op: "setProgress", progress: s.progress });
    commit();
    return events;
  }

  if (intent.action === "archetype") {
    push({
      type: "start",
      ...env(),
      mode: "create",
      provider,
      archetype: intent.archetype.id,
      ...(intent.archetype.title ? { title: intent.archetype.title } : {}),
    });
    pushOp({ op: "setArchetype", archetype: intent.archetype, lang: ctx.lang });
    pushOp({ op: "bindDataset", binding: LOCAL_RECORDS_BINDING });
    commit();
    return events;
  }

  if (intent.action === "patch") {
    push({ type: "start", ...env(), mode: "patch", provider });
    for (const patch of intent.ops) {
      if (
        patch.op === "upsertView" ||
        patch.op === "upsertOverlay" ||
        patch.op === "setViewAction"
      ) {
        const norm = normalizeStudioNavigationPatchOp(patch);
        if (norm.op === "upsertView") pushOp({ op: "defineView", view: norm.view });
        else if (norm.op === "upsertOverlay")
          pushOp({ op: "defineOverlay", overlay: norm.overlay });
        else
          pushOp({
            op: "setViewAction",
            viewId: norm.viewId,
            trigger: norm.trigger,
          });
      } else {
        pushOp({ op: "applyPatch", patch });
      }
    }
    commit({ intent });
    return events;
  }

  push({ type: "start", ...env(), mode: "create", provider });
  commit({ intent });
  return events;
}
