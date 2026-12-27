import { z } from "zod/v4";
import {
  PAPP_LAYOUT_TOPOLOGIES,
  PAPP_MOOD_PALETTES,
  PAPP_VISUAL_MOTIFS,
  type CuratedPAppSourceRef,
  type PAppComponentBlock,
  type PAppComposition,
  type PAppLayoutTopology,
  type PAppMoodPalette,
  type PAppScoreMetric,
  type PAppVisualMotif,
  type ResearchGuideItem,
  type ResearchVenueRecommendation,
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
import { normalizeCandidateImageUrl } from "./pluginDrivers/htmlExtract.ts";

const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}<>]/gu;
const CJK_RE = /[\u4e00-\u9fff]/;

const cleanSafeStr = (raw: string, maxLen: number): string =>
  raw.replace(CONTROL_CHARS_RE, "").replace(/\s+/g, " ").trim().slice(0, maxLen);

export const MAX_PA_NOTE_ZH_CHARS = 48;
export const MAX_PA_NOTE_EN_CHARS = 110;

export function normalizePaNote(
  raw: unknown,
  lang: "en" | "zh" = "zh",
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = cleanSafeStr(stripPAppSpamNoise(raw), 160);
  if (cleaned.length < 4) return undefined;
  const isCjk = lang === "zh" || (lang !== "en" && CJK_RE.test(cleaned));
  const limit = isCjk ? MAX_PA_NOTE_ZH_CHARS : MAX_PA_NOTE_EN_CHARS;
  if (cleaned.length <= limit) return cleaned;
  const slice = cleaned.slice(0, limit - 1);
  const boundary = isCjk
    ? Math.max(slice.lastIndexOf("，"), slice.lastIndexOf("。"), slice.lastIndexOf("；"))
    : Math.max(slice.lastIndexOf(","), slice.lastIndexOf("."), slice.lastIndexOf(" "));
  if (boundary >= Math.floor(limit * 0.55)) {
    return slice.slice(0, boundary).trim() + (isCjk ? "。" : ".");
  }
  return slice.trim() + "…";
}

export const llmVisualMotifSchema = z.enum(PAPP_VISUAL_MOTIFS);
export const llmMoodPaletteSchema = z.enum(PAPP_MOOD_PALETTES);
export const llmLayoutTopologySchema = z.enum(PAPP_LAYOUT_TOPOLOGIES);

export const llmScoreMetricSchema = z.strictObject({
  label: z.string().trim().min(1).max(20),
  score: z.number().min(0).max(100),
  maxScore: z.number().min(1).max(100),
  valueLabel: z.string().max(24).nullable(),
});

export const curatedPAppItemSchema = z.strictObject({
  id: z.string().trim().min(1).max(48),
  title: z.string().trim().min(1).max(48),
  placeQuery: z.string().max(64),
  addressHint: z.string().max(80),
  category: z.string().trim().min(1).max(24),
  environment: z.enum(["indoor", "outdoor", "mixed", "general"]),
  visualMotif: llmVisualMotifSchema,
  summary: z.string().trim().min(1).max(160),
  tags: z.array(z.string().trim().min(1).max(16)).max(4),
  contextFit: z.string().max(40),
  highlights: z.array(z.string().trim().min(1).max(140)).max(5),
  bestTime: z.string().max(56),
  tips: z.string().max(160),
  scoreMetrics: z.array(llmScoreMetricSchema).max(4),
  sourceIndices: z.array(z.int().min(0).max(20)).max(3),
});
export type CuratedPAppItemInput = z.infer<typeof curatedPAppItemSchema>;

// Strictly OpenAI Structured Outputs compatible component block schemas (all properties required, no open maps)
export const llmHeroSpotlightBlockSchema = z.strictObject({
  type: z.literal("hero-spotlight"),
  id: z.string().trim().min(1).max(40),
  title: z.string().max(48).nullable(),
  insight: z.string().trim().min(1).max(120),
  chips: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(20),
        value: z.string().trim().min(1).max(28),
        tone: z.enum(["accent", "neutral", "positive"]),
      }),
    )
    .max(3),
  visualMotif: llmVisualMotifSchema.nullable(),
});

