import { z } from "zod/v4";
import {
  FORBIDDEN_PERMISSION_KEYS,
  FORBIDDEN_WRITE_KEYS,
  isPlainRecord,
  isPrototypeKey,
  stripControlMarkup,
} from "./ui/guards.ts";
import type { StudioSpec } from "./ui/protocol.ts";

export interface PAQuestionOption {
  id: string;
  label: string;
  description?: string;
}

export interface PAQuestion {
  id: string;
  prompt: string;
  options: PAQuestionOption[];
  recommendedOptionId: string;
  multiSelect?: boolean;
  status?: "pending" | "answered" | "dismissed";
  answerSummary?: string;
}

export const paQuestionOptionSchema = z.strictObject({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(48),
  description: z.string().trim().max(96).optional(),
});

export const paQuestionSchema = z.strictObject({
  id: z.string().trim().min(1).max(40),
  prompt: z.string().trim().min(1).max(120),
  options: z.array(paQuestionOptionSchema).min(2).max(4),
  recommendedOptionId: z.string().trim().min(1).max(40),
  multiSelect: z.boolean().optional(),
  status: z.enum(["pending", "answered", "dismissed"]).optional(),
  answerSummary: z.string().trim().max(160).optional(),
});

export const paQuestionsArraySchema = z.array(paQuestionSchema).max(3);

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;
const OTHER_OPTION_RE =
  /^(?:其他|其它|其他选项|其他需求|其他偏好|自定义|自己填|自己输入|手动输入|以上都不是|都不是|无所谓|都可以|other|others|something else|custom|none of the above|specify|other\s*\.{2,3}|其他\s*[.。…]{1,3}|其它\s*[.。…]{1,3})$/i;
const SCRIPT_BLOCK_RE =
  /<\s*(?:script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\s*\/\s*(?:script|style|iframe|object|embed)\s*>/gi;
const SCRIPT_OR_URL_INJECTION_RE =
  /<\s*\/?\s*(?:script|iframe|object|embed|style|svg|img)\b[^>]*>|javascript\s*:|data\s*:\s*text\/html|on(?:click|load|error|mouseover)\s*=/gi;

function slugId(raw: unknown, fallback: string, maxLen = 32): string {
  const s =
    typeof raw === "string"
      ? raw
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, maxLen)
      : "";
  if (!s || isPrototypeKey(s)) return fallback;
  return s;
}

function cleanQuestionText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = stripControlMarkup(
    raw.replace(SCRIPT_BLOCK_RE, "").replace(SCRIPT_OR_URL_INJECTION_RE, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxLen) return cleaned;
  // Prefer clean sentence/clause boundary before hard cutoff
  const slice = cleaned.slice(0, maxLen - 1).trim();
  const hasQuestionMark = /[？?]$/.test(cleaned);
  return hasQuestionMark
    ? `${slice.replace(/[，,、；;：:.\s]+$/, "")}${CJK_CHAR_RE.test(slice) ? "？" : "?"}`
    : `${slice.replace(/[，,、；;：:.\s]+$/, "")}…`;
}

function isOtherLikeOption(label: string, id: string): boolean {
  const cleanLabel = label.replace(/[（()）【】[\]….\s]+/g, " ").trim();
  if (OTHER_OPTION_RE.test(cleanLabel)) return true;
  if (/^(?:other|custom|other[_-]?option|q\d*[_-]?other)$/i.test(id)) {
    return /其他|其它|other|custom|自定义/i.test(cleanLabel);
  }
  return false;
}

/**
 * Normalizes and validates PA non-blocking proactive questions:
 * - Keeps 1-3 high-value questions (deduplicated)
 * - Trims overly long prompts (<= 50 CJK chars / <= 100 English chars)
 * - Strips redundant "Other / 其他" options (Phase 16B renders a unified built-in custom input)
 * - Deduplicates options and enforces 2-4 valid options per question
 * - Guarantees `recommendedOptionId` hits a valid option and places it at `options[0]`
 */
