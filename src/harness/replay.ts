import { z } from "zod/v4";
import { archetypeCatalog, archetypeIds, type ArchetypeId } from "../ui/archetypes.ts";
import type { PatchOp, StudioField } from "../ui/protocol.ts";
import {
  applyHarnessDiff,
  assertHarnessImmutableKernel,
  harnessDiffSchema,
  type ArchetypeCueRule,
  type BindingDefaultRule,
  type HarnessDiff,
  type HarnessSurfaceSpec,
  type NavigationDefaultRule,
  type RoutingHints,
  type UserRecipeRule,
} from "./surface.ts";
import {
  extractIntentTokens,
  type AddedFieldSummary,
  type CorrectionTrace,
} from "./trace.ts";
import { areTopicTitlesSimilar } from "../evolutionGate.ts";
import { validateGeneralizableEvolution } from "../reflection.ts";

export const HARNESS_AUTO_PERIOD_MS = 24 * 60 * 60 * 1000;

export const proposalEvidenceSchema = z.strictObject({
  traceIds: z.array(z.string().trim().min(1).max(64)).max(40),
  sampleCount: z.number().int().min(0).max(40),
  summary: z.string().trim().min(1).max(200),
});
export type ProposalEvidence = z.infer<typeof proposalEvidenceSchema>;

export const harnessProposalSchema = z.strictObject({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._:-]+$/),
  createdAt: z.string().trim().min(10).max(40),
  cue: z.string().trim().min(1).max(100),
  lesson: z.string().trim().min(1).max(200),
  evidence: proposalEvidenceSchema,
  diff: harnessDiffSchema,
  targetArchetype: z.enum(archetypeIds).optional(),
  source: z.enum(["offline-replay", "reflect-model"]).default("offline-replay"),
});
export type HarnessProposal = z.infer<typeof harnessProposalSchema>;

export const probeReasonSchema = z.enum([
  "passed",
  "kernel_or_schema_rejected",
  "overfit_rejected",
  "no_improvement",
  "regression_detected",
  "user_undid_pattern",
  "conflict_detected",
]);
export type ProbeReason = z.infer<typeof probeReasonSchema>;

export const probeSummarySchema = z.strictObject({
  passed: z.boolean(),
  reason: probeReasonSchema,
  detail: z.string().trim().min(1).max(240),
  testedSamples: z.number().int().min(0),
  improvedSamples: z.number().int().min(0),
  regressedSamples: z.number().int().min(0),
  baselineSteps: z.number().int().min(0),
  candidateSteps: z.number().int().min(0),
  stepReduction: z.number().int(),
  checkedAt: z.string().trim().min(10).max(40),
});
export type ProbeSummary = z.infer<typeof probeSummarySchema>;

export type HarnessMatchResult = {
  matchedRule?: ArchetypeCueRule;
  matchedRecipe?: UserRecipeRule;
  targetArchetype?: ArchetypeId;
  layoutOverride?: "cards" | "table";
  densityOverride?: "compact" | "comfortable";
  chartOverride?: boolean;
  deltaOps: PatchOp[];
  navigationDefault?: NavigationDefaultRule;
  bindingDefault?: BindingDefaultRule;
  toolGuidance: string[];
  routingHints: RoutingHints;
};

function matchesRuleKeywords(
  textLower: string,
  tokens: readonly string[],
  keywords: readonly string[],
  safePattern?: string,
  detectedArchetype?: ArchetypeId,
  ruleArchetype?: ArchetypeId,
): boolean {
  if (safePattern) {
    try {
      if (new RegExp(safePattern, "iu").test(textLower)) return true;
    } catch {
      /* ignore */
    }
  }
  const normalized = keywords.map((k) => k.toLowerCase());
  if (detectedArchetype && ruleArchetype === detectedArchetype) {
    return (
      normalized.includes(detectedArchetype) ||
      normalized.some((kw) => textLower.includes(kw) || tokens.includes(kw))
    );
  }
  if (!detectedArchetype) {
    let hits = 0;
    for (const kw of normalized) {
      if (kw.length >= 2 && (textLower.includes(kw) || tokens.includes(kw))) {
        hits += 1;
        if (kw.length >= 4 || /[\u4e00-\u9fff]{2,}/.test(kw) || hits >= 2) return true;
      }
    }
  }
  return false;
}

