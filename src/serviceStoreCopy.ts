import type {
  PublicServicePlugin,
  ServicePluginCategoryId,
} from "./servicePluginTypes.ts";

export type BilingualText = {
  readonly en: string;
  readonly zh: string;
};

export type PluginDisplayCopy = {
  readonly name: BilingualText;
  readonly description: BilingualText;
  readonly brandBg: string;
  readonly brandAccent: string;
  readonly monogram: string;
};

export const CATEGORY_DISPLAY_COPY: Record<
  ServicePluginCategoryId,
  { readonly name: BilingualText; readonly description: BilingualText }
> = {
  "search-info": {
    name: { en: "Search & Info", zh: "搜索与资讯" },
    description: {
      en: "Web search, community guides, encyclopedias, papers & RSS.",
      zh: "全网搜索、小红书/知乎攻略、维基百科、学术论文与 RSS 订阅",
    },
  },
  "travel-lifestyle": {
    name: { en: "Travel & Lifestyle", zh: "出行与生活" },
    description: {
      en: "Global & local maps, routes, live weather, and currency rates.",
      zh: "全球与高德/谷歌地图、路线规划、实时天气与汇率换算",
    },
  },
  shopping: {
    name: { en: "Shopping & Deals", zh: "购物与消费" },
    description: {
      en: "Product search, spec comparison, JD/Taobao/SMZDM & Amazon.",
      zh: "全网导购比价、商品参数整理、京东淘宝什么值得买与 Amazon",
    },
  },
  "mail-calendar": {
    name: { en: "Mail & Calendar", zh: "邮件与日程" },
    description: {
      en: "Apple Mail & Calendar, universal email (QQ/163/Gmail/Outlook/iCloud), and Google.",
      zh: "Apple 邮件日历、通用邮箱（QQ/163/Gmail/Outlook/iCloud）与 Google",
    },
  },
  collaboration: {
    name: { en: "Collaboration & Chat", zh: "协作与社交" },
    description: {
      en: "Feishu, WeCom/DingTalk, Notion, Slack/Telegram & Linear.",
      zh: "飞书、企业微信/钉钉、Notion、Slack/Telegram 与 Linear",
    },
  },
  "media-culture": {
    name: { en: "Media & Culture", zh: "影音与文化" },
    description: {
      en: "Bilibili, YouTube & Douban books, movies, and music.",
      zh: "哔哩哔哩、YouTube 与豆瓣书影音检索及条目详情",
    },
  },
  "developer-custom": {
    name: { en: "Developer & Custom", zh: "开发与自定义" },
    description: {
      en: "GitHub repositories & issues plus your own HTTPS data services.",
      zh: "GitHub 仓库与议题，以及你自行添加的 HTTPS 扩展服务",
    },
  },
};

