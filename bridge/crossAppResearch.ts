import type { Command } from "../src/protocol.ts";
import type {
  PlaceSearchItem,
  PublicServicePlugin,
  SearchResultItem,
  WeatherDaySummary,
  WeatherForecastResult,
} from "../src/servicePluginTypes.ts";
import type {
  CrossAppPrefetchedData,
  ResearchAnchor,
  ResearchGuideItem,
  ResearchProgressUpdate,
  ResearchSourceAttribution,
  ResearchVenueRecommendation,
} from "../src/crossAppResearchTypes.ts";
import type { Row, Spec } from "../src/studio.ts";
import { invokeServicePlugin, listServicePlugins } from "./servicePlugins.ts";
import {
  cleanPlaceQuery,
  expandPlaceCandidates,
} from "./pluginDrivers/travelDrivers.ts";
import {
  decomposeSearchQueries,
  sanitizeSearchQuery,
} from "./pluginDrivers/searchDrivers.ts";
import { isOfflinePluginsMode } from "./pluginDrivers/httpSafe.ts";

export type PlannedPluginCall = {
  pluginId: string;
  method: string;
  args: Record<string, unknown>;
  role: "weather" | "guides" | "web" | "anchor_map" | "shopping" | "fx" | "knowledge";
};

export type CrossAppResearchPlan = {
  shouldRun: boolean;
  isMultiApp: boolean;
  isRecommendationOrSynthesis: boolean;
  anchorQuery?: string;
  broadCity?: string;
  temporalTarget: "today" | "tomorrow" | "weekend" | "holiday" | "general";
  targetDateLabelZh?: string;
  targetDateLabelEn?: string;
  calls: PlannedPluginCall[];
};

export type CrossAppResearchResult = {
  plan: CrossAppResearchPlan;
  prefetched: CrossAppPrefetchedData;
  dossierText: string;
  executedQueries: string[];
};

const CN_CITIES = [
  "北京", "上海", "广州", "深圳", "杭州", "南京", "成都", "苏州", "武汉", "西安",
  "重庆", "天津", "长沙", "青岛", "厦门", "宁波", "无锡", "合肥", "福州", "郑州",
  "济南", "大连", "沈阳", "哈尔滨", "长春", "昆明", "贵阳", "南宁", "海口", "三亚",
  "珠海", "佛山", "东莞", "温州", "嘉兴", "绍兴", "金华", "台州", "香港", "澳门", "台北",
];

const LOCAL_ONLY_COMMAND_RE =
  /^(?:新建|添加|完成|勾选|删除|把第|修改|改为|改名|重命名|打开|切换|排序|筛选|清空|撤销|确认|取消|安排|预约|把.+改到|create\s+list|add\s+to\s+list|mark\s+done|sort\s+by|filter\s+by|switch\s+to|rename)\b/i;

const WEATHER_CUE_RE =
  /天气|气温|温度|下雨|降雪|降雨|预报|穿衣|冷不冷|热不热|weather|forecast|temperature|rain|snow|umbrella/i;

const SOCIAL_GUIDE_CUE_RE =
  /小红书|知乎|攻略|探店|打卡|推荐|好玩|可以玩|活动|市集|逛街|测评|避坑|种草|去哪|玩什么|美食|餐厅|咖啡|xiaohongshu|rednote|zhihu|guide|recommend|things to do|activities|events?|reviews?|spots/i;

const WEB_INFO_CUE_RE =
  /搜一下|搜一搜|搜索|查一下|查一查|查查|查询|最新|新闻|资讯|动态|活动|演出|展览|怎么玩|有什么|search|look up|find|news|events?|latest/i;

const LOCAL_SPATIAL_CUE_RE =
  /附近|周边|一带|这边|周围|哪里|去哪|打卡|活动|好玩|可以玩|市集|景点|公园|商圈|商场|餐厅|咖啡|路线|怎么走|导航|地图|距离|多远|校区|大学|站|寺|湖|nearby|around|near|places|spots|visit|map|route|distance|campus/i;

const SHOPPING_CUE_RE =
  /买什么|选购|比价|好价|性价比|商品|耳机|键盘|手机|电脑|笔记本|相机|背包|充电器|京东|淘宝|亚马逊|shopping|compare prices|best\s+(?:headphones|keyboard|laptop|phone)|buy/i;

const FX_CUE_RE =
  /汇率|换算|兑换|美元|日元|欧元|港币|英镑|\b(?:usd|cny|jpy|eur|gbp|hkd)\b|exchange rate/i;

const RESEARCH_KNOWLEDGE_CUE_RE =
  /\b(?:arxiv|paper|papers|wikipedia|wiki|github|hacker news|reddit)\b|论文|学术|维基百科|开源项目/i;

const RECOMMENDATION_OR_SYNTHESIS_RE =
  /推荐|如何|怎么样|攻略|对比|比较|规划|方案|汇总|总结|整理|安排|有什么.*(?:玩|活动|吃|逛|看)|recommend|suggest|compare|plan|itinerary|how is|what to do|things to do/i;

/**
 * Returns true when a prompt asks for multi-intent synthesis, recommendations,
 * comparisons, or planning — and therefore MUST NOT be hijacked into a bare
 * single-plugin `discover(view=web)` search input shell.
 */
export function isCompoundOrRecommendationIntent(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  const domainHits = [
    WEATHER_CUE_RE.test(clean),
    SOCIAL_GUIDE_CUE_RE.test(clean),
    LOCAL_SPATIAL_CUE_RE.test(clean) && /活动|玩|逛|吃|打卡|推荐|攻略|events?|things to do|places/i.test(clean),
    SHOPPING_CUE_RE.test(clean),
    FX_CUE_RE.test(clean),
    RESEARCH_KNOWLEDGE_CUE_RE.test(clean),
  ].filter(Boolean).length;

  if (domainHits >= 2) return true;
  if (RECOMMENDATION_OR_SYNTHESIS_RE.test(clean) && (SOCIAL_GUIDE_CUE_RE.test(clean) || WEATHER_CUE_RE.test(clean))) {
    return true;
  }
  // Multi-sentence compound prompts with question + follow-up action
  const sentenceParts = clean.split(/[？?！!。]+/).filter((s) => s.trim().length >= 3);
  if (sentenceParts.length >= 2 && (WEATHER_CUE_RE.test(clean) || SOCIAL_GUIDE_CUE_RE.test(clean) || WEB_INFO_CUE_RE.test(clean))) {
    return true;
  }
  return false;
}

/**
 * Extracts a fine-grained anchor location (campus / landmark / district / city)
 * and broader parent city from natural Chinese or English prompts.
 */
