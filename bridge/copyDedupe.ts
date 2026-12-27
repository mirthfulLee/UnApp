import type {
  CrossAppPrefetchedData,
  ResearchVenueRecommendation,
} from "../src/crossAppResearchTypes.ts";
import { sanitizeCardMicroCopy } from "../src/pappContract.ts";

export const MAX_COMPACT_SUMMARY_ZH_CHARS = 36;
export const MAX_COMPACT_SUMMARY_EN_CHARS = 95;

const CJK_RE = /[\u4e00-\u9fff]/;

function normalizeText(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

function toBigrams(norm: string): Set<string> {
  const out = new Set<string>();
  if (norm.length < 2) {
    if (norm) out.add(norm);
    return out;
  }
  for (let i = 0; i < norm.length - 1; i += 1) {
    out.add(norm.slice(i, i + 2));
  }
  return out;
}

/**
 * Computes character bigram Dice similarity in [0, 1].
 */
export function charBigramSimilarity(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ba = toBigrams(na);
  const bb = toBigrams(nb);
  let shared = 0;
  for (const g of ba) {
    if (bb.has(g)) shared += 1;
  }
  return (2 * shared) / (ba.size + bb.size);
}

function isRedundantAgainst(candidate: string, reference: string, threshold = 0.52): boolean {
  const nc = normalizeText(candidate);
  const nr = normalizeText(reference);
  if (!nc || !nr) return false;
  if (nc === nr) return true;
  if (nc.length >= 4 && nr.includes(nc)) return true;
  if (nr.length >= 6 && nc.includes(nr) && nr.length / nc.length >= 0.65) return true;
  return charBigramSimilarity(nc, nr) >= threshold;
}

const ENV_WORDS_BY_KIND: Record<string, readonly string[]> = {
  indoor: ["室内", "indoor"],
  outdoor: ["户外", "室外", "outdoor"],
  mixed: ["室内外", "半室内", "mixed"],
  general: [],
};

function dedupeRecommendationCopy(
  item: ResearchVenueRecommendation,
): ResearchVenueRecommendation {
  const rawSummary = item.summary || item.highlights || "";
  const compactSummary = sanitizeCardMicroCopy(
    rawSummary,
    item.title || item.name,
    MAX_COMPACT_SUMMARY_ZH_CHARS,
    MAX_COMPACT_SUMMARY_EN_CHARS,
  );

  // Build reference corpus for tag deduplication: category, distance/proximity, venueType/environment, contextFit, summary
  const tagRefs: string[] = [
    item.title || item.name,
    item.category,
    item.proximityLabelZh || "",
    item.proximityLabelEn || "",
    item.contextFit || "",
    item.weatherFitZh || "",
    item.weatherFitEn || "",
    compactSummary,
    ...(item.environment ? ENV_WORDS_BY_KIND[item.environment] ?? [] : []),
  ].filter(Boolean);

  const keptTags: string[] = [];
  for (const rawTag of item.tags ?? []) {
    const tag = rawTag.replace(/^#+/, "").trim();
    const normTag = normalizeText(tag);
    if (normTag.length < 2) continue;
    const overlapsMetadata = tagRefs.some((ref) => {
      const normRef = normalizeText(ref);
      if (!normRef) return false;
      return (
        normRef === normTag ||
        normRef.includes(normTag) ||
        (normTag.length >= 4 && normTag.includes(normRef) && normRef.length >= 2) ||
        charBigramSimilarity(normTag, normRef) >= 0.72
      );
    });
    if (overlapsMetadata) continue;
    if (
      keptTags.some(
        (prev) =>
          normalizeText(prev) === normTag ||
          normalizeText(prev).includes(normTag) ||
          normTag.includes(normalizeText(prev)),
      )
    ) {
      continue;
    }
    keptTags.push(tag);
    if (keptTags.length >= 3) break;
  }

  // Deduplicate secondary detailHighlights against primary summary and against earlier bullets
  const keptHighlights: string[] = [];
  for (const rawBullet of item.detailHighlights ?? []) {
    const bullet = rawBullet.trim();
    if (bullet.length < 4) continue;
    if (isRedundantAgainst(bullet, compactSummary, 0.52)) continue;
    if (keptHighlights.some((prev) => isRedundantAgainst(bullet, prev, 0.55))) continue;
    keptHighlights.push(bullet);
    if (keptHighlights.length >= 4) break;
  }

  // Deduplicate tips against summary and kept detail bullets
  let tips = item.tips?.trim();
  if (
    tips &&
    (isRedundantAgainst(tips, compactSummary, 0.52) ||
      keptHighlights.some((h) => isRedundantAgainst(tips!, h, 0.55)))
  ) {
    tips = undefined;
  }

  return {
    ...item,
    summary: compactSummary,
    highlights: compactSummary,
    ...(keptTags.length > 0 ? { tags: keptTags } : { tags: [] }),
    ...(keptHighlights.length > 0
      ? { detailHighlights: keptHighlights }
      : { detailHighlights: [] }),
    ...(tips ? { tips } : { tips: undefined }),
  };
}

function stripPromptEcho(
  text: string | undefined,
  userPrompt: string | undefined,
  headline: string | undefined,
): string | undefined {
  if (!text?.trim()) return undefined;
  const clean = text.trim();
  if (userPrompt && isRedundantAgainst(clean, userPrompt, 0.58)) {
    return undefined;
  }
  if (headline && isRedundantAgainst(clean, headline, 0.78)) {
    return undefined;
  }
  return clean;
}

/**
 * Full-pipeline zero-duplicate copy cleaner (`dedupePAppCopy`):
 * 1. Strips subtitles/takeaways/hero insights that merely echo the user's raw prompt.
 * 2. Caps primary card summaries to 1 crisp sentence (<= 36 CJK / <= 95 EN chars).
 * 3. Strips `#tags` that repeat `category`, `proximityLabel`, `environment`, `contextFit`, or `summary`.
 * 4. Strips secondary `detailHighlights` and `tips` whose character bigram overlap with `summary`
 *    or prior bullets exceeds threshold.
 */
export function dedupePAppCopy(
  data: CrossAppPrefetchedData,
  opts: { userPrompt?: string; lang?: "en" | "zh" } = {},
): CrossAppPrefetchedData {
  const userPrompt = (opts.userPrompt ?? data.query ?? "").trim();
  const headline = data.headline?.trim();

  const recommendations = data.recommendations.map((rec) => {
    const cleaned = dedupeRecommendationCopy(rec);
    // Remove undefined keys cleanly
    const out: ResearchVenueRecommendation = { ...cleaned };
    if (!out.tags || out.tags.length === 0) delete out.tags;
    if (!out.detailHighlights || out.detailHighlights.length === 0) {
      delete out.detailHighlights;
    }
    if (!out.tips) delete out.tips;
    return out;
  });

  const takeawayZh = stripPromptEcho(data.takeawayZh, userPrompt, headline);
  const takeawayEn = stripPromptEcho(data.takeawayEn, userPrompt, headline);

  const fallbackInsight =
    takeawayZh ||
    takeawayEn ||
    recommendations[0]?.summary ||
    (opts.lang === "en" || (!CJK_RE.test(headline ?? "") && opts.lang !== "zh")
      ? `${recommendations.length} curated picks ready to explore.`
      : `已为你精选 ${recommendations.length} 个可直接对比的实用方案。`);

  const composition = data.composition
    ? {
        ...data.composition,
        blocks: data.composition.blocks.map((block) => {
          if (block.type !== "hero-spotlight") return block;
          const cleanInsight =
            stripPromptEcho(block.insight, userPrompt, block.title || headline) ??
            fallbackInsight;
          const cleanTitle =
            block.title && !isRedundantAgainst(block.title, userPrompt, 0.75)
              ? block.title
              : undefined;
          return {
            ...block,
            ...(cleanTitle ? { title: cleanTitle } : {}),
            insight: cleanInsight,
          };
        }),
      }
    : undefined;

  const out: CrossAppPrefetchedData = {
    ...data,
    recommendations,
    ...(composition ? { composition } : {}),
  };
  if (takeawayZh) out.takeawayZh = takeawayZh;
  else delete out.takeawayZh;
  if (takeawayEn) out.takeawayEn = takeawayEn;
  else delete out.takeawayEn;

  return out;
}
