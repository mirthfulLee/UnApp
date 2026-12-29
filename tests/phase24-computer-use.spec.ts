import { test, expect, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_PHASE24_PORT?.trim() || "4399");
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
  throw new Error(`Timed out waiting for isolated server at ${url}`);
}

function formatSseEvents(events: Array<Record<string, unknown>>): string {
  return events
    .map((ev) => `event: ${String(ev.type)}\ndata: ${JSON.stringify(ev)}\n\n`)
    .join("");
}

function apiHeaders(json = false): Record<string, string> {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    Origin: ORIGIN,
    "Sec-Fetch-Site": "same-origin",
    "X-Personal-Agent": "1",
  };
}

function buildComputerUseCanvasProgram(opts: {
  sessionId: string;
  appName: string;
  windowTitle: string;
  frameUrl: string;
  proposalId: string;
  runId: string;
}): string {
  return [
    `root = Canvas("WeChat Draft & Send", [vp, prog, confirm], "Accessibility-first background control · ready for your confirmation", "ocean-indigo")`,
    `vp = ComputerUseViewport(${JSON.stringify(opts.sessionId)}, ${JSON.stringify(opts.appName)}, ${JSON.stringify(opts.windowTitle)}, "active", "set_value: Message input", "verified", ${JSON.stringify(opts.frameUrl)}, "Draft filled in background and verified via read-back.")`,
    `prog = TaskProgress("Send WeChat Follow-up", [s1, s2, s3], "waiting_approval", ${JSON.stringify(opts.runId)}, "Waiting for your confirmation before clicking Send Message.")`,
    `s1 = TaskStep("s1", "Inspect WeChat Accessibility tree", "done", "Found Message input & Send Message", "0.2s")`,
    `s2 = TaskStep("s2", "Fill draft message in background", "done", "Verified ✓", "0.3s")`,
    `s3 = TaskStep("s3", "Click Send Message", "waiting_approval", "Confirm below to send")`,
    `confirm = ActionConfirmCard(${JSON.stringify(opts.proposalId)}, "Click Send Message in WeChat", "This will send your drafted message to Alex Chen in WeChat.", [f1, f2], "computer_use.click_element", "high", "Confirm & Send", ${JSON.stringify(opts.frameUrl)}, "Send Message")`,
    `f1 = ActionField("app", "Application", "WeChat", false, false)`,
    `f2 = ActionField("elementLabel", "Target control", "Send Message", false, false)`,
  ].join("\n");
}

