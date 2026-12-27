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
import {
  llmPAppActuationSchema,
  parseLlmCurationOutput,
} from "./pappLlmSchemas.ts";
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
  isCampusOrPark?: boolean;
  inCampusScope?: boolean;
  campusFullName?: string;
  fallbackAnchorCenter?: { lat: number; lng: number };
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
  /小红书|知乎|攻略|探店|打卡|推荐|好玩|可以玩|活动|市集|逛街|测评|避坑|种草|去哪|玩什么|美食|食堂|餐厅|饭店|聚餐|包厢|桌餐|咖啡|xiaohongshu|rednote|zhihu|guide|recommend|things to do|activities|events?|reviews?|spots|canteen|dining|restaurant/i;

const WEB_INFO_CUE_RE =
  /搜一下|搜一搜|搜索|查一下|查一查|查查|查询|最新|新闻|资讯|动态|活动|演出|展览|怎么玩|有什么|有哪些|在什么位置|在哪里|在哪儿|在哪|分布|search|look up|find|news|events?|latest|where|which/i;

const LOCAL_SPATIAL_CUE_RE =
  /附近|周边|一带|这边|周围|哪里|在哪|位置|地址|方位|分布|去哪|打卡|活动|好玩|可以玩|市集|景点|公园|商圈|商场|食堂|餐厅|饭店|医院|科室|场馆|体育馆|咖啡|路线|怎么走|导航|地图|距离|多远|校区|园区|大学|站|寺|湖|nearby|around|near|places|spots|visit|map|route|distance|campus|location|located|where/i;

const REAL_WORLD_VENUE_CUE_RE =
  /食堂|餐厅|饭店|饭馆|餐馆|聚餐|团建|包厢|包间|圆桌|桌餐|美食|小吃|咖啡|奶茶|火锅|烧烤|医院|科室|门诊|场馆|体育馆|图书馆|自习室|酒店|民宿|景点|公园|商圈|商场|店铺|校区|园区|科技园|产业园|大学|学院|canteen|dining hall|cafeteria|restaurant|group dining|hospital|clinic|venue|campus|park|mall|shop/i;

const DISCOVERY_OR_LOCATION_CUE_RE =
  /有哪些|有什么|哪几个|哪几家|哪家|哪个好|推荐|适合|支持|可以.*(?:聚餐|吃饭|玩|去|逛|看|订)|在什么位置|在哪里|在哪儿|在哪|分布|位置|地址|方位|附近|周边|怎么去|怎么走|路线|攻略|which|where|what.*(?:best|good|near|support)|recommend|suitable|location|located|around|nearby/i;

const OUTDOOR_TEMPORAL_WEATHER_CUE_RE =
  /明天|今天|后天|周末|户外|游玩|踏青|露营|徒步|赏花|野餐|圣诞|christmas|weekend|outdoor|tomorrow|today|picnic|hike/i;

const INDOOR_DINING_OR_FACILITY_ONLY_RE =
  /食堂|聚餐|包厢|圆桌|桌餐|科室|门诊|图书馆|自习室|canteen|cafeteria|dining hall/i;

const CAMPUS_OR_PARK_RE =
  /校区|大学|学院|园区|科技园|产业园|软件园|大学城|湿地|景区|公园|campus|university|college|park/i;

const IN_CAMPUS_SUB_POI_RE =
  /校内|校园|校区内|园区内|在学校的什么位置|在学校.*位置|分别在学校|食堂|教学楼|宿舍|图书馆|自习室|体育馆|实验楼|学院楼|行政楼|医务室|on[- ]campus|in[- ]campus|campus\s+(?:canteen|dining|cafeteria|building|library|gym)/i;

const SURROUNDING_CITY_OUTING_RE =
  /附近|周边|一带|圣诞|跨年|元旦|市集|全市|市区|商圈|商场|景点|游玩|around|nearby|city|christmas|market/i;

export const CAMPUS_GEOFENCE_RADIUS_KM = 3.5;

type KnownCampusEntry = {
  re: RegExp;
  fullName: string;
  city: string;
  center: { lat: number; lng: number };
};

const KNOWN_CAMPUS_ANCHORS: readonly KnownCampusEntry[] = [
  {
    re: /(?:浙江大学|浙大)?\s*紫金港(?:校区)?/,
    fullName: "浙江大学紫金港校区",
    city: "杭州",
    center: { lat: 30.3036, lng: 120.0865 },
  },
  {
    re: /(?:浙江大学|浙大)\s*玉泉(?:校区)?/,
    fullName: "浙江大学玉泉校区",
    city: "杭州",
    center: { lat: 30.2636, lng: 120.1235 },
  },
  {
    re: /(?:浙江大学|浙大)\s*西溪(?:校区)?/,
    fullName: "浙江大学西溪校区",
    city: "杭州",
    center: { lat: 30.2755, lng: 120.1436 },
  },
  {
    re: /(?:浙江大学|浙大)\s*华家池(?:校区)?/,
    fullName: "浙江大学华家池校区",
    city: "杭州",
    center: { lat: 30.2688, lng: 120.1972 },
  },
  {
    re: /(?:浙江大学|浙大)\s*之江(?:校区)?/,
    fullName: "浙江大学之江校区",
    city: "杭州",
    center: { lat: 30.1912, lng: 120.1239 },
  },
  {
    re: /(?:清华大学|清华)(?:校内|校区)?/,
    fullName: "清华大学",
    city: "北京",
    center: { lat: 40.003, lng: 116.3264 },
  },
  {
    re: /(?:北京大学|北大)(?:燕园|校区)?/,
    fullName: "北京大学",
    city: "北京",
    center: { lat: 39.9929, lng: 116.3059 },
  },
  {
    re: /(?:复旦大学|复旦)\s*邯郸(?:校区)?/,
    fullName: "复旦大学邯郸校区",
    city: "上海",
    center: { lat: 31.2989, lng: 121.5035 },
  },
  {
    re: /(?:上海交通大学|上交大?|交大)\s*闵行(?:校区)?/,
    fullName: "上海交通大学闵行校区",
    city: "上海",
    center: { lat: 31.0258, lng: 121.4368 },
  },
];

const SHOPPING_CUE_RE =
  /买什么|选购|比价|好价|性价比|商品|耳机|键盘|手机|电脑|笔记本|相机|背包|充电器|京东|淘宝|亚马逊|shopping|compare prices|best\s+(?:headphones|keyboard|laptop|phone)|buy/i;