export const llmVisualCardCatalogBlockSchema = z.strictObject({
  type: z.literal("visual-card-catalog"),
  id: z.string().trim().min(1).max(40),
  title: z.string().max(48).nullable(),
  variant: z.enum(["bento-featured", "grid", "shelf"]),
  itemIds: z.array(z.string().trim().min(1).max(48)).max(12),
});

export const llmSpatialMapBlockSchema = z.strictObject({
  type: z.literal("spatial-map"),
  id: z.string().trim().min(1).max(40),
  title: z.string().max(48).nullable(),
  itemIds: z.array(z.string().trim().min(1).max(48)).max(12),
  defaultZoom: z.int().min(4).max(18).nullable(),
});

export const llmComparisonArenaBlockSchema = z.strictObject({
  type: z.literal("comparison-arena"),
  id: z.string().trim().min(1).max(40),
  title: z.string().max(48).nullable(),
  itemIds: z.array(z.string().trim().min(1).max(48)).max(6),
  dimensions: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(24),
        cells: z
          .array(
            z.strictObject({
              itemId: z.string().trim().min(1).max(48),
              value: z.string().trim().min(1).max(48),
            }),
          )
          .min(1)
          .max(6),
      }),
    )
    .min(1)
    .max(6),
  verdict: z.string().max(120).nullable(),
});

export const llmMetricBentoBlockSchema = z.strictObject({
  type: z.literal("metric-bento"),
  id: z.string().trim().min(1).max(40),
  title: z.string().max(48).nullable(),
  metrics: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(24),
        value: z.string().trim().min(1).max(32),
        ratio: z.number().min(0).max(1).nullable(),
        rangeLabel: z.string().max(32).nullable(),
        tone: z.enum(["accent", "positive", "warning", "neutral"]),
      }),
    )
    .min(2)
    .max(4),
});

export const llmStepTimelineBlockSchema = z.strictObject({
  type: z.literal("step-timeline"),
  id: z.string().trim().min(1).max(40),
  title: z.string().max(48).nullable(),
  steps: z
    .array(
      z.strictObject({
        stepLabel: z.string().trim().min(1).max(24),
        title: z.string().trim().min(1).max(48),
        detail: z.string().trim().min(1).max(120),
        linkedItemId: z.string().max(48).nullable(),
      }),
    )
    .min(2)
    .max(8),
});

export const llmInteractiveChecklistBlockSchema = z.strictObject({
  type: z.literal("interactive-checklist"),
  id: z.string().trim().min(1).max(40),
  title: z.string().max(48).nullable(),
  mode: z.enum(["checklist", "filter-toggles", "calculator"]),
  items: z
    .array(
      z.strictObject({
        id: z.string().trim().min(1).max(32),
        label: z.string().trim().min(1).max(48),
        hint: z.string().max(72).nullable(),
        defaultChecked: z.boolean(),
        weight: z.number().min(0).max(1000).nullable(),
      }),
    )
    .min(2)
    .max(10),
});

export const llmAccordionGuideBlockSchema = z.strictObject({
  type: z.literal("accordion-guide"),
  id: z.string().trim().min(1).max(40),
  title: z.string().max(48).nullable(),
  sections: z
    .array(
      z.strictObject({
        id: z.string().trim().min(1).max(32),
        heading: z.string().trim().min(1).max(48),
        summary: z.string().max(80).nullable(),
        bullets: z.array(z.string().trim().min(1).max(120)).min(1).max(5),
        defaultOpen: z.boolean(),
      }),
    )
    .min(1)
    .max(6),
});

