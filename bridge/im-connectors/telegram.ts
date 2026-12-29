import { randomUUID } from "node:crypto";
import { createSafeHttpTransport } from "./httpTransport.ts";
import {
  defaultOutboundConfirmationGate,
  type OutboundConfirmationGate,
} from "./outboundGuard.ts";
import {
  ImConnectorError,
  type HttpTransport,
  type ImChatType,
  type ImConversation,
  type ImHistoryResult,
  type ImMessage,
  type ImSearchResult,
  type OutboundDispatchResult,
  type OutboundDraftOnlyResult,
  type RecipientCandidate,
} from "./types.ts";

export const TELEGRAM_API_BASE = "https://api.telegram.org";

export interface TelegramRawUser {
  id?: number;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface TelegramRawChat {
  id: number | string;
  type?: "private" | "group" | "supergroup" | "channel" | string;
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface TelegramRawMessage {
  message_id: number;
  date?: number;
  chat: TelegramRawChat;
  from?: TelegramRawUser;
  text?: string;
  caption?: string;
  message_thread_id?: number;
}

export interface TelegramRawUpdate {
  update_id: number;
  message?: TelegramRawMessage;
  edited_message?: TelegramRawMessage;
  channel_post?: TelegramRawMessage;
  edited_channel_post?: TelegramRawMessage;
}

export interface TelegramIndexedChat {
  chatId: string;
  name: string;
  chatType: ImChatType;
  username?: string;
  authorized: boolean;
  messageCount: number;
  lastMessageAt?: string;
}

function formatTelegramUserName(user?: TelegramRawUser): string {
  if (!user) return "user";
  const full = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  if (full && user.username) return `${full} (@${user.username})`;
  if (full) return full;
  if (user.username) return `@${user.username}`;
  return user.id !== undefined ? String(user.id) : "user";
}

function formatTelegramChatName(chat: TelegramRawChat): string {
  if (chat.title?.trim()) return chat.title.trim();
  const full = [chat.first_name, chat.last_name].filter(Boolean).join(" ").trim();
  if (full) return full;
  if (chat.username) return `@${chat.username}`;
  return String(chat.id);
}

function mapTelegramChatType(raw?: string): ImChatType {
  switch ((raw ?? "").toLowerCase()) {
    case "private":
      return "dm";
    case "group":
    case "supergroup":
      return "group";
    case "channel":
      return "channel";
    default:
      return "unknown";
  }
}

/**
 * Local in-memory authorized chat & message index for Telegram Bot API updates.
 * Telegram's Bot API does not expose arbitrary historical search, so indexing
 * incoming `getUpdates` events into a bounded authorized chat store provides
 * fast per-chat and keyword retrieval while verifying target `chatId`s before send.
 */
export class TelegramLocalMessageIndex {
  private readonly maxMessagesPerChat: number;
  private readonly authorizedChatIds = new Set<string>();
  private readonly chats = new Map<string, TelegramIndexedChat>();
  private readonly messagesByChat = new Map<string, ImMessage[]>();
  private lastUpdateId = 0;

  constructor(opts: {
    authorizedChatIds?: readonly (string | number)[];
    maxMessagesPerChat?: number;
  } = {}) {
    this.maxMessagesPerChat = Math.max(
      10,
      Math.min(2000, opts.maxMessagesPerChat ?? 500),
    );
    for (const id of opts.authorizedChatIds ?? []) {
      const normalized = String(id).trim();
      if (normalized) {
        this.authorizedChatIds.add(normalized);
        this.chats.set(normalized, {
          chatId: normalized,
          name: normalized,
          chatType: "unknown",
          authorized: true,
          messageCount: 0,
        });
      }
    }
  }

  public getLastUpdateId(): number {
    return this.lastUpdateId;
  }

  public authorizeChat(
    chatId: string | number,
    meta?: { name?: string; chatType?: ImChatType; username?: string },
  ): TelegramIndexedChat {
    const id = String(chatId).trim();
    if (!id) {
      throw new ImConnectorError("invalid_input", "chatId cannot be empty.", 400);
    }
    this.authorizedChatIds.add(id);
    const existing = this.chats.get(id);
    const updated: TelegramIndexedChat = {
      chatId: id,
      name: meta?.name?.trim() || existing?.name || id,
      chatType: meta?.chatType ?? existing?.chatType ?? "unknown",
      ...(meta?.username || existing?.username
        ? { username: meta?.username || existing?.username }
        : {}),
      authorized: true,
      messageCount: existing?.messageCount ?? 0,
      ...(existing?.lastMessageAt ? { lastMessageAt: existing.lastMessageAt } : {}),
    };
    this.chats.set(id, updated);
    return updated;
  }

  public isChatAuthorized(chatId: string | number): boolean {
    return this.authorizedChatIds.has(String(chatId).trim());
  }

  public getChatMeta(chatId: string | number): TelegramIndexedChat | undefined {
    return this.chats.get(String(chatId).trim());
  }

  public listChats(opts: { authorizedOnly?: boolean } = {}): TelegramIndexedChat[] {
    const all = [...this.chats.values()];
    return opts.authorizedOnly ? all.filter((c) => c.authorized) : all;
  }

  public ingestUpdates(
    updates: readonly TelegramRawUpdate[],
    opts: { restrictToAuthorized?: boolean } = {},
  ): { ingestedCount: number; skippedUnauthorized: number; lastUpdateId: number } {
    let ingestedCount = 0;
    let skippedUnauthorized = 0;
    const enforceAuth =
      opts.restrictToAuthorized ?? this.authorizedChatIds.size > 0;

    for (const upd of updates) {
      if (typeof upd.update_id === "number" && upd.update_id > this.lastUpdateId) {
        this.lastUpdateId = upd.update_id;
      }
      const rawMsg =
        upd.message ??
        upd.edited_message ??
        upd.channel_post ??
        upd.edited_channel_post;
      if (!rawMsg?.chat) continue;

      const chatId = String(rawMsg.chat.id);
      const isAuthorized = this.authorizedChatIds.has(chatId);
      const chatName = formatTelegramChatName(rawMsg.chat);
      const chatType = mapTelegramChatType(rawMsg.chat.type);

      if (enforceAuth && !isAuthorized) {
        skippedUnauthorized += 1;
        continue;
      }

      const text = (rawMsg.text ?? rawMsg.caption ?? "").trim();
      const createdAt = rawMsg.date
        ? new Date(rawMsg.date * 1000).toISOString()
        : new Date().toISOString();

      const item: ImMessage = {
        id: String(rawMsg.message_id),
        platform: "telegram",
        conversationId: chatId,
        conversationName: chatName,
        ...(rawMsg.message_thread_id !== undefined
          ? { threadId: String(rawMsg.message_thread_id) }
          : {}),
        senderId:
          rawMsg.from?.id !== undefined ? String(rawMsg.from.id) : chatId,
        senderName: formatTelegramUserName(rawMsg.from),
        text,
        msgType: rawMsg.text ? "text" : rawMsg.caption ? "caption" : "other",
        createdAt,
      };

      const bucket = this.messagesByChat.get(chatId) ?? [];
      const existingIdx = bucket.findIndex((m) => m.id === item.id);
      if (existingIdx >= 0) {
        bucket[existingIdx] = item;
      } else {
        bucket.push(item);
        if (bucket.length > this.maxMessagesPerChat) {
          bucket.splice(0, bucket.length - this.maxMessagesPerChat);
        }
      }
      this.messagesByChat.set(chatId, bucket);

      this.chats.set(chatId, {
        chatId,
        name: chatName,
        chatType,
        ...(rawMsg.chat.username ? { username: rawMsg.chat.username } : {}),
        authorized: isAuthorized,
        messageCount: bucket.length,
        lastMessageAt: createdAt,
      });
      ingestedCount += 1;
    }

    return {
      ingestedCount,
      skippedUnauthorized,
      lastUpdateId: this.lastUpdateId,
    };
  }

  public getChatHistory(chatId: string | number, limit = 30): ImMessage[] {
    const id = String(chatId).trim();
    const bucket = this.messagesByChat.get(id) ?? [];
    return bucket.slice(-Math.max(1, limit)).reverse();
  }

  public search(opts: {
    query?: string;
    chatId?: string | number;
    limit?: number;
  }): ImMessage[] {
    const limit = Math.max(1, Math.min(100, Math.trunc(opts.limit ?? 20)));
    const needle = (opts.query ?? "").trim().toLowerCase();
    const targetChatId =
      opts.chatId !== undefined ? String(opts.chatId).trim() : "";

    const pool: ImMessage[] = [];
    if (targetChatId) {
      pool.push(...(this.messagesByChat.get(targetChatId) ?? []));
    } else {
      for (const msgs of this.messagesByChat.values()) {
        pool.push(...msgs);
      }
    }

    pool.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const results: ImMessage[] = [];
    for (const m of pool) {
      if (
        !needle ||
        m.text.toLowerCase().includes(needle) ||
        m.senderName.toLowerCase().includes(needle) ||
        (m.conversationName ?? "").toLowerCase().includes(needle)
      ) {
        results.push(m);
        if (results.length >= limit) break;
      }
    }
    return results;
  }
}

export interface TelegramConnectorConfig {
  botToken?: string;
  authorizedChatIds?: readonly (string | number)[];
  requireAuthorizedChat?: boolean;
  apiBase?: string;
  index?: TelegramLocalMessageIndex;
  transport?: HttpTransport;
  confirmationGate?: OutboundConfirmationGate;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

interface TelegramApiEnvelope<T> {
  ok?: boolean;
  description?: string;
  error_code?: number;
  result?: T;
}

/**
 * Lightweight Telegram Bot API connector.
 * Pulls recent updates into a local authorized-chat message index for fast search/history,
 * verifies `chatId` authorization, and strictly enforces `OutboundConfirmationGate` on sends.
 */
export class TelegramConnector {
  private readonly botToken: string;
  private readonly apiBase: string;
  private readonly requireAuthorizedChat: boolean;
  private readonly index: TelegramLocalMessageIndex;
  private readonly transport: HttpTransport;
  private readonly gate: OutboundConfirmationGate;
  private readonly now: () => number;

  constructor(config: TelegramConnectorConfig) {
    this.botToken = config.botToken?.trim() ?? "";
    this.apiBase = (config.apiBase?.trim() || TELEGRAM_API_BASE).replace(
      /\/+$/,
      "",
    );
    this.requireAuthorizedChat = config.requireAuthorizedChat ?? true;
    this.index =
      config.index ??
      new TelegramLocalMessageIndex({
        authorizedChatIds: config.authorizedChatIds,
      });
    this.transport =
      config.transport ?? createSafeHttpTransport({ env: config.env });
    this.gate = config.confirmationGate ?? defaultOutboundConfirmationGate;
    this.now = config.now ?? (() => Date.now());
  }

  public getMessageIndex(): TelegramLocalMessageIndex {
    return this.index;
  }

  private assertBotToken(): string {
    if (!this.botToken) {
      throw new ImConnectorError(
        "not_configured",
        "Telegram connector requires a botToken from @BotFather.",
        400,
      );
    }
    return this.botToken;
  }

  private async telegramRequest<T>(
    methodName: string,
    opts: {
      httpMethod?: "GET" | "POST";
      query?: Record<string, string | number | undefined>;
      body?: Record<string, unknown>;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const token = this.assertBotToken();
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined && String(v).length > 0) qs.set(k, String(v));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const res = await this.transport<TelegramApiEnvelope<T>>({
      url: `${this.apiBase}/bot${encodeURIComponent(token)}/${methodName}${suffix}`,
      method: opts.httpMethod ?? "GET",
      ...(opts.body
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(opts.body),
          }
        : {}),
      signal: opts.signal,
    });
    const payload = res.data ?? {};
    if (!res.ok || payload.ok === false) {
      const code =
        payload.error_code === 401 || res.status === 401
          ? "auth_failed"
          : "upstream_failed";
      throw new ImConnectorError(
        code,
        `Telegram API "${methodName}" failed: ${payload.description || `HTTP ${res.status}`}`,
        code === "auth_failed" ? 401 : 502,
      );
    }
    return payload.result as T;
  }

  public authorizeChat(
    chatId: string | number,
    meta?: { name?: string; chatType?: ImChatType; username?: string },
  ): TelegramIndexedChat {
    return this.index.authorizeChat(chatId, meta);
  }

  public listConversations(
    opts: { authorizedOnly?: boolean } = {},
  ): { platform: "telegram"; items: ImConversation[] } {
    const chats = this.index.listChats(opts);
    return {
      platform: "telegram",
      items: chats.map((c) => ({
        id: c.chatId,
        platform: "telegram",
        name: c.name,
        chatType: c.chatType,
        ...(c.username ? { username: c.username } : {}),
        ...(c.lastMessageAt ? { lastMessageAt: c.lastMessageAt } : {}),
        extra: {
          authorized: c.authorized,
          messageCount: c.messageCount,
        },
      })),
    };
  }

  public async syncUpdates(
    opts: {
      offset?: number;
      limit?: number;
      timeoutSeconds?: number;
      restrictToAuthorized?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<{
    platform: "telegram";
    fetchedCount: number;
    ingestedCount: number;
    skippedUnauthorized: number;
    lastUpdateId: number;
  }> {
    const offset =
      opts.offset ??
      (this.index.getLastUpdateId() > 0
        ? this.index.getLastUpdateId() + 1
        : undefined);
    const limit = Math.max(1, Math.min(100, Math.trunc(opts.limit ?? 50)));
    const updates =
      (await this.telegramRequest<TelegramRawUpdate[]>("getUpdates", {
        query: {
          offset,
          limit,
          timeout: opts.timeoutSeconds ?? 0,
        },
        signal: opts.signal,
      })) ?? [];

    const stats = this.index.ingestUpdates(updates, {
      restrictToAuthorized: opts.restrictToAuthorized,
    });
    return {
      platform: "telegram",
      fetchedCount: updates.length,
      ...stats,
    };
  }

  public async getChatHistory(opts: {
    chatId: string | number;
    limit?: number;
    syncFirst?: boolean;
    signal?: AbortSignal;
  }): Promise<ImHistoryResult> {
    const chatId = String(opts.chatId).trim();
    if (!chatId) {
      throw new ImConnectorError("invalid_input", "chatId is required.", 400);
    }
    if (opts.syncFirst) {
      await this.syncUpdates({ signal: opts.signal });
    }
    const meta = this.index.getChatMeta(chatId);
    const items = this.index.getChatHistory(chatId, opts.limit ?? 30);
    return {
      platform: "telegram",
      conversationId: chatId,
      ...(meta?.name ? { conversationName: meta.name } : {}),
      items,
      hasMore: false,
    };
  }

  public async searchMessages(opts: {
    query?: string;
    chatId?: string | number;
    limit?: number;
    syncFirst?: boolean;
    signal?: AbortSignal;
  }): Promise<ImSearchResult> {
    if (opts.syncFirst) {
      await this.syncUpdates({ signal: opts.signal });
    }
    const items = this.index.search({
      query: opts.query,
      chatId: opts.chatId,
      limit: opts.limit,
    });
    return {
      platform: "telegram",
      query: (opts.query ?? "").trim(),
      items,
      total: items.length,
      searchStrategy: "local_index",
    };
  }

  public draftMessage(opts: {
    chatId: string | number;
    recipientDisplayName?: string;
    channelOrThreadName?: string;
    text: string;
    candidateRecipients?: readonly RecipientCandidate[];
  }): OutboundDraftOnlyResult {
    const chatId = String(opts.chatId).trim();
    const meta = this.index.getChatMeta(chatId);
    const recipientDisplayName =
      opts.recipientDisplayName?.trim() || meta?.name || chatId;
    const channelOrThreadName =
      opts.channelOrThreadName?.trim() || meta?.name || recipientDisplayName;

    const preview = this.gate.createConfirmationReceipt({
      platform: "telegram",
      action: "send_message",
      recipientId: chatId,
      recipientDisplayName,
      channelOrThreadName,
      draftContent: opts.text,
      candidateRecipients: opts.candidateRecipients,
    });

    return {
      ok: true,
      status: "draft_created",
      requiresConfirmation: false,
      platform: "telegram",
      draftId: `tg_draft_${randomUUID()}`,
      recipientId: preview.recipientId,
      recipientDisplayName: preview.recipientDisplayName,
      channelOrThreadName: preview.channelOrThreadName,
      draftContent: preview.draftContent,
      confirmationPreview: preview,
    };
  }

  /**
   * Outbound send to a verified Telegram `chatId`.
   * Enforces BOTH authorized-chat verification AND `OutboundConfirmationGate`.
   */
  public async sendMessage(opts: {
    chatId: string | number;
    recipientDisplayName?: string;
    channelOrThreadName?: string;
    text: string;
    parseMode?: "MarkdownV2" | "HTML";
    replyToMessageId?: number;
    disableNotification?: boolean;
    confirmed?: boolean;
    confirmationToken?: string;
    candidateRecipients?: readonly RecipientCandidate[];
    signal?: AbortSignal;
  }): Promise<OutboundDispatchResult> {
    const chatId = String(opts.chatId ?? "").trim();
    if (!chatId) {
      throw new ImConnectorError("invalid_input", "chatId is required.", 400);
    }

    if (this.requireAuthorizedChat && !this.index.isChatAuthorized(chatId)) {
      throw new ImConnectorError(
        "unverified_chat_id",
        `Telegram chatId "${chatId}" is not in the authorized/verified chat list. Authorize the chat before sending.`,
        403,
        { chatId },
      );
    }

    const meta = this.index.getChatMeta(chatId);
    const recipientDisplayName =
      opts.recipientDisplayName?.trim() || meta?.name || chatId;
    const channelOrThreadName =
      opts.channelOrThreadName?.trim() || meta?.name || recipientDisplayName;

    const decision = this.gate.evaluate({
      platform: "telegram",
      action: "send_message",
      recipientId: chatId,
      recipientDisplayName,
      channelOrThreadName,
      draftContent: opts.text,
      confirmed: opts.confirmed,
      confirmationToken: opts.confirmationToken,
      candidateRecipients: opts.candidateRecipients,
    });

    if (!decision.allowed) {
      return decision.receipt;
    }

    const sent = await this.telegramRequest<TelegramRawMessage>("sendMessage", {
      httpMethod: "POST",
      body: {
        chat_id: decision.verifiedRecipientId,
        text: decision.finalDraftContent,
        ...(opts.parseMode ? { parse_mode: opts.parseMode } : {}),
        ...(opts.replyToMessageId !== undefined
          ? { reply_to_message_id: opts.replyToMessageId }
          : {}),
        ...(opts.disableNotification ? { disable_notification: true } : {}),
      },
      signal: opts.signal,
    });

    return {
      ok: true,
      status: "sent",
      requiresConfirmation: false,
      platform: "telegram",
      recipientId: decision.verifiedRecipientId,
      recipientDisplayName: decision.verifiedRecipientDisplayName,
      channelOrThreadName: decision.verifiedChannelOrThreadName,
      draftContent: decision.finalDraftContent,
      ...(sent?.message_id !== undefined
        ? { messageId: String(sent.message_id) }
        : {}),
      sentAt: new Date(this.now()).toISOString(),
      raw: sent,
    };
  }
}