export function matchHarnessForIntent(
  spec: HarnessSurfaceSpec,
  text: string,
  detectedArchetype?: ArchetypeId,
  explicitOpts?: {
    explicitLayout?: "cards" | "table";
    explicitChart?: boolean;
    explicitDirty?: boolean;
  },
): HarnessMatchResult {
  const textLower = text.normalize("NFKC").toLowerCase();
  const tokens = extractIntentTokens(text);
  const suppressOverrides = Boolean(explicitOpts?.explicitDirty);

  const matchedRecipe = suppressOverrides
    ? undefined
    : spec.l2.userRecipes.find(
        (r) =>
          (!detectedArchetype || r.selection.id === detectedArchetype) &&
          matchesRuleKeywords(
            textLower,
            tokens,
            r.keywords,
            undefined,
            detectedArchetype,
            r.selection.id,
          ),
      );

  const matchedRule = suppressOverrides
    ? undefined
    : [...spec.l1.archetypeCueRules]
        .sort((a, b) => b.priority - a.priority)
        .find(
          (r) =>
            (!detectedArchetype || r.targetArchetype === detectedArchetype) &&
            matchesRuleKeywords(
              textLower,
              tokens,
              r.keywords,
              r.safePattern,
              detectedArchetype,
              r.targetArchetype,
            ),
        );

  const resolvedArchetype =
    detectedArchetype ?? matchedRecipe?.selection.id ?? matchedRule?.targetArchetype;
  const layoutOverride =
    !suppressOverrides && !explicitOpts?.explicitLayout
      ? (matchedRecipe?.preferredLayout ??
        matchedRecipe?.selection.params.layout ??
        matchedRule?.defaultLayout)
      : undefined;
  const densityOverride = !suppressOverrides
    ? (matchedRecipe?.preferredDensity ??
      matchedRecipe?.selection.params.density ??
      matchedRule?.defaultDensity)
    : undefined;
  const chartOverride =
    !suppressOverrides && explicitOpts?.explicitChart === undefined
      ? (matchedRecipe?.selection.params.chart ?? matchedRule?.defaultChart)
      : undefined;

  const deltaOps: PatchOp[] = [];
  const seenLabels = new Set<string>();
  const pushDelta = (ops?: readonly PatchOp[]) => {
    for (const op of ops ?? []) {
      if (op.op === "layout" && explicitOpts?.explicitLayout) continue;
      if (op.op === "addField") {
        const key = op.field.label.trim().toLowerCase();
        if (seenLabels.has(key)) continue;
        seenLabels.add(key);
      }
      if (deltaOps.length < 8) deltaOps.push(op);
    }
  };
  if (!suppressOverrides) {
    pushDelta(matchedRecipe?.selection.delta);
    pushDelta(matchedRule?.defaultDelta);
  }

  return {
    matchedRule,
    matchedRecipe,
    targetArchetype: resolvedArchetype,
    layoutOverride,
    densityOverride,
    chartOverride: chartOverride ?? undefined,
    deltaOps,
    navigationDefault: resolvedArchetype
      ? spec.l2.navigationDefaults[resolvedArchetype]
      : undefined,
    bindingDefault: resolvedArchetype
      ? spec.l2.bindingDefaults.find((b) => b.archetypeId === resolvedArchetype)
      : undefined,
    toolGuidance: spec.l1.toolGuidance
      .filter(
        (g) =>
          g.scope === "global" ||
          (resolvedArchetype !== undefined && g.scope === resolvedArchetype),
      )
      .map((g) => g.hint),
    routingHints: spec.l1.routingHints,
  };
}

