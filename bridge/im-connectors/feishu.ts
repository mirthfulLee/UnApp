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

export const FEISHU_OPENAPI_BASE = "https://open.feishu.cn";
export const LARK_OPENAPI_BASE = "https://open.larksuite.com";
export const LARK_MCP_NPM_PACKAGE = "@larksuiteoapi/lark-mcp";

export const DEFAULT_LARK_MCP_IM_TOOLS = [
  "im.v1.chat.list",
  "im.v1.chat.get",
  "im.v1.message.list",
  "im.v1.message.create",
  "im.v1.message.reply",
  "search.v2.message.create",
] as const;

export type FeishuDomain = "feishu" | "lark" | (string & {});
export type FeishuReceiveIdType =
  | "chat_id"
  | "open_id"
  | "user_id"
  | "union_id"
  | "email";

export interface FeishuPostParagraphElement {
  tag: "text" | "a" | "at";
  text?: string;
  href?: string;
  user_id?: string;
  user_name?: string;
}

export interface FeishuRichTextInput {
  title?: string;
  locale?: "zh_cn" | "en_us" | "ja_jp";
  paragraphs: FeishuPostParagraphElement[][];
}

export interface LarkMcpServerConfigOptions {
  appId: string;
  appSecret: string;
  domain?: FeishuDomain;
  mode?: "stdio" | "sse" | "streamable";
  tools?: readonly string[];
  enableOAuth?: boolean;
  userAccessToken?: string;
  port?: number;
  host?: string;
  npxCommand?: string;
}

export interface LarkMcpServerConfig {
  serverId: "lark-mcp";
  packageName: typeof LARK_MCP_NPM_PACKAGE;
  license: "MIT";
  repository: "https://github.com/larksuite/lark-openapi-mcp";
  transport: "stdio" | "sse" | "streamable";
  domain: string;
  command: string;
  args: string[];
  redactedArgs: string[];
  env: Record<string, string>;
  tools: string[];
  endpointUrl?: string;
}

export function resolveFeishuDomainBase(domain?: FeishuDomain): string {
  const raw = (domain ?? "feishu").trim();
  if (!raw || raw === "feishu") return FEISHU_OPENAPI_BASE;
  if (raw === "lark") return LARK_OPENAPI_BASE;
  return raw.replace(/\/+$/, "");
}

/**
 * Generates an official MIT `@larksuiteoapi/lark-mcp` (`larksuite/lark-openapi-mcp`)
 * MCP server configuration ready to mount in UnApp's MCP Host.
 */
export function buildLarkMcpServerConfig(
  opts: LarkMcpServerConfigOptions,
): LarkMcpServerConfig {
  const appId = opts.appId.trim();
  const appSecret = opts.appSecret.trim();
  if (!appId || !appSecret) {
    throw new ImConnectorError(
      "not_configured",
      "Both appId and appSecret are required to generate @larksuiteoapi/lark-mcp configuration.",
      400,
    );
  }
  const domain = resolveFeishuDomainBase(opts.domain);
  const transport = opts.mode ?? "stdio";
  const tools =
    opts.tools && opts.tools.length > 0
      ? [...opts.tools]
      : [...DEFAULT_LARK_MCP_IM_TOOLS];
  const command = opts.npxCommand?.trim() || "npx";

  const baseArgs = [
    "-y",
    LARK_MCP_NPM_PACKAGE,
    "mcp",
    "-a",
    appId,
    "-s",
    appSecret,
    "-d",
    domain,
    "-m",
    transport,
    "-t",
    tools.join(","),
  ];
  const redactedArgs = [
    "-y",
    LARK_MCP_NPM_PACKAGE,
    "mcp",
    "-a",
    appId,
    "-s",
    "***REDACTED***",
    "-d",
    domain,
    "-m",
    transport,
    "-t",
    tools.join(","),
  ];

  if (opts.enableOAuth) {
    baseArgs.push("--oauth");
    redactedArgs.push("--oauth");
  }
  if (opts.userAccessToken?.trim()) {
    baseArgs.push("-u", opts.userAccessToken.trim());
    redactedArgs.push("-u", "***REDACTED***");
  }

  let endpointUrl: string | undefined;
  if (transport !== "stdio") {
    const host = opts.host?.trim() || "127.0.0.1";
    const port = opts.port ?? 3000;
    baseArgs.push("--host", host, "-p", String(port));
    redactedArgs.push("--host", host, "-p", String(port));
    endpointUrl = `http://${host}:${port}/${transport === "sse" ? "sse" : "mcp"}`;
  }

  return {
    serverId: "lark-mcp",
    packageName: LARK_MCP_NPM_PACKAGE,
    license: "MIT",
    repository: "https://github.com/larksuite/lark-openapi-mcp",
    transport,
    domain,
    command,
    args: baseArgs,
    redactedArgs,
    env: {
      APP_ID: appId,
      APP_SECRET: appSecret,
      LARK_DOMAIN: domain,
    },
    tools,
    ...(endpointUrl ? { endpointUrl } : {}),
  };
}

