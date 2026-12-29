import { randomUUID } from "node:crypto";
import {
  DEFAULT_ENABLED_PLUGIN_IDS,
  IMAP_PRESETS,
  SERVICE_PLUGIN_CATEGORIES,
  pluginInvokeRequestSchema,
  pluginUpdateRequestSchema,
  type PluginAuthMode,
  type PluginConfigFieldSpec,
  type PluginMethodSpec,
  type PluginPrefValue,
  type PluginRegion,
  type PluginWritePreviewResult,
  type PluginsListResponse,
  type PublicServicePlugin,
  type ServicePluginCategoryId,
  type StoredCustomPlugin,
} from "../src/servicePluginTypes.ts";
import {
  readServicePluginsConfig,
  writeServicePluginsConfig,
} from "./runtimeConfig.ts";
import {
  getAllPluginSecrets,
  getPluginSecrets,
  removePluginSecrets,
  savePluginSecrets,
} from "./sessionVault.ts";
import {
  PluginDriverError,
  assertSafeExternalUrl,
} from "./pluginDrivers/httpSafe.ts";
import {
  invokeArxiv,
  invokeHackerNewsReddit,
  invokeRssFeeds,
  invokeSocialGuides,
  invokeWebSearch,
  invokeWikipedia,
  type DriverContext,
} from "./pluginDrivers/searchDrivers.ts";
import {
  invokeAmap,
  invokeExchangeRates,
  invokeGoogleMaps,
  invokeMapsRouting,
  invokeWeather,
} from "./pluginDrivers/travelDrivers.ts";
import {
  invokeAmazonShopping,
  invokeCnShopping,
  invokeShoppingCompare,
} from "./pluginDrivers/shoppingDrivers.ts";
import { invokeImapMail } from "./pluginDrivers/imapDriver.ts";
import { invokeAppleMailCalendar } from "./pluginDrivers/appleMailDriver.ts";
import {
  invokeBilibili,
  invokeCustomPlugin,
  invokeDouban,
  invokeFeishu,
  invokeGitHubPlugin,
  invokeGoogleWorkspace,
  invokeLinear,
  invokeNotion,
  invokeSlackTelegram,
  invokeWecomDingtalk,
  invokeYoutube,
  previewGitHubComment,
  previewWebhookMessage,
} from "./pluginDrivers/collabMediaDevDrivers.ts";
import { BROWSER_BRIDGE_PLUGIN_DESCRIPTORS } from "./browserBridge/registry.ts";
import { IM_CONNECTOR_PLUGINS } from "./im-connectors/registry.ts";
import { NATIVE_APP_PLUGINS } from "./native-apps/registry.ts";
import { getAppAccessRuntime } from "./appAccessRuntime.ts";

