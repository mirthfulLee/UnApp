import {
  defaultOutboundConfirmationGate,
  type OutboundConfirmationGate,
} from "../im-connectors/outboundGuard.ts";
import { AppleIMessageAdapter } from "./imessage.ts";
import { isMacOsPlatform } from "./platform.ts";
import { AppleProductivityAdapter } from "./productivity.ts";
import { AppleShortcutsAdapter } from "./shortcuts.ts";
import type {
  NativeCommandRunner,
  ReadOnlySqliteOpener,
} from "./types.ts";

export interface AppleNativeBridgeOptions {
  platform?: NodeJS.Platform;
  runner?: NativeCommandRunner;
  sqliteOpener?: ReadOnlySqliteOpener;
  accessCheck?: (path: string) => void;
  iMessageDbPath?: string;
  confirmationGate?: OutboundConfirmationGate;
  trustedSafeShortcuts?: readonly string[];
  now?: () => number;
}

export interface AppleNativeCapabilities {
  platform: NodeJS.Platform;
  supported: boolean;
  status: "supported" | "platform_not_supported";
  apps: {
    imessage: boolean;
    notes: boolean;
    reminders: boolean;
    calendar: boolean;
    mail: boolean;
    shortcuts: boolean;
  };
  imessageDatabaseProbe?: ReturnType<AppleIMessageAdapter["probeAccess"]>;
}

/**
 * Cross-platform safe facade for macOS native apps & Apple Shortcuts,
 * inspired by MIT `supermemoryai/apple-mcp` with zero heavy native dependencies.
 * On non-macOS platforms, all methods degrade gracefully to `platform_not_supported`
 * without ever crashing.
 */
export class AppleNativeBridge {
  public readonly platform: NodeJS.Platform;
  public readonly gate: OutboundConfirmationGate;
  public readonly imessage: AppleIMessageAdapter;
  public readonly productivity: AppleProductivityAdapter;
  public readonly shortcuts: AppleShortcutsAdapter;

  constructor(opts: AppleNativeBridgeOptions = {}) {
    this.platform = opts.platform ?? process.platform;
    this.gate = opts.confirmationGate ?? defaultOutboundConfirmationGate;
    this.imessage = new AppleIMessageAdapter({
      platform: this.platform,
      dbPath: opts.iMessageDbPath,
      runner: opts.runner,
      sqliteOpener: opts.sqliteOpener,
      accessCheck: opts.accessCheck,
      confirmationGate: this.gate,
      now: opts.now,
    });
    this.productivity = new AppleProductivityAdapter({
      platform: this.platform,
      runner: opts.runner,
      confirmationGate: this.gate,
      now: opts.now,
    });
    this.shortcuts = new AppleShortcutsAdapter({
      platform: this.platform,
      runner: opts.runner,
      confirmationGate: this.gate,
      trustedSafeShortcuts: opts.trustedSafeShortcuts,
    });
  }

  /**
   * Read-only capability & permission probe safe to call on any OS.
   */
  public probeCapabilities(
    opts: { includeIMessageProbe?: boolean } = {},
  ): AppleNativeCapabilities {
    const supported = isMacOsPlatform(this.platform);
    const base: AppleNativeCapabilities = {
      platform: this.platform,
      supported,
      status: supported ? "supported" : "platform_not_supported",
      apps: {
        imessage: supported,
        notes: supported,
        reminders: supported,
        calendar: supported,
        mail: supported,
        shortcuts: supported,
      },
    };
    if (supported && opts.includeIMessageProbe !== false) {
      base.imessageDatabaseProbe = this.imessage.probeAccess();
    }
    return base;
  }
}