export const PLUGIN_DISPLAY_COPY: Record<string, PluginDisplayCopy> = {
  "web-search": {
    name: { en: "Web Search", zh: "网页搜索" },
    description: {
      en: "Search the web and read clean article summaries with zero setup.",
      zh: "免配置聚合全网搜索，自动整理干净的网页正文与摘要",
    },
    brandBg: "#DE5833",
    brandAccent: "#FDE8E2",
    monogram: "搜",
  },
  "social-guides": {
    name: { en: "Xiaohongshu & Zhihu", zh: "小红书 / 知乎攻略" },
    description: {
      en: "Find real lifestyle guides, dining tips, and honest reviews.",
      zh: "定向检索小红书、知乎生活攻略、探店避坑与深度测评",
    },
    brandBg: "#FF2442",
    brandAccent: "#FFE5E9",
    monogram: "红",
  },
  wikipedia: {
    name: { en: "Wikipedia", zh: "维基百科" },
    description: {
      en: "Look up multilingual encyclopedia entries and clear summaries.",
      zh: "直连维基百科查询中英文词条与权威背景摘要",
    },
    brandBg: "#334155",
    brandAccent: "#E2E8F0",
    monogram: "W",
  },
  "hackernews-reddit": {
    name: { en: "Hacker News & Reddit", zh: "Hacker News & Reddit" },
    description: {
      en: "Browse trending tech discussions and top community threads.",
      zh: "获取极客热议榜单、社区讨论与高赞评论摘要",
    },
    brandBg: "#FF6600",
    brandAccent: "#FFEDD5",
    monogram: "HN",
  },
  arxiv: {
    name: { en: "ArXiv Papers", zh: "ArXiv 学术论文" },
    description: {
      en: "Search academic preprints, abstracts, authors, and PDF links.",
      zh: "直查学术论文、摘要、作者信息与 PDF 链接",
    },
    brandBg: "#B31B1B",
    brandAccent: "#FEE2E2",
    monogram: "Ar",
  },
  "rss-feeds": {
    name: { en: "RSS Feeds", zh: "RSS 资讯订阅" },
    description: {
      en: "Follow curated or personal RSS blogs and read full articles.",
      zh: "订阅精选或个人 RSS 博客源，随时拉取干净全文",
    },
    brandBg: "#EA580C",
    brandAccent: "#FFEDD5",
    monogram: "RS",
  },
  "maps-routing": {
    name: { en: "Global Maps & Routes", zh: "全球地图与路线" },
    description: {
      en: "Search places, view shop details, and plan driving or walking routes.",
      zh: "免配置搜索全球地点与店铺，规划驾车、步行和骑行路线",
    },
    brandBg: "#0F766E",
    brandAccent: "#CCFBF1",
    monogram: "图",
  },
  amap: {
    name: { en: "AMap (Gaode)", zh: "高德地图" },
    description: {
      en: "Instant Gaode navigation links; add an optional key for live domestic routes.",
      zh: "免配置生成高德精准导航；可选填高德 Key 查国内店铺与公交地铁",
    },
    brandBg: "#1677FF",
    brandAccent: "#DBEAFE",
    monogram: "高",
  },
  "google-maps": {
    name: { en: "Google Maps", zh: "Google Maps" },
    description: {
      en: "Instant Google Maps directions; optional key unlocks overseas place ratings.",
      zh: "免配置生成 Google Maps 导航，可选填 Key 查海外评分与店铺",
    },
    brandBg: "#1A73E8",
    brandAccent: "#DBEAFE",
    monogram: "G",
  },
  weather: {
    name: { en: "Live Weather", zh: "实时天气" },
    description: {
      en: "Real-time temperature, rain alerts, and 7-day city forecasts.",
      zh: "免配置查询全球城市实时天气、体感气温与未来 7 天预报",
    },
    brandBg: "#0284C7",
    brandAccent: "#E0F2FE",
    monogram: "晴",
  },
  "exchange-rates": {
    name: { en: "Exchange Rates", zh: "实时汇率" },
    description: {
      en: "Live currency conversion across CNY, USD, EUR, JPY, HKD & GBP.",
      zh: "免配置实时查询人民币、美元、欧元、日元、港币、英镑汇率换算",
    },
    brandBg: "#059669",
    brandAccent: "#D1FAE5",
    monogram: "¥$",
  },
  "shopping-compare": {
    name: { en: "Shopping & Compare", zh: "全网导购与比价" },
    description: {
      en: "Discover products, compare prices, and extract clean spec tables.",
      zh: "全网商品搜索、价格对比与单品核心参数表自动整理",
    },
    brandBg: "#EA580C",
    brandAccent: "#FFEDD5",
    monogram: "购",
  },
  "cn-shopping": {
    name: { en: "JD / Taobao / SMZDM", zh: "京东 / 淘宝 / 什么值得买" },
    description: {
      en: "Find domestic deals, reviews, and direct product comparisons.",
      zh: "定向检索京东、淘宝、什么值得买好价评测与单品直达",
    },
    brandBg: "#E11D48",
    brandAccent: "#FFE4E6",
    monogram: "值",
  },
  "amazon-shopping": {
    name: { en: "Amazon Shopping", zh: "Amazon 导购" },
    description: {
      en: "Browse overseas Amazon products and compare structured details.",
      zh: "检索海外 Amazon 商品信息与结构化规格详情",
    },
    brandBg: "#D97706",
    brandAccent: "#FEF3C7",
    monogram: "az",
  },
  "apple-mail-calendar": {
    name: { en: "Apple Mail & Calendar", zh: "Apple 邮件与日历" },
    description: {
      en: "Read Mail and Calendar directly on your Mac with system permission.",
      zh: "通过 Mac 系统授权只读查看 Apple 邮件收件箱与日历日程",
    },
    brandBg: "#2563EB",
    brandAccent: "#DBEAFE",
    monogram: "",
  },
  "imap-mail": {
    name: { en: "Universal Email", zh: "通用邮箱（QQ / 163 / Gmail）" },
    description: {
      en: "Read-only inbox access for QQ, 163, Gmail, Outlook & iCloud—never alters read status.",
      zh: "支持 QQ、网易 163、Gmail、Outlook、iCloud 只读查收邮件，绝不改动已读状态",
    },
    brandBg: "#0EA5E9",
    brandAccent: "#E0F2FE",
    monogram: "邮",
  },
  "google-workspace": {
    name: { en: "Google Mail & Calendar", zh: "Google 邮件与日历" },
    description: {
      en: "Connect your Google account for Gmail, Calendar, Drive, and Sheets.",
      zh: "连接你的 Google 账号，随时查看 Gmail、日历、云盘与在线表格",
    },
    brandBg: "#EA4335",
    brandAccent: "#FEE2E2",
    monogram: "G",
  },
  feishu: {
    name: { en: "Feishu / Lark", zh: "飞书 Feishu / Lark" },
    description: {
      en: "Send confirmed group bot notices or read synced team docs.",
      zh: "连接飞书群机器人发送提醒（发送前需你确认）或只读查询文档",
    },
    brandBg: "#00B2A9",
    brandAccent: "#CCFBF1",
    monogram: "飞",
  },
  "wecom-dingtalk": {
    name: { en: "WeCom & DingTalk", zh: "企业微信 / 钉钉" },
    description: {
      en: "Send team group notifications safely with preview confirmation.",
      zh: "连接企业微信或钉钉群机器人，经预览确认后安全发送通知",
    },
    brandBg: "#2563EB",
    brandAccent: "#DBEAFE",
    monogram: "企",
  },
  notion: {
    name: { en: "Notion", zh: "Notion 知识库" },
    description: {
      en: "Search your Notion pages and read notes directly in clean views.",
      zh: "填写访问密钥即可只读检索 Notion 页面与笔记内容",
    },
    brandBg: "#18181B",
    brandAccent: "#F4F4F5",
    monogram: "N",
  },
  "slack-telegram": {
    name: { en: "Slack & Telegram", zh: "Slack / Telegram" },
    description: {
      en: "Read channel updates or send confirmed bot reminders.",
      zh: "只读查看 Slack 或 Telegram 频道动态，或经确认后发送提醒",
    },
    brandBg: "#6D28D9",
    brandAccent: "#EDE9FE",
    monogram: "ST",
  },
  linear: {
    name: { en: "Linear", zh: "Linear 研发议题" },
    description: {
      en: "Browse team issues, statuses, and sprint details read-only.",
      zh: "填写个人密钥即可只读查看 Linear 团队议题与进展详情",
    },
    brandBg: "#4F46E5",
    brandAccent: "#E0E7FF",
    monogram: "Ln",
  },
  bilibili: {
    name: { en: "Bilibili", zh: "哔哩哔哩 Bilibili" },
    description: {
      en: "Search Bilibili videos, creator info, and playback highlights.",
      zh: "免配置搜索 B 站视频，整理 UP 主、简介与播放数据",
    },
    brandBg: "#FB7299",
    brandAccent: "#FCE7F3",
    monogram: "B",
  },
  youtube: {
    name: { en: "YouTube", zh: "YouTube" },
    description: {
      en: "Search YouTube videos and fetch channel & video summaries.",
      zh: "免配置检索 YouTube 视频并整理频道与视频信息",
    },
    brandBg: "#DC2626",
    brandAccent: "#FEE2E2",
    monogram: "▶",
  },
  douban: {
    name: { en: "Douban Books & Movies", zh: "豆瓣书影音" },
    description: {
      en: "Search Douban books, movies, and music ratings and reviews.",
      zh: "免配置搜索豆瓣电影、图书与音乐评分及简介",
    },
    brandBg: "#00B51D",
    brandAccent: "#DCFCE7",
    monogram: "豆",
  },
  github: {
    name: { en: "GitHub", zh: "GitHub" },
    description: {
      en: "Explore public repos instantly, or reuse your local GitHub sign-in.",
      zh: "免配置查公开仓库，支持一键复用本机已登录 GitHub 账号或填写个人令牌",
    },
    brandBg: "#24292F",
    brandAccent: "#E5E7EB",
    monogram: "GH",
  },
  "agent-reach-cli": {
    name: { en: "Multi-Site Fast Reader", zh: "多平台内容快检" },
    description: {
      en: "Fast read-only search across Xiaohongshu, Bilibili, YouTube, Reddit, X, Weibo, GitHub & RSS with automatic browser fallback.",
      zh: "高速只读检索小红书、B站、YouTube、Reddit、X、微博、GitHub 与 RSS，未安装时自动切换浏览器读取",
    },
    brandBg: "#0EA5E9",
    brandAccent: "#E0F2FE",
    monogram: "快",
  },
  "authenticated-browser-bridge": {
    name: { en: "Logged-In Browser Bridge", zh: "已登录浏览器连接" },
    description: {
      en: "Reuse your signed-in Chrome/Edge tabs via companion extension or a dedicated login profile—no repeated QR scans.",
      zh: "通过浏览器伴侣扩展或独立持久登录窗口复用已登录会话，减少重复扫码",
    },
    brandBg: "#2563EB",
    brandAccent: "#DBEAFE",
    monogram: "浏",
  },
  "xiaohongshu-creator-bridge": {
    name: { en: "Xiaohongshu Notes & Drafts", zh: "小红书笔记检索与草稿" },
    description: {
      en: "Search notes with real comments and pre-fill Creator drafts. Publishing always waits for your explicit confirmation.",
      zh: "带登录态查笔记与排雷评论，并预填创作者草稿；正式发布前强制由你核对确认",
    },
    brandBg: "#FF2442",
    brandAccent: "#FFE4E6",
    monogram: "书",
  },
  "ecommerce-authenticated-bridge": {
    name: { en: "Taobao & JD Compare & Cart", zh: "淘宝 / 京东比价与加购" },
    description: {
      en: "Compare real post-coupon prices, specs & reviews, and add to cart or preview orders. Payments are strictly blocked.",
      zh: "提取淘宝/天猫/京东真实券后价、规格与评论，支持加购或核对订单，代码级严禁自动付款",
    },
    brandBg: "#F97316",
    brandAccent: "#FFEDD5",
    monogram: "购",
  },
  "feishu-lark-connector": {
    name: { en: "Feishu / Lark Messaging", zh: "飞书 / Lark 办公消息" },
    description: {
      en: "Read chats, search message history, draft replies, and send messages only after recipient verification.",
      zh: "查看飞书群聊与历史消息、关键词检索、拟定草稿，并在核验收件人并确认后发送",
    },
    brandBg: "#3370FF",
    brandAccent: "#DBEAFE",
    monogram: "飞",
  },
  "slack-connector": {
    name: { en: "Slack Channels & Threads", zh: "Slack 团队消息" },
    description: {
      en: "Browse channels, search history, read thread context, and send replies only after your explicit confirmation.",
      zh: "列出频道与私信、检索历史消息、读取讨论串上下文，经你确认收件频道后才发送",
    },
    brandBg: "#4A154B",
    brandAccent: "#F3E8FF",
    monogram: "SL",
  },
  "telegram-connector": {
    name: { en: "Telegram Bot Chat", zh: "Telegram 机器人消息" },
    description: {
      en: "Sync recent updates into a local authorized index, search messages, and send only to verified chats after confirmation.",
      zh: "同步近期消息到本地授权索引、检索历史内容，并仅向已验证会话经确认后发送",
    },
    brandBg: "#229ED9",
    brandAccent: "#E0F2FE",
    monogram: "TG",
  },
  "apple-imessage": {
    name: { en: "Apple Messages (iMessage)", zh: "Apple 信息 (iMessage)" },
    description: {
      en: "Search recent Mac Messages in read-only mode, draft replies, and send only after recipient confirmation.",
      zh: "在 Mac 上只读检索近期信息、拟定回复草稿，并经你核对收件人确认后发送",
    },
    brandBg: "#22C55E",
    brandAccent: "#DCFCE7",
    monogram: "信",
  },
  "apple-productivity": {
    name: { en: "Apple Notes, Reminders, Calendar & Mail", zh: "Apple 备忘录 / 提醒 / 日历 / 邮件" },
    description: {
      en: "Search and create Mac Notes & Reminders, check Calendar events, draft Apple Mail, and send only after confirmation.",
      zh: "直连 Mac 备忘录、提醒事项、日历与邮件：检索、新建、起草邮件，外发邮件强制确认",
    },
    brandBg: "#F59E0B",
    brandAccent: "#FEF3C7",
    monogram: "备",
  },
  "apple-shortcuts": {
    name: { en: "Apple Shortcuts", zh: "Apple 快捷指令" },
    description: {
      en: "Discover and trigger your installed Mac Shortcuts with confirmation before running sensitive automations.",
      zh: "发现并调用你 Mac 上已安装的快捷指令，涉及外发或敏感流程前强制确认",
    },
    brandBg: "#6366F1",
    brandAccent: "#E0E7FF",
    monogram: "捷",
  },
};

