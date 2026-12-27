import { z } from "zod/v4";
import {
  archetypeIds,
  type ArchetypeId,
  type ArchetypePreset,
} from "../ui/archetypes.ts";
import {
  archetypePresets,
  id as fieldIdSchema,
  label as labelSchema,
  patchBlock,
  patchOp,
  type PatchOp,
  type StudioField,
} from "../ui/protocol.ts";
import { walkSafePayload, wordSet } from "../ui/guards.ts";
import { assertHarnessImmutableKernel, HarnessKernelError } from "./surface.ts";

export const MAX_CORRECTION_TRACES = 40;

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const URL_RE = /https?:\/\/\S+/i;
const TOKEN_RE =
  /\b(?:Bearer\s+[A-Za-z0-9._-]{10,}|ghp_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{12,}|ya29\.[A-Za-z0-9._-]{12,})\b/i;
const ABS_PATH_RE = /(?:^|\s)(?:\/(?:Users|home|etc|var|root|tmp)\/\S+|[A-Za-z]:\\\S+)/;
const STOP_WORDS = wordSet(
  "a an the my for to of in on with and or create build make new another open show please app view table cards card layout 请 帮我 给我 新建 创建 制作 做一个 一个 一份 打开 查看 应用 新的 另一个 再做",
);
const ZH_KNOWN =
  "收件箱 邮件 通知 分诊 看板 任务 缺陷 调研 对比 比价 选型 酒店 商品 开源 阅读 课程 项目 进度 预算 家庭 旅行 活动 工单 客服 需求 周报 复盘".split(
    " ",
  );

export const sanitizeIntentCue = (raw: string): string =>
  raw
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}<>]/gu, " ")
    .replace(EMAIL_RE, " ")
    .replace(URL_RE, " ")
    .replace(TOKEN_RE, " ")
    .replace(ABS_PATH_RE, " ")
    .replace(/\b\d{5,}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

export function extractIntentTokens(raw: string): string[] {
  const cue = sanitizeIntentCue(raw).toLowerCase();
  if (!cue) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (token: string) => {
    const t = token.trim();
    if (
      !t ||
      t.length < 2 ||
      t.length > 24 ||
      STOP_WORDS.has(t) ||
      seen.has(t) ||
      /^\d+$/.test(t)
    )
      return;
    seen.add(t);
    out.push(t);
  };
  for (const m of cue.matchAll(/[a-z][a-z0-9_-]{1,23}/g)) {
    push(m[0]);
    if (out.length >= 8) return out;
  }
  for (const kw of ZH_KNOWN) {
    if (cue.includes(kw)) {
      push(kw);
      if (out.length >= 8) return out;
    }
  }
  for (const m of cue.matchAll(/[\u4e00-\u9fff]{2,6}/g)) {
    if (!STOP_WORDS.has(m[0])) push(m[0].slice(0, 4));
    if (out.length >= 8) return out;
  }
  return out;
}

const archetypeOrCustom = z.enum([...archetypeIds, "custom"]);
const layoutEnum = z.enum(["cards", "table"]);
const openModeEnum = z.enum(["drawer", "detail"]);

const addedFieldSummarySchema = z.strictObject({
  id: fieldIdSchema,
  label: labelSchema,
  type: z.enum(["text", "number", "integer", "percent", "money", "date", "choice"]),
});
export type AddedFieldSummary = z.infer<typeof addedFieldSummarySchema>;

export const traceInitialSummarySchema = z.strictObject({
  archetypeId: archetypeOrCustom,
  preset: z.enum(archetypePresets).optional(),
  layout: layoutEnum,
  density: z.enum(["compact", "comfortable"]).optional(),
  fieldIds: z.array(fieldIdSchema).max(16),
  fieldLabels: z.array(labelSchema).max(16),
  hiddenBlocks: z.array(patchBlock).max(4),
  openItemMode: openModeEnum.optional(),
  hasChart: z.boolean(),
});
export type TraceInitialSummary = z.infer<typeof traceInitialSummarySchema>;

export const traceCorrectionActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("layout"),
    from: layoutEnum,
    to: layoutEnum,
  }),
  z.strictObject({
    kind: z.literal("patch"),
    ops: z.array(patchOp).min(1).max(8),
  }),
  z.strictObject({
    kind: z.literal("undoPatch"),
    revertedOps: z.array(patchOp).max(8).optional(),
  }),
  z.strictObject({
    kind: z.literal("navigation"),
    from: openModeEnum,
    to: openModeEnum,
  }),
  z.strictObject({
    kind: z.literal("pin"),
    pinKind: z.enum(["app", "task", "view"]),
    finalLayout: layoutEnum,
    finalFieldIds: z.array(fieldIdSchema).max(16),
    finalHiddenBlocks: z.array(patchBlock).max(4),
  }),
  z.strictObject({
    kind: z.literal("archetypeSwitch"),
    from: archetypeOrCustom,
    to: z.enum(archetypeIds),
  }),
]);
export type TraceCorrectionAction = z.infer<typeof traceCorrectionActionSchema>;

