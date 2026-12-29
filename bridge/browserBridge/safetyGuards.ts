import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  ActionClassificationRequest,
  ActionPolicyVerdict,
} from "../executionPolicy.ts";
import type {
  ActionConfirmCardField,
  ActionConfirmationRequired,
  BrowserAppPlatform,
  BrowserPageSnapshot,
  HumanHandoffReason,
  HumanHandoffRequired,
  PaymentBlockVerdict,
} from "./types.ts";

/**
 * Thrown whenever any caller, model, script, or browser command attempts to
 * trigger payment execution (clicking pay, passwordless pay, entering payment
 * password, submitting cashier forms). Cannot be bypassed by configuration or
 * confirmation tokens.
 */
export class HardPaymentBlockerError extends Error {
  readonly code = "HARD_PAYMENT_BLOCKED" as const;
  readonly matchedRule: string;
  readonly target?: string;
  readonly reasonZh: string;

  constructor(verdict: Extract<PaymentBlockVerdict, { blocked: true }>) {
    super(verdict.reason);
    this.name = "HardPaymentBlockerError";
    this.matchedRule = verdict.matchedRule;
    this.target = verdict.target;
    this.reasonZh = verdict.reasonZh;
  }
}

type PaymentPatternRule = {
  readonly id: string;
  readonly regex: RegExp;
};

const PAYMENT_CONTROL_TEXT_RULES: readonly PaymentPatternRule[] = [
  {
    id: "zh_immediate_pay",
    regex:
      /立即支付|确认支付|提交付款|立即付款|确认付款|去付款|马上付款|点击付款|完成支付|确认并支付|去支付|提交并支付/,
  },
  {
    id: "zh_passwordless_or_biometric_pay",
    regex:
      /免密支付|小额免密|自动扣款|指纹支付|刷脸支付|面容支付|一键支付|极速支付|先用后付确认/,
  },
  {
    id: "zh_payment_password",
    regex:
      /输入支付密码|支付密码|付款密码|交易密码|6位支付密码|验证支付密码|确认支付密码/,
  },
  {
    id: "zh_payment_channels",
    regex:
      /支付宝(?:立即)?(?:付款|支付)|微信(?:立即)?支付|京东支付|白条(?:立即)?支付|花呗(?:立即)?支付|云闪付(?:支付)?|银行卡(?:快捷)?支付/,
  },
  {
    id: "en_payment_submit",
    regex:
      /\b(?:pay\s*now|confirm\s+payment|submit\s+payment|complete\s+payment|complete\s+purchase|authorize\s+payment|one[- ]?click\s+pay|instant\s+pay|auto[- ]?pay|passwordless\s+pay|enter\s+payment\s+password|payment\s+pin|place\s+and\s+pay)\b/i,
  },
];

const PAYMENT_ACTION_NAME_RULES: readonly PaymentPatternRule[] = [
  {
    id: "action_pay_verb",
    regex:
      /(?:^|[._:/-])(pay|pay_now|submit_payment|confirm_payment|complete_payment|execute_payment|auto_pay|passwordless_pay|enter_pay_password|cashier_pay|alipay_pay|wechat_pay|jd_pay)(?:$|[._:/-])/i,
  },
];

