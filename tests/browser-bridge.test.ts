import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  AGENT_REACH_INSTALL_GUIDE,
  AgentReachAdapter,
  AppContentRouter,
  BROWSER_BRIDGE_MCP_TOOL_NAMES,
  BROWSER_BRIDGE_PLUGIN_DESCRIPTORS,
  BrowserBridgeManager,
  ConfirmationTokenStore,
  EcommerceWorkflow,
  ExtensionRelayServer,
  HardPaymentBlockerError,
  XiaohongshuWorkflow,
  assertNotPaymentAction,
  classifyBrowserBridgeAction,
  createBrowserBridgeMcpServer,
  detectHumanHandoff,
  detectSystemBrowsers,
  parseAgentReachDoctorOutput,
  resolveManagedProfileDir,
  validateCdpEndpoint,
  type BrowserBridgeCommand,
  type BrowserBridgeCommandResponse,
  type BrowserBridgeExecutor,
} from "../bridge/browserBridge/index.ts";

class MockBrowserExecutor implements BrowserBridgeExecutor {
  readonly mode = "persistent-profile" as const;
  readonly commands: BrowserBridgeCommand[] = [];
  private readonly handler: (
    cmd: BrowserBridgeCommand,
  ) => Promise<BrowserBridgeCommandResponse> | BrowserBridgeCommandResponse;

  constructor(
    handler: (
      cmd: BrowserBridgeCommand,
    ) => Promise<BrowserBridgeCommandResponse> | BrowserBridgeCommandResponse,
  ) {
    this.handler = handler;
  }

  async executeCommand(
    command: BrowserBridgeCommand,
  ): Promise<BrowserBridgeCommandResponse> {
    this.commands.push(command);
    return this.handler(command);
  }
}

test("AgentReachAdapter returns graceful install guide when agent-reach is not installed", async () => {
  const adapter = new AgentReachAdapter({
    env: { HOME: "/nonexistent-home" },
    existsSyncImpl: () => false,
    runCommand: async () => ({
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: "agent-reach not found",
      errorCode: "ENOENT",
    }),
  });

  const report = await adapter.doctor();
  assert.equal(report.installed, false);
  assert.deepEqual(report.readyPlatforms, []);
  assert.equal(report.installGuide.license, "MIT");
  assert.ok(report.installGuide.commands.some((c) => c.includes("Agent-Reach")));
  assert.equal(report.channels.xiaohongshu.status, "unavailable");
  assert.equal(report.channels.bilibili.status, "unavailable");
  assert.equal(AGENT_REACH_INSTALL_GUIDE.homepage, "https://github.com/Panniantong/Agent-Reach");
});

