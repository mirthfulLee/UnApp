import { modelUi, startModelUi } from "./uiMetrics.ts";
import { patchIntent } from "./studioPatchSchema.ts";
import { advice } from "./routing.ts";
import { brief } from "./team.ts";
import { lang, tr } from "./i18n.ts";
import { scoped } from "./identity.ts";
import { notifyAuthRequired } from "./authClient.ts";
import { apiFetch } from "./desktopLinkClient.ts";
import { z } from "zod/v4";
import { composeIntent } from "./services.ts";
import { design, definition } from "./studio.ts";
import { archetypeIntent } from "./ui/archetypes.ts";
import { assertPureViewSpec } from "./ui/datasets.ts";
import { viewportClassSchema } from "./ui/responsive.ts";
import {
  SseLineParser,
  streamRevisionSchema,
  streamRunIdSchema,
  streamSurfaceIdSchema,
} from "./ui/stream.ts";
import { personalContext } from "./personal.ts";
import { discoveryIntent } from "./discover.ts";
import { attachmentWireSchema, MAX_ATTACHMENTS } from "./attachments.ts";
import { surfaceContextSchema } from "./surfaceContext.ts";
export type {
  InitialDatasetRow,
  PAQuestion,
  PAQuestionOption,
} from "./paQuestions.ts";
export type {
  ActivityStep,
  ActivityStepKind,
  ActivityStepStatus,
  ComputerUseLiveSnapshot,
  ComputerUseRecentAction,
  ComputerUseTargetElement,
  ExecutionTraceComputerUseSummary,
  HighlightOverlayBox,
  TaskExecutionTrace,
} from "./liveActivity.ts";
export type {
  CrossAppPrefetchedData,
  PAppComposition,
  PAppEntityRating,
  PAppEntitySpec,
  PAppScenarioPick,
  ResearchVenueRecommendation,
} from "./crossAppResearchTypes.ts";
export type {
  RoutineCadence,
  RoutineConfigInput,
  RoutineOutcome,
  RoutineSseEvent,
  TaskRoutine,
} from "./routines.ts";
export type {
  CanvasExportFormat,
  DeliverableArtifactMeta,
  DeliverablePayload,
  ExportableDeliverableFormat,
} from "./deliverables.ts";

export const providers = ["codex"] as const;
export type Provider = (typeof providers)[number];
export type Mode = Provider | "demo";
export const reasoningEfforts = ["low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = (typeof reasoningEfforts)[number];
export const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/;

export function normalizeModelOverride(raw?: string | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "default") return undefined;
  return SAFE_MODEL_ID_RE.test(trimmed) ? trimmed : undefined;
}

export function normalizeEffortOverride(
  raw?: string | null,
): ReasoningEffort | undefined {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim().toLowerCase();
  return (reasoningEfforts as readonly string[]).includes(normalized)
    ? (normalized as ReasoningEffort)
    : undefined;
}

export const modelCatalogEntrySchema = z.strictObject({
  id: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(120),
  isDefault: z.boolean().optional(),
  efforts: z.array(z.enum(reasoningEfforts)).max(8).optional(),
  defaultEffort: z.enum(reasoningEfforts).optional(),
});
export type ModelCatalogEntry = z.infer<typeof modelCatalogEntrySchema>;

export const agentModelCatalogSchema = z.strictObject({
  agentId: z.string().trim().min(1).max(48),
  models: z.array(modelCatalogEntrySchema).max(128),
  defaultModelId: z.string().trim().min(1).max(120).optional(),
  defaultEffort: z.enum(reasoningEfforts).optional(),
  supportsEffort: z.boolean(),
  source: z.enum(["live", "cache", "fallback"]).optional(),
});
export type AgentModelCatalog = z.infer<typeof agentModelCatalogSchema>;

export type UsageRange = "today" | "7d" | "30d";
export type AgentQuotaStatus = "ok" | "not-reported" | "unavailable";