export function normalizePaQuestions(
  raw: unknown,
  lang?: "en" | "zh",
): PAQuestion[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: PAQuestion[] = [];
  const seenPrompts = new Set<string>();
  const seenQIds = new Set<string>();

  for (let i = 0; i < raw.length && out.length < 3; i += 1) {
    const item = raw[i];
    if (!isPlainRecord(item)) continue;
    const rawPrompt = typeof item.prompt === "string" ? item.prompt : "";
    const isZh = lang === "zh" || (lang !== "en" && CJK_CHAR_RE.test(rawPrompt));
    const maxPromptLen = isZh ? 50 : 100;
    const prompt = cleanQuestionText(rawPrompt, maxPromptLen);
    if (prompt.length < 3) continue;

    const promptKey = prompt.toLowerCase().replace(/[\s？?！!。,.，]+/g, "");
    if (seenPrompts.has(promptKey)) continue;

    const rawOpts = Array.isArray(item.options) ? item.options : [];
    const options: PAQuestionOption[] = [];
    const seenOptLabels = new Set<string>();
    const seenOptIds = new Set<string>();

    for (let j = 0; j < rawOpts.length; j += 1) {
      const opt = rawOpts[j];
      let optLabelRaw: unknown;
      let optIdRaw: unknown;
      let optDescRaw: unknown;
      if (typeof opt === "string") {
        optLabelRaw = opt;
      } else if (isPlainRecord(opt)) {
        optLabelRaw = opt.label ?? opt.title ?? opt.text;
        optIdRaw = opt.id;
        optDescRaw = opt.description ?? opt.hint;
      } else {
        continue;
      }

      const label = cleanQuestionText(optLabelRaw, 36);
      if (!label) continue;
      let optId = slugId(optIdRaw, `opt-${j + 1}`, 32);
      if (isOtherLikeOption(label, optId)) continue;

      const labelKey = label.toLowerCase().replace(/\s+/g, "");
      if (seenOptLabels.has(labelKey)) continue;
      seenOptLabels.add(labelKey);

      let uniqueOptId = optId;
      let suffix = 2;
      while (seenOptIds.has(uniqueOptId)) {
        uniqueOptId = `${optId}-${suffix++}`;
      }
      seenOptIds.add(uniqueOptId);

      const description = cleanQuestionText(optDescRaw, 72);
      options.push({
        id: uniqueOptId,
        label,
        ...(description ? { description } : {}),
      });
    }

    if (options.length < 2) continue;

    // Resolve recommendedOptionId BEFORE capping to 4 so the recommended option is never dropped
    const rawRecId =
      typeof item.recommendedOptionId === "string"
        ? slugId(item.recommendedOptionId, "", 32)
        : "";
    const exactRecRaw =
      typeof item.recommendedOptionId === "string"
        ? item.recommendedOptionId.trim()
        : "";
    let recIdx = options.findIndex(
      (o) => o.id === rawRecId || o.id === exactRecRaw,
    );
    if (recIdx < 0 && exactRecRaw) {
      recIdx = options.findIndex(
        (o) => o.label.toLowerCase() === exactRecRaw.toLowerCase(),
      );
    }
    if (recIdx < 0) recIdx = 0;

    // Move recommended option to options[0] and cap to 4 options
    const [recOpt] = options.splice(recIdx, 1);
    const finalOptions = [recOpt, ...options].slice(0, 4);

    let qId = slugId(item.id, `q-${out.length + 1}`, 32);
    let qSuffix = 2;
    while (seenQIds.has(qId)) {
      qId = `${qId}-${qSuffix++}`;
    }
    seenQIds.add(qId);
    seenPrompts.add(promptKey);

    const status =
      item.status === "answered" || item.status === "dismissed" || item.status === "pending"
        ? item.status
        : "pending";
    const answerSummary = cleanQuestionText(item.answerSummary, 140);

    out.push({
      id: qId,
      prompt,
      options: finalOptions,
      recommendedOptionId: recOpt.id,
      ...(item.multiSelect === true ? { multiSelect: true } : {}),
      status,
      ...(answerSummary ? { answerSummary } : {}),
    });
  }

  return out;
}

