import type { Flight } from "./coordinate.ts";
import { extensions, type ExtensionRegistry } from "./extensions/index.ts";
import { scoped } from "./identity.ts";
import { lang, tr, local } from "./i18n.ts";
import { AbstractAgent } from "@ag-ui/client";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/core";
import { Observable } from "rxjs";
import type { route as routeTemplateFn } from "./templates.ts";
const loadTemplates = () => import("./templates.ts");
import {
  countOpUi,
  markCommitUi,
  markFirstBindUi,
  markFirstOpUi,
  markUi,
  type UiPath,
} from "./uiMetrics.ts";
import { localPatch } from "./studioPatch.ts";
const loadIntents = () => import("./intents.ts");
import {
  backendContextUsageSchema,
  backendSessionSchema,
  messages,
  normalizeEffortOverride,
  normalizeModelOverride,
  parsePureIntent,
  post,
  postStream,
  result,
  savedStreamMode,
  savedStreamParams,
  type BackendContextUsage,
  type BackendSessionRef,
  type Failure,
  type InitialDatasetRow,
  type Intent,
  type PAQuestion,
  type ReasoningEffort,
  type StreamCommand,
  type StreamMode,
  type StreamProviderId,
} from "./protocol.ts";
const loadCommand = () => import("./command.ts");
import {
  active,
  blankWorkspace,
  isCurrentSchemaWorkspace,
  openTask,
  uid,
  type CanvasTask,
  type Workspace,
} from "./model.ts";
import type { ExtractedRoutineIntent } from "./routines.ts";
import { localGoal } from "./services.ts";
import { migrate } from "./scenes.ts";
import { buildProvisionalMini, tree, type Mini } from "./studio.ts";
import {
  makeArchetypeSelection,
  compileArchetype,
} from "./ui/archetypes.ts";
import {
  routeAttachmentArchetype,
  setEphemeralMiniRows,
  toWireAttachment,
  type DraftAttachment,
} from "./attachments.ts";
import type { LiveSurfaceState } from "./surfaceContext.ts";
import { stripControlMarkup } from "./ui/guards.ts";
import {
  beginDiscoverDataset,
  ensureMiniDatasets,
  failDiscoverDataset,
  readMiniBinding,
  resolveDiscoverDataset,
  syncMiniRowsDataset,
  type DiscoverDatasetSlot,
} from "./data/store.ts";
import {
  applyStreamEvent,
  createStreamSession,
  finalizeStreamSpec,
  projectDraftSpec,
  type DirtyStateTracker,
  type StreamFinalized,
} from "./ui/stream.ts";
import {
  localDiscovery,
  adjustProjects,
  inputs,
  outputs,
  term,
  type Discover,
  type Tool,
  type Data,
} from "./discover.ts";
import type { PAppAction } from "./pappContract.ts";
import type { CrossAppPrefetchedData } from "./crossAppResearchTypes.ts";
import type { EvolutionMeta } from "./pappMorphCore.ts";
import { buildActiveSurfaceContext } from "./surfaceContext.ts";
import {
  buildBoundedExecutionTrace,
  shouldPersistExecutionTrace,
  type ActivityStep,
  type ComputerUseLiveSnapshot,
  type TaskExecutionTrace,
} from "./liveActivity.ts";
import type { PendingApprovalProposalDto } from "./taskRunnerClient.ts";
import {
  detectOpenUIEvolutionMode,
  stripOpenUIModeDirective,
  type DetectedOpenUIEvolutionMode,
  type OpenUICanvasEvolutionMode,
} from "./openui/modeDirective.ts";
import type { z } from "zod/v4";

export async function lookup<T extends Tool>(
  task: Discover,
  tool: T,
  args: z.infer<(typeof inputs)[T]>,
  signal: AbortSignal,
): Promise<Data<T>> {
  const raw = await post(
    "mcp",
    {
      workspace: task.id,
      action: { op: "lookup", tool, mode: task.mode, args: inputs[tool].parse(args) },
    },
    AbortSignal.any([signal, AbortSignal.timeout(24000)]),
  );
  if (
    raw &&
    typeof raw === "object" &&
    "problem" in raw &&
    typeof raw.problem === "string"
  )
    throw Error(raw.problem);
  if (!raw || typeof raw !== "object" || !("value" in raw))
    throw Error(tr("服务未返回结果"));
  return outputs[tool].parse(raw.value) as Data<T>;
}

export type Review = { review: string; next: Workspace };
export type Outcome = {
  paused?: boolean;
  error?: string;
  pending?: Review;
  cancelled?: boolean;
};
export type StreamPreviewState = {
  task: Mini | CanvasTask;
  opCount: number;
  provider?: string;
  progressLabel?: string;
  canvasMode?: DetectedOpenUIEvolutionMode;
};
export type CanvasCommitData = {
  mode: "openui" | "markdown";
  openuiProgram?: string;
  markdown?: string;
  title?: string;
  canvasMode?: OpenUICanvasEvolutionMode;
  executionTrace?: TaskExecutionTrace;
};
export type PendingTemplateCache = {
  plan: NonNullable<Awaited<ReturnType<typeof routeTemplateFn>>>;
  intent: Intent;
  taskId: string;
};

const loadPaQuestions = () => import("./paQuestions.ts");
const loadOpenUIRuntime = () => import("./openui/runtime.ts");

async function parseResponseMeta(value: unknown): Promise<{
  research?: CrossAppPrefetchedData;
  pappActions: PAppAction[];
  initialRows?: InitialDatasetRow[];
  paQuestions?: PAQuestion[];
  paNote?: string;
  evolutionMeta?: EvolutionMeta;
  backendSession?: BackendSessionRef;
  contextUsage?: BackendContextUsage;
}> {
  let research: CrossAppPrefetchedData | undefined;
  let pappActions: PAppAction[] = [];
  let initialRows: InitialDatasetRow[] | undefined;
  let paQuestions: PAQuestion[] | undefined;
  let paNote: string | undefined;
  let evolutionMeta: EvolutionMeta | undefined;
  let backendSession: BackendSessionRef | undefined;
  let contextUsage: BackendContextUsage | undefined;
  if (value && typeof value === "object") {
    const r = value as Record<string, unknown>;
    if (r.research !== undefined) {
      research = (await import("./crossAppHydrate.ts")).parseCrossAppResearchData(r.research);
    }
    if (r.pappActions !== undefined) {
      pappActions = (await import("./pappContract.ts")).parsePAppActions(r.pappActions);
    }
    if (r.initialRows !== undefined || r.paQuestions !== undefined || research?.paQuestions !== undefined) {
      const pa = await loadPaQuestions();
      if (r.initialRows !== undefined) {
        const rows = pa.sanitizeInitialRows(r.initialRows);
        if (rows.length) initialRows = rows;
      }
      const q = pa.normalizePaQuestions(r.paQuestions ?? research?.paQuestions, lang);
      if (q.length) paQuestions = q;
    }
    if (!paQuestions?.length) {
      const rawNote = typeof r.paNote === "string" ? r.paNote : research?.paNote;
      const cleanNote = rawNote?.trim().slice(0, 140);
      if (cleanNote) paNote = cleanNote;
    }
    if (r.evolutionMode === "morph" || r.evolutionMode === "refine") {
      evolutionMeta = {
        mode: r.evolutionMode,
        ...(typeof r.proactiveSnapshotTitle === "string" && r.proactiveSnapshotTitle.trim()
          ? { proactiveSnapshotTitle: r.proactiveSnapshotTitle.trim() }
          : {}),
      };
    }
    if (r.backendSession !== undefined) {
      const s = backendSessionSchema.safeParse(r.backendSession);
      if (s.success) backendSession = s.data;
    }
    if (r.contextUsage !== undefined) {
      const c = backendContextUsageSchema.safeParse(r.contextUsage);
      if (c.success) contextUsage = c.data;
    }
    if (!contextUsage && backendSession?.contextUsage) {
      contextUsage = backendSession.contextUsage;
    }
  }
  return {
    research,
    pappActions,
    initialRows,
    paQuestions,
    paNote,
    evolutionMeta,
    backendSession,
    contextUsage,
  };
}

