import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_STAGE2A_PORT?.trim() || "4417");
const ORIGIN = `http://127.0.0.1:${PORT}`;

async function waitForServer(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for isolated Stage 2A server at ${url}`);
}

function apiHeaders(json = false): Record<string, string> {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    Origin: ORIGIN,
    "Sec-Fetch-Site": "same-origin",
    "X-Personal-Agent": "1",
  };
}

function formatSseEvents(events: Array<Record<string, unknown>>): string {
  return events
    .map((ev) => `event: ${String(ev.type)}\ndata: ${JSON.stringify(ev)}\n\n`)
    .join("");
}

test.describe("Stage 2A: Cross-App Access Service Market, Outbound Confirmation Gate & Hard Payment Blocker", () => {
  let serverProc: ChildProcess | null = null;
  let tempDir = "";

  test.beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "unapp-stage2a-e2e-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tempDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tempDir, "runtime.json"),
      UNAPP_RUNTIME_CONFIG_PATH: join(tempDir, "runtime.json"),
      UNAPP_VAULT_DIR: join(tempDir, "vault"),
      UNAPP_VAULT_DISABLE: "1",
      UNAPP_BROWSER_PROFILE_DIR: join(tempDir, "browser-profile"),
      UNAPP_COMPUTER_USE_MOCK: "1",
      OPENUI_TELEMETRY_DISABLED: "1",
      DO_NOT_TRACK: "1",
    };
    delete childEnv.UNAPP_ENABLE_TEST_DEMO;

    serverProc = spawn(
      process.execPath,
      [
        join(process.cwd(), "node_modules", "vite", "bin", "vite.js"),
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        String(PORT),
        "--strictPort",
      ],
      {
        cwd: process.cwd(),
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    await waitForServer(`${ORIGIN}/api/workspace/status`);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 350));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  async function openCleanApp(page: Page, tag: string) {
    await page.addInitScript(() => {
      try {
        localStorage.setItem("unapp.lang.v1", "en");
      } catch {
        /* ignore */
      }
    });
    await page.goto(`${ORIGIN}/?scope=s2a-${tag}-${Date.now()}`, {
      waitUntil: "networkidle",
    });
    await expect(page.locator("[data-pa]").first()).toBeVisible({
      timeout: 15_000,
    });
  }

  test("Service Market displays P0 Browser Bridge, Agent-Reach, IM & macOS Native plugins with live status probes and zero jargon", async ({
    page,
  }) => {
    await openCleanApp(page, "market");

    // Open Settings -> Service Market tab
    await page.locator("[data-settings-trigger]").first().click();
    await page.locator("[data-settings-tab-btn='connections']").click();

    const panel = page.locator("[data-service-store]").first();
    await expect(panel).toBeVisible({ timeout: 10_000 });
    expect(await panel.locator("[data-plugin-card]").count()).toBeGreaterThanOrEqual(36);

    // Verify new Stage 2A plugins are mounted and searchable
    const searchInput = panel.locator("[data-service-search]").first();
    await searchInput.fill("Logged-In Browser Bridge");
    const bridgeCard = panel.locator("[data-plugin-card='authenticated-browser-bridge']");
    await expect(bridgeCard).toBeVisible();

    // Expand Logged-In Browser Bridge -> verifies live /api/app-access/status telemetry
    await bridgeCard.locator("[data-plugin-configure-btn='authenticated-browser-bridge']").click();
    const bridgeStatus = panel.locator("[data-browser-bridge-status='authenticated-browser-bridge']");
    await expect(bridgeStatus).toBeVisible({ timeout: 10_000 });
    await expect(bridgeStatus).toContainText("unapp-browser-bridge");
    await expect(bridgeStatus.locator("[data-open-login-platform='xiaohongshu']")).toBeVisible();
    await expect(bridgeStatus.locator("[data-open-login-platform='taobao']")).toBeVisible();
    await expect(bridgeStatus.locator("[data-open-login-platform='jd']")).toBeVisible();

    // Search & expand Agent-Reach Fast Reader -> verifies doctor status UI
    await searchInput.fill("Multi-Site Fast Reader");
    const reachCard = panel.locator("[data-plugin-card='agent-reach-cli']");
    await expect(reachCard).toBeVisible();
    await reachCard.locator("[data-plugin-configure-btn='agent-reach-cli']").click();
    await expect(panel.locator("[data-agent-reach-doctor]")).toBeVisible({ timeout: 10_000 });
    await expect(panel.locator("[data-agent-reach-refresh]")).toBeVisible();

    // Search Feishu / Lark Messaging -> verifies encrypted credential form + outbound safety hint
    await searchInput.fill("Feishu / Lark Messaging");
    const feishuCard = panel.locator("[data-plugin-card='feishu-lark-connector']");
    await expect(feishuCard).toBeVisible();
    await feishuCard.locator("[data-plugin-configure-btn='feishu-lark-connector']").click();
    await expect(panel.locator("[data-plugin-config='feishu-lark-connector']")).toBeVisible();
    await expect(panel.locator("[data-plugin-config='feishu-lark-connector']")).toContainText(
      "confirmation card",
    );

    // Search Apple Messages (macOS Native) -> verifies native status widget
    await searchInput.fill("Apple Messages");
    const imsgCard = panel.locator("[data-plugin-card='apple-imessage']");
    await expect(imsgCard).toBeVisible();

    // Ensure zero legacy PApp / jargon leaked into visible panel text
    const panelText = (await panel.textContent()) ?? "";
    expect(panelText).not.toMatch(/\bPApp\b|轻应用|\bJXA\b|\bOAuth\b/);
  });

  test("Outbound Feishu message & Xiaohongshu publish enforce Tier 2 ActionConfirmCard on canvas and HardPaymentBlocker rejects payment with 403", async ({
    page,
  }) => {
    await openCleanApp(page, "gates");

    // 1. Verify HardPaymentBlocker returns HTTP 403 HARD_PAYMENT_BLOCKED on isolated host API
    const payRes = await page.request.post(`${ORIGIN}/api/app-access/browser/tool`, {
      headers: apiHeaders(true),
      data: {
        taskId: "e2e-pay-guard",
        tool: "app_ecommerce_cart_checkout",
        args: {
          platform: "taobao",
          url: "https://item.taobao.com/item.htm?id=99887766",
          stage: "checkout_preview",
          targetLabel: "立即支付",
        },
      },
    });
    expect(payRes.status()).toBe(403);
    const payJson = (await payRes.json()) as Record<string, unknown>;
    expect(payJson.blocked).toBe(true);
    expect(payJson.code).toBe("HARD_PAYMENT_BLOCKED");

    // 2. Submit real unconfirmed Xiaohongshu publish -> creates Tier 2 proposal on live server
    const xhsRes = await page.request.post(`${ORIGIN}/api/app-access/browser/tool`, {
      headers: apiHeaders(true),
      data: {
        taskId: "e2e-xhs-publish",
        tool: "app_xiaohongshu_note",
        args: {
          title: "Weekend Coffee Guide",
          body: "Five quiet pour-over spots with zero queues.",
          tags: ["coffee", "weekend"],
          mode: "publish",
        },
      },
    });
    expect(xhsRes.status()).toBe(200);
    const xhsJson = (await xhsRes.json()) as {
      status: string;
      tier: number;
      proposal: { proposalId: string; runId: string };
    };
    expect(xhsJson.status).toBe("requires_approval");
    expect(xhsJson.tier).toBe(2);
    const xhsProposalId = xhsJson.proposal.proposalId;

    // 3. Submit real unconfirmed Feishu outbound message -> creates Tier 2 proposal
    const feishuRes = await page.request.post(`${ORIGIN}/api/app-access/im/tool`, {
      headers: apiHeaders(true),
      data: {
        taskId: "e2e-feishu-send",
        tool: "feishu.send_message",
        args: {
          recipientId: "oc_product_team",
          recipientDisplayName: "Product Engineering Group",
          text: "Weekly release checklist is ready for review.",
        },
      },
    });
    expect(feishuRes.status()).toBe(200);
    const feishuJson = (await feishuRes.json()) as {
      status: string;
      tier: number;
      proposal: { proposalId: string; runId: string };
    };
    expect(feishuJson.status).toBe("requires_approval");
    expect(feishuJson.tier).toBe(2);
    const feishuProposalId = feishuJson.proposal.proposalId;

    // 4. Stream an OpenUI Canvas containing both ActionConfirmCards bound to the real live proposals
    const program = [
      `root = Canvas("Cross-App Drafts & Confirmations", [xhsCard, imCard], "Review and edit drafts before any external send or publish", "warm-amber")`,
      `xhsCard = ActionConfirmCard(${JSON.stringify(xhsProposalId)}, "Publish Xiaohongshu Note", "Review title and body before publishing publicly.", [xf1, xf2], "app_xiaohongshu_note", "high", "Confirm & Publish")`,
      `xf1 = ActionField("title", "Title", "Weekend Coffee Guide", true, false)`,
      `xf2 = ActionField("body", "Content", "Five quiet pour-over spots with zero queues.", true, true)`,
      `imCard = ActionConfirmCard(${JSON.stringify(feishuProposalId)}, "Send Feishu Message", "Verify target group before sending.", [if1, if2], "feishu.send_message", "high", "Confirm & Send")`,
      `if1 = ActionField("recipientDisplayName", "Recipient or Chat", "Product Engineering Group", false, false)`,
      `if2 = ActionField("text", "Message", "Weekly release checklist is ready for review.", true, true)`,
    ].join("\n");

    await page.route("**/api/intent/stream**", async (route) => {
      const bodyRaw = route.request().postData() ?? "{}";
      let surfaceId = "e2e-xhs-publish";
      let runId = `run-s2a-${Date.now()}`;
      let baseRevision = 0;
      try {
        const parsed = JSON.parse(bodyRaw) as {
          stream?: { surfaceId?: string; runId?: string; baseRevision?: number };
        };
        if (parsed.stream?.surfaceId) surfaceId = parsed.stream.surfaceId;
        if (parsed.stream?.runId) runId = parsed.stream.runId;
        if (typeof parsed.stream?.baseRevision === "number") {
          baseRevision = parsed.stream.baseRevision;
        }
      } catch {
        /* ignore */
      }
      await route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        body: formatSseEvents([
          {
            type: "start",
            runId,
            surfaceId,
            baseRevision,
            seq: 1,
            mode: "create",
            provider: "codex",
          },
          {
            type: "text_delta",
            runId,
            surfaceId,
            baseRevision,
            seq: 2,
            delta: program,
          },
          {
            type: "commit",
            runId,
            surfaceId,
            baseRevision,
            seq: 3,
            openuiProgram: program,
            title: "Cross-App Drafts & Confirmations",
          },
        ]),
      });
    });

    const input = page.locator("[data-pa]").first();
    await input.fill("Prepare my Xiaohongshu post and Feishu update for review");
    await input.press("Enter");

    const xhsCardEl = page.locator(`[data-action-confirm-card="${xhsProposalId}"]`);
    const imCardEl = page.locator(`[data-action-confirm-card="${feishuProposalId}"]`);
    await expect(xhsCardEl).toBeVisible({ timeout: 15_000 });
    await expect(imCardEl).toBeVisible({ timeout: 15_000 });

    // Editable draft field on XHS card works inline
    const titleInput = xhsCardEl.locator("[data-action-input='title']");
    await expect(titleInput).toHaveValue("Weekend Coffee Guide");
    await titleInput.fill("Weekend Kyoto Coffee Guide");

    // Verified recipient on Feishu card is rendered read-only (non-editable)
    await expect(imCardEl).toContainText("Product Engineering Group");
    await expect(imCardEl.locator("[data-action-input='recipientDisplayName']")).toHaveCount(0);

    // Reject both cards -> settles cleanly to rejected without external dispatch
    await xhsCardEl.locator(`[data-action-reject="${xhsProposalId}"]`).click();
    await expect(xhsCardEl).toHaveAttribute("data-approval-status", "rejected", {
      timeout: 10_000,
    });

    await imCardEl.locator(`[data-action-reject="${feishuProposalId}"]`).click();
    await expect(imCardEl).toHaveAttribute("data-approval-status", "rejected", {
      timeout: 10_000,
    });
  });
});
