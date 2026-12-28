import type { CrossAppPrefetchedData, ResearchVenueRecommendation } from "../src/crossAppResearchTypes.ts";
import {
  normalizePaQuestions,
  sanitizeInitialRows,
  type InitialDatasetRow,
  type PAQuestion,
} from "../src/paQuestions.ts";
import type { Intent } from "../src/protocol.ts";
import type { ActiveSurfaceContext } from "../src/surfaceContext.ts";
import { sanitizeCardMicroCopy, sanitizeCuratedPAppItem } from "../src/pappContract.ts";
import { smartTruncate } from "../src/smartTruncate.ts";
import { compileArchetype } from "../src/ui/archetypes.ts";
import type { StudioSpec } from "../src/ui/protocol.ts";
import { extractCandidateVenuesFromGuides } from "./crossAppResearch.ts";
import { normalizePaNote } from "./pappLlmSchemas.ts";

const CLASS_A_QUERY_RE =
  /有哪些|有什么|哪几个|哪几家|哪家|哪个好|哪个更|哪个|推荐|适合|支持|在什么位置|在哪里|在哪儿|在哪|分布|攻略|指南|怎么|如何|为什么|科普|介绍一下|说说|讲讲|列举|对比|比较|区别|优缺点|what\s+are|which\s+|where\s+(?:is|are)|recommend|suggest|suitable\s+for|compare|how\s+to|why\s+|best\s+|top\s+\d/i;

const EXPLICIT_BLANK_LOGBOOK_RE =
  /(?:空白|空的|空表|自己(?:录入|填|记|添加|逐条)|手动(?:录入|填|记)|让我自己|新建(?:一个|一份)?(?:空白|个人)?(?:记账|账本|预算|收支|待办|进度|表格|清单|看板|记录本|追踪|工单|日志)|(?:创建|建|做|制作)(?:一个|一份)?(?:新的|独立的|空白|个人)?(?:家庭|旅行|旅游|活动|个人|阅读|课程|项目|学习|任务|工单|Issue|GitHub)?(?:记账|账本|收支|预算|进度|待办|任务|工单|通知|笔记|记录|看板|打卡|排期)(?:表|本|工具|应用|看板|清单|追踪器|记录器|收件箱|模板)|(?:create|build|make|start)\s+(?:a\s+|an\s+)?(?:new\s+|blank\s+|empty\s+|personal\s+)?(?:home\s+|travel\s+|event\s+|reading\s+|course\s+|project\s+|daily\s+|weekly\s+|sprint\s+|issue\s+|task\s+|github\s+|mail\s+|support\s+)?(?:budget|expense|spending|reading|course|project|habit|task|issue|todo|inbox|schedule|doc|chart|kpi)\s*(?:tracker|logbook|table|board|sheet|app|list|template|dashboard|view|reader|queue|triage))/i;

const EXPLICIT_BUDGET_INTENT_RE =
  /预算|上限|封顶|控制在|不超过|花销|记账|收支|支出|开销|费用|账本|\bbudget\b|\bspending\b|\bexpense\b|\bceiling\b|\bcap\b|under\s*\$|below\s*\$|\bmax\s*\$/i;

/**
 * Returns true ONLY when the user explicitly asks to create a blank personal
 * tracker / logbook / template for manual entry (Class B), and is NOT asking a
 * Class A recommendation/discovery/location/Q&A question.
 */
export function isExplicitBlankLogbookRequest(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (CLASS_A_QUERY_RE.test(clean) && !/空白|空的|自己(?:录入|填|逐条)|blank|empty/i.test(clean)) {
    return false;
  }
  return EXPLICIT_BLANK_LOGBOOK_RE.test(clean);
}

/**
 * Returns true when the user explicitly mentions a budget, expense tracker, or price ceiling.
 */
export function hasExplicitBudgetIntent(text: string): boolean {
  return EXPLICIT_BUDGET_INTENT_RE.test(text.trim());
}

/**
 * R62 Three-Tier Proactive Guidance Policy:
 * 1. Multi-turn cooldown: if the active PApp already asked `paQuestions` on a prior turn
 *    and this turn is NOT a cross-stage `morph` redesign, suppress consecutive `paQuestions`
 *    so the user never feels interrogated.
 * 2. Restraint cap: at most 2 questions (preferring 1 high-leverage fork).
 * 3. Mutual exclusion: when `paQuestions` is non-empty, suppress `paNote`; otherwise
 *    keep a concise, warm 1-sentence `paNote` (<= 48 CJK / <= 110 EN chars).
 */