export type SimulatedTraceEval = {
  steps: number;
  archetypeId: ArchetypeId | "custom";
  layout: "cards" | "table";
  fieldLabels: string[];
  hiddenBlocks: string[];
  openItemMode?: "drawer" | "detail";
};

export function simulateHarnessForTrace(
  spec: HarnessSurfaceSpec,
  trace: CorrectionTrace,
): SimulatedTraceEval {
  const match = matchHarnessForIntent(
    spec,
    trace.intentCue,
    trace.archetypeId === "custom" ? undefined : trace.archetypeId,
  );
  const simArchetype = match.targetArchetype ?? trace.initial.archetypeId;
  let simLayout: "cards" | "table" = match.layoutOverride ?? trace.initial.layout;
  const simFieldLabels = new Set(
    trace.initial.fieldLabels.map((l) => l.trim().toLowerCase()),
  );
  const simHidden = new Set<string>(trace.initial.hiddenBlocks);
  const simOpenMode = match.navigationDefault?.openItemMode ?? trace.initial.openItemMode;

  for (const op of match.deltaOps) {
    if (op.op === "layout") simLayout = op.value;
    if (op.op === "addField") simFieldLabels.add(op.field.label.trim().toLowerCase());
    if (op.op === "show") {
      if (op.visible) simHidden.delete(op.block);
      else simHidden.add(op.block);
    }
  }

  let steps = 0;
  if (trace.outcome.undone || trace.correction.kind === "undoPatch") {
    const reverted =
      trace.correction.kind === "undoPatch" ? (trace.correction.revertedOps ?? []) : [];
    for (const op of reverted) {
      if (
        op.op === "layout" &&
        simLayout === op.value &&
        op.value !== trace.initial.layout
      )
        steps += 1;
      if (
        op.op === "addField" &&
        simFieldLabels.has(op.field.label.trim().toLowerCase()) &&
        !trace.initial.fieldLabels.some(
          (l) => l.trim().toLowerCase() === op.field.label.trim().toLowerCase(),
        )
      )
        steps += 1;
      if (op.op === "show" && !op.visible && simHidden.has(op.block)) steps += 1;
    }
  } else {
    if (simArchetype !== trace.outcome.finalArchetypeId) steps += 2;
    if (simLayout !== trace.outcome.finalLayout) steps += 1;
    for (const added of trace.outcome.addedFields ?? []) {
      if (!simFieldLabels.has(added.label.trim().toLowerCase())) steps += 1;
    }
    for (const hidden of trace.outcome.hiddenBlocks ?? []) {
      if (!simHidden.has(hidden)) steps += 1;
    }
    if (trace.outcome.openItemMode && simOpenMode !== trace.outcome.openItemMode)
      steps += 1;
  }

  return {
    steps,
    archetypeId: simArchetype,
    layout: simLayout,
    fieldLabels: [...simFieldLabels],
    hiddenBlocks: [...simHidden],
    openItemMode: simOpenMode,
  };
}

function slugifyId(raw: string, max = 20, fallback = "rule"): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, max) || fallback
  );
}

function makeSafeFieldId(
  archetypeId: ArchetypeId,
  label: string,
  usedIds: Set<string>,
): string {
  const ascii = slugifyId(label, 18, "");
  const base = ascii ? `h_${ascii}` : "h_field";
  const taken = new Set([
    ...archetypeCatalog[archetypeId]
      .build(archetypeCatalog[archetypeId].defaultPreset, "en")
      .fields.map((f) => f.id),
    ...usedIds,
  ]);
  let candidate = base;
  for (let idx = 1; taken.has(candidate); idx++) candidate = `${base}_${idx}`;
  usedIds.add(candidate);
  return candidate;
}