function applyStreamFinalization(
  target: Mini,
  finalized?: StreamFinalized,
  provisional?: Mini,
  dirty?: DirtyStateTracker,
) {
  const ext = target as Mini & {
    hidden?: string[];
    hiddenFields?: string[];
    density?: "compact" | "comfortable";
  };
  if (finalized) {
    if (finalized.archetype) target.archetype = { ...finalized.archetype };
    if (finalized.navigation) target.navigation = structuredClone(finalized.navigation);
    if (finalized.hiddenBlocks.length) ext.hidden = finalized.hiddenBlocks.slice();
    if (finalized.hiddenFields.length) ext.hiddenFields = finalized.hiddenFields.slice();
    if (finalized.bindings.length)
      target.bindings = finalized.bindings.map((b) => ({ ...b }));
    if (finalized.explicitLayout) target.layout = finalized.explicitLayout;
    if (finalized.explicitDensity) ext.density = finalized.explicitDensity;
  }
  if (provisional?.datasets) target.datasets = structuredClone(provisional.datasets);
  if (dirty) Object.assign(target, dirty.mergeInto(target));
  tree(target);
}

export class LocalAgent extends AbstractAgent {
  modelPatch?: import("./studioPatch.ts").PatchIntent;
  evolutionMeta?: EvolutionMeta;
  detectedRoutine?: ExtractedRoutineIntent;
  committedContextUsage?: BackendContextUsage;
  onWaiting?: () => void;
  onStreamPreview?: (preview: StreamPreviewState | null) => void;
  onStreamProgress?: (label: string | null, stage?: string) => void;
  onCanvasMode?: (mode: DetectedOpenUIEvolutionMode) => void;
  onActivityStep?: (step: ActivityStep) => void;
  onComputerUseLive?: (snapshot: ComputerUseLiveSnapshot) => void;
  onTaskRunEvent?: (ev: {
    type: "task_step" | "task_approval_required" | "task_status";
    taskId: string;
    runId: string;
    status?: string;
    proposal?: PendingApprovalProposalDto;
  }) => void;
  dirtyTracker?: DirtyStateTracker;
  streamMode?: StreamMode;
  attachments?: DraftAttachment[];
  liveSurface?: LiveSurfaceState;
  pendingCache?: PendingTemplateCache;
  flight?: Flight;
  path: UiPath = "demo";
  readonly extensions: ExtensionRegistry;
  private request?: AbortController;
  override abortRun() {
    this.request?.abort();
  }
  constructor(state: Workspace, registry: ExtensionRegistry = extensions) {
    super({ agentId: "personal", initialState: state, threadId: "local-workspace" });
    this.extensions = registry;
  }
  override clone() {
    return new LocalAgent(structuredClone(this.state), this.extensions);
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    const message = input.messages.at(-1);
    if (message?.role !== "user" || typeof message.content !== "string")
      throw Error(tr("缺少指令"));
    const text = message.content;
    const fresh = !!input.forwardedProps?.newGoal;
    const mode = input.forwardedProps?.mode ?? "demo";
    const windowAgentId =
      typeof input.forwardedProps?.agentId === "string" &&
      input.forwardedProps.agentId.trim()
        ? input.forwardedProps.agentId.trim()
        : undefined;
    const windowModelId = normalizeModelOverride(
      typeof input.forwardedProps?.modelId === "string"
        ? input.forwardedProps.modelId
        : undefined,
    );
    const windowEffort: ReasoningEffort | undefined = normalizeEffortOverride(
      typeof input.forwardedProps?.effort === "string"
        ? input.forwardedProps.effort
        : undefined,
    );
    const windowLocalDir =
      typeof input.forwardedProps?.localDir === "string" &&
      input.forwardedProps.localDir.trim()
        ? input.forwardedProps.localDir.trim()
        : undefined;
    const preferredSurfaceId =
      typeof input.forwardedProps?.shellTaskId === "string" &&
      input.forwardedProps.shellTaskId.trim()
        ? input.forwardedProps.shellTaskId.trim()
        : undefined;
    const enableSnapshotsPref = input.forwardedProps?.enableSnapshots === true;
    const effectiveStreamMode: StreamMode =
      this.streamMode ??
      (input.forwardedProps?.streamMode as StreamMode | undefined) ??
      savedStreamMode();
    const ids = { threadId: input.threadId, runId: input.runId };
    return new Observable<BaseEvent>((observer) => {
      const controller = new AbortController();
      this.request = controller;
      this.pendingCache = undefined;
      observer.next({ type: EventType.RUN_STARTED, ...ids });
      const finish = (outcome: Outcome = {}, snapshot?: Workspace) => {
        if (controller.signal.aborted) outcome = { cancelled: true };
        else if (snapshot) observer.next({ type: EventType.STATE_SNAPSHOT, snapshot });
        observer.next({ type: EventType.RUN_FINISHED, ...ids, result: outcome });
        observer.complete();
      };
      const run = async () => {
        const feedbackNext = this.extensions.handleFeedback(
          input.state,
          text,
          mode,
          fresh,
        );
        if (feedbackNext) return finish({}, feedbackNext);
        if (!fresh) {
          const next: Workspace = structuredClone(input.state);
          const t = active(next);
          if (t.kind === "discover" && t.view === "repos") {
            adjustProjects(t[t.mode], text);
            t.input = "";
            t.note = "";
            return finish({}, next);
          }
        }
        this.modelPatch = undefined;
        this.evolutionMeta = undefined;
        this.committedContextUsage = undefined;
        const state: Workspace = input.state;
        const currentTask = active(state);
        const runAttachments = this.attachments;
        if (runAttachments?.length && (fresh || mode === "demo")) {
          const attRoute = routeAttachmentArchetype(runAttachments, text);
          if (attRoute && attRoute.attachment.textContent !== undefined) {
            const att = attRoute.attachment;
            const attText = attRoute.attachment.textContent;
            const rawBase = att.name.replace(/\.[^.]+$/, "");
            const safeTitle =
              stripControlMarkup(rawBase, 24) ||
              (attRoute.archetype === "doc"
                ? local("Document Reader", "文档阅读")
                : local("Chart Insights", "指标图表"));
            const selection = makeArchetypeSelection({
              id: attRoute.archetype,
              title: safeTitle,
              params: {
                preset: attRoute.archetype === "doc" ? "markdown" : "kpi",
              },
            });
            const compiled = compileArchetype(selection, lang);
            const { parseCsvToChartRows, parseMarkdownToDocRows } = await import(
              "./attachmentParsers.ts"
            );
            const parsedRows =
              attRoute.archetype === "doc"
                ? parseMarkdownToDocRows(att.name, attText, compiled.spec)
                : parseCsvToChartRows(att.name, attText, compiled.spec);
            if (parsedRows.length > 0) {
              this.path = "demo";
              const { preview } = await loadIntents();
              const draft = preview(
                state,
                { action: "archetype", archetype: selection },
                true,
                local("Local attachment", "本地附件"),
                {
                  registry: this.extensions,
                  agentId: windowAgentId,
                  modelId: windowModelId,
                  effort: windowEffort,
                  localDir: windowLocalDir,
                },
              );
              const created = active(draft.next);
              if (created.kind === "mini") {
                const meta = {
                  name: att.name,
                  ext: att.ext,
                  mime: att.mime,
                  size: att.size,
                  truncated: att.truncated,
                };
                created.ephemeralSource = meta;
                // Keep serialized Workspace rows empty so ZERO attachment body leaks to localStorage/SQLite
                created.rows = [];
                if (created.datasets?.["local:records"]) {
                  created.datasets["local:records"] = {
                    ...created.datasets["local:records"],
                    data: [],
                  };
                }
                setEphemeralMiniRows(created.id, parsedRows, meta);
                created.note = local(
                  `Loaded ${att.name} into ${attRoute.archetype} view (memory-only, not persisted).`,
                  `已在 ${attRoute.archetype === "doc" ? "文档阅读" : "图表对比"} 视图打开 ${att.name}（仅驻留内存，不写入持久化存储）。`,
                );
              }
              return finish({}, draft.next);
            }
          }
        }
        if (!fresh && currentTask?.kind === "mini") {
          const patch = localPatch(currentTask, text);
          if (patch) {
            if (this.flight) markUi(this.flight.id, "apply");
            this.path = "edit";
            const { preview } = await loadIntents();
            return finish(
              {},
              preview(state, patch, false, currentTask.source, {
                registry: this.extensions,
              }).next,
            );
          }
        }
        const plan =
          fresh && !this.flight?.state && !runAttachments?.length
            ? await (await loadTemplates()).route(state, mode, text, controller.signal)
            : undefined;
        if (controller.signal.aborted) return finish();
        if (this.flight) markUi(this.flight.id, "apply");
        if (plan?.missing)
          return finish({
            error: local(
              "No matching app. Open it from History or create a new one.",
              "没有匹配的应用。请从历史中打开或创建新应用。",
            ),
          });
        const existing = plan?.existing;
        if (existing) {
          this.path = "reopen";
          const next = structuredClone(state);
          openTask(next, existing.id);
          next.goal = "";
          return finish({}, next);
        }
        const apply = async (
          intent: Intent,
          source?: string,
          opts?: { surfaceId?: string; deferCache?: boolean },
        ) => {
          let morphedRows: import("./studio.ts").Row[] | undefined;
          if (
            !fresh &&
            currentTask &&
            (currentTask.kind === "mini" || currentTask.kind === "decision") &&
            currentTask.research &&
            (intent.action === "archetype" || intent.action === "design")
          ) {
            const { projectMorphedRowsFromResearch } = await import("./pappEvolution.ts");
            const nextSpec =
              intent.action === "archetype"
                ? compileArchetype(intent.archetype, lang).spec
                : intent.spec;
            const nextArchId =
              intent.action === "archetype" ? intent.archetype.id : undefined;
            morphedRows = projectMorphedRowsFromResearch(
              currentTask.research,
              nextSpec,
              nextArchId,
              lang,
              text,
            );
          }
          const { preview } = await loadIntents();
          const draft = preview(state, intent, fresh, source, {
            surfaceId: opts?.surfaceId ?? (fresh ? preferredSurfaceId : undefined),
            registry: this.extensions,
            agentId: windowAgentId,
            modelId: windowModelId,
            effort: windowEffort,
            localDir: windowLocalDir,
            ...(morphedRows ? { morphedRows } : {}),
          });
          const created = active(draft.next);
          if (
            plan?.explicitLayout &&
            created?.kind === "mini" &&
            (intent.action === "design" || intent.action === "archetype")
          )
            created.layout = plan.explicitLayout;
          if (
            plan?.hash &&
            ["design", "archetype", "discover", "compose"].includes(intent.action)
          ) {
            const t = active(draft.next);
            t.intentKey = plan.hash;
            if (
              t.kind === "discover" &&
              t.view === "repos" &&
              localDiscovery(text)?.query === t[t.mode].query
            )
              t[t.mode].initialRead = true;
            if (!controller.signal.aborted) {
              if (opts?.deferCache) this.pendingCache = { plan, intent, taskId: t.id };
              else
                t.intentSignature = await (
                  await loadTemplates()
                ).remember(plan, intent, controller.signal);
            }
          }
          return draft;
        };

        const buildCommand = async (provider: "codex") => {
          const advisor = this.extensions.getRoutingAdvisor();
          const wireAttachments = runAttachments?.length
            ? runAttachments.map(toWireAttachment)
            : undefined;
          const { context } = await loadIntents();
          const data = context(
            input.state,
            provider,
            text,
            fresh,
            this.extensions,
            undefined,
            {
              attachments: wireAttachments,
              liveSurface: this.liveSurface,
              agentId: windowAgentId,
              modelId: windowModelId,
              effort: windowEffort,
              localDir: windowLocalDir,
              pappId: fresh ? preferredSurfaceId : currentTask?.id,
            },
          );
          data.routing =
            fresh && this.flight && advisor && !advisor.isSoloOnly(text)
              ? "assess"
              : "solo";
          if (enableSnapshotsPref) data.enableSnapshots = true;
          return data;
        };

        const fetchModelIntent = async (notifyWaiting: boolean) => {
          const data = await buildCommand("codex");
          if (notifyWaiting && (fresh || currentTask?.kind === "mini"))
            this.onWaiting?.();
          const value = await post(
            "intent",
            data,
            AbortSignal.any([controller.signal, AbortSignal.timeout(160000)]),
            this.flight?.id,
          );
          if (controller.signal.aborted) return { aborted: true as const };
          const meta = await parseResponseMeta(value);
          if (
            meta.pappActions.length > 0 &&
            !(value && typeof value === "object" && "intent" in value)
          ) {
            return {
              intent: undefined as Intent | undefined,
              pappActions: meta.pappActions,
              research: meta.research,
              initialRows: undefined as InitialDatasetRow[] | undefined,
              ...(meta.paQuestions ? { paQuestions: meta.paQuestions } : {}),
              ...(meta.paNote ? { paNote: meta.paNote } : {}),
              evolutionMeta: meta.evolutionMeta,
              ...(meta.backendSession ? { backendSession: meta.backendSession } : {}),
              ...(meta.contextUsage ? { contextUsage: meta.contextUsage } : {}),
            };
          }
          const intentPayload =
            value && typeof value === "object" && "intent" in value
              ? { intent: (value as { intent: unknown }).intent }
              : value;
          const parsed = result.safeParse(intentPayload);
          if (!parsed.success) return { error: messages.invalid as string };
          const intent = parsed.data.intent;
          if (!fresh && intent.action === "patch") this.modelPatch = intent;
          return {
            intent,
            research: meta.research,
            ...(meta.initialRows ? { initialRows: meta.initialRows } : {}),
            ...(meta.paQuestions ? { paQuestions: meta.paQuestions } : {}),
            ...(meta.paNote ? { paNote: meta.paNote } : {}),
            ...(meta.pappActions.length ? { pappActions: meta.pappActions } : {}),
            ...(meta.evolutionMeta ? { evolutionMeta: meta.evolutionMeta } : {}),
            ...(meta.backendSession ? { backendSession: meta.backendSession } : {}),
            ...(meta.contextUsage ? { contextUsage: meta.contextUsage } : {}),
          };
        };

        const runStream = async (
          providerId: StreamProviderId,
          sourceLabel: string,
        ): Promise<
          | { fallback: true }
          | {
              fallback: false;
              outcome?: Outcome;
              intent?: Intent;
              canvasCommit?: CanvasCommitData;
              research?: CrossAppPrefetchedData;
              pappActions?: PAppAction[];
              initialRows?: InitialDatasetRow[];
              paQuestions?: PAQuestion[];
              paNote?: string;
              evolutionMeta?: EvolutionMeta;
              backendSession?: BackendSessionRef;
              contextUsage?: BackendContextUsage;
              detectedRoutine?: ExtractedRoutineIntent;
              surfaceId?: string;
              finalized?: StreamFinalized;
              lastProvisional?: Mini;
            }
        > => {
          const surfaceCtxForStream = !fresh
            ? buildActiveSurfaceContext(state, { live: this.liveSurface })
            : undefined;
          let isMorphTurn = false;
          if (!fresh && surfaceCtxForStream) {
            const { classifyMultiTurnEvolution } = await import("./pappEvolution.ts");
            isMorphTurn =
              classifyMultiTurnEvolution(text, surfaceCtxForStream).mode === "morph";
          }
          const isPatch = !fresh && currentTask?.kind === "mini" && !isMorphTurn;
          const surfaceId =
            !fresh && currentTask
              ? currentTask.id
              : preferredSurfaceId ?? uid();
          const runId = this.flight?.id ?? uid();
          const baseRevision = isPatch
            ? Number(Reflect.get(currentTask, "patchRevision")) || 0
            : 0;
          const session = createStreamSession({
            runId,
            surfaceId,
            baseRevision,
            lang,
            mode: isPatch ? "patch" : "create",
            initialSpec: isPatch ? tree(currentTask).spec : undefined,
            dirty: this.dirtyTracker,
          });
          const streamPayload: StreamCommand = {
            ...(await buildCommand("codex")),
            provider: providerId,
            stream: { runId, surfaceId, baseRevision, ...savedStreamParams() },
          };
          if (providerId === "demo-stream") {
            delete streamPayload.agentId;
            delete streamPayload.modelId;
            delete streamPayload.effort;
          }
          let lastProvisional: Mini | undefined = isPatch
            ? structuredClone(currentTask)
            : undefined;
          let openuiRuntimeModule:
            | Awaited<ReturnType<typeof loadOpenUIRuntime>>
            | undefined;
          let openuiRuntimeLoading = false;
          const metricId = this.flight?.id;
          if (fresh || currentTask?.kind === "mini" || currentTask?.kind === "canvas")
            this.onWaiting?.();
          const streamQuery =
            windowAgentId && providerId !== "demo-stream"
              ? `agentId=${encodeURIComponent(windowAgentId)}`
              : "";
          const streamStartedAt = Date.now();
          const streamRes = await postStream(
            streamPayload,
            (rawEvent) => {
              if (controller.signal.aborted) return;
              const applied = applyStreamEvent(session, rawEvent);
              if (!applied.accepted) return;
              if (applied.event?.type === "progress") {
                this.onStreamProgress?.(applied.event.label, applied.event.stage);
                return;
              }
              if (applied.event?.type === "activity_step") {
                this.onActivityStep?.(applied.event.step);
                this.onStreamProgress?.(applied.event.step.title, applied.event.step.kind);
                return;
              }
              if (applied.event?.type === "computer_use_live") {
                this.onComputerUseLive?.(applied.event.snapshot);
                return;
              }
              if (
                applied.event?.type === "task_step" ||
                applied.event?.type === "task_approval_required" ||
                applied.event?.type === "task_status"
              ) {
                if (applied.event.type === "task_step") {
                  this.onStreamProgress?.(applied.event.step.label, "task_step");
                }
                this.onTaskRunEvent?.({
                  type: applied.event.type,
                  taskId: applied.event.taskId,
                  runId: applied.event.runId,
                  status:
                    applied.event.type === "task_approval_required"
                      ? "waiting_approval"
                      : applied.event.status,
                  ...(applied.event.type === "task_approval_required" &&
                  applied.event.proposal &&
                  typeof applied.event.proposal === "object"
                    ? {
                        proposal: applied.event
                          .proposal as PendingApprovalProposalDto,
                      }
                    : {}),
                });
                return;
              }
              if (applied.event?.type === "canvas_mode") {
                this.onCanvasMode?.(applied.event.mode);
                if (applied.event.mode === "redraw" && !fresh && currentTask?.kind === "canvas") {
                  this.onStreamPreview?.({
                    task: { kind: "canvas", id: surfaceId, title: text.trim().slice(0, 48) || currentTask.title, input: "", note: "", mode: "openui", openuiProgram: "", source: sourceLabel },
                    opCount: session.lastSeq,
                    provider: session.provider,
                    canvasMode: "redraw",
                    ...(session.progressLabel ? { progressLabel: session.progressLabel } : {}),
                  });
                }
                return;
              }
              if (applied.event?.type === "text_delta") {
                if (session.streamedText.length === applied.event.delta.length && metricId) {
                  markFirstOpUi(metricId);
                }
                const existingCanvas = !fresh && currentTask?.kind === "canvas" ? currentTask : undefined;
                const emitCanvasPreview = (mod?: Awaited<ReturnType<typeof loadOpenUIRuntime>>) => {
                  if (controller.signal.aborted) return;
                  const rawStream = session.streamedText;
                  const curMode: DetectedOpenUIEvolutionMode = session.canvasMode ?? detectOpenUIEvolutionMode(rawStream);
                  if (existingCanvas) this.onCanvasMode?.(curMode);
                  const fallbackTitle = (curMode === "redraw" ? "" : !fresh ? currentTask?.title : "") || text.trim().slice(0, 48);
                  const provisionalCanvas: CanvasTask = mod
                    ? mod.buildProvisionalCanvasTask({
                        rawStream,
                        surfaceId,
                        lang,
                        fallbackTitle,
                        sourceLabel,
                        existingProgram: existingCanvas?.openuiProgram,
                        existingMarkdown: existingCanvas?.markdown,
                        existingState: existingCanvas?.openuiState,
                        canvasMode: curMode,
                      })
                    : existingCanvas && curMode === "pending"
                      ? { ...existingCanvas, id: surfaceId, input: "", note: "", source: sourceLabel }
                      : {
                          kind: "canvas",
                          id: surfaceId,
                          title: fallbackTitle,
                          input: "",
                          note: "",
                          mode: existingCanvas && curMode === "redraw" ? "openui" : "markdown",
                          ...(existingCanvas && curMode === "redraw"
                            ? { openuiProgram: "" }
                            : { markdown: stripOpenUIModeDirective(rawStream) }),
                          source: sourceLabel,
                        };
                  this.onStreamPreview?.({
                    task: provisionalCanvas,
                    opCount: session.lastSeq,
                    provider: session.provider,
                    ...(existingCanvas ? { canvasMode: curMode } : {}),
                    ...(session.progressLabel ? { progressLabel: session.progressLabel } : {}),
                  });
                };

                if (openuiRuntimeModule) {
                  emitCanvasPreview(openuiRuntimeModule);
                } else {
                  emitCanvasPreview(undefined);
                  if (!openuiRuntimeLoading) {
                    openuiRuntimeLoading = true;
                    void loadOpenUIRuntime().then((mod) => {
                      openuiRuntimeModule = mod;
                      if (session.status === "streaming" && !controller.signal.aborted) {
                        emitCanvasPreview(mod);
                      }
                    });
                  }
                }
                return;
              }
              if (applied.firstOp && metricId) markFirstOpUi(metricId);
              if (applied.event?.type !== "op") return;
              if (metricId) countOpUi(metricId, 1);
              const proj = projectDraftSpec(session);
              if (!proj.ready || !proj.spec) return;
              const provisional = buildProvisionalMini(surfaceId, proj.spec, {
                source: sourceLabel,
                lane: providerId === "demo-stream" ? "demo" : "personal",
                existing: lastProvisional,
                bindings: proj.bindings,
                hiddenBlocks: proj.hiddenBlocks,
                hiddenFields: proj.hiddenFields,
                archetype: proj.archetype,
                navigation: proj.navigation,
                viewOverrides: proj.viewOverrides,
                dirty: this.dirtyTracker,
              });
              if (
                applied.boundDataset &&
                metricId &&
                readMiniBinding(provisional, "records").status === "ready"
              )
                markFirstBindUi(metricId);
              lastProvisional = provisional;
              this.onStreamPreview?.({
                task: provisional,
                opCount: session.opCount,
                provider: session.provider,
                ...(session.progressLabel ? { progressLabel: session.progressLabel } : {}),
              });
            },
            AbortSignal.any([controller.signal, AbortSignal.timeout(160000)]),
            metricId,
            streamQuery,
          );
          this.onStreamProgress?.(null);
          if (streamRes.fallback) return { fallback: true };
          const failStream = (outcome: Outcome) => {
            this.onStreamPreview?.(null);
            return { fallback: false as const, outcome };
          };
          if (controller.signal.aborted || session.status === "aborted")
            return failStream({ cancelled: true });
          if (streamRes.json !== undefined) {
            const rawRes = streamRes.json;
            const meta = await parseResponseMeta(rawRes);
            if (
              meta.pappActions.length > 0 &&
              !(rawRes && typeof rawRes === "object" && "intent" in rawRes)
            ) {
              return {
                fallback: false,
                pappActions: meta.pappActions,
                research: meta.research,
                ...(meta.paQuestions ? { paQuestions: meta.paQuestions } : {}),
                ...(meta.paNote ? { paNote: meta.paNote } : {}),
                ...(meta.evolutionMeta ? { evolutionMeta: meta.evolutionMeta } : {}),
                ...(meta.backendSession ? { backendSession: meta.backendSession } : {}),
                ...(meta.contextUsage ? { contextUsage: meta.contextUsage } : {}),
                surfaceId,
              };
            }
            const intentPayload =
              rawRes && typeof rawRes === "object" && "intent" in rawRes
                ? { intent: (rawRes as { intent: unknown }).intent }
                : rawRes;
            const parsed = result.safeParse(intentPayload);
            return parsed.success
              ? {
                  fallback: false,
                  intent: parsed.data.intent,
                  research: meta.research,
                  ...(meta.initialRows ? { initialRows: meta.initialRows } : {}),
                  ...(meta.paQuestions ? { paQuestions: meta.paQuestions } : {}),
                  ...(meta.paNote ? { paNote: meta.paNote } : {}),
                  ...(meta.pappActions.length ? { pappActions: meta.pappActions } : {}),
                  ...(meta.evolutionMeta ? { evolutionMeta: meta.evolutionMeta } : {}),
                  ...(meta.backendSession ? { backendSession: meta.backendSession } : {}),
                  ...(meta.contextUsage ? { contextUsage: meta.contextUsage } : {}),
                  surfaceId,
                }
              : failStream({ error: messages.invalid });
          }
          if (session.status === "error") {
            const code = session.errorCode as Failure | undefined;
            const errMsg =
              (code && Object.hasOwn(messages, code)
                ? messages[code]
                : session.errorMessage) || messages.failed;
            return failStream({ error: errMsg });
          }
          if (session.status !== "committed")
            return failStream({ error: messages.invalid });
          if (metricId) markCommitUi(metricId);
          let committedResearch: CrossAppPrefetchedData | undefined;
          if (session.committedResearch !== undefined) {
            const { parseCrossAppResearchData } = await import("./crossAppHydrate.ts");
            committedResearch = parseCrossAppResearchData(session.committedResearch);
          }
          let committedPAppActions: PAppAction[] = [];
          if (session.committedPAppActions !== undefined) {
            const { parsePAppActions } = await import("./pappContract.ts");
            committedPAppActions = parsePAppActions(session.committedPAppActions);
          }
          const committedEvolution: EvolutionMeta | undefined =
            session.committedEvolutionMode
              ? {
                  mode: session.committedEvolutionMode,
                  ...(session.committedProactiveSnapshotTitle
                    ? { proactiveSnapshotTitle: session.committedProactiveSnapshotTitle }
                    : {}),
                }
              : undefined;
          let committedBackendSession: BackendSessionRef | undefined;
          if (session.committedBackendSession !== undefined) {
            const parsedSess = backendSessionSchema.safeParse(
              session.committedBackendSession,
            );
            if (parsedSess.success) committedBackendSession = parsedSess.data;
          }
          const committedContextUsage: BackendContextUsage | undefined =
            session.committedContextUsage ?? committedBackendSession?.contextUsage;
          if (
            committedBackendSession &&
            committedContextUsage &&
            !committedBackendSession.contextUsage
          ) {
            committedBackendSession = {
              ...committedBackendSession,
              contextUsage: committedContextUsage,
            };
          }
          let committedDetectedRoutine: ExtractedRoutineIntent | undefined;
          if (
            session.committedDetectedRoutine &&
            typeof session.committedDetectedRoutine === "object"
          ) {
            const dr = session.committedDetectedRoutine as Record<string, unknown>;
            if (
              dr.action === "pause" ||
              dr.action === "resume" ||
              dr.action === "cancel"
            ) {
              committedDetectedRoutine = { action: dr.action };
            } else if (dr.action === "configure" && dr.cadence) {
              const { routineCadenceSchema } = await import("./routines.ts");
              const cad = routineCadenceSchema.safeParse(dr.cadence);
              if (cad.success) {
                committedDetectedRoutine = {
                  action: "configure",
                  cadence: cad.data,
                  ...(typeof dr.condition === "string" && dr.condition.trim()
                    ? { condition: dr.condition.trim() }
                    : {}),
                  ...(typeof dr.timezone === "string" && dr.timezone.trim()
                    ? { timezone: dr.timezone.trim() }
                    : {}),
                  intentPrompt:
                    typeof dr.intentPrompt === "string" && dr.intentPrompt.trim()
                      ? dr.intentPrompt.trim()
                      : text.trim().slice(0, 400),
                };
              }
            }
          }
          const rawCommitQ =
            session.committedPaQuestions ??
            session.draft.paQuestions ??
            committedResearch?.paQuestions;
          const committedQuestions = rawCommitQ
            ? (await loadPaQuestions()).normalizePaQuestions(rawCommitQ, lang)
            : [];
          const committedNote =
            committedQuestions.length > 0
              ? undefined
              : (session.committedPaNote ??
                  session.draft.paNote ??
                  committedResearch?.paNote)?.trim() || undefined;
          const committedInitialRows =
            session.committedInitialRows?.length
              ? session.committedInitialRows
              : session.draft.initialRows;
          if (
            session.committedOpenUIProgram !== undefined ||
            session.committedMarkdown !== undefined
          ) {
            const isOpenUI = session.committedOpenUIProgram !== undefined;
            const resolvedCanvasMode: OpenUICanvasEvolutionMode =
              session.committedCanvasMode ??
              session.canvasMode ??
              (detectOpenUIEvolutionMode(session.streamedText) === "redraw"
                ? "redraw"
                : "patch");
            const canvasEvolution: EvolutionMeta | undefined =
              !fresh && currentTask?.kind === "canvas"
                ? resolvedCanvasMode === "redraw"
                  ? {
                      mode: "morph",
                      ...(committedEvolution?.proactiveSnapshotTitle ||
                      currentTask.title
                        ? {
                            proactiveSnapshotTitle:
                              committedEvolution?.proactiveSnapshotTitle ||
                              currentTask.title.slice(0, 28),
                          }
                        : {}),
                      proactiveSnapshotNote: local(
                        "Auto-saved before full canvas redraw",
                        "彻底重绘画布前由 PA 自动保存",
                      ),
                    }
                  : { mode: "refine" }
                : committedEvolution;
            const executionTrace = shouldPersistExecutionTrace(
              session.activitySteps,
              session.computerUseSnapshot,
            )
              ? buildBoundedExecutionTrace({
                  steps: session.activitySteps,
                  computerUse: session.computerUseSnapshot,
                  startedAt: streamStartedAt,
                  completedAt: Date.now(),
                })
              : undefined;
            return {
              fallback: false,
              canvasCommit: {
                mode: isOpenUI ? "openui" : "markdown",
                ...(isOpenUI
                  ? { openuiProgram: session.committedOpenUIProgram }
                  : { markdown: session.committedMarkdown }),
                ...(session.committedTitle ? { title: session.committedTitle } : {}),
                canvasMode: resolvedCanvasMode,
                ...(executionTrace ? { executionTrace } : {}),
              },
              ...(committedQuestions.length > 0
                ? { paQuestions: committedQuestions }
                : {}),
              ...(committedNote ? { paNote: committedNote } : {}),
              ...(canvasEvolution ? { evolutionMeta: canvasEvolution } : {}),
              ...(committedBackendSession
                ? { backendSession: committedBackendSession }
                : {}),
              ...(committedContextUsage
                ? { contextUsage: committedContextUsage }
                : {}),
              ...(committedDetectedRoutine
                ? { detectedRoutine: committedDetectedRoutine }
                : {}),
              surfaceId,
            };
          }
          if (committedPAppActions.length > 0 && session.committedIntent === undefined) {
            return {
              fallback: false,
              pappActions: committedPAppActions,
              research: committedResearch,
              ...(committedQuestions.length > 0
                ? { paQuestions: committedQuestions }
                : {}),
              ...(committedNote ? { paNote: committedNote } : {}),
              ...(committedEvolution ? { evolutionMeta: committedEvolution } : {}),
              ...(committedBackendSession
                ? { backendSession: committedBackendSession }
                : {}),
              ...(committedContextUsage
                ? { contextUsage: committedContextUsage }
                : {}),
              surfaceId,
              lastProvisional,
            };
          }
          if (session.committedIntent !== undefined) {
            return {
              fallback: false,
              intent: parsePureIntent({ intent: session.committedIntent }),
              research: committedResearch,
              ...(committedInitialRows?.length
                ? { initialRows: committedInitialRows }
                : {}),
              ...(committedQuestions.length > 0
                ? { paQuestions: committedQuestions }
                : {}),
              ...(committedNote ? { paNote: committedNote } : {}),
              ...(committedPAppActions.length ? { pappActions: committedPAppActions } : {}),
              ...(committedEvolution ? { evolutionMeta: committedEvolution } : {}),
              ...(committedBackendSession
                ? { backendSession: committedBackendSession }
                : {}),
              ...(committedContextUsage
                ? { contextUsage: committedContextUsage }
                : {}),
              surfaceId,
              lastProvisional,
            };
          }
          const finalized = finalizeStreamSpec(session);
          const finalRows = committedInitialRows?.length
            ? committedInitialRows
            : finalized.initialRows;
          const finalQuestions =
            committedQuestions.length > 0
              ? committedQuestions
              : finalized.paQuestions;
          const finalNote = finalQuestions?.length
            ? undefined
            : committedNote ?? finalized.paNote;
          return {
            fallback: false,
            intent: { action: "design", spec: finalized.spec },
            research: committedResearch,
            ...(finalRows?.length ? { initialRows: finalRows } : {}),
            ...(finalQuestions?.length ? { paQuestions: finalQuestions } : {}),
            ...(finalNote ? { paNote: finalNote } : {}),
            ...(committedPAppActions.length ? { pappActions: committedPAppActions } : {}),
            ...(committedEvolution ? { evolutionMeta: committedEvolution } : {}),
            ...(committedBackendSession
              ? { backendSession: committedBackendSession }
              : {}),
            ...(committedContextUsage
              ? { contextUsage: committedContextUsage }
              : {}),
            surfaceId,
            finalized,
            lastProvisional,
          };
        };

        const cached = plan?.intent;
        if (cached)
          this.path = plan.semantic ? "semantic" : plan.hit ? "cache" : "compose";
        const discover = fresh && localDiscovery(text);
        if (
          discover &&
          cached?.action !== "design" &&
          cached?.action !== "archetype" &&
          (mode === "demo" || /^(离线模拟|模拟|Mock)/i.test(text))
        ) {
          const next = (
            await apply(
              cached && cached.action === "discover" ? cached : discover,
              "本地规则",
            )
          ).next;
          const t = active(next);
          if (t.kind === "discover" && (/^联网/.test(text) || t.mode === "mock")) {
            const p = t[t.mode];
            if (!controller.signal.aborted && t.view !== "repos") this.onWaiting?.();
            const job:
              | { slot: DiscoverDatasetSlot; tool: Tool; args: Record<string, unknown> }
              | undefined =
              t.view === "web" && p.query
                ? { slot: "web", tool: "webSearch", args: { q: p.query } }
                : t.view === "shop" && p.query
                  ? {
                      slot: "results",
                      tool: "products",
                      args: { q: term(p.query).q, store: p.store },
                    }
                  : t.view === "nav" && (p.from.q || p.to.q)
                    ? {
                        slot: p.from.q ? "fromMatches" : "toMatches",
                        tool: "findPlace",
                        args: { q: p.from.q || p.to.q },
                      }
                    : undefined;
            if (job) {
              const rk = JSON.stringify([t.mode, { tool: job.tool, args: job.args }]);
              try {
                beginDiscoverDataset(t, t.mode, job.slot, rk);
                const data = await lookup(
                  t,
                  job.tool,
                  job.args as never,
                  controller.signal,
                );
                resolveDiscoverDataset(t, t.mode, job.slot, data as never, rk);
              } catch {
                const msg = tr("查询失败，可直接修改条件后重试。");
                failDiscoverDataset(t, t.mode, job.slot, msg);
                t.note = msg;
              }
            }
          }
          return finish({}, next);
        }
        if (cached) {
          const { next } = await apply(cached, mode === "demo" ? "本地演示" : "Codex");
          const task = active(next);
          if (task.kind === "mini" || task.kind === "flow")
            task.source = plan?.semantic
              ? local("Semantic match", "语义匹配")
              : plan?.hit
                ? local("Cached interface", "缓存界面")
                : local("Local template", "本地模板");
          return finish({}, next);
        }

        if (mode === "demo" && effectiveStreamMode === "demo-stream" && fresh) {
          this.path = "demo";
          if (this.flight) markUi(this.flight.id, "model");
          const res = await runStream("demo-stream", local("Stream demo", "流式演示"));
          if (!res.fallback) {
            if (res.outcome) return finish(res.outcome);
            if (!res.intent) return finish({ error: messages.invalid });
            if (this.flight) markUi(this.flight.id, "apply");
            const draft = await apply(res.intent, local("Stream demo", "流式演示"), {
              surfaceId: res.surfaceId,
              deferCache: true,
            });
            const target = active(draft.next);
            if (target.kind === "mini")
              applyStreamFinalization(
                target,
                res.finalized,
                res.lastProvisional,
                this.dirtyTracker,
              );
            return finish({}, draft.next);
          }
        }

        if (mode === "demo") {
          const current = active(input.state);
          if (!fresh && current.kind === "mini")
            throw Error(
              local(
                "Try a layout, filter or field change.",
                "请尝试调整布局、筛选或字段。",
              ),
            );
          const { demoArchetype, demoDesign } = await import("./demoDesign.ts");
          const archetype = demoArchetype(text);
          if (archetype)
            return finish(
              {},
              (await apply({ action: "archetype", archetype }, "本地演示")).next,
            );
          const spec = demoDesign(text);
          if (spec)
            return finish({}, (await apply({ action: "design", spec }, "本地演示")).next);
          const goal = localGoal(text);
          return finish(
            {},
            goal
              ? (await apply(goal, "本地规则")).next
              : (await loadCommand()).interpret(input.state, text, fresh),
          );
        }
        if (mode !== "codex") return finish({ error: messages.unavailable });

        this.path = "model";
        if (this.flight) markUi(this.flight.id, "model");
        const saved = this.flight?.state;
        if (saved && !saved.advice)
          throw Error(
            local(
              "This paused task predates optional collaboration. Submit it again to reassess.",
              "此暂停任务早于可选协作更新，请重新提交以判断是否需要分工。",
            ),
          );
        let intent: Intent | undefined;
        let canvasCommitData: CanvasCommitData | undefined;
        let researchData: CrossAppPrefetchedData | undefined;
        let pappActionsData: PAppAction[] | undefined;
        let initialRowsData: InitialDatasetRow[] | undefined;
        let paQuestionsData: PAQuestion[] | undefined;
        let paNoteData: string | undefined;
        let returnedBackendSession: BackendSessionRef | undefined;
        let returnedContextUsage: BackendContextUsage | undefined;
        let streamedSurfaceId: string | undefined;
        let streamedFinalized: StreamFinalized | undefined;
        let streamedProvisional: Mini | undefined;
        let usedStream = false;

        if (saved?.advice) {
          intent = saved.advice;
        } else if (effectiveStreamMode !== "off") {
          const streamProvider: StreamProviderId =
            effectiveStreamMode === "demo-stream" ? "demo-stream" : "codex";
          const res = await runStream(streamProvider, "Codex");
          if (res.fallback) {
            const fetched = await fetchModelIntent(false);
            if ("aborted" in fetched) return finish();
            if ("error" in fetched) return finish({ error: fetched.error });
            intent = fetched.intent;
            researchData = fetched.research;
            pappActionsData = fetched.pappActions;
            initialRowsData = fetched.initialRows;
            paQuestionsData = fetched.paQuestions;
            paNoteData = fetched.paNote;
            returnedBackendSession = fetched.backendSession;
            returnedContextUsage =
              fetched.contextUsage ?? fetched.backendSession?.contextUsage;
            this.evolutionMeta = fetched.evolutionMeta;
          } else {
            if (res.outcome) return finish(res.outcome);
            if (!res.intent && !res.pappActions?.length && !res.canvasCommit) {
              return finish({ error: messages.invalid });
            }
            intent = res.intent;
            canvasCommitData = res.canvasCommit;
            researchData = res.research;
            pappActionsData = res.pappActions;
            initialRowsData = res.initialRows;
            paQuestionsData = res.paQuestions;
            paNoteData = res.paNote;
            returnedBackendSession = res.backendSession;
            returnedContextUsage =
              res.contextUsage ?? res.backendSession?.contextUsage;
            this.evolutionMeta = res.evolutionMeta;
            this.detectedRoutine = res.detectedRoutine;
            streamedSurfaceId = res.surfaceId;
            streamedFinalized = res.finalized;
            streamedProvisional = res.lastProvisional;
            usedStream = true;
            if (!fresh && intent?.action === "patch") this.modelPatch = intent;
          }
        } else {
          const fetched = await fetchModelIntent(true);
          if ("aborted" in fetched) return finish();
          if ("error" in fetched) return finish({ error: fetched.error });
          intent = fetched.intent;
          researchData = fetched.research;
          pappActionsData = fetched.pappActions;
          initialRowsData = fetched.initialRows;
          paQuestionsData = fetched.paQuestions;
          returnedBackendSession = fetched.backendSession;
          returnedContextUsage =
            fetched.contextUsage ?? fetched.backendSession?.contextUsage;
          this.evolutionMeta = fetched.evolutionMeta;
        }
        this.committedContextUsage = returnedContextUsage;

        // Phase 22A: Unified OpenUI Lang 1.0 & Direct Narrative Markdown Canvas commit
        if (canvasCommitData) {
          const { commitCanvasToWorkspace } = await loadOpenUIRuntime();
          const next = commitCanvasToWorkspace({
            state,
            fresh,
            text,
            canvasCommit: canvasCommitData,
            createdId: preferredSurfaceId ?? streamedSurfaceId ?? uid(),
            fallbackTitle: text.trim().slice(0, 48) || local("Canvas", "画布"),
            windowAgentId,
            windowModelId,
            windowEffort,
            windowLocalDir,
            paQuestions: paQuestionsData,
            paNote: paNoteData,
            backendSession: returnedBackendSession,
            contextUsage: returnedContextUsage,
          });
          return finish({}, next);
        }

        // Dual-Actor PA Co-Operation: directly actuate the active PApp without wiping user selections
        if (
          !fresh &&
          pappActionsData?.length &&
          currentTask &&
          (currentTask.kind === "mini" || currentTask.kind === "decision") &&
          currentTask.research
        ) {
          const next = structuredClone(state);
          const target = active(next);
          if (
            (target.kind === "mini" || target.kind === "decision") &&
            target.research
          ) {
            const { applyPAppActionsToTask } = await import("./crossAppHydrate.ts");
            applyPAppActionsToTask(target, pappActionsData, lang);
            if (paQuestionsData?.length) {
              target.paQuestions = paQuestionsData;
              delete target.paNote;
            } else if (paNoteData) {
              target.paNote = paNoteData;
            }
            if (returnedBackendSession) target.backendSession = returnedBackendSession;
            if (returnedContextUsage) target.contextUsage = returnedContextUsage;
            if (target.kind === "mini") target.input = "";
            next.question = "";
            return finish({}, next);
          }
        }

        if (!intent) return finish({ error: messages.invalid });
        if (
          !fresh &&
          currentTask?.kind === "mini" &&
          intent.action !== "patch" &&
          intent.action !== "clarify" &&
          intent.action !== "answer"
        ) {
          let allowBoldMorph = this.evolutionMeta?.mode === "morph";
          if (!allowBoldMorph && (intent.action === "archetype" || intent.action === "design")) {
            const { classifyMultiTurnEvolution } = await import("./pappEvolution.ts");
            const ctxNow = buildActiveSurfaceContext(state, { live: this.liveSurface });
            allowBoldMorph = classifyMultiTurnEvolution(text, ctxNow).mode === "morph";
          }
          if (
            !allowBoldMorph ||
            (intent.action !== "archetype" && intent.action !== "design")
          ) {
            return finish({ error: messages.invalid });
          }
        }
        if (intent.action === "answer") {
          const advisor = this.extensions.getRoutingAdvisor();
          const flight = this.flight;
          // Follow-up answer on an existing Decision PApp -> update SAME PApp in-place!
          if (!fresh && currentTask?.kind === "decision") {
            const next = structuredClone(state);
            const target = active(next);
            if (target.kind === "decision") {
              const nextTitle = intent.title?.trim() || target.title;
              target.title = nextTitle;
              target.goal = text;
              target.plan = {
                ...target.plan,
                route: "solo",
                title: nextTitle,
                answer: intent.answer,
                steps: [],
                subjects: [],
              };
              delete target.summary;
              target.reports = [];
              target.limits = [];
              delete target.chosen;
              target.calls = (target.calls ?? 1) + 1;
              target.note = intent.answer;
              target.input = "";
              if (paQuestionsData?.length) {
                target.paQuestions = paQuestionsData;
                delete target.paNote;
              } else if (paNoteData) {
                target.paNote = paNoteData;
              }
              if (returnedBackendSession) target.backendSession = returnedBackendSession;
              if (returnedContextUsage) target.contextUsage = returnedContextUsage;
              if (researchData) {
                const { hydrateDecisionWithResearch } = await import("./crossAppHydrate.ts");
                hydrateDecisionWithResearch(target, researchData);
              }
              next.question = "";
              return finish({}, next);
            }
          }
          // Follow-up Q&A on an existing Mini PApp -> surface answer note without losing Mini UI
          if (!fresh && currentTask?.kind === "mini") {
            const next = structuredClone(state);
            const target = active(next);
            if (target.kind === "mini") {
              target.note = intent.answer;
              target.input = "";
              if (paQuestionsData?.length) {
                target.paQuestions = paQuestionsData;
                delete target.paNote;
              } else if (paNoteData) {
                target.paNote = paNoteData;
              }
              if (returnedBackendSession) target.backendSession = returnedBackendSession;
              if (returnedContextUsage) target.contextUsage = returnedContextUsage;
              next.question = "";
              return finish({}, next);
            }
          }
          if (!advisor || !flight || state.tasks.some((t) => t.id === flight.id))
            return finish({ error: messages.invalid });
          const decision = fresh
            ? await advisor.coordinate(text, flight, intent, controller.signal)
            : advisor.soloDecision(text, flight.id, intent);
          if (controller.signal.aborted) return finish();
          if (decision === "paused") return finish({ paused: true });
          const next = structuredClone(state);
          const createdDecision = {
            ...decision,
            ...(windowAgentId ? { agentId: windowAgentId } : {}),
            ...(windowModelId ? { modelId: windowModelId } : {}),
            ...(windowEffort ? { effort: windowEffort } : {}),
            ...(windowLocalDir ? { localDir: windowLocalDir } : {}),
            ...(paQuestionsData?.length ? { paQuestions: paQuestionsData } : {}),
            ...(!paQuestionsData?.length && paNoteData ? { paNote: paNoteData } : {}),
            ...(returnedBackendSession
              ? { backendSession: returnedBackendSession }
              : {}),
            ...(returnedContextUsage
              ? { contextUsage: returnedContextUsage }
              : {}),
          };
          if (researchData) {
            const { hydrateDecisionWithResearch } = await import("./crossAppHydrate.ts");
            hydrateDecisionWithResearch(createdDecision, researchData);
          }
          next.tasks.push(createdDecision);
          openTask(next, decision.id);
          next.goal = "";
          next.question = "";
          delete next.draftAgentId;
          delete next.draftModelId;
          delete next.draftEffort;
          delete next.draftLocalDir;
          return finish({}, next);
        }
        if (this.flight) markUi(this.flight.id, "apply");
        const known = fresh && localDiscovery(text);
        const draft = await apply(
          known && known.view === "repos" ? known : intent,
          undefined,
          usedStream ? { surfaceId: streamedSurfaceId, deferCache: true } : undefined,
        );
        if (usedStream) {
          const target = active(draft.next);
          if (target.kind === "mini")
            applyStreamFinalization(
              target,
              streamedFinalized,
              streamedProvisional,
              this.dirtyTracker,
            );
        }
        if (returnedBackendSession) {
          const target = active(draft.next);
          if (target) target.backendSession = returnedBackendSession;
        }
        if (returnedContextUsage) {
          const target = active(draft.next);
          if (target) target.contextUsage = returnedContextUsage;
        }
        if (initialRowsData?.length) {
          const target = active(draft.next);
          if (target?.kind === "mini" && target.rows.length === 0) {
            const targetSpec = tree(target).spec;
            const hydratedRows = (await loadPaQuestions()).sanitizeInitialRows(
              initialRowsData,
              targetSpec,
            );
            if (hydratedRows.length > 0) {
              ensureMiniDatasets(target, targetSpec);
              syncMiniRowsDataset(target, hydratedRows, targetSpec);
            }
          }
        }
        if (researchData) {
          const target = active(draft.next);
          if (target.kind === "mini") {
            const { hydrateMiniWithResearch } = await import("./crossAppHydrate.ts");
            hydrateMiniWithResearch(target, researchData, lang);
          }
        }
        if (paQuestionsData?.length) {
          const target = active(draft.next);
          if (target) {
            target.paQuestions = paQuestionsData;
            delete target.paNote;
          }
        } else if (paNoteData) {
          const target = active(draft.next);
          if (target) target.paNote = paNoteData;
        }
        if (draft.review) return finish({ pending: draft });
        finish({}, draft.next);
      };
      void run().catch((e) => {
        this.onStreamPreview?.(null);
        finish({ error: e instanceof Error ? e.message : messages.failed });
      });
      return () => {
        controller.abort();
        if (this.request === controller) this.request = undefined;
      };
    });
  }
}

