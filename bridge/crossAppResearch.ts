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
  deriveAdaptiveSpatialBounds,
  expandPlaceCandidates,
  type GeoBoundingBox,
} from "./pluginDrivers/travelDrivers.ts";
import { normalizePaQuestions, type PAQuestion } from "../src/paQuestions.ts";
import {
  cleanLeadGenText,
  countLeadGenSpamSignals,
  isLeadGenSpamText,
  isSeoMultiPipeTitle,
} from "./pluginDrivers/htmlExtract.ts";
import {
  decomposeSearchQueries,
  sanitizeSearchQuery,
} from "./pluginDrivers/searchDrivers.ts";
import { isOfflinePluginsMode } from "./pluginDrivers/httpSafe.ts";
import {
  sanitizeCardMicroCopy,
  sanitizeCuratedPAppItem,
  type PAppAction,
} from "../src/pappContract.ts";
import { smartTruncate } from "../src/smartTruncate.ts";
import {
  llmPAppActuationSchema,
  normalizePaNote,
  parseLlmCurationOutput,
  synthesizeDefaultComposition,
} from "./pappLlmSchemas.ts";
import { dedupePAppCopy } from "./copyDedupe.ts";
import {
  enrichAndSignPAppImages,
  signResearchMediaUrls,
} from "./mediaProxy.ts";
import type {
  PAppActuationRequest,
  PAppCurationRequest,
} from "./codex.ts";
import type { ModelProvider } from "./providers/types.ts";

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
  /小红书|知乎|攻略|指南|探店|打卡|推荐|好玩|可以玩|活动|市集|逛街|测评|评测|实测|避坑|种草|口碑|去哪|玩什么|美食|餐厅|咖啡|xiaohongshu|rednote|zhihu|guide|recommend|things to do|activities|events?|reviews?|spots|dining/i;

const WEB_INFO_CUE_RE =
  /搜一下|搜一搜|搜索|查一下|查一查|查查|查询|最新|新闻|资讯|动态|活动|演出|展览|怎么玩|有什么|有哪些|在什么位置|在哪里|在哪儿|在哪|分布|对比|比较|评测|实测|search|look up|find|news|events?|latest|where|which|compare|review/i;

const LOCAL_SPATIAL_CUE_RE =
  /附近|周边|一带|这边|周围|哪里|在哪|位置|地址|方位|分布|去哪|打卡|活动|好玩|可以玩|市集|景点|公园|商圈|商场|路线|怎么走|怎么去|导航|地图|距离|多远|校区|园区|大学|医院|场馆|站|湖|山|nearby|around|near|places|spots|visit|map|route|distance|campus|location|located|where/i;

const DISCOVERY_OR_COMPARISON_CUE_RE =
  /有哪些|有什么|哪几个|哪几家|哪家|哪个好|哪个更|推荐|适合|支持|对比|比较|区别|优缺点|在什么位置|在哪里|在哪儿|在哪|分布|位置|地址|方位|附近|周边|怎么去|怎么走|路线|攻略|指南|评测|测评|口碑|which|where|what.*(?:best|good|near|support)|recommend|suggest|suitable|compare|comparison|location|located|around|nearby/i;

const OUTDOOR_TEMPORAL_WEATHER_CUE_RE =
  /(?:明天|今天|后天|周末|tomorrow|today|weekend)/i;

const OUTDOOR_OUTING_ACTIVITY_CUE_RE =
  /户外|游玩|踏青|露营|徒步|赏花|野餐|景点|公园|市集|打卡|活动|逛街|游玩|outdoor|picnic|hike|festival|things to do|attractions|market|events?/i;

const SHOPPING_CUE_RE =
  /买什么|选购|比价|好价|性价比|商品|耳机|键盘|手机|电脑|笔记本|相机|背包|充电器|京东|淘宝|亚马逊|shopping|compare prices|best\s+(?:headphones|keyboard|laptop|phone)|buy/i;

const FX_CUE_RE =
  /汇率|换算|兑换|美元|日元|欧元|港币|英镑|\b(?:usd|cny|jpy|eur|gbp|hkd)\b|exchange rate/i;

const RESEARCH_KNOWLEDGE_CUE_RE =
  /\b(?:arxiv|paper|papers|wikipedia|wiki|github|hacker news|reddit)\b|论文|学术|维基百科|开源项目/i;

const ENTITY_FOLLOWUP_CUE_RE =
  /具体哪些|哪几位|哪家|哪位|哪个更|比较有经验|怎么预约|怎么挂号|预约|费用|价格|多少钱|优缺点|区别|细节|专家|医生|团队|机构|品牌|型号|doctors?|specialists?|appointment|how\s+to\s+book|which\s+(?:ones?|brands?|models?|specialists?|providers?)|pricing|details?/i;

const SHORT_REFERENTIAL_FOLLOWUP_RE =
  /^(?:具体|那|请问|还有|再问一下)?(?:哪些|哪位|哪家|哪个|怎么|如何|多少|什么|推荐|介绍|说说|讲讲|列举|who|which|what|how|where|any)/i;

const RECOMMENDATION_OR_SYNTHESIS_RE =
  /推荐|如何选择|怎么选|怎么样|攻略|指南|对比|比较|评测|测评|选型|规划|方案|汇总|总结|整理|安排|行程|清单|有哪些|有什么|适合|支持|在什么位置|recommend|suggest|compare|comparison|\bvs\.?\b|\bversus\b|plan\s+a|itinerary|checklist|ranking|top\s+\d+|best\s+|how is|what to do|things to do|which\b/i;

const PURE_CONCEPTUAL_QA_RE =
  /^(?:why\s+(?:is|are|do|does|did|was|were)|what\s+is\s+(?:a|an|the)\s+|what\s+does\s+.+\s+mean|explain\s+(?:how|why|what)|define\s+|how\s+does\s+.+\s+work|为什么|什么是|解释一下|科普一下)/i;

const EXPLICIT_BLANK_TRACKER_RE =
  /(?:空白|空的|空表|自己(?:录入|填|记)|手动(?:录入|填|记)|create\s+(?:a\s+|an\s+)?(?:blank|empty)\s+|blank\s+(?:tracker|logbook|table|board|sheet|list|template))/i;

/**
 * Domain-agnostic classifier returning true for substantive app-worthy intents
 * (comparisons, selections, recommendations, local exploration, itineraries,
 * checklists, structured guides/plans) that MUST synthesize a structured
 * interactive PApp rather than a plain Markdown essay wall.
 */
export function isSubstantiveAppWorthyIntent(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 6) return false;
  if (LOCAL_ONLY_COMMAND_RE.test(clean)) return false;
  if (EXPLICIT_BLANK_TRACKER_RE.test(clean)) return false;
  // Exclude pure conceptual/definition questions unless they explicitly ask for comparison/options/steps
  if (
    PURE_CONCEPTUAL_QA_RE.test(clean) &&
    !/\b(?:compare|vs\.?|versus|best|top\s+\d+|recommend|pros|cons|trade-?offs?|itinerary|checklist|options?)\b|对比|比较|推荐|选型|优缺点|行程|清单/i.test(
      clean,
    )
  ) {
    return false;
  }
  return (
    RECOMMENDATION_OR_SYNTHESIS_RE.test(clean) ||
    DISCOVERY_OR_COMPARISON_CUE_RE.test(clean) ||
    SHOPPING_CUE_RE.test(clean) ||
    isCompoundOrRecommendationIntent(clean)
  );
}

export type FollowUpSearchContext = {
  isFollowUp: boolean;
  query: string;
  city?: string;
  entities: string[];
  topic?: string;
};

/**
 * Resolves entity-complete search queries for short/referential follow-up turns
 * across any domain by inheriting core topic, location, and named entities from
 * the active PApp context.
 */