type BuiltInPluginDef = {
  readonly id: string;
  readonly name: string;
  readonly nameZh: string;
  readonly description: string;
  readonly descriptionZh: string;
  readonly category: ServicePluginCategoryId;
  readonly region: PluginRegion;
  readonly authMode: PluginAuthMode;
  readonly defaultEnabled: boolean;
  readonly brandDomain: string;
  readonly iconKey: string;
  readonly platformCheck?: () => boolean;
  readonly methods: readonly PluginMethodSpec[];
  readonly configFields: readonly PluginConfigFieldSpec[];
  readonly keywords: readonly string[];
  readonly invoke: (
    method: string,
    args: Record<string, unknown>,
    ctx: DriverContext,
  ) => Promise<unknown>;
  readonly writePreview?: (
    method: string,
    args: Record<string, unknown>,
    ctx: DriverContext,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
};

const M_READ = (
  name: string,
  label: string,
  labelZh: string,
  description: string,
  argKeys: readonly string[],
): PluginMethodSpec => ({ name, label, labelZh, mode: "read", description, argKeys });

const M_WRITE = (
  name: string,
  label: string,
  labelZh: string,
  description: string,
  argKeys: readonly string[],
): PluginMethodSpec => ({ name, label, labelZh, mode: "write", description, argKeys });

export const BUILTIN_SERVICE_PLUGINS: readonly BuiltInPluginDef[] = [
  // ==================== 1. search-info (6) ====================
  {
    id: "web-search",
    name: "Web Search",
    nameZh: "网页搜索",
    description: "Zero-config web search (DuckDuckGo + Bing RSS fallback) & clean article reader.",
    descriptionZh: "免配置聚合网页搜索（DuckDuckGo + Bing RSS）及二级正文清洗阅读",
    category: "search-info",
    region: "global",
    authMode: "none",
    defaultEnabled: true,
    brandDomain: "duckduckgo.com",
    iconKey: "globe",
    methods: [
      M_READ("search", "Search Web", "网页搜索", "Search public web results", ["query", "limit"]),
      M_READ("read_article", "Read Article", "正文提取", "Extract clean article text from URL", ["url"]),
    ],
    configFields: [],
    keywords: ["search", "web", "news", "article", "查一下", "搜索", "网页", "资讯", "新闻", "资料", "阅读"],
    invoke: invokeWebSearch,
  },
  {
    id: "social-guides",
    name: "Xiaohongshu & Zhihu Guides",
    nameZh: "小红书 / 知乎攻略",
    description: "Zero-config Chinese lifestyle guides, reviews, and Q&A summaries.",
    descriptionZh: "定向检索小红书、知乎生活攻略、探店避坑与深度测评摘要",
    category: "search-info",
    region: "cn",
    authMode: "none",
    defaultEnabled: true,
    brandDomain: "xiaohongshu.com",
    iconKey: "sparkles",
    methods: [
      M_READ("search", "Search Guides", "搜攻略", "Search Xiaohongshu & Zhihu guides", ["query", "platform", "limit"]),
      M_READ("read_article", "Read Post", "读正文", "Extract post detail text", ["url"]),
    ],
    configFields: [],
    keywords: ["小红书", "知乎", "攻略", "探店", "测评", "避坑", "推荐", "种草", "体验", "xiaohongshu", "zhihu", "guide"],
    invoke: invokeSocialGuides,
  },
  {
    id: "wikipedia",
    name: "Wikipedia",
    nameZh: "维基百科",
    description: "Direct MediaWiki API for multilingual encyclopedia search & article summaries.",
    descriptionZh: "直连官方 MediaWiki API 检索中英文词条与百科详情摘要",
    category: "search-info",
    region: "global",
    authMode: "none",
    defaultEnabled: true,
    brandDomain: "wikipedia.org",
    iconKey: "book-open",
    methods: [
      M_READ("search", "Search Entries", "查词条", "Search Wikipedia titles", ["query", "lang", "limit"]),
      M_READ("detail", "Entry Summary", "词条详情", "Fetch Wikipedia summary & thumbnail", ["title", "lang"]),
    ],
    configFields: [
      {
        key: "defaultLang",
        label: "Default Language",
        labelZh: "默认语言",
        type: "select",
        options: [
          { value: "zh", label: "中文 (zh)" },
          { value: "en", label: "English (en)" },
        ],
        defaultValue: "zh",
      },
    ],
    keywords: ["wiki", "wikipedia", "百科", "维基", "词条", "历史", "概念", "定义", "人物"],
    invoke: invokeWikipedia,
  },
  {
    id: "hackernews-reddit",
    name: "Hacker News & Reddit",
    nameZh: "Hacker News & Reddit",
    description: "Direct HN & Reddit JSON feeds for tech discussions and comment threads.",
    descriptionZh: "直连 HN 与 Reddit 公开接口，获取极客热议列表与评论详情",
    category: "search-info",
    region: "intl",
    authMode: "none",
    defaultEnabled: false,
    brandDomain: "news.ycombinator.com",
    iconKey: "flame",
    methods: [
      M_READ("search", "Browse / Search", "热门与搜索", "Browse HN/Reddit posts", ["query", "source", "subreddit", "limit"]),
      M_READ("detail", "Thread Detail", "帖子评论", "Fetch post details & top comments", ["id", "source"]),
    ],
    configFields: [],
    keywords: ["hn", "hacker news", "reddit", "热议", "极客", "论坛", "subreddit", "科技新闻"],
    invoke: invokeHackerNewsReddit,
  },
  {
    id: "arxiv",
    name: "ArXiv Papers",
    nameZh: "ArXiv 学术论文",
    description: "Direct export.arxiv.org Atom search and full paper abstract / PDF metadata.",
    descriptionZh: "直连 ArXiv 官方接口检索学术论文与单篇摘要、作者及 PDF 链接",
    category: "search-info",
    region: "global",
    authMode: "none",
    defaultEnabled: false,
    brandDomain: "arxiv.org",
    iconKey: "graduation-cap",
    methods: [
      M_READ("search", "Search Papers", "检索论文", "Search ArXiv papers", ["query", "limit"]),
      M_READ("detail", "Paper Abstract", "论文详情", "Fetch single paper abstract & PDF link", ["id"]),
    ],
    configFields: [],
    keywords: ["arxiv", "paper", "论文", "学术", "研究", "preprint", "pdf", "文献"],
    invoke: invokeArxiv,
  },
  {
    id: "rss-feeds",
    name: "RSS Feeds",
    nameZh: "RSS 资讯订阅",
    description: "Read curated or custom RSS/Atom feeds and extract clean article text.",
    descriptionZh: "订阅内置精选或自定义 RSS/Atom 资讯源并提取干净正文",
    category: "search-info",
    region: "global",
    authMode: "none",
    defaultEnabled: false,
    brandDomain: "rss.com",
    iconKey: "rss",
    methods: [
      M_READ("list_feeds", "List Feeds", "订阅源列表", "List configured RSS/Atom feeds", []),
      M_READ("search", "Read Feed", "拉取条目", "Fetch feed entries", ["url", "limit"]),
      M_READ("read_article", "Read Article", "阅读全文", "Extract full article text", ["url"]),
    ],
    configFields: [
      {
        key: "feedUrls",
        label: "Custom RSS URLs (comma/newline separated)",
        labelZh: "自定义 RSS 地址（逗号或换行分隔）",
        type: "text",
        placeholder: "https://sspai.com/feed",
      },
    ],
    keywords: ["rss", "atom", "订阅", "博客", "newsletter", "feed", "早报"],
    invoke: invokeRssFeeds,
  },

  // ==================== 2. travel-lifestyle (5) ====================
  {
    id: "maps-routing",
    name: "Global Maps & Routing",
    nameZh: "全球地图与路线",
    description: "Real Photon/Nominatim POI search, place details & OSRM route polylines.",
    descriptionZh: "免 Key 真实地点/店铺搜索、店铺详情与 OSRM 驾车/步行/骑行路线折线",
    category: "travel-lifestyle",
    region: "global",
    authMode: "none",
    defaultEnabled: true,
    brandDomain: "openstreetmap.org",
    iconKey: "map",
    methods: [
      M_READ("search_places", "Search Places", "搜索地点", "Search real POIs with coordinates", ["query", "limit"]),
      M_READ("place_detail", "Place Detail", "地点详情", "Fetch opening hours, address & nav links", ["osmId", "osmType", "lat", "lng", "name"]),
      M_READ("plan_route", "Plan Route", "路线规划", "Compute OSRM driving/walking/cycling route & polyline", ["from", "to", "mode"]),
    ],
    configFields: [],
    keywords: ["map", "maps", "route", "directions", "navigate", "place", "store", "cafe", "hotel", "地图", "路线", "导航", "怎么走", "附近", "景点", "餐厅", "咖啡", "酒店", "出行", "旅游"],
    invoke: invokeMapsRouting,
  },
  {
    id: "amap",
    name: "AMap (Gaode)",
    nameZh: "高德地图",
    description: "Zero-config AMap deep links + optional free Web Service Key for CN POI & transit routes.",
    descriptionZh: "免配生成高德精准导航卡片；可选填高德 Web Key 直查国内 POI 与公交地铁规划",
    category: "travel-lifestyle",
    region: "cn",
    authMode: "optional_key",
    defaultEnabled: true,
    brandDomain: "amap.com",
    iconKey: "navigation",
    methods: [
      M_READ("deep_link", "AMap Deep Link", "高德唤起链接", "Generate AMap marker/navigation link", ["query", "fromName", "toName", "mode"]),
      M_READ("search_places", "Search CN POIs", "搜索国内地点", "Search POIs via AMap API or deep link", ["query", "city"]),
      M_READ("place_detail", "POI Detail", "店铺详情", "Fetch AMap POI detail", ["id"]),
      M_READ("plan_route", "Plan CN Route", "国内路线", "Driving/walking/transit routing via AMap", ["from", "to", "mode"]),
    ],
    configFields: [
      {
        key: "apiKey",
        label: "AMap Web Service Key (optional)",
        labelZh: "高德 Web 服务 Key（可选）",
        type: "secret",
        placeholder: "可选，不填也能生成高德唤起链接",
      },
    ],
    keywords: ["高德", "amap", "gaode", "国内导航", "公交", "地铁", "打车", "驾车", "周边", "路线"],
    invoke: invokeAmap,
  },
  {
    id: "google-maps",
    name: "Google Maps",
    nameZh: "Google Maps",
    description: "Zero-config Google Maps navigation links + optional Places API Key.",
    descriptionZh: "免配生成 Google Maps 导航链接，可选填 API Key 检索海外评分与店铺",
    category: "travel-lifestyle",
    region: "intl",
    authMode: "optional_key",
    defaultEnabled: false,
    brandDomain: "maps.google.com",
    iconKey: "compass",
    methods: [
      M_READ("deep_link", "Google Maps Link", "谷歌地图链接", "Generate Google Maps link", ["query", "origin", "destination"]),
      M_READ("search_places", "Search Places", "搜索海外地点", "Search places via Google Places API", ["query"]),
    ],
    configFields: [
      {
        key: "apiKey",
        label: "Google Maps API Key (optional)",
        labelZh: "Google Maps API Key（可选）",
        type: "secret",
      },
    ],
    keywords: ["google maps", "谷歌地图", "海外地图", "境外旅游", "places"],
    invoke: invokeGoogleMaps,
  },
  {
    id: "weather",
    name: "Live Weather",
    nameZh: "实时天气",
    description: "Zero-config Open-Meteo geocoding, current weather & 7-day forecast.",
    descriptionZh: "直连免 Key Open-Meteo 查询全球城市实时天气与未来 7 天预报",
    category: "travel-lifestyle",
    region: "global",
    authMode: "none",
    defaultEnabled: true,
    brandDomain: "open-meteo.com",
    iconKey: "cloud-sun",
    methods: [
      M_READ("forecast", "Weather Forecast", "天气预报", "Fetch current & 7-day forecast", ["city", "lat", "lng", "unit"]),
      M_READ("current", "Current Weather", "当前天气", "Fetch current weather conditions", ["city", "lat", "lng", "unit"]),
    ],
    configFields: [
      {
        key: "defaultCity",
        label: "Default City",
        labelZh: "默认城市",
        type: "text",
        placeholder: "Shanghai / Beijing / Tokyo",
      },
      {
        key: "tempUnit",
        label: "Temperature Unit",
        labelZh: "温度单位",
        type: "select",
        options: [
          { value: "C", label: "°C (摄氏度)" },
          { value: "F", label: "°F (华氏度)" },
        ],
        defaultValue: "C",
      },
    ],
    keywords: ["weather", "forecast", "temperature", "rain", "天气", "气温", "下雨", "预报", "穿衣"],
    invoke: invokeWeather,
  },
  {
    id: "exchange-rates",
    name: "Exchange Rates",
    nameZh: "实时汇率",
    description: "Zero-config live FX conversion for CNY, USD, EUR, JPY, HKD, GBP & more.",
    descriptionZh: "免 Key 实时汇率查询与多币种换算（CNY/USD/EUR/JPY/HKD/GBP）",
    category: "travel-lifestyle",
    region: "global",
    authMode: "none",
    defaultEnabled: true,
    brandDomain: "exchangerate-api.com",
    iconKey: "badge-dollar-sign",
    methods: [
      M_READ("convert", "Convert Currency", "汇率换算", "Convert amount between currencies", ["base", "target", "amount"]),
      M_READ("rates", "Latest Rates", "最新牌价", "Fetch latest FX rates for base currency", ["base"]),
    ],
    configFields: [
      {
        key: "baseCurrency",
        label: "Base Currency",
        labelZh: "默认基准币种",
        type: "select",
        options: [
          { value: "CNY", label: "CNY (人民币)" },
          { value: "USD", label: "USD (美元)" },
          { value: "EUR", label: "EUR (欧元)" },
          { value: "JPY", label: "JPY (日元)" },
          { value: "HKD", label: "HKD (港币)" },
          { value: "GBP", label: "GBP (英镑)" },
        ],
        defaultValue: "CNY",
      },
    ],
    keywords: ["fx", "exchange", "rate", "currency", "usd", "cny", "jpy", "eur", "汇率", "换算", "美元", "日元", "欧元", "港币"],
    invoke: invokeExchangeRates,
  },

  // ==================== 3. shopping (3) ====================
  {
    id: "shopping-compare",
    name: "Shopping & Price Compare",
    nameZh: "全网导购与比价",
    description: "Real product discovery + structured JSON-LD / OpenGraph / specs detail extraction.",
    descriptionZh: "全网商品检索与单品页面 JSON-LD 参数表、价格、优缺点深度提取",
    category: "shopping",
    region: "global",
    authMode: "none",
    defaultEnabled: true,
    brandDomain: "shopping.google.com",
    iconKey: "shopping-cart",
    methods: [
      M_READ("search_products", "Search Products", "商品搜索", "Search real models, prices & highlights", ["query", "limit"]),
      M_READ("product_detail", "Product Detail", "商品详情参数", "Extract JSON-LD Product, images & spec table from URL", ["url"]),
    ],
    configFields: [],
    keywords: ["shop", "shopping", "buy", "price", "compare", "product", "specs", "耳机", "键盘", "手机", "笔记本", "购物", "比价", "买", "商品", "推荐", "参数", "预算"],
    invoke: invokeShoppingCompare,
  },
  {
    id: "cn-shopping",
    name: "JD / Taobao / SMZDM Deals",
    nameZh: "京东 / 淘宝 / 什么值得买",
    description: "Domestic e-commerce deals, reviews, product metadata & direct store links.",
    descriptionZh: "定向检索京东、淘宝、什么值得买好价评测及单品参数直达",
    category: "shopping",
    region: "cn",
    authMode: "none",
    defaultEnabled: false,
    brandDomain: "smzdm.com",
    iconKey: "tag",
    methods: [
      M_READ("search_products", "Search CN Deals", "好价搜索", "Search JD/Taobao/SMZDM deals", ["query", "limit"]),
      M_READ("product_detail", "Product Detail", "单品详情", "Extract product metadata from URL", ["url"]),
    ],
    configFields: [],
    keywords: ["京东", "淘宝", "天猫", "什么值得买", "好价", "拼多多", "国补", "jd", "taobao", "smzdm"],
    invoke: invokeCnShopping,
  },
  {
    id: "amazon-shopping",
    name: "Amazon Shopping",
    nameZh: "Amazon 导购",
    description: "Global Amazon product search and structured detail metadata extraction.",
    descriptionZh: "海外 Amazon 商品检索与页面结构化规格提取",
    category: "shopping",
    region: "intl",
    authMode: "none",
    defaultEnabled: false,
    brandDomain: "amazon.com",
    iconKey: "package",
    methods: [
      M_READ("search_products", "Search Amazon", "搜 Amazon", "Search Amazon products", ["query", "limit"]),
      M_READ("product_detail", "Product Detail", "商品详情", "Extract Amazon product metadata", ["url"]),
    ],
    configFields: [],
    keywords: ["amazon", "海淘", "亚马逊", "海外购"],
    invoke: invokeAmazonShopping,
  },

  // ==================== 4. mail-calendar (3) ====================
  {
    id: "apple-mail-calendar",
    name: "Apple Mail & Calendar",
    nameZh: "Apple 邮件与日历",
    description: "macOS native read-only Mail & Calendar bridge via controlled JXA.",
    descriptionZh: "macOS 本机免密系统授权只读拉取 Apple 邮件收件箱与日历日程",
    category: "mail-calendar",
    region: "global",
    authMode: "local_os",
    defaultEnabled: false,
    brandDomain: "icloud.com",
    iconKey: "calendar-days",
    platformCheck: () => process.platform === "darwin",
    methods: [
      M_READ("list_messages", "List Inbox", "收件箱列表", "List recent Apple Mail messages", ["limit"]),
      M_READ("read_message", "Read Message", "读取正文", "Read plain-text body by ID", ["id"]),
      M_READ("list_events", "List Events", "近期日程", "List upcoming Apple Calendar events", ["days"]),
    ],
    configFields: [],
    keywords: ["apple mail", "apple calendar", "mac 邮件", "苹果日历", "收件箱", "邮件", "日程"],
    invoke: invokeAppleMailCalendar,
  },
  {
    id: "imap-mail",
    name: "Universal Mail (IMAP Read-Only)",
    nameZh: "通用邮箱（QQ / 163 / Gmail / Outlook / iCloud）",
    description: "Pure TLS read-only IMAP client (EXAMINE INBOX only, never mutates read state).",
    descriptionZh: "内置 5 大邮箱预设的纯 TLS 只读 IMAP 客户端（仅 EXAMINE INBOX，绝不改动已读/删除）",
    category: "mail-calendar",
    region: "global",
    authMode: "credentials",
    defaultEnabled: false,
    brandDomain: "mail.qq.com",
    iconKey: "inbox",
    methods: [
      M_READ("list_messages", "List Inbox", "近期邮件", "List recent inbox headers (read-only)", ["limit"]),
      M_READ("read_message", "Read Message", "邮件正文", "Read single email plain-text body by UID", ["uid"]),
      M_READ("test_connection", "Test Connection", "测试连接", "Verify TLS login & EXAMINE INBOX", []),
    ],
    configFields: [
      {
        key: "imapPreset",
        label: "Mail Provider Preset",
        labelZh: "邮箱服务商预设",
        type: "select",
        options: Object.entries(IMAP_PRESETS).map(([value, meta]) => ({
          value,
          label: meta.label,
        })),
        defaultValue: "qq",
      },
      {
        key: "imapHost",
        label: "IMAP Host (optional override)",
        labelZh: "IMAP 主机（自定义时填写）",
        type: "text",
        placeholder: "imap.qq.com",
      },
      {
        key: "imapPort",
        label: "IMAP TLS Port",
        labelZh: "IMAP TLS 端口",
        type: "number",
        defaultValue: 993,
      },
      {
        key: "imapUser",
        label: "Email Address",
        labelZh: "邮箱账号",
        type: "text",
        required: true,
        placeholder: "name@qq.com",
      },
      {
        key: "password",
        label: "App Password / Auth Code",
        labelZh: "IMAP 授权码 / 应用专用密码",
        type: "secret",
        required: true,
      },
    ],
    keywords: ["email", "mail", "imap", "inbox", "qq邮箱", "163邮箱", "gmail", "outlook", "icloud", "邮件", "收件箱", "未读"],
    invoke: invokeImapMail,
  },
  {
    id: "google-workspace",
    name: "Google Gmail & Calendar",
    nameZh: "Google Gmail & 日历",
    description: "OAuth integration linked with UnApp /api/google session.",
    descriptionZh: "统一对接 UnApp Google OAuth 会话（Gmail、日历、Drive、Sheets）",
    category: "mail-calendar",
    region: "intl",
    authMode: "oauth",
    defaultEnabled: false,
    brandDomain: "workspace.google.com",
    iconKey: "mail",
    methods: [
      M_READ("status", "OAuth Status", "授权状态", "Inspect connected Google Workspace scopes", []),
    ],
    configFields: [],
    keywords: ["google", "gmail", "google calendar", "drive", "sheets", "谷歌邮箱", "谷歌日历"],
    invoke: invokeGoogleWorkspace,
  },

  // ==================== 5. collaboration (5) ====================
  {
    id: "feishu",
    name: "Feishu / Lark",
    nameZh: "飞书 Feishu / Lark",
    description: "Group bot Webhook with two-phase confirmation or read-only HTTPS MCP.",
    descriptionZh: "飞书群机器人 Webhook（严格两阶段确认后发送）或只读 HTTPS MCP",
    category: "collaboration",
    region: "cn",
    authMode: "credentials",
    defaultEnabled: false,
    brandDomain: "feishu.cn",
    iconKey: "send",
    methods: [
      M_WRITE("send_webhook", "Send Group Notice", "发送群通知", "Send Feishu bot webhook message (two-phase confirm)", ["title", "text"]),
      M_READ("search", "Search MCP", "检索飞书", "Query configured read-only Feishu MCP", ["query"]),
    ],
    configFields: [
      {
        key: "webhookUrl",
        label: "Feishu Bot Webhook URL",
        labelZh: "飞书机器人 Webhook 地址",
        type: "secret",
        placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/...",
      },
      {
        key: "mcpUrl",
        label: "Read-only HTTPS MCP URL (optional)",
        labelZh: "飞书只读 MCP 地址（可选）",
        type: "url",
      },
      {
        key: "mcpToken",
        label: "MCP Bearer Token (optional)",
        labelZh: "MCP 鉴权 Token（可选）",
        type: "secret",
      },
    ],
    keywords: ["feishu", "lark", "飞书", "群通知", "机器人", "webhook", "发消息"],
    invoke: invokeFeishu,
    writePreview: (_m, args, ctx) => {
      const p = previewWebhookMessage("feishu", args, ctx);
      return {
        target: "Feishu Webhook",
        title: p.title ?? "",
        textPreview: p.text.slice(0, 600),
        bytes: Buffer.byteLength(p.text, "utf8"),
      };
    },
  },
  {
    id: "wecom-dingtalk",
    name: "WeCom & DingTalk",
    nameZh: "企业微信 / 钉钉",
    description: "Group robot Webhook notifications gated by two-phase user confirmation.",
    descriptionZh: "企业微信 / 钉钉群机器人 Webhook，经两阶段预览确认后安全发送",
    category: "collaboration",
    region: "cn",
    authMode: "credentials",
    defaultEnabled: false,
    brandDomain: "work.weixin.qq.com",
    iconKey: "bell",
    methods: [
      M_WRITE("send_webhook", "Send Robot Notice", "发送群通知", "Send WeCom/DingTalk webhook message (two-phase confirm)", ["text"]),
    ],
    configFields: [
      {
        key: "webhookUrl",
        label: "WeCom / DingTalk Webhook URL",
        labelZh: "企微 / 钉钉机器人 Webhook",
        type: "secret",
        required: true,
      },
    ],
    keywords: ["wecom", "dingtalk", "企业微信", "企微", "钉钉", "群机器人", "通知"],
    invoke: invokeWecomDingtalk,
    writePreview: (_m, args, ctx) => {
      const p = previewWebhookMessage("wecom-dingtalk", args, ctx);
      return {
        target: "WeCom/DingTalk Webhook",
        textPreview: p.text.slice(0, 600),
        bytes: Buffer.byteLength(p.text, "utf8"),
      };
    },
  },
  {
    id: "notion",
    name: "Notion",
    nameZh: "Notion 知识库",
    description: "Direct Notion API read-only page search and block content extraction.",
    descriptionZh: "填入 Integration Token 直连 Notion 检索页面与只读提取正文段落",
    category: "collaboration",
    region: "global",
    authMode: "credentials",
    defaultEnabled: false,
    brandDomain: "notion.so",
    iconKey: "file-text",
    methods: [
      M_READ("search", "Search Pages", "搜索页面", "Search Notion workspace pages", ["query", "limit"]),
      M_READ("detail", "Read Page Blocks", "读取页面", "Read page block text paragraphs", ["pageId"]),
    ],
    configFields: [
      {
        key: "apiKey",
        label: "Notion Integration Token",
        labelZh: "Notion Integration Token",
        type: "secret",
        required: true,
        placeholder: "ntn_... or secret_...",
      },
    ],
    keywords: ["notion", "笔记", "知识库", "文档", "wiki", "notes"],
    invoke: invokeNotion,
  },
  {
    id: "slack-telegram",
    name: "Slack & Telegram",
    nameZh: "Slack / Telegram",
    description: "Read channel/bot messages or send Webhook alerts with two-phase confirm.",
    descriptionZh: "只读拉取 Slack/Telegram 消息，或经两阶段确认发送 Webhook 提醒",
    category: "collaboration",
    region: "intl",
    authMode: "credentials",
    defaultEnabled: false,
    brandDomain: "slack.com",
    iconKey: "message-circle",
    methods: [
      M_READ("list_messages", "Read Messages", "拉取消息", "Read recent Slack channel or Telegram updates", ["channel"]),
      M_WRITE("send_webhook", "Send Webhook", "发送提醒", "Send Slack webhook message (two-phase confirm)", ["text"]),
    ],
    configFields: [
      {
        key: "platform",
        label: "Platform",
        labelZh: "平台",
        type: "select",
        options: [
          { value: "slack", label: "Slack" },
          { value: "telegram", label: "Telegram" },
        ],
        defaultValue: "slack",
      },
      {
        key: "botToken",
        label: "Bot Token (optional)",
        labelZh: "Bot Token（可选）",
        type: "secret",
      },
      {
        key: "webhookUrl",
        label: "Webhook URL (optional)",
        labelZh: "Webhook 地址（可选）",
        type: "secret",
      },
    ],
    keywords: ["slack", "telegram", "tg", "频道", "消息", "bot"],
    invoke: invokeSlackTelegram,
    writePreview: (_m, args, ctx) => {
      const p = previewWebhookMessage("slack-telegram", args, ctx);
      return {
        target: "Slack/Telegram Webhook",
        textPreview: p.text.slice(0, 600),
        bytes: Buffer.byteLength(p.text, "utf8"),
      };
    },
  },
  {
    id: "linear",
    name: "Linear",
    nameZh: "Linear 研发议题",
    description: "Direct Linear GraphQL read-only issue list and issue details.",
    descriptionZh: "填入 Personal API Key 直连 Linear GraphQL 查询团队议题与详情",
    category: "collaboration",
    region: "intl",
    authMode: "credentials",
    defaultEnabled: false,
    brandDomain: "linear.app",
    iconKey: "kanban",
    methods: [
      M_READ("search", "List Issues", "议题列表", "Fetch recent Linear issues", ["limit"]),
      M_READ("detail", "Issue Detail", "议题详情", "Fetch single Linear issue detail", ["id"]),
    ],
    configFields: [
      {
        key: "apiKey",
        label: "Linear Personal API Key",
        labelZh: "Linear Personal API Key",
        type: "secret",
        required: true,
        placeholder: "lin_api_...",
      },
    ],
    keywords: ["linear", "issue", "ticket", "sprint", "研发", "看板", "需求"],
    invoke: invokeLinear,
  },

  // ==================== 6. media-culture (3) ====================
  {
    id: "bilibili",
    name: "Bilibili",
    nameZh: "哔哩哔哩 Bilibili",
    description: "Zero-config Bilibili video search and BV metadata extraction.",
    descriptionZh: "免配置检索 B 站视频并提取 BV 视频标题、UP 主与播放数据",
    category: "media-culture",
    region: "cn",
    authMode: "none",
    defaultEnabled: false,
    brandDomain: "bilibili.com",
    iconKey: "tv",
    methods: [
      M_READ("search", "Search Videos", "搜视频", "Search Bilibili videos", ["query", "limit"]),
      M_READ("detail", "Video Metadata", "视频详情", "Fetch video info by BV id or URL", ["bvid", "url"]),
    ],
    configFields: [],
    keywords: ["bilibili", "b站", "哔哩哔哩", "视频", "教程", "up主", "bv"],
    invoke: invokeBilibili,
  },
  {
    id: "youtube",
    name: "YouTube",
    nameZh: "YouTube",
    description: "Zero-config YouTube video search and official oEmbed metadata.",
    descriptionZh: "免配置检索 YouTube 视频并通过官方 oEmbed 提取视频元数据",
    category: "media-culture",
    region: "intl",
    authMode: "none",
    defaultEnabled: false,
    brandDomain: "youtube.com",
    iconKey: "play-circle",
    methods: [
      M_READ("search", "Search Videos", "搜视频", "Search YouTube videos", ["query", "limit"]),
      M_READ("detail", "Video Metadata", "视频信息", "Fetch YouTube oEmbed metadata", ["url"]),
    ],
    configFields: [],
    keywords: ["youtube", "yt", "油管", "视频", "播客", "channel"],
    invoke: invokeYoutube,
  },
  {
    id: "douban",
    name: "Douban Books & Movies",
    nameZh: "豆瓣书影音",
    description: "Zero-config Douban movie/book/music search and rating/summary extraction.",
    descriptionZh: "免配置检索豆瓣电影/图书/音乐并提取条目评分与简介",
    category: "media-culture",
    region: "cn",
    authMode: "none",
    defaultEnabled: false,
    brandDomain: "douban.com",
    iconKey: "film",
    methods: [
      M_READ("search", "Search Douban", "搜书影音", "Search Douban movies/books/music", ["query", "category", "limit"]),
      M_READ("detail", "Entry Detail", "条目评分简介", "Extract rating & summary from Douban URL", ["url"]),
    ],
    configFields: [],
    keywords: ["douban", "豆瓣", "电影", "影评", "评分", "书单", "读书", "图书", "音乐"],
    invoke: invokeDouban,
  },

  // ==================== 7. developer-custom (1 built-in + dynamic custom) ====================
  {
    id: "github",
    name: "GitHub",
    nameZh: "GitHub",
    description: "Public repos zero-config + one-click local `gh` CLI reuse for private repos & confirmed comments.",
    descriptionZh: "免配查公开仓 + 一键复用本机 gh CLI 登录态访问私有仓与两阶段确认评论",
    category: "developer-custom",
    region: "global",
    authMode: "optional_key",
    defaultEnabled: false,
    brandDomain: "github.com",
    iconKey: "github",
    methods: [
      M_READ("search", "Search Repos", "搜索仓库", "Search GitHub repositories", ["query", "limit", "mode"]),
      M_READ("list_issues", "List Issues", "查看 Issues", "List repo issues", ["repo", "state", "limit", "mode"]),
      M_READ("list_prs", "List PRs", "查看 PRs", "List repo pull requests", ["repo", "state", "limit", "mode"]),
      M_READ("detail", "Issue Comments", "议题详情评论", "Read comments on an issue/PR", ["repo", "issueNumber", "mode"]),
      M_WRITE("comment_issue", "Comment Issue", "发表评论", "Post comment on an issue (two-phase confirm)", ["repo", "issueNumber", "body", "mode"]),
    ],
    configFields: [
      {
        key: "useLocalGhCli",
        label: "Reuse local `gh` CLI login",
        labelZh: "一键复用本机 gh CLI 登录态",
        type: "boolean",
        defaultValue: false,
      },
      {
        key: "token",
        label: "GitHub Personal Access Token (optional)",
        labelZh: "GitHub Token（可选，开启 gh 复用则免填）",
        type: "secret",
        placeholder: "ghp_... / github_pat_...",
      },
    ],
    keywords: ["github", "git", "repo", "repos", "issue", "pr", "pull request", "开源", "代码仓", "仓库"],
    invoke: invokeGitHubPlugin,
    writePreview: (_m, args, ctx) => previewGitHubComment(args, ctx),
  },

  // ==================== 8. Cross-App Access Stage 2A (P0 Browser Bridge + P1-A IM & macOS Native) ====================
  ...BROWSER_BRIDGE_PLUGIN_DESCRIPTORS.map(
    (desc): BuiltInPluginDef => ({
      id: desc.id,
      name: desc.name,
      nameZh: desc.nameZh,
      description: desc.description,
      descriptionZh: desc.descriptionZh,
      category: desc.category,
      region: desc.region,
      authMode: desc.authMode,
      defaultEnabled: desc.defaultEnabled,
      brandDomain: desc.brandDomain,
      iconKey: desc.iconKey,
      methods: desc.methods,
      configFields: desc.configFields,
      keywords: desc.keywords,
      invoke: (method, args, ctx) =>
        getAppAccessRuntime().invokeBrowserPlugin(desc.id, method, args, ctx),
      ...(desc.methods.some((m) => m.mode === "write")
        ? {
            writePreview: (method: string, args: Record<string, unknown>) =>
              getAppAccessRuntime().previewBrowserWrite(desc.id, method, args),
          }
        : {}),
    }),
  ),
  ...IM_CONNECTOR_PLUGINS.map(
    (desc): BuiltInPluginDef => ({
      id: desc.id,
      name: desc.name,
      nameZh: desc.nameZh,
      description: desc.description,
      descriptionZh: desc.descriptionZh,
      category: desc.category,
      region: desc.region,
      authMode: desc.authMode,
      defaultEnabled: desc.defaultEnabled,
      brandDomain: desc.brandDomain,
      iconKey: desc.iconKey,
      methods: desc.methods,
      configFields: desc.configFields,
      keywords: desc.keywords,
      invoke: (method, args, ctx) =>
        getAppAccessRuntime().invokeImPlugin(desc.id, method, args, ctx),
      ...(desc.methods.some((m) => m.mode === "write")
        ? {
            writePreview: (method: string, args: Record<string, unknown>) =>
              getAppAccessRuntime().previewImWrite(desc.id, method, args),
          }
        : {}),
    }),
  ),
  ...NATIVE_APP_PLUGINS.map(
    (desc): BuiltInPluginDef => ({
      id: desc.id,
      name: desc.name,
      nameZh: desc.nameZh,
      description: desc.description,
      descriptionZh: desc.descriptionZh,
      category: desc.category,
      region: desc.region,
      authMode: desc.authMode,
      defaultEnabled: desc.defaultEnabled,
      brandDomain: desc.brandDomain,
      iconKey: desc.iconKey,
      platformCheck: () => process.platform === "darwin",
      methods: desc.methods,
      configFields: desc.configFields,
      keywords: desc.keywords,
      invoke: (method, args, ctx) =>
        getAppAccessRuntime().invokeNativePlugin(desc.id, method, args, ctx),
      ...(desc.methods.some((m) => m.mode === "write")
        ? {
            writePreview: (method: string, args: Record<string, unknown>) =>
              getAppAccessRuntime().previewNativeWrite(desc.id, method, args),
          }
        : {}),
    }),
  ),
];

const BUILTIN_BY_ID = new Map<string, BuiltInPluginDef>(
  BUILTIN_SERVICE_PLUGINS.map((p) => [p.id, p]),
);

type PendingPluginWrite = {
  token: string;
  pluginId: string;
  method: string;
  args: Record<string, unknown>;
  expiresAtMs: number;
};

const pendingWrites = new Map<string, PendingPluginWrite>();

export function resetPluginWriteTokens(): void {
  pendingWrites.clear();
}

function getWriteTokenTtlMs(env: NodeJS.ProcessEnv): number {
  const raw = env.UNAPP_WRITE_TOKEN_TTL_MS?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const n = Number(raw);
    if (n >= 50 && n <= 120_000) return n;
  }
  return 120_000;
}