/**
 * Parses Feishu message JSON payloads (`text`, `post`, `interactive`, `file`, `image`, etc.)
 * into clean human-readable text.
 */
export function parseFeishuMessageContent(
  msgType: string | undefined,
  rawContent: string | undefined,
): string {
  const raw = (rawContent ?? "").trim();
  if (!raw) return "";
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return raw;
  }

  const type = (msgType ?? "text").toLowerCase();
  if (type === "text" && typeof parsed.text === "string") {
    return parsed.text.trim();
  }

  if (type === "post") {
    const postRoot =
      (parsed.post as Record<string, unknown> | undefined) ?? parsed;
    const localeBody =
      (postRoot.zh_cn as Record<string, unknown> | undefined) ??
      (postRoot.en_us as Record<string, unknown> | undefined) ??
      (postRoot.ja_jp as Record<string, unknown> | undefined) ??
      postRoot;
    const title =
      typeof localeBody.title === "string" ? localeBody.title.trim() : "";
    const contentRows = Array.isArray(localeBody.content)
      ? localeBody.content
      : [];
    const lines: string[] = [];
    for (const row of contentRows) {
      if (!Array.isArray(row)) continue;
      const parts: string[] = [];
      for (const node of row) {
        if (!node || typeof node !== "object") continue;
        const item = node as Record<string, unknown>;
        if (item.tag === "text" && typeof item.text === "string") {
          parts.push(item.text);
        } else if (item.tag === "a" && typeof item.text === "string") {
          const href = typeof item.href === "string" ? ` (${item.href})` : "";
          parts.push(`${item.text}${href}`);
        } else if (item.tag === "at") {
          const name =
            typeof item.user_name === "string"
              ? item.user_name
              : typeof item.user_id === "string"
                ? item.user_id
                : "user";
          parts.push(`@${name}`);
        }
      }
      const line = parts.join("").trim();
      if (line) lines.push(line);
    }
    return [title, ...lines].filter(Boolean).join("\n");
  }

  if (type === "interactive") {
    const header = parsed.header as
      | { title?: { content?: string } }
      | undefined;
    const title = header?.title?.content?.trim() ?? "";
    const elements = Array.isArray(parsed.elements) ? parsed.elements : [];
    const snippets: string[] = [];
    for (const el of elements) {
      if (!el || typeof el !== "object") continue;
      const obj = el as Record<string, unknown>;
      const textObj = obj.text as { content?: string } | undefined;
      if (typeof textObj?.content === "string" && textObj.content.trim()) {
        snippets.push(textObj.content.trim());
      } else if (typeof obj.content === "string" && obj.content.trim()) {
        snippets.push(obj.content.trim());
      }
    }
    const merged = [title, ...snippets].filter(Boolean).join("\n");
    return merged || "[Interactive Card]";
  }

  if (type === "file") {
    const name =
      typeof parsed.file_name === "string" ? parsed.file_name : "attachment";
    return `[File: ${name}]`;
  }
  if (type === "image") {
    return "[Image]";
  }
  if (typeof parsed.text === "string") return parsed.text.trim();
  return raw.slice(0, 600);
}

export function buildFeishuPostPayload(
  richText: FeishuRichTextInput,
): { msg_type: "post"; content: string } {
  const locale = richText.locale ?? "zh_cn";
  const body = {
    [locale]: {
      title: richText.title ?? "",
      content: richText.paragraphs,
    },
  };
  return {
    msg_type: "post",
    content: JSON.stringify(body),
  };
}