export const llmComponentBlockSchema = z.union([
  llmHeroSpotlightBlockSchema,
  llmVisualCardCatalogBlockSchema,
  llmSpatialMapBlockSchema,
  llmComparisonArenaBlockSchema,
  llmMetricBentoBlockSchema,
  llmStepTimelineBlockSchema,
  llmInteractiveChecklistBlockSchema,
  llmAccordionGuideBlockSchema,
]);

export const llmCompositionSchema = z.strictObject({
  moodPalette: llmMoodPaletteSchema,
  layoutTopology: llmLayoutTopologySchema,
  blocks: z.array(llmComponentBlockSchema).min(1).max(3),
});
export type LlmCompositionInput = z.infer<typeof llmCompositionSchema>;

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
  paQuestions: z.array(llmPaQuestionSchema).max(2),
  paNote: z.string().max(140).nullable(),
});

export const curatedPAppPayloadSchema = z.strictObject({
  headline: z.string().trim().min(1).max(48),
  takeaway: z.string().trim().min(1).max(220),
  suggestedViewMode: z.enum(["cards", "map"]),
  suggestedSortBy: z.enum(["recommended", "distance"]),
  composition: llmCompositionSchema,
  items: z.array(curatedPAppItemSchema).min(1).max(8),
  paQuestions: z.array(llmPaQuestionSchema).max(2),
  paNote: z.string().max(140).nullable(),
});
export type CuratedPAppPayload = z.infer<typeof curatedPAppPayloadSchema>;

/**
 * Infers a domain-agnostic semantic visual motif from item/query metadata when
 * an older model or fallback payload omits `visualMotif`.
 */
export function inferVisualMotif(text: string): PAppVisualMotif {
  const s = text.toLowerCase();
  if (/餐饮|美食|餐厅|食堂|咖啡|茶|火锅|小吃|甜品|food|dining|restaurant|cafe|coffee|kitchen/.test(s)) {
    return "dining";
  }
  if (/公园|自然|湿地|山|湖|森林|海滩|户外|露营|徒步|nature|park|mountain|lake|forest|garden|beach|outdoor/.test(s)) {
    return "nature";
  }
  if (/医院|医疗|诊所|健康|体检|康复|药|health|hospital|clinic|medical|wellness|fitness/.test(s)) {
    return "health";
  }
  if (/地铁|高铁|机场|路线|交通|航班|出行|transit|train|flight|airport|station|route|commute/.test(s)) {
    return "transit";
  }
  if (/商品|购物|比价|好价|评测|耳机|键盘|手机|电脑|commerce|shop|product|price|deal|mall|store/.test(s)) {
    return "commerce";
  }
  if (/代码|架构|模型|数据库|框架|开源|算法|科技|软件|tech|code|software|database|api|cloud|ai|chip|hardware/.test(s)) {
    return "tech";
  }
  if (/展|博物馆|美术馆|演出|市集|音乐|书店|文化|艺术|剧场|culture|museum|gallery|art|exhibition|festival|music|book/.test(s)) {
    return "culture";
  }
  return "architecture";
}

export function inferDefaultMoodPalette(
  motif: PAppVisualMotif,
): PAppMoodPalette {
  switch (motif) {
    case "dining":
      return "warm-amber";
    case "nature":
    case "transit":
      return "forest-sage";
    case "tech":
    case "architecture":
      return "ocean-indigo";
    case "culture":
    case "commerce":
      return "coral-rose";
    case "health":
    default:
      return "clean-slate";
  }
}

