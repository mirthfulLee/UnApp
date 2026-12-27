import { z } from "zod/v4";
import type {
  CuratedPAppSourceRef,
  ResearchGuideItem,
  ResearchVenueRecommendation,
} from "../src/crossAppResearchTypes.ts";
import {
  normalizePaQuestions,
  type PAQuestion,
} from "../src/paQuestions.ts";
import { creationResult } from "../src/protocol.ts";
import {
  MAX_TAKEAWAY_EN_CHARS,
  MAX_TAKEAWAY_ZH_CHARS,
  isSafeHttpUrl,
  sanitizeCardMicroCopy,
  sanitizeCuratedPAppItem,
  stripPAppSpamNoise,
} from "../src/pappContract.ts";

const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}<>]/gu;
const cleanSafeStr = (raw: string, maxLen: number): string =>
  raw.replace(CONTROL_CHARS_RE, "").replace(/\s+/g, " ").trim().slice(0, maxLen);

export const curatedPAppItemSchema = z.strictObject({
  id: z.string().trim().min(1).max(48),
  title: z.string().trim().min(1).max(48),
  placeQuery: z.string().max(64),
  addressHint: z.string().max(80),
  category: z.string().trim().min(1).max(24),
  environment: z.enum(["indoor", "outdoor", "mixed", "general"]),
  summary: z.string().trim().min(1).max(160),
  tags: z.array(z.string().trim().min(1).max(16)).max(4),
  contextFit: z.string().max(40),
  highlights: z.array(z.string().trim().min(1).max(140)).max(5),
  bestTime: z.string().max(56),
  tips: z.string().max(160),
  sourceIndices: z.array(z.int().min(0).max(20)).max(3),
});
export type CuratedPAppItemInput = z.infer<typeof curatedPAppItemSchema>;

export const llmPaQuestionOptionSchema = z.strictObject({
  id: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(40),
  description: z.string().max(80).nullable(),
});

export const llmPaQuestionSchema = z.strictObject({
  id: z.string().trim().min(1).max(32),
  prompt: z.string().trim().min(1).max(120),
  options: z.array(llmPaQuestionOptionSchema).min(2).max(5),
  recommendedOptionId: z.string().trim().min(1).max(32),
  multiSelect: z.boolean(),
});

export const strictInitialRowCellSchema = z.strictObject({
  field: z.string().trim().min(1).max(40),
  value: z.string().max(1600),
});

export const strictInitialRowSchema = z.strictObject({
  id: z.string().trim().min(1).max(40),
  cells: z.array(strictInitialRowCellSchema).min(1).max(16),
});

export const codexCreationOutputSchema = z.strictObject({
  intent: creationResult.shape.intent,
  initialRows: z.array(strictInitialRowSchema).max(30),
  paQuestions: z.array(llmPaQuestionSchema).max(3),
});

export const curatedPAppPayloadSchema = z.strictObject({
  headline: z.string().trim().min(1).max(48),
  takeaway: z.string().trim().min(1).max(220),
  suggestedViewMode: z.enum(["cards", "map"]),
  suggestedSortBy: z.enum(["recommended", "distance"]),
  items: z.array(curatedPAppItemSchema).min(1).max(8),
  paQuestions: z.array(llmPaQuestionSchema).max(3),
});
export type CuratedPAppPayload = z.infer<typeof curatedPAppPayloadSchema>;

/**
 * Validates and sanitizes raw LLM structured curation JSON into clean PApp recommendations
 * with verified source links and hard micro-copy guardrails.
 */
