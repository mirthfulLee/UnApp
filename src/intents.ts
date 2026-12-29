import { applyChoices, type ChoiceApp } from "./uiChoices.ts";
import { compileArchetype } from "./ui/archetypes.ts";
import { defaultNavigationForArchetype } from "./ui/navigation.ts";
import { assertPureViewSpec } from "./ui/datasets.ts";
import { readWindowViewport, type ViewportClass } from "./ui/responsive.ts";
import { applyPatch, patchSummary } from "./studioPatch.ts";
import {
  buildTraceInitial,
  extractAddedFieldsFromOps,
  pickHiddenBlocks,
  recordMiniHarnessTrace,
} from "./harness/trace.ts";
import { patchOp, type PatchOp } from "./ui/protocol.ts";
import {
  active,
  addItem,
  createList,
  iso,
  openTask,
  options,
  slot,
  startPlan,
  uid,
  valid,
  type List,
  type Plan,
  type Slot,
  type Workspace,
} from "./model.ts";
import {
  command,
  messages,
  normalizeEffortOverride,
  normalizeModelOverride,
  type Intent,
  type Provider,
  type ReasoningEffort,
} from "./protocol.ts";
import { compose } from "./services.ts";
import { compile, install, tree, type Mini, type Spec } from "./studio.ts";
import { ensureMiniDatasets, syncMiniRowsDataset } from "./data/store.ts";
import { RESEARCH_BUNDLE_DATASET_ID } from "./crossAppResearchTypes.ts";
import {
  migrateMiniRowsForMorph,
} from "./pappMorphCore.ts";
import { extensions, type ExtensionRegistry } from "./extensions/index.ts";
import { lang, tr } from "./i18n.ts";
import { currentId } from "./identity.ts";
import { sceneOf } from "./scenes.ts";
import { localDiscovery, startDiscovery } from "./discover.ts";
import type { WireAttachment } from "./attachments.ts";
import { buildActiveSurfaceContext, type LiveSurfaceState } from "./surfaceContext.ts";

const hiddenOf = (t: Mini) => pickHiddenBlocks((t as { hidden?: string[] }).hidden);

function references(s: Workspace) {
  const lists = s.tasks.filter((t): t is List => t.kind === "list");
  const ids = s.events.map((e) => e.id);
  for (const t of s.tasks)
    if (t.kind === "plan" && t.status === "draft" && !ids.includes(t.id)) ids.push(t.id);
  return { lists, ids };
}

const time = (s?: Slot) => (s ? { date: s.date, start: s.start, end: s.end } : null);