export function synthesizeDefaultComposition(opts: {
  headline: string;
  takeaway: string;
  items: readonly ResearchVenueRecommendation[];
  hasSpatialCoords: boolean;
  lang: "en" | "zh";
}): PAppComposition {
  const sampleText = `${opts.headline} ${opts.takeaway} ${opts.items.map((i) => `${i.category} ${i.title ?? i.name}`).join(" ")}`;
  const motif = opts.items[0]?.visualMotif ?? inferVisualMotif(sampleText);
  const moodPalette = inferDefaultMoodPalette(motif);
  const isCompareLike =
    opts.items.length >= 2 &&
    opts.items.some((it) => (it.scoreMetrics?.length ?? 0) > 0);
  const layoutTopology: PAppLayoutTopology = opts.hasSpatialCoords
    ? "split-explorer"
    : isCompareLike
      ? "comparison-arena"
      : "bento-mosaic";

  const blocks: PAppComponentBlock[] = [
    {
      type: "hero-spotlight",
      id: "hero-1",
      title: opts.headline,
      insight: opts.takeaway || opts.headline,
      chips: [
        {
          label: opts.lang === "zh" ? "精选条目" : "Picks",
          value: String(opts.items.length),
          tone: "accent",
        },
      ],
      visualMotif: motif,
    },
    {
      type: "visual-card-catalog",
      id: "catalog-1",
      variant: layoutTopology === "bento-mosaic" ? "bento-featured" : "grid",
    },
  ];
  if (opts.hasSpatialCoords) {
    blocks.push({
      type: "spatial-map",
      id: "map-1",
    });
  }
  return { moodPalette, layoutTopology, blocks };
}

/**
 * Normalizes a raw composition payload (either LLM wire format with `cells[]`
 * or already-normalized `valuesByItemId` map) into a validated `PAppComposition`.
 */
