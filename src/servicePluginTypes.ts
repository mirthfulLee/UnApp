import { z } from "zod/v4";

export const SERVICE_PLUGIN_CATEGORY_IDS = [
  "search-info",
  "travel-lifestyle",
  "shopping",
  "mail-calendar",
  "collaboration",
  "media-culture",
  "developer-custom",
] as const;

export type ServicePluginCategoryId =
  (typeof SERVICE_PLUGIN_CATEGORY_IDS)[number];

export const servicePluginCategoryIdSchema = z.enum(
  SERVICE_PLUGIN_CATEGORY_IDS,
);

export type ServicePluginCategoryMeta = {
  readonly id: ServicePluginCategoryId;
  readonly name: string;
  readonly nameZh: string;
  readonly description: string;
  readonly descriptionZh: string;
  readonly iconKey: string;
};

export const SERVICE_PLUGIN_CATEGORIES: readonly ServicePluginCategoryMeta[] = [
  {
    id: "search-info",
    name: "Search & Info",
    nameZh: "搜索与资讯",
    description: "Web search, community guides, encyclopedias, papers & RSS.",
    descriptionZh: "全网搜索、小红书/知乎攻略、维基百科、学术论文与 RSS 订阅",
    iconKey: "search",
  },
  {
    id: "travel-lifestyle",
    name: "Travel & Lifestyle",
    nameZh: "出行与生活",
    description: "Global & domestic maps, real routing polylines, weather & FX.",
    descriptionZh: "全球与高德/谷歌地图、真实路线规划、实时天气与汇率换算",
    iconKey: "map-pin",
  },
  {
    id: "shopping",
    name: "Shopping & Deals",
    nameZh: "购物与消费",
    description: "Product comparison, spec extraction, JD/Taobao/SMZDM & Amazon.",
    descriptionZh: "全网导购比价、商品参数深抓、京东淘宝什么值得买与 Amazon",
    iconKey: "shopping-bag",
  },
  {
    id: "mail-calendar",
    name: "Mail & Calendar",
    nameZh: "邮件与日程",
    description: "Apple Mail/Calendar, read-only IMAP (QQ/163/Gmail/Outlook/iCloud) & Google.",
    descriptionZh: "Apple 邮件日历、只读通用邮箱（QQ/163/Gmail/Outlook/iCloud）与 Google",
    iconKey: "mail",
  },
  {
    id: "collaboration",
    name: "Collaboration & Chat",
    nameZh: "协作与社交",
    description: "Feishu, WeCom/DingTalk, Notion, Slack/Telegram & Linear.",
    descriptionZh: "飞书、企业微信/钉钉、Notion、Slack/Telegram 与 Linear",
    iconKey: "messages-square",
  },
  {
    id: "media-culture",
    name: "Media & Culture",
    nameZh: "影音与文化",
    description: "Bilibili, YouTube & Douban books/movies/music metadata.",
    descriptionZh: "哔哩哔哩、YouTube 与豆瓣书影音检索及条目详情",
    iconKey: "clapperboard",
  },
  {
    id: "developer-custom",
    name: "Developer & Custom",
    nameZh: "开发与自定义",
    description: "GitHub (with local gh CLI reuse) and custom HTTPS JSON/RSS/MCP plugins.",
    descriptionZh: "GitHub（支持复用本机 gh 登录）及自定义 HTTPS 扩展插件",
    iconKey: "code-2",
  },
] as const;

export type PluginAuthMode =
  | "none"
  | "optional_key"
  | "credentials"
  | "oauth"
  | "local_os";

export type PluginRegion = "global" | "cn" | "intl";

export type PluginMethodSpec = {
  readonly name: string;
  readonly label: string;
  readonly labelZh: string;
  readonly mode: "read" | "write";
  readonly description: string;
  readonly argKeys: readonly string[];
};

export type PluginConfigFieldSpec = {
  readonly key: string;
  readonly label: string;
  readonly labelZh: string;
  readonly type: "text" | "secret" | "url" | "select" | "boolean" | "number";
  readonly placeholder?: string;
  readonly required?: boolean;
  readonly options?: readonly { value: string; label: string }[];
  readonly defaultValue?: string | number | boolean;
};

export type PluginPrefValue = string | number | boolean;

export type CustomPluginKind = "json" | "rss" | "mcp";

export const SAFE_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9:_-]{1,63}$/;

export const customPluginStoredSchema = z.strictObject({
  id: z.string().trim().regex(/^custom:[a-z0-9][a-z0-9_-]{1,48}$/),
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(240).optional(),
  category: servicePluginCategoryIdSchema.default("developer-custom"),
  endpointUrl: z.string().trim().min(8).max(512),
  kind: z.enum(["json", "rss", "mcp"]).default("json"),
  brandDomain: z.string().trim().max(120).optional(),
});