export type AgentQuotaWindow = {
  id: string;
  label: string;
  usedPercent: number;
  windowMinutes?: number;
  resetsAt: number | null;
  group?: string;
};

export type AgentTokenUsageSummary = {
  range: UsageRange;
  requests: number;
  errorRequests?: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  totalTokens: number;
  totalDurationMs?: number;
  lastUsedAt: number | null;
};

export type HostCliUsageSummary = {
  range: UsageRange;
  sessions: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
  lastUsedAt: number | null;
};

export type AgentUsageEntry = {
  agentId: string;
  label: string;
  available: boolean;
  quotaStatus: AgentQuotaStatus;
  planLabel?: string;
  windows: AgentQuotaWindow[];
  unappUsage: AgentTokenUsageSummary;
  hostCliUsage?: HostCliUsageSummary;
  updatedAt: number;
};

export type AgentsUsageSnapshot = {
  range: UsageRange;
  generatedAt: number;
  cached: boolean;
  agents: AgentUsageEntry[];
};

export const streamProviders = [
  "codex",
  "antigravity",
  "acp",
  "ag-ui",
  "openai-compatible",
  "demo-stream",
] as const;
export type StreamProviderId = (typeof streamProviders)[number];

export const streamModeKey = scoped("personal-agent.stream.1");
export const modeKey = scoped("personal-agent.model.2");
export function savedMode(): Mode {
  if (!isTestDemoUiEnabled()) return "codex";
  try {
    return localStorage.getItem(modeKey) === "codex" ? "codex" : "demo";
  } catch {
    return "demo";
  }
}
export type StreamMode = "off" | "stream" | "demo-stream";
const STREAM_FAULTS = new Set([
  "none",
  "out_of_order",
  "duplicate",
  "abort",
  "error",
  "malicious",
]);
type StreamFault =
  "none" | "out_of_order" | "duplicate" | "abort" | "error" | "malicious";

export function isTestDemoUiEnabled(): boolean {
  try {
    if (typeof document !== "undefined") {
      const meta = document.querySelector<HTMLMetaElement>(
        'meta[name="unapp-test-demo"]',
      );
      return meta?.content === "1";
    }
  } catch {
    /* ignore */
  }
  return false;
}

export function savedStreamMode(): StreamMode {
  const demoAllowed = isTestDemoUiEnabled();
  try {
    if (typeof location !== "undefined" && location.search) {
      const q = new URLSearchParams(location.search).get("stream");
      if (q === "demo-stream") return demoAllowed ? "demo-stream" : "stream";
      if (q === "1" || q === "true" || q === "stream") return "stream";
      if (q === "0" || q === "off") return "off";
    }
    const raw =
      typeof localStorage !== "undefined" ? localStorage.getItem(streamModeKey) : null;
    if (raw === "demo-stream") return demoAllowed ? "demo-stream" : "stream";
    if (raw === "stream" || raw === "off") return raw;
  } catch {
    /* ignore storage errors */
  }
  return "stream";
}

export function saveStreamMode(next: StreamMode) {
  try {
    localStorage.setItem(streamModeKey, next);
  } catch {
    /* ignore storage errors */
  }
}

export function savedStreamParams(): { delayMs?: number; fault?: StreamFault } {
  try {
    if (typeof location === "undefined" || !location.search) return {};
    const params = new URLSearchParams(location.search);
    const out: { delayMs?: number; fault?: StreamFault } = {};
    const d = params.get("delayMs");
    if (d !== null && /^\d+$/.test(d) && Number(d) <= 2000) out.delayMs = Number(d);
    const f = params.get("fault");
    if (f && STREAM_FAULTS.has(f)) out.fault = f as StreamFault;
    return out;
  } catch {
    return {};
  }
}

export const labels = {
  codex: "Codex",
  get demo() {
    return tr("本地演示");
  },
};
export const accessSchema = z.strictObject({
  available: z.boolean(),
  detail: z.string().max(150),
});
export type Access = z.infer<typeof accessSchema>;