export const traceOutcomeSummarySchema = z.strictObject({
  finalArchetypeId: archetypeOrCustom,
  finalLayout: layoutEnum,
  addedFields: z.array(addedFieldSummarySchema).max(8).optional(),
  hiddenBlocks: z.array(patchBlock).max(4).optional(),
  openItemMode: openModeEnum.optional(),
  pinned: z.boolean().optional(),
  undone: z.boolean().optional(),
});
export type TraceOutcomeSummary = z.infer<typeof traceOutcomeSummarySchema>;

export const correctionTraceSchema = z.strictObject({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._:-]+$/),
  at: z.string().trim().min(10).max(40),
  pappId: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z0-9._:-]+$/)
    .optional(),
  intentCue: z.string().trim().min(1).max(80),
  intentTokens: z.array(z.string().trim().min(1).max(24)).max(8),
  archetypeId: archetypeOrCustom,
  preset: z.enum(archetypePresets).optional(),
  initial: traceInitialSummarySchema,
  correction: traceCorrectionActionSchema,
  outcome: traceOutcomeSummarySchema,
});
export type CorrectionTrace = z.infer<typeof correctionTraceSchema>;

export type CorrectionTraceInput = {
  id?: string;
  at?: string;
  pappId?: string;
  intentCue: string;
  archetypeId: ArchetypeId | "custom";
  preset?: ArchetypePreset;
  initial: TraceInitialSummary;
  correction: TraceCorrectionAction;
  outcome: TraceOutcomeSummary;
};

export function assertZeroBusinessDataLeak(
  raw: unknown,
  context = "CorrectionTrace",
): void {
  assertHarnessImmutableKernel(raw, context);
  walkSafePayload(raw, {
    context,
    maxDepth: 12,
    makeError: (msg) => new HarnessKernelError(msg, "kernel_violation"),
    checkString: (v, ctx) => {
      if (EMAIL_RE.test(v))
        throw new HarnessKernelError(
          `${ctx}: email address is forbidden in structural trace`,
          "kernel_violation",
        );
      if (TOKEN_RE.test(v))
        throw new HarnessKernelError(
          `${ctx}: token/secret is forbidden in structural trace`,
          "kernel_violation",
        );
      if (ABS_PATH_RE.test(v))
        throw new HarnessKernelError(
          `${ctx}: absolute path is forbidden in structural trace`,
          "kernel_violation",
        );
    },
  });
}

let traceSeq = 0;

export function recordCorrectionTrace(
  existing: readonly CorrectionTrace[],
  input: CorrectionTraceInput,
  maxSize = MAX_CORRECTION_TRACES,
): CorrectionTrace[] {
  const fallback = input.archetypeId !== "custom" ? input.archetypeId : "app";
  const sanitizedCue = sanitizeIntentCue(input.intentCue) || fallback;
  const tokens = extractIntentTokens(sanitizedCue);
  const trace: CorrectionTrace = {
    id: input.id ?? `tr_${Date.now().toString(36)}_${(++traceSeq).toString(36)}`,
    at: input.at ?? new Date().toISOString(),
    ...(input.pappId?.trim() ? { pappId: input.pappId.trim().slice(0, 80) } : {}),
    intentCue: sanitizedCue,
    intentTokens: tokens.length ? tokens : [fallback],
    archetypeId: input.archetypeId,
    ...(input.preset ? { preset: input.preset } : {}),
    initial: {
      ...input.initial,
      fieldIds: input.initial.fieldIds.slice(0, 16),
      fieldLabels: input.initial.fieldLabels.slice(0, 16),
      hiddenBlocks: input.initial.hiddenBlocks.slice(0, 4),
    },
    correction: input.correction,
    outcome: {
      ...input.outcome,
      ...(input.outcome.addedFields?.length
        ? { addedFields: input.outcome.addedFields.slice(0, 8) }
        : {}),
      ...(input.outcome.hiddenBlocks?.length
        ? { hiddenBlocks: input.outcome.hiddenBlocks.slice(0, 4) }
        : {}),
    },
  };
  assertZeroBusinessDataLeak(trace, "CorrectionTrace");
  const next = [...existing, correctionTraceSchema.parse(trace)];
  const cap = Math.max(1, Math.min(maxSize, MAX_CORRECTION_TRACES));
  return next.length > cap ? next.slice(next.length - cap) : next;
}