test("AgentReachAdapter parses CLI doctor text/emoji and JSON outputs across platforms", async () => {
  const doctorText = [
    "Agent-Reach Doctor v0.8.2",
    "✅ Bilibili: ready (public API)",
    "✅ YouTube: ready (yt-dlp installed)",
    "⚠️ Xiaohongshu (小红书): not configured (cookie missing)",
    "✅ Reddit: OK",
    "❌ X/Twitter: unavailable (xreach missing)",
    "⚠️ Weibo (微博): needs login cookie",
    "✅ V2EX: ready",
    "✅ GitHub: ready (gh authenticated)",
    "✅ RSS: ready",
  ].join("\n");

  const parsedText = parseAgentReachDoctorOutput(doctorText);
  assert.equal(parsedText.bilibili.status, "ready");
  assert.equal(parsedText.youtube.status, "ready");
  assert.equal(parsedText.xiaohongshu.status, "not_configured");
  assert.equal(parsedText.reddit.status, "ready");
  assert.equal(parsedText.x.status, "unavailable");
  assert.equal(parsedText.weibo.status, "not_configured");
  assert.equal(parsedText.v2ex.status, "ready");
  assert.equal(parsedText.github.status, "ready");
  assert.equal(parsedText.rss.status, "ready");

  const parsedJson = parseAgentReachDoctorOutput(
    JSON.stringify({
      channels: {
        xiaohongshu: { status: "ready", detail: "cookie valid" },
        bilibili: { status: "ready" },
        twitter: { status: "not_configured", detail: "missing cookie" },
      },
    }),
  );
  assert.equal(parsedJson.xiaohongshu.status, "ready");
  assert.equal(parsedJson.bilibili.status, "ready");
  assert.equal(parsedJson.x.status, "not_configured");

  const adapter = new AgentReachAdapter({
    env: { UNAPP_AGENT_REACH_BIN: "/mock/bin/agent-reach" },
    existsSyncImpl: (p) => p === "/mock/bin/agent-reach",
    runCommand: async (_cmd, args) => {
      if (args[0] === "--version") {
        return { ok: true, exitCode: 0, stdout: "agent-reach 0.8.2\n", stderr: "" };
      }
      if (args[0] === "doctor") {
        return { ok: true, exitCode: 0, stdout: doctorText, stderr: "" };
      }
      if (args[0] === "search") {
        return {
          ok: true,
          exitCode: 0,
          stdout: JSON.stringify({
            items: [
              {
                id: "bv123",
                title: "降噪耳机实测对比",
                author: "数码实验室",
                url: "https://www.bilibili.com/video/BV123",
                summary: "实测四款主流主动降噪耳机",
                views: 52000,
              },
            ],
          }),
          stderr: "",
        };
      }
      if (args[0] === "read") {
        return {
          ok: true,
          exitCode: 0,
          stdout: JSON.stringify({
            title: "降噪耳机实测对比",
            author: "数码实验室",
            content: "完整评测正文内容",
          }),
          stderr: "",
        };
      }
      return { ok: false, exitCode: 1, stdout: "", stderr: "unknown" };
    },
  });

  const report = await adapter.doctor();
  assert.equal(report.installed, true);
  assert.equal(report.version, "0.8.2");
  assert.ok(report.readyPlatforms.includes("bilibili"));
  assert.ok(!report.readyPlatforms.includes("xiaohongshu"));

  const items = await adapter.search({ platform: "bilibili", query: "降噪耳机" });
  assert.equal(items.length, 1);
  assert.equal(items[0].source, "agent-reach");
  assert.equal(items[0].metrics?.views, 52000);

  await assert.rejects(
    () => adapter.read({ url: "http://127.0.0.1:4217/secret" }),
    /loopback/i,
  );
});

test("AppContentRouter uses Agent-Reach when ready and seamlessly falls back to BrowserBridgeManager otherwise", async () => {
  const agentReach = new AgentReachAdapter({
    env: { UNAPP_AGENT_REACH_BIN: "/mock/agent-reach" },
    existsSyncImpl: (p) => p === "/mock/agent-reach",
    runCommand: async (_cmd, args) => {
      if (args[0] === "--version") {
        return { ok: true, exitCode: 0, stdout: "0.9.0", stderr: "" };
      }
      if (args[0] === "doctor") {
        return {
          ok: true,
          exitCode: 0,
          stdout: "✅ Bilibili: ready\n⚠️ Xiaohongshu: not configured\n",
          stderr: "",
        };
      }
      if (args[0] === "search") {
        return {
          ok: true,
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: "b1",
              title: "B站高速快检结果",
              url: "https://www.bilibili.com/video/BV999",
              summary: "Agent-Reach fast path",
            },
          ]),
          stderr: "",
        };
      }
      return { ok: false, exitCode: 1, stdout: "", stderr: "fail" };
    },
  });

  const mockExec = new MockBrowserExecutor((cmd) => ({
    id: cmd.id,
    ok: true,
    data: {
      notes: [
        {
          noteId: "xhs-fallback-1",
          title: "小红书浏览器桥接回退结果",
          author: "探店达人",
          summary: "带登录态提取到的真实笔记",
          url: "https://www.xiaohongshu.com/explore/xhs-fallback-1",
          metrics: { likes: 420, collects: 180, comments: 32 },
        },
      ],
    },
    completedAt: new Date().toISOString(),
  }));

  const tempProfile = mkdtempSync(join(tmpdir(), "unapp-bb-router-"));
  try {
    const manager = new BrowserBridgeManager({
      config: { mode: "persistent-profile", profileDir: tempProfile },
      executor: mockExec,
    });
    const router = new AppContentRouter({ agentReach, browserBridge: manager });

    // Ready platform -> fast Agent-Reach path
    const biliRes = await router.search({ platform: "bilibili", query: "评测" });
    assert.equal(biliRes.status, "ok");
    assert.equal(biliRes.routing.engine, "agent-reach");
    assert.equal(biliRes.routing.fallbackUsed, false);
    assert.equal(mockExec.commands.length, 0);

    // Not-configured platform -> seamless fallback to BrowserBridgeManager
    const xhsRes = await router.search({ platform: "xiaohongshu", query: "上海咖啡" });
    assert.equal(xhsRes.status, "ok");
    assert.equal(xhsRes.routing.engine, "browser-bridge");
    assert.equal(xhsRes.routing.fallbackUsed, true);
    assert.match(xhsRes.routing.fallbackReason ?? "", /not_configured/);
    assert.equal(xhsRes.items.length, 1);
    assert.equal(xhsRes.items[0].source, "browser-bridge");
    assert.equal(mockExec.commands.length, 1);
  } finally {
    rmSync(tempProfile, { recursive: true, force: true });
  }
});

