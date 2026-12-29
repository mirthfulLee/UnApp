import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import {
  AppAccessRuntime,
  getAppAccessRuntime,
} from "./appAccessRuntime.ts";
import {
  BROWSER_BRIDGE_MCP_TOOL_NAMES,
  HardPaymentBlockerError,
} from "./browserBridge/index.ts";
import {
  registerComputerUseMcpTools,
  type ComputerUseMcpOptions,
} from "./computerUse/mcpServer.ts";
import {
  CODING_SESSION_MCP_TOOL_NAMES,
  registerCodingSessionMcpTools,
  type CodingSessionMcpOptions,
} from "./codingSessions/mcpTools.ts";

export type UnifiedAppAccessMcpOptions = {
  env?: NodeJS.ProcessEnv;
  runtime?: AppAccessRuntime;
  computerUse?: ComputerUseMcpOptions;
  codingSessions?: CodingSessionMcpOptions;
  fetchImpl?: typeof fetch;
};

export const IM_CONNECTOR_MCP_TOOL_NAMES = Object.freeze([
  "im_feishu_list_conversations",
  "im_feishu_search_messages",
  "im_feishu_send_message",
  "im_slack_list_channels",
  "im_slack_search_messages",
  "im_slack_get_thread",
  "im_slack_send_message",
  "im_telegram_search_messages",
  "im_telegram_send_message",
] as const);

export const NATIVE_APP_MCP_TOOL_NAMES = Object.freeze([
  "apple_imessage_search",
  "apple_imessage_send",
  "apple_notes_search",
  "apple_notes_create",
  "apple_reminders_list",
  "apple_reminders_create",
  "apple_calendar_list_events",
  "apple_mail_search",
  "apple_mail_create_draft",
  "apple_mail_send",
  "apple_shortcuts_list",
  "apple_shortcuts_run",
] as const);

export const COMPUTER_USE_MCP_TOOL_NAMES = Object.freeze([
  "computer_list_windows",
  "computer_inspect_window",
  "computer_use_match_skill",
  "computer_capture_window",
  "computer_act",
] as const);

export const UNAPP_APP_ACCESS_MCP_TOOL_NAMES = Object.freeze([
  ...BROWSER_BRIDGE_MCP_TOOL_NAMES,
  ...IM_CONNECTOR_MCP_TOOL_NAMES,
  ...NATIVE_APP_MCP_TOOL_NAMES,
  ...COMPUTER_USE_MCP_TOOL_NAMES,
  ...CODING_SESSION_MCP_TOOL_NAMES,
] as const);

function resolveInternalBridgeConfig(env: NodeJS.ProcessEnv): {
  baseUrl: string;
  token: string;
  taskId?: string;
  runId?: string;
} | null {
  const rawUrl = env.UNAPP_INTERNAL_BRIDGE_URL?.trim();
  const token = env.UNAPP_INTERNAL_BRIDGE_TOKEN?.trim();
  if (!rawUrl || !token) return null;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      (host !== "127.0.0.1" && host !== "localhost" && host !== "::1")
    ) {
      return null;
    }
    return {
      baseUrl: parsed.origin,
      token,
      taskId: env.UNAPP_ACTIVE_TASK_ID?.trim() || undefined,
      runId: env.UNAPP_ACTIVE_RUN_ID?.trim() || undefined,
    };
  } catch {
    return null;
  }
}

const platformEnum = z.enum([
  "xiaohongshu",
  "taobao",
  "jd",
  "bilibili",
  "youtube",
  "reddit",
  "x",
  "weibo",
  "v2ex",
  "github",
  "rss",
  "web",
]);

const bridgeModeEnum = z.enum([
  "extension",
  "persistent-profile",
  "cdp-attach",
]);

const ecommercePlatformEnum = z.enum(["taobao", "jd"]);