export const PLUGIN_FIELD_LABELS: Record<
  string,
  Record<
    string,
    {
      readonly label: BilingualText;
      readonly placeholder?: BilingualText;
    }
  >
> = {
  wikipedia: {
    defaultLang: {
      label: { en: "Preferred language", zh: "默认语言" },
    },
  },
  "rss-feeds": {
    feedUrls: {
      label: {
        en: "Subscription feed URLs (comma or newline separated)",
        zh: "自定义订阅链接（逗号或换行分隔）",
      },
      placeholder: {
        en: "https://sspai.com/feed",
        zh: "例如 https://sspai.com/feed",
      },
    },
  },
  amap: {
    defaultCity: {
      label: { en: "Default city (optional)", zh: "默认城市（可选）" },
      placeholder: { en: "Shanghai / Beijing", zh: "例如 上海 / 北京" },
    },
    apiKey: {
      label: { en: "AMap Key (optional)", zh: "高德 Key（可选）" },
      placeholder: {
        en: "Optional—navigation links work without a key",
        zh: "可选，不填也能直接生成高德导航链接",
      },
    },
  },
  "google-maps": {
    apiKey: {
      label: { en: "Google Maps Key (optional)", zh: "Google Maps Key（可选）" },
      placeholder: {
        en: "Optional—direction links work without a key",
        zh: "可选，不填也能直接打开路线链接",
      },
    },
  },
  weather: {
    defaultCity: {
      label: { en: "Default city", zh: "默认城市" },
      placeholder: { en: "Shanghai / Beijing / Tokyo", zh: "例如 上海 / 北京 / 东京" },
    },
    tempUnit: {
      label: { en: "Temperature unit", zh: "温度单位" },
    },
  },
  "exchange-rates": {
    baseCurrency: {
      label: { en: "Default currency", zh: "默认基准币种" },
    },
  },
  "shopping-compare": {
    defaultCurrency: {
      label: { en: "Default currency", zh: "默认货币" },
    },
  },
  "imap-mail": {
    imapPreset: {
      label: { en: "Email provider", zh: "邮箱类型" },
    },
    imapHost: {
      label: { en: "Mail server address", zh: "收件服务器地址" },
      placeholder: { en: "imap.example.com", zh: "例如 imap.qq.com" },
    },
    imapPort: {
      label: { en: "Server port", zh: "安全端口" },
    },
    imapUser: {
      label: { en: "Email address", zh: "邮箱地址" },
      placeholder: { en: "name@qq.com", zh: "例如 name@qq.com" },
    },
    password: {
      label: { en: "Password / Authorization code", zh: "密码 / 授权码" },
      placeholder: {
        en: "Enter email app password or auth code",
        zh: "输入邮箱授权码或应用专用密码",
      },
    },
  },
  feishu: {
    webhookUrl: {
      label: { en: "Group bot notification URL", zh: "机器人通知地址" },
      placeholder: {
        en: "https://open.feishu.cn/open-apis/bot/v2/hook/...",
        zh: "https://open.feishu.cn/open-apis/bot/v2/hook/...",
      },
    },
    mcpUrl: {
      label: { en: "Read-only sync URL (optional)", zh: "只读同步地址（可选）" },
      placeholder: { en: "https://...", zh: "https://..." },
    },
    mcpToken: {
      label: { en: "Access key (optional)", zh: "访问密钥（可选）" },
      placeholder: { en: "Optional access key", zh: "可选访问密钥" },
    },
  },
  "wecom-dingtalk": {
    webhookUrl: {
      label: { en: "Group bot notification URL", zh: "群机器人通知地址" },
      placeholder: { en: "https://qyapi.weixin.qq.com/...", zh: "https://qyapi.weixin.qq.com/..." },
    },
  },
  notion: {
    apiKey: {
      label: { en: "Notion access key", zh: "Notion 访问密钥" },
      placeholder: { en: "ntn_... or secret_...", zh: "ntn_... 或 secret_..." },
    },
  },
  "slack-telegram": {
    platform: {
      label: { en: "App", zh: "平台" },
    },
    botToken: {
      label: { en: "Bot access key (optional)", zh: "机器人访问密钥（可选）" },
      placeholder: { en: "Optional bot key", zh: "可选机器人密钥" },
    },
    webhookUrl: {
      label: { en: "Notification URL (optional)", zh: "机器人通知地址（可选）" },
      placeholder: { en: "https://hooks.slack.com/...", zh: "https://hooks.slack.com/..." },
    },
  },
  linear: {
    apiKey: {
      label: { en: "Linear personal key", zh: "Linear 个人访问密钥" },
      placeholder: { en: "lin_api_...", zh: "lin_api_..." },
    },
  },
  github: {
    useLocalGhCli: {
      label: {
        en: "Use GitHub account signed in on this device",
        zh: "直接使用本机已登录的 GitHub 账号",
      },
    },
    token: {
      label: { en: "Personal access token (optional)", zh: "个人访问令牌（可选）" },
      placeholder: { en: "ghp_... / github_pat_...", zh: "ghp_... / github_pat_..." },
    },
  },
  "authenticated-browser-bridge": {
    mode: {
      label: { en: "Browser connection mode", zh: "浏览器连接方式" },
    },
    cdpEndpoint: {
      label: { en: "Local debug port address (optional)", zh: "本地调试端口地址（可选）" },
      placeholder: { en: "http://127.0.0.1:9222", zh: "http://127.0.0.1:9222" },
    },
  },
  "feishu-lark-connector": {
    domain: {
      label: { en: "Service region", zh: "服务区域" },
    },
    appId: {
      label: { en: "App ID", zh: "应用 App ID" },
      placeholder: { en: "cli_a1b2c3d4e5...", zh: "cli_a1b2c3d4e5..." },
    },
    appSecret: {
      label: { en: "App Secret", zh: "应用 App Secret" },
      placeholder: { en: "Enter Feishu App Secret", zh: "输入飞书应用密钥" },
    },
    userAccessToken: {
      label: { en: "User token (optional, for native search)", zh: "用户访问令牌（可选，用于原生搜索）" },
      placeholder: { en: "Optional user token", zh: "可选用户访问令牌" },
    },
  },
  "slack-connector": {
    botToken: {
      label: { en: "Slack Bot Token", zh: "Slack 机器人令牌" },
      placeholder: { en: "xoxb-...", zh: "xoxb-..." },
    },
    userToken: {
      label: { en: "Slack User Token (optional, for full search)", zh: "Slack 用户令牌（可选，用于全局消息检索）" },
      placeholder: { en: "xoxp-...", zh: "xoxp-..." },
    },
    teamId: {
      label: { en: "Team ID (optional)", zh: "团队 ID（可选）" },
      placeholder: { en: "T01234567", zh: "T01234567" },
    },
  },
  "telegram-connector": {
    botToken: {
      label: { en: "Telegram Bot Token", zh: "Telegram 机器人令牌" },
      placeholder: { en: "123456:ABC-DEF...", zh: "123456:ABC-DEF..." },
    },
    authorizedChatIds: {
      label: { en: "Authorized chat IDs (comma separated)", zh: "已授权会话 ID（逗号分隔）" },
      placeholder: { en: "100123456, -100987654321", zh: "100123456, -100987654321" },
    },
  },
};