export function extractAnchorLocation(text: string): {
  anchorQuery?: string;
  broadCity?: string;
} {
  const clean = text.trim();

  // 1. Match Chinese "<City><specific landmark/campus/district>" patterns first
  for (const city of CN_CITIES) {
    const escaped = city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const compoundRe = new RegExp(
      `(${escaped}市?\\s*[\\u4e00-\\u9fffA-Za-z0-9]{2,14}?(?:校区|大学|学院|公园|广场|中心|银泰|万象城|嘉里|来福士|天目里|寺|塔|湖|山|景区|古镇|博物|美术馆|体育|火车站|高铁站|机场|地铁站|步行街|商圈|老街|直街|区|县|镇))`,
    );
    const m = clean.match(compoundRe);
    if (m) {
      const anchor = cleanPlaceQuery(m[1]);
      if (anchor) return { anchorQuery: anchor, broadCity: city };
    }
  }

  // 2. Standalone well-known Chinese landmark/campus without city prefix
  const standaloneCn = clean.match(
    /((?:浙大|浙江大学|北大|北京大学|清华|清华大学|复旦|复旦大学|上交|上海交通大学|同济|南大|中大|武大|川大|西湖|天目里|静安寺|陆家嘴|外滩|三里屯|国贸|五道口|中关村|春熙路|太古里|解放碑|夫子庙|新街口|深圳湾|南山科技园)[\u4e00-\u9fff]{0,6}(?:校区|公园|广场|中心|商圈|站)?)/,
  );
  if (standaloneCn) {
    const anchor = cleanPlaceQuery(standaloneCn[1]);
    const broadCity = CN_CITIES.find((c) => clean.includes(c));
    return {
      anchorQuery: broadCity && !anchor.includes(broadCity) ? `${broadCity}${anchor}` : anchor,
      broadCity,
    };
  }

  // 3. Plain Chinese city mention
  for (const city of CN_CITIES) {
    if (clean.includes(city)) {
      return { anchorQuery: city, broadCity: city };
    }
  }

  // 4. English "in/near/around/at <Place>" patterns
  const enMatch = clean.match(
    /\b(?:in|near|around|at|for)\s+([A-Z][a-zA-Z0-9'-]+(?:\s+[A-Z][a-zA-Z0-9'-]+){0,4})/,
  );
  if (enMatch) {
    const place = cleanPlaceQuery(enMatch[1]);
    if (place.length >= 2) {
      const words = place.split(/\s+/);
      return { anchorQuery: place, broadCity: words[0] };
    }
  }

  return {};
}

function detectTemporalTarget(text: string): {
  temporalTarget: CrossAppResearchPlan["temporalTarget"];
  targetDateLabelZh?: string;
  targetDateLabelEn?: string;
} {
  if (/明天|明日|tomorrow/i.test(text)) {
    return { temporalTarget: "tomorrow", targetDateLabelZh: "明天", targetDateLabelEn: "Tomorrow" };
  }
  if (/今天|今日|today/i.test(text)) {
    return { temporalTarget: "today", targetDateLabelZh: "今天", targetDateLabelEn: "Today" };
  }
  if (/周末|双休|weekend/i.test(text)) {
    return { temporalTarget: "weekend", targetDateLabelZh: "本周末", targetDateLabelEn: "This weekend" };
  }
  if (/圣诞|平安夜|christmas/i.test(text)) {
    return { temporalTarget: "holiday", targetDateLabelZh: "圣诞季", targetDateLabelEn: "Christmas season" };
  }
  if (/跨年|元旦|new year/i.test(text)) {
    return { temporalTarget: "holiday", targetDateLabelZh: "跨年元旦", targetDateLabelEn: "New Year" };
  }
  return { temporalTarget: "general" };
}

function extractActivityFocusTerms(text: string, broadCity?: string): string {
  // Remove weather sub-clauses before extracting guide/activity focus terms
  const withoutWeather = text
    .replace(/[^？?！!。；;]*?(?:天气|气温|下雨|预报)[^？?！!。；;]*[？?！!。；;]?/g, " ")
    .replace(/小红书|知乎/g, " ");
  const sanitized = sanitizeSearchQuery(withoutWeather || text);
  const terms: string[] = [];
  const push = (t: string) => {
    const v = t.trim();
    if (v && !terms.includes(v)) terms.push(v);
  };

  if (broadCity) push(broadCity);

  // Pull high-signal event/holiday/activity words explicitly if present
  const highSignal = (withoutWeather || text).match(
    /圣诞节?|平安夜|跨年|元旦|市集|集市|活动|展览|演出|音乐会|灯展|滑雪|温泉|赏花|探店|美食|咖啡|夜市|酒吧|游乐园|打卡|周末|约会|亲子|christmas|market|events?|festival|exhibition|cafe|coffee|food|nightlife|weekend/gi,
  );
  if (highSignal) {
    for (const h of highSignal) {
      const norm = h === "圣诞节" ? "圣诞" : h;
      if (terms.length < 5) push(norm);
    }
  }

  // Add remaining short tokens from sanitized clause
  for (const rawTok of sanitized.split(/\s+/)) {
    if (terms.length >= 5) break;
    const tok = rawTok.replace(/(?:附近|周边|前后|左右)$/g, "").trim();
    if (tok.length < 2) continue;
    if (/^(?:附近|周边|明天|今天|后天|今年|20\d{2}年?)$/.test(tok)) continue;
    if (terms.some((existing) => existing === tok || tok.startsWith(existing) || existing.startsWith(tok))) {
      continue;
    }
    if (broadCity && tok.includes(broadCity) && tok.length > broadCity.length + 2) continue;
    push(tok);
  }

  if (terms.length <= 1 && broadCity) {
    push("活动");
    push("攻略");
  }
  return terms.slice(0, 5).join(" ").trim() || sanitizeSearchQuery(text).slice(0, 60);
}

/**
 * Stage 1 — Multi-App Intent Decomposition.
 * Inspects prompt + enabled Service Market plugins and plans all relevant concurrent Hop-1 calls.
 */
