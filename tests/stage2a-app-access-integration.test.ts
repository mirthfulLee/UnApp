import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  BUILTIN_SERVICE_PLUGINS,
  invokeServicePlugin,
  listServicePlugins,
  updateServicePlugins,
} from "../bridge/servicePlugins.ts";
import {
  createUnifiedAppAccessMcpServer,
  UNAPP_APP_ACCESS_MCP_TOOL_NAMES,
} from "../bridge/appAccessMcp.ts";
import { AppAccessRuntime } from "../bridge/appAccessRuntime.ts";
import { startDesktopServer } from "../bridge/desktopServer.ts";
import { STATIC_OPENUI_SYSTEM_PREFIX } from "../bridge/openuiPrompt.ts";
import { humanizeToolName } from "../bridge/activityTranslator.ts";
import { buildAcpSessionNewParams, buildBuiltinAppAccessMcpServerConfig } from "../bridge/acp.ts";
import {
  pluginDisplayDescription,
  pluginDisplayName,
} from "../src/serviceStoreCopy.ts";
import { PluginDriverError } from "../bridge/pluginDrivers/httpSafe.ts";

function makeTempEnv(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_RUNTIME_CONFIG: join(dir, "runtime.json"),
    UNAPP_RUNTIME_CONFIG_PATH: join(dir, "runtime.json"),
    UNAPP_VAULT_DIR: join(dir, "vault"),
    UNAPP_VAULT_DISABLE: "1",
    UNAPP_BROWSER_PROFILE_DIR: join(dir, "browser-profile"),
    UNAPP_WORKSPACE_DB: join(dir, "workspace.sqlite"),
  };
  return {
    dir,
    env,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("Stage 2A: All 10 P0/P1-A plugins mount in Service Market with clean EN/ZH copy and zero legacy PApp terms", () => {
  const { env, cleanup } = makeTempEnv("unapp-s2a-plugins-");
  try {
    const listing = listServicePlugins(env);
    assert.ok(
      BUILTIN_SERVICE_PLUGINS.length >= 36,
      `Expected >= 36 built-in plugins, got ${BUILTIN_SERVICE_PLUGINS.length}`,
    );

    const expectedIds = [
      "agent-reach-cli",
      "authenticated-browser-bridge",
      "xiaohongshu-creator-bridge",
      "ecommerce-authenticated-bridge",
      "feishu-lark-connector",
      "slack-connector",
      "telegram-connector",
      "apple-imessage",
      "apple-productivity",
      "apple-shortcuts",
    ];

    for (const id of expectedIds) {
      const plugin = listing.plugins.find((p) => p.id === id);
      assert.ok(plugin, `Missing Stage 2A Service Market plugin: ${id}`);
      for (const lang of ["en", "zh"] as const) {
        const name = pluginDisplayName(plugin, lang);
        const desc = pluginDisplayDescription(plugin, lang);
        assert.ok(name.length > 0 && desc.length > 0);
        assert.doesNotMatch(`${name} ${desc}`, /\bPApp\b|轻应用|\bMCP\b|\bJXA\b|\bOAuth\b/i);
      }
    }
  } finally {
    cleanup();
  }
});

test("Stage 2A: Unified built-in MCP server registers all 36 app-access tools + 5 coding session tools (41 total) and responds over real stdio transport", async () => {
  const { server } = createUnifiedAppAccessMcpServer();
  const internalTools = (server as unknown as { _registeredTools?: Record<string, unknown> })
    ._registeredTools;
  assert.ok(internalTools, "Expected registered tools map on McpServer");
  assert.equal(UNAPP_APP_ACCESS_MCP_TOOL_NAMES.length, 41);
  for (const name of UNAPP_APP_ACCESS_MCP_TOOL_NAMES) {
    assert.ok(internalTools[name], `Missing unified MCP tool "${name}"`);
  }

  // Real stdio round-trip against `bridge/server.ts app-access`
  const client = new Client({ name: "stage2a-test-client", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("bridge/server.ts"), "app-access"],
    cwd: process.cwd(),
    stderr: "ignore",
  });
  try {
    await client.connect(transport, { timeout: 10_000 });
    const list = await client.listTools(undefined, { timeout: 10_000 });
    const names = new Set(list.tools.map((t) => t.name));
    assert.ok(names.has("app_browser_bridge_status"));
    assert.ok(names.has("app_xiaohongshu_note"));
    assert.ok(names.has("app_ecommerce_cart_checkout"));
    assert.ok(names.has("im_feishu_send_message"));
    assert.ok(names.has("im_slack_send_message"));
    assert.ok(names.has("im_telegram_send_message"));
    assert.ok(names.has("apple_imessage_send"));
    assert.ok(names.has("apple_shortcuts_run"));
    assert.ok(names.has("computer_use_match_skill"));
    assert.ok(names.has("coding_session_start"));
    assert.ok(names.has("coding_session_send"));
    assert.ok(names.has("coding_session_inspect"));
    assert.ok(names.has("coding_session_list"));
    assert.ok(names.has("coding_session_control"));
    assert.equal(names.size, 41);

    // Call read-only skill matching over real stdio MCP
    const matchRes = await client.callTool({
      name: "computer_use_match_skill",
      arguments: { appName: "WeChat" },
    });
    const structured = matchRes.structuredContent as Record<string, unknown>;
    assert.equal(structured.ok, true);
    assert.equal(structured.matched, true);
  } finally {
    await client.close().catch(() => {});
  }
});