export type InitialDatasetRow = {
  id: string;
  values: Record<string, string>;
};

function cleanCellValue(raw: unknown, maxLen = 200): string {
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(raw) : "";
  }
  if (typeof raw === "boolean") return raw ? "true" : "false";
  if (typeof raw !== "string") return "";
  const cleaned = stripControlMarkup(
    raw.replace(SCRIPT_BLOCK_RE, "").replace(SCRIPT_OR_URL_INJECTION_RE, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, maxLen);
}

/**
 * Safely sanitizes model-emitted initial business rows (e.g., from `initialRows` or
 * `seedInitialRows` stream op) into validated Mini `Row[]` ready for Dataset hydration.
 * Blocks prototype pollution, permission/write keys, script/HTML markup, and oversized data.
 */
export function sanitizeInitialRows(
  raw: unknown,
  spec?: StudioSpec,
  maxRows = 40,
): InitialDatasetRow[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: InitialDatasetRow[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < raw.length && out.length < maxRows; i += 1) {
    const entry = raw[i];
    if (!isPlainRecord(entry)) continue;

    // Collect raw field -> value pairs from `{ values }`, `{ cells: [{field, value}] }`, or flat object
    const rawMap: Record<string, string> = {};
    if (isPlainRecord(entry.values)) {
      for (const [k, v] of Object.entries(entry.values)) {
        if (
          isPrototypeKey(k) ||
          FORBIDDEN_PERMISSION_KEYS.has(k) ||
          FORBIDDEN_WRITE_KEYS.has(k)
        ) {
          continue;
        }
        const cleaned = cleanCellValue(v, k === "content" || k === "annotation" ? 2000 : 160);
        if (cleaned) rawMap[k] = cleaned;
      }
    } else if (Array.isArray(entry.cells)) {
      for (const cell of entry.cells) {
        if (!isPlainRecord(cell) || typeof cell.field !== "string") continue;
        const k = cell.field.trim();
        if (
          !k ||
          isPrototypeKey(k) ||
          FORBIDDEN_PERMISSION_KEYS.has(k) ||
          FORBIDDEN_WRITE_KEYS.has(k)
        ) {
          continue;
        }
        const cleaned = cleanCellValue(cell.value, k === "content" || k === "annotation" ? 2000 : 160);
        if (cleaned) rawMap[k] = cleaned;
      }
    } else {
      for (const [k, v] of Object.entries(entry)) {
        if (
          k === "id" ||
          isPrototypeKey(k) ||
          FORBIDDEN_PERMISSION_KEYS.has(k) ||
          FORBIDDEN_WRITE_KEYS.has(k)
        ) {
          continue;
        }
        const cleaned = cleanCellValue(v, k === "content" || k === "annotation" ? 2000 : 160);
        if (cleaned) rawMap[k] = cleaned;
      }
    }

    const values: Record<string, string> = {};
    if (spec) {
      for (const f of spec.fields) {
        const rawVal = rawMap[f.id] ?? rawMap[f.label];
        if (!rawVal) continue;
        if (f.type === "choice") {
          const exact = f.options.find((o) => o === rawVal);
          const ci = f.options.find(
            (o) => o.toLowerCase() === rawVal.toLowerCase() || rawVal.includes(o),
          );
          values[f.id] = exact ?? ci ?? f.options[0];
        } else if (f.type === "date") {
          const m = rawVal.match(/\b(\d{4}-\d{2}-\d{2})\b/);
          if (m) values[f.id] = m[1];
        } else if (["money", "number", "integer", "percent"].includes(f.type)) {
          const numMatch = rawVal.replace(/,/g, "").match(/\d+(?:\.\d{1,2})?/);
          if (numMatch) {
            const num = Number(numMatch[0]);
            if (Number.isFinite(num) && num >= 0) {
              values[f.id] =
                f.type === "integer"
                  ? String(Math.round(num))
                  : f.type === "percent"
                    ? String(Math.min(100, num))
                    : numMatch[0];
            }
          }
        } else {
          const maxLen = f.id === "content" || f.id === "annotation" ? 2000 : 160;
          values[f.id] = rawVal.slice(0, maxLen);
        }
      }
      // Require at least one non-empty populated field, preferably the primary field
      if (Object.keys(values).length === 0) continue;
      for (const f of spec.fields) {
        if (f.required && !values[f.id]) {
          if (f.type === "choice" && f.options.length > 0) values[f.id] = f.options[0];
          else if (f.type === "text") {
            const firstAny = Object.values(values)[0];
            if (firstAny) values[f.id] = firstAny.slice(0, 120);
          }
        }
      }
    } else {
      if (Object.keys(rawMap).length === 0) continue;
      Object.assign(values, rawMap);
    }

    let rowId = slugId(entry.id, `row-${out.length + 1}`, 40);
    let suffix = 2;
    while (seenIds.has(rowId)) {
      rowId = `${rowId}-${suffix++}`;
    }
    seenIds.add(rowId);
    out.push({ id: rowId, values });
  }

  return out;
}