export interface FeishuClientConfig {
  appId?: string;
  appSecret?: string;
  userAccessToken?: string;
  domain?: FeishuDomain;
  transport?: HttpTransport;
  confirmationGate?: OutboundConfirmationGate;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

interface FeishuApiEnvelope<T> {
  code?: number;
  msg?: string;
  data?: T;
  tenant_access_token?: string;
  expire?: number;
}

interface FeishuRawChat {
  chat_id?: string;
  name?: string;
  description?: string;
  chat_mode?: string;
  chat_type?: string;
  avatar?: string;
  user_count?: string | number;
}

interface FeishuRawMessage {
  message_id?: string;
  chat_id?: string;
  thread_id?: string;
  msg_type?: string;
  create_time?: string;
  sender?: {
    id?: string;
    sender_type?: string;
    tenant_key?: string;
  };
  body?: {
    content?: string;
  };
}

function feishuTimestampToIso(raw: string | undefined): string {
  if (!raw) return "";
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return "";
  const ms = num > 1_000_000_000_000 ? num : num * 1000;
  return new Date(ms).toISOString();
}

/**
 * Lightweight zero-heavy-dependency pure-TypeScript Feishu / Lark OpenAPI client.
 * Supports `appId` + `appSecret` (auto-caching `tenant_access_token`) or direct `user_access_token`.
 * All outbound send/reply operations strictly enforce `OutboundConfirmationGate`.
 */
export class FeishuOpenApiClient {
  private readonly appId: string;
  private readonly appSecret: string;
  private readonly userAccessToken: string;
  private readonly baseUrl: string;
  private readonly transport: HttpTransport;
  private readonly gate: OutboundConfirmationGate;
  private readonly now: () => number;

  private cachedTenantToken: { token: string; expiresAtMs: number } | null = null;

  constructor(config: FeishuClientConfig) {
    this.appId = config.appId?.trim() ?? "";
    this.appSecret = config.appSecret?.trim() ?? "";
    this.userAccessToken = config.userAccessToken?.trim() ?? "";
    this.baseUrl = resolveFeishuDomainBase(config.domain);
    this.transport =
      config.transport ?? createSafeHttpTransport({ env: config.env });
    this.gate = config.confirmationGate ?? defaultOutboundConfirmationGate;
    this.now = config.now ?? (() => Date.now());
  }

  public getMcpServerConfig(
    overrides?: Partial<LarkMcpServerConfigOptions>,
  ): LarkMcpServerConfig {
    return buildLarkMcpServerConfig({
      appId: overrides?.appId ?? this.appId,
      appSecret: overrides?.appSecret ?? this.appSecret,
      domain: overrides?.domain ?? this.baseUrl,
      userAccessToken: overrides?.userAccessToken ?? (this.userAccessToken || undefined),
      ...overrides,
    });
  }