export const providerStatusSchema = z.strictObject({
  id: z.enum(streamProviders),
  available: z.boolean(),
  detail: z.string().max(150),
  streamingOps: z.boolean(),
});
export type ProviderStatusInfo = z.infer<typeof providerStatusSchema>;

export const acpStatusSummarySchema = z.strictObject({
  available: z.boolean(),
  detail: z.string().max(150),
  activeAgentId: z.string().max(48),
  installedCount: z.int().nonnegative().max(64),
  installedAgents: z.array(z.string().max(48)).max(64),
});
export type AcpStatusSummaryInfo = z.infer<typeof acpStatusSummarySchema>;

export const agentCapabilitiesSchema = z.strictObject({
  streaming: z.boolean(),
  jsonSchema: z.boolean(),
  attachments: z.boolean(),
  readOnlyIsolation: z.enum(["protocol", "sandbox", "endpoint", "offline"]),
});
export type AgentCapabilitiesInfo = z.infer<typeof agentCapabilitiesSchema>;

export const unifiedAgentStatusSchema = z.strictObject({
  id: z.string().max(48),
  name: z.string().max(64),
  vendor: z.string().max(64),
  category: z.enum(["subscription", "protocol", "demo"]),
  kind: z.enum([
    "acp",
    "codex",
    "claude",
    "openai-compatible",
    "ag-ui",
    "acp-custom",
    "demo",
  ]),
  available: z.boolean(),
  detectedTransport: z
    .enum([
      "acp",
      "app-server",
      "codex-exec",
      "claude-cli",
      "agy-cli",
      "http-sse",
      "ag-ui",
      "offline-demo",
    ])
    .nullable(),
  transports: z
    .array(
      z.enum([
        "acp",
        "app-server",
        "codex-exec",
        "claude-cli",
        "agy-cli",
        "http-sse",
        "ag-ui",
        "offline-demo",
      ]),
    )
    .max(8),
  capabilities: agentCapabilitiesSchema,
  detail: z.string().max(150),
  resolvedCommand: z.string().max(200).optional(),
  installHint: z.string().max(240).optional(),
});
export type UnifiedAgentStatusInfo = z.infer<typeof unifiedAgentStatusSchema>;

export const statuses = z.strictObject({
  activeAgentId: z.string().max(48).optional(),
  defaultAgentId: z.string().max(48).optional(),
  enabledAgentIds: z.array(z.string().max(48)).max(64).optional(),
  allowedLocalDirs: z.array(z.string().max(1024)).max(16).optional(),
  agents: z.array(unifiedAgentStatusSchema).max(64).optional(),
  codex: accessSchema,
  antigravity: accessSchema.optional(),
  acp: acpStatusSummarySchema.optional(),
  provider: providerStatusSchema.optional(),
  providers: z.partialRecord(z.enum(streamProviders), providerStatusSchema).optional(),
});

const text = z
  .string()
  .trim()
  .min(1)
  .max(280)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const day = z.iso.date().regex(/^(19|20|21)/);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const index = z.number().int().min(1).max(100);
const minutes = z.number().int().min(1).max(1439);
const slot = z.strictObject({ date: day, start: time, end: time });
const items = z.array(text).min(1).max(20);

export const backendContextUsageSchema = z.strictObject({
  usedTokens: z.number().int().nonnegative().max(10_000_000),
  maxTokens: z.number().int().positive().max(10_000_000),
  ratio: z.number().min(0).max(1),
  estimated: z.boolean().optional(),
});
export type BackendContextUsage = z.infer<typeof backendContextUsageSchema>;

export const backendSessionSchema = z.strictObject({
  agentId: z.string().trim().min(1).max(48),
  sessionId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9._:/-]+$/),
  turnCount: z.number().int().nonnegative().max(10_000).optional(),
  updatedAt: z.number().int().nonnegative().optional(),
  contextUsage: backendContextUsageSchema.optional(),
});
export type BackendSessionRef = z.infer<typeof backendSessionSchema>;