export type StoredCustomPlugin = z.infer<typeof customPluginStoredSchema>;

export const customPluginCreateSchema = z.strictObject({
  id: z
    .string()
    .trim()
    .regex(/^(?:custom:)?[a-z0-9][a-z0-9_-]{1,48}$/)
    .optional(),
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(240).optional(),
  category: servicePluginCategoryIdSchema.optional(),
  endpointUrl: z.string().trim().min(8).max(512),
  kind: z.enum(["json", "rss", "mcp"]).optional(),
  bearerToken: z.string().max(4096).optional(),
});

export type CustomPluginCreateInput = z.infer<typeof customPluginCreateSchema>;

export const pluginPrefValueSchema = z.union([
  z.string().max(512),
  z.number().finite(),
  z.boolean(),
]);

export const storedServicePluginsConfigSchema = z.strictObject({
  enabledPluginIds: z
    .array(z.string().trim().regex(SAFE_PLUGIN_ID_RE))
    .max(128)
    .optional(),
  pluginPrefs: z
    .record(
      z.string().trim().regex(SAFE_PLUGIN_ID_RE),
      z.record(z.string().trim().min(1).max(48), pluginPrefValueSchema),
    )
    .optional(),
  customPlugins: z.array(customPluginStoredSchema).max(32).optional(),
});

export type StoredServicePluginsConfig = z.infer<
  typeof storedServicePluginsConfigSchema
>;

export type PublicServicePlugin = {
  id: string;
  name: string;
  nameZh: string;
  description: string;
  descriptionZh: string;
  category: ServicePluginCategoryId;
  region: PluginRegion;
  authMode: PluginAuthMode;
  defaultEnabled: boolean;
  enabled: boolean;
  configured: boolean;
  hasSecret: boolean;
  secretFields: Record<string, boolean>;
  platformSupported: boolean;
  brandDomain: string;
  iconKey: string;
  isCustom: boolean;
  supportsWriteConfirmation: boolean;
  methods: readonly PluginMethodSpec[];
  configFields: readonly PluginConfigFieldSpec[];
  prefs: Record<string, PluginPrefValue>;
  keywords: readonly string[];
  endpointUrl?: string;
  customKind?: CustomPluginKind;
};

export type PluginsListResponse = {
  categories: readonly ServicePluginCategoryMeta[];
  plugins: PublicServicePlugin[];
  enabledPluginIds: string[];
  customPlugins: StoredCustomPlugin[];
};

export const pluginUpdateRequestSchema = z.strictObject({
  enabledPluginIds: z
    .array(z.string().trim().regex(SAFE_PLUGIN_ID_RE))
    .max(128)
    .optional(),
  toggle: z
    .strictObject({
      pluginId: z.string().trim().regex(SAFE_PLUGIN_ID_RE),
      enabled: z.boolean(),
    })
    .optional(),
  configure: z
    .strictObject({
      pluginId: z.string().trim().regex(SAFE_PLUGIN_ID_RE),
      prefs: z
        .record(z.string().trim().min(1).max(48), pluginPrefValueSchema)
        .optional(),
      secrets: z
        .record(z.string().trim().min(1).max(48), z.string().max(4096))
        .optional(),
      clearSecrets: z.array(z.string().trim().min(1).max(48)).max(16).optional(),
    })
    .optional(),
  addCustomPlugin: customPluginCreateSchema.optional(),
  removeCustomPluginId: z
    .string()
    .trim()
    .regex(/^custom:[a-z0-9][a-z0-9_-]{1,48}$/)
    .optional(),
});

export type PluginUpdateRequest = z.infer<typeof pluginUpdateRequestSchema>;

export const pluginInvokeRequestSchema = z.strictObject({
  pluginId: z.string().trim().regex(SAFE_PLUGIN_ID_RE),
  method: z.string().trim().min(1).max(64),
  op: z.enum(["invoke", "write_preview", "confirm", "cancel"]).default("invoke"),
  args: z.record(z.string(), z.unknown()).optional(),
  confirmToken: z.string().trim().min(8).max(128).optional(),
});

export type PluginInvokeRequest = z.infer<typeof pluginInvokeRequestSchema>;

// Dual-layer structured result types consumed by 4C detail/route UI views

export type GeoBoundingBox = {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
};

export type SearchResultItem = {
  id?: string;
  title: string;
  url: string;
  snippet: string;
  source?: string;
  publishedAt?: string;
  score?: number;
  contentExcerpt?: string;
  imageUrl?: string;
  extra?: Record<string, string | number | boolean>;
};