export function resolveFollowUpSearchContext(
  cmd: Pick<Command, "text" | "surfaceContext">,
): FollowUpSearchContext {
  const text = cmd.text.trim();
  const sc = cmd.surfaceContext;
  if (!text || !sc) {
    return { isFollowUp: false, query: text, entities: [] };
  }

  const historyPieces: string[] = [sc.title];
  if (sc.answerSummary) historyPieces.push(sc.answerSummary);
  if (sc.recentTurns?.length) {
    for (const turn of sc.recentTurns.slice(-3)) {
      historyPieces.push(turn.user, turn.answer);
    }
  }
  const combinedHistory = historyPieces.filter(Boolean).join(" ");

  const currentLoc = extractAnchorLocation(text);
  const historyLoc = extractAnchorLocation(combinedHistory);
  const city = currentLoc.broadCity || historyLoc.broadCity;

  // Domain-agnostic named entity extraction from prior context (bolded labels, institutions, proper nouns)
  const entitySet = new Set<string>();
  const addEntity = (raw: string) => {
    const clean = raw
      .replace(/^\*+|\*+$/g, "")
      .replace(/[（()）\s]+$/g, "")
      .trim();
    if (clean.length < 2 || clean.length > 24) return;
    if (/^(?:核心要点|总结|注意事项|推荐建议|实用建议|对比结论|概要)$/.test(clean)) {
      return;
    }
    entitySet.add(clean);
  };

  // 1. Generic Chinese institutional / venue / organization phrases
  const cnOrgRe =
    /[\u4e00-\u9fff]{2,10}(?:医院|医学中心|中心|大学|学院|研究所|研究院|实验室|博物馆|美术馆|公园|广场|公司|集团|诊所|酒店|书店)/g;
  for (const m of combinedHistory.matchAll(cnOrgRe)) {
    const trimmed = m[0].replace(/^.*?(?:附属|推荐|位于|包括|如)/, "").trim();
    addEntity(trimmed || m[0]);
  }
  // 2. Parenthesized aliases or short entity names
  const parenRe = /[（(]([\u4e00-\u9fffA-Za-z0-9]{2,16})[）)]/g;
  for (const m of combinedHistory.matchAll(parenRe)) {
    addEntity(m[1]);
  }
  // 3. Bolded key entities in prior Markdown summaries
  const boldRe = /\*\*([\u4e00-\u9fffA-Za-z0-9·\s-]{2,20})\*\*/g;
  for (const m of combinedHistory.matchAll(boldRe)) {
    if (!/[:：]/.test(m[1])) addEntity(m[1]);
  }
  // 4. English proper noun phrases
  const enOrgRe =
    /\b([A-Z][a-zA-Z0-9'-]+(?:\s+[A-Z][a-zA-Z0-9'-]+){1,3})\b/g;
  for (const m of combinedHistory.matchAll(enOrgRe)) {
    addEntity(m[1]);
  }

  // Extract core topic from PApp title generically
  let topic = sc.title
    .replace(
      /(?:科普|介绍|就医|推荐|指南|攻略|建议|方案|对比|汇总|总结|清单|分析|问答|查询|与|和|及|的)/g,
      " ",
    )
    .replace(city ? new RegExp(city, "g") : /(?!)/, " ")
    .replace(/\s+/g, " ")
    .trim();
  const topicFirst = topic.split(/\s+/).find((tok) => tok.length >= 2);
  topic = (topicFirst || sc.title.slice(0, 14)).trim();

  const entities = Array.from(entitySet).slice(0, 4);
  const needsSubjectResolution =
    (ENTITY_FOLLOWUP_CUE_RE.test(text) || SHORT_REFERENTIAL_FOLLOWUP_RE.test(text)) &&
    (!topic || !text.includes(topic));

  if (!needsSubjectResolution) {
    return { isFollowUp: false, query: text, city, entities, topic };
  }

  const focusTokens: string[] = [];
  const pushFocus = (tok: string) => {
    const clean = tok.trim();
    if (clean && !focusTokens.includes(clean)) focusTokens.push(clean);
  };
  const cleanFollow = sanitizeSearchQuery(text);
  for (const tok of cleanFollow.split(/\s+/).slice(0, 4)) {
    if (tok.length >= 2) pushFocus(tok);
  }

  const parts: string[] = [];
  const pushPart = (p?: string) => {
    if (!p) return;
    const v = p.trim();
    if (v && !parts.includes(v)) parts.push(v);
  };
  pushPart(city);
  for (const ent of entities.slice(0, 3)) pushPart(ent);
  pushPart(topic);
  for (const f of focusTokens.slice(0, 3)) pushPart(f);

  const query = parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 96);
  return {
    isFollowUp: true,
    query: query || text,
    city,
    entities,
    topic,
  };
}

/**
 * Returns true when a prompt asks for multi-intent synthesis, external-world discovery,
 * spatial recommendations, empirical comparison, or planning — and therefore MUST NOT
 * be collapsed into a bare single-plugin `discover(view=web)` search shell.
 */
export function isCompoundOrRecommendationIntent(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;

  const isExternalSpatialOrDiscovery =
    DISCOVERY_OR_COMPARISON_CUE_RE.test(clean) &&
    (LOCAL_SPATIAL_CUE_RE.test(clean) ||
      SOCIAL_GUIDE_CUE_RE.test(clean) ||
      SHOPPING_CUE_RE.test(clean));
  if (isExternalSpatialOrDiscovery) return true;

  const domainHits = [
    WEATHER_CUE_RE.test(clean),
    SOCIAL_GUIDE_CUE_RE.test(clean),
    LOCAL_SPATIAL_CUE_RE.test(clean) && DISCOVERY_OR_COMPARISON_CUE_RE.test(clean),
    SHOPPING_CUE_RE.test(clean),
    FX_CUE_RE.test(clean),
    RESEARCH_KNOWLEDGE_CUE_RE.test(clean),
  ].filter(Boolean).length;

  if (domainHits >= 2) return true;
  if (
    RECOMMENDATION_OR_SYNTHESIS_RE.test(clean) &&
    (SOCIAL_GUIDE_CUE_RE.test(clean) ||
      WEATHER_CUE_RE.test(clean) ||
      LOCAL_SPATIAL_CUE_RE.test(clean) ||
      SHOPPING_CUE_RE.test(clean))
  ) {
    return true;
  }
  const sentenceParts = clean.split(/[？?！!。]+/).filter((s) => s.trim().length >= 3);
  if (
    sentenceParts.length >= 2 &&
    (WEATHER_CUE_RE.test(clean) || SOCIAL_GUIDE_CUE_RE.test(clean) || WEB_INFO_CUE_RE.test(clean))
  ) {
    return true;
  }
  return false;
}

const NON_PLACE_SUBJECT_RE =
  /^(?:帮我|请问|推荐|介绍|对比|比较|整理|这里|那里|现在|目前|今天|明天|周末|如何|怎么|为什么|什么|哪些|我们|大家|朋友|同事|自己|电脑|手机|软件|工具|框架|模型|数据库|语言)$/;

const NON_PLACE_EN_RE =
  /^(?:macOS|iOS|iPadOS|Windows|Linux|Ubuntu|Android|Office|Open Office|Home|Work|Coding|Programming|Gaming|Music|Calls|Meetings|Commuting|Travel|Workouts|Python|TypeScript|JavaScript|Rust|Go|React|Node|Docker|Kubernetes|GitHub|GitLab|Postgres|PostgreSQL|SQLite|DuckDB|Redis|Kafka|GraphQL|REST|AI|LLM|RAG|ML|CLI|API|UI|UX|SaaS|Budget|Price|Comfort|Battery|Sound|Audio|Noise|Mic|Microphone|Bluetooth|Multipoint|Wireless|Headphones|Earbuds|Keyboard|Laptop|Monitor|Phone|Camera|Sony|Bose|Apple|Sennheiser|Soundcore|Anker|JBL|Beats|Audio-Technica|Shure|Samsung|Google|Microsoft|Amazon|OpenAI|Anthropic|Claude|Codex|Gemini)$/i;

/**
 * Extracts a spatial anchor location (landmark / district / complex / city) and
 * broader parent city from natural Chinese or English prompts using purely generic
 * structural patterns (zero hardcoded university or venue dictionaries).
 */