const PAYMENT_SELECTOR_RULES: readonly PaymentPatternRule[] = [
  {
    id: "selector_pay_button",
    regex:
      /(?:#|\.|data-action|data-testid|name|id)[^\s"'`]*?(?:pay[-_]?btn|pay[-_]?submit|submit[-_]?pay|confirm[-_]?pay|cashier[-_]?pay|pay[-_]?password|payPassword|alipay[-_]?pay|wechat[-_]?pay|jd[-_]?pay|btn[-_]?pay\b)/i,
  },
  {
    id: "selector_pay_password_input",
    regex:
      /input[^>]*(?:pay[-_]?pwd|pay[-_]?pass|payment[-_]?password|trade[-_]?pwd)/i,
  },
];

const PAYMENT_CASHIER_URL_RULES: readonly PaymentPatternRule[] = [
  {
    id: "url_alipay_cashier",
    regex:
      /^https?:\/\/(?:cashier[\w.-]*\.alipay\.com|excashier\.alipay\.com|mclient\.alipay\.com|mapi\.alipay\.com)/i,
  },
  {
    id: "url_wechat_pay",
    regex: /^https?:\/\/(?:pay\.weixin\.qq\.com|wx\.tenpay\.com)/i,
  },
  {
    id: "url_jd_cashier",
    regex:
      /^https?:\/\/(?:cashier\.jd\.com|pcashier\.jd\.com|pay\.jd\.com|pay\.m\.jd\.com)/i,
  },
  {
    id: "url_taobao_pay_submit",
    regex:
      /^https?:\/\/[^/]*(?:taobao|tmall)\.com\/.*(?:\/pay\b|cashier|do_pay|submit_pay|alipay_pay)/i,
  },
  {
    id: "url_generic_pay_endpoint",
    regex:
      /\/(?:api\/)?(?:cashier|payment)\/(?:pay|submit|confirm|execute|charge|deduct)\b/i,
  },
];

export type PaymentCheckInput = {
  action?: string;
  label?: string;
  text?: string;
  selector?: string;
  url?: string;
  stage?: string;
  payload?: Record<string, unknown>;
  /** True for interactive clicks/submissions/typing; read-only inspection is less aggressive on URLs. */
  isMutating?: boolean;
};

function collectStringsFromPayload(
  value: unknown,
  depth = 0,
  out: string[] = [],
): string[] {
  if (depth > 4 || out.length > 64 || value == null) return out;
  if (typeof value === "string") {
    if (value.trim()) out.push(value.trim());
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringsFromPayload(item, depth + 1, out);
    return out;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        /^(action|stage|label|text|target|selector|button|intent|command|hint|elementLabel|targetLabel|targetSelector)$/i.test(
          k,
        )
      ) {
        collectStringsFromPayload(v, depth + 1, out);
      }
    }
  }
  return out;
}

/**
 * Immutable Hard Payment Blocker.
 * Evaluates whether an action, target control, selector, URL, or payload attempts
 * to execute payment, passwordless deduction, or payment password entry.
 */
export function evaluatePaymentSafety(
  input: PaymentCheckInput,
): PaymentBlockVerdict {
  const isMutating = input.isMutating !== false;
  const actionCandidates = [input.action, input.stage].filter(
    (s): s is string => typeof s === "string" && s.trim().length > 0,
  );
  for (const candidate of actionCandidates) {
    for (const rule of PAYMENT_ACTION_NAME_RULES) {
      if (rule.regex.test(candidate)) {
        return {
          blocked: true,
          code: "HARD_PAYMENT_BLOCKED",
          matchedRule: rule.id,
          target: candidate,
          reason:
            "Hard Payment Blocker: automated payment execution is permanently forbidden. Only the human user may complete payment in the browser.",
          reasonZh:
            "支付红线硬拦截：系统严禁自动执行任何付款、免密支付或输入支付密码操作，请由您本人在浏览器中亲自完成支付。",
        };
      }
    }
  }

  const textCandidates = [
    input.label,
    input.text,
    input.action,
    input.stage,
    ...collectStringsFromPayload(input.payload),
  ].filter((s): s is string => typeof s === "string" && s.trim().length > 0);

  for (const txt of textCandidates) {
    for (const rule of PAYMENT_CONTROL_TEXT_RULES) {
      if (rule.regex.test(txt)) {
        return {
          blocked: true,
          code: "HARD_PAYMENT_BLOCKED",
          matchedRule: rule.id,
          target: txt.slice(0, 120),
          reason:
            "Hard Payment Blocker: clicking or triggering payment controls, passwordless pay, or payment password inputs is strictly forbidden. Please complete payment yourself.",
          reasonZh:
            "支付红线硬拦截：严禁点击或触发「立即支付 / 提交付款 / 免密支付 / 输入支付密码」等支付动作，仅允许由用户本人完成付款。",
        };
      }
    }
  }

  const selector = input.selector?.trim();
  if (selector) {
    for (const rule of PAYMENT_SELECTOR_RULES) {
      if (rule.regex.test(selector)) {
        return {
          blocked: true,
          code: "HARD_PAYMENT_BLOCKED",
          matchedRule: rule.id,
          target: selector.slice(0, 120),
          reason:
            "Hard Payment Blocker: target DOM selector matches a payment submission or payment password control.",
          reasonZh:
            "支付红线硬拦截：目标控件选择器命中支付提交或支付密码输入框，已强制拒绝执行。",
        };
      }
    }
  }

  const url = input.url?.trim();
  if (url && isMutating) {
    for (const rule of PAYMENT_CASHIER_URL_RULES) {
      if (rule.regex.test(url)) {
        return {
          blocked: true,
          code: "HARD_PAYMENT_BLOCKED",
          matchedRule: rule.id,
          target: url.slice(0, 160),
          reason:
            "Hard Payment Blocker: automated interaction with payment cashier endpoints is permanently disabled. Please complete payment manually.",
          reasonZh:
            "支付红线硬拦截：已到达收银台支付页，系统严禁在收银台执行任何自动化操作，请由您本人亲自核对并完成付款。",
        };
      }
    }
  }

  return { blocked: false };
}