export type ArticleDetailResult = {
  url: string;
  title: string;
  byline?: string;
  siteName?: string;
  publishedAt?: string;
  excerpt: string;
  paragraphs: string[];
  wordCount: number;
  imageUrl?: string;
};

export type PlaceSearchItem = {
  id: string;
  name: string;
  category: string;
  address: string;
  lat: number;
  lng: number;
  bbox?: GeoBoundingBox;
  placeType?: string;
  osmId?: string;
  osmType?: string;
  rating?: number;
  source: string;
};

export type PlaceDetailResult = {
  id: string;
  name: string;
  category: string;
  address: string;
  lat: number;
  lng: number;
  addressParts?: Record<string, string>;
  openingHours?: string;
  phone?: string;
  website?: string;
  navigationLinks: {
    amap: string;
    googleMaps: string;
    osm: string;
  };
  source: string;
};

export type RouteStep = {
  instruction: string;
  distanceMeters: number;
  durationSeconds?: number;
  roadName?: string;
};

export type RoutePlanResult = {
  mode: "driving" | "walking" | "cycling" | "transit";
  distanceMeters: number;
  durationSeconds: number;
  from: { lat: number; lng: number; label?: string };
  to: { lat: number; lng: number; label?: string };
  /** Polyline coordinates as [lat, lng][] pairs directly compatible with Leaflet. */
  geometry: [number, number][];
  steps: RouteStep[];
  source: string;
};

export type ProductSearchItem = {
  id: string;
  title: string;
  brand?: string;
  price?: number;
  priceText?: string;
  currency?: string;
  rating?: number;
  source: string;
  highlights: string[];
  url: string;
  image?: string;
};

export type ProductDetailResult = {
  url: string;
  title: string;
  brand?: string;
  price?: number;
  priceText?: string;
  currency?: string;
  availability?: string;
  rating?: number;
  reviewCount?: number;
  images: string[];
  description: string;
  specs: Record<string, string>;
  pros: string[];
  cons: string[];
  source: string;
};

export type MailMessageSummary = {
  id: string;
  uid?: number;
  subject: string;
  from: string;
  date: string;
  snippet?: string;
  source: string;
};

export type MailMessageDetail = {
  id: string;
  uid?: number;
  subject: string;
  from: string;
  to?: string;
  date: string;
  bodyText: string;
  truncated: boolean;
  source: string;
};

export type WeatherDaySummary = {
  date: string;
  weekdayZh?: string;
  weekdayEn?: string;
  tempMin: number;
  tempMax: number;
  apparentMin?: number;
  apparentMax?: number;
  weatherCode: number;
  condition: string;
  conditionZh?: string;
  conditionEn?: string;
  precipitationProb?: number;
  precipitationMm?: number;
  windSpeedMax?: number;
  comfortHintZh?: string;
  comfortHintEn?: string;
};

export type WeatherForecastResult = {
  city: string;
  resolvedQuery?: string;
  geocoder?: string;
  lat: number;
  lng: number;
  unit: "C" | "F";
  current: {
    temperature: number;
    apparentTemperature?: number;
    humidity?: number;
    windSpeed?: number;
    weatherCode: number;
    condition: string;
    conditionZh?: string;
    conditionEn?: string;
  };
  daily: WeatherDaySummary[];
  today?: WeatherDaySummary;
  tomorrow?: WeatherDaySummary;
  source: string;
};

export type ExchangeRateResult = {
  base: string;
  amount: number;
  updatedAt: string;
  rates: Record<string, number>;
  converted?: {
    target: string;
    rate: number;
    result: number;
  };
  source: string;
};

export type PluginWritePreviewResult = {
  requiresConfirmation: true;
  confirmToken: string;
  expiresAt: string;
  pluginId: string;
  method: string;
  preview: Record<string, unknown>;
};

export const DEFAULT_ENABLED_PLUGIN_IDS: readonly string[] = [
  "web-search",
  "social-guides",
  "wikipedia",
  "maps-routing",
  "amap",
  "weather",
  "exchange-rates",
  "shopping-compare",
  "agent-reach-cli",
  "authenticated-browser-bridge",
  "xiaohongshu-creator-bridge",
  "ecommerce-authenticated-bridge",
];

export const IMAP_PRESETS = {
  qq: { label: "QQ 邮箱", host: "imap.qq.com", port: 993 },
  "163": { label: "网易 163 邮箱", host: "imap.163.com", port: 993 },
  gmail: { label: "Gmail", host: "imap.gmail.com", port: 993 },
  outlook: { label: "Outlook / Hotmail", host: "outlook.office365.com", port: 993 },
  icloud: { label: "iCloud Mail", host: "imap.mail.me.com", port: 993 },
  custom: { label: "自定义 IMAP", host: "", port: 993 },
} as const;