function resolveEnabledIdSet(
  env: NodeJS.ProcessEnv,
  customPlugins: readonly StoredCustomPlugin[],
): Set<string> {
  const stored = readServicePluginsConfig(env);
  if (Array.isArray(stored.enabledPluginIds)) {
    const valid = new Set<string>([
      ...BUILTIN_BY_ID.keys(),
      ...customPlugins.map((c) => c.id),
    ]);
    return new Set(stored.enabledPluginIds.filter((id) => valid.has(id)));
  }
  return new Set(DEFAULT_ENABLED_PLUGIN_IDS);
}

function customPluginToPublic(
  custom: StoredCustomPlugin,
  enabledSet: Set<string>,
  secretsMap: Record<string, Record<string, string>>,
): PublicServicePlugin {
  const sec = secretsMap[custom.id] ?? {};
  const hasSecret = Object.keys(sec).length > 0;
  let host = custom.brandDomain || "custom.local";
  try {
    host = new URL(custom.endpointUrl).hostname;
  } catch {
    /* keep fallback */
  }
  return {
    id: custom.id,
    name: custom.name,
    nameZh: custom.name,
    description: custom.description || `Custom HTTPS ${custom.kind.toUpperCase()} service`,
    descriptionZh: custom.description || `自定义 HTTPS ${custom.kind.toUpperCase()} 只读服务`,
    category: custom.category,
    region: "global",
    authMode: "optional_key",
    defaultEnabled: false,
    enabled: enabledSet.has(custom.id),
    configured: true,
    hasSecret,
    secretFields: { bearerToken: Boolean(sec.bearerToken) },
    platformSupported: true,
    brandDomain: host,
    iconKey: "plug",
    isCustom: true,
    supportsWriteConfirmation: false,
    methods: [
      M_READ("search", "Query Endpoint", "拉取数据", "Query custom HTTPS endpoint", ["query"]),
      ...(custom.kind === "rss"
        ? [M_READ("read_article", "Read Article", "正文提取", "Read article from RSS entry", ["url"])]
        : []),
    ],
    configFields: [
      {
        key: "bearerToken",
        label: "Bearer Token (optional)",
        labelZh: "Bearer Token（可选）",
        type: "secret",
      },
    ],
    prefs: {},
    keywords: [custom.name.toLowerCase(), custom.id, custom.kind, "custom"],
    endpointUrl: custom.endpointUrl,
    customKind: custom.kind,
  };
}