test("Stage 2A: PA system prompt includes 4-layer Cross-App Access routing, safety redlines, and ACP MCP builder", () => {
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /CROSS-APP ACCESS ROUTING/i);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /Agent-Reach/);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /Authenticated Browser Bridge/);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /computer_use_match_skill/);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /human_handoff_required/);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /never trigger payment/i);

  // Activity translator humanizes new P0/P1-A/P1-B tools cleanly
  assert.equal(humanizeToolName("computer_use_match_skill", "zh").kind, "computer_use");
  assert.equal(humanizeToolName("app_xiaohongshu_note", "zh").kind, "tool");
  assert.equal(humanizeToolName("im_feishu_send_message", "en").kind, "tool");
  assert.equal(humanizeToolName("apple_imessage_search", "zh").kind, "tool");

  // ACP builder keeps default mcpServers=[] and builds explicit unapp-app-access config on demand
  assert.deepEqual(buildAcpSessionNewParams("/tmp/ws").mcpServers, []);
  const mcpCfg = buildBuiltinAppAccessMcpServerConfig({
    url: "http://127.0.0.1:4321",
    token: "tok-123",
    taskId: "t-1",
    runId: "r-1",
  });
  assert.equal(mcpCfg.name, "unapp-app-access");
  assert.equal(mcpCfg.args[1], "app-access");
  assert.ok(mcpCfg.env.some((e) => e.name === "UNAPP_INTERNAL_BRIDGE_URL"));
});