export const PA_OTHER_OPTION_ID = "__other__";

export type PaQuestionDraft = {
  selectedIds: string[];
  otherText: string;
};

export type PaQuestionDraftMap = Record<string, PaQuestionDraft>;

export function getPendingPaQuestions(
  questions?: readonly PAQuestion[],
): PAQuestion[] {
  if (!Array.isArray(questions) || questions.length === 0) return [];
  return questions.filter(
    (q) => q.status !== "answered" && q.status !== "dismissed",
  );
}

export function createInitialPaQuestionDrafts(
  questions: readonly PAQuestion[],
  existing?: PaQuestionDraftMap,
): PaQuestionDraftMap {
  const out: PaQuestionDraftMap = {};
  for (const q of questions) {
    const validIds = new Set(q.options.map((o) => o.id));
    validIds.add(PA_OTHER_OPTION_ID);
    const prev = existing?.[q.id];
    const defaultId =
      (q.recommendedOptionId && validIds.has(q.recommendedOptionId)
        ? q.recommendedOptionId
        : q.options[0]?.id) ?? "";
    if (prev) {
      const cleanedIds = prev.selectedIds.filter((id) => validIds.has(id));
      out[q.id] = {
        selectedIds:
          cleanedIds.length > 0
            ? q.multiSelect
              ? cleanedIds
              : [cleanedIds[0]]
            : defaultId
              ? [defaultId]
              : [],
        otherText: typeof prev.otherText === "string" ? prev.otherText : "",
      };
    } else {
      out[q.id] = {
        selectedIds: defaultId ? [defaultId] : [],
        otherText: "",
      };
    }
  }
  return out;
}

export function togglePaQuestionOption(
  question: PAQuestion,
  draft: PaQuestionDraft | undefined,
  optionId: string,
): PaQuestionDraft {
  const current = draft ?? { selectedIds: [], otherText: "" };
  if (!question.multiSelect) {
    return {
      ...current,
      selectedIds: [optionId],
    };
  }
  const exists = current.selectedIds.includes(optionId);
  const nextIds = exists
    ? current.selectedIds.filter((id) => id !== optionId)
    : [...current.selectedIds, optionId];
  return {
    ...current,
    selectedIds: nextIds,
  };
}

export function hasMissingOtherText(
  questions: readonly PAQuestion[],
  drafts: PaQuestionDraftMap,
): boolean {
  for (const q of questions) {
    const d = drafts[q.id];
    if (
      d &&
      d.selectedIds.includes(PA_OTHER_OPTION_ID) &&
      !d.otherText.trim()
    ) {
      return true;
    }
  }
  return false;
}

export function isPaQuestionDraftValid(
  questions: readonly PAQuestion[],
  drafts: PaQuestionDraftMap,
): boolean {
  if (questions.length === 0) return false;
  for (const q of questions) {
    const d = drafts[q.id];
    if (!d || d.selectedIds.length === 0) return false;
    if (d.selectedIds.includes(PA_OTHER_OPTION_ID) && !d.otherText.trim()) {
      return false;
    }
  }
  return true;
}