const FX_CUE_RE =
  /汇率|换算|兑换|美元|日元|欧元|港币|英镑|\b(?:usd|cny|jpy|eur|gbp|hkd)\b|exchange rate/i;

const RESEARCH_KNOWLEDGE_CUE_RE =
  /\b(?:arxiv|paper|papers|wikipedia|wiki|github|hacker news|reddit)\b|论文|学术|维基百科|开源项目/i;

const MEDICAL_OR_ENTITY_FOLLOWUP_RE =
  /医生|专家|大夫|主任|教授|挂号|门诊|医院|科室|哪个医院|哪位医生|比较有经验|主刀|手术|治疗|怎么挂号|预约挂号|具体哪些|哪几位|哪家|doctors?|specialists?|surgeons?|hospital|clinic|appointment|how\s+to\s+book|which\s+(?:doctors?|hospitals?|ones?)/i;

const SHORT_REFERENTIAL_FOLLOWUP_RE =
  /^(?:具体|那|请问|还有|再问一下)?(?:哪些|哪位|哪家|哪个|怎么|如何|多少|什么|推荐|介绍|说说|讲讲|列举|who|which|what|how|where|any)/i;

const RECOMMENDATION_OR_SYNTHESIS_RE =
  /推荐|如何|怎么样|攻略|对比|比较|规划|方案|汇总|总结|整理|安排|有哪些|有什么.*(?:玩|活动|吃|逛|看|食堂|餐厅|推荐)|支持.*(?:聚餐|多人)|适合.*(?:聚餐|人)|在什么位置|recommend|suggest|compare|plan|itinerary|how is|what to do|things to do|which.*(?:canteen|restaurant|place|spot)/i;

export type FollowUpSearchContext = {
  isFollowUp: boolean;
  query: string;
  city?: string;
  entities: string[];
  topic?: string;
};

/**
 * Resolves entity-complete search queries for short/referential follow-up turns
 * (e.g., "具体哪些医生比较有经验呢？" on a PApp titled "主动脉瘤科普与上海就医推荐"
 * with answer mentioning 中山医院/长海医院/瑞金医院).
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

  // Extract named hospitals / clinics / organizations / bolded entities from prior turns
  const entitySet = new Set<string>();
  const addEntity = (raw: string) => {
    const clean = raw
      .replace(/^\*+|\*+$/g, "")
      .replace(/^(?:复旦大学附属|上海交通大学医学院附属|海军军医大学第一附属|同济大学附属|北京协和医学院)/, "")
      .replace(/[（()）\s]+$/g, "")
      .trim();
    if (clean.length < 2 || clean.length > 20) return;
    if (/^(?:上海推荐医院|挂号建议|就医建议|注意事项|推荐医院|核心要点|总结|医院推荐)$/.test(clean)) {
      return;
    }
    entitySet.add(clean);
  };

  const cnInstRe =
    /(?:复旦大学附属|上海交通大学医学院附属|海军军医大学第一附属|同济大学附属)?[\u4e00-\u9fff]{2,8}(?:医院|医学中心|血管外科|心外科|心脏中心|诊所)/g;
  for (const m of combinedHistory.matchAll(cnInstRe)) {
    addEntity(m[0]);
  }
  // Named short hospital forms inside parentheses e.g. （长海医院）
  const parenInstRe = /[（(]([\u4e00-\u9fff]{2,8}(?:医院|中心))[）)]/g;
  for (const m of combinedHistory.matchAll(parenInstRe)) {
    addEntity(m[1]);
  }
  // English proper institutions e.g. "Mayo Clinic", "Zhongshan Hospital"
  const enInstRe =
    /\b([A-Z][a-zA-Z'-]+(?:\s+[A-Z][a-zA-Z'-]+){1,3}\s+(?:Hospital|Clinic|Center|Centre|Institute|University))\b/g;
  for (const m of combinedHistory.matchAll(enInstRe)) {
    addEntity(m[1]);
  }

  // Extract core topic from PApp title (e.g., "主动脉瘤" from "主动脉瘤科普与上海就医推荐")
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
    (MEDICAL_OR_ENTITY_FOLLOWUP_RE.test(text) || SHORT_REFERENTIAL_FOLLOWUP_RE.test(text)) &&
    (!topic || !text.includes(topic));

  if (!needsSubjectResolution) {
    return { isFollowUp: false, query: text, city, entities, topic };
  }

  // Extract clean focus terms from follow-up prompt
  const focusTokens: string[] = [];
  const pushFocus = (tok: string) => {
    const clean = tok.trim();
    if (clean && !focusTokens.includes(clean)) focusTokens.push(clean);
  };
  if (/医生|大夫|专家|主任|教授|经验|主刀/.test(text)) {
    if (/主动脉|血管/.test(combinedHistory)) pushFocus("血管外科");
    pushFocus("专家");
    pushFocus("医生");
  } else if (/挂号|门诊|预约/.test(text)) {
    pushFocus("挂号");
    pushFocus("门诊");
  } else if (/费用|价格|多少钱|医保/.test(text)) {
    pushFocus("费用");
  } else if (/\b(?:doctors?|specialists?|surgeons?)\b/i.test(text)) {
    pushFocus("specialists");
    pushFocus("doctors");
  } else {
    const cleanFollow = sanitizeSearchQuery(text);
    for (const tok of cleanFollow.split(/\s+/).slice(0, 3)) {
      if (tok.length >= 2) pushFocus(tok);
    }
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
 * Returns true when a prompt asks for multi-intent synthesis, recommendations,
 * comparisons, or planning — and therefore MUST NOT be hijacked into a bare
 * single-plugin `discover(view=web)` search input shell.
 */