export const backendSessionHintSchema = z.strictObject({
  agentId: z.string().trim().min(1).max(48),
  sessionId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9._:/-]+$/),
  turnCount: z.number().int().nonnegative().max(10_000).optional(),
  usedTokens: z.number().int().nonnegative().max(10_000_000).optional(),
});
export type BackendSessionHint = z.infer<typeof backendSessionHintSchema>;

export const openuiContextSchema = z.strictObject({
  program: z.string().max(20_000).optional(),
  markdown: z.string().max(12_000).optional(),
  state: z.record(z.string(), z.unknown()).optional(),
  activeScenario: z.string().max(120).optional(),
});
export type OpenUIRequestContext = z.infer<typeof openuiContextSchema>;

export const command = z.strictObject({
  lang: z.enum(["en", "zh"]).default("en"),
  viewport: viewportClassSchema.optional(),
  personal: personalContext.optional(),
  surfaceContext: surfaceContextSchema.optional(),
  openuiContext: openuiContextSchema.optional(),
  attachments: z.array(attachmentWireSchema).max(MAX_ATTACHMENTS).optional(),
  harness: z
    .strictObject({
      toolGuidance: z.array(text).max(8),
      defaultCollaboration: z.enum(["solo", "suggest-readonly"]).optional(),
    })
    .optional(),
  provider: z.enum(providers),
  paId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/)
    .optional(),
  pappId: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/)
    .optional(),
  backendSession: backendSessionHintSchema.optional(),
  agentId: z.string().trim().max(48).optional(),
  modelId: z
    .string()
    .trim()
    .regex(SAFE_MODEL_ID_RE)
    .optional(),
  effort: z.enum(reasoningEfforts).optional(),
  localDir: z.string().trim().min(1).max(1024).optional(),
  enableSnapshots: z.boolean().optional(),
  routing: z.enum(["assess", "solo"]).optional(),
  app: definition.optional(),
  text: z
    .string()
    .trim()
    .min(1)
    .max(280)
    .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v.replace(/\r?\n/g, ""))),
  today: day,
  activePlan: index.nullable(),
  activeList: index.nullable(),
  plans: z
    .array(
      z.strictObject({ title: text, original: slot.nullable(), draft: slot.nullable() }),
    )
    .max(100),
  lists: z
    .array(
      z.strictObject({
        title: text,
        items: z
          .array(
            z.strictObject({ label: text, done: z.boolean(), important: z.boolean() }),
          )
          .max(100),
      }),
    )
    .max(100),
});

export const streamOptionsSchema = z.strictObject({
  runId: streamRunIdSchema.optional(),
  surfaceId: streamSurfaceIdSchema.optional(),
  baseRevision: streamRevisionSchema.optional(),
  delayMs: z.number().int().min(0).max(2000).optional(),
  fault: z
    .enum(["none", "out_of_order", "duplicate", "abort", "error", "malicious"])
    .optional(),
});
export const streamCommand = command.omit({ provider: true }).extend({
  provider: z.enum(streamProviders),
  stream: streamOptionsSchema.optional(),
});
export type StreamCommand = z.infer<typeof streamCommand>;

export const assignment = z.strictObject({
  lang: z.enum(["en", "zh"]),
  brief,
  personal: personalContext,
});
export type Assignment = z.infer<typeof assignment>;
export type Command = z.infer<typeof command>;