function cleanUserCustomInput(raw: string, maxLen = 120): string {
  return stripControlMarkup(
    raw.replace(SCRIPT_BLOCK_RE, "").replace(SCRIPT_OR_URL_INJECTION_RE, ""),
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function resolvePaQuestionAnswerSummary(
  question: PAQuestion,
  draft: PaQuestionDraft | undefined,
  lang: "en" | "zh",
): string {
  if (!draft || draft.selectedIds.length === 0) return "";
  const optMap = new Map(question.options.map((o) => [o.id, o.label]));
  const parts: string[] = [];
  for (const id of draft.selectedIds) {
    if (id === PA_OTHER_OPTION_ID) {
      const custom = cleanUserCustomInput(draft.otherText, 100);
      if (custom) {
        parts.push(lang === "zh" ? `其他（${custom}）` : `Other (${custom})`);
      }
    } else {
      const label = optMap.get(id);
      if (label) parts.push(label);
    }
  }
  return parts.join(lang === "zh" ? "、" : ", ").slice(0, 140);
}

export function markPaQuestionsAnswered(
  allQuestions: readonly PAQuestion[],
  pendingQuestions: readonly PAQuestion[],
  drafts: PaQuestionDraftMap,
  lang: "en" | "zh",
): PAQuestion[] {
  const pendingIds = new Set(pendingQuestions.map((q) => q.id));
  return allQuestions.map((q) => {
    if (!pendingIds.has(q.id)) return q;
    const answerSummary = resolvePaQuestionAnswerSummary(q, drafts[q.id], lang);
    return {
      ...q,
      status: "answered" as const,
      ...(answerSummary ? { answerSummary } : {}),
    };
  });
}

export function markPaQuestionsDismissed(
  allQuestions: readonly PAQuestion[],
): PAQuestion[] {
  return allQuestions.map((q) =>
    q.status !== "answered" && q.status !== "dismissed"
      ? { ...q, status: "dismissed" as const }
      : q,
  );
}

/**
 * Formats confirmed PA question selections into a concise, natural preference
 * message strictly bounded to `<= maxLen` characters (default 280 to satisfy
 * `command.text` validation).
 */
export function formatPaQuestionAnswersMessage(
  questions: readonly PAQuestion[],
  drafts: PaQuestionDraftMap,
  lang: "en" | "zh",
  maxLen = 280,
): string {
  const header = lang === "zh" ? "补充确认：" : "Confirmed preferences:";
  const sep = lang === "zh" ? "：" : ": ";
  const entries = questions
    .map((q) => ({
      prompt: cleanUserCustomInput(q.prompt, 100).replace(/[：:]\s*$/, ""),
      answer: resolvePaQuestionAnswerSummary(q, drafts[q.id], lang),
    }))
    .filter((e) => e.prompt && e.answer);

  if (entries.length === 0) return "";

  const assemble = (promptCap: number, answerCap: number) => {
    const lines = entries.map((e) => {
      const p =
        e.prompt.length > promptCap
          ? `${e.prompt.slice(0, Math.max(4, promptCap - 1)).trim()}…`
          : e.prompt;
      const a =
        e.answer.length > answerCap
          ? `${e.answer.slice(0, Math.max(4, answerCap - 1)).trim()}…`
          : e.answer;
      return `- ${p}${sep}${a}`;
    });
    return `${header}\n${lines.join("\n")}`;
  };

  let msg = assemble(100, 140);
  if (msg.length <= maxLen) return msg;

  // First compact prompts while keeping full user answers intact
  for (const pCap of [40, 28, 20, 14, 10]) {
    msg = assemble(pCap, 140);
    if (msg.length <= maxLen) return msg;
  }

  // If still over cap (e.g. 3 very long custom answers), proportionally cap answers too
  const budgetPerLine = Math.max(
    18,
    Math.floor((maxLen - header.length - 1) / entries.length) - 3,
  );
  const pCap = Math.max(8, Math.floor(budgetPerLine * 0.35));
  const aCap = Math.max(10, budgetPerLine - pCap - sep.length);
  msg = assemble(pCap, aCap);
  return msg.length <= maxLen ? msg : msg.slice(0, maxLen).trim();
}