export function planCrossAppResearch(
  cmd: Pick<Command, "text" | "today" | "lang" | "app">,
  enabledPlugins: readonly PublicServicePlugin[],
): CrossAppResearchPlan {
  const text = cmd.text.trim();
  const emptyPlan: CrossAppResearchPlan = {
    shouldRun: false,
    isMultiApp: false,
    isRecommendationOrSynthesis: false,
    temporalTarget: "general",
    calls: [],
  };
  if (!text || cmd.app || LOCAL_ONLY_COMMAND_RE.test(text)) {
    return emptyPlan;
  }

  const enabledMap = new Map<string, PublicServicePlugin>();
  for (const p of enabledPlugins) {
    if (p.enabled && p.platformSupported) enabledMap.set(p.id, p);
  }
  if (enabledMap.size === 0) return emptyPlan;

  const { anchorQuery, broadCity } = extractAnchorLocation(text);
  const { temporalTarget, targetDateLabelZh, targetDateLabelEn } = detectTemporalTarget(text);
  const isRec = isCompoundOrRecommendationIntent(text);

  const wantsWeather =
    WEATHER_CUE_RE.test(text) ||
    Boolean(anchorQuery && SOCIAL_GUIDE_CUE_RE.test(text) && /明天|今天|周末|户外|游玩|活动|christmas|weekend|outdoor/i.test(text));
  const wantsSocial = SOCIAL_GUIDE_CUE_RE.test(text);
  const wantsWeb =
    WEB_INFO_CUE_RE.test(text) ||
    (isRec && !SHOPPING_CUE_RE.test(text) && !RESEARCH_KNOWLEDGE_CUE_RE.test(text));
  const wantsMaps =
    Boolean(anchorQuery) &&
    (LOCAL_SPATIAL_CUE_RE.test(text) || wantsSocial);
  const wantsShopping = SHOPPING_CUE_RE.test(text);
  const wantsFx = FX_CUE_RE.test(text);
  const wantsArxiv = /\barxiv\b|论文|学术/i.test(text);
  const wantsWiki = /\bwiki(?:pedia)?\b|维基百科/i.test(text);

  const calls: PlannedPluginCall[] = [];
  const activityQuery = extractActivityFocusTerms(text, broadCity);

  // 1. Weather plugin
  if (wantsWeather && enabledMap.has("weather") && anchorQuery) {
    calls.push({
      pluginId: "weather",
      method: "forecast",
      args: { city: anchorQuery },
      role: "weather",
    });
  }

  // 2. Social guides (Xiaohongshu / Zhihu / lifestyle)
  if (wantsSocial && enabledMap.has("social-guides")) {
    const platform = /小红书|xiaohongshu|rednote/i.test(text)
      ? "xiaohongshu"
      : /知乎|zhihu/i.test(text)
        ? "zhihu"
        : "all";
    calls.push({
      pluginId: "social-guides",
      method: "search",
      args: {
        query: activityQuery,
        platform,
        limit: 8,
        enrichTopResults: true,
      },
      role: "guides",
    });
  }

  // 3. Web search (complementary activity/event search or fallback when social-guides disabled)
  if (
    enabledMap.has("web-search") &&
    ((wantsWeb && !wantsSocial) ||
      (wantsSocial && !enabledMap.has("social-guides")) ||
      (wantsSocial && isRec && Boolean(broadCity)))
  ) {
    const webQuery =
      wantsSocial && broadCity
        ? `${activityQuery} 推荐 地点`.replace(/\s+/g, " ").trim()
        : decomposeSearchQueries(text, 1)[0] || activityQuery;
    calls.push({
      pluginId: "web-search",
      method: "search",
      args: {
        query: webQuery,
        limit: 6,
        enrichTopResults: true,
      },
      role: "web",
    });
  }

  // 4. Maps anchor lookup
  if (wantsMaps && anchorQuery && enabledMap.has("maps-routing")) {
    const expanded = expandPlaceCandidates(anchorQuery);
    calls.push({
      pluginId: "maps-routing",
      method: "search_places",
      args: {
        query: expanded.specific[0] || anchorQuery,
        limit: 4,
      },
      role: "anchor_map",
    });
  }

  // 5. Shopping compare (if requested alongside reviews/guides/FX)
  if (wantsShopping && enabledMap.has("shopping-compare")) {
    calls.push({
      pluginId: "shopping-compare",
      method: "search_products",
      args: {
        query: sanitizeSearchQuery(text).split(/\s+/).slice(0, 5).join(" "),
        limit: 6,
      },
      role: "shopping",
    });
  }

  // 6. Exchange rates
  if (wantsFx && enabledMap.has("exchange-rates")) {
    const baseMatch = text.match(/\b(USD|CNY|EUR|JPY|HKD|GBP)\b/i);
    calls.push({
      pluginId: "exchange-rates",
      method: "rates",
      args: { base: baseMatch ? baseMatch[1].toUpperCase() : "CNY" },
      role: "fx",
    });
  }

  // 7. ArXiv / Wikipedia
  if (wantsArxiv && enabledMap.has("arxiv")) {
    calls.push({
      pluginId: "arxiv",
      method: "search",
      args: { query: sanitizeSearchQuery(text).slice(0, 80), limit: 5 },
      role: "knowledge",
    });
  }
  if (wantsWiki && enabledMap.has("wikipedia")) {
    calls.push({
      pluginId: "wikipedia",
      method: "search",
      args: { query: sanitizeSearchQuery(text).slice(0, 80), limit: 4 },
      role: "knowledge",
    });
  }

  const distinctPlugins = new Set(calls.map((c) => c.pluginId));
  const isMultiApp = distinctPlugins.size >= 2;
  const shouldRun =
    isMultiApp ||
    (isRec && calls.length >= 1) ||
    (wantsWeather && Boolean(anchorQuery) && calls.length >= 1);

  return {
    shouldRun,
    isMultiApp,
    isRecommendationOrSynthesis: isRec || isMultiApp,
    ...(anchorQuery ? { anchorQuery } : {}),
    ...(broadCity ? { broadCity } : {}),
    temporalTarget,
    ...(targetDateLabelZh ? { targetDateLabelZh } : {}),
    ...(targetDateLabelEn ? { targetDateLabelEn } : {}),
    calls,
  };
}

/**
 * Exact great-circle Haversine distance in kilometers.
 */
export function haversineDistanceKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return Number((2 * R * Math.asin(Math.min(1, Math.sqrt(h)))).toFixed(1));
}

export function cardinalDirection(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): { zh: string; en: string } {
  const dLat = to.lat - from.lat;
  const dLng = (to.lng - from.lng) * Math.cos((from.lat * Math.PI) / 180);
  const angle = ((Math.atan2(dLng, dLat) * 180) / Math.PI + 360) % 360;
  const dirs: ReadonlyArray<{ zh: string; en: string }> = [
    { zh: "北", en: "N" },
    { zh: "东北", en: "NE" },
    { zh: "东", en: "E" },
    { zh: "东南", en: "SE" },
    { zh: "南", en: "S" },
    { zh: "西南", en: "SW" },
    { zh: "西", en: "W" },
    { zh: "西北", en: "NW" },
  ];
  return dirs[Math.round(angle / 45) % 8];
}

function buildProximityLabels(
  anchorLabel: string,
  distanceKm: number,
  dir: { zh: string; en: string },
): { zh: string; en: string } {
  const transitZh =
    distanceKm <= 1.2
      ? `步行约 ${Math.max(4, Math.round(distanceKm * 13))} 分钟`
      : distanceKm <= 4.5
        ? `骑行约 ${Math.max(8, Math.round(distanceKm * 4.5))} 分钟 / 打车约 ${Math.max(6, Math.round(distanceKm * 3))} 分钟`
        : `打车或地铁约 ${Math.max(12, Math.round(distanceKm * 2.8))} 分钟`;
  const transitEn =
    distanceKm <= 1.2
      ? `~${Math.max(4, Math.round(distanceKm * 13))} min walk`
      : distanceKm <= 4.5
        ? `~${Math.max(8, Math.round(distanceKm * 4.5))} min bike / ~${Math.max(6, Math.round(distanceKm * 3))} min taxi`
        : `~${Math.max(12, Math.round(distanceKm * 2.8))} min transit/taxi`;
  return {
    zh: `距${anchorLabel} ${distanceKm} km · ${dir.zh} · ${transitZh}`,
    en: `${distanceKm} km ${dir.en} of ${anchorLabel} · ${transitEn}`,
  };
}

const VENUE_BLACKLIST_RE =
  /^(?:杭州|北京|上海|广州|深圳|南京|成都|苏州|浙江|中国|圣诞|圣诞节|平安夜|跨年|元旦|活动|攻略|推荐|打卡|市集|集市|商场|商圈|酒店|饭店|餐厅|咖啡|公园|广场|中心|景区|地图|天气|小红书|知乎|网易|搜狐|头条|本地宝|携程|大众点评|微信|微博|视频|图片|合集|大全|汇总|指南)$/;