export function context(
  s: Workspace,
  provider: Provider,
  text: string,
  fresh: boolean,
  registry: ExtensionRegistry = extensions,
  viewport?: ViewportClass,
  extras?: {
    attachments?: readonly WireAttachment[];
    liveSurface?: LiveSurfaceState;
    agentId?: string;
    modelId?: string;
    effort?: ReasoningEffort;
    localDir?: string;
    pappId?: string;
    paId?: string;
  },
) {
  const { lists, ids } = references(s);
  const task = active(s);
  const app = !fresh && task.kind === "mini" ? tree(task).spec : undefined;
  const scope = fresh ? "全局" : sceneOf(task).scope;
  const isolated =
    app ||
    (!fresh &&
      (task.kind === "canvas" ||
        task.kind === "flow" ||
        task.kind === "discover" ||
        task.kind === "decision")) ||
    (fresh &&
      (localDiscovery(text) ||
        /\b(app|tracker|logbook|dashboard|search|navigate|directions|buy|shopping|compare|budget|inbox|board|triage|issue|schedule|timeline|doc|markdown|chart|kpi)\b/i.test(
          text,
        ) ||
        /应用|进度表|记录器|管理工具|制作|看板|收件箱|分诊|比价|对比|规划参会|路线|预算表格|查找|搜索|导航|购物|买|地点|商品|预算|日程|时间线|文档|批注|图表|指标/.test(
          text,
        )));
  const effectiveViewport =
    viewport ?? (typeof window !== "undefined" ? readWindowViewport() : undefined);
  const personal = registry.projectContext(s, scope);
  const surfaceContext = !fresh
    ? buildActiveSurfaceContext(s, {
        viewport: effectiveViewport,
        live: extras?.liveSurface,
      })
    : undefined;
  const attachments = extras?.attachments?.length ? extras.attachments.slice(0, 4) : undefined;
  const h = registry.getHarness();
  let harness:
    | { toolGuidance: string[]; defaultCollaboration: "solo" | "suggest-readonly" }
    | undefined;
  if (h) {
    const targetScope =
      !fresh && task?.kind === "mini" && task.archetype?.id
        ? task.archetype.id
        : undefined;
    const toolGuidance = h.getToolGuidance(targetScope).slice(0, 8);
    const { defaultCollaboration } = h.getRoutingHints();
    if (toolGuidance.length || defaultCollaboration !== "solo")
      harness = { toolGuidance, defaultCollaboration };
  }
  const safeModelId = normalizeModelOverride(extras?.modelId);
  const safeEffort = normalizeEffortOverride(extras?.effort);
  const pappId = !fresh && task ? task.id : extras?.pappId;
  const matchingBackendSession =
    !fresh &&
    task?.backendSession &&
    (!extras?.agentId || task.backendSession.agentId === extras.agentId)
      ? {
          agentId: task.backendSession.agentId,
          sessionId: task.backendSession.sessionId,
          ...(task.backendSession.turnCount !== undefined
            ? { turnCount: task.backendSession.turnCount }
            : {}),
          ...((task.contextUsage?.usedTokens ??
            task.backendSession.contextUsage?.usedTokens) !== undefined
            ? {
                usedTokens:
                  task.contextUsage?.usedTokens ??
                  task.backendSession.contextUsage?.usedTokens,
              }
            : {}),
        }
      : undefined;
  const openuiContext =
    !fresh && task?.kind === "canvas"
      ? {
          ...(task.openuiProgram
            ? { program: task.openuiProgram.slice(0, 18_000) }
            : {}),
          ...(task.markdown && !task.openuiProgram
            ? { markdown: task.markdown.slice(0, 10_000) }
            : {}),
          ...(task.openuiState && Object.keys(task.openuiState).length > 0
            ? { state: task.openuiState }
            : {}),
          ...(task.openuiState &&
          typeof (task.openuiState as { __activeScenario?: { scenario?: unknown } })
            .__activeScenario?.scenario === "string"
            ? {
                activeScenario: String(
                  (task.openuiState as { __activeScenario: { scenario: string } })
                    .__activeScenario.scenario,
                ).slice(0, 120),
              }
            : {}),
        }
      : undefined;
  const data = command.safeParse({
    lang,
    ...(effectiveViewport ? { viewport: effectiveViewport } : {}),
    ...(personal ? { personal } : {}),
    ...(surfaceContext ? { surfaceContext } : {}),
    ...(openuiContext ? { openuiContext } : {}),
    ...(attachments ? { attachments } : {}),
    ...(harness ? { harness } : {}),
    ...(app ? { app } : {}),
    provider,
    paId: extras?.paId ?? currentId,
    ...(pappId ? { pappId } : {}),
    ...(matchingBackendSession ? { backendSession: matchingBackendSession } : {}),
    ...(extras?.agentId ? { agentId: extras.agentId } : {}),
    ...(safeModelId ? { modelId: safeModelId } : {}),
    ...(safeEffort ? { effort: safeEffort } : {}),
    ...(extras?.localDir?.trim() ? { localDir: extras.localDir.trim() } : {}),
    text,
    today: iso(),
    activePlan: fresh ? null : ids.indexOf(s.active) + 1 || null,
    activeList: fresh ? null : lists.findIndex((l) => l.id === s.active) + 1 || null,
    plans: isolated
      ? []
      : ids.map((id) => {
          const original = s.events.find((e) => e.id === id);
          const plan = s.tasks.find((t): t is Plan => t.kind === "plan" && t.id === id);
          return {
            title: original?.title ?? plan?.title,
            original: time(original),
            draft: time(plan?.status === "draft" ? plan.choice : undefined),
          };
        }),
    lists: isolated
      ? []
      : lists.map((l) => ({
          title: l.title,
          items: l.items.map(({ label, done, important }) => ({
            label,
            done,
            important,
          })),
        })),
  });
  if (!data.success) throw Error(messages.input);
  return data.data;
}

const CLARIFY_MSG = {
  ambiguous: "可以再补充一点具体要求，我来继续帮你完善当前内容。",
  time: "请说明日期、开始时间和时长。",
  unsupported: "暂时无法直接执行该操作，可以换个说法或继续追问。",
  confirm: "请在日程预览中确认或取消改动。",
} as const;

const ITEM_VERB = {
  done: "完成",
  undo: "恢复未完成",
  star: "标为重要",
  unstar: "取消重要",
} as const;

