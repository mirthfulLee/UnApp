import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { AgentReachAdapter } from "./agentReachAdapter.ts";
import { BrowserBridgeManager } from "./browserBridgeManager.ts";
import { AppContentRouter } from "./contentRouter.ts";
import { EcommerceWorkflow } from "./ecommerceWorkflow.ts";
import {
  ConfirmationTokenStore,
  HardPaymentBlockerError,
} from "./safetyGuards.ts";
import { XiaohongshuWorkflow } from "./xiaohongshuWorkflow.ts";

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

export type BrowserBridgeMcpOptions = {
  agentReach?: AgentReachAdapter;
  browserBridge?: BrowserBridgeManager;
  contentRouter?: AppContentRouter;
  xiaohongshu?: XiaohongshuWorkflow;
  ecommerce?: EcommerceWorkflow;
  confirmations?: ConfirmationTokenStore;
};

export type BrowserBridgeMcpContext = {
  agentReach: AgentReachAdapter;
  browserBridge: BrowserBridgeManager;
  contentRouter: AppContentRouter;
  xiaohongshu: XiaohongshuWorkflow;
  ecommerce: EcommerceWorkflow;
  confirmations: ConfirmationTokenStore;
};

export function registerBrowserBridgeMcpTools(
  server: McpServer,
  opts: BrowserBridgeMcpOptions = {},
): BrowserBridgeMcpContext {
  const agentReach = opts.agentReach ?? new AgentReachAdapter();
  const browserBridge = opts.browserBridge ?? new BrowserBridgeManager();
  const confirmations = opts.confirmations ?? new ConfirmationTokenStore();
  const contentRouter =
    opts.contentRouter ??
    new AppContentRouter({ agentReach, browserBridge });
  const xiaohongshu =
    opts.xiaohongshu ??
    new XiaohongshuWorkflow({ browserBridge, agentReach, confirmations });
  const ecommerce =
    opts.ecommerce ?? new EcommerceWorkflow({ browserBridge });

  const ok = (data: Record<string, unknown>) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  });

  const fail = (message: string, extra?: Record<string, unknown>) => ({
    isError: true,
    content: [{ type: "text" as const, text: message.slice(0, 600) }],
    ...(extra ? { structuredContent: extra } : {}),
  });

  server.registerTool(
    "agent_reach_doctor",
    {
      description:
        "Inspect local MIT Agent-Reach CLI installation, version, and per-platform readiness (Xiaohongshu, Bilibili, YouTube, Reddit, X, Weibo, V2EX, GitHub, RSS). Returns install instructions gracefully if not installed.",
      inputSchema: {
        forceRefresh: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ forceRefresh }, extra) => {
      try {
        const report = await agentReach.doctor({
          forceRefresh,
          signal: extra.signal,
        });
        return ok({ ok: true, report });
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "Failed to run agent-reach doctor.",
        );
      }
    },
  );

  server.registerTool(
    "app_content_search",
    {
      description:
        "Unified cross-platform search across Xiaohongshu, Bilibili, YouTube, Reddit, X, Weibo, V2EX, GitHub, Taobao, JD. Uses fast local Agent-Reach CLI when ready, seamlessly falling back to the Authenticated Browser Bridge.",
      inputSchema: {
        query: z.string().trim().min(1).max(300),
        platform: platformEnum,
        limit: z.number().int().min(1).max(20).optional(),
        preferBrowser: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args, extra) => {
      try {
        const res = await contentRouter.search({
          ...args,
          signal: extra.signal,
        });
        return ok(res as unknown as Record<string, unknown>);
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "app_content_search failed.",
        );
      }
    },
  );

  server.registerTool(
    "app_content_read",
    {
      description:
        "Unified structured content reader for a URL across social/media/shopping platforms. Uses fast local Agent-Reach CLI when ready and falls back to the Authenticated Browser Bridge.",
      inputSchema: {
        url: z.string().trim().url().max(2000),
        platform: platformEnum.optional(),
        preferBrowser: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args, extra) => {
      try {
        const res = await contentRouter.read({
          ...args,
          signal: extra.signal,
        });
        return ok(res as unknown as Record<string, unknown>);
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "app_content_read failed.",
        );
      }
    },
  );

  server.registerTool(
    "app_browser_bridge_status",
    {
      description:
        "Inspect Authenticated Browser Bridge mode, detected local Chrome/Edge/Chromium executables, managed persistent profile directory, companion extension relay status, and @playwright/mcp mount configs.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      return ok({ ok: true, status: browserBridge.getStatusSummary() });
    },
  );

  server.registerTool(
    "app_browser_mcp_config",
    {
      description:
        "Generate an Apache-2.0 @playwright/mcp stdio mount config for extension, persistent-profile, or cdp-attach mode.",
      inputSchema: {
        mode: bridgeModeEnum.optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ mode }) => {
      try {
        const config = browserBridge.buildPlaywrightMcpConfig(mode);
        return ok({ ok: true, config });
      } catch (err) {
        return fail(
          err instanceof Error
            ? err.message
            : "Failed to build @playwright/mcp config.",
        );
      }
    },
  );

  server.registerTool(
    "app_browser_open_login",
    {
      description:
        "Open a visible browser window using the managed persistent Chromium profile (or companion extension tab) so the user can scan QR / sign in once to Xiaohongshu, Taobao, JD, Bilibili, or X.",
      inputSchema: {
        platform: platformEnum,
        url: z.string().trim().url().max(2000).optional(),
        mode: bridgeModeEnum.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args, extra) => {
      try {
        const result = await browserBridge.openLoginWindow({
          ...args,
          signal: extra.signal,
        });
        return ok(result as unknown as Record<string, unknown>);
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "Failed to open login window.",
        );
      }
    },
  );

  server.registerTool(
    "app_xiaohongshu_search",
    {
      description:
        "Search Xiaohongshu notes with authenticated session, returning title, author, summary, cover image, likes/collects/comments metrics, and hot/warning comments. Returns human_handoff_required on login/CAPTCHA wall.",
      inputSchema: {
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(20).optional(),
        preferBrowser: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args, extra) => {
      try {
        const result = await xiaohongshu.searchNotes({
          ...args,
          signal: extra.signal,
        });
        return ok(result as unknown as Record<string, unknown>);
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "Xiaohongshu search failed.",
        );
      }
    },
  );

  server.registerTool(
    "app_xiaohongshu_note",
    {
      description:
        "Pre-fill a Xiaohongshu Creator Center note (default mode='draft' saves draft only). Setting mode='publish' requires BOTH confirmed=true and a valid single-use confirmationToken bound to the exact draft; unconfirmed publish calls are intercepted with requires_confirmation for ActionConfirmCard.",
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
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async (args, extra) => {
      try {
        const result = await xiaohongshu.prepareOrPublishNote(args, extra.signal);
        return ok(result as unknown as Record<string, unknown>);
      } catch (err) {
        return fail(
          err instanceof Error
            ? err.message
            : "Xiaohongshu note workflow failed.",
        );
      }
    },
  );

  server.registerTool(
    "app_ecommerce_compare",
    {
      description:
        "Inspect and compare authenticated Taobao/Tmall and JD product pages (real price, post-coupon price, SKU specs, and real review highlights/warnings). Stops cleanly with human_handoff_required on login or slider verification.",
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
    async (args, extra) => {
      try {
        const result = await ecommerce.compareProducts({
          items: args.items,
          signal: extra.signal,
        });
        return ok(result as unknown as Record<string, unknown>);
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "E-commerce comparison failed.",
        );
      }
    },
  );

  server.registerTool(
    "app_ecommerce_cart_checkout",
    {
      description:
        "Add a selected Taobao/JD SKU to cart or advance strictly to the Order Confirmation Preview page (shipping summary + payable amount). Hard Payment Blocker permanently rejects any attempt to pay, trigger passwordless pay, or enter payment passwords.",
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
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args, extra) => {
      try {
        const result = await ecommerce.addToCartOrCheckoutPreview(
          args,
          extra.signal,
        );
        return ok(result as unknown as Record<string, unknown>);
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
        return fail(
          err instanceof Error
            ? err.message
            : "E-commerce cart/checkout workflow failed.",
        );
      }
    },
  );

  return {
    agentReach,
    browserBridge,
    contentRouter,
    xiaohongshu,
    ecommerce,
    confirmations,
  };
}

export function createBrowserBridgeMcpServer(
  opts: BrowserBridgeMcpOptions = {},
): { server: McpServer; context: BrowserBridgeMcpContext } {
  const server = new McpServer({
    name: "unapp-browser-bridge",
    version: "1.0.0",
  });
  const context = registerBrowserBridgeMcpTools(server, opts);
  return { server, context };
}