function countCrossTaskSupport(list: readonly CorrectionTrace[]): number {
  const seenPapps = new Set<string>();
  const distinctCues: string[] = [];
  let untaggedCount = 0;

  for (const t of list) {
    if (t.pappId) {
      if (seenPapps.has(t.pappId)) continue;
      seenPapps.add(t.pappId);
      if (
        distinctCues.some((existing) => areTopicTitlesSimilar(existing, t.intentCue))
      ) {
        continue;
      }
      distinctCues.push(t.intentCue);
    } else {
      untaggedCount += 1;
    }
  }
  return distinctCues.length + untaggedCount;
}

function pushMapList<K, V>(map: Map<K, V[]>, key: K, item: V): void {
  const list = map.get(key) ?? [];
  list.push(item);
  map.set(key, list);
}

export function proposeHarnessEvolutions(
  traces: readonly CorrectionTrace[],
  currentSpec: HarnessSurfaceSpec,
  opts?: { minSupport?: number; now?: number; lang?: "en" | "zh" },
): HarnessProposal[] {
  const minSupport = Math.max(1, opts?.minSupport ?? 2);
  const nowIso = new Date(opts?.now ?? Date.now()).toISOString();
  const zh = opts?.lang === "zh";
  const proposals: HarnessProposal[] = [];

  const undoneCounts = new Map<string, number>();
  const bumpUndo = (k: string) => undoneCounts.set(k, (undoneCounts.get(k) ?? 0) + 1);
  const byArchetype = new Map<ArchetypeId, CorrectionTrace[]>();

  for (const t of traces) {
    if (t.correction.kind === "undoPatch" || t.outcome.undone) {
      const ops =
        t.correction.kind === "undoPatch" ? (t.correction.revertedOps ?? []) : [];
      for (const op of ops) {
        if (op.op === "addField")
          bumpUndo(`${t.archetypeId}:field:${op.field.label.trim().toLowerCase()}`);
        else if (op.op === "layout") bumpUndo(`${t.archetypeId}:layout:${op.value}`);
        else if (op.op === "show" && !op.visible)
          bumpUndo(`${t.archetypeId}:hide:${op.block}`);
      }
      continue;
    }
    const arch =
      t.outcome.finalArchetypeId !== "custom"
        ? t.outcome.finalArchetypeId
        : t.archetypeId !== "custom"
          ? t.archetypeId
          : undefined;
    if (arch) pushMapList(byArchetype, arch, t);
  }

  for (const [archId, group] of byArchetype.entries()) {
    const layoutVotes = new Map<"cards" | "table", CorrectionTrace[]>();
    const fieldVotes = new Map<
      string,
      { sample: AddedFieldSummary; traces: CorrectionTrace[] }
    >();
    const hideVotes = new Map<"metrics" | "chart" | "limit", CorrectionTrace[]>();
    const navVotes = new Map<"drawer" | "detail", CorrectionTrace[]>();

    for (const t of group) {
      if (t.outcome.finalLayout !== t.initial.layout || t.correction.kind === "layout") {
        pushMapList(layoutVotes, t.outcome.finalLayout, t);
      }
      for (const f of t.outcome.addedFields ?? []) {
        const key = f.label.trim().toLowerCase();
        const existing = fieldVotes.get(key) ?? { sample: f, traces: [] };
        existing.traces.push(t);
        fieldVotes.set(key, existing);
      }
      for (const blk of t.outcome.hiddenBlocks ?? []) {
        if (!t.initial.hiddenBlocks.includes(blk)) pushMapList(hideVotes, blk, t);
      }
      if (t.correction.kind === "navigation") pushMapList(navVotes, t.correction.to, t);
      else if (
        t.outcome.openItemMode &&
        t.initial.openItemMode &&
        t.outcome.openItemMode !== t.initial.openItemMode
      ) {
        pushMapList(navVotes, t.outcome.openItemMode, t);
      }
    }

    const evidenceTraces = new Map<string, CorrectionTrace>();
    let chosenLayout: "cards" | "table" | undefined;
    const bestLayout = [...layoutVotes.entries()].sort(
      (a, b) => b[1].length - a[1].length,
    )[0];
    if (bestLayout) {
      const [layoutVal, list] = bestLayout;
      const distinctSupport = countCrossTaskSupport(list);
      const hasPinned = list.some((x) => x.outcome.pinned);
      const eff =
        distinctSupport >= 2 || minSupport <= 1
          ? distinctSupport + (hasPinned ? 1 : 0)
          : distinctSupport;
      if (
        eff >= minSupport &&
        list.length > (undoneCounts.get(`${archId}:layout:${layoutVal}`) ?? 0)
      ) {
        chosenLayout = layoutVal;
        list.forEach((t) => evidenceTraces.set(t.id, t));
      }
    }

    const deltaOps: PatchOp[] = [];
    const usedFieldIds = new Set<string>();
    const addedLabels: string[] = [];
    const baseSpecFields = archetypeCatalog[archId].build(
      archetypeCatalog[archId].defaultPreset,
      "en",
    ).fields;

    for (const [key, entry] of fieldVotes.entries()) {
      const distinctSupport = countCrossTaskSupport(entry.traces);
      const hasPinned = entry.traces.some((x) => x.outcome.pinned);
      const eff =
        distinctSupport >= 2 || minSupport <= 1
          ? distinctSupport + (hasPinned ? 1 : 0)
          : distinctSupport;
      if (
        eff < minSupport ||
        entry.traces.length <= (undoneCounts.get(`${archId}:field:${key}`) ?? 0)
      )
        continue;
      if (baseSpecFields.some((f) => f.label.trim().toLowerCase() === key)) continue;
      deltaOps.push({
        op: "addField",
        field: {
          id: makeSafeFieldId(archId, entry.sample.label, usedFieldIds),
          label: entry.sample.label,
          type: entry.sample.type === "choice" ? "text" : entry.sample.type,
          options: [],
        },
      });
      addedLabels.push(entry.sample.label);
      entry.traces.forEach((t) => evidenceTraces.set(t.id, t));
    }

    const hiddenNames: string[] = [];
    for (const [blk, list] of hideVotes.entries()) {
      if (
        countCrossTaskSupport(list) >= minSupport &&
        list.length > (undoneCounts.get(`${archId}:hide:${blk}`) ?? 0)
      ) {
        deltaOps.push({ op: "show", block: blk, visible: false });
        hiddenNames.push(blk);
        list.forEach((t) => evidenceTraces.set(t.id, t));
      }
    }

    if (chosenLayout || deltaOps.length > 0) {
      const existingRule = currentSpec.l1.archetypeCueRules.find(
        (r) => r.id === `cue.${archId}.default`,
      );
      const mergedDelta: PatchOp[] = existingRule?.defaultDelta
        ? structuredClone(existingRule.defaultDelta)
        : [];
      for (const op of deltaOps) {
        if (
          op.op === "addField" &&
          mergedDelta.some(
            (x) =>
              x.op === "addField" &&
              x.field.label.trim().toLowerCase() === op.field.label.trim().toLowerCase(),
          )
        )
          continue;
        if (
          op.op === "show" &&
          mergedDelta.some((x) => x.op === "show" && x.block === op.block)
        )
          continue;
        if (mergedDelta.length < 8) mergedDelta.push(op);
      }
      const evList = [...evidenceTraces.values()];
      const tokenFreq = new Map<string, number>();
      for (const t of evList)
        for (const tok of t.intentTokens)
          tokenFreq.set(tok, (tokenFreq.get(tok) ?? 0) + 1);
      const topTokens = [...tokenFreq.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([k]) => k)
        .filter((k) => k !== archId)
        .slice(0, 5);
      const rule: ArchetypeCueRule = {
        id: `cue.${archId}.default`,
        cue: `${archId}${chosenLayout ? ` → ${chosenLayout}` : ""}${addedLabels.length ? ` +[${addedLabels.join(",")}]` : ""}`.slice(
          0,
          80,
        ),
        keywords: Array.from(new Set([archId, ...topTokens])).slice(0, 8),
        targetArchetype: archId,
        ...(chosenLayout
          ? { defaultLayout: chosenLayout }
          : existingRule?.defaultLayout
            ? { defaultLayout: existingRule.defaultLayout }
            : {}),
        ...(mergedDelta.length ? { defaultDelta: mergedDelta } : {}),
        priority: 60,
      };
      const baselineSteps = evList.reduce(
        (acc, t) => acc + simulateHarnessForTrace(currentSpec, t).steps,
        0,
      );
      if (baselineSteps > 0) {
        const parts = [
          chosenLayout &&
            (zh
              ? `默认切换为${chosenLayout === "table" ? "表格" : "卡片"}布局`
              : `default to ${chosenLayout} layout`),
          addedLabels.length &&
            (zh
              ? `预置字段 ${addedLabels.join("、")}`
              : `include field(s): ${addedLabels.join(", ")}`),
          hiddenNames.length &&
            (zh
              ? `默认隐藏 ${hiddenNames.join("、")}`
              : `hide block(s): ${hiddenNames.join(", ")}`),
        ].filter(Boolean) as string[];
        proposals.push({
          id: `prop_${archId}_${slugifyId(parts.join("_"))}_${evList.length}`,
          createdAt: nowIso,
          cue: rule.cue,
          lesson: zh
            ? `针对 ${archId} 类意图：${parts.join("，")}`
            : `For ${archId} intents: ${parts.join("; ")}`,
          evidence: {
            traceIds: evList.map((t) => t.id),
            sampleCount: evList.length,
            summary: zh
              ? `基于 ${evList.length} 条重复修正轨迹提炼（仅结构摘要）`
              : `Extracted from ${evList.length} repeated structural correction trace(s)`,
          },
          diff: { l1: { archetypeCueRules: { upsert: [rule] } } },
          targetArchetype: archId,
          source: "offline-replay",
        });
      }
    }

    const bestNav = [...navVotes.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    if (bestNav && countCrossTaskSupport(bestNav[1]) >= minSupport) {
      const [mode, list] = bestNav;
      if (currentSpec.l2.navigationDefaults[archId]?.openItemMode !== mode) {
        proposals.push({
          id: `prop_nav_${archId}_${mode}_${list.length}`,
          createdAt: nowIso,
          cue: `${archId} openItem → ${mode}`,
          lesson: zh
            ? `在 ${archId} 中默认以${mode === "detail" ? "全页详情" : "详情抽屉"}打开条目`
            : `Open ${archId} items in ${mode} view by default`,
          evidence: {
            traceIds: list.map((t) => t.id),
            sampleCount: list.length,
            summary: zh
              ? `基于 ${list.length} 次条目打开方式切换轨迹`
              : `Observed across ${list.length} item-inspection mode switches`,
          },
          diff: {
            l2: {
              navigationDefaults: {
                upsert: {
                  [archId]: { openItemMode: mode, preserveReturnContext: true },
                },
              },
            },
          },
          targetArchetype: archId,
          source: "offline-replay",
        });
      }
    }
  }
  return proposals;
}

export function probeHarnessProposal(
  baselineSpec: HarnessSurfaceSpec,
  rawProposal: unknown,
  traces: readonly CorrectionTrace[],
  now = Date.now(),
): {
  summary: ProbeSummary;
  candidateSpec?: HarnessSurfaceSpec;
  proposal?: HarnessProposal;
} {
  const checkedAt = new Date(now).toISOString();
  const makeSummary = (
    passed: boolean,
    reason: ProbeReason,
    detail: string,
    stats = { improved: 0, regressed: 0, base: 0, cand: 0 },
  ): ProbeSummary => ({
    passed,
    reason,
    detail,
    testedSamples: traces.length,
    improvedSamples: stats.improved,
    regressedSamples: stats.regressed,
    baselineSteps: stats.base,
    candidateSteps: stats.cand,
    stepReduction: stats.base - stats.cand,
    checkedAt,
  });

  let proposal: HarnessProposal;
  let candidateSpec: HarnessSurfaceSpec;
  try {
    assertHarnessImmutableKernel(rawProposal, "HarnessProposal");
    const parsed = harnessProposalSchema.safeParse(rawProposal);
    if (!parsed.success)
      throw new Error(
        parsed.error.issues[0]?.message ?? "Invalid HarnessProposal schema",
      );
    proposal = parsed.data;
    candidateSpec = applyHarnessDiff(structuredClone(baselineSpec), proposal.diff);
  } catch (err) {
    return {
      summary: makeSummary(
        false,
        "kernel_or_schema_rejected",
        err instanceof Error ? err.message : "Rejected by security kernel",
      ),
    };
  }

  // R60 Guardrail 3: Reject overfitted proposals carrying narrow proper nouns,
  // long literal prompt copies, or single-instance narrow regexes.
  const cueChecks = [
    validateGeneralizableEvolution({ text: proposal.cue, kind: "harness-cue" }),
    validateGeneralizableEvolution({ text: proposal.lesson, kind: "harness-cue" }),
    ...(proposal.diff.l1?.archetypeCueRules?.upsert ?? []).flatMap((r) => [
      validateGeneralizableEvolution({
        text: r.cue,
        kind: "harness-cue",
        keywords: r.keywords,
      }),
      ...(r.safePattern
        ? [
            validateGeneralizableEvolution({
              text: r.safePattern,
              kind: "harness-regex",
            }),
          ]
        : []),
    ]),
    ...(proposal.diff.l1?.toolGuidance?.upsert ?? []).map((g) =>
      validateGeneralizableEvolution({ text: g.hint, kind: "harness-cue" }),
    ),
    ...(proposal.diff.l2?.userRecipes?.upsert ?? []).map((rec) =>
      validateGeneralizableEvolution({
        text: rec.cue,
        kind: "harness-cue",
        keywords: rec.keywords,
      }),
    ),
  ];
  const overfitHit = cueChecks.find((c) => !c.ok);
  if (overfitHit) {
    return {
      proposal,
      summary: makeSummary(
        false,
        "overfit_rejected",
        `Rejected (${overfitHit.code}): ${overfitHit.reason ?? "Overfitted to a narrow instance"}`,
      ),
    };
  }

  let base = 0;
  let cand = 0;
  let improved = 0;
  let regressed = 0;
  let undoConflicts = 0;

  for (const trace of traces) {
    const b = simulateHarnessForTrace(baselineSpec, trace).steps;
    const c = simulateHarnessForTrace(candidateSpec, trace).steps;
    base += b;
    cand += c;
    if (c < b) improved += 1;
    else if (c > b) {
      if (trace.outcome.undone || trace.correction.kind === "undoPatch")
        undoConflicts += 1;
      else regressed += 1;
    }
  }

  const stats = { improved, regressed, base, cand };
  if (undoConflicts > 0 && undoConflicts >= improved) {
    return {
      proposal,
      summary: makeSummary(
        false,
        "user_undid_pattern",
        `Rejected: conflicts with ${undoConflicts} explicit user undo trace(s)`,
        { ...stats, regressed: regressed + undoConflicts },
      ),
    };
  }
  if (regressed > 0) {
    return {
      proposal,
      summary: makeSummary(
        false,
        "regression_detected",
        `Rejected: caused regression on ${regressed} historical trace(s)`,
        stats,
      ),
    };
  }
  if (improved === 0 || base - cand <= 0) {
    return {
      proposal,
      summary: makeSummary(
        false,
        "no_improvement",
        "Rejected: candidate did not reduce correction steps on replay samples",
        stats,
      ),
    };
  }
  return {
    proposal,
    candidateSpec,
    summary: makeSummary(
      true,
      "passed",
      `Verified on ${traces.length} trace(s): improved ${improved}, reduced ${base - cand} correction step(s), 0 regressions`,
      stats,
    ),
  };
}

export type { StudioField };