export function preview(
  state: Workspace,
  intent: Intent,
  fresh: boolean,
  source = "Codex",
  opts?: {
    surfaceId?: string;
    registry?: ExtensionRegistry;
    agentId?: string;
    modelId?: string;
    effort?: ReasoningEffort;
    localDir?: string;
    morphedRows?: import("./studio.ts").Row[];
  },
) {
  const reg = opts?.registry ?? extensions;
  const s = structuredClone(state);
  const current = active(s);
  const { lists, ids } = references(s);
  const invalid = (): never => {
    throw Error(messages.invalid);
  };
  let review = "";
  const isBoldMorphIntent =
    !fresh &&
    (current?.kind === "mini" || current?.kind === "decision") &&
    (intent.action === "archetype" || intent.action === "design");
  if (
    !fresh &&
    current.kind === "mini" &&
    intent.action !== "patch" &&
    !isBoldMorphIntent
  )
    throw Error(tr("请描述要调整的界面或字段，记录可直接编辑。"));

  const morphTaskInPlace = (
    spec: Spec,
    archetypeRef?: { id: import("./ui/protocol.ts").ArchetypeId; version: 1 },
  ) => {
    const outgoing = current;
    const hasExplicitMorphedRows = Array.isArray(opts?.morphedRows);

    if (outgoing.kind === "mini") {
      const nextRows = hasExplicitMorphedRows
        ? opts!.morphedRows!
        : migrateMiniRowsForMorph(outgoing, spec);
      outgoing.title = spec.title;
      delete outgoing.alias;
      outgoing.source = source;
      outgoing.surface = compile(outgoing.id, spec);
      outgoing.layout = spec.layout;
      outgoing.filter = {};
      outgoing.search = "";
      outgoing.month = "";
      outgoing.order = "最新录入";
      outgoing.limit = spec.limit ? String(spec.limit.initial) : "";
      delete outgoing.previous;
      delete (outgoing as Mini & { hidden?: string[] }).hidden;
      delete (outgoing as Mini & { hiddenFields?: string[] }).hiddenFields;
      delete outgoing.research;
      if (outgoing.datasets && RESEARCH_BUNDLE_DATASET_ID in outgoing.datasets) {
        delete outgoing.datasets[RESEARCH_BUNDLE_DATASET_ID];
      }
      if (archetypeRef) {
        outgoing.archetype = { ...archetypeRef };
        outgoing.navigation = defaultNavigationForArchetype(
          archetypeRef.id,
          spec,
          lang,
        );
      } else {
        delete outgoing.archetype;
        delete outgoing.navigation;
      }
      ensureMiniDatasets(outgoing, spec);
      syncMiniRowsDataset(outgoing, nextRows, spec);
      return outgoing;
    }

    // Morphing a Decision (e.g., with CrossAppBriefing research) into a Mini PApp in-place
    const idx = s.tasks.findIndex((t) => t.id === outgoing.id);
    const nextRows = hasExplicitMorphedRows ? opts!.morphedRows! : [];
    const morphed: Mini & import("./model.ts").Task = {
      kind: "mini",
      id: outgoing.id,
      title: spec.title,
      input: "",
      note: "",
      source,
      surface: compile(outgoing.id, spec),
      layout: spec.layout,
      rows: [],
      month: "",
      filter: {},
      search: "",
      limit: spec.limit ? String(spec.limit.initial) : "",
      ...(archetypeRef
        ? {
            archetype: { ...archetypeRef },
            navigation: defaultNavigationForArchetype(archetypeRef.id, spec, lang),
          }
        : {}),
      ...(outgoing.position !== undefined ? { position: outgoing.position } : {}),
      ...(outgoing.pin ? { pin: outgoing.pin } : {}),
      ...(outgoing.agentId ? { agentId: outgoing.agentId } : {}),
      ...(outgoing.modelId ? { modelId: outgoing.modelId } : {}),
      ...(outgoing.effort ? { effort: outgoing.effort } : {}),
      ...(outgoing.localDir ? { localDir: outgoing.localDir } : {}),
      ...(outgoing.backendSession ? { backendSession: outgoing.backendSession } : {}),
      ...(outgoing.turns ? { turns: outgoing.turns } : {}),
      ...(outgoing.checkpoints ? { checkpoints: outgoing.checkpoints } : {}),
      ...(outgoing.forkedFrom ? { forkedFrom: outgoing.forkedFrom } : {}),
    };
    ensureMiniDatasets(morphed, spec);
    syncMiniRowsDataset(morphed, nextRows, spec);
    if (idx >= 0) s.tasks[idx] = morphed;
    else s.tasks.push(morphed);
    s.active = morphed.id;
    return morphed;
  };

  const installMini = (spec: Spec) =>
    install(
      s,
      spec,
      source,
      !fresh && current.kind === "mini" ? current : undefined,
      fresh ? s.goal : current.input,
      undefined,
      opts?.surfaceId,
      reg,
    );

  switch (intent.action) {
    case "answer":
      return invalid();
    case "patch": {
      if (fresh || current.kind !== "mini") return invalid();
      assertPureViewSpec(intent, "PatchIntent");
      const h = reg.getHarness();
      const beforeSpec = h ? tree(current).spec : undefined;
      const beforeHidden = h ? hiddenOf(current) : [];
      const beforeLayout = current.layout ?? beforeSpec?.layout ?? "cards";
      applyPatch(current, intent, source);
      if (h && beforeSpec) {
        const afterSpec = tree(current).spec;
        const afterHidden = hiddenOf(current);
        const pureOps = intent.ops
          .map((op) => patchOp.safeParse(op))
          .filter((r) => r.success)
          .map((r) => r.data);
        if (pureOps.length) {
          const addedFields = extractAddedFieldsFromOps(pureOps);
          recordMiniHarnessTrace(h, {
            taskId: current.id,
            fallbackCue: current.title,
            archetypeId: current.archetype?.id,
            spec: beforeSpec,
            initialLayout: beforeLayout,
            initialHidden: beforeHidden,
            correction: { kind: "patch", ops: pureOps },
            outcome: {
              finalLayout: current.layout ?? afterSpec.layout,
              ...(addedFields.length ? { addedFields } : {}),
              ...(afterHidden.length ? { hiddenBlocks: afterHidden } : {}),
            },
          });
        }
      }
      break;
    }
    case "discover":
      startDiscovery(
        s,
        intent.view,
        intent,
        /^(离线模拟|模拟|Mock)/i.test(s.goal.trim()),
      );
      break;
    case "archetype": {
      assertPureViewSpec(intent.archetype, "ArchetypeSelection");
      const compiled = compileArchetype(intent.archetype, lang);
      if (isBoldMorphIntent) {
        const morphed = morphTaskInPlace(compiled.spec, {
          id: compiled.id,
          version: compiled.version,
        });
        const v = compiled.view;
        if (v.order) morphed.order = v.order;
        if (Object.keys(v.filter).length)
          morphed.filter = { ...morphed.filter, ...v.filter };
        if (v.search) morphed.search = v.search;
        if (v.month) morphed.month = v.month;
        if (v.limit !== undefined) morphed.limit = v.limit;
        if (v.hidden?.length)
          (morphed as Mini & { hidden?: string[] }).hidden = v.hidden.slice();
        if (compiled.explicitLayout) morphed.layout = compiled.explicitLayout;
        if (compiled.explicitDensity)
          (morphed as ChoiceApp).density = compiled.explicitDensity;
        break;
      }
      installMini(compiled.spec);
      const task = active(s);
      if (task.kind === "mini") {
        task.archetype = { id: compiled.id, version: compiled.version };
        const h = reg.getHarness();
        const navDefault = h?.getNavigationDefault(compiled.id);
        if (!task.navigation) {
          task.navigation = defaultNavigationForArchetype(
            compiled.id,
            compiled.spec,
            lang,
            navDefault ? { defaultOpenItemMode: navDefault.openItemMode } : undefined,
          );
        }
        const v = compiled.view;
        if (v.order) task.order = v.order;
        if (Object.keys(v.filter).length) task.filter = { ...task.filter, ...v.filter };
        if (v.search) task.search = v.search;
        if (v.month) task.month = v.month;
        if (v.limit !== undefined) task.limit = v.limit;
        if (v.hidden?.length)
          (task as Mini & { hidden?: string[] }).hidden = v.hidden.slice();
        if (fresh) {
          applyChoices(task, s.goal, reg.resolveMemory(s, task.lane ?? "demo"));
          if (compiled.explicitLayout) task.layout = compiled.explicitLayout;
          if (compiled.explicitDensity)
            (task as ChoiceApp).density = compiled.explicitDensity;
          if (h) {
            const bDefault = h.getBindingDefault(compiled.id);
            if (bDefault?.defaultSort && !v.order)
              task.order = bDefault.defaultSort as typeof task.order;
            if (bDefault?.defaultHiddenFields?.length) {
              const cur = (task as Mini & { hiddenFields?: string[] }).hiddenFields ?? [];
              (task as Mini & { hiddenFields?: string[] }).hiddenFields = Array.from(
                new Set([...cur, ...bDefault.defaultHiddenFields]),
              );
            }
            h.rememberTaskOrigin(task.id, {
              intentCue: s.goal || task.title,
              initial: buildTraceInitial(compiled.spec, compiled.id, {
                layout: task.layout ?? compiled.spec.layout,
                density: (task as ChoiceApp).density,
                preset: intent.archetype.params.preset ?? undefined,
                hiddenBlocks: hiddenOf(task),
                openItemMode: navDefault?.openItemMode ?? "drawer",
              }),
            });
          }
        }
      }
      break;
    }
    case "design": {
      assertPureViewSpec(intent.spec, "StudioSpec");
      if (isBoldMorphIntent) {
        morphTaskInPlace(intent.spec);
        break;
      }
      installMini(intent.spec);
      const task = active(s);
      if (fresh && task.kind === "mini") {
        applyChoices(task, s.goal, reg.resolveMemory(s, task.lane ?? "demo"));
        const h = reg.getHarness();
        if (h) {
          const specNow = tree(task).spec;
          const arch =
            task.archetype?.id ??
            (specNow.progress ? "progress" : specNow.limit ? "budget" : "custom");
          h.rememberTaskOrigin(task.id, {
            intentCue: s.goal || task.title,
            initial: buildTraceInitial(specNow, arch, {
              layout: task.layout ?? specNow.layout,
              density: (task as ChoiceApp).density,
              openItemMode: "drawer",
            }),
          });
        }
      }
      break;
    }
    case "compose":
      assertPureViewSpec(intent, "ComposeIntent");
      compose(s, intent, source, fresh ? s.goal : current.input);
      break;
    case "clarify":
      throw Error(tr(CLARIFY_MSG[intent.reason]));
    case "schedule":
    case "move": {
      const d = slot(intent.date, intent.start, intent.minutes);
      if (!valid(d)) throw Error(tr("不支持跨日安排，请调整开始时间或时长。"));
      if (intent.action === "schedule")
        startPlan(s, { ...d, title: intent.title, id: uid() }, d);
      else {
        const id = ids[intent.plan - 1] ?? invalid();
        const src =
          s.events.find((e) => e.id === id) ??
          s.tasks.find((t) => t.id === id) ??
          invalid();
        startPlan(s, { ...d, id, title: src.title }, d);
      }
      break;
    }
    case "option": {
      if (fresh || current.kind !== "plan" || current.status !== "draft")
        return invalid();
      current.choice = options(s, current)[intent.option - 1] ?? invalid();
      current.date = current.choice.date;
      break;
    }
    case "openPlan": {
      const id = ids[intent.plan - 1] ?? invalid();
      if (s.tasks.some((t) => t.id === id)) openTask(s, id);
      else startPlan(s, s.events.find((e) => e.id === id) ?? invalid());
      break;
    }
    case "createList":
      review =
        tr("新建「") +
        intent.title +
        tr("」") +
        (intent.items.length ? tr("：") + intent.items.join(tr("、")) : "");
      createList(s, intent.title, intent.items);
      break;
    default: {
      const list = lists[intent.list - 1] ?? invalid();
      if (intent.action === "add") {
        review =
          tr("添加到「") + list.title + tr("」") + tr("：") + intent.items.join(tr("、"));
        intent.items.forEach((item) => addItem(list, item));
      } else if (intent.action !== "openList") {
        const item = list.items[intent.item - 1] ?? invalid();
        const verb = tr(ITEM_VERB[intent.action]);
        review =
          list.title +
          " · " +
          verb +
          (lang === "zh" ? "「" : " “") +
          item.label +
          tr("」");
        if (intent.action === "done" || intent.action === "undo")
          item.done = intent.action === "done";
        else item.important = intent.action === "star";
        list.filter = "全部";
      }
      openTask(s, list.id);
    }
  }
  if (fresh) {
    s.goal = "";
    delete s.draftAgentId;
    delete s.draftModelId;
    delete s.draftEffort;
    delete s.draftLocalDir;
    const created = active(s);
    if (created) {
      if (opts?.agentId) created.agentId = opts.agentId;
      const safeModelId = normalizeModelOverride(opts?.modelId);
      const safeEffort = normalizeEffortOverride(opts?.effort);
      if (safeModelId) created.modelId = safeModelId;
      if (safeEffort) created.effort = safeEffort;
      if (opts?.localDir?.trim()) created.localDir = opts.localDir.trim();
    }
  } else current.input = "";
  s.question = "";
  active(s).note =
    intent.action === "patch" && current.kind === "mini" ? patchSummary(current) : "";
  return { next: s, review };
}
