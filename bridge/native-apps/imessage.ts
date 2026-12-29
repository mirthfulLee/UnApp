import { constants as fsConstants, accessSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  defaultOutboundConfirmationGate,
  type OutboundConfirmationGate,
} from "../im-connectors/outboundGuard.ts";
import type {
  OutboundDraftOnlyResult,
  RecipientCandidate,
} from "../im-connectors/types.ts";
import {
  JXA_READ_STDIN_HELPER,
  defaultNativeCommandRunner,
  isMacOsPlatform,
  makeFullDiskAccessGuide,
  makePlatformNotSupported,
  runJxaJson,
} from "./platform.ts";
import type {
  IMessageAccessProbe,
  IMessageRecord,
  NativeBridgeFailure,
  NativeCommandRunner,
  NativeOutboundResult,
  ReadOnlySqliteHandle,
  ReadOnlySqliteOpener,
} from "./types.ts";

/**
 * Apple CoreData / Cocoa epoch offset between 1970-01-01 and 2001-01-01 in milliseconds.
 */
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1, 0, 0, 0);

export function defaultIMessageDbPath(homeDir: string = homedir()): string {
  return join(homeDir, "Library", "Messages", "chat.db");
}

/**
 * Converts Apple Messages `message.date` (nanoseconds since 2001-01-01 on modern macOS,
 * or seconds since 2001-01-01 on older macOS) into ISO-8601 UTC string.
 */
export function appleMessageDateToIso(rawDate: unknown): string {
  if (rawDate === null || rawDate === undefined || rawDate === "") return "";
  if (typeof rawDate === "bigint") {
    if (rawDate <= 0n) return "";
    const offsetMs =
      rawDate > 1_000_000_000_000n
        ? Number(rawDate / 1_000_000n)
        : Number(rawDate * 1000n);
    return new Date(APPLE_EPOCH_MS + offsetMs).toISOString();
  }
  if (typeof rawDate === "string" && /^-?\d+$/.test(rawDate.trim())) {
    const big = BigInt(rawDate.trim());
    if (big <= 0n) return "";
    const offsetMs =
      big > 1_000_000_000_000n
        ? Number(big / 1_000_000n)
        : Number(big * 1000n);
    return new Date(APPLE_EPOCH_MS + offsetMs).toISOString();
  }
  const num = Number(rawDate);
  if (!Number.isFinite(num) || num <= 0) return "";
  // Modern macOS stores nanoseconds (> 1e14); legacy stores seconds (< 1e12)
  const offsetMs = num > 1_000_000_000_000 ? Math.floor(num / 1_000_000) : num * 1000;
  return new Date(APPLE_EPOCH_MS + offsetMs).toISOString();
}

export function isoToAppleNanoseconds(msEpoch: number): bigint {
  const deltaMs = Math.max(0, Math.trunc(msEpoch - APPLE_EPOCH_MS));
  return BigInt(deltaMs) * 1_000_000n;
}

export function defaultReadOnlySqliteOpener(dbPath: string): ReadOnlySqliteHandle {
  const db = new DatabaseSync(dbPath, { readOnly: true, readBigInts: true });
  return {
    prepare: (sql: string) => {
      const stmt = db.prepare(sql);
      return {
        all: (...params) =>
          stmt.all(...params) as Array<Record<string, unknown>>,
        get: (...params) =>
          stmt.get(...params) as Record<string, unknown> | undefined,
      };
    },
    close: () => db.close(),
  };
}

function isFullDiskAccessError(err: unknown): { denied: boolean; code?: string } {
  const e = err as NodeJS.ErrnoException & { errcode?: number; errstr?: string };
  const code = String(e?.code ?? e?.errstr ?? "");
  const msg = (e?.message ?? String(err)).toLowerCase();
  if (
    code === "EPERM" ||
    code === "EACCES" ||
    code === "SQLITE_CANTOPEN" ||
    msg.includes("operation not permitted") ||
    msg.includes("permission denied") ||
    msg.includes("unable to open database file") ||
    msg.includes("authorization denied")
  ) {
    return { denied: true, code: code || "EPERM" };
  }
  return { denied: false, code: code || undefined };
}

