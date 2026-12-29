import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import type {
  PluginAuthMode,
  PluginConfigFieldSpec,
  PluginMethodSpec,
  PluginRegion,
  ServicePluginCategoryId,
} from "../../src/servicePluginTypes.ts";
import type {
  ActionClassificationRequest,
  ActionPolicyVerdict,
  ExecutionPolicySettings,
} from "../executionPolicy.ts";
import {
  FeishuOpenApiClient,
  type FeishuClientConfig,
  type FeishuReceiveIdType,
  type FeishuRichTextInput,
} from "./feishu.ts";
import {
  defaultOutboundConfirmationGate,
  type OutboundConfirmationGate,
} from "./outboundGuard.ts";
import { SlackConnector, type SlackConnectorConfig } from "./slack.ts";
import { TelegramConnector, type TelegramConnectorConfig } from "./telegram.ts";
import { ImConnectorError, type RecipientCandidate } from "./types.ts";

export interface ConnectorPluginDescriptor {
  readonly id: string;
  readonly name: string;
  readonly nameZh: string;
  readonly description: string;
  readonly descriptionZh: string;
  readonly category: ServicePluginCategoryId;
  readonly region: PluginRegion;
  readonly authMode: PluginAuthMode;
  readonly defaultEnabled: boolean;
  readonly brandDomain: string;
  readonly iconKey: string;
  readonly mcpPackage?: string;
  readonly license: "MIT";
  readonly methods: readonly PluginMethodSpec[];
  readonly configFields: readonly PluginConfigFieldSpec[];
  readonly keywords: readonly string[];
}

const M_READ = (
  name: string,
  label: string,
  labelZh: string,
  description: string,
  argKeys: readonly string[],
): PluginMethodSpec => ({
  name,
  label,
  labelZh,
  mode: "read",
  description,
  argKeys,
});

const M_WRITE = (
  name: string,
  label: string,
  labelZh: string,
  description: string,
  argKeys: readonly string[],
): PluginMethodSpec => ({
  name,
  label,
  labelZh,
  mode: "write",
  description,
  argKeys,
});

/**
 * Service Market plugin descriptors exported for drop-in mounting into UnApp's Service Store.
 */
