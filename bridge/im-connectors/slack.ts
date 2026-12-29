import { randomUUID } from "node:crypto";
import { createSafeHttpTransport } from "./httpTransport.ts";
import {
  defaultOutboundConfirmationGate,
  type OutboundConfirmationGate,
} from "./outboundGuard.ts";
import {
  ImConnectorError,
  type HttpTransport,
  type ImConversation,
  type ImHistoryResult,
  type ImMessage,
  type ImSearchResult,
  type OutboundDispatchResult,
  type OutboundDraftOnlyResult,
  type RecipientCandidate,
} from "./types.ts";

export const SLACK_API_BASE = "https://slack.com/api";

export interface SlackMcpServerConfig {
  serverId: "slack-mcp";
  packageName: "@modelcontextprotocol/server-slack";
  license: "MIT";
  transport: "stdio";
  command: string;
  args: string[];
  env: Record<string, string>;
  redactedEnv: Record<string, string>;
}

/**
 * Generates standard MIT Slack MCP server config compatible with UnApp MCP Host.
 */
export function buildSlackMcpServerConfig(opts: {
  botToken: string;
  teamId?: string;
  channelIds?: readonly string[];
  npxCommand?: string;
}): SlackMcpServerConfig {
  const botToken = opts.botToken.trim();
  if (!botToken) {
    throw new ImConnectorError(
      "not_configured",
      "Slack botToken is required to generate Slack MCP server config.",
      400,
    );
  }
  const env: Record<string, string> = {
    SLACK_BOT_TOKEN: botToken,
    ...(opts.teamId?.trim() ? { SLACK_TEAM_ID: opts.teamId.trim() } : {}),
    ...(opts.channelIds?.length
      ? { SLACK_CHANNEL_IDS: opts.channelIds.join(",") }
      : {}),
  };
  return {
    serverId: "slack-mcp",
    packageName: "@modelcontextprotocol/server-slack",
    license: "MIT",
    transport: "stdio",
    command: opts.npxCommand?.trim() || "npx",
    args: ["-y", "@modelcontextprotocol/server-slack"],
    env,
    redactedEnv: {
      ...env,
      SLACK_BOT_TOKEN: "***REDACTED***",
    },
  };
}

export interface SlackConnectorConfig {
  botToken?: string;
  userToken?: string;
  teamId?: string;
  apiBase?: string;
  transport?: HttpTransport;
  confirmationGate?: OutboundConfirmationGate;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

interface SlackApiEnvelope {
  ok?: boolean;
  error?: string;
  response_metadata?: { next_cursor?: string };
}

interface SlackRawChannel {
  id?: string;
  name?: string;
  is_channel?: boolean;
  is_group?: boolean;
  is_im?: boolean;
  is_mpim?: boolean;
  is_private?: boolean;
  is_archived?: boolean;
  num_members?: number;
  purpose?: { value?: string };
  topic?: { value?: string };
  user?: string;
}

interface SlackRawMessage {
  ts?: string;
  thread_ts?: string;
  reply_count?: number;
  user?: string;
  username?: string;
  bot_id?: string;
  text?: string;
  type?: string;
  permalink?: string;
  channel?: { id?: string; name?: string };
}

function slackTsToIso(ts: string | undefined): string {
  if (!ts) return "";
  const sec = Number(ts.split(".")[0]);
  if (!Number.isFinite(sec) || sec <= 0) return "";
  return new Date(sec * 1000).toISOString();
}

/**
 * Lightweight Slack Web API / Slack MCP compatible connector.
 * Supports listing channels/DMs, keyword search (native `search.messages` with
 * history scan fallback), channel history, Thread replies, local drafting, and
 * confirmation-gated message send/reply.
 */
export class SlackConnector {
  private readonly botToken: string;
  private readonly userToken: string;
  private readonly teamId: string;
  private readonly apiBase: string;
  private readonly transport: HttpTransport;
  private readonly gate: OutboundConfirmationGate;
  private readonly now: () => number;

  constructor(config: SlackConnectorConfig) {
    this.botToken = config.botToken?.trim() ?? "";
    this.userToken = config.userToken?.trim() ?? "";
    this.teamId = config.teamId?.trim() ?? "";
    this.apiBase = (config.apiBase?.trim() || SLACK_API_BASE).replace(/\/+$/, "");
    this.transport =
      config.transport ?? createSafeHttpTransport({ env: config.env });
    this.gate = config.confirmationGate ?? defaultOutboundConfirmationGate;
    this.now = config.now ?? (() => Date.now());
  }