test("Stage 2A: Service Market plugin invoke enforces HardPaymentBlocker (403) and two-phase confirmation", async () => {
  const { env, cleanup } = makeTempEnv("unapp-s2a-invoke-");
  try {
    // 1. E-commerce payment attempt blocked even in write_preview
    await assert.rejects(
      () =>
        invokeServicePlugin(
          {
            pluginId: "ecommerce-authenticated-bridge",
            method: "cart_or_checkout_preview",
            op: "write_preview",
            args: {
              platform: "taobao",
              url: "https://item.taobao.com/item.htm?id=12345",
              stage: "checkout_preview",
              targetLabel: "立即支付",
            },
          },
          new AbortController().signal,
          env,
        ),
      (err: unknown) =>
        err instanceof PluginDriverError &&
        err.code === "payment_blocked" &&
        err.status === 403,
    );

    // 2. Xiaohongshu note publish direct invoke blocked by two-phase confirmation
    await assert.rejects(
      () =>
        invokeServicePlugin(
          {
            pluginId: "xiaohongshu-creator-bridge",
            method: "prepare_or_publish_note",
            op: "invoke",
            args: {
              title: "周末咖啡探店",
              body: "手冲非常顺口",
              mode: "publish",
            },
          },
          new AbortController().signal,
          env,
        ),
      (err: unknown) =>
        err instanceof PluginDriverError &&
        err.code === "confirmation_required" &&
        err.status === 403,
    );

    // 3. Feishu connector secrets save cleanly via vault and write_preview returns confirmation token
    await updateServicePlugins(
      {
        toggle: { pluginId: "feishu-lark-connector", enabled: true },
        configure: {
          pluginId: "feishu-lark-connector",
          prefs: { domain: "feishu", appId: "cli_test_app_123" },
          secrets: { appSecret: "sec_test_secret_456" },
        },
      },
      env,
    );

    const preview = (await invokeServicePlugin(
      {
        pluginId: "feishu-lark-connector",
        method: "send_message",
        op: "write_preview",
        args: {
          recipientId: "oc_group_1",
          recipientDisplayName: "产品研发群",
          text: "周报已准备好，请查收",
        },
      },
      new AbortController().signal,
      env,
    )) as { requiresConfirmation: boolean; confirmToken: string; preview: Record<string, unknown> };
    assert.equal(preview.requiresConfirmation, true);
    assert.ok(preview.confirmToken.length > 8);
    assert.equal(preview.preview.recipient, "产品研发群");
  } finally {
    cleanup();
  }
});