export function assertNotPaymentAction(input: PaymentCheckInput): void {
  const verdict = evaluatePaymentSafety(input);
  if (verdict.blocked) {
    throw new HardPaymentBlockerError(verdict);
  }
}

export function inferPlatformFromUrl(url: string | undefined): BrowserAppPlatform {
  const raw = (url ?? "").trim().toLowerCase();
  if (!raw) return "web";
  if (raw.includes("xiaohongshu.com") || raw.includes("xhslink.com")) {
    return "xiaohongshu";
  }
  if (raw.includes("taobao.com") || raw.includes("tmall.com") || raw.includes("tb.cn")) {
    return "taobao";
  }
  if (raw.includes("jd.com") || raw.includes("3.cn")) {
    return "jd";
  }
  if (raw.includes("bilibili.com") || raw.includes("b23.tv")) {
    return "bilibili";
  }
  if (raw.includes("youtube.com") || raw.includes("youtu.be")) {
    return "youtube";
  }
  if (raw.includes("reddit.com") || raw.includes("redd.it")) {
    return "reddit";
  }
  if (raw.includes("x.com") || raw.includes("twitter.com")) {
    return "x";
  }
  if (raw.includes("weibo.com") || raw.includes("weibo.cn")) {
    return "weibo";
  }
  if (raw.includes("v2ex.com")) {
    return "v2ex";
  }
  if (raw.includes("github.com")) {
    return "github";
  }
  return "web";
}

type HandoffPatternRule = {
  readonly signal: string;
  readonly reason: HumanHandoffReason;
  readonly regex: RegExp;
};

const URL_HANDOFF_RULES: readonly HandoffPatternRule[] = [
  {
    signal: "url_taobao_login",
    reason: "login_wall",
    regex: /^https?:\/\/(?:login\.(?:m\.)?(?:taobao|tmall)\.com|passport\.taobao\.com)/i,
  },
  {
    signal: "url_jd_login",
    reason: "login_wall",
    regex: /^https?:\/\/(?:passport\.jd\.com|plogin\.m\.jd\.com)/i,
  },
  {
    signal: "url_xhs_login",
    reason: "login_wall",
    regex: /^https?:\/\/(?:www\.|creator\.)?xiaohongshu\.com\/(?:login|user\/login)/i,
  },
  {
    signal: "url_bilibili_login",
    reason: "login_wall",
    regex: /^https?:\/\/passport\.bilibili\.com/i,
  },
  {
    signal: "url_x_login",
    reason: "login_wall",
    regex: /^https?:\/\/(?:x|twitter)\.com\/i\/flow\/login/i,
  },
  {
    signal: "url_antibot_challenge",
    reason: "slider_verify",
    regex:
      /(?:punish|baxia|sec\.taobao\.com|captcha\.jd\.com|jcap|challenge|verify[-_]?captcha|web-?captcha)/i,
  },
];