export const IMAP_PRESET_OPTIONS: ReadonlyArray<{
  readonly id: "qq" | "163" | "gmail" | "outlook" | "icloud" | "custom";
  readonly label: BilingualText;
  readonly host: string;
  readonly port: number;
  readonly placeholderEmail: string;
}> = [
  {
    id: "qq",
    label: { en: "QQ Mail", zh: "QQ 邮箱" },
    host: "imap.qq.com",
    port: 993,
    placeholderEmail: "name@qq.com",
  },
  {
    id: "163",
    label: { en: "163 Mail", zh: "网易 163" },
    host: "imap.163.com",
    port: 993,
    placeholderEmail: "name@163.com",
  },
  {
    id: "gmail",
    label: { en: "Gmail", zh: "Gmail" },
    host: "imap.gmail.com",
    port: 993,
    placeholderEmail: "name@gmail.com",
  },
  {
    id: "outlook",
    label: { en: "Outlook", zh: "Outlook" },
    host: "outlook.office365.com",
    port: 993,
    placeholderEmail: "name@outlook.com",
  },
  {
    id: "icloud",
    label: { en: "iCloud", zh: "iCloud" },
    host: "imap.mail.me.com",
    port: 993,
    placeholderEmail: "name@icloud.com",
  },
  {
    id: "custom",
    label: { en: "Other Email", zh: "其他邮箱" },
    host: "",
    port: 993,
    placeholderEmail: "name@example.com",
  },
];

