import {
  SUPPORTED_PAPP_ACTIONS,
  defaultPAppInteractionState,
  type CrossAppPrefetchedData,
  type CuratedPAppSourceRef,
  type PAppEntityRating,
  type PAppEntitySpec,
  type PAppEnvironment,
  type PAppInteractionState,
  type PAppTravelMode,
  type PAppViewMode,
  type ResearchVenueRecommendation,
} from "./crossAppResearchTypes.ts";
import { smartTruncate } from "./smartTruncate.ts";
import {
  createPAppRouteHistory,
  currentPAppRoute,
  goBackPAppRoute,
  goForwardPAppRoute,
  jumpToPAppBreadcrumb,
  normalizePAppRouteHistory,
  pushPAppRoute,
  reconcilePAppRouteHistory,
} from "./pappRouter.ts";

export { SUPPORTED_PAPP_ACTIONS, defaultPAppInteractionState };
export const MAX_CARD_SUMMARY_ZH_CHARS = 56;
export const MAX_CARD_SUMMARY_EN_CHARS = 140;
export const MAX_TAKEAWAY_ZH_CHARS = 80;
export const MAX_TAKEAWAY_EN_CHARS = 200;

const CJK_RE = /[\u4e00-\u9fff]/;

const CLIENT_LEAD_GEN_RE =
  /(?:长按复制微信|复制微信(?:号|搜索|添加)?|添加微信|加微信|微信同号|微信号[：:\s]*[A-Za-z0-9_-]{4,}|扫码咨询|扫码加微|私信领攻略|24小时热线|咨询热线|免费咨询|免费规划|金牌领队|金牌导游|本地(?:金牌)?领队|纯玩无购物|纯玩团|无强制购物|跟团游|跟团报价|跟团费用|人均只需|人均只要|人均仅需|旅行社|国际旅行|许可证号\s*[：:]?\s*[A-Za-z0-9-]*|L-[A-Z]{2,4}-\d{4,6}|趣哇旅游|宝国国际|☎️[^，。！？!?\n]{0,40}|📞[^，。！？!?\n]{0,40}|【[^】]*(?:复制|微信|热线|咨询|扫码|添加)[^】]*】|(?:1[3-9]\d{9}))/gi;

const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}<>]/gu;

function cleanSafeStr(raw: string, maxLen: number): string {
  return smartTruncate(
    raw.replace(CONTROL_CHARS_RE, "").replace(/\s+/g, " ").trim(),
    maxLen,
  );
}

export function stripPAppSpamNoise(raw: string): string {
  if (!raw) return "";
  let s = raw.replace(CONTROL_CHARS_RE, " ").replace(CLIENT_LEAD_GEN_RE, " ");
  const pipes = s.match(/[|｜]/g);
  if (pipes && pipes.length >= 2) {
    s = s.split(/[|｜]/)[0] ?? s;
  }
  return s.replace(/\s+/g, " ").replace(/^[，,、。；;：:\s-]+/, "").trim();
}

