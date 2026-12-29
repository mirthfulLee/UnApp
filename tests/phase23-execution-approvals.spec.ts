import { test, expect, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_PHASE23_PORT?.trim() || "4397");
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

function buildActionCanvasProgram(opts: {
  runId: string;
  proposalId: string;
  title: string;
  defaultPath: string;
  defaultContent: string;
}): string {
  return [
    `root = Canvas(${JSON.stringify(opts.title)}, [prog, confirm], "Multi-step research completed · waiting for your confirmation", "ocean-indigo")`,
    `prog = TaskProgress("Research & Save Markdown Report", [s1, s2, s3], "waiting_approval", ${JSON.stringify(opts.runId)}, "Ready to save Markdown report into your linked folder.")`,
    `s1 = TaskStep("s1", "Gather candidate specs", "done", "Compared 3 models", "0.9s")`,
    `s2 = TaskStep("s2", "Draft Markdown summary", "done", "Prepared structured comparison", "0.6s")`,
    `s3 = TaskStep("s3", "Save file to linked folder", "waiting_approval", "Review and confirm below")`,
    `confirm = ActionConfirmCard(${JSON.stringify(opts.proposalId)}, "Save Markdown Report", "Create a new Markdown summary file inside your linked workspace folder.", [f1, f2], "local_files.save_file", "normal", "Confirm & Run")`,
    `f1 = ActionField("path", "File path", ${JSON.stringify(opts.defaultPath)}, true, false)`,
    `f2 = ActionField("content", "Markdown content", ${JSON.stringify(opts.defaultContent)}, true, true)`,
  ].join("\n");
}