const CN_VENUE_ENTITY_RE =
  /(?:湖滨银泰\s*in\s*77|湖滨银泰|城西银泰城?|武林银泰|杭州嘉里中心|嘉里中心|杭州来福士中心?|来福士中心|杭州万象城|万象城|天目里|杭州大厦|大悦城|远洋乐堤港|黄龙万科中心?|西湖天地|湖滨步行街|南宋御街|河坊街|小河直街|青芝坞|北山路?香格里拉(?:饭店|酒店)?|香格里拉饭店|西湖文化广场|钱江新城|杭州大剧院|西溪湿地|灵隐寺|法喜寺|白塔公园|植物园|武林广场|运河天地|良渚文化艺术中心|太古里|静安嘉里中心|新天地|环贸iapm|三里屯太古里|蓝色港湾|[\u4e00-\u9fff]{2,7}(?:银泰(?:in\d+|城)?|万达广场|恒隆广场|嘉里中心|来福士(?:中心)?|万象(?:城|汇|天地)|印象城|龙湖天街|大悦城|合生汇|乐堤港|太古(?:里|汇)|香格里拉(?:饭店|酒店)?|购物中心|商业街|步行街|文化街|老街|古街|艺术区|创意园|文创园|美术馆|博物馆|科技馆|海洋馆|艺术中心|文化广场|大剧院|音乐厅|古镇|乐园|湿地|动物园|植物园|公园|滑雪场|温泉))/g;

const BRACKETED_VENUE_RE = /【([\u4e00-\u9fffA-Za-z0-9·\s]{2,18})】/g;

const EN_VENUE_ENTITY_RE =
  /\b([A-Z][a-zA-Z0-9'-]+(?:\s+[A-Z][a-zA-Z0-9'-]+){1,3}\s+(?:Park|Square|Mall|Center|Centre|Market|Museum|Temple|Garden|Tower|Street|District|Plaza|Gallery))\b/g;

function normalizeVenueName(raw: string, anchorLabel?: string): string | null {
  let cleaned = raw
    .replace(/^(?:不妨来|不妨去|推荐来|推荐去|可以去|可以来|打卡|逛逛|来到|前往|位于|就在|就在这)/, "")
    .replace(/^[的在去到逛游这那于]/, "")
    .replace(/[的地得]$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/^福士/.test(cleaned)) cleaned = "来" + cleaned;
  if (cleaned.length < 2 || cleaned.length > 22) return null;
  if (VENUE_BLACKLIST_RE.test(cleaned)) return null;
  if (/^(?:怎么|什么|为什么|如何|哪些|这里|那里|这个|那个|大家|姐妹|家人|攻略|活动|打卡|时间|地点|费用|交通|门票|预约)/.test(cleaned)) {
    return null;
  }
  if (anchorLabel && (cleaned === anchorLabel || anchorLabel.includes(cleaned))) {
    return null;
  }
  return cleaned;
}

export type ExtractedVenueCandidate = {
  name: string;
  mentionCount: number;
  snippet: string;
  sourceTitle: string;
  sourceUrl: string;
};

/**
 * Extracts concrete candidate venues / activity spots from retrieved guide titles,
 * snippets, and deep article excerpts for Hop-2 spatial enrichment.
 */
export function extractCandidateVenuesFromGuides(
  guides: readonly ResearchGuideItem[],
  anchorLabel?: string,
  maxCandidates = 6,
): ExtractedVenueCandidate[] {
  const map = new Map<string, ExtractedVenueCandidate>();

  const record = (rawName: string, guide: ResearchGuideItem, contextText: string) => {
    const name = normalizeVenueName(rawName, anchorLabel);
    if (!name) return;
    const key = name.toLowerCase().replace(/\s+/g, "");
    const existing = map.get(key);
    if (existing) {
      existing.mentionCount += 1;
      if (contextText.length > existing.snippet.length) {
        existing.snippet = contextText;
      }
      return;
    }
    // Extract a focused sentence around the venue mention
    let excerpt = guide.snippet;
    const idx = contextText.indexOf(name);
    if (idx >= 0) {
      const start = Math.max(0, idx - 36);
      const end = Math.min(contextText.length, idx + name.length + 96);
      excerpt = contextText.slice(start, end).replace(/\s+/g, " ").trim();
    }
    map.set(key, {
      name,
      mentionCount: 1,
      snippet: excerpt.slice(0, 220),
      sourceTitle: guide.title,
      sourceUrl: guide.url,
    });
  };

  for (const guide of guides) {
    const fullText = `${guide.title}。${guide.snippet}。${guide.contentExcerpt ?? ""}`;

    for (const m of fullText.matchAll(CN_VENUE_ENTITY_RE)) {
      record(m[0], guide, fullText);
    }
    for (const m of fullText.matchAll(BRACKETED_VENUE_RE)) {
      const inner = m[1].trim();
      if (/(?:中心|银泰|广场|饭店|酒店|公园|街|路|湖|寺|里|城|馆|院|市集|乐园|湿地|天地|山|岛|港|港湾)/.test(inner)) {
        record(inner, guide, fullText);
      }
    }
    for (const m of fullText.matchAll(EN_VENUE_ENTITY_RE)) {
      record(m[1], guide, fullText);
    }
  }

  return Array.from(map.values())
    .sort((a, b) => b.mentionCount - a.mentionCount || b.name.length - a.name.length)
    .slice(0, maxCandidates);
}

function classifyVenueIndoorOutdoor(
  name: string,
  highlights: string,
): { kind: "indoor" | "outdoor" | "mixed"; categoryZh: string; categoryEn: string } {
  const hay = `${name} ${highlights}`;
  if (/银泰|嘉里中心|来福士|万象城|大厦|大悦城|乐堤港|购物中心|饭店|酒店|美术馆|博物馆|艺术中心|大剧院|书店|咖啡|mall|museum|gallery|hotel|cafe/i.test(hay)) {
    return { kind: "indoor", categoryZh: "室内商圈 / 展演", categoryEn: "Indoor Mall / Venue" };
  }
  if (/西湖|公园|湿地|植物园|灵隐|步行街|老街|直街|白塔|青芝坞|湖滨|park|lake|garden|street|temple/i.test(hay)) {
    return { kind: "outdoor", categoryZh: "户外打卡 / 漫步", categoryEn: "Outdoor Walk / Landmark" };
  }
  return { kind: "mixed", categoryZh: "综合活动 / 市集", categoryEn: "Mixed Market / Activity" };
}

function weatherFitForVenue(
  kind: "indoor" | "outdoor" | "mixed",
  targetDay?: WeatherDaySummary,
): { zh: string; en: string } {
  if (!targetDay) {
    return kind === "indoor"
      ? { zh: "室内舒适", en: "Indoor comfort" }
      : kind === "outdoor"
        ? { zh: "户外漫步", en: "Outdoor spot" }
        : { zh: "室内外皆宜", en: "Indoor & outdoor" };
  }
  const rainy = (targetDay.precipitationProb ?? 0) >= 45 || /雨|雪|雷/.test(targetDay.conditionZh ?? targetDay.condition);
  const chilly = targetDay.tempMax <= 12;
  if (kind === "indoor") {
    return rainy
      ? { zh: "室内优选 · 避雨保暖", en: "Indoor pick · rain-proof" }
      : chilly
        ? { zh: "室内温暖 · 晚间打卡佳", en: "Warm indoor · great evening pick" }
        : { zh: "室内舒适 · 逛吃便利", en: "Comfortable indoor venue" };
  }
  if (kind === "outdoor") {
    return rainy
      ? { zh: "户外场景 · 记得带伞", en: "Outdoor · bring an umbrella" }
      : chilly
        ? { zh: "户外适宜 · 注意添衣保暖", en: "Outdoor friendly · dress warmly" }
        : { zh: "天气晴好 · 极适合户外漫步", en: "Great weather for outdoor stroll" };
  }
  return rainy
    ? { zh: "半室内/可避雨 · 灵活安排", en: "Semi-indoor · rain flexible" }
    : chilly
      ? { zh: "室内外兼顾 · 傍晚添衣", en: "Mixed venue · layer up by evening" }
      : { zh: "室内外皆宜 · 体验佳", en: "Great indoor/outdoor mix" };
}