/**
 * Builds the stdin-driven JXA script that sends an iMessage/SMS via Apple Messages.app.
 * Strictly invoked ONLY after `OutboundConfirmationGate` approves the recipient & draft.
 */
export function buildIMessageSendJxaScript(): string {
  return `
${JXA_READ_STDIN_HELPER}
(function () {
  var req = readStdinPayload();
  var recipient = String(req.recipient || "").trim();
  var text = String(req.text || "");
  var preferredService = String(req.service || "iMessage");
  if (!recipient || !text) {
    return JSON.stringify({ error: "invalid_input" });
  }
  var Messages = Application("Messages");
  var services = Messages.services();
  var chosenService = null;
  for (var i = 0; i < services.length; i++) {
    var st = String(services[i].serviceType() || "");
    if (st.toLowerCase() === preferredService.toLowerCase()) {
      chosenService = services[i];
      break;
    }
  }
  if (!chosenService && services.length > 0) {
    chosenService = services[0];
  }
  if (!chosenService) {
    return JSON.stringify({ error: "no_messages_service" });
  }
  var participant = Messages.participants.whose({ handle: recipient })();
  var target = participant && participant.length > 0
    ? participant[0]
    : chosenService.buddies.byName(recipient);
  Messages.send(text, { to: target });
  return JSON.stringify({
    sent: true,
    recipient: recipient,
    service: String(chosenService.serviceType() || preferredService)
  });
})();
`.trim();
}

export interface IMessageAdapterOptions {
  platform?: NodeJS.Platform;
  dbPath?: string;
  runner?: NativeCommandRunner;
  sqliteOpener?: ReadOnlySqliteOpener;
  accessCheck?: (path: string) => void;
  confirmationGate?: OutboundConfirmationGate;
  now?: () => number;
}

export class AppleIMessageAdapter {
  private readonly platform: NodeJS.Platform;
  private readonly dbPath: string;
  private readonly runner: NativeCommandRunner;
  private readonly sqliteOpener: ReadOnlySqliteOpener;
  private readonly accessCheck: (path: string) => void;
  private readonly gate: OutboundConfirmationGate;
  private readonly now: () => number;

  constructor(opts: IMessageAdapterOptions = {}) {
    this.platform = opts.platform ?? process.platform;
    this.dbPath = opts.dbPath ?? defaultIMessageDbPath();
    this.runner = opts.runner ?? defaultNativeCommandRunner;
    this.sqliteOpener = opts.sqliteOpener ?? defaultReadOnlySqliteOpener;
    this.accessCheck =
      opts.accessCheck ?? ((p) => accessSync(p, fsConstants.R_OK));
    this.gate = opts.confirmationGate ?? defaultOutboundConfirmationGate;
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * Read-only probe for `~/Library/Messages/chat.db` Full Disk Access status.
   * Never crashes on non-macOS or when permission is missing.
   */
  public probeAccess(): IMessageAccessProbe | NativeBridgeFailure {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple iMessage", this.platform);
    }

    try {
      this.accessCheck(this.dbPath);
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e?.code === "ENOENT") {
        return {
          ok: false,
          status: "database_not_found",
          message: `Messages database was not found at ${this.dbPath}. Open Apple Messages at least once to initialize it.`,
          messageZh: `未找到本机信息数据库 ${this.dbPath}，请先在 macOS 上打开过一次「信息 (Messages)」应用。`,
        };
      }
      const perm = isFullDiskAccessError(err);
      if (perm.denied) {
        return makeFullDiskAccessGuide(this.dbPath, perm.code);
      }
      return {
        ok: false,
        status: "command_failed",
        message: `Could not inspect Messages database: ${e?.message ?? String(err)}`,
        messageZh: `检查本机信息数据库失败：${e?.message ?? String(err)}`,
      };
    }