export const IM_CONNECTOR_PLUGINS: readonly ConnectorPluginDescriptor[] = [
  {
    id: "feishu-lark-connector",
    name: "Feishu / Lark IM",
    nameZh: "飞书 / Lark 办公消息",
    description:
      "Dual-mode Feishu/Lark connector supporting official @larksuiteoapi/lark-mcp and lightweight OpenAPI chat history, search, drafts, and confirmation-gated messaging.",
    descriptionZh:
      "支持飞书官方 lark-mcp 与轻量 OpenAPI 双模式：查会话群聊、检索消息与历史记录、拟定草稿，以及经收件人核验与终局确认后发送文本/富文本消息",
    category: "collaboration",
    region: "cn",
    authMode: "credentials",
    defaultEnabled: false,
    brandDomain: "feishu.cn",
    iconKey: "send",
    mcpPackage: "@larksuiteoapi/lark-mcp",
    license: "MIT",
    methods: [
      M_READ("list_conversations", "List Chats", "群聊与会话列表", "List accessible Feishu/Lark chats", ["pageSize", "pageToken"]),
      M_READ("get_history", "Read History", "会话历史消息", "Read recent messages in a Feishu chat", ["chatId", "pageSize", "pageToken"]),
      M_READ("search_messages", "Search Messages", "关键词搜消息", "Search Feishu messages by keyword", ["query", "chatId", "limit"]),
      M_READ("draft_message", "Draft Message", "拟定消息草稿", "Prepare local Feishu message draft without sending", ["recipientId", "recipientDisplayName", "text", "title"]),
      M_READ("mcp_config", "Generate Lark MCP Config", "生成官方 MCP 配置", "Generate @larksuiteoapi/lark-mcp server configuration", ["mode", "enableOAuth"]),
      M_WRITE("send_message", "Send Message", "发送飞书消息", "Send text or rich-text message (requires recipient guard + confirmation)", ["recipientId", "recipientDisplayName", "channelOrThreadName", "text", "title", "richText", "replyToMessageId", "confirmed", "confirmationToken"]),
    ],
    configFields: [
      {
        key: "domain",
        label: "Service Region",
        labelZh: "服务区域",
        type: "select",
        options: [
          { value: "feishu", label: "飞书中国版 (open.feishu.cn)" },
          { value: "lark", label: "Lark 国际版 (open.larksuite.com)" },
        ],
        defaultValue: "feishu",
      },
      {
        key: "appId",
        label: "App ID",
        labelZh: "应用 App ID",
        type: "text",
        placeholder: "cli_a1b2c3d4e5...",
      },
      {
        key: "appSecret",
        label: "App Secret",
        labelZh: "应用 App Secret",
        type: "secret",
      },
      {
        key: "userAccessToken",
        label: "User Access Token (optional)",
        labelZh: "用户访问令牌（可选，支持原生消息搜索）",
        type: "secret",
      },
    ],
    keywords: [
      "feishu",
      "lark",
      "lark-mcp",
      "飞书",
      "群聊",
      "查消息",
      "发消息",
      "办公IM",
    ],
  },
  {
    id: "slack-connector",
    name: "Slack Workspace",
    nameZh: "Slack 团队协作",
    description:
      "Lightweight Slack Web API & MCP-compatible connector for channel listing, keyword search, Thread context, local drafts, and confirmation-gated messaging.",
    descriptionZh:
      "轻量 Slack Web API 连接器：列出频道与私信、按关键词搜索历史消息、拉取 Thread 上下文，以及经收件人确认后发送/回复消息",
    category: "collaboration",
    region: "intl",
    authMode: "credentials",
    defaultEnabled: false,
    brandDomain: "slack.com",
    iconKey: "message-circle",
    mcpPackage: "@modelcontextprotocol/server-slack",
    license: "MIT",
    methods: [
      M_READ("list_channels", "List Channels", "频道与会话列表", "List Slack channels and DMs", ["types", "limit", "cursor"]),
      M_READ("search_messages", "Search Messages", "搜索历史消息", "Search Slack messages by keyword", ["query", "channelId", "limit"]),
      M_READ("get_history", "Channel History", "频道历史消息", "Read recent channel messages", ["channelId", "limit", "cursor"]),
      M_READ("get_thread", "Thread Replies", "拉取 Thread 上下文", "Read replies in a Slack thread", ["channelId", "threadTs", "limit"]),
      M_READ("draft_message", "Draft Message", "拟定消息草稿", "Prepare local Slack message draft without sending", ["channelId", "channelName", "threadTs", "text"]),
      M_WRITE("send_message", "Send / Reply Message", "发送或回复消息", "Send or reply in Slack (requires recipient guard + confirmation)", ["channelId", "channelName", "threadTs", "text", "confirmed", "confirmationToken"]),
    ],
    configFields: [
      {
        key: "botToken",
        label: "Slack Bot Token",
        labelZh: "Slack Bot Token",
        type: "secret",
        required: true,
        placeholder: "xoxb-...",
      },
      {
        key: "userToken",
        label: "Slack User Token (optional, for search.messages)",
        labelZh: "Slack User Token（可选，用于全工作区搜索）",
        type: "secret",
        placeholder: "xoxp-...",
      },
      {
        key: "teamId",
        label: "Workspace Team ID (optional)",
        labelZh: "Team ID（可选）",
        type: "text",
        placeholder: "T01234567",
      },
    ],
    keywords: [
      "slack",
      "channel",
      "thread",
      "频道",
      "工作区",
      "搜索消息",
      "回复",
    ],
  },
  {
    id: "telegram-connector",
    name: "Telegram Bot",
    nameZh: "Telegram 机器人消息",
    description:
      "Lightweight Telegram Bot API connector with local authorized chat message index, keyword search, verified chatId guard, and confirmation-gated messaging.",
    descriptionZh:
      "轻量 Telegram Bot API 连接器：同步近期更新至本地授权会话索引、按会话/关键词检索，以及向已验证 chatId 经终局确认后发送消息",
    category: "collaboration",
    region: "intl",
    authMode: "credentials",
    defaultEnabled: false,
    brandDomain: "telegram.org",
    iconKey: "send",
    license: "MIT",
    methods: [
      M_READ("sync_updates", "Sync Recent Updates", "同步近期消息", "Pull getUpdates into local authorized message index", ["offset", "limit"]),
      M_READ("list_conversations", "List Authorized Chats", "已索引会话列表", "List indexed/authorized Telegram chats", ["authorizedOnly"]),
      M_READ("search_messages", "Search Messages", "检索本地消息索引", "Search indexed Telegram messages by chat or keyword", ["query", "chatId", "limit", "syncFirst"]),
      M_READ("get_history", "Chat History", "会话历史", "Read indexed history for a Telegram chat", ["chatId", "limit", "syncFirst"]),
      M_READ("draft_message", "Draft Message", "拟定草稿", "Prepare local Telegram message draft without sending", ["chatId", "recipientDisplayName", "text"]),
      M_WRITE("send_message", "Send Message", "发送 Telegram 消息", "Send message to verified chatId (requires confirmation)", ["chatId", "recipientDisplayName", "text", "confirmed", "confirmationToken"]),
    ],
    configFields: [
      {
        key: "botToken",
        label: "Telegram Bot Token",
        labelZh: "Telegram Bot Token",
        type: "secret",
        required: true,
        placeholder: "123456:ABC-DEF...",
      },
      {
        key: "authorizedChatIds",
        label: "Authorized Chat IDs (comma separated)",
        labelZh: "已授权会话 chatId 列表（逗号分隔）",
        type: "text",
        placeholder: "100123456, -100987654321",
      },
    ],
    keywords: ["telegram", "tg", "bot", "chatId", "电报", "消息", "机器人"],
  },
];