  public async resolveAccessToken(
    opts: { preferUserToken?: boolean; signal?: AbortSignal } = {},
  ): Promise<{ token: string; tokenType: "user" | "tenant" }> {
    const preferUser = opts.preferUserToken ?? true;
    if (preferUser && this.userAccessToken) {
      return { token: this.userAccessToken, tokenType: "user" };
    }
    if (
      this.cachedTenantToken &&
      this.cachedTenantToken.expiresAtMs > this.now() + 60_000
    ) {
      return { token: this.cachedTenantToken.token, tokenType: "tenant" };
    }
    if (!this.appId || !this.appSecret) {
      if (this.userAccessToken) {
        return { token: this.userAccessToken, tokenType: "user" };
      }
      throw new ImConnectorError(
        "not_configured",
        "Feishu connector requires either userAccessToken or appId + appSecret.",
        400,
      );
    }

    const res = await this.transport<FeishuApiEnvelope<unknown>>({
      url: `${this.baseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app_id: this.appId,
        app_secret: this.appSecret,
      }),
      signal: opts.signal,
    });

    const body = res.data ?? {};
    if (!res.ok || (body.code !== undefined && body.code !== 0) || !body.tenant_access_token) {
      throw new ImConnectorError(
        "auth_failed",
        `Failed to obtain Feishu tenant_access_token: ${body.msg || `HTTP ${res.status}`}`,
        401,
      );
    }
    const expireSec = typeof body.expire === "number" ? body.expire : 7200;
    this.cachedTenantToken = {
      token: body.tenant_access_token,
      expiresAtMs: this.now() + expireSec * 1000,
    };
    return { token: body.tenant_access_token, tokenType: "tenant" };
  }

  private async apiRequest<T>(
    path: string,
    opts: {
      method?: "GET" | "POST";
      body?: Record<string, unknown>;
      preferUserToken?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const { token } = await this.resolveAccessToken({
      preferUserToken: opts.preferUserToken,
      signal: opts.signal,
    });
    const res = await this.transport<FeishuApiEnvelope<T>>({
      url: `${this.baseUrl}${path}`,
      method: opts.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
      signal: opts.signal,
    });
    const env = res.data ?? {};
    if (!res.ok || (env.code !== undefined && env.code !== 0)) {
      throw new ImConnectorError(
        "upstream_failed",
        `Feishu API error (${env.code ?? res.status}): ${env.msg || "request failed"}`,
        res.status >= 400 && res.status < 500 ? res.status : 502,
        { code: env.code },
      );
    }
    return (env.data ?? {}) as T;
  }

  /**
   * Read-only: lists accessible chats / groups.
   */
  public async listConversations(
    opts: { pageSize?: number; pageToken?: string; signal?: AbortSignal } = {},
  ): Promise<{
    platform: "feishu";
    items: ImConversation[];
    hasMore: boolean;
    nextPageToken?: string;
  }> {
    const pageSize = Math.max(1, Math.min(100, Math.trunc(opts.pageSize ?? 20)));
    const qs = new URLSearchParams({ page_size: String(pageSize) });
    if (opts.pageToken?.trim()) qs.set("page_token", opts.pageToken.trim());

    const data = await this.apiRequest<{
      items?: FeishuRawChat[];
      has_more?: boolean;
      page_token?: string;
    }>(`/open-apis/im/v1/chats?${qs.toString()}`, { signal: opts.signal });

    const items: ImConversation[] = (data.items ?? []).map((c) => {
      const chatMode = (c.chat_mode ?? c.chat_type ?? "").toLowerCase();
      return {
        id: c.chat_id ?? "",
        platform: "feishu",
        name: (c.name ?? "").trim() || c.chat_id || "Untitled Chat",
        chatType:
          chatMode === "p2p" || chatMode === "private"
            ? "dm"
            : chatMode === "group"
              ? "group"
              : "unknown",
        ...(c.description ? { description: c.description } : {}),
        ...(c.avatar ? { avatarUrl: c.avatar } : {}),
        ...(c.user_count !== undefined
          ? { memberCount: Number(c.user_count) || undefined }
          : {}),
      };
    });

    return {
      platform: "feishu",
      items,
      hasMore: Boolean(data.has_more),
      ...(data.page_token ? { nextPageToken: data.page_token } : {}),
    };
  }

  /**
   * Read-only: fetches message history for a Feishu conversation (`chat_id`).
   */
  public async getConversationHistory(opts: {
    chatId: string;
    conversationName?: string;
    pageSize?: number;
    pageToken?: string;
    startTime?: string;
    endTime?: string;
    sortType?: "ByCreateTimeAsc" | "ByCreateTimeDesc";
    signal?: AbortSignal;
  }): Promise<ImHistoryResult> {
    const chatId = opts.chatId.trim();
    if (!chatId) {
      throw new ImConnectorError("invalid_input", "chatId is required.", 400);
    }
    const pageSize = Math.max(1, Math.min(50, Math.trunc(opts.pageSize ?? 20)));
    const qs = new URLSearchParams({
      container_id_type: "chat",
      container_id: chatId,
      page_size: String(pageSize),
      sort_type: opts.sortType ?? "ByCreateTimeDesc",
    });
    if (opts.pageToken?.trim()) qs.set("page_token", opts.pageToken.trim());
    if (opts.startTime?.trim()) qs.set("start_time", opts.startTime.trim());
    if (opts.endTime?.trim()) qs.set("end_time", opts.endTime.trim());

    const data = await this.apiRequest<{
      items?: FeishuRawMessage[];
      has_more?: boolean;
      page_token?: string;
    }>(`/open-apis/im/v1/messages?${qs.toString()}`, { signal: opts.signal });

    const items: ImMessage[] = (data.items ?? []).map((m) => ({
      id: m.message_id ?? "",
      platform: "feishu",
      conversationId: m.chat_id ?? chatId,
      ...(opts.conversationName ? { conversationName: opts.conversationName } : {}),
      ...(m.thread_id ? { threadId: m.thread_id } : {}),
      senderId: m.sender?.id ?? "unknown",
      senderName: m.sender?.id ?? m.sender?.sender_type ?? "member",
      text: parseFeishuMessageContent(m.msg_type, m.body?.content),
      msgType: m.msg_type ?? "text",
      createdAt: feishuTimestampToIso(m.create_time),
    }));

    return {
      platform: "feishu",
      conversationId: chatId,
      ...(opts.conversationName ? { conversationName: opts.conversationName } : {}),
      items,
      hasMore: Boolean(data.has_more),
      ...(data.page_token ? { nextCursor: data.page_token } : {}),
    };
  }

  /**
   * Read-only: searches messages by keyword.
   * Uses native Feishu `/open-apis/search/v2/message` when `userAccessToken` is available,
   * and falls back cleanly to scanning target `chatId` or recent chats' history.
   */
  public async searchMessages(opts: {
    query: string;
    chatId?: string;
    chatIds?: readonly string[];
    limit?: number;
    useSearchApi?: boolean;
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
    const targetChats = [
      ...(opts.chatId?.trim() ? [opts.chatId.trim()] : []),
      ...(opts.chatIds ?? []).map((c) => c.trim()).filter(Boolean),
    ];

    if (this.userAccessToken && opts.useSearchApi !== false) {
      try {
        const searchData = await this.apiRequest<{
          items?: string[];
          has_more?: boolean;
          page_token?: string;
        }>(`/open-apis/search/v2/message?page_size=${limit}`, {
          method: "POST",
          preferUserToken: true,
          body: {
            query,
            ...(targetChats.length > 0 ? { chat_ids: targetChats } : {}),
          },
          signal: opts.signal,
        });
        const ids = (searchData.items ?? []).slice(0, limit);
        const items: ImMessage[] = [];
        for (const msgId of ids) {
          const detail = await this.apiRequest<{ items?: FeishuRawMessage[] }>(
            `/open-apis/im/v1/messages/${encodeURIComponent(msgId)}`,
            { preferUserToken: true, signal: opts.signal },
          );
          const m = detail.items?.[0];
          if (!m) continue;
          items.push({
            id: m.message_id ?? msgId,
            platform: "feishu",
            conversationId: m.chat_id ?? targetChats[0] ?? "",
            ...(m.thread_id ? { threadId: m.thread_id } : {}),
            senderId: m.sender?.id ?? "unknown",
            senderName: m.sender?.id ?? "member",
            text: parseFeishuMessageContent(m.msg_type, m.body?.content),
            msgType: m.msg_type ?? "text",
            createdAt: feishuTimestampToIso(m.create_time),
          });
        }
        return {
          platform: "feishu",
          query,
          items,
          total: items.length,
          searchStrategy: "native_api",
          hasMore: Boolean(searchData.has_more),
          ...(searchData.page_token
            ? { nextPageToken: searchData.page_token }
            : {}),
        };
      } catch {
        // Gracefully fall back to history scan when search API scope isn't enabled
      }
    }

    const chatsToScan: Array<{ id: string; name?: string }> =
      targetChats.length > 0
        ? targetChats.map((id) => ({ id }))
        : (await this.listConversations({ pageSize: 10, signal: opts.signal })).items
            .slice(0, 5)
            .map((c) => ({ id: c.id, name: c.name }));

    const queryLower = query.toLowerCase();
    const matched: ImMessage[] = [];
    for (const chat of chatsToScan) {
      if (matched.length >= limit) break;
      const history = await this.getConversationHistory({
        chatId: chat.id,
        conversationName: chat.name,
        pageSize: 30,
        signal: opts.signal,
      });
      for (const msg of history.items) {
        if (msg.text.toLowerCase().includes(queryLower)) {
          matched.push(msg);
          if (matched.length >= limit) break;
        }
      }
    }

    return {
      platform: "feishu",
      query,
      items: matched,
      total: matched.length,
      searchStrategy: "history_scan",
    };
  }

  /**
   * Local-only draft creation (NO network side effect, exempt from send confirmation).
   */
  public draftMessage(opts: {
    recipientId: string;
    recipientDisplayName?: string;
    receiveIdType?: FeishuReceiveIdType;
    channelOrThreadName?: string;
    text?: string;
    title?: string;
    richText?: FeishuRichTextInput;
    candidateRecipients?: readonly RecipientCandidate[];
  }): OutboundDraftOnlyResult {
    const draftContent = this.resolveDraftPreviewText(opts);
    const recipientId = opts.recipientId.trim();
    const recipientDisplayName =
      opts.recipientDisplayName?.trim() || recipientId;
    const channelOrThreadName =
      opts.channelOrThreadName?.trim() || recipientDisplayName;
    const preview = this.gate.createConfirmationReceipt({
      platform: "feishu",
      action: "send_message",
      recipientId,
      recipientDisplayName,
      channelOrThreadName,
      draftContent,
      ...(opts.title ? { subject: opts.title } : {}),
      ...(opts.richText ? { richText: opts.richText } : {}),
      candidateRecipients: opts.candidateRecipients,
    });
    return {
      ok: true,
      status: "draft_created",
      requiresConfirmation: false,
      platform: "feishu",
      draftId: `feishu_draft_${randomUUID()}`,
      recipientId: preview.recipientId,
      recipientDisplayName: preview.recipientDisplayName,
      channelOrThreadName: preview.channelOrThreadName,
      draftContent: preview.draftContent,
      ...(opts.title ? { subject: opts.title } : {}),
      ...(opts.richText ? { richText: opts.richText } : {}),
      confirmationPreview: preview,
    };
  }

  private resolveDraftPreviewText(opts: {
    text?: string;
    title?: string;
    richText?: FeishuRichTextInput;
  }): string {
    if (opts.richText) {
      const payload = buildFeishuPostPayload(opts.richText);
      return parseFeishuMessageContent("post", payload.content);
    }
    const text = (opts.text ?? "").trim();
    if (opts.title?.trim() && text) {
      return `${opts.title.trim()}\n${text}`;
    }
    return text;
  }

  /**
   * Outbound send/reply — ALWAYS gated by Recipient Guard + Terminal Confirmation Gate.
   * Without `confirmed: true` or valid `confirmationToken`, NEVER performs any HTTP request.
   */
  public async sendMessage(opts: {
    recipientId: string;
    recipientDisplayName?: string;
    receiveIdType?: FeishuReceiveIdType;
    channelOrThreadName?: string;
    text?: string;
    title?: string;
    richText?: FeishuRichTextInput;
    replyToMessageId?: string;
    confirmed?: boolean;
    confirmationToken?: string;
    candidateRecipients?: readonly RecipientCandidate[];
    signal?: AbortSignal;
  }): Promise<OutboundDispatchResult> {
    const draftContent = this.resolveDraftPreviewText(opts);
    const action = opts.replyToMessageId?.trim()
      ? "reply_message"
      : "send_message";

    const gateDecision = this.gate.evaluate({
      platform: "feishu",
      action,
      recipientId: opts.recipientId,
      recipientDisplayName: opts.recipientDisplayName || opts.recipientId,
      channelOrThreadName:
        opts.channelOrThreadName || opts.recipientDisplayName || opts.recipientId,
      draftContent,
      ...(opts.title ? { subject: opts.title } : {}),
      ...(opts.richText ? { richText: opts.richText } : {}),
      confirmed: opts.confirmed,
      confirmationToken: opts.confirmationToken,
      candidateRecipients: opts.candidateRecipients,
    });

    if (!gateDecision.allowed) {
      return gateDecision.receipt;
    }

    const receiveIdType: FeishuReceiveIdType =
      opts.receiveIdType ??
      (gateDecision.verifiedRecipientId.startsWith("oc_")
        ? "chat_id"
        : gateDecision.verifiedRecipientId.startsWith("ou_")
          ? "open_id"
          : gateDecision.verifiedRecipientId.includes("@")
            ? "email"
            : "chat_id");

    const messagePayload = opts.richText
      ? buildFeishuPostPayload(opts.richText)
      : opts.title?.trim()
        ? buildFeishuPostPayload({
            title: gateDecision.finalSubject ?? opts.title.trim(),
            paragraphs: [
              [{ tag: "text", text: gateDecision.finalDraftContent }],
            ],
          })
        : {
            msg_type: "text" as const,
            content: JSON.stringify({ text: gateDecision.finalDraftContent }),
          };

    const replyId = opts.replyToMessageId?.trim();
    const response = replyId
      ? await this.apiRequest<{ message_id?: string; thread_id?: string }>(
          `/open-apis/im/v1/messages/${encodeURIComponent(replyId)}/reply`,
          {
            method: "POST",
            body: messagePayload,
            signal: opts.signal,
          },
        )
      : await this.apiRequest<{ message_id?: string; thread_id?: string }>(
          `/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(receiveIdType)}`,
          {
            method: "POST",
            body: {
              receive_id: gateDecision.verifiedRecipientId,
              ...messagePayload,
            },
            signal: opts.signal,
          },
        );

    return {
      ok: true,
      status: "sent",
      requiresConfirmation: false,
      platform: "feishu",
      recipientId: gateDecision.verifiedRecipientId,
      recipientDisplayName: gateDecision.verifiedRecipientDisplayName,
      channelOrThreadName: gateDecision.verifiedChannelOrThreadName,
      draftContent: gateDecision.finalDraftContent,
      ...(response.message_id ? { messageId: response.message_id } : {}),
      ...(response.thread_id ? { threadId: response.thread_id } : {}),
      sentAt: new Date(this.now()).toISOString(),
      raw: response,
    };
  }
}

export interface McpToolCaller {
  callTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  listTools?: () => Promise<Array<{ name: string; description?: string }>>;
}

/**
 * Runtime adapter for mounting the official MIT `@larksuiteoapi/lark-mcp` server
 * behind UnApp's unified IM interface and mandatory OutboundConfirmationGate.
 */
export class LarkMcpRuntimeAdapter {
  private readonly caller: McpToolCaller;
  private readonly gate: OutboundConfirmationGate;

  constructor(
    caller: McpToolCaller,
    opts: { confirmationGate?: OutboundConfirmationGate } = {},
  ) {
    this.caller = caller;
    this.gate = opts.confirmationGate ?? defaultOutboundConfirmationGate;
  }

  public async listConversations(
    args: { pageSize?: number; pageToken?: string } = {},
  ): Promise<Record<string, unknown>> {
    return await this.caller.callTool("im.v1.chat.list", {
      params: {
        page_size: args.pageSize ?? 20,
        ...(args.pageToken ? { page_token: args.pageToken } : {}),
      },
    });
  }

  public async getConversationHistory(args: {
    chatId: string;
    pageSize?: number;
    pageToken?: string;
  }): Promise<Record<string, unknown>> {
    return await this.caller.callTool("im.v1.message.list", {
      params: {
        container_id_type: "chat",
        container_id: args.chatId.trim(),
        page_size: args.pageSize ?? 20,
        ...(args.pageToken ? { page_token: args.pageToken } : {}),
      },
    });
  }

  public async sendMessage(args: {
    recipientId: string;
    recipientDisplayName?: string;
    receiveIdType?: FeishuReceiveIdType;
    channelOrThreadName?: string;
    text: string;
    confirmed?: boolean;
    confirmationToken?: string;
  }): Promise<OutboundDispatchResult> {
    const decision = this.gate.evaluate({
      platform: "feishu",
      action: "lark_mcp_send_message",
      recipientId: args.recipientId,
      recipientDisplayName: args.recipientDisplayName || args.recipientId,
      channelOrThreadName:
        args.channelOrThreadName || args.recipientDisplayName || args.recipientId,
      draftContent: args.text,
      confirmed: args.confirmed,
      confirmationToken: args.confirmationToken,
    });
    if (!decision.allowed) return decision.receipt;

    const raw = await this.caller.callTool("im.v1.message.create", {
      params: {
        receive_id_type: args.receiveIdType ?? "chat_id",
      },
      data: {
        receive_id: decision.verifiedRecipientId,
        msg_type: "text",
        content: JSON.stringify({ text: decision.finalDraftContent }),
      },
    });
    const messageId =
      typeof raw.message_id === "string"
        ? raw.message_id
        : typeof (raw.data as Record<string, unknown> | undefined)?.message_id ===
            "string"
          ? String((raw.data as Record<string, unknown>).message_id)
          : undefined;

    return {
      ok: true,
      status: "sent",
      requiresConfirmation: false,
      platform: "feishu",
      recipientId: decision.verifiedRecipientId,
      recipientDisplayName: decision.verifiedRecipientDisplayName,
      channelOrThreadName: decision.verifiedChannelOrThreadName,
      draftContent: decision.finalDraftContent,
      ...(messageId ? { messageId } : {}),
      sentAt: new Date().toISOString(),
      raw,
    };
  }
}
