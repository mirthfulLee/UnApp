import type {
  AccessibilityElement,
  ComputerUseActionRequest,
  ComputerUseConfig,
  GateDetection,
  WindowInfo,
} from "./types.ts";

export const DEFAULT_ALLOWED_COMPUTER_USE_APPS: readonly string[] = Object.freeze([
  "Safari",
  "Google Chrome",
  "Notes",
  "Reminders",
  "Calendar",
]);

export const DEFAULT_COMPUTER_USE_CONFIG: Readonly<ComputerUseConfig> =
  Object.freeze({
    enabled: false,
    scopeMode: "allowlist",
    allowedApps: [...DEFAULT_ALLOWED_COMPUTER_USE_APPS],
    approvalMode: "terminal_only",
  });

/**
 * Immutable security blacklist of credential managers, OS auth prompts, and
 * privilege-escalation surfaces. Computer Use MUST ALWAYS deny these even when
 * scopeMode === "all_standard".
 */
export const HARD_BLACKLISTED_APP_PATTERNS: readonly RegExp[] = [
  /\bkeychain\s*access\b/i,
  /钥匙串访问/i,
  /\b1password\b/i,
  /\bbitwarden\b/i,
  /\bkeepass(?:xc)?\b/i,
  /\blastpass\b/i,
  /\bdashlane\b/i,
  /\bsecurityagent\b/i,
  /\bcredentialuibroker\b/i,
  /\bconsent\.exe\b/i,
  /\bauthhost\b/i,
  /\bcoreautha\b/i,
  /\bpolkit\b/i,
  /\buser\s*account\s*control\b/i,
  /\bapple\s*passwords\b/i,
  /^passwords$/i,
  /^密码$/,
  /com\.apple\.keychainaccess/i,
  /com\.apple\.passwords/i,
  /com\.apple\.securityagent/i,
  /com\.1password\./i,
  /com\.bitwarden\./i,
];

const BLACKLISTED_WINDOW_TITLE_PATTERNS: readonly RegExp[] = [
  /system\s*settings\s*[>›:-]\s*passwords/i,
  /系统设置\s*[>›:-]\s*密码/i,
  /\bpasswords\s*(&|and)\s*keychain\b/i,
  /\bsudo\b.*password/i,
  /\[sudo\]\s*password/i,
  /\benter\s+password\s+for\s+sudo\b/i,
  /\bunlock\s+(?:login\s+)?keychain\b/i,
  /\bcredential\s+manager\b/i,
  /\bwindows\s+security\b/i,
];

const CAPTCHA_PATTERNS: readonly RegExp[] = [
  /\bcaptcha\b/i,
  /\brecaptcha\b/i,
  /\bhcaptcha\b/i,
  /\bturnstile\b/i,
  /\bcloudflare\b.*\b(?:verify|challenge|human)\b/i,
  /\bverify\s+(?:that\s+)?you\s+are\s+(?:a\s+)?human\b/i,
  /\bi['’]?m\s+not\s+a\s+robot\b/i,
  /\bhuman\s+verification\b/i,
  /\bsecurity\s+check\b.*\b(?:puzzle|slider|verify)\b/i,
  /人机验证|安全验证|滑动验证|图形验证码|点击验证|完成验证/i,
];

const PASSWORD_OR_2FA_PATTERNS: readonly RegExp[] = [
  /\b(?:enter|type)\s+(?:your\s+)?(?:password|passcode|pin)\b/i,
  /\bsign\s*in\b.*\bpassword\b/i,
  /\btwo[- ]?factor\b/i,
  /\b2fa\b/i,
  /\bone[- ]?time\s+(?:code|password|passcode)\b/i,
  /\botp\b/i,
  /\bverification\s+code\b/i,
  /\bauthenticator\s+code\b/i,
  /\btouch\s*id\b/i,
  /\bwindows\s+hello\b/i,
  /\bsudo\s+password\b/i,
  /请输入密码|双重验证|两步验证|短信验证码|动态验证码|系统密码|管理员密码/i,
];

const TERMINAL_HIGH_RISK_VERB_RE =
  /(?:^|[\s:：([{\/·•_-])(send|submit|pay|buy|checkout|purchase|delete|remove|erase|trash|publish|post|confirm|place\s+order|transfer|wire|approve|authorize|uninstall|format|destroy|发送|确认发送|提交|付款|支付|立即支付|购买|立即购买|下单|提交订单|删除|移除|清空|发布|发表|转账|授权|确认支付)(?:$|[\s!！?？:：)\]}\/·•_.-])/i;

const TERMINAL_EXACT_CHINESE_RE =
  /(发送|提交|付款|支付|购买|下单|删除|移除|发布|确认发送|转账)/;

export function normalizeAppName(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/\s+/g, " ");
}

