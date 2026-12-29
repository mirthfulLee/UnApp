import type {
  PluginAuthMode,
  PluginConfigFieldSpec,
  PluginMethodSpec,
  PluginRegion,
  ServicePluginCategoryId,
} from "../../src/servicePluginTypes.ts";

export type StandalonePluginDescriptor = {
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
  readonly licenseCompatibility: readonly ("MIT" | "Apache-2.0")[];
  readonly methods: readonly PluginMethodSpec[];
  readonly configFields: readonly PluginConfigFieldSpec[];
  readonly keywords: readonly string[];
};

/**
 * Standalone, zero-conflict plugin descriptors for UnApp's Service Marketplace
 * and Tool Registry. Can be imported by `bridge/servicePlugins.ts` or any MCP
 * host integration without requiring invasive edits to shared core files.
 */
export const BROWSER_BRIDGE_PLUGIN_DESCRIPTORS: readonly StandalonePluginDescriptor[] =
  Object.freeze([
    {
      id: "agent-reach-cli",
      name: "Agent-Reach Fast Reader (MIT)",
      nameZh: "Agent-Reach 跨平台快检（MIT）",
      description:
        "Reuses local open-source Agent-Reach CLI for fast read-only search & article reading across Xiaohongshu, Bilibili, YouTube, Reddit, X, Weibo, V2EX, GitHub, and RSS, with automatic fallback to Authenticated Browser Bridge.",
      descriptionZh:
        "复用本地开源 Agent-Reach（MIT）进行小红书、B站、YouTube、Reddit、X、微博、V2EX、GitHub 与 RSS 高速只读检索，未安装时自动无缝降级到有状态浏览器桥接",
      category: "search-info",
      region: "global",
      authMode: "local_os",
      defaultEnabled: true,
      brandDomain: "github.com",
      iconKey: "compass",
      licenseCompatibility: ["MIT"],
      methods: [
        {
          name: "doctor",
          label: "Health Check",
          labelZh: "通道体检",
          mode: "read",
          description: "Check local agent-reach installation and per-platform readiness",
          argKeys: ["forceRefresh"],
        },
        {
          name: "search",
          label: "Search Content",
          labelZh: "跨平台检索",
          mode: "read",
          description: "Unified read-only content search with browser fallback",
          argKeys: ["platform", "query", "limit", "preferBrowser"],
        },
        {
          name: "read",
          label: "Read URL",
          labelZh: "正文读取",
          mode: "read",
          description: "Unified structured content reading with browser fallback",
          argKeys: ["url", "platform", "preferBrowser"],
        },
      ],
      configFields: [],
      keywords: [
        "agent-reach",
        "小红书",
        "bilibili",
        "b站",
        "youtube",
        "reddit",
        "twitter",
        "weibo",
        "v2ex",
        "rss",
      ],
    },
    {
      id: "authenticated-browser-bridge",
      name: "Authenticated Browser Bridge (@playwright/mcp)",
      nameZh: "有状态浏览器桥接（伴侣扩展 / 持久 Profile / CDP）",
      description:
        "Reuse your real logged-in sessions via the Chrome/Edge MV3 companion extension, a managed persistent Chromium profile, or CDP attach — compatible with Apache-2.0 @playwright/mcp.",
      descriptionZh:
        "通过 Chrome/Edge 伴侣扩展、独立持久化 Profile 或 CDP 调试附着，零扫码复用已登录的小红书、淘宝、京东、B站等会话，兼容官方 @playwright/mcp（Apache-2.0）",
      category: "developer-custom",
      region: "global",
      authMode: "local_os",
      defaultEnabled: true,
      brandDomain: "playwright.dev",
      iconKey: "globe",
      licenseCompatibility: ["MIT", "Apache-2.0"],
      methods: [
        {
          name: "status",
          label: "Bridge Status",
          labelZh: "桥接状态",
          mode: "read",
          description: "Inspect bridge mode, detected browsers, and extension relay",
          argKeys: [],
        },
        {
          name: "mcp_config",
          label: "Playwright MCP Config",
          labelZh: "生成 MCP 配置",
          mode: "read",
          description: "Generate ready-to-mount @playwright/mcp config for selected mode",
          argKeys: ["mode"],
        },
        {
          name: "open_login",
          label: "Open Login Window",
          labelZh: "一键打开登录窗口",
          mode: "write",
          description: "Open visible login window in managed profile or companion browser",
          argKeys: ["platform", "url", "mode"],
        },
      ],
      configFields: [
        {
          key: "mode",
          label: "Bridge Mode",
          labelZh: "桥接模式",
          type: "select",
          options: [
            { value: "extension", label: "Chrome/Edge 伴侣扩展 (extension)" },
            { value: "persistent-profile", label: "受管持久 Profile (persistent-profile)" },
            { value: "cdp-attach", label: "调试端口附着 (cdp-attach)" },
          ],
          defaultValue: "persistent-profile",
        },
        {
          key: "cdpEndpoint",
          label: "CDP Endpoint (Mode C)",
          labelZh: "CDP 调试端点（模式 C）",
          type: "url",
          placeholder: "http://127.0.0.1:9222",
        },
      ],
      keywords: [
        "playwright",
        "browser",
        "extension",
        "profile",
        "cdp",
        "浏览器桥接",
        "伴侣扩展",
        "登录态",
      ],
    },
    {
      id: "xiaohongshu-creator-bridge",
      name: "Xiaohongshu Authenticated Search & Drafts",
      nameZh: "小红书登录态搜笔记与创作者草稿",
      description:
        "Authenticated Xiaohongshu keyword search (metrics + warning comments) and Creator Center draft pre-fill. Defaults to draft mode; publishing strictly requires explicit ActionConfirmCard confirmation.",
      descriptionZh:
        "带登录态检索小红书笔记与热门排雷评论，并在创作者中心自动预填图文草稿（默认仅存草稿，正式发布强制弹窗确认）",
      category: "search-info",
      region: "cn",
      authMode: "local_os",
      defaultEnabled: true,
      brandDomain: "xiaohongshu.com",
      iconKey: "sparkles",
      licenseCompatibility: ["MIT", "Apache-2.0"],
      methods: [
        {
          name: "search",
          label: "Search Notes",
          labelZh: "登录态搜笔记",
          mode: "read",
          description: "Search notes with metrics and hot warning comments",
          argKeys: ["query", "limit", "preferBrowser"],
        },
        {
          name: "prepare_or_publish_note",
          label: "Draft / Publish Note",
          labelZh: "图文草稿与确认发布",
          mode: "write",
          description:
            "Pre-fill Creator Center draft (default) or publish with explicit confirmationToken",
          argKeys: [
            "title",
            "body",
            "tags",
            "imagePaths",
            "mode",
            "confirmed",
            "confirmationToken",
          ],
        },
      ],
      configFields: [],
      keywords: [
        "小红书",
        "xiaohongshu",
        "创作者中心",
        "发笔记",
        "草稿",
        "排雷",
        "避坑",
      ],
    },
    {
      id: "ecommerce-authenticated-bridge",
      name: "Taobao & JD Authenticated Compare & Cart",
      nameZh: "淘宝 / 京东登录态比价与加购（止步收银台）",
      description:
        "Authenticated Taobao/Tmall and JD price & coupon comparison, SKU specs, real reviews, and Add-to-Cart / Order Confirmation preview with an unbypassable Hard Payment Blocker.",
      descriptionZh:
        "带登录态提取淘宝/天猫/京东真实券后价、SKU 与评论摘要，支持选定 SKU 加购或推进至确认订单页核对金额，代码层硬锁禁止任何自动支付",
      category: "shopping",
      region: "cn",
      authMode: "local_os",
      defaultEnabled: true,
      brandDomain: "taobao.com",
      iconKey: "shopping-bag",
      licenseCompatibility: ["MIT", "Apache-2.0"],
      methods: [
        {
          name: "compare",
          label: "Compare Products",
          labelZh: "真实比价与SKU",
          mode: "read",
          description: "Extract real prices, post-coupon prices, SKUs, and reviews",
          argKeys: ["items"],
        },
        {
          name: "cart_or_checkout_preview",
          label: "Add to Cart / Checkout Preview",
          labelZh: "加购与核对订单（严禁支付）",
          mode: "write",
          description:
            "Add selected SKU to cart or stop at Order Confirmation preview (payment permanently blocked)",
          argKeys: ["platform", "url", "skuId", "skuLabel", "quantity", "stage"],
        },
      ],
      configFields: [],
      keywords: [
        "淘宝",
        "天猫",
        "京东",
        "taobao",
        "jd",
        "比价",
        "券后价",
        "加购",
        "购物车",
        "sku",
      ],
    },
  ]);

export const BROWSER_BRIDGE_MCP_TOOL_NAMES = Object.freeze([
  "agent_reach_doctor",
  "app_content_search",
  "app_content_read",
  "app_browser_bridge_status",
  "app_browser_mcp_config",
  "app_browser_open_login",
  "app_xiaohongshu_search",
  "app_xiaohongshu_note",
  "app_ecommerce_compare",
  "app_ecommerce_cart_checkout",
] as const);