    let db: ReadOnlySqliteHandle | null = null;
    try {
      db = this.sqliteOpener(this.dbPath);
      const row = db
        .prepare("SELECT COUNT(*) AS cnt FROM message")
        .get();
      const count = typeof row?.cnt === "number" ? row.cnt : Number(row?.cnt ?? 0);
      return {
        ok: true,
        status: "accessible",
        dbPath: this.dbPath,
        ...(Number.isFinite(count) ? { messageCount: count } : {}),
      };
    } catch (err) {
      const perm = isFullDiskAccessError(err);
      if (perm.denied) {
        return makeFullDiskAccessGuide(this.dbPath, perm.code);
      }
      return {
        ok: false,
        status: "command_failed",
        message: `Failed reading Messages SQLite database: ${err instanceof Error ? err.message : String(err)}`,
        messageZh: `只读打开信息数据库失败：${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      try {
        db?.close();
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Read-only search across recent iMessage/SMS records in `chat.db`.
   */
  public searchMessages(
    opts: {
      query?: string;
      contact?: string;
      limit?: number;
      sinceDays?: number;
    } = {},
  ):
    | {
        ok: true;
        platform: "imessage";
        query: string;
        contact?: string;
        items: IMessageRecord[];
        total: number;
      }
    | NativeBridgeFailure {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple iMessage", this.platform);
    }

    const probe = this.probeAccess();
    if (!probe.ok) return probe;

    const query = (opts.query ?? "").trim();
    const contact = (opts.contact ?? "").trim();
    const limit = Math.max(1, Math.min(100, Math.trunc(opts.limit ?? 25)));

    const whereClauses: string[] = [
      "m.text IS NOT NULL",
      "LENGTH(TRIM(m.text)) > 0",
    ];
    const params: Array<string | number | null> = [];

    if (query) {
      whereClauses.push("LOWER(m.text) LIKE LOWER(?)");
      params.push(`%${query}%`);
    }
    if (contact) {
      whereClauses.push(
        "(LOWER(COALESCE(h.id, '')) LIKE LOWER(?) OR LOWER(COALESCE(c.chat_identifier, '')) LIKE LOWER(?) OR LOWER(COALESCE(c.display_name, '')) LIKE LOWER(?))",
      );
      const likeContact = `%${contact}%`;
      params.push(likeContact, likeContact, likeContact);
    }
    if (typeof opts.sinceDays === "number" && opts.sinceDays > 0) {
      const cutoffMs = this.now() - opts.sinceDays * 86_400_000;
      const cutoffNs = isoToAppleNanoseconds(cutoffMs);
      const cutoffSec = Number(cutoffNs / 1_000_000_000n);
      whereClauses.push(
        "((m.date > 1000000000000 AND m.date >= CAST(? AS INTEGER)) OR (m.date <= 1000000000000 AND m.date >= ?))",
      );
      params.push(cutoffNs.toString(), cutoffSec);
    }

    params.push(limit);

    const sql = `
      SELECT
        m.ROWID AS id,
        m.guid AS guid,
        m.text AS text,
        m.is_from_me AS is_from_me,
        CAST(m.date AS TEXT) AS date,
        COALESCE(m.service, 'iMessage') AS service,
        COALESCE(h.id, c.chat_identifier, '') AS contact_handle,
        COALESCE(c.chat_identifier, h.id, '') AS chat_identifier,
        COALESCE(NULLIF(c.display_name, ''), h.id, c.chat_identifier, 'Unknown') AS chat_display_name
      FROM message m
      LEFT JOIN handle h ON m.handle_id = h.ROWID
      LEFT JOIN chat_message_join cmj ON m.ROWID = cmj.message_id
      LEFT JOIN chat c ON cmj.chat_id = c.ROWID
      WHERE ${whereClauses.join(" AND ")}
      ORDER BY m.date DESC
      LIMIT ?
    `;

    let db: ReadOnlySqliteHandle | null = null;
    try {
      db = this.sqliteOpener(this.dbPath);
      const rows = db.prepare(sql).all(...params);
      const items: IMessageRecord[] = rows.map((r) => ({
        id: String(r.id ?? ""),
        ...(typeof r.guid === "string" && r.guid ? { guid: r.guid } : {}),
        chatIdentifier: String(r.chat_identifier ?? ""),
        chatDisplayName: String(r.chat_display_name ?? "Unknown"),
        contactHandle: String(r.contact_handle ?? ""),
        isFromMe: Boolean(Number(r.is_from_me ?? 0)),
        service: String(r.service ?? "iMessage"),
        text: String(r.text ?? "").trim(),
        date: appleMessageDateToIso(r.date),
      }));
      return {
        ok: true,
        platform: "imessage",
        query,
        ...(contact ? { contact } : {}),
        items,
        total: items.length,
      };
    } catch (err) {
      const perm = isFullDiskAccessError(err);
      if (perm.denied) {
        return makeFullDiskAccessGuide(this.dbPath, perm.code);
      }
      return {
        ok: false,
        status: "command_failed",
        message: `Failed querying iMessage history: ${err instanceof Error ? err.message : String(err)}`,
        messageZh: `检索 iMessage 历史消息失败：${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      try {
        db?.close();
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Local-only draft creation (NO OS / JXA side effect).
   */
  public draftMessage(opts: {
    recipient: string;
    recipientDisplayName?: string;
    text: string;
    service?: "iMessage" | "SMS";
    candidateRecipients?: readonly RecipientCandidate[];
  }): OutboundDraftOnlyResult | NativeBridgeFailure {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple iMessage", this.platform);
    }
    const recipient = opts.recipient.trim();
    const displayName = opts.recipientDisplayName?.trim() || recipient;
    const channelOrThreadName = `${displayName} (${opts.service ?? "iMessage"})`;
    const preview = this.gate.createConfirmationReceipt({
      platform: "imessage",
      action: "send_message",
      recipientId: recipient,
      recipientDisplayName: displayName,
      channelOrThreadName,
      draftContent: opts.text,
      candidateRecipients: opts.candidateRecipients,
    });
    return {
      ok: true,
      status: "draft_created",
      requiresConfirmation: false,
      platform: "imessage",
      draftId: `imsg_draft_${randomUUID()}`,
      recipientId: preview.recipientId,
      recipientDisplayName: preview.recipientDisplayName,
      channelOrThreadName: preview.channelOrThreadName,
      draftContent: preview.draftContent,
      confirmationPreview: preview,
    };
  }

  /**
   * Sends an iMessage/SMS via JXA — ALWAYS gated by Recipient Guard + Terminal Confirmation Gate.
   * Never invokes `osascript` until confirmed!
   */
  public async sendMessage(opts: {
    recipient: string;
    recipientDisplayName?: string;
    text: string;
    service?: "iMessage" | "SMS";
    confirmed?: boolean;
    confirmationToken?: string;
    candidateRecipients?: readonly RecipientCandidate[];
    signal?: AbortSignal;
  }): Promise<NativeOutboundResult> {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple iMessage", this.platform);
    }

    const recipient = (opts.recipient ?? "").trim();
    const displayName = opts.recipientDisplayName?.trim() || recipient;
    const service = opts.service ?? "iMessage";
    const channelOrThreadName = `${displayName} (${service})`;

    const decision = this.gate.evaluate({
      platform: "imessage",
      action: "send_message",
      recipientId: recipient,
      recipientDisplayName: displayName,
      channelOrThreadName,
      draftContent: opts.text,
      confirmed: opts.confirmed,
      confirmationToken: opts.confirmationToken,
      candidateRecipients: opts.candidateRecipients,
    });

    if (!decision.allowed) {
      return decision.receipt;
    }

    const script = buildIMessageSendJxaScript();
    const res = await runJxaJson<{
      sent?: boolean;
      recipient?: string;
      service?: string;
      error?: string;
    }>(
      this.runner,
      "Messages",
      script,
      {
        recipient: decision.verifiedRecipientId,
        text: decision.finalDraftContent,
        service,
      },
      { signal: opts.signal },
    );

    if (!res.ok) return res;
    if (res.data.error || !res.data.sent) {
      return {
        ok: false,
        status: "command_failed",
        message: `Apple Messages failed to send: ${res.data.error || "unknown error"}`,
        messageZh: `Apple 信息发送失败：${res.data.error || "未知错误"}`,
      };
    }

    return {
      ok: true,
      status: "sent",
      requiresConfirmation: false,
      platform: "imessage",
      recipientId: decision.verifiedRecipientId,
      recipientDisplayName: decision.verifiedRecipientDisplayName,
      channelOrThreadName: decision.verifiedChannelOrThreadName,
      draftContent: decision.finalDraftContent,
      sentAt: new Date(this.now()).toISOString(),
      raw: res.data,
    };
  }
}
