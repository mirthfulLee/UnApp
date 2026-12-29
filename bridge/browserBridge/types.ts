export type BrowserAppPlatform =
  | "xiaohongshu"
  | "taobao"
  | "jd"
  | "bilibili"
  | "youtube"
  | "reddit"
  | "x"
  | "weibo"
  | "v2ex"
  | "github"
  | "rss"
  | "web";

export type EcommercePlatform = "taobao" | "jd";

export type BrowserBridgeMode =
  | "extension"
  | "persistent-profile"
  | "cdp-attach";

export type AgentReachChannelStatus =
  | "ready"
  | "not_configured"
  | "unavailable"
  | "error";

export type AgentReachChannelHealth = {
  platform: BrowserAppPlatform | string;
  rawName: string;
  status: AgentReachChannelStatus;
  detail?: string;
  requiresLogin?: boolean;
  authHint?: string;
};

export type AgentReachInstallGuide = {
  summary: string;
  summaryZh: string;
  commands: string[];
  homepage: string;
  license: "MIT";
};

export type AgentReachDoctorReport = {
  installed: boolean;
  binaryPath?: string;
  version?: string;
  checkedAt: string;
  channels: Record<string, AgentReachChannelHealth>;
  readyPlatforms: BrowserAppPlatform[];
  installGuide: AgentReachInstallGuide;
  rawOutput?: string;
  error?: string;
};

export type AppContentMetrics = {
  likes?: number;
  collects?: number;
  comments?: number;
  views?: number;
  shares?: number;
};

export type AppContentItem = {
  id: string;
  platform: BrowserAppPlatform;
  url: string;
  title: string;
  author?: string;
  summary: string;
  coverUrl?: string;
  publishedAt?: string;
  metrics?: AppContentMetrics;
  tags?: string[];
  source: "agent-reach" | "browser-bridge";
};

export type AppContentRoutingMeta = {
  engine: "agent-reach" | "browser-bridge";
  fallbackUsed: boolean;
  fallbackReason?: string;
  bridgeMode?: BrowserBridgeMode;
};

export type HumanHandoffReason =
  | "login_wall"
  | "qr_login"
  | "captcha"
  | "slider_verify"
  | "two_factor";

export type HumanHandoffRequired = {
  status: "human_handoff_required";
  reason: HumanHandoffReason;
  platform: BrowserAppPlatform;
  loginOrVerifyUrl: string;
  message: string;
  messageZh: string;
  detectedSignals: string[];
};

export type ActionConfirmCardField = {
  label: string;
  value: string;
};

export type ActionConfirmCardPayload = {
  kind: "ActionConfirmCard";
  title: string;
  titleZh: string;
  riskLevel: "high";
  confirmLabel: string;
  cancelLabel: string;
  fields: ActionConfirmCardField[];
};

export type ActionConfirmationRequired = {
  status: "requires_confirmation";
  tier: 2;
  actionKind: string;
  platform: BrowserAppPlatform;
  confirmationToken: string;
  expiresAt: string;
  preview: Record<string, unknown>;
  message: string;
  messageZh: string;
  card: ActionConfirmCardPayload;
};

export type PaymentBlockVerdict =
  | { blocked: false }
  | {
      blocked: true;
      code: "HARD_PAYMENT_BLOCKED";
      matchedRule: string;
      target?: string;
      reason: string;
      reasonZh: string;
    };

export type AppContentSearchResult =
  | {
      status: "ok";
      query: string;
      platform: BrowserAppPlatform;
      items: AppContentItem[];
      routing: AppContentRoutingMeta;
    }
  | HumanHandoffRequired;

export type AppContentReadResult =
  | {
      status: "ok";
      platform: BrowserAppPlatform;
      url: string;
      title: string;
      author?: string;
      content: string;
      summary: string;
      coverUrl?: string;
      images?: string[];
      metrics?: AppContentMetrics;
      comments?: Array<{
        author?: string;
        content: string;
        likes?: number;
        isWarning?: boolean;
      }>;
      routing: AppContentRoutingMeta;
    }
  | HumanHandoffRequired;

export type BrowserExecutableInfo = {
  browser: "chrome" | "edge" | "chromium" | "brave";
  path: string;
  source: "env" | "standard-path" | "which";
};

export type BrowserBridgeConfig = {
  mode: BrowserBridgeMode;
  profileName?: string;
  profileDir?: string;
  browserExecutable?: string;
  cdpEndpoint?: string;
  extensionHost?: string;
  extensionPort?: number;
  headless?: boolean;
};

export type PlaywrightMcpServerConfig = {
  id: string;
  name: string;
  license: "Apache-2.0";
  mode: BrowserBridgeMode;
  transport: "stdio";
  command: string;
  args: string[];
  env: Record<string, string>;
  metadata: {
    profileDir?: string;
    browserExecutable?: string;
    cdpEndpoint?: string;
    extensionRelayUrl?: string;
    extensionPath?: string;
    playwrightExtensionCompatible?: boolean;
  };
};

export type BrowserPageSnapshot = {
  url: string;
  title: string;
  text: string;
  htmlSnippet?: string;
  platform?: BrowserAppPlatform;
  elements?: Array<{
    selector?: string;
    role?: string;
    label?: string;
    text?: string;
    inputType?: string;
  }>;
  structuredData?: Record<string, unknown>;
};