export function isHardBlacklistedApp(
  appName?: string,
  windowTitle?: string,
  bundleIdOrProcess?: string,
): boolean {
  const app = normalizeAppName(appName);
  const title = normalizeAppName(windowTitle);
  const bundle = normalizeAppName(bundleIdOrProcess);

  for (const re of HARD_BLACKLISTED_APP_PATTERNS) {
    if ((app && re.test(app)) || (bundle && re.test(bundle))) {
      return true;
    }
  }
  if (title) {
    for (const re of BLACKLISTED_WINDOW_TITLE_PATTERNS) {
      if (re.test(title)) return true;
    }
    // System Settings / System Preferences viewing Passwords pane
    if (
      /system\s*(?:settings|preferences)|系统设置|系统偏好设置/i.test(app) &&
      /\bpasswords?\b|密码/i.test(title)
    ) {
      return true;
    }
    // Terminal / shell running sudo or asking for password
    if (
      /\b(?:terminal|iterm|warp|powershell|cmd|wt|alacritty|kitty|wezterm)\b|终端/i.test(
        app,
      ) &&
      (/\bsudo\b/i.test(title) || /\bpassword\b|密码/i.test(title))
    ) {
      return true;
    }
  }
  return false;
}

export function isAppAllowedByConfig(
  appName: string | undefined,
  config: ComputerUseConfig,
  windowTitle?: string,
  bundleIdOrProcess?: string,
): { allowed: boolean; reason?: string } {
  if (!config.enabled) {
    return {
      allowed: false,
      reason:
        "Blocked: Computer Use is disabled in Settings (Settings -> Computer Use).",
    };
  }
  if (isHardBlacklistedApp(appName, windowTitle, bundleIdOrProcess)) {
    return {
      allowed: false,
      reason: `Blocked: "${appName || windowTitle || "target"}" is in the immutable credential & security blacklist.`,
    };
  }
  const cleanApp = normalizeAppName(appName);
  if (!cleanApp) {
    return { allowed: true };
  }
  if (config.scopeMode === "all_standard") {
    return { allowed: true };
  }
  const lowerApp = cleanApp.toLowerCase();
  const lowerBundle = normalizeAppName(bundleIdOrProcess).toLowerCase();
  const matched = config.allowedApps.some((entry) => {
    const cleanEntry = normalizeAppName(entry).toLowerCase();
    if (!cleanEntry) return false;
    return (
      lowerApp === cleanEntry ||
      lowerApp.includes(cleanEntry) ||
      cleanEntry.includes(lowerApp) ||
      (lowerBundle !== "" && lowerBundle.includes(cleanEntry))
    );
  });
  if (!matched) {
    return {
      allowed: false,
      reason: `Blocked: "${cleanApp}" is not in your Computer Use allowed apps list.`,
    };
  }
  return { allowed: true };
}

/**
 * Inspects window title, accessibility elements, and tree text for CAPTCHA / human-verification
 * or password / 2FA gates. When detected, PA MUST pause into human `takeover` rather than
 * attempting to solve or bypass the gate!
 */
export function detectAuthOrCaptchaGate(
  windowTitle: string,
  elements: readonly AccessibilityElement[],
  treeText?: string,
): GateDetection {
  const chunks: string[] = [];
  if (windowTitle) chunks.push(windowTitle);
  if (treeText) chunks.push(treeText);
  let hasSecurePasswordField = false;

  for (const el of elements) {
    const roleLower = (el.role ?? "").toLowerCase();
    if (
      roleLower.includes("securetextfield") ||
      roleLower.includes("password") ||
      roleLower === "axsecuretextfield"
    ) {
      hasSecurePasswordField = true;
    }
    if (el.label) chunks.push(el.label);
    if (el.value && !hasSecurePasswordField) chunks.push(el.value);
  }

  const combined = chunks.join("\n");
  for (const re of CAPTCHA_PATTERNS) {
    if (re.test(combined)) return "captcha";
  }
  if (hasSecurePasswordField) return "password";
  for (const re of PASSWORD_OR_2FA_PATTERNS) {
    if (re.test(combined)) return "password";
  }
  return null;
}