export function sanitizeCardMicroCopy(
  raw: string,
  fallback = "",
  maxZh = MAX_CARD_SUMMARY_ZH_CHARS,
  maxEn = MAX_CARD_SUMMARY_EN_CHARS,
): string {
  const cleaned = stripPAppSpamNoise(raw);
  const base = cleaned || stripPAppSpamNoise(fallback);
  if (!base) return "";

  const isCjk = CJK_RE.test(base);
  const limit = isCjk ? maxZh : maxEn;

  const sentences = base
    .split(/(?<=[。！？!?])|\.\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  const first = sentences[0] ?? base;
  if (first.length <= limit) return first;
  return smartTruncate(first, limit);
}

export function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function sanitizeItemId(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || `item-${fallbackIndex + 1}`;
}

export function normalizeEnvironment(raw?: unknown): PAppEnvironment {
  if (raw === "indoor" || raw === "outdoor" || raw === "mixed" || raw === "general") {
    return raw;
  }
  return "general";
}

export function sanitizeCuratedPAppItem(
  raw: Partial<ResearchVenueRecommendation> & { title?: string; name?: string },
  index = 0,
  lang: "en" | "zh" = "zh",
): ResearchVenueRecommendation {
  const rawTitle = stripPAppSpamNoise(raw.title || raw.name || "");
  const title =
    cleanSafeStr(rawTitle, 44) ||
    (lang === "zh" ? `推荐项 ${index + 1}` : `Pick ${index + 1}`);
  const id = sanitizeItemId(raw.id || title, index);
  const category =
    cleanSafeStr(stripPAppSpamNoise(raw.category || ""), 28) ||
    (lang === "zh" ? "精选推荐" : "Featured");
  const environment = normalizeEnvironment(raw.environment ?? raw.indoorOutdoor);
  const indoorOutdoor =
    environment === "indoor" || environment === "outdoor" || environment === "mixed"
      ? environment
      : undefined;

  const summary = sanitizeCardMicroCopy(
    raw.summary || raw.highlights || "",
    title,
    MAX_CARD_SUMMARY_ZH_CHARS,
    MAX_CARD_SUMMARY_EN_CHARS,
  );

  const tags = Array.isArray(raw.tags)
    ? Array.from(
        new Set(
          raw.tags
            .map((t) => cleanSafeStr(stripPAppSpamNoise(String(t ?? "")), 12))
            .filter((t) => t.length >= 2),
        ),
      ).slice(0, 3)
    : [];

  const detailHighlights = Array.isArray(raw.detailHighlights)
    ? raw.detailHighlights
        .map((h) => cleanSafeStr(stripPAppSpamNoise(String(h ?? "")), 120))
        .filter((h) => h.length >= 4)
        .slice(0, 4)
    : [];

  const contextFit = cleanSafeStr(
    stripPAppSpamNoise(
      raw.contextFit || (lang === "zh" ? raw.weatherFitZh || "" : raw.weatherFitEn || ""),
    ),
    44,
  );

  const bestTime = raw.bestTime ? cleanSafeStr(stripPAppSpamNoise(raw.bestTime), 48) : undefined;
  const tips = raw.tips ? cleanSafeStr(stripPAppSpamNoise(raw.tips), 140) : undefined;
  const placeQuery = raw.placeQuery
    ? cleanSafeStr(stripPAppSpamNoise(raw.placeQuery), 64)
    : undefined;
  const addressHint = raw.addressHint
    ? cleanSafeStr(stripPAppSpamNoise(raw.addressHint), 80)
    : undefined;
  const bestFor = raw.bestFor
    ? cleanSafeStr(stripPAppSpamNoise(raw.bestFor), 40)
    : undefined;
  const specs: PAppEntitySpec[] = Array.isArray(raw.specs)
    ? raw.specs
        .filter((s): s is PAppEntitySpec => Boolean(s && typeof s === "object"))
        .map((s) => ({
          label: cleanSafeStr(stripPAppSpamNoise(String(s.label ?? "")), 24),
          value: cleanSafeStr(stripPAppSpamNoise(String(s.value ?? "")), 36),
        }))
        .filter((s) => s.label && s.value)
        .slice(0, 4)
    : [];
  const ratings: PAppEntityRating[] = Array.isArray(raw.ratings)
    ? raw.ratings
        .filter((r): r is PAppEntityRating => Boolean(r && typeof r === "object"))
        .map((r) => {
          const maxScore =
            typeof r.maxScore === "number" && Number.isFinite(r.maxScore) && r.maxScore > 0
              ? Math.min(100, r.maxScore)
              : 10;
          const score =
            typeof r.score === "number" && Number.isFinite(r.score)
              ? Math.max(0, Math.min(maxScore, Number(r.score.toFixed(1))))
              : 0;
          const note =
            typeof r.note === "string" && r.note.trim()
              ? cleanSafeStr(stripPAppSpamNoise(r.note), 110)
              : undefined;
          return {
            dimension: cleanSafeStr(stripPAppSpamNoise(String(r.dimension ?? "")), 28),
            score,
            maxScore,
            ...(note ? { note } : {}),
          };
        })
        .filter((r) => r.dimension && r.score > 0)
        .slice(0, 5)
    : [];
  const pros = Array.isArray(raw.pros)
    ? raw.pros
        .map((p) => cleanSafeStr(stripPAppSpamNoise(String(p ?? "")), 64))
        .filter((p) => p.length >= 2)
        .slice(0, 3)
    : [];
  const tradeoffs = Array.isArray(raw.tradeoffs)
    ? raw.tradeoffs
        .map((t) => cleanSafeStr(stripPAppSpamNoise(String(t ?? "")), 64))
        .filter((t) => t.length >= 2)
        .slice(0, 2)
    : [];

  const sources: CuratedPAppSourceRef[] = [];
  if (Array.isArray(raw.sources)) {
    for (const s of raw.sources) {
      if (s && isSafeHttpUrl(s.url) && !sources.some((x) => x.url === s.url)) {
        sources.push({
          title: cleanSafeStr(stripPAppSpamNoise(s.title || s.url), 60) || "Source",
          url: s.url.trim(),
          ...(s.source ? { source: cleanSafeStr(s.source, 32) } : {}),
        });
      }
      if (sources.length >= 3) break;
    }
  }
  if (sources.length === 0 && isSafeHttpUrl(raw.sourceUrl)) {
    sources.push({
      title: cleanSafeStr(stripPAppSpamNoise(raw.sourceTitle || title), 60) || title,
      url: raw.sourceUrl.trim(),
    });
  }

  return {
    id,
    title,
    name: title,
    ...(placeQuery ? { placeQuery } : {}),
    ...(addressHint ? { addressHint } : {}),
    category,
    summary,
    highlights: summary,
    ...(tags.length ? { tags } : {}),
    ...(contextFit ? { contextFit } : {}),
    ...(detailHighlights.length ? { detailHighlights } : {}),
    ...(bestTime ? { bestTime } : {}),
    ...(tips ? { tips } : {}),
    ...(bestFor ? { bestFor } : {}),
    ...(specs.length ? { specs } : {}),
    ...(ratings.length ? { ratings } : {}),
    ...(pros.length ? { pros } : {}),
    ...(tradeoffs.length ? { tradeoffs } : {}),
    ...(sources.length ? { sources } : {}),
    ...(sources[0] ? { sourceTitle: sources[0].title, sourceUrl: sources[0].url } : {}),
    environment,
    ...(indoorOutdoor ? { indoorOutdoor } : {}),
    ...(typeof raw.lat === "number" && Number.isFinite(raw.lat) ? { lat: raw.lat } : {}),
    ...(typeof raw.lng === "number" && Number.isFinite(raw.lng) ? { lng: raw.lng } : {}),
    ...(raw.address ? { address: cleanSafeStr(raw.address, 120) } : {}),
    ...(typeof raw.distanceKm === "number" && Number.isFinite(raw.distanceKm)
      ? { distanceKm: Number(raw.distanceKm.toFixed(1)) }
      : {}),
    ...(raw.directionZh ? { directionZh: cleanSafeStr(raw.directionZh, 8) } : {}),
    ...(raw.directionEn ? { directionEn: cleanSafeStr(raw.directionEn, 8) } : {}),
    ...(raw.proximityLabelZh
      ? { proximityLabelZh: cleanSafeStr(raw.proximityLabelZh, 64) }
      : {}),
    ...(raw.proximityLabelEn
      ? { proximityLabelEn: cleanSafeStr(raw.proximityLabelEn, 64) }
      : {}),
    ...(raw.weatherFitZh
      ? { weatherFitZh: cleanSafeStr(raw.weatherFitZh, 32) }
      : {}),
    ...(raw.weatherFitEn
      ? { weatherFitEn: cleanSafeStr(raw.weatherFitEn, 40) }
      : {}),
  };
}

export type PAppUpsertItem = {
  id: string;
  title: string;
  placeQuery?: string;
  addressHint?: string;
  category: string;
  environment?: PAppEnvironment;
  summary: string;
  tags?: string[];
  contextFit?: string;
  highlights?: string[];
  bestTime?: string;
  tips?: string;
  lat?: number;
  lng?: number;
  distanceKm?: number;
  directionZh?: string;
  directionEn?: string;
  proximityLabelZh?: string;
  proximityLabelEn?: string;
  sources?: CuratedPAppSourceRef[];
};

export type PAppAction =
  | { type: "set_sort"; sortBy: string }
  | { type: "set_view_mode"; viewMode: PAppViewMode }
  | { type: "update_shortlist"; itemIds: string[]; mode: "replace" | "add" | "remove" }
  | { type: "open_detail"; itemId: string }
  | { type: "close_detail" }
  | { type: "plan_route"; itemId: string; travelMode?: PAppTravelMode }
  | { type: "open_compare"; itemIds?: string[] }
  | {
      type: "navigate_route";
      screen: "home" | "detail" | "route" | "reader" | "compare";
      itemId?: string;
      travelMode?: PAppTravelMode;
      itemIds?: string[];
      url?: string;
      title?: string;
    }
  | { type: "go_back" }
  | { type: "go_forward" }
  | { type: "upsert_items"; items: PAppUpsertItem[] }
  | { type: "remove_items"; itemIds: string[] }
  | {
      type: "update_banner";
      headline?: string;
      takeaway?: string;
      assistantActionSummary?: string;
    };

const VALID_VIEW_MODES = new Set(["cards", "map", "shortlist"]);
const VALID_SHORTLIST_MODES = new Set(["replace", "add", "remove"]);
const VALID_TRAVEL_MODES = new Set(["driving", "cycling", "walking"]);
const VALID_ROUTE_SCREENS = new Set(["home", "detail", "route", "reader", "compare"]);

const isStr = (v: unknown, max = 160): v is string =>
  typeof v === "string" && v.length <= max;
const isNonEmptyStr = (v: unknown, max = 160): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max;
const parseIdList = (v: unknown): string[] | null => {
  if (!Array.isArray(v) || v.length > 12) return null;
  const out: string[] = [];
  for (const x of v) {
    if (!isNonEmptyStr(x, 48)) return null;
    out.push(x.trim());
  }
  return out;
};

export function parsePAppActions(raw: unknown): PAppAction[] {
  if (!Array.isArray(raw)) return [];
  const out: PAppAction[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    switch (r.type) {
      case "set_sort":
        if (isNonEmptyStr(r.sortBy, 32)) {
          out.push({ type: "set_sort", sortBy: r.sortBy.trim() });
        }
        break;
      case "set_view_mode":
        if (typeof r.viewMode === "string" && VALID_VIEW_MODES.has(r.viewMode)) {
          out.push({ type: "set_view_mode", viewMode: r.viewMode as PAppViewMode });
        }
        break;
      case "update_shortlist": {
        const ids = parseIdList(r.itemIds);
        if (ids && typeof r.mode === "string" && VALID_SHORTLIST_MODES.has(r.mode)) {
          out.push({
            type: "update_shortlist",
            itemIds: ids,
            mode: r.mode as "replace" | "add" | "remove",
          });
        }
        break;
      }
      case "open_detail":
        if (isNonEmptyStr(r.itemId, 48)) {
          out.push({ type: "open_detail", itemId: r.itemId.trim() });
        }
        break;
      case "close_detail":
        out.push({ type: "close_detail" });
        break;
      case "plan_route":
        if (isNonEmptyStr(r.itemId, 48)) {
          const tm =
            typeof r.travelMode === "string" && VALID_TRAVEL_MODES.has(r.travelMode)
              ? (r.travelMode as PAppTravelMode)
              : undefined;
          out.push({
            type: "plan_route",
            itemId: r.itemId.trim(),
            ...(tm ? { travelMode: tm } : {}),
          });
        }
        break;
      case "open_compare": {
        const ids = r.itemIds !== undefined ? parseIdList(r.itemIds) : undefined;
        out.push({
          type: "open_compare",
          ...(ids && ids.length > 0 ? { itemIds: ids } : {}),
        });
        break;
      }
      case "navigate_route": {
        if (typeof r.screen === "string" && VALID_ROUTE_SCREENS.has(r.screen)) {
          const tm =
            typeof r.travelMode === "string" && VALID_TRAVEL_MODES.has(r.travelMode)
              ? (r.travelMode as PAppTravelMode)
              : undefined;
          const ids = r.itemIds !== undefined ? parseIdList(r.itemIds) : undefined;
          const safeUrl = isSafeHttpUrl(r.url) ? r.url.trim() : undefined;
          out.push({
            type: "navigate_route",
            screen: r.screen as "home" | "detail" | "route" | "reader" | "compare",
            ...(isNonEmptyStr(r.itemId, 48) ? { itemId: r.itemId.trim() } : {}),
            ...(tm ? { travelMode: tm } : {}),
            ...(ids && ids.length > 0 ? { itemIds: ids } : {}),
            ...(safeUrl ? { url: safeUrl } : {}),
            ...(isNonEmptyStr(r.title, 60) ? { title: r.title.trim() } : {}),
          });
        }
        break;
      }
      case "go_back":
        out.push({ type: "go_back" });
        break;
      case "go_forward":
        out.push({ type: "go_forward" });
        break;
      case "upsert_items": {
        if (!Array.isArray(r.items) || r.items.length === 0 || r.items.length > 6) break;
        const parsedItems: PAppUpsertItem[] = [];
        for (const it of r.items) {
          if (!it || typeof it !== "object" || Array.isArray(it)) continue;
          const rec = it as Record<string, unknown>;
          if (!isNonEmptyStr(rec.id, 48) || !isNonEmptyStr(rec.title, 48) || !isNonEmptyStr(rec.category, 24) || !isNonEmptyStr(rec.summary, 160)) {
            continue;
          }
          parsedItems.push({
            id: rec.id.trim(),
            title: rec.title.trim(),
            category: rec.category.trim(),
            summary: rec.summary.trim(),
            ...(isStr(rec.placeQuery, 64) ? { placeQuery: rec.placeQuery } : {}),
            ...(isStr(rec.addressHint, 80) ? { addressHint: rec.addressHint } : {}),
            ...(typeof rec.environment === "string"
              ? { environment: normalizeEnvironment(rec.environment) }
              : {}),
            ...(Array.isArray(rec.tags)
              ? { tags: rec.tags.filter((x): x is string => isNonEmptyStr(x, 16)).slice(0, 4) }
              : {}),
            ...(isStr(rec.contextFit, 40) ? { contextFit: rec.contextFit } : {}),
            ...(Array.isArray(rec.highlights)
              ? {
                  highlights: rec.highlights
                    .filter((x): x is string => isNonEmptyStr(x, 140))
                    .slice(0, 5),
                }
              : {}),
            ...(isStr(rec.bestTime, 56) ? { bestTime: rec.bestTime } : {}),
            ...(isStr(rec.tips, 160) ? { tips: rec.tips } : {}),
            ...(typeof rec.lat === "number" && rec.lat >= -90 && rec.lat <= 90 ? { lat: rec.lat } : {}),
            ...(typeof rec.lng === "number" && rec.lng >= -180 && rec.lng <= 180 ? { lng: rec.lng } : {}),
            ...(typeof rec.distanceKm === "number" && rec.distanceKm >= 0 && rec.distanceKm <= 500
              ? { distanceKm: rec.distanceKm }
              : {}),
            ...(isStr(rec.directionZh, 8) ? { directionZh: rec.directionZh } : {}),
            ...(isStr(rec.directionEn, 8) ? { directionEn: rec.directionEn } : {}),
            ...(isStr(rec.proximityLabelZh, 64) ? { proximityLabelZh: rec.proximityLabelZh } : {}),
            ...(isStr(rec.proximityLabelEn, 64) ? { proximityLabelEn: rec.proximityLabelEn } : {}),
          });
        }
        if (parsedItems.length > 0) {
          out.push({ type: "upsert_items", items: parsedItems });
        }
        break;
      }
      case "remove_items": {
        const ids = parseIdList(r.itemIds);
        if (ids && ids.length > 0) {
          out.push({ type: "remove_items", itemIds: ids });
        }
        break;
      }
      case "update_banner": {
        const act: Extract<PAppAction, { type: "update_banner" }> = {
          type: "update_banner",
        };
        if (isStr(r.headline, 48)) act.headline = r.headline;
        if (isStr(r.takeaway, 220)) act.takeaway = r.takeaway;
        if (isStr(r.assistantActionSummary, 120)) {
          act.assistantActionSummary = r.assistantActionSummary;
        }
        out.push(act);
        break;
      }
    }
    if (out.length >= 10) break;
  }
  return out;
}

const VIEW_LABEL_ZH: Record<PAppViewMode, string> = {
  cards: "精选卡片",
  map: "地图联动",
  shortlist: "已选候选",
};

export function applyPAppActions(
  research: CrossAppPrefetchedData,
  currentState: PAppInteractionState | undefined,
  actions: readonly PAppAction[],
  opts: { lang?: "en" | "zh"; nowIso?: string } = {},
): {
  research: CrossAppPrefetchedData;
  state: PAppInteractionState;
  summary: string;
} {
  const lang = opts.lang ?? "zh";
  const nextResearch: CrossAppPrefetchedData = structuredClone(research);
  const nextState: PAppInteractionState = defaultPAppInteractionState({
    ...nextResearch,
    interactionState: currentState ?? nextResearch.interactionState,
  });
  const rootTitle =
    nextResearch.headline ||
    nextResearch.anchor?.displayName ||
    nextResearch.weather?.city ||
    (lang === "zh" ? "精选推荐" : "Overview");
  let routeHistory = nextState.routeHistory
    ? normalizePAppRouteHistory(nextState.routeHistory, rootTitle)
    : createPAppRouteHistory(rootTitle);

  const syncLegacyFieldsFromRoute = () => {
    const cur = currentPAppRoute(routeHistory);
    if (cur.kind === "detail" && cur.itemId) {
      nextState.activeDetailItemId = cur.itemId;
    } else if (cur.kind === "home") {
      nextState.activeDetailItemId = null;
    }
    if (cur.kind === "route" && cur.itemId) {
      nextState.activeRoute = {
        itemId: cur.itemId,
        mode: cur.travelMode ?? nextState.activeRoute?.mode ?? "driving",
      };
    }
  };

  const parts: string[] = [];
  let explicitSummary: string | undefined;

  for (const action of actions) {
    switch (action.type) {
      case "set_sort": {
        nextState.sortBy = cleanSafeStr(action.sortBy, 32) || "recommended";
        parts.push(
          nextState.sortBy === "distance"
            ? lang === "zh"
              ? "按距离由近到远排序"
              : "Sorted by distance"
            : lang === "zh"
              ? "按综合推荐排序"
              : `Sorted by ${nextState.sortBy}`,
        );
        break;
      }
      case "set_view_mode": {
        nextState.viewMode = action.viewMode;
        parts.push(
          lang === "zh"
            ? `切换至${VIEW_LABEL_ZH[action.viewMode]}`
            : `Switched to ${action.viewMode} view`,
        );
        break;
      }
      case "update_shortlist": {
        const validIds = new Set(nextResearch.recommendations.map((r) => r.id));
        const filteredIds = action.itemIds.filter((id) => validIds.has(id));
        if (action.mode === "replace") {
          nextState.shortlistedIds = Array.from(new Set(filteredIds));
          parts.push(
            lang === "zh"
              ? `已勾选 ${nextState.shortlistedIds.length} 项候选`
              : `Shortlisted ${nextState.shortlistedIds.length} items`,
          );
        } else if (action.mode === "add") {
          const merged = new Set(nextState.shortlistedIds);
          let added = 0;
          for (const id of filteredIds) {
            if (!merged.has(id)) {
              merged.add(id);
              added += 1;
            }
          }
          nextState.shortlistedIds = Array.from(merged);
          parts.push(
            lang === "zh"
              ? `加入 ${added || filteredIds.length} 项候选`
              : `Added ${added || filteredIds.length} to shortlist`,
          );
        } else if (action.mode === "remove") {
          const drop = new Set(action.itemIds);
          nextState.shortlistedIds = nextState.shortlistedIds.filter((id) => !drop.has(id));
          parts.push(
            lang === "zh"
              ? `移出 ${action.itemIds.length} 项候选`
              : `Removed ${action.itemIds.length} from shortlist`,
          );
        }
        break;
      }
      case "open_detail": {
        const match = nextResearch.recommendations.find((r) => r.id === action.itemId);
        if (match) {
          const title = match.title || match.name;
          nextState.activeDetailItemId = match.id;
          routeHistory = pushPAppRoute(routeHistory, {
            kind: "detail",
            itemId: match.id,
            title,
          });
          parts.push(
            lang === "zh"
              ? `打开「${title}」详情界面`
              : `Opened "${title}" detail screen`,
          );
        }
        break;
      }
      case "close_detail": {
        nextState.activeDetailItemId = null;
        if (currentPAppRoute(routeHistory).kind === "detail") {
          const back = goBackPAppRoute(routeHistory);
          routeHistory = back.changed
            ? back.history
            : jumpToPAppBreadcrumb(routeHistory, 0).history;
        }
        parts.push(lang === "zh" ? "返回上一界面" : "Closed detail screen");
        break;
      }
      case "plan_route": {
        const match = nextResearch.recommendations.find((r) => r.id === action.itemId);
        if (match) {
          const mode: PAppTravelMode = action.travelMode ?? "driving";
          const title = match.title || match.name;
          nextState.activeRoute = { itemId: match.id, mode };
          if (typeof match.lat === "number" && typeof match.lng === "number") {
            nextState.viewMode = "map";
          }
          routeHistory = pushPAppRoute(routeHistory, {
            kind: "route",
            itemId: match.id,
            travelMode: mode,
            title: lang === "zh" ? `路线规划 · ${title}` : `Route · ${title}`,
          });
          const modeZh = mode === "walking" ? "步行" : mode === "cycling" ? "骑行" : "驾车";
          parts.push(
            lang === "zh"
              ? `规划去「${title}」的${modeZh}路线`
              : `Planned ${mode} route to "${title}"`,
          );
        }
        break;
      }
      case "open_compare": {
        const validIds = new Set(nextResearch.recommendations.map((r) => r.id));
        const requested = (action.itemIds ?? []).filter((id) => validIds.has(id));
        const shortlisted = nextState.shortlistedIds.filter((id) => validIds.has(id));
        const ids =
          requested.length >= 2
            ? requested
            : shortlisted.length >= 2
              ? shortlisted
              : nextResearch.recommendations.slice(0, 4).map((r) => r.id);
        if (ids.length >= 2) {
          routeHistory = pushPAppRoute(routeHistory, {
            kind: "compare",
            itemIds: ids,
            title:
              lang === "zh"
                ? `方案对比 (${ids.length})`
                : `Compare (${ids.length})`,
          });
          parts.push(
            lang === "zh"
              ? `打开 ${ids.length} 项方案对比页`
              : `Opened comparison screen (${ids.length} items)`,
          );
        }
        break;
      }
      case "navigate_route": {
        if (action.screen === "home") {
          routeHistory = jumpToPAppBreadcrumb(routeHistory, 0).history;
          nextState.activeDetailItemId = null;
          parts.push(lang === "zh" ? "返回列表首页" : "Returned to overview screen");
        } else if (action.screen === "detail" && action.itemId) {
          const match = nextResearch.recommendations.find((r) => r.id === action.itemId);
          if (match) {
            const title = action.title || match.title || match.name;
            nextState.activeDetailItemId = match.id;
            routeHistory = pushPAppRoute(routeHistory, {
              kind: "detail",
              itemId: match.id,
              title,
            });
            parts.push(
              lang === "zh"
                ? `跳转到「${title}」详情页`
                : `Navigated to "${title}" detail`,
            );
          }
        } else if (action.screen === "route" && action.itemId) {
          const match = nextResearch.recommendations.find((r) => r.id === action.itemId);
          if (match) {
            const mode: PAppTravelMode = action.travelMode ?? "driving";
            const title = action.title || match.title || match.name;
            nextState.activeRoute = { itemId: match.id, mode };
            routeHistory = pushPAppRoute(routeHistory, {
              kind: "route",
              itemId: match.id,
              travelMode: mode,
              title: lang === "zh" ? `路线规划 · ${title}` : `Route · ${title}`,
            });
            parts.push(
              lang === "zh"
                ? `跳转到「${title}」路线页`
                : `Navigated to "${title}" route`,
            );
          }
        } else if (action.screen === "compare") {
          const validIds = new Set(nextResearch.recommendations.map((r) => r.id));
          const requested = (action.itemIds ?? []).filter((id) => validIds.has(id));
          const shortlisted = nextState.shortlistedIds.filter((id) => validIds.has(id));
          const ids =
            requested.length >= 2
              ? requested
              : shortlisted.length >= 2
                ? shortlisted
                : nextResearch.recommendations.slice(0, 4).map((r) => r.id);
          if (ids.length >= 2) {
            routeHistory = pushPAppRoute(routeHistory, {
              kind: "compare",
              itemIds: ids,
              title:
                action.title ||
                (lang === "zh"
                  ? `方案对比 (${ids.length})`
                  : `Compare (${ids.length})`),
            });
            parts.push(
              lang === "zh"
                ? `跳转到 ${ids.length} 项对比页`
                : `Navigated to compare screen (${ids.length})`,
            );
          }
        } else if (action.screen === "reader" && action.url && isSafeHttpUrl(action.url)) {
          const title =
            action.title || (lang === "zh" ? "攻略正文" : "Source Guide");
          routeHistory = pushPAppRoute(routeHistory, {
            kind: "reader",
            url: action.url,
            ...(action.itemId ? { itemId: action.itemId } : {}),
            title,
          });
          parts.push(
            lang === "zh"
              ? `打开「${title}」阅读页`
              : `Opened "${title}" reader`,
          );
        }
        break;
      }
      case "go_back": {
        const res = goBackPAppRoute(routeHistory);
        routeHistory = res.history;
        syncLegacyFieldsFromRoute();
        if (res.changed) {
          parts.push(
            lang === "zh"
              ? `返回上一界面「${res.entry.title}」`
              : `Went back to "${res.entry.title}"`,
          );
        }
        break;
      }
      case "go_forward": {
        const res = goForwardPAppRoute(routeHistory);
        routeHistory = res.history;
        syncLegacyFieldsFromRoute();
        if (res.changed) {
          parts.push(
            lang === "zh"
              ? `前进到「${res.entry.title}」`
              : `Went forward to "${res.entry.title}"`,
          );
        }
        break;
      }
      case "upsert_items": {
        let upserted = 0;
        for (const incoming of action.items) {
          const sanitized = sanitizeCuratedPAppItem(
            {
              id: incoming.id,
              title: incoming.title,
              name: incoming.title,
              placeQuery: incoming.placeQuery,
              addressHint: incoming.addressHint,
              category: incoming.category,
              environment: incoming.environment,
              summary: incoming.summary,
              highlights: incoming.summary,
              tags: incoming.tags,
              contextFit: incoming.contextFit,
              detailHighlights: incoming.highlights,
              bestTime: incoming.bestTime,
              tips: incoming.tips,
              lat: incoming.lat,
              lng: incoming.lng,
              distanceKm: incoming.distanceKm,
              directionZh: incoming.directionZh,
              directionEn: incoming.directionEn,
              proximityLabelZh: incoming.proximityLabelZh,
              proximityLabelEn: incoming.proximityLabelEn,
              sources: incoming.sources,
            },
            nextResearch.recommendations.length,
            lang,
          );
          const idx = nextResearch.recommendations.findIndex((r) => r.id === sanitized.id);
          if (idx >= 0) {
            nextResearch.recommendations[idx] = {
              ...nextResearch.recommendations[idx],
              ...sanitized,
            };
          } else {
            nextResearch.recommendations.push(sanitized);
          }
          upserted += 1;
        }
        parts.push(
          lang === "zh" ? `更新/补充 ${upserted} 项推荐` : `Updated ${upserted} picks`,
        );
        break;
      }
      case "remove_items": {
        const drop = new Set(action.itemIds);
        const before = nextResearch.recommendations.length;
        nextResearch.recommendations = nextResearch.recommendations.filter(
          (r) => !drop.has(r.id),
        );
        nextState.shortlistedIds = nextState.shortlistedIds.filter((id) => !drop.has(id));
        if (nextState.activeDetailItemId && drop.has(nextState.activeDetailItemId)) {
          nextState.activeDetailItemId = null;
        }
        if (nextState.activeRoute && drop.has(nextState.activeRoute.itemId)) {
          nextState.activeRoute = null;
        }
        routeHistory = reconcilePAppRouteHistory(
          routeHistory,
          new Set(nextResearch.recommendations.map((r) => r.id)),
        );
        const removed = before - nextResearch.recommendations.length;
        if (removed > 0) {
          parts.push(lang === "zh" ? `移除 ${removed} 项` : `Removed ${removed} items`);
        }
        break;
      }
      case "update_banner": {
        if (action.headline) {
          nextResearch.headline = cleanSafeStr(stripPAppSpamNoise(action.headline), 44);
        }
        if (action.takeaway) {
          const cleanTakeaway = sanitizeCardMicroCopy(
            action.takeaway,
            "",
            MAX_TAKEAWAY_ZH_CHARS,
            MAX_TAKEAWAY_EN_CHARS,
          );
          if (cleanTakeaway) {
            if (lang === "zh") nextResearch.takeawayZh = cleanTakeaway;
            else nextResearch.takeawayEn = cleanTakeaway;
          }
        }
        if (action.assistantActionSummary) {
          explicitSummary = cleanSafeStr(action.assistantActionSummary, 100);
        }
        break;
      }
    }
  }

  const fallbackSummary =
    parts.length > 0
      ? lang === "zh"
        ? `PA 已为你${parts.join("，")}`
        : `PA updated: ${parts.join("; ")}`
      : lang === "zh"
        ? "PA 已更新当前轻应用"
        : "PA updated this PApp";

  const summary = explicitSummary || fallbackSummary;
  nextState.routeHistory = routeHistory;
  nextState.lastPaActionSummary = summary;
  nextState.lastPaActionAt = opts.nowIso ?? new Date().toISOString();
  nextResearch.interactionState = nextState;

  return { research: nextResearch, state: nextState, summary };
}