export type BrowserBridgeCommandType =
  | "ping"
  | "list_tabs"
  | "open_tab"
  | "extract_page"
  | "search_platform"
  | "xhs_search_notes"
  | "xhs_fill_draft"
  | "xhs_click_publish"
  | "ecommerce_extract_product"
  | "ecommerce_add_to_cart"
  | "ecommerce_checkout_preview"
  | "click_element"
  | "fill_form";

export type BrowserBridgeCommand = {
  id: string;
  type: BrowserBridgeCommandType;
  platform?: BrowserAppPlatform;
  url?: string;
  payload?: Record<string, unknown>;
  createdAt: string;
};

export type BrowserBridgeCommandResponse = {
  id: string;
  ok: boolean;
  data?: Record<string, unknown>;
  pageSnapshot?: BrowserPageSnapshot;
  handoff?: HumanHandoffRequired;
  error?: string;
  completedAt: string;
};

export type ExtensionSessionInfo = {
  sessionId: string;
  browserName?: string;
  extensionVersion?: string;
  connectedAt: string;
  lastSeenAt: string;
  activeTabs?: Array<{ id?: number; url?: string; title?: string }>;
};

export type BrowserOpenLoginResult = {
  ok: boolean;
  mode: BrowserBridgeMode;
  platform: BrowserAppPlatform;
  loginUrl: string;
  profileDir?: string;
  browserExecutable?: string;
  pid?: number;
  cdpEndpoint?: string;
  instructions: string;
  instructionsZh: string;
};

export type XiaohongshuComment = {
  author: string;
  content: string;
  likes?: number;
  isWarning?: boolean;
};

export type XiaohongshuNoteItem = {
  noteId: string;
  title: string;
  author: string;
  authorId?: string;
  summary: string;
  content?: string;
  coverUrl?: string;
  images?: string[];
  metrics: {
    likes: number;
    collects: number;
    comments: number;
  };
  hotComments: XiaohongshuComment[];
  tags?: string[];
  url: string;
};

export type XiaohongshuSearchResult =
  | {
      status: "ok";
      query: string;
      notes: XiaohongshuNoteItem[];
      routing: AppContentRoutingMeta;
    }
  | HumanHandoffRequired;

export type XiaohongshuNoteDraftInput = {
  title: string;
  body: string;
  tags?: string[];
  imagePaths?: string[];
  mode?: "draft" | "publish";
  confirmed?: boolean;
  confirmationToken?: string;
  visibility?: "public" | "private";
};

export type XiaohongshuDraftPreview = {
  platform: "xiaohongshu";
  creatorUrl: string;
  title: string;
  body: string;
  tags: string[];
  imagePaths: string[];
  visibility: "public" | "private";
  characterCount: number;
  draftSaved: boolean;
  editable: true;
};

export type XiaohongshuNoteActionResult =
  | {
      status: "draft_saved";
      preview: XiaohongshuDraftPreview;
      confirmationToken: string;
      expiresAt: string;
      message: string;
      messageZh: string;
    }
  | ActionConfirmationRequired
  | {
      status: "published";
      noteUrl?: string;
      preview: XiaohongshuDraftPreview;
      message: string;
      messageZh: string;
    }
  | HumanHandoffRequired;

export type EcommerceSkuOption = {
  skuId: string;
  label: string;
  attributes: Record<string, string>;
  price?: number;
  priceText?: string;
  inStock: boolean;
};

export type EcommerceReviewSummary = {
  positiveRate?: string;
  totalCount?: number;
  highlights: string[];
  warnings: string[];
  sampleReviews: Array<{
    author?: string;
    rating?: number;
    content: string;
    isWarning?: boolean;
  }>;
};

export type EcommerceProductDetail = {
  platform: EcommercePlatform;
  itemId: string;
  url: string;
  title: string;
  shopName?: string;
  price: number;
  couponPrice?: number;
  originalPrice?: number;
  currency: "CNY";
  priceText: string;
  couponPriceText?: string;
  effectivePrice: number;
  skus: EcommerceSkuOption[];
  reviewSummary: EcommerceReviewSummary;
};

export type EcommerceCompareResult =
  | {
      status: "ok";
      products: EcommerceProductDetail[];
      bestDeal?: {
        platform: EcommercePlatform;
        title: string;
        effectivePrice: number;
        priceText: string;
        url: string;
      };
      handoffs?: HumanHandoffRequired[];
    }
  | HumanHandoffRequired;

export type EcommerceCartOrCheckoutInput = {
  platform: EcommercePlatform;
  url: string;
  itemId?: string;
  skuId?: string;
  skuLabel?: string;
  quantity?: number;
  stage: "add_to_cart" | "checkout_preview";
  actionHint?: string;
  targetSelector?: string;
  targetLabel?: string;
};

export type EcommerceCartOrCheckoutResult =
  | {
      status: "cart_added" | "checkout_preview_ready";
      platform: EcommercePlatform;
      url: string;
      itemTitle: string;
      selectedSku?: string;
      quantity: number;
      shippingAddressMasked?: string;
      subtotalText?: string;
      discountText?: string;
      payableAmountText?: string;
      paymentStoppedAtCheckout: true;
      paymentBlockedNotice: string;
      paymentBlockedNoticeZh: string;
    }
  | HumanHandoffRequired;

export interface BrowserBridgeExecutor {
  readonly mode: BrowserBridgeMode;
  executeCommand(
    command: BrowserBridgeCommand,
    signal?: AbortSignal,
  ): Promise<BrowserBridgeCommandResponse>;
}