export function listServicePlugins(
  env: NodeJS.ProcessEnv = process.env,
): PluginsListResponse {
  const stored = readServicePluginsConfig(env);
  const customPlugins = stored.customPlugins ?? [];
  const enabledSet = resolveEnabledIdSet(env, customPlugins);
  const secretsMap = getAllPluginSecrets(env);
  const prefsMap = stored.pluginPrefs ?? {};

  const builtInPublic: PublicServicePlugin[] = BUILTIN_SERVICE_PLUGINS.map((def) => {
    const prefs: Record<string, PluginPrefValue> = {};
    for (const f of def.configFields) {
      if (f.type !== "secret" && f.defaultValue !== undefined) {
        prefs[f.key] = f.defaultValue;
      }
    }
    Object.assign(prefs, prefsMap[def.id] ?? {});

    const sec = secretsMap[def.id] ?? {};
    const secretFields: Record<string, boolean> = {};
    for (const f of def.configFields) {
      if (f.type === "secret") secretFields[f.key] = Boolean(sec[f.key]);
    }
    const hasSecret = Object.values(secretFields).some(Boolean);
    const platformSupported = def.platformCheck ? def.platformCheck() : true;

    let configured = true;
    if (def.authMode === "credentials") {
      const requiredFields = def.configFields.filter((f) => f.required);
      if (requiredFields.length > 0) {
        configured = requiredFields.every((f) =>
          f.type === "secret"
            ? Boolean(sec[f.key])
            : prefs[f.key] !== undefined && String(prefs[f.key]).trim().length > 0,
        );
      } else {
        configured = hasSecret || Boolean(prefs.mcpUrl);
      }
    } else if (def.authMode === "local_os") {
      configured = platformSupported;
    }

    return {
      id: def.id,
      name: def.name,
      nameZh: def.nameZh,
      description: def.description,
      descriptionZh: def.descriptionZh,
      category: def.category,
      region: def.region,
      authMode: def.authMode,
      defaultEnabled: def.defaultEnabled,
      enabled: enabledSet.has(def.id),
      configured,
      hasSecret,
      secretFields,
      platformSupported,
      brandDomain: def.brandDomain,
      iconKey: def.iconKey,
      isCustom: false,
      supportsWriteConfirmation: def.methods.some((m) => m.mode === "write"),
      methods: def.methods,
      configFields: def.configFields,
      prefs,
      keywords: def.keywords,
    };
  });

  const customPublic = customPlugins.map((c) =>
    customPluginToPublic(c, enabledSet, secretsMap),
  );
  const plugins = [...builtInPublic, ...customPublic];
  const enabledPluginIds = plugins.filter((p) => p.enabled).map((p) => p.id);

  return {
    categories: SERVICE_PLUGIN_CATEGORIES,
    plugins,
    enabledPluginIds,
    customPlugins,
  };
}

