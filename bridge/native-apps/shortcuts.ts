import {
  defaultOutboundConfirmationGate,
  type OutboundConfirmationGate,
} from "../im-connectors/outboundGuard.ts";
import type { OutboundConfirmationReceipt } from "../im-connectors/types.ts";
import {
  DEFAULT_NATIVE_TIMEOUT_MS,
  SHORTCUTS_CLI_PATH,
  defaultNativeCommandRunner,
  isMacOsPlatform,
  makePlatformNotSupported,
} from "./platform.ts";
import type {
  AppleShortcutRecord,
  AppleShortcutRunSuccess,
  NativeBridgeFailure,
  NativeCommandExecutionInput,
  NativeCommandRunner,
  ShortcutRiskLevel,
} from "./types.ts";

const HIGH_RISK_OUTBOUND_SHORTCUT_PATTERNS: readonly RegExp[] = [
  /\b(send|mail|email|sms|imessage|message|text|notify|push|broadcast|post|publish|tweet|share|upload|webhook|slack|telegram|feishu|lark|wechat|whatsapp|pay|transfer|wire|delete|remove|erase|wipe|shutdown|reboot)\b/i,
  /(发送|发消息|群发|邮件|发信|短信|通知|推送|广播|发布|发表|分享|上传|支付|付款|转账|删除|清空|关机|重启)/,
];

export function validateShortcutName(rawName: string): {
  valid: boolean;
  cleaned: string;
  reason?: string;
} {
  const cleaned = (rawName ?? "").trim();
  if (!cleaned) {
    return { valid: false, cleaned: "", reason: "Shortcut name cannot be empty." };
  }
  if (cleaned.length > 200) {
    return { valid: false, cleaned: "", reason: "Shortcut name is too long." };
  }
  if (/[\0\r\n]/.test(cleaned)) {
    return {
      valid: false,
      cleaned: "",
      reason: "Shortcut name contains forbidden control characters.",
    };
  }
  if (cleaned.startsWith("-")) {
    return {
      valid: false,
      cleaned: "",
      reason: "Shortcut name must not start with '-' (CLI option injection guard).",
    };
  }
  return { valid: true, cleaned };
}

export function classifyShortcutRisk(
  name: string,
  opts: {
    trustedSafeShortcuts?: ReadonlySet<string>;
    highRiskOutbound?: boolean;
  } = {},
): { riskLevel: ShortcutRiskLevel; requiresConfirmation: boolean; reason?: string } {
  const normalized = name.trim();
  if (opts.highRiskOutbound) {
    return {
      riskLevel: "high_risk_outbound",
      requiresConfirmation: true,
      reason: "Caller marked shortcut as high-risk outbound action.",
    };
  }
  for (const re of HIGH_RISK_OUTBOUND_SHORTCUT_PATTERNS) {
    if (re.test(normalized)) {
      return {
        riskLevel: "high_risk_outbound",
        requiresConfirmation: true,
        reason: `Shortcut name "${normalized}" matches outbound or destructive action pattern.`,
      };
    }
  }
  const lower = normalized.toLowerCase();
  if (opts.trustedSafeShortcuts) {
    for (const safe of opts.trustedSafeShortcuts) {
      if (safe.trim().toLowerCase() === lower) {
        return {
          riskLevel: "known_safe_readonly",
          requiresConfirmation: false,
        };
      }
    }
  }
  return {
    riskLevel: "unknown_shortcut",
    requiresConfirmation: true,
    reason:
      "Unverified user shortcut may trigger external messages or system side effects; confirmation is required before running.",
  };
}

export function buildShortcutsListCommand(opts: {
  folder?: string;
  showIdentifiers?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
} = {}): NativeCommandExecutionInput {
  const args = ["list"];
  if (opts.folder?.trim()) {
    const cleanFolder = opts.folder.trim();
    if (!cleanFolder.startsWith("-") && !/[\0\r\n]/.test(cleanFolder)) {
      args.push("--folder-name", cleanFolder);
    }
  }
  if (opts.showIdentifiers) {
    args.push("--show-identifiers");
  }
  return {
    command: SHORTCUTS_CLI_PATH,
    args,
    timeoutMs: opts.timeoutMs ?? DEFAULT_NATIVE_TIMEOUT_MS,
    signal: opts.signal,
  };
}