export function isCompoundOrRecommendationIntent(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  const isRealWorldVenueAsk =
    REAL_WORLD_VENUE_CUE_RE.test(clean) && DISCOVERY_OR_LOCATION_CUE_RE.test(clean);
  if (isRealWorldVenueAsk) return true;

  const domainHits = [
    WEATHER_CUE_RE.test(clean),
    SOCIAL_GUIDE_CUE_RE.test(clean),
    LOCAL_SPATIAL_CUE_RE.test(clean) &&
      /活动|玩|逛|吃|打卡|推荐|攻略|食堂|餐厅|聚餐|位置|events?|things to do|places|canteen|dining/i.test(
        clean,
      ),
    SHOPPING_CUE_RE.test(clean),
    FX_CUE_RE.test(clean),
    RESEARCH_KNOWLEDGE_CUE_RE.test(clean),
  ].filter(Boolean).length;

  if (domainHits >= 2) return true;
  if (
    RECOMMENDATION_OR_SYNTHESIS_RE.test(clean) &&
    (SOCIAL_GUIDE_CUE_RE.test(clean) || WEATHER_CUE_RE.test(clean) || LOCAL_SPATIAL_CUE_RE.test(clean))
  ) {
    return true;
  }
  // Multi-sentence compound prompts with question + follow-up action
  const sentenceParts = clean.split(/[？?！!。]+/).filter((s) => s.trim().length >= 3);
  if (
    sentenceParts.length >= 2 &&
    (WEATHER_CUE_RE.test(clean) || SOCIAL_GUIDE_CUE_RE.test(clean) || WEB_INFO_CUE_RE.test(clean))
  ) {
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
  isCampusOrPark?: boolean;
  inCampusScope?: boolean;
  campusFullName?: string;
  fallbackCenter?: { lat: number; lng: number };
} {
  const clean = text.trim();
  const isInCampusQuery =
    IN_CAMPUS_SUB_POI_RE.test(clean) && !SURROUNDING_CITY_OUTING_RE.test(clean);

  const matchKnownCampus = (hay: string): KnownCampusEntry | undefined =>
    KNOWN_CAMPUS_ANCHORS.find((c) => c.re.test(hay));

  // 1. Match Chinese "<City><specific landmark/campus/district>" patterns first (preserves exact city+landmark phrasing)
  for (const city of CN_CITIES) {
    const escaped = city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const compoundRe = new RegExp(
      `(${escaped}市?\\s*[\\u4e00-\\u9fffA-Za-z0-9]{2,14}?(?:校区|大学|学院|科技园|软件园|产业园|园区|公园|广场|中心|银泰|万象城|嘉里|来福士|天目里|寺|塔|湖|山|景区|古镇|博物|美术馆|体育|火车站|高铁站|机场|地铁站|步行街|商圈|老街|直街|区|县|镇))`,
    );
    const m = clean.match(compoundRe);
    if (m) {
      const anchor = cleanPlaceQuery(m[1]);
      if (anchor) {
        const known = matchKnownCampus(anchor);
        const isCampus = Boolean(known) || CAMPUS_OR_PARK_RE.test(anchor);
        return {
          anchorQuery: anchor,
          broadCity: city,
          ...(isCampus
            ? {
                isCampusOrPark: true,
                inCampusScope: isInCampusQuery,
                campusFullName: known?.fullName ?? anchor,
                ...(known ? { fallbackCenter: known.center } : {}),
              }
            : {}),
        };
      }
    }
  }

  // 1b. Well-known Chinese university campuses without explicit city prefix (e.g. "浙大紫金港")
  const knownCampus = matchKnownCampus(clean);
  if (knownCampus) {
    return {
      anchorQuery: knownCampus.fullName,
      broadCity: knownCampus.city,
      isCampusOrPark: true,
      inCampusScope: isInCampusQuery,
      campusFullName: knownCampus.fullName,
      fallbackCenter: knownCampus.center,
    };
  }

  // 2. Standalone well-known Chinese landmark/campus/park without city prefix
  const standaloneCn = clean.match(
    /((?:浙大|浙江大学|北大|北京大学|清华|清华大学|复旦|复旦大学|上交|上海交通大学|同济|南大|中大|武大|川大|西湖|天目里|静安寺|陆家嘴|外滩|三里屯|国贸|五道口|中关村|春熙路|太古里|解放碑|夫子庙|新街口|深圳湾|南山科技园|张江高科技园|中关村软件园)[\u4e00-\u9fff]{0,8}(?:校区|科技园|软件园|产业园|园区|公园|广场|中心|商圈|站)?)/,
  );
  if (standaloneCn) {
    const anchor = cleanPlaceQuery(standaloneCn[1]);
    const broadCity = CN_CITIES.find((c) => clean.includes(c));
    const fullAnchor =
      broadCity && !anchor.includes(broadCity) ? `${broadCity}${anchor}` : anchor;
    const isCampus = CAMPUS_OR_PARK_RE.test(fullAnchor);
    return {
      anchorQuery: fullAnchor,
      broadCity,
      ...(isCampus
        ? {
            isCampusOrPark: true,
            inCampusScope: isInCampusQuery,
            campusFullName: fullAnchor,
          }
        : {}),
    };
  }

  // 2b. Generic Chinese "<Name>校区" / "<Name>大学" / "<Name>科技园"
  const genericCampus = clean.match(
    /([\u4e00-\u9fff]{2,10}(?:校区|大学|学院|科技园|软件园|产业园|大学城))/,
  );
  if (genericCampus) {
    const anchor = cleanPlaceQuery(genericCampus[1]);
    const broadCity = CN_CITIES.find((c) => clean.includes(c));
    if (anchor) {
      return {
        anchorQuery: anchor,
        broadCity,
        isCampusOrPark: true,
        inCampusScope: isInCampusQuery,
        campusFullName: anchor,
      };
    }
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
      const isCampus = CAMPUS_OR_PARK_RE.test(place);
      return {
        anchorQuery: place,
        broadCity: words[0],
        ...(isCampus
          ? {
              isCampusOrPark: true,
              inCampusScope: isInCampusQuery,
              campusFullName: place,
            }
          : {}),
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
  if (/圣诞|平安夜|christmas/i.test(text)) {
    return { temporalTarget: "holiday", targetDateLabelZh: "圣诞季", targetDateLabelEn: "Christmas season" };
  }
  if (/跨年|元旦|new year/i.test(text)) {
    return { temporalTarget: "holiday", targetDateLabelZh: "跨年元旦", targetDateLabelEn: "New Year" };
  }
  return { temporalTarget: "general" };
}

function extractActivityFocusTerms(
  text: string,
  broadCity?: string,
  campusFullName?: string,
): string {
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

  if (campusFullName) {
    push(campusFullName);
  } else if (broadCity) {
    push(broadCity);
  }

  // Pull high-signal event/holiday/activity/campus/dining words explicitly if present
  const highSignal = (withoutWeather || text).match(
    /食堂|餐厅|饭店|聚餐|多人聚餐|包厢|圆桌|桌餐|位置|分布|圣诞节?|平安夜|跨年|元旦|市集|集市|活动|展览|演出|音乐会|灯展|滑雪|温泉|赏花|探店|美食|咖啡|夜市|酒吧|游乐园|打卡|周末|约会|亲子|医院|科室|canteen|dining|restaurant|christmas|market|events?|festival|exhibition|cafe|coffee|food|nightlife|weekend/gi,
  );
  if (highSignal) {
    for (const h of highSignal) {
      const norm = h === "圣诞节" ? "圣诞" : h;
      if (terms.length < 5) push(norm);
    }
  }

  // Preserve explicit group size like "8人"
  const groupSize = (withoutWeather || text).match(/\d{1,2}\s*人/);
  if (groupSize && terms.length < 5) {
    push(groupSize[0].replace(/\s+/g, ""));
  }

  // Add remaining short tokens from sanitized clause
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

  if (terms.length <= 1 && (campusFullName || broadCity)) {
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
  const isCampusOrPark = Boolean(ownLoc.isCampusOrPark);
  const inCampusScope = Boolean(ownLoc.inCampusScope);
  const campusFullName = ownLoc.campusFullName;
  const { temporalTarget, targetDateLabelZh, targetDateLabelEn } =
    detectTemporalTarget(text);
  const isMedicalOrQaFollowUp =
    followUpCtx.isFollowUp &&
    (MEDICAL_OR_ENTITY_FOLLOWUP_RE.test(text) ||
      cmd.surfaceContext?.taskKind === "decision") &&
    !WEATHER_CUE_RE.test(text) &&
    !SOCIAL_GUIDE_CUE_RE.test(text);
  const isRealWorldVenueAsk =
    !isMedicalOrQaFollowUp &&
    REAL_WORLD_VENUE_CUE_RE.test(text) &&
    DISCOVERY_OR_LOCATION_CUE_RE.test(text);
  const isRec = isMedicalOrQaFollowUp
    ? false
    : isRealWorldVenueAsk || isCompoundOrRecommendationIntent(text);

  // Weather is strictly ON-DEMAND: only when weather is asked, or when a date/outdoor outing is planned
  // (never force weather onto indoor campus/canteen/restaurant/facility location guides!)
  const wantsWeather =
    WEATHER_CUE_RE.test(text) ||
    Boolean(
      anchorQuery &&
        SOCIAL_GUIDE_CUE_RE.test(text) &&
        OUTDOOR_TEMPORAL_WEATHER_CUE_RE.test(text) &&
        !INDOOR_DINING_OR_FACILITY_ONLY_RE.test(text),
    );
  const wantsSocial =
    !isMedicalOrQaFollowUp &&
    (SOCIAL_GUIDE_CUE_RE.test(text) || isRealWorldVenueAsk);
  const wantsWeb =
    WEB_INFO_CUE_RE.test(text) ||
    isMedicalOrQaFollowUp ||
    isRealWorldVenueAsk ||
    (isRec && !SHOPPING_CUE_RE.test(text) && !RESEARCH_KNOWLEDGE_CUE_RE.test(text));
  const wantsMaps =
    !isMedicalOrQaFollowUp &&
    Boolean(anchorQuery) &&
    (LOCAL_SPATIAL_CUE_RE.test(text) || wantsSocial || isRealWorldVenueAsk);
  const wantsShopping = SHOPPING_CUE_RE.test(text);
  const wantsFx = FX_CUE_RE.test(text);
  const wantsArxiv = /\barxiv\b|论文|学术/i.test(text);
  const wantsWiki = /\bwiki(?:pedia)?\b|维基百科/i.test(text);

  const calls: PlannedPluginCall[] = [];
  const activityQuery = extractActivityFocusTerms(text, broadCity, campusFullName);

  // 1. Weather plugin
  if (wantsWeather && enabledMap.has("weather") && anchorQuery) {
    calls.push({
      pluginId: "weather",
      method: "forecast",
      args: { city: anchorQuery },
      role: "weather",
    });
  }

  // 2. Social guides (Xiaohongshu / Zhihu / lifestyle / campus guides)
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

  // 3. Web search (complementary activity/campus/dining search, context-aware follow-up, or fallback when social-guides disabled)
  if (
    enabledMap.has("web-search") &&
    ((wantsWeb && !wantsSocial) ||
      (wantsSocial && !enabledMap.has("social-guides")) ||
      (wantsSocial && isRec && Boolean(broadCity || campusFullName)))
  ) {
    const webQuery = isMedicalOrQaFollowUp
      ? followUpCtx.query
      : isCampusOrPark && campusFullName
        ? `${activityQuery} 位置 推荐`.replace(/\s+/g, " ").trim()
        : wantsSocial && broadCity
          ? `${activityQuery} 推荐 地点`.replace(/\s+/g, " ").trim()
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
    isMedicalOrQaFollowUp ||
    isRealWorldVenueAsk ||
    (isRec && calls.length >= 1) ||
    (wantsWeather && Boolean(anchorQuery) && calls.length >= 1);

  return {
    shouldRun,
    isMultiApp,
    isRecommendationOrSynthesis: isMedicalOrQaFollowUp ? false : isRec || isMultiApp,
    ...(anchorQuery ? { anchorQuery } : {}),
    ...(broadCity ? { broadCity } : {}),
    ...(isCampusOrPark ? { isCampusOrPark } : {}),
    ...(inCampusScope ? { inCampusScope } : {}),
    ...(campusFullName ? { campusFullName } : {}),
    ...(ownLoc.fallbackCenter ? { fallbackAnchorCenter: ownLoc.fallbackCenter } : {}),
    temporalTarget,
    ...(targetDateLabelZh ? { targetDateLabelZh } : {}),
    ...(targetDateLabelEn ? { targetDateLabelEn } : {}),
    calls,
  };
}

export function isCampusOrParkAnchor(anchor?: ResearchAnchor): boolean {
  if (!anchor) return false;
  if (anchor.inCampusScope === true) return true;
  if (anchor.inCampusScope === false) return false;
  if (anchor.isCampusOrPark) return true;
  return false;
}

/**
 * Builds an axis-aligned lat/lng bounding box of `radiusKm` around `anchor`.
 */
export function buildGeofenceBbox(
  anchor: { lat: number; lng: number },
  radiusKm = CAMPUS_GEOFENCE_RADIUS_KM,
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
  maxRadiusKm = CAMPUS_GEOFENCE_RADIUS_KM,
): boolean {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return false;
  return haversineDistanceKm(anchor, point) <= maxRadiusKm;
}

/**
 * Computes an honest, non-overlapping campus-zone reference coordinate strictly inside
 * the campus geofence when public OSM/ArcGIS lacks an individual canteen/building entry.
 * Uses authentic directional zone cues from the item's addressHint/summary/title.
 */
export function resolveCampusZoneCoordinate(
  anchor: ResearchAnchor,
  textHint: string,
  index: number,
): {
  lat: number;
  lng: number;
  zoneLabelZh: string;
  zoneLabelEn: string;
  distanceKm: number;
  dir: { zh: string; en: string };
} {
  const hint = textHint || "";
  // Determine bearing (radians, 0=East, PI/2=North) and base radius (km) from campus zone cues
  let bearingDeg = 45 + (index % 8) * 45;
  let radiusKm = 0.35 + (index % 3) * 0.14;
  let zoneLabelZh = "校内片区";
  let zoneLabelEn = "Campus zone";

  if (/临湖|启真湖|湖畔|文化广场|月牙楼|小剧场|中心/.test(hint)) {
    bearingDeg = 15 + ((index % 3) - 1) * 18;
    radiusKm = 0.28 + (index % 2) * 0.1;
    zoneLabelZh = "校内中区·启真湖畔";
    zoneLabelEn = "Central campus · Qizhen Lake";
  } else if (/西区|西门|西教学|银泉|澄月|蓝田|蒙民伟|求是大讲堂|留食|麦香|休闲/.test(hint)) {
    bearingDeg = 195 + ((index % 4) - 1.5) * 20;
    radiusKm = 0.45 + (index % 3) * 0.12;
    zoneLabelZh = "校内西区生活区";
    zoneLabelEn = "West campus living zone";
  } else if (/东区|东门|东教学|白沙|丹阳|青溪|大食堂|风味|东一|东二|东三|东四/.test(hint)) {
    bearingDeg = 350 + ((index % 4) - 1.5) * 20;
    radiusKm = 0.4 + (index % 3) * 0.12;
    zoneLabelZh = "校内东区生活/教学区";
    zoneLabelEn = "East campus zone";
  } else if (/北区|北门|北教学|紫云|碧峰|农生|医部|医学院|研究生/.test(hint)) {
    bearingDeg = 95 + ((index % 3) - 1) * 22;
    radiusKm = 0.55 + (index % 3) * 0.12;
    zoneLabelZh = "校内北区";
    zoneLabelEn = "North campus zone";
  } else if (/南区|南门|南大门|南华园|体育馆|游泳馆/.test(hint)) {
    bearingDeg = 270 + ((index % 3) - 1) * 22;
    radiusKm = 0.45 + (index % 2) * 0.12;
    zoneLabelZh = "校内南区";
    zoneLabelEn = "South campus zone";
  }

  const rad = ((bearingDeg % 360) * Math.PI) / 180;
  const cosLat = Math.max(0.2, Math.cos((anchor.lat * Math.PI) / 180));
  const dLat = (radiusKm * Math.sin(rad)) / 111.32;
  const dLng = (radiusKm * Math.cos(rad)) / (111.32 * cosLat);
  const lat = Number((anchor.lat + dLat).toFixed(5));
  const lng = Number((anchor.lng + dLng).toFixed(5));
  const distanceKm = haversineDistanceKm(anchor, { lat, lng });
  const dir = cardinalDirection(anchor, { lat, lng });
  return { lat, lng, zoneLabelZh, zoneLabelEn, distanceKm, dir };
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
  /(?:临湖餐厅|银泉餐厅|澄月餐厅|休闲餐厅|留食餐厅|麦香餐厅|风味餐厅|清真餐厅|民族餐厅|紫金港大食堂|东区大食堂|西区食堂|白沙餐厅|启真餐厅|湖滨银泰\s*in\s*77|湖滨银泰|城西银泰城?|武林银泰|杭州嘉里中心|嘉里中心|杭州来福士中心?|来福士中心|杭州万象城|万象城|天目里|杭州大厦|大悦城|远洋乐堤港|黄龙万科中心?|西湖天地|湖滨步行街|南宋御街|河坊街|小河直街|青芝坞|北山路?香格里拉(?:饭店|酒店)?|香格里拉饭店|西湖文化广场|钱江新城|杭州大剧院|西溪湿地|灵隐寺|法喜寺|白塔公园|植物园|武林广场|运河天地|良渚文化艺术中心|太古里|静安嘉里中心|新天地|环贸iapm|三里屯太古里|蓝色港湾|[\u4e00-\u9fff]{2,7}(?:大食堂|食堂|餐厅|食府|银泰(?:in\d+|城)?|万达广场|恒隆广场|嘉里中心|来福士(?:中心)?|万象(?:城|汇|天地)|印象城|龙湖天街|大悦城|合生汇|乐堤港|太古(?:里|汇)|香格里拉(?:饭店|酒店)?|购物中心|商业街|步行街|文化街|老街|古街|艺术区|创意园|文创园|美术馆|博物馆|科技馆|海洋馆|艺术中心|文化广场|大剧院|音乐厅|古镇|乐园|湿地|动物园|植物园|公园|滑雪场|温泉))/g;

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
  // 1. Distinct outdoor nature/temple/historic street landmarks first (never mislabel wetlands or temples as indoor!)
  if (/湿地|公园|植物园|动物园|灵隐|法喜|寺|塔|老街|古街|直街|白塔|青芝坞|古镇|park|garden|wetland|temple/i.test(name)) {
    return { kind: "outdoor", categoryZh: "户外打卡 / 漫步", categoryEn: "Outdoor Walk / Landmark" };
  }
  // 2. Indoor dining halls / malls / venues BEFORE generic "湖/山" so "临湖餐厅" & "湖滨银泰in77" are classified accurately as indoor!
  if (/食堂|餐厅|食府|银泰|嘉里中心|来福士|万象城|大厦|大悦城|乐堤港|购物中心|饭店|酒店|美术馆|博物馆|艺术中心|大剧院|书店|咖啡|canteen|dining|restaurant|mall|museum|gallery|hotel|cafe/i.test(name)) {
    return /食堂|餐厅|食府|canteen|dining|restaurant/i.test(name)
      ? { kind: "indoor", categoryZh: "校内餐厅 / 食堂", categoryEn: "Campus Dining / Restaurant" }
      : { kind: "indoor", categoryZh: "室内商圈 / 展演", categoryEn: "Indoor Mall / Venue" };
  }
  // 3. Mixed cultural districts / markets
  if (/天目里|太古里|天地|市集|创意园|文创园/i.test(name)) {
    return { kind: "mixed", categoryZh: "综合街区 / 市集", categoryEn: "Mixed District / Market" };
  }
  // 4. Other lake/mountain/walking street landmarks
  if (/西湖|步行街|山|湖|lake|street/i.test(name)) {
    return { kind: "outdoor", categoryZh: "户外打卡 / 漫步", categoryEn: "Outdoor Walk / Landmark" };
  }
  const hay = `${name} ${highlights}`;
  if (/美术馆|博物馆|商场|购物中心|大剧院|书店|咖啡|mall|museum|gallery|cafe/i.test(hay)) {
    return { kind: "indoor", categoryZh: "室内商圈 / 展演", categoryEn: "Indoor Mall / Venue" };
  }
  if (/公园|湿地|步行街|老街|景区|park|lake|garden/i.test(hay)) {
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
      ? "=== 跨应用实时检索资料（仅供后端综合提炼，请基于以下已验证事实直接生成高质感互动轻应用，切勿原样堆砌网页抓取文本或广告） ==="
      : "=== Verified Cross-App Research Dossier (backend evidence only; synthesize crisp interactive PApp cards directly and NEVER paste raw web scrapes) ===",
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
      const top = (m.items ?? []).find(
        (it) =>
          Number.isFinite(it.lat) &&
          Number.isFinite(it.lng) &&
          !conflictsWithTargetCity(it.address, plan.broadCity) &&
          (!plan.fallbackAnchorCenter ||
            haversineDistanceKm(plan.fallbackAnchorCenter, { lat: it.lat, lng: it.lng }) <= 8),
      );
      if (top) {
        anchor = {
          label: plan.campusFullName || plan.anchorQuery || top.name,
          displayName:
            plan.campusFullName ||
            (plan.broadCity && !top.name.includes(plan.broadCity)
              ? `${plan.broadCity} · ${top.name}`
              : top.name),
          lat: top.lat,
          lng: top.lng,
          ...(plan.broadCity ? { city: plan.broadCity } : {}),
          ...(plan.isCampusOrPark ? { isCampusOrPark: true } : {}),
          ...(plan.inCampusScope !== undefined ? { inCampusScope: plan.inCampusScope } : {}),
          ...(plan.campusFullName ? { campusFullName: plan.campusFullName } : {}),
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

  // If a known campus anchor was missed by live OSM/ArcGIS (or returned out-of-bounds), seed verified campus center
  if (!anchor && plan.fallbackAnchorCenter && plan.campusFullName) {
    anchor = {
      label: plan.campusFullName,
      displayName: plan.campusFullName,
      lat: plan.fallbackAnchorCenter.lat,
      lng: plan.fallbackAnchorCenter.lng,
      ...(plan.broadCity ? { city: plan.broadCity } : {}),
      isCampusOrPark: true,
      inCampusScope: Boolean(plan.inCampusScope),
      campusFullName: plan.campusFullName,
      geocoder: "campus-anchor",
    };
  } else if (anchor && plan.isCampusOrPark) {
    anchor = {
      ...anchor,
      isCampusOrPark: true,
      inCampusScope: Boolean(plan.inCampusScope),
      ...(plan.campusFullName ? { campusFullName: plan.campusFullName } : {}),
    };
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
      const isCampus = isCampusOrParkAnchor(anchor);
      const maxRadiusKm = isCampus ? CAMPUS_GEOFENCE_RADIUS_KM : 50;
      const bbox = isCampus ? buildGeofenceBbox(anchor, maxRadiusKm) : undefined;
      const campusPrefix = isCampus ? (anchor.campusFullName || anchor.label) : undefined;

      const enrichedVenues = await Promise.all(
        candidates.map(async (cand, idx): Promise<ResearchVenueRecommendation> => {
          const io = classifyVenueIndoorOutdoor(cand.name, cand.snippet);
          const fit = weather ? weatherFitForVenue(io.kind, targetDay) : null;
          const queryText =
            campusPrefix && !cand.name.includes(campusPrefix)
              ? `${campusPrefix} ${cand.name}`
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
                    ...(bbox ? { bbox } : {}),
                  },
                },
                hop2Signal,
                env,
              )) as { items?: PlaceSearchItem[] };
              return (res.items ?? []).find((it) => {
                if (!Number.isFinite(it.lat) || !Number.isFinite(it.lng)) return false;
                if (isGenericCityCentroidHit(it, plan.broadCity)) return false;
                if (conflictsWithTargetCity(it.address, plan.broadCity)) return false;
                const d = haversineDistanceKm(anchor!, { lat: it.lat, lng: it.lng });
                return d >= 0.03 && d <= maxRadiusKm;
              });
            };
            let hit = await tryGeocode(queryText);
            if (!hit) {
              const strippedStreet = cand.name.replace(/^[\u4e00-\u9fff]{2,3}[路街巷]/, "").trim();
              if (strippedStreet && strippedStreet !== cand.name) {
                const retryQ = campusPrefix
                  ? `${campusPrefix} ${strippedStreet}`
                  : plan.broadCity
                    ? `${plan.broadCity} ${strippedStreet}`
                    : strippedStreet;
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
            /* non-fatal: fall through to campus zone fallback or un-geocoded item */
          }

          const cleanSummary = sanitizeCardMicroCopy(cand.snippet, cand.sourceTitle);
          const zoneFallback = isCampus
            ? resolveCampusZoneCoordinate(anchor!, `${cand.name} ${cand.snippet}`, idx)
            : null;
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
              ...(zoneFallback
                ? {
                    lat: zoneFallback.lat,
                    lng: zoneFallback.lng,
                    distanceKm: zoneFallback.distanceKm,
                    directionZh: zoneFallback.dir.zh,
                    directionEn: zoneFallback.dir.en,
                    proximityLabelZh: `${zoneFallback.zoneLabelZh} · 距校区中心约 ${zoneFallback.distanceKm} km`,
                    proximityLabelEn: `${zoneFallback.zoneLabelEn} · ~${zoneFallback.distanceKm} km from center`,
                  }
                : {}),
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

  // Fallback: if no concrete venue entities were extracted, surface top guides as strictly sanitized micro-copy cards
  if (recommendations.length === 0 && rawGuides.length > 0) {
    for (let i = 0; i < Math.min(5, rawGuides.length); i += 1) {
      const g = rawGuides[i];
      const io = classifyVenueIndoorOutdoor(g.title, g.snippet);
      const fit = weatherFitForVenue(io.kind, targetDay);
      const cleanSummary = sanitizeCardMicroCopy(g.snippet, g.title);
      recommendations.push(
        sanitizeCuratedPAppItem(
          {
            id: `rec-guide-${i + 1}`,
            title: g.title.slice(0, 44),
            name: g.title.slice(0, 44),
            category: cmd.lang === "zh" ? "社区精选攻略" : "Curated Guide",
            summary: cleanSummary,
            highlights: cleanSummary,
            detailHighlights: g.contentExcerpt
              ? [cleanLeadGenText(g.contentExcerpt).slice(0, 120)]
              : [],
            contextFit: cmd.lang === "zh" ? fit.zh : fit.en,
            weatherFitZh: fit.zh,
            weatherFitEn: fit.en,
            environment: io.kind,
            indoorOutdoor: io.kind,
            sourceTitle: g.title,
            sourceUrl: g.url,
          },
          i,
          cmd.lang,
        ),
      );
    }
  }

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
  const shortAnchor = (
    prefetched.anchor?.campusFullName ||
    prefetched.anchor?.city ||
    prefetched.anchor?.label ||
    ""
  )
    .replace(/[\p{Cc}\p{Cf}<>]/gu, "")
    .trim()
    .slice(0, 12);
  const rawHeadline = (prefetched.headline || "")
    .replace(/[\p{Cc}\p{Cf}<>]/gu, "")
    .trim();
  const title =
    (rawHeadline && rawHeadline.length >= 2 && rawHeadline.slice(0, 24)) ||
    (prefetched.weather
      ? lang === "zh"
        ? `${shortAnchor ? `${shortAnchor}` : ""}周边活动与出行推荐`.slice(0, 24)
        : `${shortAnchor ? `${shortAnchor} ` : ""}Activity & Weather Picks`.slice(0, 24)
      : lang === "zh"
        ? `${shortAnchor ? `${shortAnchor}` : ""}精选导览推荐`.slice(0, 24)
        : `${shortAnchor ? `${shortAnchor} ` : ""}Curated Local Guide`.slice(0, 24));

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
            : r.contextFit,
        )
        .filter((v): v is string => Boolean(v && v.trim())),
    ),
  ).slice(0, 8);

  const fields: Spec["fields"] = [
    {
      id: "name",
      label: lang === "zh" ? "推荐地点" : "Recommended Spot",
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
      label: lang === "zh" ? "位置与方位" : "Location",
      type: "text",
      required: false,
      options: [],
    },
  ];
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
      options: safeWeatherOpts.map((o) => o.slice(0, 24)),
    });
  } else if (fitOpts.length >= 2) {
    fields.push({
      id: "context_fit",
      label: lang === "zh" ? "适配特色" : "Fit",
      type: "choice",
      required: false,
      options: fitOpts.map((o) => o.slice(0, 24)),
    });
  }
  fields.push({
    id: "highlights",
    label: lang === "zh" ? "推荐理由" : "Highlights",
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
 * scoped near the anchor city/coordinates, rejecting out-of-city namesakes and
 * out-of-bounds hits (> 50 km), and computes verified Haversine distance, cardinal
 * direction, and travel-time estimates relative to the anchor.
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
  const isCampus = isCampusOrParkAnchor(anchor);
  const maxRadiusKm =
    opts.maxRadiusKm ?? (isCampus ? CAMPUS_GEOFENCE_RADIUS_KM : 50);
  const bbox = isCampus ? buildGeofenceBbox(anchor, maxRadiusKm) : undefined;
  const campusPrefix = isCampus ? (anchor.campusFullName || anchor.label) : undefined;
  const timeoutMs = opts.timeoutMs ?? 4500;
  const geoSignal = opts.signal
    ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  const resolved = await Promise.all(
    items.map(async (item, idx): Promise<ResearchVenueRecommendation> => {
      // Skip non-spatial items or items that already carry verified in-bounds coordinates
      if (item.environment === "general" && !item.placeQuery) return item;
      if (typeof item.lat === "number" && typeof item.lng === "number") {
        const distanceKm = haversineDistanceKm(anchor, { lat: item.lat, lng: item.lng });
        if (distanceKm <= maxRadiusKm) {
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

      if (isCampus && campusPrefix) {
        // Priority 1: "<Campus Full Name> <Venue Name>" inside the 3.5 km bounding box
        if (venueTitle && !venueTitle.includes(campusPrefix)) {
          pushQ(`${campusPrefix} ${venueTitle}`);
        }
        if (!rawPlace.includes(campusPrefix)) {
          pushQ(`${campusPrefix} ${rawPlace}`);
        } else {
          pushQ(rawPlace);
        }
        if (targetCity && venueTitle) {
          pushQ(`${targetCity} ${campusPrefix} ${venueTitle}`);
        }
      } else {
        const prefixed =
          targetCity && !rawPlace.includes(targetCity)
            ? `${targetCity} ${rawPlace}`
            : rawPlace;
        pushQ(prefixed);
        if (item.addressHint) {
          pushQ(`${targetCity ?? ""} ${item.addressHint}`);
        }
        if (prefixed !== rawPlace) pushQ(rawPlace);
      }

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
                ...(bbox ? { bbox } : {}),
              },
            },
            geoSignal,
            env,
          )) as { items?: PlaceSearchItem[] };

          const hit = (res.items ?? []).find((cand) => {
            if (!Number.isFinite(cand.lat) || !Number.isFinite(cand.lng)) return false;
            if (isGenericCityCentroidHit(cand, targetCity)) return false;
            if (conflictsWithTargetCity(cand.address, targetCity)) return false;
            const d = haversineDistanceKm(anchor, { lat: cand.lat, lng: cand.lng });
            return d >= (isCampus ? 0.03 : 0.05) && d <= maxRadiusKm;
          });

          if (hit) {
            const distanceKm = haversineDistanceKm(anchor, {
              lat: hit.lat,
              lng: hit.lng,
            });
            const dir = cardinalDirection(anchor, { lat: hit.lat, lng: hit.lng });
            const prox = buildProximityLabels(anchor.label, distanceKm, dir);
            const campusZonePrefix =
              isCampus && item.addressHint ? `${item.addressHint} · ` : "";
            return {
              ...item,
              lat: hit.lat,
              lng: hit.lng,
              ...(hit.address ? { address: hit.address } : {}),
              distanceKm,
              directionZh: dir.zh,
              directionEn: dir.en,
              proximityLabelZh: campusZonePrefix
                ? `${campusZonePrefix}距校区中心 ${distanceKm} km`
                : prox.zh,
              proximityLabelEn: prox.en,
            };
          }
        }
      } catch {
        /* non-fatal: fall through to campus zone anchoring or un-geocoded item */
      }

      // Campus / Large Park honest zone fallback: anchor inside campus geofence using real zone cues
      if (isCampus) {
        const hintText = [
          item.addressHint,
          item.title,
          item.name,
          item.summary,
          ...(item.detailHighlights ?? []),
        ]
          .filter(Boolean)
          .join(" ");
        const zone = resolveCampusZoneCoordinate(anchor, hintText, idx);
        const zoneTextZh = item.addressHint?.trim() || zone.zoneLabelZh;
        return {
          ...item,
          lat: zone.lat,
          lng: zone.lng,
          address: item.address || `${campusPrefix ?? anchor.label} · ${zoneTextZh}`,
          distanceKm: zone.distanceKm,
          directionZh: zone.dir.zh,
          directionEn: zone.dir.en,
          proximityLabelZh: `${zoneTextZh} · 校内参考方位（距中心约 ${zone.distanceKm} km）`,
          proximityLabelEn: `${zone.zoneLabelEn} · ~${zone.distanceKm} km from center`,
        };
      }

      return item;
    }),
  );

  // Prevent multiple campus pins from collapsing onto identical coordinates
  if (isCampus) {
    const seenCoords: Array<{ lat: number; lng: number }> = [];
    return resolved.map((item, idx) => {
      if (typeof item.lat !== "number" || typeof item.lng !== "number") return item;
      const overlaps = seenCoords.some(
        (pt) => haversineDistanceKm(pt, { lat: item.lat!, lng: item.lng! }) < 0.04,
      );
      if (!overlaps) {
        seenCoords.push({ lat: item.lat, lng: item.lng });
        return item;
      }
      const hintText = [item.addressHint, item.title, item.summary].filter(Boolean).join(" ");
      const zone = resolveCampusZoneCoordinate(anchor, hintText, idx + seenCoords.length + 1);
      seenCoords.push({ lat: zone.lat, lng: zone.lng });
      const zoneTextZh = item.addressHint?.trim() || zone.zoneLabelZh;
      return {
        ...item,
        lat: zone.lat,
        lng: zone.lng,
        distanceKm: zone.distanceKm,
        directionZh: zone.dir.zh,
        directionEn: zone.dir.en,
        proximityLabelZh:
          item.proximityLabelZh ||
          `${zoneTextZh} · 校内参考方位（距中心约 ${zone.distanceKm} km）`,
      };
    });
  }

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
 * Runs LLM-driven semantic curation on clean multi-source evidence via the active Agent
 * (`Codex`, `Claude`, `Antigravity`, `OpenAI-compatible`, etc.), then binds accurate
 * post-curation POI coordinates & Haversine distances relative to the anchor.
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
  },
): Promise<CrossAppPrefetchedData | null> {
  if (provider.id === "demo-stream") return null;
  if (
    research.prefetched.guides.length === 0 &&
    !research.prefetched.weather &&
    !research.prefetched.anchor &&
    !(research.prefetched.extraNotes?.length)
  ) {
    return null;
  }

  opts.onProgress?.({
    stage: "synthesize",
    label: "Curating interactive PApp recommendations…",
    labelZh: "正在语义筛选攻略并生成轻应用卡片…",
    plugins: [provider.id],
  });

  const req = buildPAppCurationRequest(cmd, research.prefetched, research.plan);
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

  // Post-Curation Accurate Geolocation & Distance Binding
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
  }

  // Ensure every item carries a concise weather-fit badge when weather is present
  const targetDay = pickTargetWeatherDay(
    research.prefetched.weather,
    research.plan.temporalTarget,
  );
  const finalRecs = enrichedRecs.map((item) => {
    if (item.contextFit || item.weatherFitZh || item.weatherFitEn || !targetDay) {
      return item;
    }
    const envKind =
      item.environment === "indoor" ||
      item.environment === "outdoor" ||
      item.environment === "mixed"
        ? item.environment
        : "mixed";
    const fit = weatherFitForVenue(envKind, targetDay);
    return {
      ...item,
      contextFit: cmd.lang === "zh" ? fit.zh : fit.en,
      weatherFitZh: fit.zh,
      weatherFitEn: fit.en,
    };
  });

  return {
    ...research.prefetched,
    headline: curated.headline,
    curatedByLlm: true,
    suggestedViewMode: curated.suggestedViewMode,
    suggestedSortBy: curated.suggestedSortBy,
    recommendations: finalRecs,
    ...(curated.paQuestions.length > 0 ? { paQuestions: curated.paQuestions } : {}),
    ...(cmd.lang === "zh"
      ? { takeawayZh: curated.takeaway }
      : { takeawayEn: curated.takeaway }),
  };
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
    raw && typeof raw === "object" && !Array.isArray(raw) && !("paQuestions" in raw)
      ? { ...(raw as Record<string, unknown>), paQuestions: [] }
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
    if (act.type === "set_filter") {
      normalizedActions.push({
        type: "set_filter",
        ...(act.category !== null ? { category: act.category } : { category: null }),
        ...(act.environment !== null
          ? { environment: act.environment }
          : {}),
      });
    } else if (act.type === "update_banner") {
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

  const paQuestions = normalizePaQuestions(parsed.data.paQuestions, cmd.lang);
  return {
    pappActions: normalizedActions,
    assistantActionSummary: parsed.data.assistantActionSummary,
    ...(paQuestions.length > 0 ? { paQuestions } : {}),
  };
}