function pickTargetWeatherDay(
  weather: WeatherForecastResult | undefined,
  temporalTarget: CrossAppResearchPlan["temporalTarget"],
): WeatherDaySummary | undefined {
  if (!weather) return undefined;
  if (temporalTarget === "tomorrow") return weather.tomorrow ?? weather.daily[1] ?? weather.today ?? weather.daily[0];
  return weather.today ?? weather.daily[0];
}

function buildSynthesizedTakeaways(
  prefetched: CrossAppPrefetchedData,
  plan: CrossAppResearchPlan,
): { zh: string; en: string } {
  const partsZh: string[] = [];
  const partsEn: string[] = [];
  const targetDay = pickTargetWeatherDay(prefetched.weather, plan.temporalTarget);

  if (prefetched.weather && targetDay) {
    const dayLabelZh = plan.targetDateLabelZh || targetDay.date;
    const dayLabelEn = plan.targetDateLabelEn || targetDay.date;
    const place = prefetched.anchor?.displayName || prefetched.weather.city;
    const condZh = targetDay.conditionZh || targetDay.condition;
    const condEn = targetDay.conditionEn || targetDay.condition;
    const precipZh =
      typeof targetDay.precipitationProb === "number"
        ? `，降水概率 ${targetDay.precipitationProb}%`
        : "";
    const precipEn =
      typeof targetDay.precipitationProb === "number"
        ? `, ${targetDay.precipitationProb}% precip`
        : "";
    partsZh.push(
      `${place}${dayLabelZh}（${targetDay.date}${targetDay.weekdayZh ? ` ${targetDay.weekdayZh}` : ""}）预计${condZh}，气温 ${targetDay.tempMin}°${prefetched.weather.unit}–${targetDay.tempMax}°${prefetched.weather.unit}${precipZh}${targetDay.comfortHintZh ? `；${targetDay.comfortHintZh}` : ""}。`,
    );
    partsEn.push(
      `${place} (${dayLabelEn}, ${targetDay.date}): ${condEn}, ${targetDay.tempMin}–${targetDay.tempMax}°${prefetched.weather.unit}${precipEn}${targetDay.comfortHintEn ? `. ${targetDay.comfortHintEn}` : ""}.`,
    );
  }

  if (prefetched.recommendations.length > 0) {
    const topNames = prefetched.recommendations.slice(0, 3).map((r) => r.name);
    partsZh.push(
      `结合社区攻略与地图位置，为你筛选出 ${prefetched.recommendations.length} 个高人气去处（如${topNames.join("、")}），已关联距出发地距离与天气适配建议。`,
    );
    partsEn.push(
      `Cross-referenced community guides and map distances to curate ${prefetched.recommendations.length} top spots (including ${topNames.join(", ")}) with distance and weather-fit hints.`,
    );
  } else if (prefetched.guides.length > 0) {
    partsZh.push(`已检索并整理 ${prefetched.guides.length} 篇高相关社区攻略与资讯，点击任一条目可阅读详情或查看原文。`);
    partsEn.push(`Gathered ${prefetched.guides.length} relevant guides and articles ready for in-app reading.`);
  }

  return {
    zh: partsZh.join(" "),
    en: partsEn.join(" "),
  };
}

/**
 * Formats a compact, token-capped Cross-App Research Dossier (~1500–3500 tokens max)
 * for injection into the dynamic prompt suffix (never the static prefix!).
 */
export function formatCrossAppDossier(
  prefetched: CrossAppPrefetchedData,
  lang: "en" | "zh",
  maxChars = 6000,
): string {
  const lines: string[] = [];
  lines.push(
    lang === "zh"
      ? "=== 跨应用实时检索资料（已验证事实，请基于以下真实信息直接综合呈现结果，勿退回空白搜索框） ==="
      : "=== Verified Cross-App Research Dossier (synthesize directly from these verified facts; do NOT emit a bare web search box) ===",
  );

  if (prefetched.anchor) {
    lines.push(
      `[Anchor] ${prefetched.anchor.displayName} (lat=${prefetched.anchor.lat.toFixed(4)}, lng=${prefetched.anchor.lng.toFixed(4)})`,
    );
  }

  if (prefetched.weather) {
    const w = prefetched.weather;
    const t0 = w.today ?? w.daily[0];
    const t1 = w.tomorrow ?? w.daily[1];
    lines.push(
      `[Weather] ${w.city}: current ${w.current.temperature}°${w.unit} ${w.current.conditionZh ?? w.current.condition}`,
    );
    if (t0) {
      lines.push(
        `  Today (${t0.date} ${t0.weekdayZh ?? ""}): ${t0.tempMin}–${t0.tempMax}°${w.unit}, ${t0.conditionZh ?? t0.condition}, precip=${t0.precipitationProb ?? 0}%`,
      );
    }
    if (t1) {
      lines.push(
        `  Tomorrow (${t1.date} ${t1.weekdayZh ?? ""}): ${t1.tempMin}–${t1.tempMax}°${w.unit}, ${t1.conditionZh ?? t1.condition}, precip=${t1.precipitationProb ?? 0}%, hint=${t1.comfortHintZh ?? t1.comfortHintEn ?? ""}`,
      );
    }
  }

  if (prefetched.recommendations.length > 0) {
    lines.push("[Curated Venues & Distances]");
    for (const rec of prefetched.recommendations.slice(0, 6)) {
      const dist =
        typeof rec.distanceKm === "number"
          ? ` | ${rec.distanceKm}km ${rec.directionZh ?? rec.directionEn ?? ""}`
          : "";
      const fit = rec.weatherFitZh ? ` | ${rec.weatherFitZh}` : "";
      lines.push(
        `- ${rec.name} (${rec.category}${dist}${fit}): ${rec.highlights.slice(0, 140)}`,
      );
    }
  }

  if (prefetched.guides.length > 0) {
    lines.push("[Top Community Guides & Excerpts]");
    for (const g of prefetched.guides.slice(0, 5)) {
      const excerpt = (g.contentExcerpt || g.snippet).replace(/\s+/g, " ").slice(0, 420);
      lines.push(`- ${g.title} (${g.url}): ${excerpt}`);
    }
  }

  if (prefetched.extraNotes?.length) {
    lines.push("[Additional Plugin Facts]");
    for (const note of prefetched.extraNotes.slice(0, 4)) {
      lines.push(`- ${note.slice(0, 260)}`);
    }
  }

  const joined = lines.join("\n");
  return joined.length <= maxChars ? joined : joined.slice(0, maxChars - 1) + "…";
}

/**
 * Executes bounded Two-Hop Cross-App Research:
 *  - Stage 1: Multi-App intent decomposition
 *  - Stage 2 (Hop 1): Concurrent plugin calls (Weather + Social/Web + Maps Anchor + ...)
 *  - Stage 3 (Hop 2): Candidate venue extraction & spatial distance/weather associative enrichment
 */