/**
 * Determines whether a Computer Use action represents an irreversible or terminal
 * commitment (Send, Submit, Pay, Delete, Publish, pressing Enter/Cmd+Enter, etc.)
 * that ALWAYS requires Tier 2 `ActionConfirmCard` human approval.
 */
export function isTerminalHighRiskAction(
  req: Partial<ComputerUseActionRequest> & {
    toolName?: string;
    target?: string;
    label?: string;
    role?: string;
  },
): boolean {
  const tool = (req.toolName ?? "").toLowerCase();
  const action = (req.action ?? "").toLowerCase();

  if (
    tool === "computer_use.submit" ||
    tool === "computer_use.open_app" ||
    tool === "computer_use.run"
  ) {
    return true;
  }

  // Pressing Enter/Return or Cmd/Ctrl+Enter often sends a message or submits a form
  if (action === "press_key" || tool === "computer_use.press_key") {
    const k = String(req.key ?? "").trim().toLowerCase();
    if (k === "enter" || k === "return" || k === "kp_enter") return true;
  }
  if (action === "hotkey" || tool === "computer_use.hotkey") {
    const keys = Array.isArray(req.keys)
      ? req.keys.map((k) => String(k).toLowerCase())
      : typeof req.key === "string"
        ? req.key.toLowerCase().split(/[+\s]+/)
        : [];
    if (keys.includes("enter") || keys.includes("return") || keys.includes("delete") || keys.includes("backspace")) {
      return true;
    }
  }

  // Coordinate click fallback or raw text typing with newline -> conservative Tier 2
  if (action === "click_xy" || tool === "computer_use.click_xy") {
    const labelText = [req.elementLabel, req.target, req.label]
      .filter(Boolean)
      .join(" ");
    if (!labelText) return true;
    if (
      TERMINAL_HIGH_RISK_VERB_RE.test(labelText) ||
      TERMINAL_EXACT_CHINESE_RE.test(labelText)
    ) {
      return true;
    }
  }

  if (action === "type_text" || tool === "computer_use.type_text") {
    const txt = String(req.text ?? req.value ?? "");
    if (txt.includes("\n") || txt.includes("\r")) return true;
  }

  const descriptor = [req.elementLabel, req.target, req.label]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ");

  if (descriptor) {
    if (
      TERMINAL_HIGH_RISK_VERB_RE.test(descriptor) ||
      TERMINAL_EXACT_CHINESE_RE.test(descriptor)
    ) {
      return true;
    }
  }

  return false;
}

export function formatCompactAxTree(
  win: WindowInfo,
  elements: readonly AccessibilityElement[],
): string {
  const header = `[Window ${win.windowId}] ${win.appName} — "${win.title}" (${win.bounds.width}x${win.bounds.height})`;
  if (elements.length === 0) {
    return `${header}\n  (no interactive accessibility elements found)`;
  }
  const lines = elements.slice(0, 120).map((el) => {
    if (el.source === "ocr") {
      const conf =
        typeof el.confidence === "number"
          ? ` conf=${el.confidence.toFixed(2)}`
          : "";
      const box = el.relativeBounds ?? el.bounds;
      const boxStr = box
        ? ` @${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}`
        : "";
      return `  [${el.index}] ${el.role} ${JSON.stringify(el.text || el.label || "")} [ocr${conf}${boxStr}]`;
    }
    const flags: string[] = [];
    if (!el.enabled) flags.push("disabled");
    if (el.focused) flags.push("focused");
    const acts = el.actions.length ? ` actions=[${el.actions.join(",")}]` : "";
    const val =
      typeof el.value === "string" && el.value.length > 0
        ? ` value=${JSON.stringify(el.value.slice(0, 80))}`
        : "";
    const flagStr = flags.length ? ` (${flags.join(",")})` : "";
    return `  [${el.index}] ${el.role} ${JSON.stringify(el.label || "(unlabeled)")}${val}${acts}${flagStr}`;
  });
  return [header, ...lines].join("\n");
}