const TEXT_HANDOFF_RULES: readonly HandoffPatternRule[] = [
  {
    signal: "slider_verification",
    reason: "slider_verify",
    regex:
      /向右滑动(?:完成)?验证|拖动滑块|滑动拼图|完成拼图验证|请按住滑块|slide\s+to\s+verify|drag\s+the\s+slider|nc_1_n1z|geetest/i,
  },
  {
    signal: "captcha_challenge",
    reason: "captcha",
    regex:
      /人机验证|安全验证|图形验证码|点击验证|完成安全验证|访问异常.*验证|\bcaptcha\b|\brecaptcha\b|\bhcaptcha\b|\bturnstile\b|verify\s+(?:that\s+)?you\s+are\s+(?:a\s+)?human|i['’]?m\s+not\s+a\s+robot/i,
  },
  {
    signal: "qr_login_wall",
    reason: "qr_login",
    regex:
      /扫码登录|扫描二维码登录|请使用小红书\s*app\s*扫码|打开小红书扫一扫|手机淘宝扫码|打开淘宝\s*app\s*扫一扫|京东\s*app\s*扫码|二维码已失效|scan\s+qr\s+code\s+to\s+log\s*in/i,
  },
  {
    signal: "two_factor_challenge",
    reason: "two_factor",
    regex:
      /短信验证码|获取手机验证码|身份验证.*短信|两步验证|双重验证|\btwo[- ]?factor\b|\b2fa\b|\bone[- ]?time\s+code\b/i,
  },
  {
    signal: "login_wall_modal",
    reason: "login_wall",
    regex:
      /登录后查看(?:更多|全部|完整)|请先登录|登录\s*\/\s*注册|立即登录体验|账号密码登录|手机号登录|sign\s+in\s+to\s+continue|log\s+in\s+to\s+view/i,
  },
];

const DEFAULT_LOGIN_URLS: Record<BrowserAppPlatform, string> = {
  xiaohongshu: "https://www.xiaohongshu.com/",
  taobao: "https://login.taobao.com/",
  jd: "https://passport.jd.com/new/login.aspx",
  bilibili: "https://passport.bilibili.com/login",
  youtube: "https://accounts.google.com/",
  reddit: "https://www.reddit.com/login/",
  x: "https://x.com/i/flow/login",
  weibo: "https://passport.weibo.com/",
  v2ex: "https://www.v2ex.com/signin",
  github: "https://github.com/login",
  rss: "https://about:blank",
  web: "about:blank",
};

export function defaultLoginUrlForPlatform(platform: BrowserAppPlatform): string {
  return DEFAULT_LOGIN_URLS[platform] ?? "about:blank";
}

export function createHumanHandoffResult(opts: {
  platform: BrowserAppPlatform;
  reason: HumanHandoffReason;
  loginOrVerifyUrl: string;
  detectedSignals: string[];
}): HumanHandoffRequired {
  const isCaptcha =
    opts.reason === "captcha" ||
    opts.reason === "slider_verify" ||
    opts.reason === "two_factor";
  const message = isCaptcha
    ? `Security verification (${opts.reason}) detected on ${opts.platform}. Automation stopped immediately — please complete verification manually in the foreground browser window at ${opts.loginOrVerifyUrl} and then resume.`
    : `Login or QR scan required on ${opts.platform}. Automation stopped immediately — please sign in manually in the foreground browser window at ${opts.loginOrVerifyUrl} and then resume.`;
  const messageZh = isCaptcha
    ? `检测到 ${opts.platform} 触发安全验证/滑块验证码（${opts.reason}）。已立即中止自动化操作（绝不绕过验证码），请在前台浏览器窗口手动完成验证后继续：${opts.loginOrVerifyUrl}`
    : `检测到 ${opts.platform} 需要登录或扫码授权（${opts.reason}）。已立即中止自动化操作，请在前台浏览器窗口完成扫码登录后继续：${opts.loginOrVerifyUrl}`;

  return {
    status: "human_handoff_required",
    reason: opts.reason,
    platform: opts.platform,
    loginOrVerifyUrl: opts.loginOrVerifyUrl,
    message,
    messageZh,
    detectedSignals: Array.from(new Set(opts.detectedSignals)),
  };
}

/**
 * Inspects a page snapshot for login walls, QR modals, CAPTCHA, or slider challenges.
 * NEVER attempts to solve or bypass any verification challenge — immediately yields
 * a `HumanHandoffRequired` response for human takeover.
 */
export function detectHumanHandoff(
  snapshot: BrowserPageSnapshot,
  fallbackPlatform?: BrowserAppPlatform,
): HumanHandoffRequired | null {
  const platform =
    snapshot.platform ??
    (snapshot.url ? inferPlatformFromUrl(snapshot.url) : undefined) ??
    fallbackPlatform ??
    "web";
  const url = snapshot.url || defaultLoginUrlForPlatform(platform);

  const matchedSignals: string[] = [];
  let highestReason: HumanHandoffReason | null = null;
  const priority: Record<HumanHandoffReason, number> = {
    slider_verify: 5,
    captcha: 4,
    two_factor: 3,
    qr_login: 2,
    login_wall: 1,
  };

  const recordMatch = (reason: HumanHandoffReason, signal: string) => {
    matchedSignals.push(signal);
    if (!highestReason || priority[reason] > priority[highestReason]) {
      highestReason = reason;
    }
  };

  for (const rule of URL_HANDOFF_RULES) {
    if (rule.regex.test(url)) {
      recordMatch(rule.reason, rule.signal);
    }
  }

  const elementText = (snapshot.elements ?? [])
    .map((el) => [el.selector, el.role, el.label, el.text].filter(Boolean).join(" "))
    .join("\n");
  const combined = [
    snapshot.title,
    snapshot.text,
    snapshot.htmlSnippet,
    elementText,
  ]
    .filter(Boolean)
    .join("\n");

  for (const rule of TEXT_HANDOFF_RULES) {
    if (rule.regex.test(combined)) {
      recordMatch(rule.reason, rule.signal);
    }
  }

  if (!highestReason) return null;

  return createHumanHandoffResult({
    platform,
    reason: highestReason,
    loginOrVerifyUrl: url,
    detectedSignals: matchedSignals,
  });
}

type StoredConfirmationRecord = {
  token: string;
  actionKind: string;
  platform: BrowserAppPlatform;
  payloadHash: string;
  expiresAtMs: number;
  consumed: boolean;
};

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

export function hashConfirmationPayload(payload: Record<string, unknown>): string {
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

/**
 * Single-use, payload-bound confirmation token store for Tier 2 irreversible
 * actions (such as publishing a Xiaohongshu note).
 */
export class ConfirmationTokenStore {
  private readonly records = new Map<string, StoredConfirmationRecord>();
  private readonly defaultTtlMs: number;

  constructor(opts: { ttlMs?: number } = {}) {
    this.defaultTtlMs = opts.ttlMs ?? 10 * 60 * 1000;
  }

  issue(opts: {
    actionKind: string;
    platform: BrowserAppPlatform;
    payload: Record<string, unknown>;
    ttlMs?: number;
  }): { token: string; expiresAt: string } {
    this.pruneExpired();
    const token = `unapp_confirm_${randomBytes(24).toString("hex")}`;
    const expiresAtMs = Date.now() + (opts.ttlMs ?? this.defaultTtlMs);
    const payloadHash = hashConfirmationPayload(opts.payload);
    this.records.set(token, {
      token,
      actionKind: opts.actionKind,
      platform: opts.platform,
      payloadHash,
      expiresAtMs,
      consumed: false,
    });
    return {
      token,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  verifyAndConsume(opts: {
    token: string | undefined;
    actionKind: string;
    platform: BrowserAppPlatform;
    payload: Record<string, unknown>;
  }): { ok: true } | { ok: false; reason: string } {
    this.pruneExpired();
    const rawToken = opts.token?.trim();
    if (!rawToken) {
      return { ok: false, reason: "Missing explicit confirmationToken." };
    }
    const record = this.records.get(rawToken);
    if (!record) {
      return { ok: false, reason: "Invalid or expired confirmationToken." };
    }
    if (record.consumed) {
      return { ok: false, reason: "confirmationToken has already been used." };
    }
    if (Date.now() > record.expiresAtMs) {
      this.records.delete(rawToken);
      return { ok: false, reason: "confirmationToken has expired." };
    }
    if (record.actionKind !== opts.actionKind || record.platform !== opts.platform) {
      return {
        ok: false,
        reason: "confirmationToken does not match target action or platform.",
      };
    }
    const expectedHash = hashConfirmationPayload(opts.payload);
    const a = Buffer.from(record.payloadHash, "utf8");
    const b = Buffer.from(expectedHash, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return {
        ok: false,
        reason:
          "Draft payload changed after preview; fresh user confirmation is required.",
      };
    }
    record.consumed = true;
    return { ok: true };
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [token, rec] of this.records.entries()) {
      if (now > rec.expiresAtMs || rec.consumed) {
        this.records.delete(token);
      }
    }
  }
}

export function buildActionConfirmationRequired(opts: {
  actionKind: string;
  platform: BrowserAppPlatform;
  confirmationToken: string;
  expiresAt: string;
  preview: Record<string, unknown>;
  title: string;
  titleZh: string;
  confirmLabel?: string;
  cancelLabel?: string;
  fields: ActionConfirmCardField[];
  message: string;
  messageZh: string;
}): ActionConfirmationRequired {
  return {
    status: "requires_confirmation",
    tier: 2,
    actionKind: opts.actionKind,
    platform: opts.platform,
    confirmationToken: opts.confirmationToken,
    expiresAt: opts.expiresAt,
    preview: opts.preview,
    message: opts.message,
    messageZh: opts.messageZh,
    card: {
      kind: "ActionConfirmCard",
      title: opts.title,
      titleZh: opts.titleZh,
      riskLevel: "high",
      confirmLabel: opts.confirmLabel ?? "确认发布",
      cancelLabel: opts.cancelLabel ?? "保留草稿",
      fields: opts.fields,
    },
  };
}

/**
 * 3-Tier Execution Policy classifier compatible with `bridge/executionPolicy.ts`.
 * - Any payment action -> hard `deny`
 * - Read-only search/read/compare/status -> Tier 0 (`auto`)
 * - Draft fill / add-to-cart / checkout preview / login window -> Tier 1 (`scoped`)
 * - Publish action -> Tier 2 (`confirm`, `requiresApproval: true`)
 */
export function classifyBrowserBridgeAction(
  req: ActionClassificationRequest,
): ActionPolicyVerdict | null {
  const toolName = (req.toolName ?? "").trim();
  const isBrowserTool =
    toolName.startsWith("browser_bridge.") ||
    toolName.startsWith("app_content_") ||
    toolName.startsWith("app_browser_") ||
    toolName.startsWith("app_xiaohongshu_") ||
    toolName.startsWith("app_ecommerce_") ||
    toolName === "agent_reach_doctor";
  if (!isBrowserTool) return null;

  const args = req.args ?? {};
  const paymentCheck = evaluatePaymentSafety({
    action: toolName,
    stage: typeof args.stage === "string" ? args.stage : undefined,
    label:
      typeof args.targetLabel === "string"
        ? args.targetLabel
        : typeof args.label === "string"
          ? args.label
          : undefined,
    selector:
      typeof args.targetSelector === "string"
        ? args.targetSelector
        : typeof args.selector === "string"
          ? args.selector
          : undefined,
    url: typeof args.url === "string" ? args.url : undefined,
    payload: args,
    isMutating: true,
  });

  if (paymentCheck.blocked) {
    return {
      tier: "deny",
      decision: "deny",
      family: "plugin",
      actionKind: toolName,
      riskLevel: "high",
      reason: paymentCheck.reason,
      requiresApproval: false,
    };
  }

  const readOnlyTools = new Set([
    "agent_reach_doctor",
    "app_content_search",
    "app_content_read",
    "app_browser_bridge_status",
    "app_browser_mcp_config",
    "app_xiaohongshu_search",
    "app_ecommerce_compare",
    "browser_bridge.status",
    "browser_bridge.search",
    "browser_bridge.read",
  ]);
  if (readOnlyTools.has(toolName)) {
    return {
      tier: 0,
      decision: "auto",
      family: "read",
      actionKind: toolName,
      riskLevel: "low",
      reason: "Read-only authenticated content inspection.",
      requiresApproval: false,
    };
  }

  if (
    (toolName === "app_xiaohongshu_note" && args.mode === "publish") ||
    toolName === "browser_bridge.xhs_publish"
  ) {
    return {
      tier: 2,
      decision: "confirm",
      family: "plugin",
      actionKind: toolName,
      riskLevel: "high",
      reason:
        "Publishing content publicly to Xiaohongshu requires explicit human confirmation via ActionConfirmCard.",
      requiresApproval: true,
    };
  }

  return {
    tier: 1,
    decision: "scoped",
    family: "plugin",
    actionKind: toolName,
    riskLevel: "normal",
    reason:
      "Scoped non-terminal browser action (draft preparation, login window, cart, or checkout summary preview).",
    requiresApproval: false,
  };
}