export async function executeCrossAppResearch(
  cmd: Pick<Command, "text" | "today" | "lang" | "app">,
  opts: {
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
    enabledPlugins?: readonly PublicServicePlugin[];
    onProgress?: (update: ResearchProgressUpdate) => void;
    hop1TimeoutMs?: number;
    hop2TimeoutMs?: number;
  } = {},
): Promise<CrossAppResearchResult | null> {
  const env = opts.env ?? process.env;
  if (isOfflinePluginsMode(env)) return null;

  const enabledPlugins =
    opts.enabledPlugins ??
    listServicePlugins(env).plugins.filter((p) => p.enabled);

  const plan = planCrossAppResearch(cmd, enabledPlugins);
  if (!plan.shouldRun || plan.calls.length === 0) return null;

  const hop1TimeoutMs = opts.hop1TimeoutMs ?? 7500;
  const hop2TimeoutMs = opts.hop2TimeoutMs ?? 3800;
  const hop1Signal = opts.signal
    ? AbortSignal.any([opts.signal, AbortSignal.timeout(hop1TimeoutMs)])
    : AbortSignal.timeout(hop1TimeoutMs);

  const anchorLabel = plan.anchorQuery || plan.broadCity || "";
  if (plan.calls.some((c) => c.role === "weather")) {
    opts.onProgress?.({
      stage: "weather",
      label: anchorLabel
        ? `Checking weather for ${anchorLabel}…`
        : "Checking live weather forecast…",
      labelZh: anchorLabel
        ? `正在查询${anchorLabel}天气…`
        : "正在查询实时天气预报…",
      plugins: ["weather"],
    });
  }
  if (plan.calls.some((c) => c.role === "guides" || c.role === "web")) {
    opts.onProgress?.({
      stage: "guides",
      label: "Searching Xiaohongshu & local activity guides…",
      labelZh: "正在检索小红书与周边活动攻略…",
      plugins: plan.calls
        .filter((c) => c.role === "guides" || c.role === "web")
        .map((c) => c.pluginId),
    });
  }

  // ==================== HOP 1: CONCURRENT MULTI-PLUGIN EXECUTION ====================
  const hop1Settled = await Promise.all(
    plan.calls.map(async (call) => {
      try {
        const data = await invokeServicePlugin(
          {
            pluginId: call.pluginId,
            method: call.method,
            op: "invoke",
            args: call.args,
          },
          hop1Signal,
          env,
        );
        return { call, ok: true as const, data };
      } catch {
        return { call, ok: false as const, data: null };
      }
    }),
  );

  let weather: WeatherForecastResult | undefined;
  let anchor: ResearchAnchor | undefined;
  const rawGuides: ResearchGuideItem[] = [];
  const executedQueries: string[] = [];
  const extraNotes: string[] = [];
  const sources: ResearchSourceAttribution[] = [];

  const sourceLabels: Record<string, { en: string; zh: string }> = {
    weather: { en: "Live Weather", zh: "实时天气" },
    "social-guides": { en: "Xiaohongshu / Community Guides", zh: "小红书 / 社区攻略" },
    "web-search": { en: "Web Search", zh: "全网资讯" },
    "maps-routing": { en: "Maps & Routing", zh: "地图出行" },
    amap: { en: "AMap", zh: "高德地图" },
    "shopping-compare": { en: "Shopping Compare", zh: "导购比价" },
    "exchange-rates": { en: "Exchange Rates", zh: "实时汇率" },
    arxiv: { en: "ArXiv Papers", zh: "学术论文" },
    wikipedia: { en: "Wikipedia", zh: "维基百科" },
  };

  for (const r of hop1Settled) {
    const lbl = sourceLabels[r.call.pluginId] ?? {
      en: r.call.pluginId,
      zh: r.call.pluginId,
    };
    if (!r.ok || !r.data) {
      sources.push({
        pluginId: r.call.pluginId,
        label: lbl.en,
        labelZh: lbl.zh,
        status: "skipped",
      });
      continue;
    }

    if (r.call.role === "weather") {
      const w = r.data as WeatherForecastResult;
      weather = w;
      sources.push({
        pluginId: "weather",
        label: lbl.en,
        labelZh: lbl.zh,
        status: "ok",
        itemCount: w.daily?.length ?? 1,
      });
      if (!anchor && Number.isFinite(w.lat) && Number.isFinite(w.lng)) {
        anchor = {
          label: plan.anchorQuery || w.city,
          displayName: w.city,
          lat: w.lat,
          lng: w.lng,
          ...(plan.broadCity ? { city: plan.broadCity } : {}),
          ...(w.geocoder ? { geocoder: w.geocoder } : {}),
        };
      }
    } else if (r.call.role === "anchor_map") {
      const m = r.data as { items?: PlaceSearchItem[]; source?: string };
      const top = m.items?.[0];
      if (top && Number.isFinite(top.lat) && Number.isFinite(top.lng)) {
        anchor = {
          label: plan.anchorQuery || top.name,
          displayName:
            plan.broadCity && !top.name.includes(plan.broadCity)
              ? `${plan.broadCity} · ${top.name}`
              : top.name,
          lat: top.lat,
          lng: top.lng,
          ...(plan.broadCity ? { city: plan.broadCity } : {}),
          geocoder: top.source || m.source,
        };
        sources.push({
          pluginId: "maps-routing",
          label: lbl.en,
          labelZh: lbl.zh,
          status: "ok",
          itemCount: m.items?.length ?? 1,
        });
      } else {
        sources.push({
          pluginId: "maps-routing",
          label: lbl.en,
          labelZh: lbl.zh,
          status: "partial",
          itemCount: 0,
        });
      }
    } else if (r.call.role === "guides" || r.call.role === "web") {
      const s = r.data as {
        items?: SearchResultItem[];
        executedQueries?: string[];
      };
      if (Array.isArray(s.executedQueries)) {
        executedQueries.push(...s.executedQueries);
      } else if (typeof r.call.args.query === "string") {
        executedQueries.push(r.call.args.query);
      }
      const items = Array.isArray(s.items) ? s.items : [];
      for (const it of items) {
        if (!rawGuides.some((g) => g.url === it.url)) {
          rawGuides.push({
            title: it.title,
            url: it.url,
            snippet: it.snippet,
            ...(it.contentExcerpt ? { contentExcerpt: it.contentExcerpt } : {}),
            source: it.source || r.call.pluginId,
            ...(it.publishedAt ? { publishedAt: it.publishedAt } : {}),
          });
        }
      }
      sources.push({
        pluginId: r.call.pluginId,
        label: lbl.en,
        labelZh: lbl.zh,
        status: items.length > 0 ? "ok" : "partial",
        itemCount: items.length,
      });
    } else if (r.call.role === "shopping") {
      const sp = r.data as { items?: Array<{ title: string; priceText?: string; brand?: string }> };
      const count = sp.items?.length ?? 0;
      if (sp.items?.length) {
        extraNotes.push(
          `Products: ${sp.items
            .slice(0, 4)
            .map((p) => `${p.title}${p.priceText ? ` (${p.priceText})` : ""}`)
            .join("; ")}`,
        );
      }
      sources.push({
        pluginId: r.call.pluginId,
        label: lbl.en,
        labelZh: lbl.zh,
        status: count > 0 ? "ok" : "partial",
        itemCount: count,
      });
    } else if (r.call.role === "fx") {
      const fx = r.data as { base?: string; rates?: Record<string, number> };
      if (fx.rates) {
        const pairStr = Object.entries(fx.rates)
          .slice(0, 6)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ");
        extraNotes.push(`FX (${fx.base ?? "CNY"}): ${pairStr}`);
      }
      sources.push({
        pluginId: r.call.pluginId,
        label: lbl.en,
        labelZh: lbl.zh,
        status: "ok",
      });
    } else {
      const kd = r.data as { items?: SearchResultItem[] };
      const items = kd.items ?? [];
      for (const it of items.slice(0, 4)) {
        rawGuides.push({
          title: it.title,
          url: it.url,
          snippet: it.snippet,
          source: r.call.pluginId,
          ...(it.publishedAt ? { publishedAt: it.publishedAt } : {}),
        });
      }
      sources.push({
        pluginId: r.call.pluginId,
        label: lbl.en,
        labelZh: lbl.zh,
        status: items.length > 0 ? "ok" : "partial",
        itemCount: items.length,
      });
    }
  }

  // ==================== HOP 2: CROSS-APP ASSOCIATIVE VENUE & DISTANCE ENRICHMENT ====================
  const targetDay = pickTargetWeatherDay(weather, plan.temporalTarget);
  const recommendations: ResearchVenueRecommendation[] = [];
  const mapsEnabled = enabledPlugins.some((p) => p.id === "maps-routing" && p.enabled);

  if (anchor && rawGuides.length > 0) {
    const candidates = extractCandidateVenuesFromGuides(
      rawGuides,
      anchor.label,
      6,
    );

    if (candidates.length > 0 && mapsEnabled) {
      opts.onProgress?.({
        stage: "enrich",
        label: "Cross-referencing map locations & distances…",
        labelZh: "正在关联地图位置与距离…",
        plugins: ["maps-routing"],
      });

      const hop2Signal = opts.signal
        ? AbortSignal.any([opts.signal, AbortSignal.timeout(hop2TimeoutMs)])
        : AbortSignal.timeout(hop2TimeoutMs);

      const enrichedVenues = await Promise.all(
        candidates.map(async (cand, idx): Promise<ResearchVenueRecommendation> => {
          const io = classifyVenueIndoorOutdoor(cand.name, cand.snippet);
          const fit = weatherFitForVenue(io.kind, targetDay);
          const queryText =
            plan.broadCity && !cand.name.includes(plan.broadCity)
              ? `${plan.broadCity} ${cand.name}`
              : cand.name;

          try {
            const tryGeocode = async (q: string) => {
              const res = (await invokeServicePlugin(
                {
                  pluginId: "maps-routing",
                  method: "search_places",
                  op: "invoke",
                  args: {
                    query: q,
                    limit: 2,
                    near: { lat: anchor!.lat, lng: anchor!.lng },
                  },
                },
                hop2Signal,
                env,
              )) as { items?: PlaceSearchItem[] };
              return (res.items ?? []).find((it) => {
                if (!Number.isFinite(it.lat) || !Number.isFinite(it.lng)) return false;
                const d = haversineDistanceKm(anchor!, { lat: it.lat, lng: it.lng });
                return d >= 0.05 && d <= 60;
              });
            };
            let hit = await tryGeocode(queryText);
            if (!hit) {
              const strippedStreet = cand.name.replace(/^[\u4e00-\u9fff]{2,3}[路街巷]/, "").trim();
              if (strippedStreet && strippedStreet !== cand.name) {
                const retryQ = plan.broadCity ? `${plan.broadCity} ${strippedStreet}` : strippedStreet;
                hit = await tryGeocode(retryQ);
              }
            }
            if (hit) {
              const distanceKm = haversineDistanceKm(anchor!, {
                lat: hit.lat,
                lng: hit.lng,
              });
              const dir = cardinalDirection(anchor!, { lat: hit.lat, lng: hit.lng });
              const prox = buildProximityLabels(anchor!.label, distanceKm, dir);
              return {
                id: `rec-${idx + 1}`,
                name: cand.name,
                category: cmd.lang === "zh" ? io.categoryZh : io.categoryEn,
                highlights: cand.snippet || cand.sourceTitle,
                lat: hit.lat,
                lng: hit.lng,
                ...(hit.address ? { address: hit.address } : {}),
                distanceKm,
                directionZh: dir.zh,
                directionEn: dir.en,
                proximityLabelZh: prox.zh,
                proximityLabelEn: prox.en,
                weatherFitZh: fit.zh,
                weatherFitEn: fit.en,
                indoorOutdoor: io.kind,
                sourceTitle: cand.sourceTitle,
                sourceUrl: cand.sourceUrl,
              };
            }
          } catch {
            /* non-fatal: keep un-geocoded recommendation */
          }

          return {
            id: `rec-${idx + 1}`,
            name: cand.name,
            category: cmd.lang === "zh" ? io.categoryZh : io.categoryEn,
            highlights: cand.snippet || cand.sourceTitle,
            weatherFitZh: fit.zh,
            weatherFitEn: fit.en,
            indoorOutdoor: io.kind,
            sourceTitle: cand.sourceTitle,
            sourceUrl: cand.sourceUrl,
          };
        }),
      );

      // Sort geocoded venues by proximity first, keeping un-geocoded after
      enrichedVenues.sort((a, b) => {
        const da = typeof a.distanceKm === "number" ? a.distanceKm : 9999;
        const db = typeof b.distanceKm === "number" ? b.distanceKm : 9999;
        return da - db;
      });
      recommendations.push(...enrichedVenues);
    }
  }

  // Fallback: if no concrete venue entities were extracted, surface top guides as curated recommendations
  if (recommendations.length === 0 && rawGuides.length > 0) {
    for (let i = 0; i < Math.min(5, rawGuides.length); i += 1) {
      const g = rawGuides[i];
      const io = classifyVenueIndoorOutdoor(g.title, g.snippet);
      const fit = weatherFitForVenue(io.kind, targetDay);
      recommendations.push({
        id: `rec-guide-${i + 1}`,
        name: g.title.slice(0, 60),
        category: cmd.lang === "zh" ? "社区精选攻略" : "Curated Guide",
        highlights: (g.contentExcerpt || g.snippet).slice(0, 220),
        weatherFitZh: fit.zh,
        weatherFitEn: fit.en,
        indoorOutdoor: io.kind,
        sourceTitle: g.title,
        sourceUrl: g.url,
      });
    }
  }

  // If ZERO useful facts were retrieved across all plugins, skip attaching empty dossier
  if (!weather && rawGuides.length === 0 && recommendations.length === 0 && extraNotes.length === 0) {
    return null;
  }

  // Deduplicate source attributions by pluginId
  const uniqueSources: ResearchSourceAttribution[] = [];
  for (const s of sources) {
    if (!uniqueSources.some((x) => x.pluginId === s.pluginId)) {
      uniqueSources.push(s);
    }
  }

  const prefetched: CrossAppPrefetchedData = {
    version: 1,
    query: cmd.text,
    queriedAt: new Date().toISOString(),
    ...(plan.targetDateLabelZh ? { targetDateLabelZh: plan.targetDateLabelZh } : {}),
    ...(plan.targetDateLabelEn ? { targetDateLabelEn: plan.targetDateLabelEn } : {}),
    ...(anchor ? { anchor } : {}),
    ...(weather ? { weather } : {}),
    recommendations: recommendations.slice(0, 6),
    guides: rawGuides.slice(0, 8),
    sources: uniqueSources,
    ...(extraNotes.length ? { extraNotes } : {}),
  };

  const takeaways = buildSynthesizedTakeaways(prefetched, plan);
  prefetched.takeawayZh = takeaways.zh;
  prefetched.takeawayEn = takeaways.en;

  opts.onProgress?.({
    stage: "synthesize",
    label: "Synthesizing unified cross-app recommendations…",
    labelZh: "正在整合多源信息并生成推荐界面…",
    plugins: uniqueSources.filter((s) => s.status === "ok").map((s) => s.pluginId),
  });

  const dossierText = formatCrossAppDossier(prefetched, cmd.lang);

  return {
    plan,
    prefetched,
    dossierText,
    executedQueries,
  };
}