export function buildShortcutsRunCommand(opts: {
  name: string;
  inputText?: string;
  outputType?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): NativeCommandExecutionInput {
  const args = ["run", opts.name];
  if (opts.inputText !== undefined && opts.inputText.length > 0) {
    args.push("--input-path", "-");
  }
  if (opts.outputType?.trim() && /^[a-z0-9._-]{1,80}$/i.test(opts.outputType.trim())) {
    args.push("--output-type", opts.outputType.trim());
  }
  return {
    command: SHORTCUTS_CLI_PATH,
    args,
    ...(opts.inputText !== undefined && opts.inputText.length > 0
      ? { stdin: opts.inputText }
      : {}),
    timeoutMs: opts.timeoutMs ?? 20_000,
    signal: opts.signal,
  };
}

export function parseShortcutsListOutput(
  stdout: string,
  opts: {
    folder?: string;
    showIdentifiers?: boolean;
    trustedSafeShortcuts?: ReadonlySet<string>;
  } = {},
): AppleShortcutRecord[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const items: AppleShortcutRecord[] = [];
  for (const line of lines) {
    let name = line;
    let identifier: string | undefined;
    if (opts.showIdentifiers) {
      // `shortcuts list --show-identifiers` format: "Shortcut Name (UUID-HERE)"
      const m = line.match(/^(.*)\s+\(([0-9A-Fa-f-]{8,})\)$/);
      if (m) {
        name = m[1].trim();
        identifier = m[2].trim();
      }
    }
    const risk = classifyShortcutRisk(name, {
      trustedSafeShortcuts: opts.trustedSafeShortcuts,
    });
    items.push({
      name,
      ...(identifier ? { identifier } : {}),
      ...(opts.folder ? { folder: opts.folder } : {}),
      riskLevel: risk.riskLevel,
      requiresConfirmation: risk.requiresConfirmation,
      ...(risk.reason ? { riskReason: risk.reason } : {}),
    });
  }
  return items;
}

export interface AppleShortcutsAdapterOptions {
  platform?: NodeJS.Platform;
  runner?: NativeCommandRunner;
  confirmationGate?: OutboundConfirmationGate;
  /**
   * Optional allowlist of user-approved local read-only shortcut names that
   * can execute without terminal outbound confirmation. High-risk outbound names
   * ALWAYS require confirmation regardless of this list.
   */
  trustedSafeShortcuts?: readonly string[];
}

export class AppleShortcutsAdapter {
  private readonly platform: NodeJS.Platform;
  private readonly runner: NativeCommandRunner;
  private readonly gate: OutboundConfirmationGate;
  private readonly trustedSafeShortcuts: Set<string>;

  constructor(opts: AppleShortcutsAdapterOptions = {}) {
    this.platform = opts.platform ?? process.platform;
    this.runner = opts.runner ?? defaultNativeCommandRunner;
    this.gate = opts.confirmationGate ?? defaultOutboundConfirmationGate;
    this.trustedSafeShortcuts = new Set(
      (opts.trustedSafeShortcuts ?? []).map((s) => s.trim()).filter(Boolean),
    );
  }

  /**
   * Read-only: lists installed Apple Shortcuts via `/usr/bin/shortcuts list`.
   */
  public async listShortcuts(
    opts: {
      folder?: string;
      showIdentifiers?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<
    | { ok: true; app: "shortcuts"; items: AppleShortcutRecord[]; total: number }
    | NativeBridgeFailure
  > {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple Shortcuts", this.platform);
    }

    try {
      const cmd = buildShortcutsListCommand(opts);
      const out = await this.runner(cmd);
      if (out.exitCode !== 0) {
        const errText = (out.stderr || out.stdout || "").trim();
        return {
          ok: false,
          status: "command_failed",
          message: `Failed listing Apple Shortcuts: ${errText.slice(0, 200) || `exit ${out.exitCode}`}`,
          messageZh: `获取本机快捷指令列表失败：${errText.slice(0, 200) || `退出码 ${out.exitCode}`}`,
          detail: errText.slice(0, 400),
        };
      }
      const items = parseShortcutsListOutput(out.stdout, {
        folder: opts.folder,
        showIdentifiers: opts.showIdentifiers,
        trustedSafeShortcuts: this.trustedSafeShortcuts,
      });
      return { ok: true, app: "shortcuts", items, total: items.length };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        status: "command_failed",
        message: `Unable to execute macOS shortcuts CLI: ${msg.slice(0, 200)}`,
        messageZh: `无法调用 macOS 快捷指令 CLI：${msg.slice(0, 200)}`,
        detail: msg.slice(0, 400),
      };
    }
  }

  /**
   * Runs a macOS Apple Shortcut via `/usr/bin/shortcuts run <name>`.
   * High-risk outbound shortcuts AND unverified/unknown shortcuts MUST pass
   * `OutboundConfirmationGate` before the CLI is ever spawned!
   */
  public async runShortcut(opts: {
    name: string;
    inputText?: string;
    outputType?: string;
    highRiskOutbound?: boolean;
    recipientHint?: string;
    confirmed?: boolean;
    confirmationToken?: string;
    signal?: AbortSignal;
  }): Promise<
    AppleShortcutRunSuccess | OutboundConfirmationReceipt | NativeBridgeFailure
  > {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple Shortcuts", this.platform);
    }

    const check = validateShortcutName(opts.name);
    if (!check.valid) {
      return {
        ok: false,
        status: "invalid_input",
        message: check.reason || "Invalid shortcut name.",
        messageZh: `快捷指令名称无效：${check.reason || "格式错误"}`,
      };
    }

    const risk = classifyShortcutRisk(check.cleaned, {
      trustedSafeShortcuts: this.trustedSafeShortcuts,
      highRiskOutbound: opts.highRiskOutbound,
    });

    let effectiveInput = opts.inputText;

    if (risk.requiresConfirmation) {
      const recipientId = `shortcut:${check.cleaned}`;
      const recipientDisplayName = opts.recipientHint?.trim()
        ? `${check.cleaned} -> ${opts.recipientHint.trim()}`
        : check.cleaned;
      const draftContent =
        opts.inputText && opts.inputText.trim()
          ? opts.inputText
          : `Run macOS Shortcut "${check.cleaned}" (no text input)`;

      const decision = this.gate.evaluate({
        platform: "apple_shortcuts",
        action: "run_shortcut",
        recipientId,
        recipientDisplayName,
        channelOrThreadName: `Apple Shortcuts (${risk.riskLevel})`,
        draftContent,
        confirmed: opts.confirmed,
        confirmationToken: opts.confirmationToken,
      });

      if (!decision.allowed) {
        return decision.receipt;
      }

      if (opts.inputText !== undefined) {
        effectiveInput = decision.finalDraftContent;
      }
    }

    try {
      const cmd = buildShortcutsRunCommand({
        name: check.cleaned,
        inputText: effectiveInput,
        outputType: opts.outputType,
        signal: opts.signal,
      });
      const out = await this.runner(cmd);
      if (out.exitCode !== 0) {
        const errText = (out.stderr || out.stdout || "").trim();
        return {
          ok: false,
          status: "command_failed",
          message: `Apple Shortcut "${check.cleaned}" failed: ${errText.slice(0, 200) || `exit ${out.exitCode}`}`,
          messageZh: `运行快捷指令「${check.cleaned}」失败：${errText.slice(0, 200) || `退出码 ${out.exitCode}`}`,
          detail: errText.slice(0, 400),
        };
      }
      return {
        ok: true,
        status: "executed",
        requiresConfirmation: false,
        name: check.cleaned,
        output: out.stdout.trim(),
        riskLevel: risk.riskLevel,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        status: "command_failed",
        message: `Failed running Apple Shortcut "${check.cleaned}": ${msg.slice(0, 200)}`,
        messageZh: `执行快捷指令「${check.cleaned}」异常：${msg.slice(0, 200)}`,
        detail: msg.slice(0, 400),
      };
    }
  }
}