export function normalizePAppComposition(
  raw: unknown,
  items: readonly ResearchVenueRecommendation[],
  opts: {
    headline: string;
    takeaway: string;
    hasSpatialCoords: boolean;
    lang: "en" | "zh";
  },
): PAppComposition {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return synthesizeDefaultComposition({ ...opts, items });
  }
  const rec = raw as Record<string, unknown>;
  const moodPalette: PAppMoodPalette = (
    PAPP_MOOD_PALETTES as readonly string[]
  ).includes(String(rec.moodPalette))
    ? (rec.moodPalette as PAppMoodPalette)
    : inferDefaultMoodPalette(items[0]?.visualMotif ?? inferVisualMotif(opts.headline));
  const layoutTopology: PAppLayoutTopology = (
    PAPP_LAYOUT_TOPOLOGIES as readonly string[]
  ).includes(String(rec.layoutTopology))
    ? (rec.layoutTopology as PAppLayoutTopology)
    : opts.hasSpatialCoords
      ? "split-explorer"
      : "bento-mosaic";

  const validItemIds = new Set(items.map((i) => i.id));
  const filterIds = (ids: unknown): string[] | undefined => {
    if (!Array.isArray(ids)) return undefined;
    const cleaned = ids
      .map((x) => (typeof x === "string" ? x.trim() : ""))
      .filter((id) => id && validItemIds.has(id));
    return cleaned.length > 0 ? Array.from(new Set(cleaned)) : undefined;
  };

  const blocks: PAppComponentBlock[] = [];
  const seenIds = new Set<string>();
  const makeBlockId = (rawId: unknown, prefix: string) => {
    const base =
      typeof rawId === "string" && rawId.trim()
        ? rawId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 32)
        : `${prefix}-${blocks.length + 1}`;
    let id = base || `${prefix}-${blocks.length + 1}`;
    let n = 2;
    while (seenIds.has(id)) id = `${base}-${n++}`;
    seenIds.add(id);
    return id;
  };

  const rawBlocks = Array.isArray(rec.blocks) ? rec.blocks : [];
  for (const b of rawBlocks) {
    if (!b || typeof b !== "object" || Array.isArray(b)) continue;
    const br = b as Record<string, unknown>;
    const title =
      typeof br.title === "string" && br.title.trim()
        ? cleanSafeStr(stripPAppSpamNoise(br.title), 44)
        : undefined;

    switch (br.type) {
      case "hero-spotlight": {
        const insight = cleanSafeStr(
          stripPAppSpamNoise(String(br.insight ?? "")),
          120,
        );
        if (!insight) break;
        const chips = Array.isArray(br.chips)
          ? br.chips
              .filter(
                (c): c is Record<string, unknown> =>
                  Boolean(c && typeof c === "object"),
              )
              .map((c) => ({
                label: cleanSafeStr(String(c.label ?? ""), 20),
                value: cleanSafeStr(String(c.value ?? ""), 28),
                tone:
                  c.tone === "accent" || c.tone === "positive" || c.tone === "neutral"
                    ? (c.tone as "accent" | "positive" | "neutral")
                    : ("neutral" as const),
              }))
              .filter((c) => c.label && c.value)
              .slice(0, 3)
          : [];
        const visualMotif = (PAPP_VISUAL_MOTIFS as readonly string[]).includes(
          String(br.visualMotif),
        )
          ? (br.visualMotif as PAppVisualMotif)
          : undefined;
        blocks.push({
          type: "hero-spotlight",
          id: makeBlockId(br.id, "hero"),
          ...(title ? { title } : {}),
          insight,
          ...(chips.length ? { chips } : {}),
          ...(typeof br.coverImageUrl === "string" && isSafeHttpUrl(br.coverImageUrl)
            ? { coverImageUrl: br.coverImageUrl }
            : {}),
          ...(visualMotif ? { visualMotif } : {}),
        });
        break;
      }
      case "visual-card-catalog": {
        const variant =
          br.variant === "bento-featured" ||
          br.variant === "grid" ||
          br.variant === "shelf"
            ? br.variant
            : "grid";
        const itemIds = filterIds(br.itemIds);
        blocks.push({
          type: "visual-card-catalog",
          id: makeBlockId(br.id, "catalog"),
          ...(title ? { title } : {}),
          variant,
          ...(itemIds ? { itemIds } : {}),
        });
        break;
      }
      case "spatial-map": {
        const itemIds = filterIds(br.itemIds);
        const defaultZoom =
          typeof br.defaultZoom === "number" &&
          Number.isInteger(br.defaultZoom) &&
          br.defaultZoom >= 4 &&
          br.defaultZoom <= 18
            ? br.defaultZoom
            : undefined;
        blocks.push({
          type: "spatial-map",
          id: makeBlockId(br.id, "map"),
          ...(title ? { title } : {}),
          ...(itemIds ? { itemIds } : {}),
          ...(defaultZoom !== undefined ? { defaultZoom } : {}),
        });
        break;
      }
      case "comparison-arena": {
        const rawDims = Array.isArray(br.dimensions) ? br.dimensions : [];
        const dimensions: Array<{
          label: string;
          valuesByItemId: Record<string, string>;
        }> = [];
        for (const d of rawDims) {
          if (!d || typeof d !== "object") continue;
          const dr = d as Record<string, unknown>;
          const label = cleanSafeStr(String(dr.label ?? ""), 24);
          if (!label) continue;
          const valuesByItemId: Record<string, string> = {};
          if (Array.isArray(dr.cells)) {
            for (const cell of dr.cells) {
              if (!cell || typeof cell !== "object") continue;
              const cr = cell as Record<string, unknown>;
              const iid = typeof cr.itemId === "string" ? cr.itemId.trim() : "";
              const val = cleanSafeStr(String(cr.value ?? ""), 48);
              if (iid && val && (validItemIds.size === 0 || validItemIds.has(iid))) {
                valuesByItemId[iid] = val;
              }
            }
          } else if (dr.valuesByItemId && typeof dr.valuesByItemId === "object") {
            for (const [k, v] of Object.entries(
              dr.valuesByItemId as Record<string, unknown>,
            )) {
              const val = cleanSafeStr(String(v ?? ""), 48);
              if (k && val && (validItemIds.size === 0 || validItemIds.has(k))) {
                valuesByItemId[k] = val;
              }
            }
          }
          if (Object.keys(valuesByItemId).length > 0) {
            dimensions.push({ label, valuesByItemId });
          }
          if (dimensions.length >= 6) break;
        }
        if (dimensions.length === 0) break;
        const itemIds = filterIds(br.itemIds);
        const verdict =
          typeof br.verdict === "string" && br.verdict.trim()
            ? cleanSafeStr(stripPAppSpamNoise(br.verdict), 120)
            : undefined;
        blocks.push({
          type: "comparison-arena",
          id: makeBlockId(br.id, "compare"),
          ...(title ? { title } : {}),
          ...(itemIds ? { itemIds } : {}),
          dimensions,
          ...(verdict ? { verdict } : {}),
        });
        break;
      }
      case "metric-bento": {
        const metrics = Array.isArray(br.metrics)
          ? br.metrics
              .filter(
                (m): m is Record<string, unknown> =>
                  Boolean(m && typeof m === "object"),
              )
              .map((m) => ({
                label: cleanSafeStr(String(m.label ?? ""), 24),
                value: cleanSafeStr(String(m.value ?? ""), 32),
                ...(typeof m.ratio === "number" &&
                Number.isFinite(m.ratio) &&
                m.ratio >= 0 &&
                m.ratio <= 1
                  ? { ratio: Number(m.ratio.toFixed(2)) }
                  : {}),
                ...(typeof m.rangeLabel === "string" && m.rangeLabel.trim()
                  ? { rangeLabel: cleanSafeStr(m.rangeLabel, 32) }
                  : {}),
                tone:
                  m.tone === "accent" ||
                  m.tone === "positive" ||
                  m.tone === "warning" ||
                  m.tone === "neutral"
                    ? (m.tone as "accent" | "positive" | "warning" | "neutral")
                    : ("neutral" as const),
              }))
              .filter((m) => m.label && m.value)
              .slice(0, 4)
          : [];
        if (metrics.length < 2) break;
        blocks.push({
          type: "metric-bento",
          id: makeBlockId(br.id, "metrics"),
          ...(title ? { title } : {}),
          metrics,
        });
        break;
      }
      case "step-timeline": {
        const steps = Array.isArray(br.steps)
          ? br.steps
              .filter(
                (s): s is Record<string, unknown> =>
                  Boolean(s && typeof s === "object"),
              )
              .map((s) => {
                const linkedItemId =
                  typeof s.linkedItemId === "string" &&
                  validItemIds.has(s.linkedItemId.trim())
                    ? s.linkedItemId.trim()
                    : undefined;
                return {
                  stepLabel: cleanSafeStr(String(s.stepLabel ?? ""), 24),
                  title: cleanSafeStr(stripPAppSpamNoise(String(s.title ?? "")), 48),
                  detail: cleanSafeStr(stripPAppSpamNoise(String(s.detail ?? "")), 120),
                  ...(linkedItemId ? { linkedItemId } : {}),
                };
              })
              .filter((s) => s.stepLabel && s.title && s.detail)
              .slice(0, 8)
          : [];
        if (steps.length < 2) break;
        blocks.push({
          type: "step-timeline",
          id: makeBlockId(br.id, "timeline"),
          ...(title ? { title } : {}),
          steps,
        });
        break;
      }
      case "interactive-checklist": {
        const mode =
          br.mode === "checklist" ||
          br.mode === "filter-toggles" ||
          br.mode === "calculator"
            ? br.mode
            : "checklist";
        const ckItems = Array.isArray(br.items)
          ? br.items
              .filter(
                (it): it is Record<string, unknown> =>
                  Boolean(it && typeof it === "object"),
              )
              .map((it, idx) => ({
                id: cleanSafeStr(String(it.id ?? `ck-${idx + 1}`), 32) || `ck-${idx + 1}`,
                label: cleanSafeStr(stripPAppSpamNoise(String(it.label ?? "")), 48),
                ...(typeof it.hint === "string" && it.hint.trim()
                  ? { hint: cleanSafeStr(stripPAppSpamNoise(it.hint), 72) }
                  : {}),
                ...(typeof it.defaultChecked === "boolean"
                  ? { defaultChecked: it.defaultChecked }
                  : {}),
                ...(typeof it.weight === "number" && Number.isFinite(it.weight)
                  ? { weight: it.weight }
                  : {}),
              }))
              .filter((it) => it.label)
              .slice(0, 10)
          : [];
        if (ckItems.length < 2) break;
        blocks.push({
          type: "interactive-checklist",
          id: makeBlockId(br.id, "checklist"),
          ...(title ? { title } : {}),
          mode,
          items: ckItems,
        });
        break;
      }
      case "accordion-guide": {
        const sections = Array.isArray(br.sections)
          ? br.sections
              .filter(
                (sec): sec is Record<string, unknown> =>
                  Boolean(sec && typeof sec === "object"),
              )
              .map((sec, idx) => ({
                id: cleanSafeStr(String(sec.id ?? `sec-${idx + 1}`), 32) || `sec-${idx + 1}`,
                heading: cleanSafeStr(stripPAppSpamNoise(String(sec.heading ?? "")), 48),
                ...(typeof sec.summary === "string" && sec.summary.trim()
                  ? { summary: cleanSafeStr(stripPAppSpamNoise(sec.summary), 80) }
                  : {}),
                bullets: Array.isArray(sec.bullets)
                  ? sec.bullets
                      .map((x) => cleanSafeStr(stripPAppSpamNoise(String(x ?? "")), 120))
                      .filter((x) => x.length >= 2)
                      .slice(0, 5)
                  : [],
                ...(typeof sec.defaultOpen === "boolean"
                  ? { defaultOpen: sec.defaultOpen }
                  : {}),
              }))
              .filter((sec) => sec.heading && sec.bullets.length > 0)
              .slice(0, 6)
          : [];
        if (sections.length === 0) break;
        blocks.push({
          type: "accordion-guide",
          id: makeBlockId(br.id, "guide"),
          ...(title ? { title } : {}),
          sections,
        });
        break;
      }
    }
    if (blocks.length >= 3) break;
  }

  if (blocks.length < 1) {
    return synthesizeDefaultComposition({ ...opts, items });
  }
  return { moodPalette, layoutTopology, blocks };
}