test.describe("Phase 23: Personal Agent Execution Engine, 3-Tier Policy & OpenUI Layer 4 Approvals", () => {
  let serverProc: ChildProcess | null = null;
  let tempDir = "";
  let linkedFolder = "";

  test.beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "unapp-phase23-e2e-"));
    linkedFolder = mkdtempSync(join(tmpdir(), "unapp-phase23-linked-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tempDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG_PATH: join(tempDir, "runtime.json"),
      UNAPP_LOCAL_FILES_ROOT: linkedFolder,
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
    if (linkedFolder) rmSync(linkedFolder, { recursive: true, force: true });
  });

  async function openCleanApp(page: Page, scopeTag: string) {
    await page.addInitScript(() => {
      try {
        localStorage.setItem("unapp.lang.v1", "en");
      } catch {
        /* ignore */
      }
    });
    await page.goto(`${ORIGIN}/?scope=p23-${scopeTag}-${Date.now()}`, {
      waitUntil: "networkidle",
    });
    await expect(page.locator("[data-pa]").first()).toBeVisible({ timeout: 15_000 });
  }

  async function installLiveBackedStreamMock(page: Page) {
    await page.route("**/api/intent/stream*", async (route: Route) => {
      const req = route.request();
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(req.postData() || "{}");
      } catch {
        /* ignore */
      }
      const text = String(body.text || "");
      const streamMeta = (body.stream as Record<string, unknown> | undefined) ?? {};
      const surfaceId = String(streamMeta.surfaceId || "surf-" + Date.now());
      const runId = String(streamMeta.runId || "run-" + Math.random().toString(36).slice(2, 8));
      const baseRevision = Number(streamMeta.baseRevision ?? 0);

      if (/save|report|markdown|保存|报告/i.test(text)) {
        const isCancelCase = /cancel|reject|取消/i.test(text);
        const defaultPath = isCancelCase ? "cancel-me.md" : "ev-summary.md";
        const defaultContent = isCancelCase
          ? "# Draft to Cancel\nShould never hit disk."
          : "# EV Comparison\n- Model A: 610 km\n- Model B: Best Value";

        // Register a REAL live Tier-2 approval proposal on the isolated backend!
        const mutRes = await fetch(`${ORIGIN}/api/tasks/mutations`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            "Sec-Fetch-Site": "same-origin",
            "X-Personal-Agent": "1",
          },
          body: JSON.stringify({
            taskId: surfaceId,
            runId,
            toolName: "local_files.save_file",
            title: isCancelCase ? "Save Cancelled Draft" : "Save Markdown Report",
            summary: "Create a new Markdown summary file inside your linked workspace folder.",
            args: {
              path: defaultPath,
              content: defaultContent,
            },
          }),
        });
        const mutData = (await mutRes.json()) as {
          ok?: boolean;
          proposal?: { proposalId: string; runId: string };
          detail?: string;
        };
        if (!mutRes.ok || !mutData.proposal) {
          throw new Error(
            `Expected /api/tasks/mutations 200 with proposal, got ${mutRes.status}: ${JSON.stringify(mutData)}`,
          );
        }
        const program = buildActionCanvasProgram({
          runId: mutData.proposal.runId,
          proposalId: mutData.proposal.proposalId,
          title: isCancelCase ? "Cancelable Draft Report" : "EV Comparison & Save",
          defaultPath,
          defaultContent,
        });

        await route.fulfill({
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
          body: formatSseEvents([
            { type: "start", runId, surfaceId, baseRevision, seq: 1, mode: "create", provider: "codex" },
            {
              type: "task_step",
              runId,
              surfaceId,
              baseRevision,
              seq: 2,
              taskId: surfaceId,
              status: "waiting_approval",
              step: { id: "s1", label: "Gather candidate specs", status: "done" },
            },
            {
              type: "task_approval_required",
              runId,
              surfaceId,
              baseRevision,
              seq: 3,
              taskId: surfaceId,
              proposal: mutData.proposal,
            },
            { type: "text_delta", runId, surfaceId, baseRevision, seq: 4, delta: program },
            {
              type: "commit",
              runId,
              surfaceId,
              baseRevision,
              seq: 5,
              openuiProgram: program,
              title: isCancelCase ? "Cancelable Draft Report" : "EV Comparison & Save",
            },
          ]),
        });
        return;
      }

      // Secondary plain Markdown task so user can switch tasks while Task A waits for approval
      const md = "# Quick Note\n\nThis is an independent task running while another task waits for approval.";
      await route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        body: formatSseEvents([
          { type: "start", runId, surfaceId, baseRevision, seq: 1, mode: "create", provider: "codex" },
          { type: "text_delta", runId, surfaceId, baseRevision, seq: 2, delta: md },
          { type: "commit", runId, surfaceId, baseRevision, seq: 3, markdown: md, title: "Quick Note" },
        ]),
      });
    });
  }

  test("1. Settings Execution & Safety toggles default cleanly and persist across reload", async ({ page }) => {
    await openCleanApp(page, "t1");

    await page.locator("[data-settings-trigger]").first().click();
    await expect(page.locator("[data-execution-safety-section]")).toBeVisible({ timeout: 10_000 });

    const scopedToggle = page.locator("[data-settings-scoped-writes]");
    const bgToggle = page.locator("[data-settings-background-tasks]");
    await expect(scopedToggle).not.toBeChecked();
    await expect(bgToggle).toBeChecked();

    // Toggle scoped writes ON, then reload and verify persistence
    await scopedToggle.click();
    await expect(scopedToggle).toBeChecked({ timeout: 8_000 });

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("[data-settings-trigger]").first().click();
    await expect(page.locator("[data-settings-scoped-writes]")).toBeChecked({ timeout: 10_000 });

    // Restore scoped writes back to OFF (default) for subsequent approval tests
    await page.locator("[data-settings-scoped-writes]").click();
    await expect(page.locator("[data-settings-scoped-writes]")).not.toBeChecked({ timeout: 8_000 });
  });

  test("2. Multi-step TaskProgress, sidebar approval badge, inline field edit, real file write & reload persistence", async ({ page }) => {
    await installLiveBackedStreamMock(page);
    await openCleanApp(page, "t2");

    // Step 1: Request a multi-step research & save report task (Task A)
    const composer = page.locator("[data-pa]").first();
    await composer.fill("Compare two EVs and save a Markdown report to my linked folder");
    await composer.press("Enter");

    await expect(page.locator("[data-task-progress]").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("[data-action-confirm-card]").first()).toBeVisible({ timeout: 15_000 });

    // Verify TaskProgress collapses completed steps by default behind toggle button
    const toggleDone = page.locator("[data-task-toggle-done]").first();
    if (await toggleDone.isVisible()) {
      await toggleDone.click();
      await expect(page.locator("[data-task-step='s1']")).toBeVisible();
    }

    // Step 2: Open a new independent task (Task B) — verify Task A shows gentle amber approval dot in sidebar without hijacking focus!
    await page.locator("[data-new-view]").first().click();
    const composer2 = page.locator("[data-pa]").first();
    await composer2.fill("Write a quick note");
    await composer2.press("Enter");
    await expect(page.locator("[data-openui-mode='markdown']").first()).toBeVisible({ timeout: 10_000 });

    const amberDot = page.locator("[data-task-approval-dot]").first();
    await expect(amberDot).toBeVisible({ timeout: 10_000 });

    // Step 3: Switch back to Task A via sidebar row containing the amber dot
    await page.locator("[data-task-waiting-approval='true']").first().click();
    const card = page.locator("[data-action-confirm-card]").first();
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card).toHaveAttribute("data-approval-status", "pending");

    // Step 4: Edit filename AND Markdown content inline inside ActionConfirmCard!
    const pathInput = card.locator("[data-action-input='path']");
    const contentInput = card.locator("[data-action-input='content']");
    await pathInput.fill("notes/my-edited-ev-report.md");
    await contentInput.fill("# Edited EV Comparison\nConfirmed directly in ActionConfirmCard!\n");

    // Step 5: Click Confirm & Run -> writes REAL file to isolated temp linked folder!
    await card.locator("[data-action-approve]").click();
    await expect(card).toHaveAttribute("data-approval-status", "approved", { timeout: 10_000 });
    await expect(card).toContainText("Executed ✓");

    // Verify real file on disk inside isolated temp linkedFolder
    const expectedDiskFile = join(linkedFolder, "notes/my-edited-ev-report.md");
    expect(existsSync(expectedDiskFile)).toBe(true);
    expect(readFileSync(expectedDiskFile, "utf8")).toBe(
      "# Edited EV Comparison\nConfirmed directly in ActionConfirmCard!\n",
    );

    // Sidebar amber dot should clear after approval
    await expect(page.locator("[data-task-approval-dot]")).toHaveCount(0, { timeout: 8_000 });

    // Step 6: Reload page and verify Executed ✓ receipt persists and never re-prompts!
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator("[data-action-confirm-card]").first()).toHaveAttribute(
      "data-approval-status",
      "approved",
      { timeout: 12_000 },
    );
    await expect(page.locator("[data-action-approve]")).toHaveCount(0);
  });

  test("3. Cancel rejection writes nothing to disk and mobile 390x844 has zero horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installLiveBackedStreamMock(page);
    await openCleanApp(page, "t3");

    const composer = page.locator("[data-pa]").first();
    await composer.fill("Draft a cancelable report and save it");
    await composer.press("Enter");

    const card = page.locator("[data-action-confirm-card]").first();
    await expect(card).toBeVisible({ timeout: 15_000 });

    // Check zero horizontal overflow at 390x844 while ActionConfirmCard + TaskProgress are visible
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(2);

    // Click Cancel -> transitions cleanly to Cancelled, file NOT created on disk
    await card.locator("[data-action-reject]").click();
    await expect(card).toHaveAttribute("data-approval-status", "rejected", { timeout: 10_000 });
    await expect(card).toContainText("Cancelled");
    expect(existsSync(join(linkedFolder, "cancel-me.md"))).toBe(false);
  });
});