/**
 * Registers all Stage 2A Cross-App Access MCP tools onto a single `McpServer`:
 * - P0 Authenticated Browser Bridge & Agent-Reach (10 tools)
 * - P1-A Office IM Connectors: Feishu/Lark, Slack, Telegram (9 tools)
 * - P1-A macOS Native Apps & Apple Shortcuts (12 tools)
 * - P1-B Computer Use + Hybrid Offline OCR + Declarative App Skills (5 tools)
 *
 * When `UNAPP_INTERNAL_BRIDGE_URL` + `UNAPP_INTERNAL_BRIDGE_TOKEN` are present,
 * tool invocations forward over authenticated loopback HTTP to the live UnApp
 * preview/desktop host so execution steps, Tier 2 `ActionConfirmCard` proposals,
 * `human_handoff_required` banners, and `HardPaymentBlocker` verdicts stream
 * directly onto the active canvas.
 */
export function registerUnifiedAppAccessMcpTools(
  server: McpServer,
  opts: UnifiedAppAccessMcpOptions = {},
): { runtime: AppAccessRuntime } {
  const env = opts.env ?? process.env;
  const runtime = opts.runtime ?? getAppAccessRuntime();
  const fetchFn = opts.fetchImpl ?? fetch;

  const ok = (data: Record<string, unknown>) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  });

  const fail = (message: string, extra?: Record<string, unknown>) => ({
    isError: true,
    content: [{ type: "text" as const, text: message.slice(0, 600) }],
    ...(extra ? { structuredContent: extra } : {}),
  });

  async function forwardToLiveBridge(
    path: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> } | null> {
    const bridge = resolveInternalBridgeConfig(env);
    if (!bridge) return null;
    const res = await fetchFn(`${bridge.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Personal-Agent": "1",
        "X-UnApp-Internal-Token": bridge.token,
      },
      body: JSON.stringify({
        ...(bridge.taskId ? { taskId: bridge.taskId } : {}),
        ...(bridge.runId ? { runId: bridge.runId } : {}),
        ...payload,
      }),
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(20_000)])
        : AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, status: res.status, data };
  }

  async function invokeBrowser(
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    try {
      const forwarded = await forwardToLiveBridge(
        "/api/app-access/browser/tool",
        { tool, args },
        signal,
      );
      if (forwarded) {
        if (!forwarded.ok) {
          return fail(
            String(
              forwarded.data.reason ||
                forwarded.data.detail ||
                forwarded.data.error ||
                `HTTP ${forwarded.status}`,
            ),
            forwarded.data,
          );
        }
        return ok(forwarded.data);
      }
      const data = await runtime.dispatchBrowserTool(tool, args, {
        env,
        signal,
      });
      return ok(data);
    } catch (err) {
      if (err instanceof HardPaymentBlockerError) {
        return fail(err.message, {
          ok: false,
          blocked: true,
          code: err.code,
          matchedRule: err.matchedRule,
          reason: err.message,
          reasonZh: err.reasonZh,
        });
      }
      return fail(err instanceof Error ? err.message : `${tool} failed.`);
    }
  }

  async function invokeIm(
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    try {
      const forwarded = await forwardToLiveBridge(
        "/api/app-access/im/tool",
        { tool, args },
        signal,
      );
      if (forwarded) {
        if (!forwarded.ok) {
          return fail(
            String(
              forwarded.data.detail ||
                forwarded.data.error ||
                `HTTP ${forwarded.status}`,
            ),
            forwarded.data,
          );
        }
        return ok(forwarded.data);
      }
      const data = await runtime.dispatchImTool(tool, args, { env, signal });
      return ok(data);
    } catch (err) {
      return fail(err instanceof Error ? err.message : `${tool} failed.`);
    }
  }

  async function invokeNative(
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    try {
      const forwarded = await forwardToLiveBridge(
        "/api/app-access/native/tool",
        { tool, args },
        signal,
      );
      if (forwarded) {
        if (!forwarded.ok) {
          return fail(
            String(
              forwarded.data.detail ||
                forwarded.data.error ||
                `HTTP ${forwarded.status}`,
            ),
            forwarded.data,
          );
        }
        return ok(forwarded.data);
      }
      const data = await runtime.dispatchNativeTool(tool, args, { signal });
      return ok(data);
    } catch (err) {
      return fail(err instanceof Error ? err.message : `${tool} failed.`);
    }
  }

  // ==================== P0: Browser Bridge & Agent-Reach (10 tools) ====================
  server.registerTool(
    "agent_reach_doctor",
    {
      description:
        "Inspect local MIT Agent-Reach CLI installation and per-platform readiness across Xiaohongshu, Bilibili, YouTube, Reddit, X, Weibo, V2EX, GitHub, and RSS.",
      inputSchema: { forceRefresh: z.boolean().optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, extra) => invokeBrowser("agent_reach_doctor", args, extra.signal),
  );

  server.registerTool(
    "app_content_search",
    {
      description:
        "Unified read-only cross-platform content search with fast Agent-Reach CLI primary path and Authenticated Browser Bridge fallback.",
      inputSchema: {
        query: z.string().trim().min(1).max(300),
        platform: platformEnum,
        limit: z.number().int().min(1).max(20).optional(),
        preferBrowser: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (args, extra) => invokeBrowser("app_content_search", args, extra.signal),
  );

  server.registerTool(
    "app_content_read",
    {
      description:
        "Read structured content from a URL across social, media, and shopping platforms via Agent-Reach or Authenticated Browser Bridge.",
      inputSchema: {
        url: z.string().trim().url().max(2000),
        platform: platformEnum.optional(),
        preferBrowser: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (args, extra) => invokeBrowser("app_content_read", args, extra.signal),
  );

  server.registerTool(
    "app_browser_bridge_status",
    {
      description:
        "Inspect Authenticated Browser Bridge mode, detected local browsers, managed persistent profile directory, companion extension status, and @playwright/mcp config.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, extra) => invokeBrowser("app_browser_bridge_status", args, extra.signal),
  );

  server.registerTool(
    "app_browser_mcp_config",
    {
      description:
        "Build Apache-2.0 @playwright/mcp stdio config for extension, persistent-profile, or cdp-attach mode.",
      inputSchema: { mode: bridgeModeEnum.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, extra) => invokeBrowser("app_browser_mcp_config", args, extra.signal),
  );

  server.registerTool(
    "app_browser_open_login",
    {
      description:
        "Open a visible browser window using UnApp's managed persistent profile so the user can scan QR or sign in once (never bypasses CAPTCHA).",
      inputSchema: {
        platform: platformEnum,
        url: z.string().trim().url().max(2000).optional(),
        mode: bridgeModeEnum.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    (args, extra) => invokeBrowser("app_browser_open_login", args, extra.signal),
  );

  server.registerTool(
    "app_xiaohongshu_search",
    {
      description:
        "Search Xiaohongshu notes with authenticated session, metrics, and warning comments. Emits human_handoff_required on login/CAPTCHA.",
      inputSchema: {
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(20).optional(),
        preferBrowser: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (args, extra) => invokeBrowser("app_xiaohongshu_search", args, extra.signal),
  );

  server.registerTool(
    "app_xiaohongshu_note",
    {
      description:
        "Pre-fill a Xiaohongshu Creator Center draft (default) or publish ONLY after explicit ActionConfirmCard approval with a bound confirmationToken.",
      inputSchema: {
        title: z.string().trim().min(1).max(100),
        body: z.string().trim().min(1).max(5000),
        tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
        imagePaths: z.array(z.string().trim().min(1).max(512)).max(18).optional(),
        mode: z.enum(["draft", "publish"]).optional(),
        confirmed: z.boolean().optional(),
        confirmationToken: z.string().trim().max(128).optional(),
        visibility: z.enum(["public", "private"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    (args, extra) => invokeBrowser("app_xiaohongshu_note", args, extra.signal),
  );

  server.registerTool(
    "app_ecommerce_compare",
    {
      description:
        "Compare authenticated Taobao/Tmall and JD products (post-coupon price, SKUs, real reviews). Stops with human_handoff_required on login/slider.",
      inputSchema: {
        items: z
          .array(
            z.strictObject({
              url: z.string().trim().url().max(2000),
              platform: ecommercePlatformEnum.optional(),
            }),
          )
          .min(1)
          .max(10),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (args, extra) => invokeBrowser("app_ecommerce_compare", args, extra.signal),
  );

  server.registerTool(
    "app_ecommerce_cart_checkout",
    {
      description:
        "Add selected Taobao/JD SKU to cart or stop strictly at Order Confirmation Preview. Hard Payment Blocker permanently rejects all payment actions.",
      inputSchema: {
        platform: ecommercePlatformEnum,
        url: z.string().trim().url().max(2000),
        itemId: z.string().trim().max(120).optional(),
        skuId: z.string().trim().max(120).optional(),
        skuLabel: z.string().trim().max(200).optional(),
        quantity: z.number().int().min(1).max(99).optional(),
        stage: z.enum(["add_to_cart", "checkout_preview"]),
        actionHint: z.string().trim().max(120).optional(),
        targetSelector: z.string().trim().max(240).optional(),
        targetLabel: z.string().trim().max(160).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    (args, extra) => invokeBrowser("app_ecommerce_cart_checkout", args, extra.signal),
  );

  // ==================== P1-A: Office IM Connectors (9 tools) ====================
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
    (args, extra) => invokeIm("feishu.list_conversations", args, extra.signal),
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
    (args, extra) => invokeIm("feishu.search_messages", args, extra.signal),
  );

  server.registerTool(
    "im_feishu_send_message",
    {
      description:
        "Send a Feishu/Lark message. Strictly pauses for ActionConfirmCard recipient verification unless confirmed with a valid token.",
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
    (args, extra) => invokeIm("feishu.send_message", args, extra.signal),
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
    (args, extra) => invokeIm("slack.list_channels", args, extra.signal),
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
    (args, extra) => invokeIm("slack.search_messages", args, extra.signal),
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
    (args, extra) => invokeIm("slack.get_thread", args, extra.signal),
  );

  server.registerTool(
    "im_slack_send_message",
    {
      description:
        "Send or reply to a Slack message. Strictly pauses for ActionConfirmCard confirmation unless verified.",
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
    (args, extra) => invokeIm("slack.send_message", args, extra.signal),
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
    (args, extra) => invokeIm("telegram.search_messages", args, extra.signal),
  );

  server.registerTool(
    "im_telegram_send_message",
    {
      description:
        "Send a Telegram message to an authorized chatId. Requires verified chatId and explicit ActionConfirmCard confirmation.",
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
    (args, extra) => invokeIm("telegram.send_message", args, extra.signal),
  );

  // ==================== P1-A: macOS Native Apps & Shortcuts (12 tools) ====================
  server.registerTool(
    "apple_imessage_search",
    {
      description:
        "Search macOS iMessage history in read-only mode (returns Full Disk Access guide if not granted).",
      inputSchema: {
        query: z.string().optional(),
        contact: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        sinceDays: z.number().int().min(1).max(365).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args, extra) => invokeNative("apple_imessage.search_messages", args, extra.signal),
  );

  server.registerTool(
    "apple_imessage_send",
    {
      description:
        "Send an iMessage/SMS via macOS Messages. Strictly pauses for ActionConfirmCard recipient confirmation.",
      inputSchema: {
        recipient: z.string().min(1),
        recipientDisplayName: z.string().optional(),
        text: z.string().min(1),
        service: z.enum(["iMessage", "SMS"]).optional(),
        confirmed: z.boolean().optional(),
        confirmationToken: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args, extra) => invokeNative("apple_imessage.send_message", args, extra.signal),
  );

  server.registerTool(
    "apple_notes_search",
    {
      description: "Search macOS Apple Notes (read-only).",
      inputSchema: {
        query: z.string().optional(),
        folder: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args, extra) => invokeNative("apple_notes.search_notes", args, extra.signal),
  );

  server.registerTool(
    "apple_notes_create",
    {
      description: "Create a local Apple Note on macOS.",
      inputSchema: {
        title: z.string().min(1),
        body: z.string().min(1),
        folder: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args, extra) => invokeNative("apple_notes.create_note", args, extra.signal),
  );

  server.registerTool(
    "apple_reminders_list",
    {
      description: "List macOS Apple Reminders (read-only).",
      inputSchema: {
        listName: z.string().optional(),
        query: z.string().optional(),
        includeCompleted: z.boolean().optional(),
        limit: z.number().int().min(1).max(60).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args, extra) => invokeNative("apple_reminders.list_reminders", args, extra.signal),
  );

  server.registerTool(
    "apple_reminders_create",
    {
      description: "Create a macOS Apple Reminder with optional ISO dueDate.",
      inputSchema: {
        title: z.string().min(1),
        notes: z.string().optional(),
        listName: z.string().optional(),
        dueDate: z.string().optional(),
        priority: z.number().int().min(0).max(9).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args, extra) => invokeNative("apple_reminders.create_reminder", args, extra.signal),
  );

  server.registerTool(
    "apple_calendar_list_events",
    {
      description: "List upcoming macOS Apple Calendar events (read-only).",
      inputSchema: {
        days: z.number().int().min(1).max(60).optional(),
        calendarName: z.string().optional(),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(80).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args, extra) => invokeNative("apple_calendar.list_events", args, extra.signal),
  );

  server.registerTool(
    "apple_mail_search",
    {
      description: "Search recent macOS Apple Mail inbox messages (read-only).",
      inputSchema: {
        query: z.string().optional(),
        limit: z.number().int().min(1).max(40).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args, extra) => invokeNative("apple_mail.search_mail", args, extra.signal),
  );

  server.registerTool(
    "apple_mail_create_draft",
    {
      description: "Create a local editable Apple Mail compose draft without sending.",
      inputSchema: {
        to: z.union([z.string(), z.array(z.string())]),
        cc: z.union([z.string(), z.array(z.string())]).optional(),
        bcc: z.union([z.string(), z.array(z.string())]).optional(),
        subject: z.string().min(1),
        body: z.string().min(1),
      },
      annotations: { readOnlyHint: false },
    },
    (args, extra) => invokeNative("apple_mail.create_draft", args, extra.signal),
  );

  server.registerTool(
    "apple_mail_send",
    {
      description:
        "Send email via macOS Apple Mail. Strictly pauses for ActionConfirmCard recipient confirmation.",
      inputSchema: {
        to: z.union([z.string(), z.array(z.string())]),
        toDisplayName: z.string().optional(),
        cc: z.union([z.string(), z.array(z.string())]).optional(),
        bcc: z.union([z.string(), z.array(z.string())]).optional(),
        subject: z.string().min(1),
        body: z.string().min(1),
        confirmed: z.boolean().optional(),
        confirmationToken: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args, extra) => invokeNative("apple_mail.send_mail", args, extra.signal),
  );

  server.registerTool(
    "apple_shortcuts_list",
    {
      description: "List installed macOS Apple Shortcuts (read-only).",
      inputSchema: {
        folder: z.string().optional(),
        showIdentifiers: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args, extra) => invokeNative("apple_shortcuts.list_shortcuts", args, extra.signal),
  );

  server.registerTool(
    "apple_shortcuts_run",
    {
      description:
        "Run a macOS Apple Shortcut. Outbound or unverified shortcuts strictly require ActionConfirmCard confirmation.",
      inputSchema: {
        name: z.string().min(1),
        inputText: z.string().optional(),
        outputType: z.string().optional(),
        highRiskOutbound: z.boolean().optional(),
        recipientHint: z.string().optional(),
        confirmed: z.boolean().optional(),
        confirmationToken: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args, extra) => invokeNative("apple_shortcuts.run_shortcut", args, extra.signal),
  );

  // ==================== P1-B: Computer Use + Hybrid OCR + App Skills (5 tools) ====================
  registerComputerUseMcpTools(server, {
    env,
    fetchImpl: fetchFn,
    skillRegistry: runtime.skillRegistry,
    ...opts.computerUse,
  });

  // ==================== Stage M1: Independent Coding Agent Persistent Sub-Sessions (5 tools) ====================
  registerCodingSessionMcpTools(server, {
    env,
    fetchImpl: fetchFn,
    ...opts.codingSessions,
  });

  return { runtime };
}

export function createUnifiedAppAccessMcpServer(
  opts: UnifiedAppAccessMcpOptions = {},
): { server: McpServer; runtime: AppAccessRuntime } {
  const server = new McpServer({
    name: "unapp-app-access",
    version: "1.0.0",
  });
  const { runtime } = registerUnifiedAppAccessMcpTools(server, opts);
  return { server, runtime };
}