  public getMcpServerConfig(channelIds?: readonly string[]): SlackMcpServerConfig {
    return buildSlackMcpServerConfig({
      botToken: this.botToken,
      ...(this.teamId ? { teamId: this.teamId } : {}),
      ...(channelIds ? { channelIds } : {}),
    });
  }

  private resolveToken(preferUserToken = false): string {
    if (preferUserToken && this.userToken) return this.userToken;
    const tok = this.botToken || this.userToken;
    if (!tok) {
      throw new ImConnectorError(
        "not_configured",
        "Slack connector requires botToken (xoxb-...) or userToken (xoxp-...).",
        400,
      );
    }
    return tok;
  }

  private async slackRequest<T extends SlackApiEnvelope>(
    methodName: string,
    opts: {
      httpMethod?: "GET" | "POST";
      query?: Record<string, string | number | boolean | undefined>;
      body?: Record<string, unknown>;
      preferUserToken?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const token = this.resolveToken(opts.preferUserToken);
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined && String(v).length > 0) qs.set(k, String(v));
    }
    const querySuffix = qs.toString() ? `?${qs.toString()}` : "";
    const res = await this.transport<T>({
      url: `${this.apiBase}/${methodName}${querySuffix}`,
      method: opts.httpMethod ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(opts.body ? { "Content-Type": "application/json; charset=utf-8" } : {}),
      },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
      signal: opts.signal,
    });
    const data = res.data ?? ({} as T);
    if (!res.ok || data.ok === false) {
      const code =
        data.error === "invalid_auth" || data.error === "token_revoked"
          ? "auth_failed"
          : "upstream_failed";
      throw new ImConnectorError(
        code,
        `Slack API "${methodName}" failed: ${data.error || `HTTP ${res.status}`}`,
        code === "auth_failed" ? 401 : 502,
        { slackError: data.error },
      );
    }
    return data;
  }

  public async listChannels(
    opts: {
      types?: string;
      limit?: number;
      cursor?: string;
      excludeArchived?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<{
    platform: "slack";
    items: ImConversation[];
    hasMore: boolean;
    nextCursor?: string;
  }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(opts.limit ?? 50)));
    const data = await this.slackRequest<
      SlackApiEnvelope & { channels?: SlackRawChannel[] }
    >("conversations.list", {
      query: {
        types: opts.types ?? "public_channel,private_channel,im,mpim",
        limit,
        exclude_archived: opts.excludeArchived ?? true,
        cursor: opts.cursor,
        ...(this.teamId ? { team_id: this.teamId } : {}),
      },
      signal: opts.signal,
    });

    const items: ImConversation[] = (data.channels ?? []).map((c) => {
      const chatType = c.is_im
        ? "dm"
        : c.is_mpim
          ? "group"
          : c.is_private
            ? "private_channel"
            : "channel";
      return {
        id: c.id ?? "",
        platform: "slack",
        name: c.name || (c.user ? `DM:${c.user}` : c.id || "channel"),
        chatType,
        description: c.purpose?.value || c.topic?.value || undefined,
        memberCount: c.num_members,
        isPrivate: Boolean(c.is_private || c.is_im || c.is_mpim),
        isArchived: Boolean(c.is_archived),
      };
    });

    const nextCursor = data.response_metadata?.next_cursor?.trim() || undefined;
    return {
      platform: "slack",
      items,
      hasMore: Boolean(nextCursor),
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  public async getChannelHistory(opts: {
    channelId: string;
    channelName?: string;
    limit?: number;
    oldest?: string;
    latest?: string;
    cursor?: string;
    signal?: AbortSignal;
  }): Promise<ImHistoryResult> {
    const channelId = opts.channelId.trim();
    if (!channelId) {
      throw new ImConnectorError("invalid_input", "channelId is required.", 400);
    }
    const limit = Math.max(1, Math.min(100, Math.trunc(opts.limit ?? 25)));
    const data = await this.slackRequest<
      SlackApiEnvelope & { messages?: SlackRawMessage[]; has_more?: boolean }
    >("conversations.history", {
      query: {
        channel: channelId,
        limit,
        oldest: opts.oldest,
        latest: opts.latest,
        cursor: opts.cursor,
      },
      signal: opts.signal,
    });

    const items = (data.messages ?? []).map((m) =>
      this.mapMessage(m, channelId, opts.channelName),
    );
    const nextCursor = data.response_metadata?.next_cursor?.trim() || undefined;
    return {
      platform: "slack",
      conversationId: channelId,
      ...(opts.channelName ? { conversationName: opts.channelName } : {}),
      items,
      hasMore: Boolean(data.has_more || nextCursor),
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  public async getThreadReplies(opts: {
    channelId: string;
    threadTs: string;
    channelName?: string;
    limit?: number;
    cursor?: string;
    signal?: AbortSignal;
  }): Promise<ImHistoryResult> {
    const channelId = opts.channelId.trim();
    const threadTs = opts.threadTs.trim();
    if (!channelId || !threadTs) {
      throw new ImConnectorError(
        "invalid_input",
        "Both channelId and threadTs are required to fetch thread context.",
        400,
      );
    }
    const limit = Math.max(1, Math.min(100, Math.trunc(opts.limit ?? 30)));
    const data = await this.slackRequest<
      SlackApiEnvelope & { messages?: SlackRawMessage[]; has_more?: boolean }
    >("conversations.replies", {
      query: {
        channel: channelId,
        ts: threadTs,
        limit,
        cursor: opts.cursor,
      },
      signal: opts.signal,
    });

    const items = (data.messages ?? []).map((m) =>
      this.mapMessage(m, channelId, opts.channelName),
    );
    const nextCursor = data.response_metadata?.next_cursor?.trim() || undefined;
    return {
      platform: "slack",
      conversationId: channelId,
      ...(opts.channelName ? { conversationName: opts.channelName } : {}),
      threadId: threadTs,
      items,
      hasMore: Boolean(data.has_more || nextCursor),
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  /**
   * Searches Slack messages by keyword.
   * Uses `search.messages` when `userToken` is configured (or supported), and automatically
   * falls back to scanning `channelId` / recent channels when bot-token search isn't permitted.
   */
  public async searchMessages(opts: {
    query: string;
    channelId?: string;
    limit?: number;
    sort?: "timestamp" | "score";
    signal?: AbortSignal;
  }): Promise<ImSearchResult> {
    const query = opts.query.trim();
    if (!query) {
      throw new ImConnectorError(
        "invalid_input",
        "Search query cannot be empty.",
        400,
      );
    }
    const limit = Math.max(1, Math.min(50, Math.trunc(opts.limit ?? 20)));

    if (this.userToken) {
      try {
        const searchQuery = opts.channelId?.trim()
          ? `in:${opts.channelId.trim()} ${query}`
          : query;
        const data = await this.slackRequest<
          SlackApiEnvelope & {
            messages?: { matches?: SlackRawMessage[]; total?: number };
          }
        >("search.messages", {
          preferUserToken: true,
          query: {
            query: searchQuery,
            count: limit,
            sort: opts.sort ?? "timestamp",
            sort_dir: "desc",
          },
          signal: opts.signal,
        });
        const items = (data.messages?.matches ?? []).map((m) =>
          this.mapMessage(
            m,
            m.channel?.id ?? opts.channelId ?? "",
            m.channel?.name,
          ),
        );
        return {
          platform: "slack",
          query,
          items,
          total: data.messages?.total ?? items.length,
          searchStrategy: "native_api",
        };
      } catch (err) {
        const slackErr =
          err instanceof ImConnectorError
            ? String(err.details?.slackError ?? "")
            : "";
        if (
          slackErr !== "not_allowed_token_type" &&
          slackErr !== "missing_scope"
        ) {
          throw err;
        }
      }
    }

    const targets: Array<{ id: string; name?: string }> = opts.channelId?.trim()
      ? [{ id: opts.channelId.trim() }]
      : (await this.listChannels({ limit: 10, signal: opts.signal })).items
          .slice(0, 5)
          .map((c) => ({ id: c.id, name: c.name }));

    const needle = query.toLowerCase();
    const matched: ImMessage[] = [];
    for (const ch of targets) {
      if (matched.length >= limit) break;
      const history = await this.getChannelHistory({
        channelId: ch.id,
        channelName: ch.name,
        limit: 40,
        signal: opts.signal,
      });
      for (const m of history.items) {
        if (m.text.toLowerCase().includes(needle)) {
          matched.push(m);
          if (matched.length >= limit) break;
        }
      }
    }

    return {
      platform: "slack",
      query,
      items: matched,
      total: matched.length,
      searchStrategy: "history_scan",
    };
  }

  public draftMessage(opts: {
    channelId: string;
    channelName?: string;
    recipientDisplayName?: string;
    threadTs?: string;
    text: string;
    candidateRecipients?: readonly RecipientCandidate[];
  }): OutboundDraftOnlyResult {
    const channelId = opts.channelId.trim();
    const channelOrThreadName = opts.threadTs?.trim()
      ? `${opts.channelName?.trim() || channelId} (thread ${opts.threadTs.trim()})`
      : opts.channelName?.trim() || channelId;
    const recipientDisplayName =
      opts.recipientDisplayName?.trim() || opts.channelName?.trim() || channelId;
    const preview = this.gate.createConfirmationReceipt({
      platform: "slack",
      action: opts.threadTs?.trim() ? "reply_message" : "send_message",
      recipientId: channelId,
      recipientDisplayName,
      channelOrThreadName,
      draftContent: opts.text,
      candidateRecipients: opts.candidateRecipients,
    });
    return {
      ok: true,
      status: "draft_created",
      requiresConfirmation: false,
      platform: "slack",
      draftId: `slack_draft_${randomUUID()}`,
      recipientId: preview.recipientId,
      recipientDisplayName: preview.recipientDisplayName,
      channelOrThreadName: preview.channelOrThreadName,
      draftContent: preview.draftContent,
      confirmationPreview: preview,
    };
  }

  /**
   * Outbound send/reply — ALWAYS gated by Recipient Guard + Terminal Confirmation Gate.
   */
  public async sendMessage(opts: {
    channelId: string;
    channelName?: string;
    recipientDisplayName?: string;
    text: string;
    threadTs?: string;
    replyBroadcast?: boolean;
    blocks?: unknown[];
    confirmed?: boolean;
    confirmationToken?: string;
    candidateRecipients?: readonly RecipientCandidate[];
    signal?: AbortSignal;
  }): Promise<OutboundDispatchResult> {
    const channelId = opts.channelId.trim();
    const threadTs = opts.threadTs?.trim();
    const action = threadTs ? "reply_message" : "send_message";
    const channelLabel = opts.channelName?.trim() || channelId;
    const channelOrThreadName = threadTs
      ? `${channelLabel} (thread ${threadTs})`
      : channelLabel;
    const recipientDisplayName =
      opts.recipientDisplayName?.trim() || channelLabel;

    const decision = this.gate.evaluate({
      platform: "slack",
      action,
      recipientId: channelId,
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

    const res = await this.slackRequest<
      SlackApiEnvelope & { ts?: string; channel?: string }
    >("chat.postMessage", {
      httpMethod: "POST",
      body: {
        channel: decision.verifiedRecipientId,
        text: decision.finalDraftContent,
        ...(threadTs ? { thread_ts: threadTs } : {}),
        ...(opts.replyBroadcast ? { reply_broadcast: true } : {}),
        ...(opts.blocks ? { blocks: opts.blocks } : {}),
      },
      signal: opts.signal,
    });

    return {
      ok: true,
      status: "sent",
      requiresConfirmation: false,
      platform: "slack",
      recipientId: decision.verifiedRecipientId,
      recipientDisplayName: decision.verifiedRecipientDisplayName,
      channelOrThreadName: decision.verifiedChannelOrThreadName,
      draftContent: decision.finalDraftContent,
      ...(res.ts ? { messageId: res.ts } : {}),
      ...(threadTs ? { threadId: threadTs } : {}),
      sentAt: new Date(this.now()).toISOString(),
      raw: res,
    };
  }

  private mapMessage(
    m: SlackRawMessage,
    channelId: string,
    channelName?: string,
  ): ImMessage {
    return {
      id: m.ts ?? "",
      platform: "slack",
      conversationId: channelId,
      ...(channelName ? { conversationName: channelName } : {}),
      ...(m.thread_ts ? { threadId: m.thread_ts } : {}),
      ...(typeof m.reply_count === "number"
        ? { replyCount: m.reply_count }
        : {}),
      senderId: m.user ?? m.bot_id ?? "unknown",
      senderName: m.username ?? m.user ?? m.bot_id ?? "member",
      text: (m.text ?? "").trim(),
      msgType: m.type ?? "message",
      createdAt: slackTsToIso(m.ts),
      ...(m.permalink ? { permalink: m.permalink } : {}),
    };
  }
}