export const key = scoped("personal-agent.workspace.1");
export let readOnly = false;
let baseline: string | null = null;
export const workspaceCurrent = () => !readOnly && localStorage.getItem(key) === baseline;
export function adoptWorkspaceBaseline(s: Workspace) {
  try {
    const raw = JSON.stringify(s);
    localStorage.setItem(key, raw);
    baseline = raw;
    readOnly = false;
  } catch {
    /* ignore storage write errors during hydration */
  }
}
export function saveWorkspace(s: Workspace) {
  const raw = JSON.stringify(s);
  const stored = localStorage.getItem(key);
  if (readOnly || (stored !== baseline && stored !== raw))
    throw Error("Workspace changed in another tab");
  if (raw !== stored) localStorage.setItem(key, raw);
  baseline = raw;
}
export function boot(): Workspace {
  try {
    const raw = (baseline = localStorage.getItem(key));
    if (raw) {
      const s: unknown = JSON.parse(raw);
      if (isCurrentSchemaWorkspace(s)) {
        try {
          return migrate(s);
        } catch {
          readOnly = true;
          return { ...s, personal: blankWorkspace().personal };
        }
      }
      // Clean-slate reset for incompatible pre-v2 legacy browser state
      const fresh = blankWorkspace();
      adoptWorkspaceBaseline(fresh);
      return fresh;
    }
  } catch {
    readOnly = true;
  }
  return blankWorkspace();
}