export function applyProactiveGuidancePolicy(opts: {
  paQuestions?: unknown;
  paNote?: unknown;
  surfaceContext?: ActiveSurfaceContext;
  evolutionMode?: "refine" | "morph";
  lang: "en" | "zh";
}): {
  paQuestions: PAQuestion[];
  paNote?: string;
  suppressedByCooldown: boolean;
} {
  const hasPriorQuestions = Boolean(
    opts.surfaceContext?.hadPriorPaQuestions ||
      (opts.surfaceContext?.confirmedPreferences?.length ?? 0) > 0,
  );
  const rawQuestions = normalizePaQuestions(opts.paQuestions, opts.lang).slice(0, 2);
  const suppressedByCooldown =
    rawQuestions.length > 0 &&
    hasPriorQuestions &&
    opts.evolutionMode !== "morph";
  const paQuestions = suppressedByCooldown ? [] : rawQuestions;
  const paNote =
    paQuestions.length > 0 ? undefined : normalizePaNote(opts.paNote, opts.lang);
  return {
    paQuestions,
    ...(paNote ? { paNote } : {}),
    suppressedByCooldown,
  };
}

export type SubstantiveGateInput = {
  text: string;
  lang: "en" | "zh";
  intent: Intent;
  initialRows?: InitialDatasetRow[];
  research?: CrossAppPrefetchedData;
  paQuestions?: PAQuestion[];
  paNote?: string;
  surfaceContext?: ActiveSurfaceContext;
  evolutionMode?: "refine" | "morph";
  fallbackText?: string;
};

export type SubstantiveGateResult = {
  intent: Intent;
  initialRows?: InitialDatasetRow[];
  research?: CrossAppPrefetchedData;
  paQuestions?: PAQuestion[];
  paNote?: string;
  repairedEmptyShell: boolean;
  strippedFakeBudget: boolean;
};