const JARGON_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bEXAMINE\s+INBOX\b/gi, "read-only inbox"],
  [/\bAES-256-GCM\b/gi, "encrypted"],
  [/\bread-only isolation\b/gi, "safe read-only"],
  [/\bOAuth\b/gi, "account sign-in"],
  [/\bPKCE\b/gi, "secure sign-in"],
  [/\bVault\b/gi, "secure storage"],
  [/\bSSRF\b/gi, "safety"],
  [/\bMCP\b/g, "service"],
  [/\bJXA\b/gi, "system bridge"],
  [/\bACP\b/g, "assistant"],
  [/\bWorkspace\b/gi, "space"],
  [/工作区/g, "空间"],
];

export function sanitizeUserCopy(raw: string): string {
  let out = raw;
  for (const [pattern, replacement] of JARGON_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function categoryTitle(
  id: ServicePluginCategoryId,
  lang: "en" | "zh",
): string {
  return CATEGORY_DISPLAY_COPY[id].name[lang];
}

export function categoryDescription(
  id: ServicePluginCategoryId,
  lang: "en" | "zh",
): string {
  return CATEGORY_DISPLAY_COPY[id].description[lang];
}

export function pluginDisplayName(
  plugin: Pick<PublicServicePlugin, "id" | "name" | "nameZh">,
  lang: "en" | "zh",
): string {
  const mapped = PLUGIN_DISPLAY_COPY[plugin.id];
  if (mapped) return mapped.name[lang];
  return sanitizeUserCopy(lang === "zh" ? plugin.nameZh || plugin.name : plugin.name);
}

export function pluginDisplayDescription(
  plugin: Pick<PublicServicePlugin, "id" | "description" | "descriptionZh" | "isCustom">,
  lang: "en" | "zh",
): string {
  const mapped = PLUGIN_DISPLAY_COPY[plugin.id];
  if (mapped) return mapped.description[lang];
  if (plugin.isCustom) {
    const raw = lang === "zh" ? plugin.descriptionZh : plugin.description;
    if (!raw || /Custom HTTPS|自定义 HTTPS/.test(raw)) {
      return lang === "zh"
        ? "你添加的自定义扩展服务，可随时启用或移除。"
        : "Your custom connected service. Toggle or remove anytime.";
    }
    return sanitizeUserCopy(raw);
  }
  return sanitizeUserCopy(
    lang === "zh" ? plugin.descriptionZh || plugin.description : plugin.description,
  );
}

const CUSTOM_PALETTE = [
  { bg: "#0F766E", accent: "#CCFBF1" },
  { bg: "#2563EB", accent: "#DBEAFE" },
  { bg: "#7C3AED", accent: "#EDE9FE" },
  { bg: "#D97706", accent: "#FEF3C7" },
  { bg: "#E11D48", accent: "#FFE4E6" },
  { bg: "#059669", accent: "#D1FAE5" },
] as const;

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function pluginBrandMeta(
  plugin: Pick<PublicServicePlugin, "id" | "name" | "nameZh">,
): { bg: string; accent: string; monogram: string } {
  const mapped = PLUGIN_DISPLAY_COPY[plugin.id];
  if (mapped) {
    return {
      bg: mapped.brandBg,
      accent: mapped.brandAccent,
      monogram: mapped.monogram,
    };
  }
  const color = CUSTOM_PALETTE[hashString(plugin.id) % CUSTOM_PALETTE.length];
  const label = (plugin.nameZh || plugin.name || "S").trim();
  const monogram = Array.from(label)[0]?.toUpperCase() || "S";
  return { bg: color.bg, accent: color.accent, monogram };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const BUILTIN_PLUGIN_ICON_FILES: Readonly<Record<string, string>> = {
  "web-search": "web-search.svg",
  "social-guides": "social-guides.png",
  wikipedia: "wikipedia.png",
  "hackernews-reddit": "hackernews-reddit.png",
  arxiv: "arxiv.png",
  "rss-feeds": "rss-feeds.svg",
  "maps-routing": "maps-routing.svg",
  amap: "amap.png",
  "google-maps": "google-maps.png",
  weather: "weather.svg",
  "exchange-rates": "exchange-rates.svg",
  "shopping-compare": "shopping-compare.svg",
  "cn-shopping": "cn-shopping.png",
  "amazon-shopping": "amazon-shopping.png",
  "apple-mail-calendar": "apple-mail-calendar.png",
  "imap-mail": "imap-mail.svg",
  "google-workspace": "google-workspace.png",
  feishu: "feishu.png",
  "wecom-dingtalk": "wecom-dingtalk.png",
  notion: "notion.png",
  "slack-telegram": "slack-telegram.png",
  linear: "linear.png",
  bilibili: "bilibili.png",
  youtube: "youtube.png",
  douban: "douban.png",
  github: "github.png",
  "agent-reach-cli": "agent-reach-cli.svg",
  "authenticated-browser-bridge": "browser-bridge.svg",
  "xiaohongshu-creator-bridge": "social-guides.png",
  "ecommerce-authenticated-bridge": "cn-shopping.png",
  "feishu-lark-connector": "feishu.png",
  "slack-connector": "slack-connector.svg",
  "telegram-connector": "telegram-connector.svg",
  "apple-imessage": "apple-imessage.svg",
  "apple-productivity": "apple-mail-calendar.png",
  "apple-shortcuts": "apple-shortcuts.svg",
};

export const IMAP_PRESET_ICON_FILES: Readonly<Record<string, string>> = {
  qq: "mail-qq.png",
  "163": "mail-163.png",
  gmail: "mail-gmail.png",
  outlook: "mail-outlook.png",
  icloud: "mail-icloud.svg",
};

export function pluginIconSrc(
  plugin: Pick<PublicServicePlugin, "id" | "name" | "nameZh">,
): string {
  const staticFile = BUILTIN_PLUGIN_ICON_FILES[plugin.id];
  if (staticFile) return `/plugin-icons/${staticFile}`;
  return pluginBrandSvgDataUri(plugin);
}

/**
 * Generates a crisp, self-contained SVG data URI brand badge for any built-in
 * or custom service plugin. Works 100% offline with zero CSP violations.
 */
export function pluginBrandSvgDataUri(
  plugin: Pick<PublicServicePlugin, "id" | "name" | "nameZh">,
): string {
  const { bg, accent, monogram } = pluginBrandMeta(plugin);
  const fontSize = monogram.length > 1 ? 14 : 18;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0%" stop-color="${bg}"/>` +
    `<stop offset="100%" stop-color="${bg}" stop-opacity="0.84"/>` +
    `</linearGradient></defs>` +
    `<rect width="40" height="40" rx="11" fill="url(#g)"/>` +
    `<circle cx="33" cy="8" r="7" fill="${accent}" fill-opacity="0.22"/>` +
    `<text x="20" y="21" text-anchor="middle" dominant-baseline="central" ` +
    `font-family="-apple-system,BlinkMacSystemFont,Segoe UI,PingFang SC,sans-serif" ` +
    `font-weight="700" font-size="${fontSize}" fill="#ffffff">${escapeXml(monogram)}</text>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function matchesPluginQuery(
  plugin: PublicServicePlugin,
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const copy = PLUGIN_DISPLAY_COPY[plugin.id];
  const haystack = [
    plugin.id,
    plugin.name,
    plugin.nameZh,
    plugin.description,
    plugin.descriptionZh,
    copy?.name.en ?? "",
    copy?.name.zh ?? "",
    copy?.description.en ?? "",
    copy?.description.zh ?? "",
    CATEGORY_DISPLAY_COPY[plugin.category].name.en,
    CATEGORY_DISPLAY_COPY[plugin.category].name.zh,
    ...plugin.keywords,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

export function friendlyLocalFolderError(
  rawDetail: string | undefined,
  lang: "en" | "zh",
): string {
  const detail = rawDetail ?? "";
  if (/system directory|credential|configuration|cannot be exposed|home directory|blocked/i.test(detail)) {
    return lang === "zh"
      ? "出于安全保护，不能选择系统或私密目录，请换一个普通文件夹（例如 ~/Documents/notes）。"
      : "For safety, system or private folders cannot be added. Please choose a regular folder instead (e.g. ~/Documents/notes).";
  }
  if (/does not exist|not a directory|not found|ENOENT/i.test(detail)) {
    return lang === "zh"
      ? "找不到这个文件夹，请确认路径存在且是一个文件夹。"
      : "That folder could not be found. Please check that the path exists and is a directory.";
  }
  return lang === "zh"
    ? "无法添加该文件夹，请换一个可访问的普通文件夹路径。"
    : "Could not add that folder. Please choose an accessible regular folder path.";
}

export function friendlyPluginTestResult(
  rawError: string | undefined,
  lang: "en" | "zh",
): string {
  const detail = rawError ?? "";
  if (/not_configured|requires|configure/i.test(detail)) {
    return lang === "zh"
      ? "请先填写并保存所需的账号或密钥信息，再测试连接。"
      : "Please fill in and save the required account details before testing.";
  }
  if (/disabled/i.test(detail)) {
    return lang === "zh"
      ? "请先开启此服务，再执行测试。"
      : "Please enable this service first before testing.";
  }
  if (/platform|macOS|darwin/i.test(detail)) {
    return lang === "zh"
      ? "此服务仅支持在 Mac 上使用。"
      : "This service is only available on Mac.";
  }
  if (/ssrf|blocked|restricted/i.test(detail)) {
    return lang === "zh"
      ? "该地址不符合安全要求，请填写公开的 HTTPS 地址。"
      : "That address is not allowed. Please enter a public HTTPS address.";
  }
  if (/offline|ENOTFOUND|ECONNREFUSED|fetch failed|timeout|abort/i.test(detail)) {
    return lang === "zh"
      ? "当前无法连接到目标服务（可能是离线环境或网络超时），配置已保存。"
      : "Could not reach the service right now (offline or timed out). Your settings are saved.";
  }
  return sanitizeUserCopy(
    detail ||
      (lang === "zh" ? "连接测试未通过，请检查配置。" : "Connection test failed. Please check your settings."),
  );
}