/**
 * Builds a clean, pure StudioSpec (`action: "design"`) for a Cross-App Recommendation
 * surface when upgrading a bare `discover(view=web)` hijack or fallback.
 * Strictly contains ZERO business rows (100% compliant with `assertPureViewSpec`).
 */
export function buildCrossAppRecommendationSpec(
  prefetched: CrossAppPrefetchedData,
  lang: "en" | "zh",
): Spec {
  const shortAnchor = (prefetched.anchor?.city || prefetched.anchor?.label || "")
    .replace(/[\p{Cc}\p{Cf}<>]/gu, "")
    .trim()
    .slice(0, 8);
  const title =
    lang === "zh"
      ? `${shortAnchor ? `${shortAnchor}` : ""}周边活动与出行推荐`.slice(0, 24)
      : `${shortAnchor ? `${shortAnchor} ` : ""}Activity & Weather Picks`.slice(0, 24);

  const categoryOpts = Array.from(
    new Set(prefetched.recommendations.map((r) => r.category).filter(Boolean)),
  ).slice(0, 8);
  const safeCategories =
    categoryOpts.length >= 2
      ? categoryOpts
      : lang === "zh"
        ? ["室内商圈 / 展演", "户外打卡 / 漫步", "综合活动 / 市集"]
        : ["Indoor Mall / Venue", "Outdoor Walk / Landmark", "Mixed Market / Activity"];

  const weatherFitOpts = Array.from(
    new Set(
      prefetched.recommendations
        .map((r) => (lang === "zh" ? r.weatherFitZh : r.weatherFitEn))
        .filter((v): v is string => Boolean(v)),
    ),
  ).slice(0, 8);
  const safeWeatherOpts =
    weatherFitOpts.length >= 2
      ? weatherFitOpts
      : lang === "zh"
        ? ["室内舒适", "户外适宜"]
        : ["Indoor comfort", "Outdoor friendly"];

  return {
    title,
    layout: "cards",
    fields: [
      {
        id: "name",
        label: lang === "zh" ? "推荐活动 / 地点" : "Activity / Spot",
        type: "text",
        required: true,
        options: [],
      },
      {
        id: "category",
        label: lang === "zh" ? "类型" : "Category",
        type: "choice",
        required: true,
        options: safeCategories.map((o) => o.slice(0, 24)),
      },
      {
        id: "distance",
        label: lang === "zh" ? "位置与距离" : "Distance",
        type: "text",
        required: false,
        options: [],
      },
      {
        id: "weather_fit",
        label: lang === "zh" ? "天气适配" : "Weather Fit",
        type: "choice",
        required: false,
        options: safeWeatherOpts.map((o) => o.slice(0, 24)),
      },
      {
        id: "highlights",
        label: lang === "zh" ? "亮点与攻略" : "Highlights",
        type: "text",
        required: false,
        options: [],
      },
    ],
    month: null,
    filters: ["category"],
    metrics: [
      {
        id: "total_picks",
        label: lang === "zh" ? "精选推荐" : "Curated Picks",
        op: "count",
        field: null,
        where: null,
        equals: null,
        minus: null,
      },
    ],
    chart: null,
    limit: null,
    progress: null,
  };
}