export const creationResult = z.strictObject({
  intent: z.union([
    advice,
    discoveryIntent,
    archetypeIntent,
    design,
    composeIntent,
    z.strictObject({
      action: z.literal("schedule"),
      title: text,
      date: day,
      start: time,
      minutes,
    }),
    z.strictObject({
      action: z.literal("move"),
      plan: index,
      date: day,
      start: time,
      minutes,
    }),
    z.strictObject({
      action: z.literal("option"),
      option: z.number().int().min(1).max(2),
    }),
    z.strictObject({
      action: z.literal("createList"),
      title: text,
      items: z.array(text).max(20),
    }),
    z.strictObject({ action: z.literal("add"), list: index, items }),
    z.strictObject({
      action: z.enum(["done", "undo", "star", "unstar"]),
      list: index,
      item: index,
    }),
    z.strictObject({ action: z.literal("openList"), list: index }),
    z.strictObject({ action: z.literal("openPlan"), plan: index }),
    z.strictObject({
      action: z.literal("clarify"),
      reason: z.enum(["ambiguous", "time", "unsupported", "confirm"]),
    }),
  ]),
});
export const revisionResult = z.strictObject({
  intent: z.union([
    patchIntent,
    z.strictObject({
      action: z.literal("clarify"),
      reason: z.enum(["ambiguous", "unsupported"]),
    }),
  ]),
});
export const result = z.union([creationResult, revisionResult]);
export type Intent = z.infer<typeof result>["intent"];

const PURE_INTENT_ACTIONS = new Set(["design", "archetype", "patch", "compose"]);
export function parsePureIntent(raw: unknown): Intent {
  const parsed = result.parse(raw).intent;
  if (PURE_INTENT_ACTIONS.has(parsed.action))
    assertPureViewSpec(parsed, "ModelIntent:" + parsed.action);
  return parsed;
}

export const messages = {
  get offline() {
    return tr("部署机上的 Codex 服务不可用，请检查本机服务。");
  },
  get timeout() {
    return tr("模型请求超时，未应用改动。");
  },
  get invalid() {
    return tr("模型没有返回有效指令，未应用改动。");
  },
  get failed() {
    return tr("Codex 调用失败，请检查 WSL 上的服务商配置、网络与额度。");
  },
  get limit() {
    return tr("当前客户端额度不足或请求受限。");
  },
  get login() {
    return tr("服务商未接受当前认证，请检查 WSL 的 Codex 配置。");
  },
  get unavailable() {
    return tr("WSL 的 Codex 客户端或工具隔离检查未通过，未应用改动。");
  },
  get busy() {
    return tr("Codex 正在处理其他请求，请稍后再试。");
  },
  get input() {
    return tr("输入、时间或工作区大小超出范围，请检查后重试。");
  },
};
export type Failure = keyof typeof messages;
export const failure = z.strictObject({
  error: z.enum(Object.keys(messages) as [Failure, ...Failure[]]),
});
export const maxBytes = 48 * 1024;

async function fetchBridge(
  url: string,
  data: unknown,
  signal: AbortSignal,
  metricId?: string,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const body = JSON.stringify(data);
  if (new TextEncoder().encode(body).length > maxBytes) throw Error(messages.input);
  if (metricId) startModelUi(metricId);
  return apiFetch(url, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    signal,
    headers: {
      "Content-Type": "application/json",
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
      ...extraHeaders,
    },
    body,
  })
    .then((res) => {
      if (res.status === 401) notifyAuthRequired();
      return res;
    })
    .catch(() => {
      if (metricId) modelUi(metricId, null);
      throw Error(signal.aborted ? messages.timeout : messages.offline);
    });
}

async function readBridgeJson(response: Response, metricId?: string): Promise<unknown> {
  if (metricId) modelUi(metricId, response.headers.get("X-Unapp-Usage"));
  const value: unknown = await response.json().catch(() => {
    throw Error(messages.offline);
  });
  const err = failure.safeParse(value);
  if (err.success) throw Error(messages[err.data.error]);
  if (!response.ok) throw Error(messages.failed);
  return value;
}

export async function post(
  path: "coordinate" | "delegate" | "status" | "intent" | "mcp" | "reflect",
  data: unknown,
  signal: AbortSignal,
  metricId?: string,
) {
  return readBridgeJson(
    await fetchBridge("/api/" + path, data, signal, metricId),
    metricId,
  );
}