test.describe("Phase 24: Cross-Platform Computer Use, Human Takeover, Emergency Stop & OpenUI ComputerUseViewport", () => {
  let serverProc: ChildProcess | null = null;
  let tempDir = "";

  test.beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "unapp-phase24-e2e-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tempDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG_PATH: join(tempDir, "runtime.json"),
      UNAPP_COMPUTER_USE_MOCK: "1",
      UNAPP_VAULT_DISABLE: "1",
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

  async function openCleanApp(page: Page, scopeTag: string) {
    await page.addInitScript(() => {
      try {
        localStorage.setItem("unapp.lang.v1", "en");
      } catch {
        /* ignore */
      }
    });
    await page.goto(`${ORIGIN}/?scope=p24-${scopeTag}-${Date.now()}`, {
      waitUntil: "networkidle",
    });
    await expect(page.locator("[data-pa]").first()).toBeVisible({
      timeout: 15_000,
    });
  }

  async function installLiveBackedComputerUseStream(page: Page) {
    await page.route("**/api/intent/stream*", async (route: Route) => {
      const req = route.request();
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(req.postData() || "{}");
      } catch {
        /* ignore */
      }
      const text = String(body.text || "");
      const streamMeta =
        (body.stream as Record<string, unknown> | undefined) ?? {};
      const surfaceId = String(streamMeta.surfaceId || "surf-" + Date.now());
      const runId = String(
        streamMeta.runId || "run-" + Math.random().toString(36).slice(2, 8),
      );
      const baseRevision = Number(streamMeta.baseRevision ?? 0);

      if (/wechat|notes|safari|computer|send|draft/i.test(text)) {
        const sessionId = `cu_sess_${Math.random().toString(36).slice(2, 10)}`;

        // 1. Run REAL Tier 1 background draft entry on isolated mock WeChat window!
        const draftRes = await fetch(`${ORIGIN}/api/computer-use/act`, {
          method: "POST",
          headers: apiHeaders(true),
          body: JSON.stringify({
            action: "set_value",
            app: "WeChat",
            windowId: "win_wechat_1",
            elementIndex: 1,
            elementLabel: "Message input",
            value: "Hi Alex, sending the Q2 agenda now.",
            taskId: surfaceId,
            sessionId,
          }),
        });
        const draftData = (await draftRes.json()) as {
          ok?: boolean;
          status?: string;
          result?: {
            verification?: string;
            frame?: { url: string };
            session?: { sessionId: string; windowTitle?: string };
          };
        };
        if (!draftRes.ok || draftData.status !== "executed") {
          throw new Error(
            `Expected Tier 1 draft fill executed, got ${draftRes.status}: ${JSON.stringify(draftData)}`,
          );
        }

        const frameUrl =
          draftData.result?.frame?.url ||
          "/api/computer-use/screenshots/cu_frame_missing";

        // 2. Submit REAL Tier 2 Send Message action -> pauses for ActionConfirmCard approval!
        const sendRes = await fetch(`${ORIGIN}/api/computer-use/act`, {
          method: "POST",
          headers: apiHeaders(true),
          body: JSON.stringify({
            action: "click_element",
            app: "WeChat",
            windowId: "win_wechat_1",
            elementIndex: 3,
            elementLabel: "Send Message",
            taskId: surfaceId,
            runId,
            sessionId,
            previewFrameUrl: frameUrl,
            title: "Click Send Message in WeChat",
            summary:
              "This will send your drafted message to Alex Chen in WeChat.",
          }),
        });
        const sendData = (await sendRes.json()) as {
          ok?: boolean;
          status?: string;
          proposal?: { proposalId: string; runId: string };
        };
        if (!sendRes.ok || !sendData.proposal) {
          throw new Error(
            `Expected Tier 2 requires_approval, got ${sendRes.status}: ${JSON.stringify(sendData)}`,
          );
        }

        const program = buildComputerUseCanvasProgram({
          sessionId,
          appName: "WeChat",
          windowTitle: "WeChat — Alex Chen",
          frameUrl,
          proposalId: sendData.proposal.proposalId,
          runId: sendData.proposal.runId,
        });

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
              type: "task_approval_required",
              runId,
              surfaceId,
              baseRevision,
              seq: 2,
              taskId: surfaceId,
              proposal: sendData.proposal,
            },
            {
              type: "text_delta",
              runId,
              surfaceId,
              baseRevision,
              seq: 3,
              delta: program,
            },
            {
              type: "commit",
              runId,
              surfaceId,
              baseRevision,
              seq: 4,
              openuiProgram: program,
              title: "WeChat Draft & Send",
            },
          ]),
        });
        return;
      }

      const md = "# Quick Note\n\nReady for another task.";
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
          { type: "text_delta", runId, surfaceId, baseRevision, seq: 2, delta: md },
          {
            type: "commit",
            runId,
            surfaceId,
            baseRevision,
            seq: 3,
            markdown: md,
            title: "Quick Note",
          },
        ]),
      });
    });
  }

  test("1. Settings Computer Use defaults OFF, checks permissions passively, and persists allowlist edits", async ({
    page,
  }) => {
    await openCleanApp(page, "t1");

    await page.locator("[data-settings-trigger]").first().click();
    await page.locator("[data-settings-tab-btn='computer-use']").click();
    await expect(page.locator("[data-computer-use-settings]")).toBeVisible({
      timeout: 10_000,
    });

    // Default OFF & passive mock permission check granted
    const toggle = page.locator("[data-settings-computer-use-toggle]");
    await expect(toggle).not.toBeChecked();
    await expect(page.locator("[data-cu-perm-ax='granted']")).toBeVisible({
      timeout: 8_000,
    });

    // Enable Computer Use and add WeChat to allowlist
    await toggle.click();
    await expect(toggle).toBeChecked({ timeout: 8_000 });

    await page.locator("[data-cu-add-app-input]").fill("WeChat");
    await page.locator("[data-cu-add-app-btn]").click();
    await expect(
      page.locator("[data-cu-allowed-app-chip='WeChat']"),
    ).toBeVisible({ timeout: 8_000 });

    // Reload and verify persistence
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("[data-settings-trigger]").first().click();
    await page.locator("[data-settings-tab-btn='computer-use']").click();
    await expect(
      page.locator("[data-settings-computer-use-toggle]"),
    ).toBeChecked({ timeout: 8_000 });
    await expect(
      page.locator("[data-cu-allowed-app-chip='WeChat']"),
    ).toBeVisible({ timeout: 8_000 });
  });

  test("2. Multi-step ComputerUseViewport, live banner, Take over -> Resume refresh & Tier 2 Send confirmation", async ({
    page,
  }) => {
    await installLiveBackedComputerUseStream(page);
    await openCleanApp(page, "t2");

    // Trigger multi-step WeChat GUI task
    const composer = page.locator("[data-pa]").first();
    await composer.fill("Draft and send a WeChat message to Alex");
    await composer.press("Enter");

    // 1. Live Computer Use banner + ComputerUseViewport render window thumbnail & Verified badge
    const viewport = page.locator("[data-computer-use-viewport]").first();
    await expect(viewport).toBeVisible({ timeout: 15_000 });
    await expect(viewport.locator("[data-cu-verification='verified']")).toContainText(
      "Verified ✓",
    );
    await expect(viewport.locator("[data-cu-frame-box] img")).toBeVisible();

    const banner = page.locator("[data-computer-use-banner]").first();
    await expect(banner).toBeVisible({ timeout: 10_000 });

    // 2. Click Take over -> session pauses in takeover state
    await viewport.locator("[data-cu-action='takeover']").click();
    await expect(viewport).toHaveAttribute("data-cu-status", "takeover", {
      timeout: 8_000,
    });
    await expect(banner).toHaveAttribute("data-cu-banner-status", "takeover", {
      timeout: 8_000,
    });

    // 3. Click Resume -> backend re-inspects & refreshes window frame
    await viewport.locator("[data-cu-action='resume']").click();
    await expect(viewport).toHaveAttribute("data-cu-status", "active", {
      timeout: 8_000,
    });

    // 4. Tier 2 ActionConfirmCard displays preview thumbnail & target element label, sidebar shows amber dot
    const card = page.locator("[data-action-confirm-card]").first();
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card.locator("[data-action-preview-frame] img")).toBeVisible();
    await expect(card).toContainText("Send Message");

    await expect(page.locator("[data-task-approval-dot]").first()).toBeVisible({
      timeout: 8_000,
    });

    // 5. Confirm & Send -> executes real mock click and persists Executed ✓ across reload
    await card.locator("[data-action-approve]").click();
    await expect(card).toHaveAttribute("data-approval-status", "approved", {
      timeout: 10_000,
    });
    await expect(card).toContainText("Executed ✓");

    await page.reload({ waitUntil: "networkidle" });
    await expect(
      page.locator("[data-action-confirm-card]").first(),
    ).toHaveAttribute("data-approval-status", "approved", { timeout: 12_000 });
  });

  test("3. Global Cmd+Shift+. emergency stop halts active session and 390x844 mobile has zero overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installLiveBackedComputerUseStream(page);
    await openCleanApp(page, "t3");

    const composer = page.locator("[data-pa]").first();
    await composer.fill("Draft a WeChat note for emergency stop test");
    await composer.press("Enter");

    const viewport = page.locator("[data-computer-use-viewport]").first();
    await expect(viewport).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("[data-computer-use-banner]").first()).toBeVisible({
      timeout: 10_000,
    });

    // Verify 390x844 mobile zero horizontal overflow while ComputerUseViewport & ActionConfirmCard are visible
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(2);

    // Press Meta+Shift+Period (Cmd+Shift+.) -> immediately halts active session!
    await page.keyboard.press("Meta+Shift+Period");
    await expect(viewport).toHaveAttribute("data-cu-status", "stopped", {
      timeout: 8_000,
    });
    await expect(page.locator("[data-computer-use-banner]")).toHaveCount(0, {
      timeout: 8_000,
    });
  });
});