export const extractAddedFieldsFromOps = (ops: readonly PatchOp[]): AddedFieldSummary[] =>
  ops
    .filter((op): op is Extract<PatchOp, { op: "addField" }> => op.op === "addField")
    .map((op) => ({
      id: op.field.id,
      label: op.field.label,
      type: op.field.type as StudioField["type"],
    }));

export type HiddenBlock = "metrics" | "chart" | "limit";
export const pickHiddenBlocks = (list?: readonly string[]): HiddenBlock[] =>
  (list ?? []).filter(
    (x): x is HiddenBlock => x === "metrics" || x === "chart" || x === "limit",
  );

export type TraceSpecLike = {
  layout: "cards" | "table";
  fields: readonly { id: string; label: string }[];
  chart?: unknown;
};

export function buildTraceInitial(
  spec: TraceSpecLike | undefined,
  archetypeId: ArchetypeId | "custom",
  opts?: {
    preset?: ArchetypePreset;
    layout?: "cards" | "table";
    density?: "compact" | "comfortable";
    hiddenBlocks?: HiddenBlock[];
    openItemMode?: "drawer" | "detail";
  },
): TraceInitialSummary {
  return {
    archetypeId,
    ...(opts?.preset ? { preset: opts.preset } : {}),
    layout: opts?.layout ?? spec?.layout ?? "cards",
    ...(opts?.density ? { density: opts.density } : {}),
    fieldIds: spec?.fields.map((f) => f.id) ?? [],
    fieldLabels: spec?.fields.map((f) => f.label) ?? [],
    hiddenBlocks: opts?.hiddenBlocks ?? [],
    ...(opts?.openItemMode ? { openItemMode: opts.openItemMode } : {}),
    hasChart: Boolean(spec?.chart),
  };
}

export function recordMiniHarnessTrace(
  h: {
    getTaskOrigin: (
      id: string,
    ) => { intentCue: string; initial: TraceInitialSummary } | undefined;
    recordTrace: (input: CorrectionTraceInput) => void;
  },
  opts: {
    taskId: string;
    fallbackCue: string;
    archetypeId?: ArchetypeId;
    fallbackArch?: ArchetypeId | "custom";
    spec?: TraceSpecLike;
    initialLayout?: "cards" | "table";
    initialHidden?: HiddenBlock[];
    initialOpenMode?: "drawer" | "detail";
    correction: CorrectionTraceInput["correction"];
    outcome: Omit<CorrectionTraceInput["outcome"], "finalArchetypeId"> & {
      finalArchetypeId?: ArchetypeId | "custom";
    };
  },
) {
  const origin = h.getTaskOrigin(opts.taskId);
  const archId =
    opts.archetypeId ?? origin?.initial.archetypeId ?? opts.fallbackArch ?? "custom";
  h.recordTrace({
    pappId: opts.taskId,
    intentCue: origin?.intentCue ?? opts.fallbackCue,
    archetypeId: archId,
    preset: origin?.initial.preset,
    initial:
      origin?.initial ??
      buildTraceInitial(opts.spec, archId, {
        layout: opts.initialLayout,
        hiddenBlocks: opts.initialHidden,
        openItemMode: opts.initialOpenMode,
      }),
    correction: opts.correction,
    outcome: {
      ...opts.outcome,
      finalArchetypeId: opts.outcome.finalArchetypeId ?? archId,
    },
  });
}