export async function updateServicePlugins(
  rawPatch: unknown,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PluginsListResponse> {
  const parsed = pluginUpdateRequestSchema.safeParse(rawPatch);
  if (!parsed.success) {
    throw new PluginDriverError("invalid_input", "Invalid plugin update payload.", 400);
  }
  const patch = parsed.data;
  const current = readServicePluginsConfig(env);
  let customPlugins = [...(current.customPlugins ?? [])];
  const enabledSet = resolveEnabledIdSet(env, customPlugins);
  const pluginPrefs: Record<string, Record<string, PluginPrefValue>> = {};
  for (const [k, v] of Object.entries(current.pluginPrefs ?? {})) {
    pluginPrefs[k] = { ...v };
  }

  const assertKnownPlugin = (id: string) => {
    if (!BUILTIN_BY_ID.has(id) && !customPlugins.some((c) => c.id === id)) {
      throw new PluginDriverError("plugin_not_found", `Unknown service plugin "${id}".`, 404);
    }
  };

  if (patch.addCustomPlugin) {
    const input = patch.addCustomPlugin;
    await assertSafeExternalUrl(input.endpointUrl, {
      env,
      requireHttps: true,
      skipDnsCheck: true,
    });
    const slugBase =
      (input.id ?? input.name)
        .toLowerCase()
        .replace(/^custom:/, "")
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || `svc-${Date.now().toString(36)}`;
    const id = `custom:${slugBase}`;
    let domain = "custom.service";
    try {
      domain = new URL(input.endpointUrl).hostname;
    } catch {
      /* ignore */
    }
    const storedEntry: StoredCustomPlugin = {
      id,
      name: input.name,
      ...(input.description ? { description: input.description } : {}),
      category: input.category ?? "developer-custom",
      endpointUrl: input.endpointUrl,
      kind: input.kind ?? "json",
      brandDomain: domain,
    };
    customPlugins = [...customPlugins.filter((c) => c.id !== id), storedEntry].slice(0, 32);
    enabledSet.add(id);
    if (input.bearerToken?.trim()) {
      savePluginSecrets(id, { bearerToken: input.bearerToken.trim() }, env);
    }
  }

  if (patch.removeCustomPluginId) {
    const rmId = patch.removeCustomPluginId;
    customPlugins = customPlugins.filter((c) => c.id !== rmId);
    enabledSet.delete(rmId);
    delete pluginPrefs[rmId];
    removePluginSecrets(rmId, undefined, env);
  }

  if (patch.enabledPluginIds !== undefined) {
    enabledSet.clear();
    for (const id of patch.enabledPluginIds) {
      assertKnownPlugin(id);
      enabledSet.add(id);
    }
  }

  if (patch.toggle) {
    assertKnownPlugin(patch.toggle.pluginId);
    if (patch.toggle.enabled) enabledSet.add(patch.toggle.pluginId);
    else enabledSet.delete(patch.toggle.pluginId);
  }

  if (patch.configure) {
    const { pluginId, prefs, secrets, clearSecrets } = patch.configure;
    assertKnownPlugin(pluginId);
    const builtIn = BUILTIN_BY_ID.get(pluginId);
    const secretFieldKeys = new Set(
      (builtIn?.configFields ?? [])
        .filter((f) => f.type === "secret")
        .map((f) => f.key),
    );
    if (prefs) {
      const nextPrefs = { ...(pluginPrefs[pluginId] ?? {}) };
      for (const [k, v] of Object.entries(prefs)) {
        // Guardrail: never allow secret fields to be persisted in plaintext runtime.json
        if (secretFieldKeys.has(k)) {
          throw new PluginDriverError(
            "invalid_input",
            `Field "${k}" is a secret and must be sent via "secrets" (vault-encrypted).`,
            400,
          );
        }
        nextPrefs[k] = v;
      }
      pluginPrefs[pluginId] = nextPrefs;
    }
    if (clearSecrets?.length) {
      removePluginSecrets(pluginId, clearSecrets, env);
    }
    if (secrets && Object.keys(secrets).length > 0) {
      // Validate webhook URL secrets immediately against SSRF rules
      if (typeof secrets.webhookUrl === "string" && secrets.webhookUrl.trim()) {
        await assertSafeExternalUrl(secrets.webhookUrl.trim(), {
          env,
          requireHttps: true,
          skipDnsCheck: true,
        });
      }
      savePluginSecrets(pluginId, secrets, env);
    }
  }

  writeServicePluginsConfig(
    {
      enabledPluginIds: Array.from(enabledSet),
      pluginPrefs,
      customPlugins,
    },
    env,
  );
  return listServicePlugins(env);
}

export async function invokeServicePlugin(
  rawReq: unknown,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<unknown> {
  const parsed = pluginInvokeRequestSchema.safeParse(rawReq);
  if (!parsed.success) {
    throw new PluginDriverError("invalid_input", "Invalid plugin invoke request.", 400);
  }
  const req = parsed.data;
  const stored = readServicePluginsConfig(env);
  const customPlugins = stored.customPlugins ?? [];
  const enabledSet = resolveEnabledIdSet(env, customPlugins);

  const builtIn = BUILTIN_BY_ID.get(req.pluginId);
  const custom = !builtIn ? customPlugins.find((c) => c.id === req.pluginId) : undefined;
  if (!builtIn && !custom) {
    throw new PluginDriverError("plugin_not_found", `Plugin "${req.pluginId}" not found.`, 404);
  }

  if (req.op === "cancel") {
    if (req.confirmToken) pendingWrites.delete(req.confirmToken);
    return { ok: true, cancelled: true };
  }

  if (!enabledSet.has(req.pluginId)) {
    throw new PluginDriverError(
      "plugin_disabled",
      `Plugin "${req.pluginId}" is disabled in Service Market.`,
      403,
    );
  }

  if (builtIn?.platformCheck && !builtIn.platformCheck()) {
    throw new PluginDriverError(
      "platform_unsupported",
      `Plugin "${req.pluginId}" is not supported on this OS platform.`,
      400,
    );
  }

  const prefs: Record<string, PluginPrefValue> = {};
  if (builtIn) {
    for (const f of builtIn.configFields) {
      if (f.type !== "secret" && f.defaultValue !== undefined) {
        prefs[f.key] = f.defaultValue;
      }
    }
  }
  Object.assign(prefs, stored.pluginPrefs?.[req.pluginId] ?? {});
  const secrets = getPluginSecrets(req.pluginId, env);
  const ctx: DriverContext = { prefs, secrets, signal, env };

  const methodSpec = builtIn?.methods.find((m) => m.name === req.method);
  const isWriteMethod = methodSpec?.mode === "write";

  if (req.op === "write_preview") {
    if (!builtIn || !isWriteMethod || !builtIn.writePreview) {
      throw new PluginDriverError(
        "invalid_input",
        `Method "${req.method}" on "${req.pluginId}" does not support two-phase write preview.`,
        400,
      );
    }
    const args = req.args ?? {};
    const preview = await builtIn.writePreview(req.method, args, ctx);
    const token = randomUUID();
    const expiresAtMs = Date.now() + getWriteTokenTtlMs(env);
    pendingWrites.set(token, {
      token,
      pluginId: req.pluginId,
      method: req.method,
      args,
      expiresAtMs,
    });
    const out: PluginWritePreviewResult = {
      requiresConfirmation: true,
      confirmToken: token,
      expiresAt: new Date(expiresAtMs).toISOString(),
      pluginId: req.pluginId,
      method: req.method,
      preview,
    };
    return out;
  }

  if (req.op === "confirm") {
    const token = req.confirmToken?.trim();
    if (!token) {
      throw new PluginDriverError(
        "confirmation_required",
        "Confirm operation requires a valid confirmToken from write_preview.",
        403,
      );
    }
    const pending = pendingWrites.get(token);
    pendingWrites.delete(token);
    if (
      !pending ||
      pending.expiresAtMs < Date.now() ||
      pending.pluginId !== req.pluginId ||
      pending.method !== req.method
    ) {
      throw new PluginDriverError(
        "confirmation_expired",
        "Confirmation token is invalid or expired. Please preview again.",
        409,
      );
    }
    if (!builtIn) {
      throw new PluginDriverError("invalid_input", "Custom plugins are read-only.", 403);
    }
    return await builtIn.invoke(pending.method, pending.args, ctx);
  }

  // Standard invoke: strictly block write methods unless confirmed via two-phase flow!
  if (isWriteMethod) {
    throw new PluginDriverError(
      "confirmation_required",
      `Write method "${req.method}" requires two-phase confirmation (call op="write_preview" then op="confirm").`,
      403,
    );
  }

  const args = req.args ?? {};
  if (builtIn) {
    return await builtIn.invoke(req.method, args, ctx);
  }
  return await invokeCustomPlugin(custom!, req.method, args, ctx);
}