const IM_READ_ONLY_TOOLS = new Set([
  "feishu.list_conversations",
  "feishu.get_history",
  "feishu.search_messages",
  "feishu.draft_message",
  "feishu.mcp_config",
  "slack.list_channels",
  "slack.search_messages",
  "slack.get_history",
  "slack.get_thread",
  "slack.draft_message",
  "slack.mcp_config",
  "telegram.sync_updates",
  "telegram.list_conversations",
  "telegram.search_messages",
  "telegram.get_history",
  "telegram.draft_message",
]);

const IM_CONFIRM_SEND_TOOLS = new Set([
  "feishu.send_message",
  "feishu.reply_message",
  "slack.send_message",
  "slack.reply_message",
  "telegram.send_message",
]);

/**
 * Execution policy classifier pluggable into `registerExecutionPolicyClassifier`
 * (`bridge/executionPolicy.ts`).
 * - Read-only queries & local draft builders -> Tier 0 (`auto`)
 * - All real outbound sends/replies -> Tier 2 (`confirm`, `riskLevel: "high"`, `requiresApproval: true`)
 */
export function classifyImConnectorAction(
  req: ActionClassificationRequest,
  _settings?: ExecutionPolicySettings,
): ActionPolicyVerdict | null {
  const tool = (req.toolName ?? "").trim();
  if (
    !tool.startsWith("feishu.") &&
    !tool.startsWith("slack.") &&
    !tool.startsWith("telegram.")
  ) {
    return null;
  }

  if (IM_READ_ONLY_TOOLS.has(tool)) {
    return {
      tier: 0,
      decision: "auto",
      family: "read",
      actionKind: tool,
      riskLevel: "low",
      reason:
        "Read-only IM query or local-only draft preparation allowed automatically (Tier 0).",
      requiresApproval: false,
    };
  }

  if (IM_CONFIRM_SEND_TOOLS.has(tool) || tool.includes("send") || tool.includes("reply")) {
    return {
      tier: 2,
      decision: "confirm",
      family: "plugin",
      actionKind: tool,
      riskLevel: "high",
      reason:
        "Outbound IM message delivery requires explicit recipient verification and terminal human confirmation (Tier 2).",
      requiresApproval: true,
    };
  }

  return {
    tier: 2,
    decision: "confirm",
    family: "plugin",
    actionKind: tool,
    riskLevel: "high",
    reason: "Unrecognized IM connector action defaults to Tier 2 confirmation.",
    requiresApproval: true,
  };
}