export async function fetchAgentModels(
  agentId: string,
  signal?: AbortSignal,
  opts?: { refresh?: boolean },
): Promise<AgentModelCatalog> {
  const qs = new URLSearchParams({ agentId });
  if (opts?.refresh) qs.set("refresh", "1");
  const response = await apiFetch(`/api/agents/models?${qs.toString()}`, {
    method: "GET",
    credentials: "same-origin",
    redirect: "error",
    signal,
    headers: {
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
  });
  if (response.status === 401) {
    notifyAuthRequired();
    throw Error(messages.login);
  }
  if (!response.ok) throw Error(messages.failed);
  const json: unknown = await response.json();
  return agentModelCatalogSchema.parse(json);
}

export async function fetchAgentsUsage(
  signal?: AbortSignal,
  opts?: { range?: UsageRange; refresh?: boolean },
): Promise<AgentsUsageSnapshot> {
  const qs = new URLSearchParams();
  if (opts?.range) qs.set("range", opts.range);
  if (opts?.refresh) qs.set("refresh", "1");
  const q = qs.toString();
  const response = await apiFetch(`/api/agents/usage${q ? `?${q}` : ""}`, {
    method: "GET",
    credentials: "same-origin",
    redirect: "error",
    signal,
    headers: {
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
  });
  if (response.status === 401) {
    notifyAuthRequired();
    throw Error(messages.login);
  }
  if (!response.ok) throw Error(messages.failed);
  return (await response.json()) as AgentsUsageSnapshot;
}

export async function evictBackendSessions(
  payload: {
    pappId?: string;
    agentId?: string;
    sessionId?: string;
    clearAll?: boolean;
  },
): Promise<void> {
  try {
    await apiFetch("/api/sessions/evict", {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-Personal-Agent": "1",
        "X-UnApp-Language": lang,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    /* best-effort background session cleanup */
  }
}

export type StreamPostResult =
  { fallback: true } | { fallback: false; completed: boolean; json?: unknown };

export async function postStream(
  data: StreamCommand,
  onEvent: (raw: unknown) => void,
  signal: AbortSignal,
  metricId?: string,
  query = "",
): Promise<StreamPostResult> {
  const trackedId = data.provider !== "demo-stream" ? metricId : undefined;
  const response = await fetchBridge(
    "/api/intent/stream" + (query ? `?${query}` : ""),
    data,
    signal,
    trackedId,
    { Accept: "text/event-stream" },
  );
  if ([404, 405, 501].includes(response.status)) {
    if (trackedId) modelUi(trackedId, "none");
    return { fallback: true };
  }
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    return {
      fallback: false,
      completed: true,
      json: await readBridgeJson(response, trackedId),
    };
  }
  if (!response.ok || !response.body) {
    if (trackedId) modelUi(trackedId, null);
    throw Error(messages.failed);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseLineParser();
  let measuredUsage: string | null = response.headers.get("X-Unapp-Usage");

  const dispatchMessage = (rawData: string) => {
    const trimmed = rawData.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as Record<string, unknown>).type === "commit" &&
      typeof (parsed as Record<string, unknown>).usage === "string"
    )
      measuredUsage = (parsed as Record<string, unknown>).usage as string;
    onEvent(parsed);
  };

  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const msg of parser.push(decoder.decode(value, { stream: true })))
        dispatchMessage(msg.data);
    }
    if (!signal.aborted) {
      for (const msg of parser.push(decoder.decode()).concat(parser.flush()))
        dispatchMessage(msg.data);
    }
  } catch {
    if (trackedId) modelUi(trackedId, null);
    throw Error(signal.aborted ? messages.timeout : messages.offline);
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
  }
  if (trackedId) modelUi(trackedId, measuredUsage ?? "none");
  return { fallback: false, completed: !signal.aborted };
}