export function parseLlmCurationOutput(
  raw: unknown,
  evidenceGuides: readonly ResearchGuideItem[],
  lang: "en" | "zh",
): {
  headline: string;
  takeaway: string;
  suggestedViewMode: "cards" | "map";
  suggestedSortBy: "recommended" | "distance";
  recommendations: ResearchVenueRecommendation[];
  paQuestions: PAQuestion[];
} | null {
  const normalizedRaw =
    raw && typeof raw === "object" && !Array.isArray(raw) && !("paQuestions" in raw)
      ? { ...(raw as Record<string, unknown>), paQuestions: [] }
      : raw;
  const parsed = curatedPAppPayloadSchema.safeParse(normalizedRaw);
  if (!parsed.success) return null;
  const data = parsed.data;

  const headline = cleanSafeStr(stripPAppSpamNoise(data.headline), 36);
  const takeaway = sanitizeCardMicroCopy(
    data.takeaway,
    headline,
    MAX_TAKEAWAY_ZH_CHARS,
    MAX_TAKEAWAY_EN_CHARS,
  );

  const seenIds = new Set<string>();
  const recommendations: ResearchVenueRecommendation[] = [];

  for (let i = 0; i < data.items.length; i += 1) {
    const it = data.items[i];
    const verifiedSources: CuratedPAppSourceRef[] = [];
    for (const idx of it.sourceIndices) {
      const g = evidenceGuides[idx];
      if (g && isSafeHttpUrl(g.url) && !verifiedSources.some((x) => x.url === g.url)) {
        verifiedSources.push({
          title: cleanSafeStr(stripPAppSpamNoise(g.title), 60) || g.source,
          url: g.url,
          source: g.source,
        });
      }
    }
    const sanitized = sanitizeCuratedPAppItem(
      {
        id: it.id,
        title: it.title,
        name: it.title,
        placeQuery: it.placeQuery || undefined,
        addressHint: it.addressHint || undefined,
        category: it.category,
        environment: it.environment,
        summary: it.summary,
        highlights: it.summary,
        tags: it.tags,
        contextFit: it.contextFit || undefined,
        detailHighlights: it.highlights,
        bestTime: it.bestTime || undefined,
        tips: it.tips || undefined,
        sources: verifiedSources,
      },
      i,
      lang,
    );
    let uniqueId = sanitized.id;
    let suffix = 2;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${sanitized.id}-${suffix++}`;
    }
    seenIds.add(uniqueId);
    sanitized.id = uniqueId;
    recommendations.push(sanitized);
  }

  if (recommendations.length === 0) return null;
  const paQuestions = normalizePaQuestions(data.paQuestions, lang);
  return {
    headline: headline || (lang === "zh" ? "精选互动推荐" : "Curated Picks"),
    takeaway,
    suggestedViewMode: data.suggestedViewMode,
    suggestedSortBy: data.suggestedSortBy,
    recommendations,
    paQuestions,
  };
}

export const llmPAppUpsertItemStrictSchema = z.strictObject({
  id: z.string().trim().min(1).max(48),
  title: z.string().trim().min(1).max(48),
  placeQuery: z.string().max(64),
  addressHint: z.string().max(80),
  category: z.string().trim().min(1).max(24),
  environment: z.enum(["indoor", "outdoor", "mixed", "general"]),
  summary: z.string().trim().min(1).max(160),
  tags: z.array(z.string().trim().min(1).max(16)).max(4),
  contextFit: z.string().max(40),
  highlights: z.array(z.string().trim().min(1).max(140)).max(5),
  bestTime: z.string().max(56),
  tips: z.string().max(160),
});

export const llmPAppActuationSchema = z.strictObject({
  assistantActionSummary: z.string().trim().min(1).max(120),
  paQuestions: z.array(llmPaQuestionSchema).max(3),
  actions: z
    .array(
      z.union([
        z.strictObject({
          type: z.literal("set_filter"),
          category: z.string().max(28).nullable(),
          environment: z.enum(["all", "indoor", "outdoor", "mixed"]).nullable(),
        }),
        z.strictObject({
          type: z.literal("set_sort"),
          sortBy: z.string().trim().min(1).max(32),
        }),
        z.strictObject({
          type: z.literal("set_view_mode"),
          viewMode: z.enum(["cards", "map", "shortlist"]),
        }),
        z.strictObject({
          type: z.literal("update_shortlist"),
          itemIds: z.array(z.string().trim().min(1).max(48)).max(12),
          mode: z.enum(["replace", "add", "remove"]),
        }),
        z.strictObject({
          type: z.literal("open_detail"),
          itemId: z.string().trim().min(1).max(48),
        }),
        z.strictObject({
          type: z.literal("close_detail"),
        }),
        z.strictObject({
          type: z.literal("plan_route"),
          itemId: z.string().trim().min(1).max(48),
          travelMode: z.enum(["driving", "cycling", "walking"]),
        }),
        z.strictObject({
          type: z.literal("open_compare"),
          itemIds: z.array(z.string().trim().min(1).max(48)).max(12).nullable(),
        }),
        z.strictObject({
          type: z.literal("navigate_route"),
          screen: z.enum(["home", "detail", "route", "reader", "compare"]),
          itemId: z.string().trim().min(1).max(48).nullable(),
          travelMode: z.enum(["driving", "cycling", "walking"]).nullable(),
          itemIds: z.array(z.string().trim().min(1).max(48)).max(12).nullable(),
          url: z.string().max(400).nullable(),
          title: z.string().max(60).nullable(),
        }),
        z.strictObject({
          type: z.literal("go_back"),
        }),
        z.strictObject({
          type: z.literal("go_forward"),
        }),
        z.strictObject({
          type: z.literal("upsert_items"),
          items: z.array(llmPAppUpsertItemStrictSchema).min(1).max(4),
        }),
        z.strictObject({
          type: z.literal("remove_items"),
          itemIds: z.array(z.string().trim().min(1).max(48)).min(1).max(12),
        }),
        z.strictObject({
          type: z.literal("update_banner"),
          headline: z.string().max(48).nullable(),
          takeaway: z.string().max(220).nullable(),
          assistantActionSummary: z.string().max(120).nullable(),
        }),
      ]),
    )
    .min(1)
    .max(8),
});
export type LlmPAppActuationOutput = z.infer<typeof llmPAppActuationSchema>;