function resolveSpecFromIntent(
  intent: Intent,
  lang: "en" | "zh",
): StudioSpec | undefined {
  if (intent.action === "design") return intent.spec;
  if (intent.action === "archetype") {
    try {
      return compileArchetype(intent.archetype, lang).spec;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function buildRecoveredRecommendationsFromResearch(
  research: CrossAppPrefetchedData,
  lang: "en" | "zh",
): ResearchVenueRecommendation[] {
  // R73: NEVER surface raw SERP web article headlines (`research.guides[].title`) as fake
  // candidate cards! Only recover concrete named entities extracted from guide text or
  // structured non-SERP plugin facts (`extraNotes`).
  const recs: ResearchVenueRecommendation[] = [];
  if (research.guides.length > 0) {
    const extracted = extractCandidateVenuesFromGuides(
      research.guides,
      research.anchor?.label,
      6,
    );
    for (let i = 0; i < extracted.length; i += 1) {
      const cand = extracted[i];
      const summary = sanitizeCardMicroCopy(cand.snippet, cand.name);
      recs.push(
        sanitizeCuratedPAppItem(
          {
            id: `rec-recovered-${i + 1}`,
            title: smartTruncate(cand.name, 44),
            name: smartTruncate(cand.name, 44),
            category: lang === "zh" ? "精选推荐" : "Curated Pick",
            summary,
            highlights: summary,
            environment: "general",
            sourceTitle: cand.sourceTitle,
            sourceUrl: cand.sourceUrl,
            sources: [
              {
                title: smartTruncate(cand.sourceTitle, 60),
                url: cand.sourceUrl,
              },
            ],
          },
          i,
          lang,
        ),
      );
    }
  }
  if (recs.length === 0 && research.extraNotes?.length) {
    for (let i = 0; i < Math.min(4, research.extraNotes.length); i += 1) {
      const note = research.extraNotes[i];
      recs.push(
        sanitizeCuratedPAppItem(
          {
            id: `rec-note-${i + 1}`,
            title: smartTruncate(note, 36),
            name: smartTruncate(note, 36),
            category: lang === "zh" ? "实况信息" : "Live Fact",
            summary: smartTruncate(note, 90),
            highlights: smartTruncate(note, 90),
            environment: "general",
          },
          i,
          lang,
        ),
      );
    }
  }
  return recs;
}

/**
 * Zero-Empty-Shell Hard Gate (`validateSubstantivePApp`):
 * 1. Strips unsolicited fake budget limits (e.g., default ¥1,000 Target Budget) when the
 *    user never asked for a budget or spending cap.
 * 2. Prevents 0-row empty `design`/`archetype` shells from reaching the user on Class A
 *    requests (recommendations, places, comparisons, Q&A) — automatically recovering from
 *    research evidence or substantive fallback prose while allowing explicit Class B blank
 *    personal logbooks through untouched.
 * 3. Normalizes any attached `paQuestions`.
 */
export function validateSubstantivePApp(
  input: SubstantiveGateInput,
): SubstantiveGateResult {
  const guidance = applyProactiveGuidancePolicy({
    paQuestions: input.paQuestions ?? input.research?.paQuestions,
    paNote: input.paNote ?? input.research?.paNote,
    surfaceContext: input.surfaceContext,
    evolutionMode: input.evolutionMode,
    lang: input.lang,
  });
  const normalizedQuestions = guidance.paQuestions;
  const normalizedNote = guidance.paNote;
  let nextIntent: Intent = input.intent;
  let nextResearch = input.research;
  let strippedFakeBudget = false;
  let repairedEmptyShell = false;

  const budgetRequested = hasExplicitBudgetIntent(input.text);
  const blankAllowed = isExplicitBlankLogbookRequest(input.text);

  // 1. Scrub unsolicited default budget/limit bars on non-budget intents
  if (!budgetRequested) {
    if (nextIntent.action === "design" && nextIntent.spec.limit !== null) {
      nextIntent = {
        action: "design",
        spec: { ...nextIntent.spec, limit: null },
      };
      strippedFakeBudget = true;
    } else if (
      nextIntent.action === "archetype" &&
      nextIntent.archetype.id !== "budget" &&
      nextIntent.archetype.params.ceiling !== null
    ) {
      nextIntent = {
        action: "archetype",
        archetype: {
          ...nextIntent.archetype,
          params: { ...nextIntent.archetype.params, ceiling: null },
        },
      };
      strippedFakeBudget = true;
    }
  }

  const resolvedSpec = resolveSpecFromIntent(nextIntent, input.lang);
  const sanitizedRows = sanitizeInitialRows(input.initialRows, resolvedSpec);

  // 2. Enforce zero-empty-shell hard gate for structured Mini views on Class A intents
  if (
    !blankAllowed &&
    (nextIntent.action === "design" || nextIntent.action === "archetype")
  ) {
    const recCount = nextResearch?.recommendations?.length ?? 0;
    const rowCount = sanitizedRows.length;

    if (recCount === 0 && rowCount === 0) {
      repairedEmptyShell = true;

      // Recovery A: Synthesize substantive recommendations from prefetched research evidence
      if (nextResearch && (nextResearch.guides.length > 0 || (nextResearch.extraNotes?.length ?? 0) > 0)) {
        const recoveredRecs = buildRecoveredRecommendationsFromResearch(
          nextResearch,
          input.lang,
        );
        if (recoveredRecs.length > 0) {
          nextResearch = {
            ...nextResearch,
            recommendations: recoveredRecs,
          };
          return {
            intent: nextIntent,
            ...(sanitizedRows.length > 0 ? { initialRows: sanitizedRows } : {}),
            research: nextResearch,
            ...(normalizedQuestions.length > 0
              ? { paQuestions: normalizedQuestions }
              : {}),
            ...(normalizedNote ? { paNote: normalizedNote } : {}),
            repairedEmptyShell,
            strippedFakeBudget,
          };
        }
      }

      // Recovery B: Convert substantive model prose or research takeaway into a clean Markdown guide answer
      const researchDigest = nextResearch
        ? [
            input.lang === "zh" ? nextResearch.takeawayZh : nextResearch.takeawayEn,
            ...nextResearch.guides
              .slice(0, 5)
              .map((g) => `- **${g.title}**：${smartTruncate(g.snippet, 140)}`),
            ...(nextResearch.extraNotes ?? []).slice(0, 3).map((n) => `- ${n}`),
          ]
            .filter(Boolean)
            .join("\n")
        : "";
      const prose = (input.fallbackText ?? "").trim();
      const body =
        prose.length >= 24 && !prose.startsWith("{")
          ? smartTruncate(prose, 3500)
          : researchDigest.length >= 20
            ? smartTruncate(researchDigest, 3500)
            : input.lang === "zh"
              ? `针对「${smartTruncate(input.text, 48)}」，当前未检索到足够的结构化条目，已为你拦截空白模板。你可以补充偏好（例如预算、片区或具体需求），我来继续为你整理完整推荐方案。`
              : `No structured items were returned for "${smartTruncate(input.text, 48)}". Rather than showing an empty shell, please share a key preference (such as criteria, constraints, or priorities) and I will assemble concrete recommendations.`;
      const title =
        smartTruncate(
          resolvedSpec?.title || input.text.replace(/[\p{Cc}\p{Cf}<>]/gu, "").trim(),
          48,
        ) || (input.lang === "zh" ? "推荐指南" : "Guide");
      nextIntent = {
        action: "answer",
        title,
        answer: body,
        basis: "solo",
        evidence: "",
        reason: "",
        skills: [],
      };
      // R73: Never double-render uncurated/empty research underneath an answer surface
      if (nextResearch && nextResearch.recommendations.length === 0) {
        nextResearch = undefined;
      }
    }
  }

  return {
    intent: nextIntent,
    ...(sanitizedRows.length > 0 ? { initialRows: sanitizedRows } : {}),
    ...(nextResearch ? { research: nextResearch } : {}),
    ...(normalizedQuestions.length > 0 ? { paQuestions: normalizedQuestions } : {}),
    ...(normalizedNote ? { paNote: normalizedNote } : {}),
    repairedEmptyShell,
    strippedFakeBudget,
  };
}