const commandResearchMap = new WeakMap<object, CrossAppResearchResult>();

export function attachCommandResearch(
  cmd: object,
  research: CrossAppResearchResult | null | undefined,
): void {
  if (research) commandResearchMap.set(cmd, research);
}

export function getCommandResearch(
  cmd: unknown,
): CrossAppResearchResult | undefined {
  if (!cmd || typeof cmd !== "object") return undefined;
  return commandResearchMap.get(cmd);
}

/**
 * Guards against single-template `discover(view=web)` or `clarify(unsupported)` hijack
 * when Cross-App Research already retrieved real multi-source data for a compound or
 * recommendation request.
 */
export function shouldUpgradeIntentWithResearch(
  intent: unknown,
  research: CrossAppResearchResult | null | undefined,
): boolean {
  if (!research || !research.plan.isRecommendationOrSynthesis) return false;
  if (!intent || typeof intent !== "object") return false;
  const rec = intent as Record<string, unknown>;
  if (rec.action === "discover" && rec.view === "web") return true;
  if (rec.action === "clarify" && rec.reason === "unsupported") return true;
  return false;
}

/**
 * Projects CrossAppPrefetchedData into host-side Mini rows matching a pure StudioSpec
 * (hydrated strictly on the host side, never embedded inside model ViewSpec).
 */
export function buildCrossAppRecommendationRows(
  prefetched: CrossAppPrefetchedData,
  spec: Spec,
  lang: "en" | "zh",
): Row[] {
  const firstField = spec.fields[0]?.id ?? "name";
  const catField = spec.fields.find((f) => f.id === "category" || f.type === "choice");
  const distField = spec.fields.find((f) => /dist|loc|place|位置|距离/i.test(`${f.id} ${f.label}`));
  const fitField = spec.fields.find((f) => /weather|fit|天气/i.test(`${f.id} ${f.label}`));
  const notesField = spec.fields.find((f) => /highlight|note|summary|desc|亮点|备注|说明/i.test(`${f.id} ${f.label}`));

  return prefetched.recommendations.map((rec, i) => {
    const values: Record<string, string> = {
      [firstField]: rec.name.slice(0, 140),
    };
    if (catField) {
      values[catField.id] =
        catField.type === "choice" && catField.options.length > 0
          ? catField.options.includes(rec.category)
            ? rec.category
            : catField.options[0]
          : rec.category;
    }
    if (distField) {
      const distText =
        lang === "zh"
          ? rec.proximityLabelZh || rec.address || (prefetched.anchor?.city ?? "")
          : rec.proximityLabelEn || rec.address || (prefetched.anchor?.city ?? "");
      if (distText) values[distField.id] = distText.slice(0, 150);
    }
    if (fitField) {
      const rawFit = (lang === "zh" ? rec.weatherFitZh : rec.weatherFitEn) ?? "";
      if (rawFit) {
        values[fitField.id] =
          fitField.type === "choice" && fitField.options.length > 0
            ? fitField.options.includes(rawFit)
              ? rawFit
              : fitField.options[0]
            : rawFit.slice(0, 120);
      }
    }
    if (notesField) {
      values[notesField.id] = rec.highlights.slice(0, 155);
    }
    return {
      id: rec.id || `research-rec-${i + 1}`,
      values,
    };
  });
}