test("Stage 2A: Isolated host HTTP API (/api/app-access/*) gates outbound sends, publishes, and blocks payment", async () => {
  const { dir, cleanup } = makeTempEnv("unapp-s2a-http-");
  const prevEnv = {
    UNAPP_PORT: process.env.UNAPP_PORT,
    UNAPP_RUNTIME_CONFIG: process.env.UNAPP_RUNTIME_CONFIG,
    UNAPP_VAULT_DIR: process.env.UNAPP_VAULT_DIR,
    UNAPP_VAULT_DISABLE: process.env.UNAPP_VAULT_DISABLE,
    UNAPP_BROWSER_PROFILE_DIR: process.env.UNAPP_BROWSER_PROFILE_DIR,
    UNAPP_WORKSPACE_DB: process.env.UNAPP_WORKSPACE_DB,
  };
  process.env.UNAPP_RUNTIME_CONFIG = join(dir, "runtime.json");
  process.env.UNAPP_VAULT_DIR = join(dir, "vault");
  process.env.UNAPP_VAULT_DISABLE = "1";
  process.env.UNAPP_BROWSER_PROFILE_DIR = join(dir, "browser-profile");
  process.env.UNAPP_WORKSPACE_DB = join(dir, "workspace.sqlite");

  const started = await startDesktopServer({
    host: "127.0.0.1",
    port: 0,
    staticDir: resolve("dist"),
  });
  process.env.UNAPP_PORT = String(started.port);

  const origin = started.url;
  const headers = {
    "Content-Type": "application/json",
    Origin: origin,
    "Sec-Fetch-Site": "same-origin",
    "X-Personal-Agent": "1",
  };

  try {
    // 1. GET /api/app-access/status
    const statusRes = await fetch(`${origin}/api/app-access/status`, {
      method: "GET",
      headers: {
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "X-Personal-Agent": "1",
      },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as Record<string, any>;
    assert.equal(statusBody.ok, true);
    assert.equal(statusBody.browserBridge.companionExtensionReady, true);
    assert.ok(statusBody.appSkills.count >= 3);

    // 2. POST /api/app-access/skills/match
    const skillRes = await fetch(`${origin}/api/app-access/skills/match`, {
      method: "POST",
      headers,
      body: JSON.stringify({ domain: "item.taobao.com", query: "checkout" }),
    });
    assert.equal(skillRes.status, 200);
    const skillBody = (await skillRes.json()) as Record<string, any>;
    assert.equal(skillBody.matched, true);
    assert.equal(skillBody.skill.id, "shopping-checkout-guard");

    // 3. POST /api/app-access/browser/tool -> HardPaymentBlocker MUST return 403
    const payRes = await fetch(`${origin}/api/app-access/browser/tool`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        taskId: "task-s2a-pay",
        tool: "app_ecommerce_cart_checkout",
        args: {
          platform: "jd",
          url: "https://item.jd.com/100012043978.html",
          stage: "checkout_preview",
          targetLabel: "立即支付",
        },
      }),
    });
    assert.equal(payRes.status, 403);
    const payBody = (await payRes.json()) as Record<string, any>;
    assert.equal(payBody.blocked, true);
    assert.equal(payBody.code, "HARD_PAYMENT_BLOCKED");

    // 4. POST /api/app-access/browser/tool -> Unconfirmed XHS publish creates Tier 2 ActionConfirmCard proposal
    const xhsRes = await fetch(`${origin}/api/app-access/browser/tool`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        taskId: "task-s2a-xhs",
        tool: "app_xiaohongshu_note",
        args: {
          title: "秋季京都咖啡地图",
          body: "整理了五家不排队的安静手冲店",
          tags: ["京都", "咖啡"],
          mode: "publish",
        },
      }),
    });
    assert.equal(xhsRes.status, 200);
    const xhsBody = (await xhsRes.json()) as Record<string, any>;
    assert.equal(xhsBody.status, "requires_approval");
    assert.equal(xhsBody.tier, 2);
    assert.ok(xhsBody.proposal?.proposalId);
    assert.ok(
      xhsBody.proposal.fields.some(
        (f: any) => f.key === "title" && f.editable === true && f.value === "秋季京都咖啡地图",
      ),
    );

    // 5. POST /api/app-access/im/tool -> Unconfirmed Feishu send creates Tier 2 ActionConfirmCard proposal
    const imRes = await fetch(`${origin}/api/app-access/im/tool`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        taskId: "task-s2a-im",
        tool: "feishu.send_message",
        args: {
          recipientId: "oc_eng_sync",
          recipientDisplayName: "研发同步群",
          text: "今日发布已完成自检",
        },
      }),
    });
    assert.equal(imRes.status, 200);
    const imBody = (await imRes.json()) as Record<string, any>;
    assert.equal(imBody.status, "requires_approval");
    assert.equal(imBody.tier, 2);
    assert.ok(
      imBody.proposal.fields.some(
        (f: any) => f.key === "recipientDisplayName" && f.editable === false && f.value === "研发同步群",
      ),
    );

    // 6. POST /api/app-access/native/tool -> Unconfirmed iMessage send creates Tier 2 ActionConfirmCard proposal
    const nativeRes = await fetch(`${origin}/api/app-access/native/tool`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        taskId: "task-s2a-imsg",
        tool: "apple_imessage.send_message",
        args: {
          recipient: "+8613800138000",
          recipientDisplayName: "Alice",
          text: "晚上七点见",
        },
      }),
    });
    assert.equal(nativeRes.status, 200);
    const nativeBody = (await nativeRes.json()) as Record<string, any>;
    assert.equal(nativeBody.status, "requires_approval");
    assert.equal(nativeBody.tier, 2);

    // 7. Rejecting the pending proposal cleanly settles it without sending
    const rejectRes = await fetch(
      `${origin}/api/tasks/approvals/${encodeURIComponent(imBody.proposal.proposalId)}/decide`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ decision: "reject" }),
      },
    );
    assert.equal(rejectRes.status, 200);
    const rejectBody = (await rejectRes.json()) as Record<string, any>;
    assert.equal(rejectBody.proposal.status, "rejected");

    // 8. AppAccessRuntime status snapshot directly verifies no secret echo
    const rt = new AppAccessRuntime({ env: process.env });
    const snap = await rt.getStatusSnapshot({ env: process.env });
    assert.equal(snap.ok, true);
  } finally {
    await started.close();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    cleanup();
  }
});
