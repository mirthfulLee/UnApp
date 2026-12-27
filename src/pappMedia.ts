import { getActiveDesktopLink } from "./desktopLinkClient.ts";
import type { ResearchVenueRecommendation } from "./crossAppResearchTypes.ts";

const MEDIA_PROXY_PREFIX = "/api/media/image?";

function normalizeTextForDedupe(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

/**
 * Resolves a PApp media image URL for both desktop same-origin and mobile
 * cross-origin companion sessions:
 * - Signed `/api/media/image?u=...&sig=...` URLs automatically prepend the active
 *   remote desktop origin when the page is running on a different origin.
 * - Rejects unsafe protocols (`javascript:`, `data:`, `file:`).
 */
export function resolvePAppMediaUrl(
  rawUrl?: string | null,
  opts?: { activeDesktopOrigin?: string | null; pageOrigin?: string | null },
): string | undefined {
  if (typeof rawUrl !== "string") return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;

  if (trimmed.startsWith(MEDIA_PROXY_PREFIX)) {
    const desktopOrigin = (
      opts && "activeDesktopOrigin" in opts
        ? opts.activeDesktopOrigin
        : getActiveDesktopLink()?.origin
    )
      ?.trim()
      .replace(/\/+$/, "");

    const pageOrigin = (
      opts && "pageOrigin" in opts
        ? opts.pageOrigin
        : typeof location !== "undefined"
          ? location.origin
          : ""
    )
      ?.trim()
      .replace(/\/+$/, "");

    if (desktopOrigin && desktopOrigin !== pageOrigin) {
      return `${desktopOrigin}${trimmed}`;
    }
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Client-side zero-duplication guard for card `#tags`: removes any tag that
 * repeats the card's title, category, proximity pill, environment, fit badge,
 * or primary summary, capping to at most `maxTags` (default 2).
 */
export function dedupeCardTags(
  rec: Pick<
    ResearchVenueRecommendation,
    | "title"
    | "name"
    | "category"
    | "proximityLabelZh"
    | "proximityLabelEn"
    | "contextFit"
    | "weatherFitZh"
    | "weatherFitEn"
    | "environment"
    | "indoorOutdoor"
    | "summary"
    | "highlights"
    | "tags"
  >,
  maxTags = 2,
): string[] {
  if (!Array.isArray(rec.tags) || rec.tags.length === 0) return [];
  const env = rec.environment ?? rec.indoorOutdoor;
  const envTokens =
    env === "indoor"
      ? ["室内", "indoor"]
      : env === "outdoor"
        ? ["户外", "室外", "outdoor"]
        : env === "mixed"
          ? ["室内外", "mixed"]
          : [];

  const refs = [
    rec.title || rec.name,
    rec.category,
    rec.proximityLabelZh || "",
    rec.proximityLabelEn || "",
    rec.contextFit || "",
    rec.weatherFitZh || "",
    rec.weatherFitEn || "",
    rec.summary || rec.highlights || "",
    ...envTokens,
  ]
    .map(normalizeTextForDedupe)
    .filter(Boolean);

  const kept: string[] = [];
  const keptNorm: string[] = [];
  for (const raw of rec.tags) {
    const tag = String(raw ?? "").replace(/^#+/, "").trim();
    const norm = normalizeTextForDedupe(tag);
    if (norm.length < 2) continue;
    const redundant = refs.some(
      (r) => r === norm || r.includes(norm) || (norm.length >= 4 && norm.includes(r) && r.length >= 2),
    );
    if (redundant) continue;
    if (keptNorm.some((prev) => prev === norm || prev.includes(norm) || norm.includes(prev))) {
      continue;
    }
    kept.push(tag);
    keptNorm.push(norm);
    if (kept.length >= maxTags) break;
  }
  return kept;
}

export const MIN_CARD_IMAGE_WIDTH = 180;
export const MIN_CARD_IMAGE_HEIGHT = 110;
export const MAX_CARD_IMAGE_ASPECT = 3.6;
export const MIN_CARD_IMAGE_ASPECT = 1 / 2.5;

/**
 * Client-side secondary natural-dimension gate (R65): collapses tracking pixels,
 * tiny icons, and extreme ribbon banners cleanly to 0px when loaded in `<img>`.
 */
export function isAcceptableLoadedImage(img: {
  naturalWidth: number;
  naturalHeight: number;
}): boolean {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < MIN_CARD_IMAGE_WIDTH || h < MIN_CARD_IMAGE_HEIGHT) {
    return false;
  }
  const aspect = w / h;
  if (aspect > MAX_CARD_IMAGE_ASPECT || aspect < MIN_CARD_IMAGE_ASPECT) {
    return false;
  }
  return true;
}

/**
 * Returns true when `candidate` merely echoes the user's raw prompt/query.
 */
export function isPromptEchoText(
  candidate: string | undefined,
  rawQuery: string | undefined,
): boolean {
  if (!candidate?.trim() || !rawQuery?.trim()) return false;
  const a = normalizeTextForDedupe(candidate);
  const b = normalizeTextForDedupe(rawQuery);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 8 && b.includes(a) && a.length / b.length >= 0.72) return true;
  if (b.length >= 8 && a.includes(b) && b.length / a.length >= 0.72) return true;
  return false;
}