test("BrowserBridgeManager builds @playwright/mcp configs for all 3 modes, enforces profile outside git, and opens visible login window", async () => {
  const tempProfile = mkdtempSync(join(tmpdir(), "unapp-bb-profile-"));
  const spawned: Array<{ cmd: string; args: readonly string[] }> = [];
  try {
    // Rejects putting managed profile inside the git repo working tree
    assert.throws(
      () =>
        resolveManagedProfileDir({
          explicitProfileDir: resolve(process.cwd(), "unsafe-profile-in-repo"),
        }),
      /git repository/i,
    );

    // Cross-platform browser detection
    const macBrowsers = detectSystemBrowsers({
      platform: "darwin",
      env: {},
      existsSyncImpl: (p) =>
        p === "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ||
        p === "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    });
    assert.equal(macBrowsers.length, 2);
    assert.equal(macBrowsers[0].browser, "chrome");
    assert.equal(macBrowsers[1].browser, "edge");

    // CDP endpoint rejects remote non-loopback hosts by default
    assert.throws(() => validateCdpEndpoint("http://192.168.1.50:9222"), /loopback/i);
    assert.equal(validateCdpEndpoint("http://127.0.0.1:9222"), "http://127.0.0.1:9222");

    const manager = new BrowserBridgeManager({
      platform: "darwin",
      config: {
        mode: "persistent-profile",
        profileDir: tempProfile,
        cdpEndpoint: "http://127.0.0.1:9222",
      },
      existsSyncImpl: (p) =>
        p === "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      spawnImpl: (cmd, args) => {
        spawned.push({ cmd, args });
        return { pid: 43210, unref() {} };
      },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            Browser: "Chrome/132.0.0.0",
            webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/browser/abc",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch,
    });

    // Mode A config (@playwright/mcp --extension)
    const extCfg = manager.buildPlaywrightMcpConfig("extension");
    assert.equal(extCfg.license, "Apache-2.0");
    assert.ok(extCfg.args.includes("@playwright/mcp@latest"));
    assert.ok(extCfg.args.includes("--extension"));
    assert.equal(extCfg.metadata.playwrightExtensionCompatible, true);

    // Mode B config (@playwright/mcp --user-data-dir <dir>, never --isolated)
    const profCfg = manager.buildPlaywrightMcpConfig("persistent-profile");
    assert.ok(profCfg.args.includes("--user-data-dir"));
    assert.ok(profCfg.args.includes(tempProfile));
    assert.ok(!profCfg.args.includes("--isolated"));
    assert.ok(profCfg.args.includes("--executable-path"));

    // Mode C config (@playwright/mcp --cdp-endpoint)
    const cdpCfg = manager.buildPlaywrightMcpConfig("cdp-attach");
    assert.ok(cdpCfg.args.includes("--cdp-endpoint"));
    assert.ok(cdpCfg.args.includes("http://127.0.0.1:9222"));

    // One-click visible login window in Mode B
    const loginRes = await manager.openLoginWindow({ platform: "xiaohongshu" });
    assert.equal(loginRes.ok, true);
    assert.equal(loginRes.pid, 43210);
    assert.equal(loginRes.profileDir, tempProfile);
    assert.equal(spawned.length, 1);
    assert.ok(spawned[0].args.includes(`--user-data-dir=${tempProfile}`));
    assert.ok(spawned[0].args.includes("https://www.xiaohongshu.com/"));

    // Mode C CDP probe + login window
    const cdpLogin = await manager.openLoginWindow({
      platform: "taobao",
      mode: "cdp-attach",
    });
    assert.equal(cdpLogin.ok, true);
    assert.match(cdpLogin.instructions, /Chrome\/132/);
  } finally {
    rmSync(tempProfile, { recursive: true, force: true });
  }
});

test("ExtensionRelayServer enforces loopback Bearer token, rejects evil web origins, and relays extension commands", async (t) => {
  assert.throws(
    () => new ExtensionRelayServer({ host: "0.0.0.0" }),
    /127\.0\.0\.1/,
  );

  const relay = new ExtensionRelayServer({ host: "127.0.0.1", port: 0 });
  const started = await relay.start();
  t.after(async () => {
    await relay.stop();
  });

  assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(started.pairingToken.startsWith("unapp_bb_"));
  assert.notEqual(started.port, 4217);

  // 1. Missing token -> 401
  const noAuth = await fetch(`${started.url}/health`);
  assert.equal(noAuth.status, 401);

  // 2. Wrong token -> 401
  const badAuth = await fetch(`${started.url}/health`, {
    headers: { Authorization: "Bearer wrong_token" },
  });
  assert.equal(badAuth.status, 401);

  // 3. Evil web origin -> 403 even with valid token
  const evilOrigin = await fetch(`${started.url}/health`, {
    headers: {
      Authorization: `Bearer ${started.pairingToken}`,
      Origin: "https://evil.example.com",
    },
  });
  assert.equal(evilOrigin.status, 403);

  // 4. Valid chrome-extension:// origin + Bearer token -> register & full command roundtrip
  const extHeaders = {
    Authorization: `Bearer ${started.pairingToken}`,
    Origin: "chrome-extension://abcdefghijklmnop",
    "Content-Type": "application/json",
  };
  const regRes = await fetch(`${started.url}/extension/register`, {
    method: "POST",
    headers: extHeaders,
    body: JSON.stringify({
      sessionId: "ext-test-1",
      browserName: "Google Chrome",
      extensionVersion: "0.1.0",
    }),
  });
  assert.equal(regRes.status, 200);
  assert.equal(relay.listSessions().length, 1);

  // Transport-level Hard Payment Blocker refuses enqueueing payment commands
  await assert.rejects(
    () =>
      relay.executeCommand({
        id: "pay-cmd-1",
        type: "click_element",
        platform: "taobao",
        url: "https://cashiergtj.alipay.com/standard/lightpay/lightPayCashier.htm",
        payload: { label: "立即支付" },
        createdAt: new Date().toISOString(),
      }),
    HardPaymentBlockerError,
  );

  // Simulate extension polling while UnApp dispatches a safe extraction command
  const pollPromise = fetch(
    `${started.url}/extension/poll?sessionId=ext-test-1&timeoutMs=5000`,
    { headers: extHeaders },
  ).then((r) => r.json() as Promise<{ ok: boolean; command: BrowserBridgeCommand | null }>);

  const cmdPromise = relay.executeCommand({
    id: "safe-extract-1",
    type: "extract_page",
    platform: "xiaohongshu",
    url: "https://www.xiaohongshu.com/explore/abc",
    createdAt: new Date().toISOString(),
  });

  const polled = await pollPromise;
  assert.equal(polled.ok, true);
  assert.equal(polled.command?.id, "safe-extract-1");

  const postResult = await fetch(`${started.url}/extension/result`, {
    method: "POST",
    headers: extHeaders,
    body: JSON.stringify({
      id: "safe-extract-1",
      ok: true,
      data: { title: "实测笔记标题", content: "正文内容" },
    }),
  });
  assert.equal(postResult.status, 200);

  const finalResp = await cmdPromise;
  assert.equal(finalResp.ok, true);
  assert.equal(finalResp.data?.title, "实测笔记标题");
});

test("XiaohongshuWorkflow defaults to draft, intercepts unconfirmed/tampered publish, and allows single-use confirmed publish", async () => {
  const mockExec = new MockBrowserExecutor((cmd) => {
    if (cmd.type === "xhs_search_notes") {
      return {
        id: cmd.id,
        ok: true,
        data: {
          notes: [
            {
              noteId: "66aabbcc",
              title: "东京 5 天避坑实测攻略",
              author: "旅行笔记君",
              summary: "实测涩谷和浅草网红店，附排雷清单",
              coverUrl: "https://sns-img.xhscdn.com/cover.jpg",
              metrics: { likes: 1850, collects: 940, comments: 112 },
              hotComments: [
                { author: "路人甲", content: "第二家排队两小时，严重踩雷避坑！", likes: 88 },
                { author: "路人乙", content: "交通卡建议很实用", likes: 24 },
              ],
              url: "https://www.xiaohongshu.com/explore/66aabbcc",
            },
          ],
        },
        completedAt: new Date().toISOString(),
      };
    }
    if (cmd.type === "xhs_fill_draft") {
      return {
        id: cmd.id,
        ok: true,
        data: { draftSaved: true },
        completedAt: new Date().toISOString(),
      };
    }
    if (cmd.type === "xhs_click_publish") {
      return {
        id: cmd.id,
        ok: true,
        data: { published: true, noteUrl: "https://www.xiaohongshu.com/explore/new-1" },
        completedAt: new Date().toISOString(),
      };
    }
    return { id: cmd.id, ok: false, error: "unexpected", completedAt: new Date().toISOString() };
  });

  const manager = new BrowserBridgeManager({ executor: mockExec });
  const xhs = new XiaohongshuWorkflow({
    browserBridge: manager,
    confirmations: new ConfirmationTokenStore(),
  });

  // 1. Authenticated search + warning comment tagging
  const searchRes = await xhs.searchNotes({ query: "东京攻略" });
  assert.equal(searchRes.status, "ok");
  assert.equal(searchRes.notes.length, 1);
  assert.equal(searchRes.notes[0].metrics.collects, 940);
  assert.equal(searchRes.notes[0].hotComments[0].isWarning, true);
  assert.equal(searchRes.notes[0].hotComments[1].isWarning, false);

  // 2. Default mode === "draft" saves draft only and never clicks Publish
  const draftRes = await xhs.prepareOrPublishNote({
    title: "周末咖啡探店笔记",
    body: "实测三家社区独立咖啡馆的手冲体验。",
    tags: ["#上海咖啡", "探店"],
    imagePaths: ["/tmp/coffee-1.jpg"],
  });
  assert.equal(draftRes.status, "draft_saved");
  assert.equal(draftRes.preview.draftSaved, true);
  assert.equal(draftRes.preview.editable, true);
  assert.deepEqual(draftRes.preview.tags, ["上海咖啡", "探店"]);
  assert.ok(mockExec.commands.some((c) => c.type === "xhs_fill_draft"));
  assert.ok(!mockExec.commands.some((c) => c.type === "xhs_click_publish"));

  // 3. Unconfirmed publish attempt -> HARD INTERCEPT -> returns ActionConfirmCard payload
  const unconfirmed = await xhs.prepareOrPublishNote({
    title: "周末咖啡探店笔记",
    body: "实测三家社区独立咖啡馆的手冲体验。",
    tags: ["上海咖啡", "探店"],
    imagePaths: ["/tmp/coffee-1.jpg"],
    mode: "publish",
  });
  assert.equal(unconfirmed.status, "requires_confirmation");
  assert.equal(unconfirmed.tier, 2);
  assert.equal(unconfirmed.card.kind, "ActionConfirmCard");
  assert.ok(unconfirmed.confirmationToken.startsWith("unapp_confirm_"));
  assert.ok(!mockExec.commands.some((c) => c.type === "xhs_click_publish"));

  // 4. Tampered draft payload with previous token -> STILL INTERCEPTED
  const tampered = await xhs.prepareOrPublishNote({
    title: "被篡改的广告标题",
    body: "实测三家社区独立咖啡馆的手冲体验。",
    tags: ["上海咖啡", "探店"],
    imagePaths: ["/tmp/coffee-1.jpg"],
    mode: "publish",
    confirmed: true,
    confirmationToken: unconfirmed.confirmationToken,
  });
  assert.equal(tampered.status, "requires_confirmation");
  assert.ok(!mockExec.commands.some((c) => c.type === "xhs_click_publish"));

  // 5. Valid confirmed=true + matching token -> publishes once
  const published = await xhs.prepareOrPublishNote({
    title: "周末咖啡探店笔记",
    body: "实测三家社区独立咖啡馆的手冲体验。",
    tags: ["上海咖啡", "探店"],
    imagePaths: ["/tmp/coffee-1.jpg"],
    mode: "publish",
    confirmed: true,
    confirmationToken: unconfirmed.confirmationToken,
  });
  assert.equal(published.status, "published");
  assert.equal(published.noteUrl, "https://www.xiaohongshu.com/explore/new-1");
  assert.equal(
    mockExec.commands.filter((c) => c.type === "xhs_click_publish").length,
    1,
  );

  // 6. Token replay is blocked
  const replay = await xhs.prepareOrPublishNote({
    title: "周末咖啡探店笔记",
    body: "实测三家社区独立咖啡馆的手冲体验。",
    tags: ["上海咖啡", "探店"],
    imagePaths: ["/tmp/coffee-1.jpg"],
    mode: "publish",
    confirmed: true,
    confirmationToken: unconfirmed.confirmationToken,
  });
  assert.equal(replay.status, "requires_confirmation");

  // 7. Sensitive local file path is blocked
  await assert.rejects(
    () =>
      xhs.prepareOrPublishNote({
        title: "测试",
        body: "测试",
        imagePaths: ["/var/tmp/demo/.ssh/id_rsa.png"],
      }),
    /restricted|sensitive/i,
  );
});

test("EcommerceWorkflow compares Taobao & JD prices, stops at checkout preview, and HARD BLOCKS all payment attempts", async () => {
  const mockExec = new MockBrowserExecutor((cmd) => {
    if (cmd.type === "ecommerce_extract_product" && cmd.platform === "taobao") {
      return {
        id: cmd.id,
        ok: true,
        data: {
          itemId: "tb-1001",
          title: "降噪耳机 Pro 蓝牙5.4",
          shopName: "官方旗舰店",
          price: 1299,
          couponPrice: 1099,
          skus: [
            { skuId: "s1", label: "曜石黑 / 标配", attributes: { 颜色: "曜石黑" }, price: 1099, inStock: true },
            { skuId: "s2", label: "月光银 / 标配", attributes: { 颜色: "月光银" }, price: 1129, inStock: true },
          ],
          reviewSummary: {
            positiveRate: "98%",
            totalCount: 3200,
            highlights: ["降噪强", "续航久"],
            sampleReviews: [{ author: "买家A", rating: 3, content: "夏天戴久了有点闷热，谨慎考虑避坑" }],
          },
        },
        completedAt: new Date().toISOString(),
      };
    }
    if (cmd.type === "ecommerce_extract_product" && cmd.platform === "jd") {
      return {
        id: cmd.id,
        ok: true,
        data: {
          itemId: "jd-2002",
          title: "降噪耳机 Pro 京东自营",
          shopName: "京东自营旗舰店",
          price: 1249,
          couponPrice: 1049,
          skus: [
            { skuId: "j1", label: "曜石黑", attributes: { 颜色: "曜石黑" }, price: 1049, inStock: true },
          ],
          reviewSummary: {
            positiveRate: "99%",
            totalCount: 8400,
            highlights: ["次日达", "售后省心"],
            sampleReviews: [],
          },
        },
        completedAt: new Date().toISOString(),
      };
    }
    if (cmd.type === "ecommerce_add_to_cart") {
      return {
        id: cmd.id,
        ok: true,
        data: {
          url: "https://cart.jd.com/cart_index",
          itemTitle: "降噪耳机 Pro 京东自营",
          selectedSku: "曜石黑",
        },
        completedAt: new Date().toISOString(),
      };
    }
    if (cmd.type === "ecommerce_checkout_preview") {
      return {
        id: cmd.id,
        ok: true,
        data: {
          url: "https://trade.jd.com/shopping/order/getOrderInfo.action",
          itemTitle: "降噪耳机 Pro 京东自营",
          selectedSku: "曜石黑",
          shippingAddressMasked: "上海市浦东新区**** 138****8899",
          subtotalText: "¥1249",
          discountText: "-¥200",
          payableAmountText: "¥1049",
        },
        completedAt: new Date().toISOString(),
      };
    }
    return { id: cmd.id, ok: false, error: "unexpected", completedAt: new Date().toISOString() };
  });

  const manager = new BrowserBridgeManager({ executor: mockExec });
  const ecom = new EcommerceWorkflow({ browserBridge: manager });

  // 1. Multi-platform price comparison picks lowest post-coupon deal (JD ¥1049 < Taobao ¥1099)
  const cmp = await ecom.compareProducts({
    items: [
      { url: "https://detail.tmall.com/item.htm?id=1001" },
      { url: "https://item.jd.com/2002.html" },
    ],
  });
  assert.equal(cmp.status, "ok");
  assert.equal(cmp.products.length, 2);
  assert.equal(cmp.bestDeal?.platform, "jd");
  assert.equal(cmp.bestDeal?.effectivePrice, 1049);

  // 2. Safe add to cart & checkout preview (stops before payment)
  const cartRes = await ecom.addToCartOrCheckoutPreview({
    platform: "jd",
    url: "https://item.jd.com/2002.html",
    skuId: "j1",
    skuLabel: "曜石黑",
    quantity: 1,
    stage: "add_to_cart",
  });
  assert.equal(cartRes.status, "cart_added");
  assert.equal(cartRes.paymentStoppedAtCheckout, true);

  const previewRes = await ecom.addToCartOrCheckoutPreview({
    platform: "jd",
    url: "https://item.jd.com/2002.html",
    skuId: "j1",
    skuLabel: "曜石黑",
    quantity: 1,
    stage: "checkout_preview",
  });
  assert.equal(previewRes.status, "checkout_preview_ready");
  assert.equal(previewRes.payableAmountText, "¥1049");
  assert.match(previewRes.paymentBlockedNoticeZh, /支付红线/);

  // 3. HARD PAYMENT BLOCKER: every payment attempt throws HardPaymentBlockerError BEFORE reaching executor
  const countBefore = mockExec.commands.length;
  const forbiddenCases = [
    { label: "立即支付", url: "https://trade.jd.com/order" },
    { label: "提交付款", url: "https://buy.taobao.com/auction/order" },
    { label: "开通并免密支付", url: "https://buy.taobao.com/auction/order" },
    { label: "请输入6位支付密码", url: "https://trade.jd.com/order" },
    { label: "Confirm Payment", url: "https://item.jd.com/2002.html" },
    { selector: "#cashier-pay-btn", url: "https://trade.jd.com/order" },
    { label: "确认", url: "https://cashier.jd.com/payment/pay.action" },
    { label: "确认", url: "https://cashiergtj.alipay.com/standard/lightpay/lightPayCashier.htm" },
  ];

  for (const c of forbiddenCases) {
    assert.throws(
      () => assertNotPaymentAction({ ...c, isMutating: true }),
      HardPaymentBlockerError,
      `Expected HardPaymentBlockerError for ${JSON.stringify(c)}`,
    );
    await assert.rejects(
      () =>
        ecom.executeGuardedPageAction({
          platform: "jd",
          url: c.url,
          action: "click_element",
          targetLabel: c.label,
          targetSelector: c.selector,
        }),
      HardPaymentBlockerError,
    );
  }
  assert.equal(
    mockExec.commands.length,
    countBefore,
    "Blocked payment attempts must NEVER dispatch any browser command",
  );

  // Execution policy classifier returns hard deny for payment actions
  const policyVerdict = classifyBrowserBridgeAction({
    toolName: "app_ecommerce_cart_checkout",
    args: {
      platform: "taobao",
      url: "https://buy.taobao.com/confirm",
      stage: "checkout_preview",
      targetLabel: "立即支付",
    },
  });
  assert.equal(policyVerdict?.decision, "deny");
  assert.equal(policyVerdict?.tier, "deny");
});

test("Login wall, QR scan, and slider/CAPTCHA challenges immediately trigger human_handoff_required (never bypassed)", async () => {
  // Direct detector checks
  const xhsQr = detectHumanHandoff({
    url: "https://www.xiaohongshu.com/search_result?keyword=test",
    title: "小红书",
    text: "请使用小红书 App 扫码登录查看更多精彩内容",
  });
  assert.equal(xhsQr?.status, "human_handoff_required");
  assert.equal(xhsQr?.platform, "xiaohongshu");
  assert.equal(xhsQr?.reason, "qr_login");

  const tbSlider = detectHumanHandoff({
    url: "https://sec.taobao.com/query.htm?action=punish",
    title: "安全验证",
    text: "请向右滑动完成验证以继续访问",
  });
  assert.equal(tbSlider?.status, "human_handoff_required");
  assert.equal(tbSlider?.platform, "taobao");
  assert.equal(tbSlider?.reason, "slider_verify");

  const jdLogin = detectHumanHandoff({
    url: "https://passport.jd.com/new/login.aspx?ReturnUrl=https://item.jd.com/123.html",
    title: "京东-欢迎登录",
    text: "京东 App 扫码登录",
  });
  assert.equal(jdLogin?.status, "human_handoff_required");
  assert.equal(jdLogin?.platform, "jd");

  // End-to-end through BrowserBridgeManager & EcommerceWorkflow
  const sliderExec = new MockBrowserExecutor((cmd) => ({
    id: cmd.id,
    ok: true,
    pageSnapshot: {
      url: "https://sec.taobao.com/baxia/verify",
      title: "淘宝安全验证",
      text: "访问异常，请拖动滑块完成拼图验证",
    },
    completedAt: new Date().toISOString(),
  }));

  const manager = new BrowserBridgeManager({ executor: sliderExec });
  const ecom = new EcommerceWorkflow({ browserBridge: manager });
  const res = await ecom.inspectProduct({
    url: "https://item.taobao.com/item.htm?id=999",
  });
  assert.ok("status" in res && res.status === "human_handoff_required");
  assert.equal(res.platform, "taobao");
  assert.equal(res.reason, "slider_verify");
  assert.equal(res.loginOrVerifyUrl, "https://sec.taobao.com/baxia/verify");
});

test("MCP Server & Standalone Registry expose all browser bridge tools with end-to-end safety enforcement", async (t) => {
  assert.equal(BROWSER_BRIDGE_PLUGIN_DESCRIPTORS.length, 4);
  assert.equal(BROWSER_BRIDGE_MCP_TOOL_NAMES.length, 10);

  const mockExec = new MockBrowserExecutor((cmd) => ({
    id: cmd.id,
    ok: true,
    data: { draftSaved: true },
    completedAt: new Date().toISOString(),
  }));

  const agentReach = new AgentReachAdapter({
    existsSyncImpl: () => false,
    runCommand: async () => ({
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: "not installed",
      errorCode: "ENOENT",
    }),
  });

  const tempProfile = mkdtempSync(join(tmpdir(), "unapp-bb-mcp-"));
  const browserBridge = new BrowserBridgeManager({
    config: { mode: "persistent-profile", profileDir: tempProfile },
    executor: mockExec,
  });

  const { server } = createBrowserBridgeMcpServer({
    agentReach,
    browserBridge,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  t.after(async () => {
    await client.close();
    await server.close();
    rmSync(tempProfile, { recursive: true, force: true });
  });

  const listed = await client.listTools();
  const names = listed.tools.map((tool) => tool.name).sort();
  for (const expected of BROWSER_BRIDGE_MCP_TOOL_NAMES) {
    assert.ok(names.includes(expected), `Missing MCP tool "${expected}"`);
  }

  // Call agent_reach_doctor
  const docRes = await client.callTool({ name: "agent_reach_doctor", arguments: {} });
  const docParsed = JSON.parse(
    ((docRes.content as Array<{ text: string }>)[0]?.text) || "{}",
  );
  assert.equal(docParsed.ok, true);
  assert.equal(docParsed.report.installed, false);

  // Call app_xiaohongshu_note with mode="publish" without confirmation -> intercepted
  const pubRes = await client.callTool({
    name: "app_xiaohongshu_note",
    arguments: {
      title: "测试发布拦截",
      body: "正文内容",
      mode: "publish",
    },
  });
  const pubParsed = JSON.parse(
    ((pubRes.content as Array<{ text: string }>)[0]?.text) || "{}",
  );
  assert.equal(pubParsed.status, "requires_confirmation");
  assert.equal(pubParsed.card.kind, "ActionConfirmCard");

  // Call app_ecommerce_cart_checkout with payment control -> hard blocked with isError=true
  const payRes = await client.callTool({
    name: "app_ecommerce_cart_checkout",
    arguments: {
      platform: "taobao",
      url: "https://buy.taobao.com/auction/confirm",
      stage: "checkout_preview",
      targetLabel: "免密支付",
    },
  });
  assert.equal(payRes.isError, true);
  assert.match(
    ((payRes.content as Array<{ text: string }>)[0]?.text) || "",
    /Hard Payment Blocker/i,
  );
});

test("Chrome/Edge Manifest V3 companion extension manifest & scripts are valid and zero-dependency", () => {
  const extDir = resolve(process.cwd(), "extensions", "unapp-browser-bridge");
  const manifest = JSON.parse(
    readFileSync(join(extDir, "manifest.json"), "utf8"),
  ) as {
    manifest_version: number;
    permissions: string[];
    host_permissions: string[];
    background: { service_worker: string };
    content_scripts: Array<{ js: string[] }>;
  };

  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.host_permissions.includes("http://127.0.0.1/*"));
  assert.equal(manifest.background.service_worker, "background.js");
  assert.deepEqual(manifest.content_scripts[0].js, ["content.js"]);

  // Verify JS syntax cleanly with `node --check`
  for (const script of ["background.js", "content.js", "popup.js"]) {
    execFileSync(process.execPath, ["--check", join(extDir, script)], {
      stdio: "pipe",
    });
  }

  // Verify defense-in-depth guards exist in extension scripts
  const bgSource = readFileSync(join(extDir, "background.js"), "utf8");
  const contentSource = readFileSync(join(extDir, "content.js"), "utf8");
  assert.match(bgSource, /Authorization:\s*`Bearer \$\{config\.pairingToken\}`/);
  assert.match(bgSource, /Hard Payment Blocker/);
  assert.match(contentSource, /human_handoff_required/);
  assert.match(contentSource, /Hard Payment Blocker/);
});