/**
 * Validates and sanitizes raw LLM structured curation JSON into clean PApp recommendations,
 * composable component blocks (`PAppComposition`), verified source links, and mutually
 * exclusive `paQuestions` / `paNote` guidance.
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
  composition: PAppComposition;
  paQuestions: PAQuestion[];
  paNote?: string;
} | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rawRec = raw as Record<string, unknown>;

  // Backward-compatible hydration when older mocks/providers omit new R62/R63 fields
  const rawItems = Array.isArray(rawRec.items)
    ? rawRec.items.map((it) => {
        if (!it || typeof it !== "object" || Array.isArray(it)) return it;
        const ir = it as Record<string, unknown>;
        return {
          ...ir,
          visualMotif:
            "visualMotif" in ir
              ? ir.visualMotif
              : inferVisualMotif(`${ir.title ?? ""} ${ir.category ?? ""}`),
          scoreMetrics: "scoreMetrics" in ir ? ir.scoreMetrics : [],
        };
      })
    : rawRec.items;

  const fallbackComposition = {
    moodPalette: "ocean-indigo" as const,
    layoutTopology: "bento-mosaic" as const,
    blocks: [
      {
        type: "hero-spotlight" as const,
        id: "hero-1",
        title: null,
        insight:
          typeof rawRec.takeaway === "string" && rawRec.takeaway.trim()
            ? rawRec.takeaway.trim().slice(0, 120)
            : typeof rawRec.headline === "string" && rawRec.headline.trim()
              ? rawRec.headline.trim().slice(0, 120)
              : "Overview",
        chips: [],
        visualMotif: null,
      },
      {
        type: "visual-card-catalog" as const,
        id: "catalog-1",
        title: null,
        variant: "grid" as const,
        itemIds: [],
      },
    ],
  };

  const rawComp =
    "composition" in rawRec &&
    rawRec.composition &&
    typeof rawRec.composition === "object" &&
    !Array.isArray(rawRec.composition)
      ? (() => {
          const c = rawRec.composition as Record<string, unknown>;
          return Array.isArray(c.blocks)
            ? { ...c, blocks: c.blocks.slice(0, 3) }
            : c;
        })()
      : fallbackComposition;

  const normalizedRaw = {
    ...rawRec,
    items: rawItems,
    paQuestions: "paQuestions" in rawRec ? rawRec.paQuestions : [],
    paNote: "paNote" in rawRec ? rawRec.paNote : null,
    composition: rawComp,
  };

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
  const candidateImageCounts = new Map<string, number>();

  for (let i = 0; i < data.items.length; i += 1) {
    const it = data.items[i];
    const verifiedSources: CuratedPAppSourceRef[] = [];
    let matchedImageUrl: string | undefined;
    for (const idx of it.sourceIndices) {
      const g = evidenceGuides[idx];
      if (g && isSafeHttpUrl(g.url) && !verifiedSources.some((x) => x.url === g.url)) {
        verifiedSources.push({
          title: cleanSafeStr(stripPAppSpamNoise(g.title), 60) || g.source,
          url: g.url,
          source: g.source,
        });
        if (!matchedImageUrl && g.imageUrl) {
          const validImg = normalizeCandidateImageUrl(g.imageUrl);
          if (validImg) matchedImageUrl = validImg;
        }
      }
    }
    if (matchedImageUrl) {
      candidateImageCounts.set(
        matchedImageUrl,
        (candidateImageCounts.get(matchedImageUrl) ?? 0) + 1,
      );
    }
    const scoreMetrics: PAppScoreMetric[] = it.scoreMetrics.map((m) => ({
      label: cleanSafeStr(m.label, 20),
      score: Number(m.score.toFixed(1)),
      maxScore: m.maxScore,
      ...(m.valueLabel ? { valueLabel: cleanSafeStr(m.valueLabel, 24) } : {}),
    }));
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
    if (matchedImageUrl) sanitized.imageUrl = matchedImageUrl;
    if (scoreMetrics.length > 0) sanitized.scoreMetrics = scoreMetrics;
    recommendations.push(sanitized);
  }

  // R65: If multiple distinct curated items inherited the exact same article image URL,
  // it is a generic multi-item article banner rather than an item-specific photo — omit it.
  for (const rec of recommendations) {
    if (rec.imageUrl && (candidateImageCounts.get(rec.imageUrl) ?? 0) > 1) {
      delete rec.imageUrl;
    }
  }

  if (recommendations.length === 0) return null;

  const finalHeadline = headline || (lang === "zh" ? "精选互动推荐" : "Curated Picks");
  const composition =
    "composition" in rawRec && rawRec.composition
      ? normalizePAppComposition(data.composition, recommendations, {
          headline: finalHeadline,
          takeaway,
          hasSpatialCoords: data.suggestedViewMode === "map",
          lang,
        })
      : synthesizeDefaultComposition({
          headline: finalHeadline,
          takeaway,
          items: recommendations,
          hasSpatialCoords: data.suggestedViewMode === "map",
          lang,
        });

  const paQuestions = normalizePaQuestions(data.paQuestions, lang).slice(0, 2);
  // Mutual exclusion (R62): suppress paNote whenever paQuestions is non-empty
  const paNote =
    paQuestions.length > 0 ? undefined : normalizePaNote(data.paNote, lang);

  return {
    headline: finalHeadline,
    takeaway,
    suggestedViewMode: data.suggestedViewMode,
    suggestedSortBy: data.suggestedSortBy,
    recommendations,
    composition,
    paQuestions,
    ...(paNote ? { paNote } : {}),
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
  paQuestions: z.array(llmPaQuestionSchema).max(2),
  paNote: z.string().max(140).nullable(),
  actions: z
    .array(
      z.union([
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