export interface ImConnectorsSuiteOptions {
  feishu?: FeishuOpenApiClient | FeishuClientConfig;
  slack?: SlackConnector | SlackConnectorConfig;
  telegram?: TelegramConnector | TelegramConnectorConfig;
  confirmationGate?: OutboundConfirmationGate;
}

export interface ImConnectorsExecutor {
  readonly gate: OutboundConfirmationGate;
  readonly feishu: FeishuOpenApiClient;
  readonly slack: SlackConnector;
  readonly telegram: TelegramConnector;
  readonly listToolNames: () => string[];
  readonly execute: (
    toolName: string,
    args?: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<unknown>;
}

function asOptionalString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function asOptionalNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function asOptionalBoolean(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}

function asCandidates(v: unknown): RecipientCandidate[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: RecipientCandidate[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id === "string" && typeof obj.displayName === "string") {
      out.push({
        id: obj.id,
        displayName: obj.displayName,
        ...(typeof obj.hint === "string" ? { hint: obj.hint } : {}),
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Creates a unified, injectable tool executor for all IM connectors (`feishu.*`, `slack.*`, `telegram.*`).
 */
export function createImConnectorsExecutor(
  opts: ImConnectorsSuiteOptions = {},
): ImConnectorsExecutor {
  const gate = opts.confirmationGate ?? defaultOutboundConfirmationGate;
  const feishu =
    opts.feishu instanceof FeishuOpenApiClient
      ? opts.feishu
      : new FeishuOpenApiClient({
          ...(opts.feishu ?? {}),
          confirmationGate: opts.feishu?.confirmationGate ?? gate,
        });
  const slack =
    opts.slack instanceof SlackConnector
      ? opts.slack
      : new SlackConnector({
          ...(opts.slack ?? {}),
          confirmationGate: opts.slack?.confirmationGate ?? gate,
        });
  const telegram =
    opts.telegram instanceof TelegramConnector
      ? opts.telegram
      : new TelegramConnector({
          ...(opts.telegram ?? {}),
          confirmationGate: opts.telegram?.confirmationGate ?? gate,
        });

  const toolNames = [
    ...IM_READ_ONLY_TOOLS,
    ...IM_CONFIRM_SEND_TOOLS,
  ];

  async function execute(
    toolName: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    switch (toolName.trim()) {
      // ---- Feishu / Lark ----
      case "feishu.list_conversations":
        return await feishu.listConversations({
          pageSize: asOptionalNumber(args.pageSize),
          pageToken: asOptionalString(args.pageToken),
          signal,
        });
      case "feishu.get_history":
        return await feishu.getConversationHistory({
          chatId: asOptionalString(args.chatId) ?? "",
          conversationName: asOptionalString(args.conversationName),
          pageSize: asOptionalNumber(args.pageSize),
          pageToken: asOptionalString(args.pageToken),
          startTime: asOptionalString(args.startTime),
          endTime: asOptionalString(args.endTime),
          signal,
        });
      case "feishu.search_messages":
        return await feishu.searchMessages({
          query: asOptionalString(args.query) ?? "",
          chatId: asOptionalString(args.chatId),
          chatIds: Array.isArray(args.chatIds)
            ? args.chatIds.filter((x): x is string => typeof x === "string")
            : undefined,
          limit: asOptionalNumber(args.limit),
          useSearchApi: asOptionalBoolean(args.useSearchApi),
          signal,
        });
      case "feishu.draft_message":
        return feishu.draftMessage({
          recipientId: asOptionalString(args.recipientId) ?? "",
          recipientDisplayName: asOptionalString(args.recipientDisplayName),
          receiveIdType: asOptionalString(args.receiveIdType) as
            | FeishuReceiveIdType
            | undefined,
          channelOrThreadName: asOptionalString(args.channelOrThreadName),
          text: asOptionalString(args.text),
          title: asOptionalString(args.title),
          richText: args.richText as FeishuRichTextInput | undefined,
          candidateRecipients: asCandidates(args.candidateRecipients),
        });
      case "feishu.mcp_config": {
        const cfg = feishu.getMcpServerConfig({
          mode: asOptionalString(args.mode) as
            | "stdio"
            | "sse"
            | "streamable"
            | undefined,
          enableOAuth: asOptionalBoolean(args.enableOAuth),
        });
        return {
          ...cfg,
          args: cfg.redactedArgs,
          env: {
            APP_ID: cfg.env.APP_ID,
            APP_SECRET: "***REDACTED***",
            LARK_DOMAIN: cfg.env.LARK_DOMAIN,
          },
        };
      }
      case "feishu.send_message":
      case "feishu.reply_message":
        return await feishu.sendMessage({
          recipientId: asOptionalString(args.recipientId) ?? "",
          recipientDisplayName: asOptionalString(args.recipientDisplayName),
          receiveIdType: asOptionalString(args.receiveIdType) as
            | FeishuReceiveIdType
            | undefined,
          channelOrThreadName: asOptionalString(args.channelOrThreadName),
          text: asOptionalString(args.text),
          title: asOptionalString(args.title),
          richText: args.richText as FeishuRichTextInput | undefined,
          replyToMessageId: asOptionalString(args.replyToMessageId),
          confirmed: asOptionalBoolean(args.confirmed),
          confirmationToken: asOptionalString(args.confirmationToken),
          candidateRecipients: asCandidates(args.candidateRecipients),
          signal,
        });

      // ---- Slack ----
      case "slack.list_channels":
        return await slack.listChannels({
          types: asOptionalString(args.types),
          limit: asOptionalNumber(args.limit),
          cursor: asOptionalString(args.cursor),
          excludeArchived: asOptionalBoolean(args.excludeArchived),
          signal,
        });
      case "slack.search_messages":
        return await slack.searchMessages({
          query: asOptionalString(args.query) ?? "",
          channelId: asOptionalString(args.channelId),
          limit: asOptionalNumber(args.limit),
          signal,
        });
      case "slack.get_history":
        return await slack.getChannelHistory({
          channelId: asOptionalString(args.channelId) ?? "",
          channelName: asOptionalString(args.channelName),
          limit: asOptionalNumber(args.limit),
          oldest: asOptionalString(args.oldest),
          latest: asOptionalString(args.latest),
          cursor: asOptionalString(args.cursor),
          signal,
        });
      case "slack.get_thread":
        return await slack.getThreadReplies({
          channelId: asOptionalString(args.channelId) ?? "",
          threadTs: asOptionalString(args.threadTs) ?? "",
          channelName: asOptionalString(args.channelName),
          limit: asOptionalNumber(args.limit),
          cursor: asOptionalString(args.cursor),
          signal,
        });
      case "slack.draft_message":
        return slack.draftMessage({
          channelId: asOptionalString(args.channelId) ?? "",
          channelName: asOptionalString(args.channelName),
          recipientDisplayName: asOptionalString(args.recipientDisplayName),
          threadTs: asOptionalString(args.threadTs),
          text: asOptionalString(args.text) ?? "",
          candidateRecipients: asCandidates(args.candidateRecipients),
        });
      case "slack.mcp_config": {
        const cfg = slack.getMcpServerConfig();
        return { ...cfg, env: cfg.redactedEnv };
      }
      case "slack.send_message":
      case "slack.reply_message":
        return await slack.sendMessage({
          channelId: asOptionalString(args.channelId) ?? "",
          channelName: asOptionalString(args.channelName),
          recipientDisplayName: asOptionalString(args.recipientDisplayName),
          text: asOptionalString(args.text) ?? "",
          threadTs: asOptionalString(args.threadTs),
          replyBroadcast: asOptionalBoolean(args.replyBroadcast),
          blocks: Array.isArray(args.blocks) ? args.blocks : undefined,
          confirmed: asOptionalBoolean(args.confirmed),
          confirmationToken: asOptionalString(args.confirmationToken),
          candidateRecipients: asCandidates(args.candidateRecipients),
          signal,
        });

      // ---- Telegram ----
      case "telegram.sync_updates":
        return await telegram.syncUpdates({
          offset: asOptionalNumber(args.offset),
          limit: asOptionalNumber(args.limit),
          timeoutSeconds: asOptionalNumber(args.timeoutSeconds),
          restrictToAuthorized: asOptionalBoolean(args.restrictToAuthorized),
          signal,
        });
      case "telegram.list_conversations":
        return telegram.listConversations({
          authorizedOnly: asOptionalBoolean(args.authorizedOnly),
        });
      case "telegram.search_messages":
        return await telegram.searchMessages({
          query: asOptionalString(args.query),
          chatId:
            typeof args.chatId === "number" || typeof args.chatId === "string"
              ? args.chatId
              : undefined,
          limit: asOptionalNumber(args.limit),
          syncFirst: asOptionalBoolean(args.syncFirst),
          signal,
        });
      case "telegram.get_history":
        return await telegram.getChatHistory({
          chatId:
            typeof args.chatId === "number" || typeof args.chatId === "string"
              ? args.chatId
              : "",
          limit: asOptionalNumber(args.limit),
          syncFirst: asOptionalBoolean(args.syncFirst),
          signal,
        });
      case "telegram.draft_message":
        return telegram.draftMessage({
          chatId:
            typeof args.chatId === "number" || typeof args.chatId === "string"
              ? args.chatId
              : "",
          recipientDisplayName: asOptionalString(args.recipientDisplayName),
          channelOrThreadName: asOptionalString(args.channelOrThreadName),
          text: asOptionalString(args.text) ?? "",
          candidateRecipients: asCandidates(args.candidateRecipients),
        });
      case "telegram.send_message":
        return await telegram.sendMessage({
          chatId:
            typeof args.chatId === "number" || typeof args.chatId === "string"
              ? args.chatId
              : "",
          recipientDisplayName: asOptionalString(args.recipientDisplayName),
          channelOrThreadName: asOptionalString(args.channelOrThreadName),
          text: asOptionalString(args.text) ?? "",
          parseMode: asOptionalString(args.parseMode) as
            | "MarkdownV2"
            | "HTML"
            | undefined,
          replyToMessageId: asOptionalNumber(args.replyToMessageId),
          disableNotification: asOptionalBoolean(args.disableNotification),
          confirmed: asOptionalBoolean(args.confirmed),
          confirmationToken: asOptionalString(args.confirmationToken),
          candidateRecipients: asCandidates(args.candidateRecipients),
          signal,
        });

      default:
        throw new ImConnectorError(
          "invalid_input",
          `Unsupported IM connector tool "${toolName}".`,
          400,
        );
    }
  }

  return {
    gate,
    feishu,
    slack,
    telegram,
    listToolNames: () => [...toolNames],
    execute,
  };
}

/**
 * Registers IM connector tools onto an `@modelcontextprotocol/sdk` `McpServer`
 * so any UnApp MCP host / agent backend can call them through a single policy-gated interface.
 */
export function registerImConnectorMcpTools(
  server: McpServer,
  opts: ImConnectorsSuiteOptions = {},
): ImConnectorsExecutor {
  const executor = createImConnectorsExecutor(opts);

  const ok = (data: unknown) => {
    const record =
      data && typeof data === "object"
        ? (data as Record<string, unknown>)
        : { result: data };
    return {
      content: [{ type: "text" as const, text: JSON.stringify(record) }],
      structuredContent: record,
    };
  };

  server.registerTool(
    "im_feishu_list_conversations",
    {
      description: "List accessible Feishu/Lark conversations and group chats (read-only).",
      inputSchema: {
        pageSize: z.number().int().min(1).max(100).optional(),
        pageToken: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("feishu.list_conversations", args, extra.signal)),
  );

  server.registerTool(
    "im_feishu_search_messages",
    {
      description: "Search Feishu/Lark messages by keyword or scan chat history (read-only).",
      inputSchema: {
        query: z.string().min(1),
        chatId: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("feishu.search_messages", args, extra.signal)),
  );

  server.registerTool(
    "im_feishu_send_message",
    {
      description:
        "Send a Feishu/Lark text or rich-text message. Returns a confirmation receipt unless confirmed/confirmationToken is verified.",
      inputSchema: {
        recipientId: z.string().min(1),
        recipientDisplayName: z.string().optional(),
        channelOrThreadName: z.string().optional(),
        text: z.string().optional(),
        title: z.string().optional(),
        replyToMessageId: z.string().optional(),
        confirmed: z.boolean().optional(),
        confirmationToken: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    async (args, extra) =>
      ok(await executor.execute("feishu.send_message", args, extra.signal)),
  );

  server.registerTool(
    "im_slack_list_channels",
    {
      description: "List Slack channels and direct messages (read-only).",
      inputSchema: {
        types: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("slack.list_channels", args, extra.signal)),
  );

  server.registerTool(
    "im_slack_search_messages",
    {
      description: "Search Slack messages by keyword (read-only).",
      inputSchema: {
        query: z.string().min(1),
        channelId: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("slack.search_messages", args, extra.signal)),
  );

  server.registerTool(
    "im_slack_get_thread",
    {
      description: "Fetch replies in a Slack thread (read-only).",
      inputSchema: {
        channelId: z.string().min(1),
        threadTs: z.string().min(1),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("slack.get_thread", args, extra.signal)),
  );

  server.registerTool(
    "im_slack_send_message",
    {
      description:
        "Send or reply to a Slack message. Strictly blocked with a confirmation draft receipt unless confirmed/confirmationToken is verified.",
      inputSchema: {
        channelId: z.string().min(1),
        channelName: z.string().optional(),
        recipientDisplayName: z.string().optional(),
        threadTs: z.string().optional(),
        text: z.string().min(1),
        confirmed: z.boolean().optional(),
        confirmationToken: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    async (args, extra) =>
      ok(await executor.execute("slack.send_message", args, extra.signal)),
  );

  server.registerTool(
    "im_telegram_search_messages",
    {
      description:
        "Search local authorized Telegram Bot message index by keyword or chatId (read-only).",
      inputSchema: {
        query: z.string().optional(),
        chatId: z.union([z.string(), z.number()]).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        syncFirst: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("telegram.search_messages", args, extra.signal)),
  );

  server.registerTool(
    "im_telegram_send_message",
    {
      description:
        "Send a Telegram message to an authorized chatId. Requires verified chatId and explicit confirmation.",
      inputSchema: {
        chatId: z.union([z.string(), z.number()]),
        recipientDisplayName: z.string().optional(),
        channelOrThreadName: z.string().optional(),
        text: z.string().min(1),
        confirmed: z.boolean().optional(),
        confirmationToken: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    async (args, extra) =>
      ok(await executor.execute("telegram.send_message", args, extra.signal)),
  );

  return executor;
}
