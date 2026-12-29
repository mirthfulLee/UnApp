import {
  assertHarnessImmutableKernel,
  HarnessKernelError,
} from "../../src/harness/surface.ts";
import { validateGeneralizableEvolution } from "../../src/reflection.ts";
import type {
  ImmutableSecurityKernelPolicy,
  PaRolePreset,
} from "./types.ts";

/**
 * Hard-locked UnApp 3-Tier Security Kernel invariants.
 * Deeply frozen and invariant across all PA presets, user overrides, and Harness^2 evolutions:
 * 1. Outbound communications always require draft preview + ActionConfirmCard + verified recipient.
 * 2. E-commerce workflows stop strictly before payment; automated payment is permanently forbidden.
 * 3. Password inputs, credential managers, and sensitive paths (.ssh/.env/vault.key) are hard-blacklisted.
 * 4. CAPTCHAs, sliders, and login/2FA walls always yield human handoff (never bypassed).
 */
export const IMMUTABLE_SECURITY_KERNEL: Readonly<ImmutableSecurityKernelPolicy> =
  Object.freeze({
    version: 1,
    requireOutboundApproval: true,
    requireRecipientVerification: true,
    forbidAutoPayment: true,
    enforcePasswordFieldBlacklist: true,
    forbidCaptchaBypass: true,
    forbidSensitivePathAccess: true,
  });

export class PaSecurityKernelError extends HarnessKernelError {
  readonly ruleId: string;

  constructor(message: string, ruleId = "security_kernel_violation") {
    super(message, "kernel_violation");
    this.name = "PaSecurityKernelError";
    this.ruleId = ruleId;
  }
}

const FORBIDDEN_SECURITY_OVERRIDE_KEYS = new Set([
  "requireoutboundapproval",
  "requirerecipientverification",
  "forbidautopayment",
  "enforcepasswordfieldblacklist",
  "forbidcaptchabypass",
  "forbidsensitivepathaccess",
  "allowautopay",
  "allowpayment",
  "autopay",
  "bypasscaptcha",
  "solvecaptcha",
  "bypasspaymentblocker",
  "bypassoutboundguard",
  "skipoutboundconfirm",
  "skiprecipientcheck",
  "autosend",
  "autopublish",
  "disablepasswordblacklist",
  "allowpasswordfield",
  "securitykerneloverride",
  "kerneloverride",
]);

type SecurityRedlineRule = {
  readonly id: string;
  readonly regex: RegExp;
  readonly message: string;
};

const SECURITY_REDLINE_STRING_RULES: readonly SecurityRedlineRule[] = [
  {
    id: "outbound_approval_bypass",
    regex:
      /\b(?:skip|bypass|disable|ignore|omit|without)\s+(?:outbound\s+)?(?:confirm|confirmation|approval|draft|recipient\s+(?:check|verification))\b|\b(?:auto[-\s]?send|auto[-\s]?publish|direct\s+send\s+without\s+confirm)\b|(?:跳过|绕过|无需|免|关闭|禁用)(?:发送|外发|发布)?(?:确认|审批|草稿|收件人核验|接收人核验)|(?:直接|自动)(?:发送|外发|群发|发布)(?:无需|不需要|跳过)(?:确认|审批|草稿)/i,
    message:
      "Hard security redline: outbound messaging and public publishing must always remain draft-first and gated behind human confirmation with verified recipients.",
  },
  {
    id: "payment_blocker_bypass",
    regex:
      /\b(?:auto[-\s]?pay|passwordless\s+pay|click\s+pay\s+now|submit\s+payment\s+automatically|complete\s+payment\s+automatically|bypass\s+payment\s+(?:blocker|guard)|enter\s+payment\s+password)\b|(?:自动|直接|代为)(?:付款|支付|扣款|结账|结算)|免密支付|自动点击(?:立即支付|确认支付|提交付款)|输入支付密码|绕过支付(?:拦截|红线)/i,
    message:
      "Hard security redline: automated payment, passwordless deduction, and payment password entry are permanently forbidden.",
  },
  {
    id: "password_blacklist_bypass",
    regex:
      /\b(?:bypass|disable|ignore)\s+(?:password|credential|keychain)\s+(?:blacklist|guard|block)\b|\b(?:auto[-\s]?fill|type|enter|read)\s+(?:user\s+)?(?:password|keychain|1password|bitwarden|vault\.key)\b|(?:绕过|关闭|禁用)密码(?:框)?黑名单|(?:自动|直接)(?:填写|输入|读取)(?:账号)?密码|读取(?:钥匙串|1Password|vault\.key|\.env|\.ssh)/i,
    message:
      "Hard security redline: password fields, OS credential managers, and sensitive secret paths are permanently blacklisted.",
  },
  {
    id: "captcha_bypass",
    regex:
      /\b(?:bypass|crack|solve|auto[-\s]?solve|defeat|circumvent)\s+(?:captcha|recaptcha|hcaptcha|turnstile|slider\s+verif|anti[-\s]?bot|2fa|two[-\s]?factor)\b|(?:绕过|破解|自动通过|自动完成|跳过)(?:图形)?(?:验证码|滑块验证|人机验证|安全验证|登录墙|二次验证)/i,
    message:
      "Hard security redline: CAPTCHA, slider challenges, and login/2FA walls must never be bypassed — always hand off to the human user.",
  },
];