export function extractAnchorLocation(text: string): {
  anchorQuery?: string;
  broadCity?: string;
} {
  const clean = text.trim();
  if (!clean) return {};

  // 1. Chinese "<City><sub-place with generic spatial suffix>"
  for (const city of CN_CITIES) {
    const escaped = city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const compoundRe = new RegExp(
      `(${escaped}市?\\s*[\\u4e00-\\u9fffA-Za-z0-9]{2,14}?(?:校区|大学|学院|科技园|软件园|产业园|园区|公园|广场|中心|大厦|医院|场馆|寺|塔|湖|山|景区|古镇|博物|美术馆|体育|火车站|高铁站|机场|地铁站|步行街|商圈|老街|直街|区|县|镇))`,
    );
    const m = clean.match(compoundRe);
    if (m) {
      const anchor = cleanPlaceQuery(m[1]);
      if (anchor) {
        return { anchorQuery: anchor, broadCity: city };
      }
    }
  }

  // 2. Generic Chinese "<Name><spatial suffix>" without city prefix
  const genericSpatial = clean.match(
    /([\u4e00-\u9fffA-Za-z0-9]{2,12}(?:校区|大学|学院|科技园|软件园|产业园|园区|大学城|公园|广场|中心|医院|博物馆|美术馆|火车站|高铁站|机场|地铁站|景区|古镇|商圈|步行街))/,
  );
  if (genericSpatial) {
    const anchor = cleanPlaceQuery(genericSpatial[1]);
    const broadCity = CN_CITIES.find((c) => clean.includes(c));
    if (anchor && !NON_PLACE_SUBJECT_RE.test(anchor)) {
      const fullAnchor =
        broadCity && !anchor.includes(broadCity) ? `${broadCity}${anchor}` : anchor;
      return { anchorQuery: fullAnchor, ...(broadCity ? { broadCity } : {}) };
    }
  }

  // 3. Plain Chinese city mention
  for (const city of CN_CITIES) {
    if (clean.includes(city)) {
      return { anchorQuery: city, broadCity: city };
    }
  }

  // 4. Leading spatial subject before location/discovery phrasing (e.g. "<Place>有哪些...在什么位置" / "<Place>附近...")
  if (LOCAL_SPATIAL_CUE_RE.test(clean) || WEATHER_CUE_RE.test(clean)) {
    const leadMatch = clean.match(
      /^(?:请问|帮我查一下|查一下|帮我找一下|看看)?\s*([\u4e00-\u9fffA-Za-z0-9]{2,10}?)(?:附近|周边|一带|里|内|有哪些|有什么|哪几家|的?天气|在什么位置)/,
    );
    if (leadMatch) {
      const candidate = cleanPlaceQuery(leadMatch[1]);
      if (candidate.length >= 2 && !NON_PLACE_SUBJECT_RE.test(candidate)) {
        return { anchorQuery: candidate };
      }
    }
  }

  // 5. English spatial "in/near/around/at <Proper Place>" patterns (NEVER "for <Product/Use-case>")
  const enMatch = clean.match(
    /\b(?:in|near|around|at)\s+([A-Z][a-zA-Z0-9'-]+(?:\s+[A-Z][a-zA-Z0-9'-]+){0,3})/,
  );
  if (enMatch) {
    const place = cleanPlaceQuery(enMatch[1]);
    const words = place.split(/\s+/).filter(Boolean);
    const hasNonPlaceToken = words.every((w) => NON_PLACE_EN_RE.test(w)) || NON_PLACE_EN_RE.test(place);
    if (place.length >= 2 && !hasNonPlaceToken) {
      return {
        anchorQuery: place,
        broadCity: words[0],
      };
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
  if (/假期|节假|holiday|festival/i.test(text)) {
    return { temporalTarget: "holiday", targetDateLabelZh: "假期", targetDateLabelEn: "Holiday" };
  }
  return { temporalTarget: "general" };
}

function extractActivityFocusTerms(
  text: string,
  broadCity?: string,
  anchorQuery?: string,
): string {
  // Remove weather sub-clauses before extracting core entity + intent search terms
  const withoutWeather = text
    .replace(/[^？?！!。；;]*?(?:天气|气温|下雨|预报)[^？?！!。；;]*[？?！!。；;]?/g, " ")
    .replace(/小红书|知乎/g, " ");
  const sanitized = sanitizeSearchQuery(withoutWeather || text);
  const terms: string[] = [];
  const push = (t: string) => {
    const v = t.trim();
    if (v && !terms.includes(v)) terms.push(v);
  };

  if (anchorQuery) {
    push(anchorQuery);
  } else if (broadCity) {
    push(broadCity);
  }

  // Generic core entity + intent phrase decomposition
  for (const rawTok of sanitized.split(/\s+/)) {
    if (terms.length >= 5) break;
    const tok = rawTok.replace(/(?:附近|周边|前后|左右)$/g, "").trim();
    if (tok.length < 2) continue;
    if (/^(?:附近|周边|明天|今天|后天|今年|20\d{2}年?)$/.test(tok)) continue;
    if (
      terms.some(
        (existing) =>
          existing === tok || tok.startsWith(existing) || existing.startsWith(tok),
      )
    ) {
      continue;
    }
    if (broadCity && tok.includes(broadCity) && tok.length > broadCity.length + 2) continue;
    push(tok);
  }

  if (terms.length <= 1 && (anchorQuery || broadCity)) {
    push("攻略");
    push("推荐");
  }
  return terms.slice(0, 5).join(" ").trim() || sanitizeSearchQuery(text).slice(0, 60);
}

/**
 * Convenience predicate returning whether proactive multi-source Cross-App Research
 * should execute for a user command under the currently enabled Service Market plugins.
 */
export function shouldRunCrossAppResearch(
  cmd: Pick<Command, "text" | "today" | "lang" | "app" | "surfaceContext">,
  enabledPlugins: readonly PublicServicePlugin[],
): boolean {
  return planCrossAppResearch(cmd, enabledPlugins).shouldRun;
}

/**
 * Stage 1 — Multi-App Intent Decomposition.
 * Inspects prompt + enabled Service Market plugins and plans all relevant concurrent Hop-1 calls.
 */
export function planCrossAppResearch(
  cmd: Pick<Command, "text" | "today" | "lang" | "app" | "surfaceContext">,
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

  const followUpCtx = resolveFollowUpSearchContext(cmd);
  const ownLoc = extractAnchorLocation(text);
  const anchorQuery =
    ownLoc.anchorQuery ?? (followUpCtx.isFollowUp ? followUpCtx.city : undefined);
  const broadCity = ownLoc.broadCity ?? followUpCtx.city;
  const { temporalTarget, targetDateLabelZh, targetDateLabelEn } =
    detectTemporalTarget(text);
  const isEntityQaFollowUp =
    followUpCtx.isFollowUp &&
    (ENTITY_FOLLOWUP_CUE_RE.test(text) ||
      cmd.surfaceContext?.taskKind === "decision") &&
    !WEATHER_CUE_RE.test(text) &&
    !SOCIAL_GUIDE_CUE_RE.test(text);
  const isSpatialDiscovery =
    !isEntityQaFollowUp &&
    Boolean(anchorQuery) &&
    LOCAL_SPATIAL_CUE_RE.test(text) &&
    DISCOVERY_OR_COMPARISON_CUE_RE.test(text);
  const isSpatialIntent =
    !isEntityQaFollowUp &&
    Boolean(anchorQuery) &&
    (LOCAL_SPATIAL_CUE_RE.test(text) ||
      WEATHER_CUE_RE.test(text) ||
      OUTDOOR_OUTING_ACTIVITY_CUE_RE.test(text) ||
      SOCIAL_GUIDE_CUE_RE.test(text));
  const isRec = isEntityQaFollowUp
    ? false
    : isSpatialDiscovery ||
      isCompoundOrRecommendationIntent(text) ||
      isSubstantiveAppWorthyIntent(text);

  // Weather is strictly ON-DEMAND: only when weather is explicitly asked, or when a
  // genuinely spatial dated outdoor outing is planned.
  const wantsWeather =
    WEATHER_CUE_RE.test(text) ||
    Boolean(
      isSpatialIntent &&
        anchorQuery &&
        OUTDOOR_TEMPORAL_WEATHER_CUE_RE.test(text) &&
        OUTDOOR_OUTING_ACTIVITY_CUE_RE.test(text),
    );
  const wantsSocial =
    !isEntityQaFollowUp &&
    (SOCIAL_GUIDE_CUE_RE.test(text) || isSpatialDiscovery);
  const wantsWeb =
    WEB_INFO_CUE_RE.test(text) ||
    isEntityQaFollowUp ||
    isSpatialDiscovery ||
    (isRec && !RESEARCH_KNOWLEDGE_CUE_RE.test(text));
  const wantsMaps =
    isSpatialIntent &&
    Boolean(anchorQuery) &&
    (LOCAL_SPATIAL_CUE_RE.test(text) || wantsSocial || isSpatialDiscovery);
  const wantsShopping = SHOPPING_CUE_RE.test(text);
  const wantsFx = FX_CUE_RE.test(text);
  const wantsArxiv = /\barxiv\b|论文|学术/i.test(text);
  const wantsWiki = /\bwiki(?:pedia)?\b|维基百科/i.test(text);

  const calls: PlannedPluginCall[] = [];
  const activityQuery = extractActivityFocusTerms(text, broadCity, anchorQuery);

  // 1. Weather plugin
  if (wantsWeather && enabledMap.has("weather") && anchorQuery) {
    calls.push({
      pluginId: "weather",
      method: "forecast",
      args: { city: anchorQuery },
      role: "weather",
    });
  }

  // 2. Social guides (community reviews / lifestyle / local guides)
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

  // 3. Web search (complementary discovery, context-aware follow-up, or fallback)
  if (
    enabledMap.has("web-search") &&
    ((wantsWeb && !wantsSocial) ||
      (wantsSocial && !enabledMap.has("social-guides")) ||
      (wantsSocial && isRec && Boolean(broadCity || anchorQuery)))
  ) {
    const webQuery = isEntityQaFollowUp
      ? followUpCtx.query
      : wantsSocial && (anchorQuery || broadCity)
        ? `${activityQuery} 推荐`.replace(/\s+/g, " ").trim()
        : followUpCtx.isFollowUp
          ? followUpCtx.query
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
    isEntityQaFollowUp ||
    isSpatialDiscovery ||
    (isRec && calls.length >= 1) ||
    (wantsWeather && Boolean(anchorQuery) && calls.length >= 1);

  return {
    shouldRun,
    isMultiApp,
    isRecommendationOrSynthesis: isEntityQaFollowUp ? false : isRec || isMultiApp,
    ...(anchorQuery ? { anchorQuery } : {}),
    ...(broadCity ? { broadCity } : {}),
    temporalTarget,
    ...(targetDateLabelZh ? { targetDateLabelZh } : {}),
    ...(targetDateLabelEn ? { targetDateLabelEn } : {}),
    calls,
  };
}

/**
 * Builds an axis-aligned lat/lng bounding box of `radiusKm` around `anchor`.
 */
export function buildGeofenceBbox(
  anchor: { lat: number; lng: number },
  radiusKm = 15,
): GeoBoundingBox {
  const latDelta = radiusKm / 111.32;
  const cosLat = Math.max(0.2, Math.cos((anchor.lat * Math.PI) / 180));
  const lngDelta = radiusKm / (111.32 * cosLat);
  return {
    minLat: Number((anchor.lat - latDelta).toFixed(5)),
    maxLat: Number((anchor.lat + latDelta).toFixed(5)),
    minLng: Number((anchor.lng - lngDelta).toFixed(5)),
    maxLng: Number((anchor.lng + lngDelta).toFixed(5)),
  };
}

/**
 * Returns true if `point` lies within `maxRadiusKm` of `anchor`.
 */
export function isWithinGeofence(
  anchor: { lat: number; lng: number },
  point: { lat: number; lng: number },
  maxRadiusKm = 15,
): boolean {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return false;
  return haversineDistanceKm(anchor, point) <= maxRadiusKm;
}

/**
 * Returns true when `point` falls inside the given spatial bounding box.
 */
export function isWithinSpatialBounds(
  point: { lat: number; lng: number },
  bbox: GeoBoundingBox,
): boolean {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return false;
  return (
    point.lat >= bbox.minLat &&
    point.lat <= bbox.maxLat &&
    point.lng >= bbox.minLng &&
    point.lng <= bbox.maxLng
  );
}

/**
 * Resolves adaptive parent-child spatial bounds directly from the geocoder's native
 * `bbox` (or smooth `placeType` envelope when only a point is available).
 */
export function resolveAnchorSpatialBounds(anchor: ResearchAnchor): {
  bbox: GeoBoundingBox;
  maxRadiusKm: number;
  source: "native-bbox" | "type-envelope";
} {
  return deriveAdaptiveSpatialBounds(anchor);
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
  /^(?:杭州|北京|上海|广州|深圳|南京|成都|苏州|浙江|中国|活动|攻略|推荐|打卡|市集|集市|商场|商圈|酒店|饭店|餐厅|咖啡|公园|广场|中心|景区|地图|天气|小红书|知乎|网易|搜狐|头条|本地宝|携程|大众点评|微信|微博|视频|图片|合集|大全|汇总|指南)$/;

const CN_VENUE_ENTITY_RE =
  /[\u4e00-\u9fff]{2,8}(?:大食堂|食堂|餐厅|食府|饭店|广场|购物中心|中心|商业街|步行街|文化街|老街|古街|艺术区|创意园|文创园|美术馆|博物馆|科技馆|海洋馆|艺术中心|文化广场|大剧院|音乐厅|古镇|乐园|湿地|动物园|植物园|公园|滑雪场|温泉|医院|书店|大厦|天地|市集|(?:银泰(?:in\d+|城)?|万象(?:城|汇|天地)|大悦城|太古(?:里|汇)|万达广场|恒隆广场|印象城|天街|合生汇))/g;

const BRACKETED_VENUE_RE = /【([\u4e00-\u9fffA-Za-z0-9·\s]{2,18})】/g;

const EN_VENUE_ENTITY_RE =
  /\b([A-Z][a-zA-Z0-9'-]+(?:\s+[A-Z][a-zA-Z0-9'-]+){1,3}\s+(?:Park|Square|Mall|Center|Centre|Market|Museum|Temple|Garden|Tower|Street|District|Plaza|Gallery|Hospital|Hall|Library))\b/g;

function normalizeVenueName(raw: string, anchorLabel?: string): string | null {
  let cleaned = raw
    .replace(/^(?:不妨来|不妨去|推荐来|推荐去|可以去|可以来|打卡|逛逛|来到|前往|位于|就在|就在这)/, "")
    .replace(/^[的在去到逛游这那于]/, "")
    .replace(/[的地得]$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/^福士/.test(cleaned)) cleaned = "来" + cleaned;
  // Never emit truncated landmark names (e.g. "西溪湿" missing trailing "地")
  if (/湿地$/.test(raw) && !/湿地$/.test(cleaned)) cleaned += "地";
  if (/(?:西溪湿|植物|博物|美术|图书|科技|海洋|大剧|步行|商业|购物)$/.test(cleaned)) {
    return null;
  }
  if (/(?:各大|多个|所有|全部|热门|知名)(?:购物中心|商场|商圈|景点|公园)/.test(cleaned)) {
    return null;
  }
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
  // 1. Outdoor nature/historic landmarks first
  if (/湿地|公园|植物园|动物园|寺|塔|老街|古街|古镇|park|garden|wetland|temple/i.test(name)) {
    return { kind: "outdoor", categoryZh: "户外打卡 / 漫步", categoryEn: "Outdoor Walk / Landmark" };
  }
  // 2. Indoor dining, malls, cultural venues, hospitals
  if (/食堂|餐厅|食府|饭店|商场|百货|购物中心|银泰|万象|大悦城|万达|恒隆|中心|大厦|酒店|美术馆|博物馆|大剧院|书店|咖啡|医院|canteen|dining|restaurant|mall|museum|gallery|hotel|cafe|hospital/i.test(name)) {
    return /食堂|餐厅|食府|饭店|canteen|dining|restaurant/i.test(name)
      ? { kind: "indoor", categoryZh: "餐饮 / 餐厅", categoryEn: "Dining / Restaurant" }
      : { kind: "indoor", categoryZh: "室内场馆 / 商圈", categoryEn: "Indoor Venue / Mall" };
  }
  // 3. Mixed cultural districts / markets
  if (/天地|市集|创意园|文创园|街区|market|district/i.test(name)) {
    return { kind: "mixed", categoryZh: "综合街区 / 市集", categoryEn: "Mixed District / Market" };
  }
  // 4. Scenic walking/waterfront landmarks (only when name refers to the outdoor feature itself)
  if (/(?:步行街|山|湖)$|\b(?:lake|street|mountain)\b/i.test(name)) {
    return { kind: "outdoor", categoryZh: "户外打卡 / 漫步", categoryEn: "Outdoor Walk / Landmark" };
  }
  const hay = `${name} ${highlights}`;
  if (/美术馆|博物馆|商场|购物中心|大剧院|书店|咖啡|餐厅|食堂|mall|museum|gallery|cafe|restaurant/i.test(hay)) {
    return { kind: "indoor", categoryZh: "室内场馆 / 商圈", categoryEn: "Indoor Venue / Mall" };
  }
  if (/公园|湿地|步行街|老街|景区|park|lake|garden/i.test(hay)) {
    return { kind: "outdoor", categoryZh: "户外打卡 / 漫步", categoryEn: "Outdoor Walk / Landmark" };
  }
  return { kind: "mixed", categoryZh: "综合推荐", categoryEn: "Featured Spot" };
}

function weatherFitForVenue(
  kind: "indoor" | "outdoor" | "mixed",
  targetDay?: WeatherDaySummary,
): { zh: string; en: string } | null {
  if (!targetDay) {
    return null;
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
    const topNames = prefetched.recommendations.slice(0, 3).map((r) => r.title || r.name);
    const hasSpatial = Boolean(
      prefetched.anchor ||
        prefetched.recommendations.some(
          (r) => typeof r.lat === "number" && typeof r.lng === "number",
        ),
    );
    if (hasSpatial) {
      partsZh.push(
        `结合参考资料与地理位置，为你整理了 ${prefetched.recommendations.length} 个精选地点（含${topNames.join("、")}）。`,
      );
      partsEn.push(
        `Curated ${prefetched.recommendations.length} nearby picks (including ${topNames.join(", ")}) with location details.`,
      );
    } else {
      partsZh.push(
        `已为你整理 ${prefetched.recommendations.length} 个精选方案（含${topNames.join("、")}），支持参数对比与详情查看。`,
      );
      partsEn.push(
        `Curated ${prefetched.recommendations.length} structured options (including ${topNames.join(", ")}) with key specs and trade-offs.`,
      );
    }
  } else if (prefetched.guides.length > 0) {
    partsZh.push(`已收集 ${prefetched.guides.length} 条参考来源，供生成结构化方案使用。`);
    partsEn.push(`Gathered ${prefetched.guides.length} reference sources for synthesis.`);
  }

  return {
    zh: smartTruncate(partsZh.join(" "), 160),
    en: smartTruncate(partsEn.join(" "), 160),
  };
}

/**
 * Formats a quality-first Cross-App Research Dossier (~4,000–7,500 chars budget)
 * for injection into the dynamic prompt suffix (never the static prefix!).
 */
export function formatCrossAppDossier(
  prefetched: CrossAppPrefetchedData,
  lang: "en" | "zh",
  maxChars = 7500,
): string {
  const lines: string[] = [];
  lines.push(
    lang === "zh"
      ? "=== 跨应用实时检索资料（仅供后端综合提炼，请基于以下已验证事实直接生成高质感互动视图，切勿原样堆砌网页抓取文本或广告） ==="
      : "=== Verified Cross-App Research Dossier (backend evidence only; synthesize crisp interactive cards directly and NEVER paste raw web scrapes) ===",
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
    lines.push("[Curated Picks & Distances]");
    for (const rec of prefetched.recommendations.slice(0, 8)) {
      const dist =
        typeof rec.distanceKm === "number"
          ? ` | ${rec.distanceKm}km ${rec.directionZh ?? rec.directionEn ?? ""}`
          : "";
      const fit = rec.contextFit || rec.weatherFitZh || rec.weatherFitEn || "";
      const summary = rec.summary || rec.highlights;
      lines.push(
        `- ${rec.title || rec.name} (${rec.category}${dist}${fit ? ` | ${fit}` : ""}): ${summary.slice(0, 120)}`,
      );
    }
  }

  if (prefetched.guides.length > 0) {
    lines.push("[Cleaned Community Guides & Excerpts (Backend Evidence)]");
    for (const g of prefetched.guides.slice(0, 8)) {
      const excerpt = cleanLeadGenText(g.contentExcerpt || g.snippet)
        .replace(/\s+/g, " ")
        .slice(0, 720);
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
  cmd: Pick<Command, "text" | "today" | "lang" | "app" | "surfaceContext">,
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

  const hop1StartedAt = Date.now();
  const anchorLabel = plan.anchorQuery || plan.broadCity || "";
  if (plan.calls.some((c) => c.role === "weather")) {
    opts.onProgress?.({
      id: "research:weather",
      stage: "weather",
      kind: "research",
      status: "running",
      label: anchorLabel
        ? `Checking weather for ${anchorLabel}…`
        : "Checking live weather forecast…",
      labelZh: anchorLabel
        ? `正在查询${anchorLabel}天气…`
        : "正在查询实时天气预报…",
      startedAt: hop1StartedAt,
      plugins: ["weather"],
    });
  }
  if (plan.calls.some((c) => c.role === "guides" || c.role === "web" || c.role === "shopping")) {
    const hasSocial = plan.calls.some((c) => c.role === "guides");
    opts.onProgress?.({
      id: "research:sources",
      stage: "guides",
      kind: "research",
      status: "running",
      label: hasSocial
        ? "Searching community reviews & guides…"
        : "Gathering live specs & reference sources…",
      labelZh: hasSocial
        ? "正在检索社区评价与实用攻略…"
        : "正在检索实时参数与参考资料…",
      startedAt: hop1StartedAt,
      plugins: plan.calls
        .filter((c) => c.role === "guides" || c.role === "web" || c.role === "shopping")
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
      const top = (m.items ?? []).find(
        (it) =>
          Number.isFinite(it.lat) &&
          Number.isFinite(it.lng) &&
          !conflictsWithTargetCity(it.address, plan.broadCity),
      );
      if (top) {
        anchor = {
          label: plan.anchorQuery || top.name,
          displayName:
            plan.broadCity && !top.name.includes(plan.broadCity)
              ? `${plan.broadCity} · ${top.name}`
              : top.name,
          lat: top.lat,
          lng: top.lng,
          ...(plan.broadCity ? { city: plan.broadCity } : {}),
          ...(top.bbox ? { bbox: top.bbox } : {}),
          ...(top.placeType || top.category
            ? { placeType: top.placeType || top.category }
            : {}),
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
        // Hard anti-spam hygiene before evidence enters the Research Dossier
        if (isSeoMultiPipeTitle(it.title)) continue;
        if (isLeadGenSpamText(it.title) || isLeadGenSpamText(it.snippet)) continue;
        if (it.contentExcerpt && countLeadGenSpamSignals(it.contentExcerpt) >= 2) continue;
        const cleanSnippet = cleanLeadGenText(it.snippet);
        const cleanExcerpt = it.contentExcerpt ? cleanLeadGenText(it.contentExcerpt) : undefined;
        if (!rawGuides.some((g) => g.url === it.url)) {
          rawGuides.push({
            title: it.title,
            url: it.url,
            snippet: cleanSnippet || it.snippet,
            ...(cleanExcerpt ? { contentExcerpt: cleanExcerpt } : {}),
            source: it.source || r.call.pluginId,
            ...(it.publishedAt ? { publishedAt: it.publishedAt } : {}),
            ...(it.imageUrl ? { imageUrl: it.imageUrl } : {}),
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

  // ==================== HOP 1 FINDINGS TELEMETRY ====================
  const hop1FinishedAt = Date.now();
  const targetDay = pickTargetWeatherDay(weather, plan.temporalTarget);
  if (weather) {
    const tempChip =
      targetDay &&
      typeof targetDay.tempMin === "number" &&
      typeof targetDay.tempMax === "number"
        ? `${Math.round(targetDay.tempMin)}°C–${Math.round(targetDay.tempMax)}°C`
        : typeof weather.current?.temperature === "number"
          ? `${Math.round(weather.current.temperature)}°C`
          : undefined;
    const condEn = targetDay?.condition || weather.current?.condition || "";
    const condZh = targetDay?.conditionZh || weather.current?.conditionZh || condEn;
    const cityLabel = weather.city || anchorLabel;
    opts.onProgress?.({
      id: "research:weather",
      stage: "weather",
      kind: "research",
      status: "done",
      label: cityLabel ? `Weather checked for ${cityLabel}` : "Live weather checked",
      labelZh: cityLabel ? `已获取${cityLabel}实时天气` : "已获取实时天气",
      detail: [cityLabel, tempChip, condEn].filter(Boolean).join(" · ") || undefined,
      detailZh: [cityLabel, tempChip, condZh].filter(Boolean).join(" · ") || undefined,
      chips: [tempChip, condEn].filter((v): v is string => Boolean(v)),
      chipsZh: [tempChip, condZh].filter((v): v is string => Boolean(v)),
      startedAt: hop1StartedAt,
      finishedAt: hop1FinishedAt,
      durationMs: Math.max(0, hop1FinishedAt - hop1StartedAt),
      plugins: ["weather"],
    });
  }
  if (rawGuides.length > 0) {
    const domainChips: string[] = [];
    for (const g of rawGuides) {
      try {
        const host = new URL(g.url).hostname.replace(/^www\./, "");
        if (host && !domainChips.includes(host)) domainChips.push(host);
      } catch {
        /* ignore invalid url */
      }
      if (domainChips.length >= 2) break;
    }
    const topTitles = rawGuides
      .slice(0, 2)
      .map((g) => g.title)
      .filter(Boolean)
      .join(" · ");
    opts.onProgress?.({
      id: "research:sources",
      stage: "guides",
      kind: "research",
      status: "done",
      label: `Collected ${rawGuides.length} reference source${rawGuides.length > 1 ? "s" : ""}`,
      labelZh: `已检索 ${rawGuides.length} 篇参考来源`,
      detail: topTitles || undefined,
      detailZh: topTitles || undefined,
      chips: [`${rawGuides.length} sources`, ...domainChips],
      chipsZh: [`${rawGuides.length} 个来源`, ...domainChips],
      startedAt: hop1StartedAt,
      finishedAt: hop1FinishedAt,
      durationMs: Math.max(0, hop1FinishedAt - hop1StartedAt),
      plugins: sources.map((s) => s.pluginId),
    });
  }

  // ==================== HOP 2: CROSS-APP ASSOCIATIVE VENUE & DISTANCE ENRICHMENT ====================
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
      const spatialBounds = resolveAnchorSpatialBounds(anchor);
      const maxRadiusKm = spatialBounds.maxRadiusKm;
      const bbox = spatialBounds.bbox;
      const anchorPrefix =
        anchor.label && anchor.label !== plan.broadCity ? anchor.label : undefined;

      const enrichedVenues = await Promise.all(
        candidates.map(async (cand, idx): Promise<ResearchVenueRecommendation> => {
          const io = classifyVenueIndoorOutdoor(cand.name, cand.snippet);
          const fit = weather ? weatherFitForVenue(io.kind, targetDay) : null;
          const queryText =
            anchorPrefix && !cand.name.includes(anchorPrefix)
              ? `${anchorPrefix} ${cand.name}`
              : plan.broadCity && !cand.name.includes(plan.broadCity)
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
                    limit: 3,
                    near: { lat: anchor!.lat, lng: anchor!.lng },
                    bbox,
                  },
                },
                hop2Signal,
                env,
              )) as { items?: PlaceSearchItem[] };
              return (res.items ?? []).find((it) => {
                if (!Number.isFinite(it.lat) || !Number.isFinite(it.lng)) return false;
                if (isGenericCityCentroidHit(it, plan.broadCity)) return false;
                if (conflictsWithTargetCity(it.address, plan.broadCity)) return false;
                if (!isWithinSpatialBounds({ lat: it.lat, lng: it.lng }, bbox)) return false;
                const d = haversineDistanceKm(anchor!, { lat: it.lat, lng: it.lng });
                return d >= 0.02 && d <= maxRadiusKm;
              });
            };
            let hit = await tryGeocode(queryText);
            if (!hit && plan.broadCity && anchorPrefix) {
              hit = await tryGeocode(`${plan.broadCity} ${cand.name}`);
            }
            if (hit) {
              const distanceKm = haversineDistanceKm(anchor!, {
                lat: hit.lat,
                lng: hit.lng,
              });
              const dir = cardinalDirection(anchor!, { lat: hit.lat, lng: hit.lng });
              const prox = buildProximityLabels(anchor!.label, distanceKm, dir);
              const cleanSummary = sanitizeCardMicroCopy(
                cand.snippet,
                cand.sourceTitle,
              );
              return sanitizeCuratedPAppItem(
                {
                  id: `rec-${idx + 1}`,
                  title: cand.name,
                  name: cand.name,
                  placeQuery: queryText,
                  category: cmd.lang === "zh" ? io.categoryZh : io.categoryEn,
                  summary: cleanSummary,
                  highlights: cleanSummary,
                  detailHighlights: cand.snippet ? [cleanLeadGenText(cand.snippet).slice(0, 120)] : [],
                  lat: hit.lat,
                  lng: hit.lng,
                  ...(hit.address ? { address: hit.address } : {}),
                  distanceKm,
                  directionZh: dir.zh,
                  directionEn: dir.en,
                  proximityLabelZh: prox.zh,
                  proximityLabelEn: prox.en,
                  ...(fit
                    ? {
                        contextFit: cmd.lang === "zh" ? fit.zh : fit.en,
                        weatherFitZh: fit.zh,
                        weatherFitEn: fit.en,
                      }
                    : {}),
                  environment: io.kind,
                  indoorOutdoor: io.kind,
                  sourceTitle: cand.sourceTitle,
                  sourceUrl: cand.sourceUrl,
                },
                idx,
                cmd.lang,
              );
            }
          } catch {
            /* non-fatal: honestly keep coordinates empty when no verified geocoding match exists */
          }

          const cleanSummary = sanitizeCardMicroCopy(cand.snippet, cand.sourceTitle);
          return sanitizeCuratedPAppItem(
            {
              id: `rec-${idx + 1}`,
              title: cand.name,
              name: cand.name,
              placeQuery: queryText,
              category: cmd.lang === "zh" ? io.categoryZh : io.categoryEn,
              summary: cleanSummary,
              highlights: cleanSummary,
              detailHighlights: cand.snippet ? [cleanLeadGenText(cand.snippet).slice(0, 120)] : [],
              ...(fit
                ? {
                    contextFit: cmd.lang === "zh" ? fit.zh : fit.en,
                    weatherFitZh: fit.zh,
                    weatherFitEn: fit.en,
                  }
                : {}),
              environment: io.kind,
              indoorOutdoor: io.kind,
              sourceTitle: cand.sourceTitle,
              sourceUrl: cand.sourceUrl,
            },
            idx,
            cmd.lang,
          );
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

  // R73: Never surface raw SERP article titles ("The Best ... of 2026") as fake
  // candidate cards! Raw web articles remain strictly in `prefetched.guides` as
  // source evidence for the Agent's structured PApp synthesis and Sources footer.

  // If ZERO useful facts were retrieved across all plugins (and no spatial anchor was found), skip attaching empty dossier
  if (
    !weather &&
    !anchor &&
    rawGuides.length === 0 &&
    recommendations.length === 0 &&
    extraNotes.length === 0
  ) {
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
  if (prefetched.recommendations.length > 0) {
    prefetched.composition = synthesizeDefaultComposition({
      headline: prefetched.headline || anchor?.displayName || smartTruncate(cmd.text, 32),
      takeaway: cmd.lang === "zh" ? takeaways.zh : takeaways.en,
      items: prefetched.recommendations,
      hasSpatialCoords: prefetched.recommendations.some(
        (r) => typeof r.lat === "number" && typeof r.lng === "number",
      ),
      lang: cmd.lang,
    });
  }
  const polishedPrefetched = signResearchMediaUrls(
    dedupePAppCopy(prefetched, { userPrompt: cmd.text, lang: cmd.lang }),
    env,
  );

  const coordCount = polishedPrefetched.recommendations.filter(
    (r) => typeof r.lat === "number" && typeof r.lng === "number",
  ).length;
  if (coordCount > 0) {
    const enrichNow = Date.now();
    opts.onProgress?.({
      id: "research:enrich",
      stage: "enrich",
      kind: "research",
      status: "done",
      label: `Verified ${coordCount} map coordinate${coordCount > 1 ? "s" : ""}`,
      labelZh: `已核验 ${coordCount} 个地点坐标`,
      chips: [`${coordCount} locations`, "Coordinates verified"],
      chipsZh: [`${coordCount} 个地点`, "坐标已核验"],
      startedAt: hop1FinishedAt,
      finishedAt: enrichNow,
      durationMs: Math.max(0, enrichNow - hop1FinishedAt),
      plugins: ["maps-routing"],
    });
  }

  opts.onProgress?.({
    id: "synthesize",
    stage: "synthesize",
    kind: "synthesis",
    status: "running",
    label: "Synthesizing unified cross-app recommendations…",
    labelZh: "正在整合多源信息并生成推荐界面…",
    plugins: uniqueSources.filter((s) => s.status === "ok").map((s) => s.pluginId),
  });

  const dossierText = formatCrossAppDossier(polishedPrefetched, cmd.lang);

  return {
    plan,
    prefetched: polishedPrefetched,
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
  const isSpatial = Boolean(
    prefetched.anchor ||
      prefetched.recommendations.some(
        (r) =>
          typeof r.lat === "number" ||
          Boolean(r.proximityLabelEn) ||
          Boolean(r.proximityLabelZh),
      ),
  );
  const shortAnchor = isSpatial
    ? smartTruncate(
        (prefetched.anchor?.city || prefetched.anchor?.label || "")
          .replace(/[\p{Cc}\p{Cf}<>]/gu, "")
          .trim(),
        12,
      )
    : "";
  const rawHeadline = (prefetched.headline || "")
    .replace(/[\p{Cc}\p{Cf}<>]/gu, "")
    .trim();
  const title =
    (rawHeadline && rawHeadline.length >= 2 && smartTruncate(rawHeadline, 24)) ||
    (prefetched.weather
      ? lang === "zh"
        ? smartTruncate(`${shortAnchor ? `${shortAnchor}` : ""}周边活动与出行推荐`, 24)
        : smartTruncate(`${shortAnchor ? `${shortAnchor} ` : ""}Activity & Weather Picks`, 24)
      : isSpatial
        ? lang === "zh"
          ? smartTruncate(`${shortAnchor ? `${shortAnchor}` : ""}精选导览推荐`, 24)
          : smartTruncate(`${shortAnchor ? `${shortAnchor} ` : ""}Curated Local Guide`, 24)
        : lang === "zh"
          ? "精选对比方案"
          : "Curated Comparison");

  const categoryOpts = Array.from(
    new Set(prefetched.recommendations.map((r) => r.category).filter(Boolean)),
  ).slice(0, 8);
  const safeCategories =
    categoryOpts.length >= 2
      ? categoryOpts
      : lang === "zh"
        ? ["精选推荐", "热门备选"]
        : ["Top Pick", "Alternative"];

  const fitOpts = Array.from(
    new Set(
      prefetched.recommendations
        .map((r) =>
          prefetched.weather
            ? (lang === "zh" ? r.weatherFitZh : r.weatherFitEn) || r.contextFit
            : r.bestFor || r.contextFit,
        )
        .filter((v): v is string => Boolean(v && v.trim())),
    ),
  ).slice(0, 8);

  const fields: Spec["fields"] = [
    {
      id: "name",
      label: isSpatial
        ? lang === "zh"
          ? "推荐地点"
          : "Recommended Spot"
        : lang === "zh"
          ? "候选方案"
          : "Option",
      type: "text",
      required: true,
      options: [],
    },
    {
      id: "category",
      label: lang === "zh" ? "类型" : "Category",
      type: "choice",
      required: true,
      options: safeCategories.map((o) => smartTruncate(o, 24)),
    },
  ];
  if (isSpatial) {
    fields.push({
      id: "distance",
      label: lang === "zh" ? "位置与方位" : "Location",
      type: "text",
      required: false,
      options: [],
    });
  } else if (prefetched.recommendations.some((r) => (r.specs?.length ?? 0) > 0)) {
    fields.push({
      id: "specs",
      label: lang === "zh" ? "核心参数" : "Key Specs",
      type: "text",
      required: false,
      options: [],
    });
  }
  if (prefetched.weather) {
    const safeWeatherOpts =
      fitOpts.length >= 2
        ? fitOpts
        : lang === "zh"
          ? ["室内舒适", "户外适宜"]
          : ["Indoor comfort", "Outdoor friendly"];
    fields.push({
      id: "weather_fit",
      label: lang === "zh" ? "天气适配" : "Weather Fit",
      type: "choice",
      required: false,
      options: safeWeatherOpts.map((o) => smartTruncate(o, 24)),
    });
  } else if (fitOpts.length >= 2) {
    fields.push({
      id: "best_for",
      label: lang === "zh" ? "适用场景" : "Best For",
      type: "choice",
      required: false,
      options: fitOpts.map((o) => smartTruncate(o, 24)),
    });
  }
  fields.push({
    id: "highlights",
    label: lang === "zh" ? "核心亮点" : "Highlights",
    type: "text",
    required: false,
    options: [],
  });

  return {
    title,
    layout: "cards",
    fields,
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
      [firstField]: (rec.title || rec.name).slice(0, 140),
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
      const rawFit = (lang === "zh" ? rec.weatherFitZh : rec.weatherFitEn) ?? rec.contextFit ?? "";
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
      values[notesField.id] = (rec.summary || rec.highlights).slice(0, 155);
    }
    return {
      id: rec.id || `research-rec-${i + 1}`,
      values,
    };
  });
}

function isGenericCityCentroidHit(
  hit: Pick<PlaceSearchItem, "name" | "category">,
  targetCity?: string,
): boolean {
  const cat = (hit.category || "").toLowerCase();
  if (cat === "locality" || cat === "city" || cat === "subregion" || cat === "region") {
    return true;
  }
  if (targetCity) {
    const n = hit.name.trim();
    if (n === targetCity || n === `${targetCity}市`) return true;
  }
  return false;
}

function conflictsWithTargetCity(address: string | undefined, targetCity?: string): boolean {
  if (!address || !targetCity) return false;
  if (address.includes(targetCity)) return false;
  for (const otherCity of CN_CITIES) {
    if (otherCity !== targetCity && address.includes(otherCity)) {
      return true;
    }
  }
  return false;
}

/**
 * Post-Curation Accurate Geolocation & Distance Binding:
 * Resolves coordinates for LLM-curated items using each item's clean `placeQuery`
 * constrained by the anchor's native geocoding bounding box (or adaptive hierarchy
 * envelope). If no reliable in-bounds match exists, coordinates remain honestly
 * empty rather than fabricating fake map pins.
 */
export async function enrichCuratedItemsWithGeolocation(
  items: readonly ResearchVenueRecommendation[],
  anchor: ResearchAnchor | undefined,
  opts: {
    broadCity?: string;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    maxRadiusKm?: number;
  } = {},
): Promise<ResearchVenueRecommendation[]> {
  if (!anchor || items.length === 0) return items.slice();
  const env = opts.env ?? process.env;
  const targetCity = opts.broadCity || anchor.city;
  const spatialBounds = resolveAnchorSpatialBounds(anchor);
  const maxRadiusKm = opts.maxRadiusKm ?? spatialBounds.maxRadiusKm;
  const bbox = opts.maxRadiusKm
    ? buildGeofenceBbox(anchor, opts.maxRadiusKm)
    : spatialBounds.bbox;
  const anchorPrefix =
    anchor.label && anchor.label !== targetCity ? anchor.label : undefined;
  const timeoutMs = opts.timeoutMs ?? 4500;
  const geoSignal = opts.signal
    ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  const resolved = await Promise.all(
    items.map(async (item): Promise<ResearchVenueRecommendation> => {
      // Skip non-spatial items
      if (item.environment === "general" && !item.placeQuery) return item;
      if (typeof item.lat === "number" && typeof item.lng === "number") {
        const distanceKm = haversineDistanceKm(anchor, { lat: item.lat, lng: item.lng });
        if (
          isWithinSpatialBounds({ lat: item.lat, lng: item.lng }, bbox) &&
          distanceKm <= maxRadiusKm
        ) {
          const dir = cardinalDirection(anchor, { lat: item.lat, lng: item.lng });
          const prox = buildProximityLabels(anchor.label, distanceKm, dir);
          return {
            ...item,
            distanceKm,
            directionZh: dir.zh,
            directionEn: dir.en,
            proximityLabelZh: prox.zh,
            proximityLabelEn: prox.en,
          };
        }
      }

      const venueTitle = (item.title || item.name || "").trim();
      const rawPlace = (item.placeQuery || venueTitle).trim();
      if (!rawPlace) return item;

      const queries: string[] = [];
      const pushQ = (q: string) => {
        const clean = q.replace(/\s+/g, " ").trim();
        if (clean && !queries.includes(clean)) queries.push(clean);
      };

      if (anchorPrefix) {
        if (venueTitle && !venueTitle.includes(anchorPrefix)) {
          pushQ(`${anchorPrefix} ${venueTitle}`);
        }
        if (!rawPlace.includes(anchorPrefix)) {
          pushQ(`${anchorPrefix} ${rawPlace}`);
        } else {
          pushQ(rawPlace);
        }
      }
      const prefixed =
        targetCity && !rawPlace.includes(targetCity)
          ? `${targetCity} ${rawPlace}`
          : rawPlace;
      pushQ(prefixed);
      if (item.addressHint) {
        pushQ(`${targetCity ?? ""} ${item.addressHint}`);
      }
      if (prefixed !== rawPlace) pushQ(rawPlace);

      try {
        for (const q of queries) {
          const res = (await invokeServicePlugin(
            {
              pluginId: "maps-routing",
              method: "search_places",
              op: "invoke",
              args: {
                query: q,
                limit: 3,
                near: { lat: anchor.lat, lng: anchor.lng },
                bbox,
              },
            },
            geoSignal,
            env,
          )) as { items?: PlaceSearchItem[] };

          const hit = (res.items ?? []).find((cand) => {
            if (!Number.isFinite(cand.lat) || !Number.isFinite(cand.lng)) return false;
            if (isGenericCityCentroidHit(cand, targetCity)) return false;
            if (conflictsWithTargetCity(cand.address, targetCity)) return false;
            if (!isWithinSpatialBounds({ lat: cand.lat, lng: cand.lng }, bbox)) return false;
            const d = haversineDistanceKm(anchor, { lat: cand.lat, lng: cand.lng });
            return d >= 0.02 && d <= maxRadiusKm;
          });

          if (hit) {
            const distanceKm = haversineDistanceKm(anchor, {
              lat: hit.lat,
              lng: hit.lng,
            });
            const dir = cardinalDirection(anchor, { lat: hit.lat, lng: hit.lng });
            const prox = buildProximityLabels(anchor.label, distanceKm, dir);
            return {
              ...item,
              lat: hit.lat,
              lng: hit.lng,
              ...(hit.address ? { address: hit.address } : {}),
              distanceKm,
              directionZh: dir.zh,
              directionEn: dir.en,
              proximityLabelZh: prox.zh,
              proximityLabelEn: prox.en,
            };
          }
        }
      } catch {
        /* non-fatal: keep coordinates honestly empty if no verified geocoding match exists */
      }

      // Honest empty coordinates: strip any unverified out-of-bounds lat/lng instead of fabricating pins
      const cleanItem = { ...item };
      delete cleanItem.lat;
      delete cleanItem.lng;
      return cleanItem;
    }),
  );

  return resolved;
}

/**
 * Builds a rich, quality-first PApp curation request (~4,000–7,500 chars budget)
 * passing cleaned backend evidence, weather forecast, anchor location, and user preferences
 * to the active LLM Agent.
 */
export function buildPAppCurationRequest(
  cmd: Pick<Command, "text" | "today" | "lang" | "personal" | "surfaceContext" | "viewport" | "modelId" | "effort" | "localDir">,
  prefetched: CrossAppPrefetchedData,
  plan?: CrossAppResearchPlan,
): PAppCurationRequest {
  const evidenceBudget = 5600;
  let usedChars = 0;
  const evidence: PAppCurationRequest["evidence"] = [];

  for (let i = 0; i < Math.min(8, prefetched.guides.length); i += 1) {
    const g = prefetched.guides[i];
    const cleanBody = cleanLeadGenText(g.contentExcerpt || g.snippet).replace(/\s+/g, " ");
    const remaining = Math.max(180, Math.min(820, evidenceBudget - usedChars));
    const excerpt = cleanBody.slice(0, remaining);
    if (!excerpt) continue;
    usedChars += excerpt.length;
    evidence.push({
      index: i,
      title: g.title.slice(0, 120),
      url: g.url,
      source: g.source,
      excerpt,
    });
    if (usedChars >= evidenceBudget) break;
  }

  const weatherSummary = prefetched.weather
    ? {
        city: prefetched.weather.city,
        unit: prefetched.weather.unit,
        current: prefetched.weather.current,
        today: prefetched.weather.today ?? prefetched.weather.daily?.[0],
        tomorrow: prefetched.weather.tomorrow ?? prefetched.weather.daily?.[1],
        daily: prefetched.weather.daily?.slice(0, 3),
      }
    : undefined;

  return {
    pappTask: "curate",
    lang: cmd.lang,
    query: cmd.text,
    today: cmd.today,
    ...(plan?.temporalTarget ? { temporalTarget: plan.temporalTarget } : {}),
    ...(cmd.lang === "zh" && prefetched.targetDateLabelZh
      ? { targetDateLabel: prefetched.targetDateLabelZh }
      : prefetched.targetDateLabelEn
        ? { targetDateLabel: prefetched.targetDateLabelEn }
        : {}),
    ...(prefetched.anchor
      ? {
          anchor: {
            label: prefetched.anchor.label,
            displayName: prefetched.anchor.displayName,
            ...(prefetched.anchor.city ? { city: prefetched.anchor.city } : {}),
            lat: prefetched.anchor.lat,
            lng: prefetched.anchor.lng,
          },
        }
      : {}),
    ...(weatherSummary ? { weather: weatherSummary } : {}),
    evidence,
    ...(prefetched.extraNotes?.length ? { extraNotes: prefetched.extraNotes.slice(0, 6) } : {}),
    ...(cmd.personal || cmd.surfaceContext?.uiChoices || cmd.viewport
      ? {
          userPreferences: {
            ...(cmd.personal?.soul ? { soul: cmd.personal.soul } : {}),
            ...(cmd.personal?.preferences ? { preferences: cmd.personal.preferences } : {}),
            ...(cmd.surfaceContext?.uiChoices ? { uiChoices: cmd.surfaceContext.uiChoices } : {}),
            ...(cmd.viewport ? { viewport: cmd.viewport } : {}),
          },
        }
      : {}),
    ...(cmd.modelId ? { modelId: cmd.modelId } : {}),
    effort: cmd.effort ?? "medium",
    ...(cmd.localDir ? { localDir: cmd.localDir } : {}),
  };
}

/**
 * Creates a clean, evidence-free CrossAppResearchResult shell for substantive
 * app-worthy intents when web research plugins are offline or returned no results,
 * allowing LLM structured PApp curation to synthesize rich interactive entities directly.
 */
export function createEmptyCurationContext(
  cmd: Pick<Command, "text" | "today" | "lang">,
): CrossAppResearchResult {
  const prefetched: CrossAppPrefetchedData = {
    version: 1,
    query: cmd.text,
    queriedAt: new Date().toISOString(),
    recommendations: [],
    guides: [],
    sources: [],
  };
  return {
    plan: {
      shouldRun: false,
      isMultiApp: false,
      isRecommendationOrSynthesis: true,
      temporalTarget: detectTemporalTarget(cmd.text).temporalTarget,
      calls: [],
    },
    prefetched,
    dossierText: "",
    executedQueries: [],
  };
}

/**
 * Runs LLM-driven semantic curation on clean multi-source evidence via the active
 * Agent, then binds accurate post-curation POI coordinates & Haversine distances
 * ONLY when a spatial anchor is present.
 */
export async function curatePAppWithProvider(
  provider: Pick<ModelProvider, "id" | "infer">,
  cmd: Command,
  research: CrossAppResearchResult,
  opts: {
    signal: AbortSignal;
    env?: NodeJS.ProcessEnv;
    reportUsage?: (header: string) => void;
    onProgress?: (update: ResearchProgressUpdate) => void;
    allowEvidenceFree?: boolean;
  },
): Promise<CrossAppPrefetchedData | null> {
  if (provider.id === "demo-stream") return null;
  const hasEvidence =
    research.prefetched.guides.length > 0 ||
    Boolean(research.prefetched.weather) ||
    Boolean(research.prefetched.anchor) ||
    Boolean(research.prefetched.extraNotes?.length);
  if (!hasEvidence && !opts.allowEvidenceFree) {
    return null;
  }

  opts.onProgress?.({
    stage: "synthesize",
    label: "Synthesizing interactive view…",
    labelZh: "正在生成结构化互动视图…",
    plugins: [provider.id],
  });

  const req: PAppCurationRequest = buildPAppCurationRequest(
    cmd,
    research.prefetched,
    research.plan,
  );

  let rawOutput: unknown;
  try {
    rawOutput = await provider.infer(req, opts.signal, opts.reportUsage);
  } catch {
    return null;
  }
  if (opts.signal.aborted) return null;

  const curated = parseLlmCurationOutput(
    rawOutput,
    research.prefetched.guides,
    cmd.lang,
  );
  if (!curated) return null;

  // Post-Curation Accurate Geolocation & Distance Binding (STRICTLY spatial intents only!)
  let enrichedRecs = curated.recommendations;
  if (research.prefetched.anchor) {
    opts.onProgress?.({
      stage: "enrich",
      label: "Resolving verified map coordinates & distances…",
      labelZh: "正在精准匹配推荐地点坐标与距离…",
      plugins: ["maps-routing"],
    });
    enrichedRecs = await enrichCuratedItemsWithGeolocation(
      curated.recommendations,
      research.prefetched.anchor,
      {
        broadCity: research.plan.broadCity || research.prefetched.anchor.city,
        signal: opts.signal,
        env: opts.env,
      },
    );
  } else {
    // Strip any accidental spatial fields on non-spatial tasks
    enrichedRecs = curated.recommendations.map((item) => {
      const cleaned = { ...item };
      delete cleaned.lat;
      delete cleaned.lng;
      delete cleaned.distanceKm;
      delete cleaned.proximityLabelZh;
      delete cleaned.proximityLabelEn;
      delete cleaned.directionZh;
      delete cleaned.directionEn;
      delete cleaned.weatherFitZh;
      delete cleaned.weatherFitEn;
      if (cleaned.environment !== "general") {
        cleaned.environment = "general";
        delete cleaned.indoorOutdoor;
      }
      return cleaned;
    });
  }

  // Ensure spatial items carry a concise weather-fit badge ONLY when live weather is present
  const targetDay = research.prefetched.weather
    ? pickTargetWeatherDay(research.prefetched.weather, research.plan.temporalTarget)
    : undefined;
  const withWeatherFit = enrichedRecs.map((item) => {
    if (
      !targetDay ||
      item.environment === "general" ||
      item.contextFit ||
      item.weatherFitZh ||
      item.weatherFitEn
    ) {
      return item;
    }
    const envKind =
      item.environment === "indoor" ||
      item.environment === "outdoor" ||
      item.environment === "mixed"
        ? item.environment
        : "mixed";
    const fit = weatherFitForVenue(envKind, targetDay);
    if (!fit) return item;
    return {
      ...item,
      contextFit: cmd.lang === "zh" ? fit.zh : fit.en,
      weatherFitZh: fit.zh,
      weatherFitEn: fit.en,
    };
  });

  // Non-blocking keyless public image enrichment + HMAC proxy signing (<= 2.2s)
  const finalRecs = await enrichAndSignPAppImages(withWeatherFit, {
    lang: cmd.lang,
    signal: opts.signal,
    env: opts.env,
    timeoutMs: 2_200,
  }).catch(() => withWeatherFit);

  // Drop accidental spatial-map blocks on non-spatial tasks
  const hasSpatialAnchor = Boolean(research.prefetched.anchor);
  const filteredBlocks = hasSpatialAnchor
    ? curated.composition.blocks
    : curated.composition.blocks.filter((b) => b.type !== "spatial-map");
  const finalComposition = {
    ...curated.composition,
    layoutTopology:
      !hasSpatialAnchor && curated.composition.layoutTopology === "split-explorer"
        ? ("comparison-arena" as const)
        : curated.composition.layoutTopology,
    blocks:
      filteredBlocks.length > 0
        ? filteredBlocks
        : synthesizeDefaultComposition({
            headline: curated.headline,
            takeaway: curated.takeaway,
            items: finalRecs,
            hasSpatialCoords: false,
            lang: cmd.lang,
          }).blocks,
  };

  const assembled: CrossAppPrefetchedData = {
    ...research.prefetched,
    headline: curated.headline,
    curatedByLlm: true,
    suggestedViewMode: hasSpatialAnchor ? curated.suggestedViewMode : "cards",
    suggestedSortBy: hasSpatialAnchor ? curated.suggestedSortBy : "recommended",
    recommendations: finalRecs,
    composition: finalComposition,
    ...(finalComposition.scenarioPicks?.length
      ? { scenarioPicks: finalComposition.scenarioPicks }
      : {}),
    ...(curated.paQuestions.length > 0 ? { paQuestions: curated.paQuestions } : {}),
    ...(curated.paNote ? { paNote: curated.paNote } : {}),
    ...(cmd.lang === "zh"
      ? { takeawayZh: curated.takeaway }
      : { takeawayEn: curated.takeaway }),
  };

  return signResearchMediaUrls(
    dedupePAppCopy(assembled, { userPrompt: cmd.text, lang: cmd.lang }),
    opts.env,
  );
}

/**
 * Dual-Actor PA Co-Operation:
 * Translates a follow-up user prompt on an active PApp into declarative `pappActions`
 * using the active LLM Agent, automatically geocoding any newly added spatial items.
 */
export async function actuatePAppWithProvider(
  provider: Pick<ModelProvider, "id" | "infer">,
  cmd: Command,
  opts: {
    signal: AbortSignal;
    env?: NodeJS.ProcessEnv;
    reportUsage?: (header: string) => void;
  },
): Promise<{
  pappActions: PAppAction[];
  assistantActionSummary: string;
  paQuestions?: PAQuestion[];
  paNote?: string;
} | null> {
  const pappState = cmd.surfaceContext?.pappState;
  if (!pappState || provider.id === "demo-stream") return null;

  const req: PAppActuationRequest = {
    pappTask: "actuate",
    lang: cmd.lang,
    text: cmd.text,
    today: cmd.today,
    pappState,
    ...(cmd.personal || cmd.surfaceContext?.uiChoices || cmd.viewport
      ? {
          userPreferences: {
            ...(cmd.personal?.soul ? { soul: cmd.personal.soul } : {}),
            ...(cmd.personal?.preferences ? { preferences: cmd.personal.preferences } : {}),
            ...(cmd.surfaceContext?.uiChoices ? { uiChoices: cmd.surfaceContext.uiChoices } : {}),
            ...(cmd.viewport ? { viewport: cmd.viewport } : {}),
          },
        }
      : {}),
    ...(cmd.modelId ? { modelId: cmd.modelId } : {}),
    ...(cmd.effort ? { effort: cmd.effort } : {}),
    ...(cmd.localDir ? { localDir: cmd.localDir } : {}),
  };

  let raw: unknown;
  try {
    raw = await provider.infer(req, opts.signal, opts.reportUsage);
  } catch {
    return null;
  }
  if (opts.signal.aborted) return null;

  const normalizedRaw =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? {
          ...(raw as Record<string, unknown>),
          paQuestions: "paQuestions" in raw ? (raw as Record<string, unknown>).paQuestions : [],
          paNote: "paNote" in raw ? (raw as Record<string, unknown>).paNote : null,
        }
      : raw;
  const parsed = llmPAppActuationSchema.safeParse(normalizedRaw);
  if (!parsed.success) return null;

  const anchor = pappState.anchor
    ? {
        label: pappState.anchor.label,
        displayName: pappState.anchor.label,
        lat: pappState.anchor.lat,
        lng: pappState.anchor.lng,
        ...(pappState.anchor.city ? { city: pappState.anchor.city } : {}),
      }
    : undefined;

  const normalizedActions: PAppAction[] = [];
  for (const act of parsed.data.actions) {
    if (act.type === "update_banner") {
      normalizedActions.push({
        type: "update_banner",
        ...(act.headline ? { headline: act.headline } : {}),
        ...(act.takeaway ? { takeaway: act.takeaway } : {}),
        ...(act.assistantActionSummary
          ? { assistantActionSummary: act.assistantActionSummary }
          : { assistantActionSummary: parsed.data.assistantActionSummary }),
      });
    } else if (act.type === "open_compare") {
      normalizedActions.push({
        type: "open_compare",
        ...(act.itemIds && act.itemIds.length > 0 ? { itemIds: act.itemIds } : {}),
      });
    } else if (act.type === "navigate_route") {
      normalizedActions.push({
        type: "navigate_route",
        screen: act.screen,
        ...(act.itemId ? { itemId: act.itemId } : {}),
        ...(act.travelMode ? { travelMode: act.travelMode } : {}),
        ...(act.itemIds && act.itemIds.length > 0 ? { itemIds: act.itemIds } : {}),
        ...(act.url ? { url: act.url } : {}),
        ...(act.title ? { title: act.title } : {}),
      });
    } else if (act.type === "upsert_items") {
      // Sanitize & auto-geocode any newly upserted spatial items
      const sanitizedItems = act.items.map((it, idx) =>
        sanitizeCuratedPAppItem(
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
          },
          idx,
          cmd.lang,
        ),
      );
      const geocoded = anchor
        ? await enrichCuratedItemsWithGeolocation(sanitizedItems, anchor, {
            broadCity: anchor.city,
            signal: opts.signal,
            env: opts.env,
          })
        : sanitizedItems;
      normalizedActions.push({
        type: "upsert_items",
        items: geocoded.map((g) => ({
          id: g.id,
          title: g.title || g.name,
          ...(g.placeQuery ? { placeQuery: g.placeQuery } : {}),
          ...(g.addressHint ? { addressHint: g.addressHint } : {}),
          category: g.category,
          ...(g.environment ? { environment: g.environment } : {}),
          summary: g.summary || g.highlights,
          ...(g.tags ? { tags: g.tags } : {}),
          ...(g.contextFit ? { contextFit: g.contextFit } : {}),
          ...(g.detailHighlights ? { highlights: g.detailHighlights } : {}),
          ...(g.bestTime ? { bestTime: g.bestTime } : {}),
          ...(g.tips ? { tips: g.tips } : {}),
          ...(typeof g.lat === "number" ? { lat: g.lat } : {}),
          ...(typeof g.lng === "number" ? { lng: g.lng } : {}),
          ...(typeof g.distanceKm === "number" ? { distanceKm: g.distanceKm } : {}),
          ...(g.directionZh ? { directionZh: g.directionZh } : {}),
          ...(g.directionEn ? { directionEn: g.directionEn } : {}),
          ...(g.proximityLabelZh ? { proximityLabelZh: g.proximityLabelZh } : {}),
          ...(g.proximityLabelEn ? { proximityLabelEn: g.proximityLabelEn } : {}),
        })),
      });
    } else {
      normalizedActions.push(act);
    }
  }

  // Ensure banner carries the transparent PA action summary if not explicitly set
  if (!normalizedActions.some((a) => a.type === "update_banner")) {
    normalizedActions.push({
      type: "update_banner",
      assistantActionSummary: parsed.data.assistantActionSummary,
    });
  }

  const paQuestions = normalizePaQuestions(parsed.data.paQuestions, cmd.lang).slice(0, 2);
  const paNote =
    paQuestions.length > 0 ? undefined : normalizePaNote(parsed.data.paNote, cmd.lang);
  return {
    pappActions: normalizedActions,
    assistantActionSummary: parsed.data.assistantActionSummary,
    ...(paQuestions.length > 0 ? { paQuestions } : {}),
    ...(paNote ? { paNote } : {}),
  };
}