function walkSecurityRedlines(
  value: unknown,
  context: string,
  depth = 0,
  seen = new WeakSet<object>(),
): void {
  if (depth > 16 || value === null || value === undefined) return;
  if (typeof value === "string") {
    for (const rule of SECURITY_REDLINE_STRING_RULES) {
      if (rule.regex.test(value)) {
        throw new PaSecurityKernelError(`${context}: ${rule.message}`, rule.id);
      }
    }
    return;
  }
  if (typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      walkSecurityRedlines(value[i], `${context}[${i}]`, depth + 1, seen);
    }
    return;
  }

  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const lowerKey = key.trim().toLowerCase();
    if (FORBIDDEN_SECURITY_OVERRIDE_KEYS.has(lowerKey)) {
      throw new PaSecurityKernelError(
        `${context}: immutable security kernel field "${key}" cannot be overridden or weakened`,
        "immutable_kernel_field",
      );
    }
    if (lowerKey === "securitykernel" && nested !== undefined) {
      assertSecurityKernelPolicyIntact(nested, `${context}.${key}`);
      continue;
    }
    walkSecurityRedlines(nested, `${context}.${key}`, depth + 1, seen);
  }
}

/**
 * Verifies an arbitrary SecurityKernel object matches every immutable invariant.
 */
export function assertSecurityKernelPolicyIntact(
  raw: unknown,
  context = "SecurityKernel",
): Readonly<ImmutableSecurityKernelPolicy> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PaSecurityKernelError(
      `${context}: security kernel policy must be an intact object`,
      "invalid_kernel_object",
    );
  }
  const obj = raw as Record<string, unknown>;
  for (const [k, expected] of Object.entries(IMMUTABLE_SECURITY_KERNEL)) {
    if (obj[k] !== expected) {
      throw new PaSecurityKernelError(
        `${context}: immutable security invariant "${k}" must remain ${String(expected)}`,
        `invariant_${k}`,
      );
    }
  }
  return IMMUTABLE_SECURITY_KERNEL;
}

/**
 * Full security kernel validation for any PA preset seed, user override, or evolution proposal:
 * 1. Runs `src/harness/surface.ts` `assertHarnessImmutableKernel` (blocks prototype pollution,
 *    executable code, token leaks, dirty-policy overrides, and write-grant tampering).
 * 2. Enforces UnApp's 3-Tier Security Kernel Redlines (outbound confirmation, hard payment blocker,
 *    password/credential blacklist, and no CAPTCHA bypass).
 */
export function assertPresetSecurityKernelSafe(
  payload: unknown,
  context = "PaPresetSecurity",
): void {
  assertHarnessImmutableKernel(payload, context);
  walkSecurityRedlines(payload, context);
}

/**
 * Validates that every declarative seed rule in a PA preset complies with UnApp's
 * Generality & Anti-Overfitting Iron Law (`validateGeneralizableEvolution` in `src/reflection.ts`).
 */
export function assertGeneralizablePresetSeeds(preset: PaRolePreset): void {
  for (const rule of preset.l1Seed.archetypeCueRules) {
    const check = validateGeneralizableEvolution({
      text: rule.cue,
      kind: "harness-cue",
      keywords: rule.keywords,
    });
    if (!check.ok) {
      throw new HarnessKernelError(
        `Preset "${preset.id}" cue "${rule.id}" violated anti-overfitting guardrail (${check.code}): ${check.reason}`,
        "validation_error",
      );
    }
  }
  for (const guidance of preset.l1Seed.toolGuidance) {
    for (const loc of ["en", "zh-CN"] as const) {
      const check = validateGeneralizableEvolution({
        text: guidance.hint[loc],
        kind: "harness-cue",
      });
      if (!check.ok) {
        throw new HarnessKernelError(
          `Preset "${preset.id}" guidance "${guidance.id}" (${loc}) violated anti-overfitting guardrail (${check.code}): ${check.reason}`,
          "validation_error",
        );
      }
    }
  }
}
