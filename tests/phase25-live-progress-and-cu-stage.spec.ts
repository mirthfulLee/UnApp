import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BACKEND_PORT = Number(process.env.UNAPP_PHASE25_BACKEND_PORT?.trim() || "4403");
const PROXY_PORT = Number(process.env.UNAPP_PHASE25_PROXY_PORT?.trim() || "4402");
const ORIGIN = `http://127.0.0.1:${PROXY_PORT}`;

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

function writeSseFrame(res: ServerResponse, ev: Record<string, unknown>): void {
  if (res.destroyed || res.writableEnded) return;
  res.write(`event: ${String(ev.type)}\ndata: ${JSON.stringify(ev)}\n\n`);
}

function apiHeaders(json = false): Record<string, string> {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    Origin: ORIGIN,
    Host: `127.0.0.1:${PROXY_PORT}`,
    "Sec-Fetch-Site": "same-origin",
    "X-Personal-Agent": "1",
  };
}

type StreamController = {
  runId: string;
  surfaceId: string;
  baseRevision: number;
  text: string;
  send: (ev: Record<string, unknown>) => void;
  end: () => void;
};

test.describe("Phase 25: Live Rich Execution Stage, Computer Use Highlight Overlay, Persistent Trace & Sidebar Micro-Status", () => {
  let backendProc: ChildProcess | null = null;
  let proxyServer: Server | null = null;
  let tempDir = "";
  let activeStreamHandler: ((ctrl: StreamController) => Promise<void> | void) | null = null;

  test.beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "unapp-phase25-e2e-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(BACKEND_PORT),
      UNAPP_WORKSPACE_DB: join(tempDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG_PATH: join(tempDir, "runtime.json"),
      UNAPP_COMPUTER_USE_MOCK: "1",
      UNAPP_VAULT_DISABLE: "1",
      OPENUI_TELEMETRY_DISABLED: "1",
      DO_NOT_TRACK: "1",
    };
    delete childEnv.UNAPP_ENABLE_TEST_DEMO;

    backendProc = spawn(
      process.execPath,
      [
        join(process.cwd(), "node_modules", "vite", "bin", "vite.js"),
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        String(BACKEND_PORT),
        "--strictPort",
      ],
      {
        cwd: process.cwd(),
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    await waitForServer(`http://127.0.0.1:${BACKEND_PORT}/api/workspace/status`);

    // Thin streaming-capable reverse proxy on PROXY_PORT -> BACKEND_PORT:
    // lets us control live chunked SSE frames mid-flight while ALL other APIs
    // (SQLite workspace, Computer Use Mock Driver, screenshots, TaskRunner approvals)
    // run 100% live on the isolated backend!
    proxyServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = req.url || "/";
      if (url.startsWith("/api/intent/stream") && req.method === "POST" && activeStreamHandler) {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          let body: Record<string, unknown> = {};
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            /* ignore */
          }
          const streamMeta = (body.stream as Record<string, unknown> | undefined) ?? {};
          const surfaceId = String(streamMeta.surfaceId || "surf-" + Date.now());
          const runId = String(
            streamMeta.runId || "run-" + Math.random().toString(36).slice(2, 8),
          );
          const baseRevision = Number(streamMeta.baseRevision ?? 0);
          const text = String(body.text || "");

          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          });
          res.flushHeaders?.();

          let seq = 0;
          const ctrl: StreamController = {
            runId,
            surfaceId,
            baseRevision,
            text,
            send(ev) {
              writeSseFrame(res, {
                runId,
                surfaceId,
                baseRevision,
                seq: ++seq,
                ...ev,
              });
            },
            end() {
              if (!res.destroyed && !res.writableEnded) res.end();
            },
          };
          void Promise.resolve(activeStreamHandler?.(ctrl)).catch(() => ctrl.end());
        });
        return;
      }

      const fwdHeaders: Record<string, string | string[] | undefined> = {
        ...req.headers,
        host: `127.0.0.1:${BACKEND_PORT}`,
      };
      if (typeof fwdHeaders.origin === "string") {
        fwdHeaders.origin = `http://127.0.0.1:${BACKEND_PORT}`;
      }
      const proxyReq = httpRequest(
        {
          hostname: "127.0.0.1",
          port: BACKEND_PORT,
          path: url,
          method: req.method,
          headers: fwdHeaders,
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
          proxyRes.pipe(res);
        },
      );
      proxyReq.on("error", () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(proxyReq);
    });

    await new Promise<void>((resolve) =>
      proxyServer!.listen(PROXY_PORT, "127.0.0.1", resolve),
    );
  });

  test.afterAll(async () => {
    activeStreamHandler = null;
    if (proxyServer) {
      await new Promise<void>((resolve) => proxyServer!.close(() => resolve()));
    }
    if (backendProc && !backendProc.killed) {
      backendProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 350));
      if (!backendProc.killed) backendProc.kill("SIGKILL");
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
    await page.goto(`${ORIGIN}/?scope=p25-${scopeTag}-${Date.now()}`, {
      waitUntil: "networkidle",
    });
    await expect(page.locator("[data-pa]").first()).toBeVisible({
      timeout: 15_000,
    });
  }

  test("1. Multi-step long-horizon task renders live stage, intermediate findings, sidebar micro-progress, smooth docking & SQLite reload persistence", async ({
    page,
  }) => {
    let releaseCommit!: () => void;
    const commitGate = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });

    activeStreamHandler = async (ctrl) => {
      // Quick baseline task so we can switch away and inspect sidebar micro-progress!
      if (/quick note/i.test(ctrl.text)) {
        ctrl.send({ type: "start", mode: "create", provider: "codex" });
        const md = "# Quick Reference\n\nSimple single-step answer.";
        ctrl.send({ type: "text_delta", delta: md });
        ctrl.send({ type: "commit", markdown: md, title: "Quick Reference" });
        ctrl.end();
        return;
      }

      // Long-horizon multi-step research task held mid-stream before final commit!
      const t0 = Date.now();
      ctrl.send({
        type: "activity_step",
        step: {
          id: "research:weather",
          kind: "research",
          title: "Weather checked for Kyoto",
          status: "done",
          detail: "Clear skies, mild daytime breeze",
          chips: ["14°C–22°C", "Sunny"],
          startedAt: t0,
          finishedAt: t0 + 400,
          durationMs: 400,
        },
      });
      ctrl.send({
        type: "activity_step",
        step: {
          id: "research:sources",
          kind: "research",
          title: "Collected 6 travel guides",
          status: "done",
          detail: "Cross-checked Arashiyama & Higashiyama routes",
          chips: ["6 sources", "4 coordinates verified"],
          startedAt: t0 + 100,
          finishedAt: t0 + 950,
          durationMs: 850,
        },
      });
      ctrl.send({
        type: "activity_step",
        step: {
          id: "synthesis",
          kind: "synthesis",
          title: "Synthesizing itinerary canvas",
          status: "running",
          detail: "Organizing 3-day schedule with walking times",
          startedAt: t0 + 950,
        },
      });

      await commitGate;

      ctrl.send({
        type: "activity_step",
        step: {
          id: "synthesis",
          kind: "synthesis",
          title: "Itinerary canvas ready",
          status: "done",
          detail: "Built 3-day Kyoto plan",
          chips: ["3 days", "4 locations"],
          startedAt: t0 + 950,
          finishedAt: Date.now(),
          durationMs: 600,
        },
      });
      ctrl.send({ type: "start", mode: "create", provider: "codex" });
      const md =
        "# Kyoto 3-Day Autumn Plan\n\n- **Day 1**: Arashiyama Bamboo Grove\n- **Day 2**: Kiyomizu-dera & Higashiyama\n- **Day 3**: Fushimi Inari";
      ctrl.send({ type: "text_delta", delta: md });
      ctrl.send({
        type: "commit",
        markdown: md,
        title: "Kyoto 3-Day Autumn Plan",
      });
      ctrl.end();
    };

    await openCleanApp(page, "t1");

    // Create a fast single-step task first (verifies Minimum-Sufficient: NO trace bar!)
    const composer = page.locator("[data-pa]").first();
    await composer.fill("Quick note about tea");
    await composer.press("Enter");
    await expect(page.getByRole("heading", { name: "Quick Reference" })).toBeVisible({
      timeout: 12_000,
    });
    await expect(page.locator("[data-execution-trace-bar]")).toHaveCount(0);

    // Start a new long-horizon multi-step task
    await page.locator("[data-new-view]").click();
    const homeInput = page.locator("[data-pa]").first();
    await homeInput.fill("Plan a 3-day Kyoto autumn trip with live weather");
    await homeInput.press("Enter");

    // 1. LiveExecutionStage appears immediately BEFORE commit with ticking timer & findings!
    const stage = page.locator("[data-live-execution-stage]").first();
    await expect(stage).toBeVisible({ timeout: 12_000 });
    await expect(stage.locator("[data-live-elapsed]")).toHaveText(/\d{2}:\d{2}/);
    await expect(stage.locator("[data-live-step-count]")).toContainText("Step 3");
    await expect(stage.locator("[data-activity-step='research:weather']")).toContainText(
      "14°C–22°C",
    );
    await expect(stage.locator("[data-activity-step='research:sources']")).toContainText(
      "6 sources",
    );
    await expect(stage.locator("[data-activity-step='research:sources']")).toContainText(
      "4 coordinates verified",
    );
    await expect(stage.locator("[data-live-phase-headline]")).toContainText(
      "Synthesizing itinerary canvas",
    );

    // 2. Switch to "Quick Reference" while Kyoto task is running -> verify sidebar live micro-progress!
    const kyotoMicro = page.locator("[data-sidebar-task-progress]").first();
    await expect(kyotoMicro).toBeVisible({ timeout: 8_000 });
    await expect(kyotoMicro).toContainText(/6 sources|Synthesizing/);

    await page.locator("[data-sidebar-list] button", { hasText: "Quick Reference" }).click();
    await expect(page.getByRole("heading", { name: "Quick Reference" })).toBeVisible();
    await expect(kyotoMicro).toBeVisible();

    // Switch back to the running Kyoto task and release commit
    const runningSidebarRow = page.locator("[data-sidebar-list] button[data-papp-running='true']").first();
    await runningSidebarRow.click();
    await expect(stage).toBeVisible();
    releaseCommit();

    // 3. Final Markdown canvas renders & ExecutionTraceBar docks cleanly collapsed by default!
    await expect(
      page.getByRole("heading", { name: "Kyoto 3-Day Autumn Plan" }),
    ).toBeVisible({ timeout: 12_000 });
    const traceBar = page.locator("[data-execution-trace-bar]").first();
    await expect(traceBar).toBeVisible({ timeout: 8_000 });
    await expect(traceBar).toHaveAttribute("data-expanded", "false");
    await expect(traceBar.locator("[data-execution-trace-toggle]")).toContainText(
      /Execution trace · 3 steps/,
    );

    // Expand trace bar -> see concrete findings
    await traceBar.locator("[data-execution-trace-toggle]").click();
    await expect(traceBar).toHaveAttribute("data-expanded", "true");
    await expect(traceBar.locator("[data-execution-trace-body]")).toContainText(
      "4 coordinates verified",
    );

    // Sidebar micro-progress clears cleanly once idle & completed
    await expect(page.locator("[data-sidebar-task-progress]")).toHaveCount(0);

    // 4. Reload page -> ExecutionTraceBar persists across SQLite save & reload!
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      page.getByRole("heading", { name: "Kyoto 3-Day Autumn Plan" }),
    ).toBeVisible({ timeout: 12_000 });
    await expect(page.locator("[data-execution-trace-bar]").first()).toBeVisible({
      timeout: 8_000,
    });
  });

  test("2. Computer Use task mounts Live Computer Use Console while running with highlight box, Take over -> Resume, inline Tier 2 approval & mobile 390x844 zero-overflow", async ({
    page,
  }) => {
    // Enable Computer Use in isolated backend runtime settings first (mock mode, zero OS popups)
    await fetch(`${ORIGIN}/api/runtime/settings`, {
      method: "POST",
      headers: apiHeaders(true),
      body: JSON.stringify({
        computerUse: {
          enabled: true,
          scopeMode: "allowlist",
          allowedApps: ["Notes", "WeChat", "Safari"],
          approvalMode: "terminal_only",
        },
      }),
    });

    let releaseCuCommit!: () => void;
    const cuCommitGate = new Promise<void>((resolve) => {
      releaseCuCommit = resolve;
    });

    activeStreamHandler = async (ctrl) => {
      const t0 = Date.now();
      const sessionId = `cu_sess_p25_${Math.random().toString(36).slice(2, 8)}`;

      // Execute REAL Tier 1 background draft write on isolated Mock Notes window
      const draftRes = await fetch(`${ORIGIN}/api/computer-use/act`, {
        method: "POST",
        headers: apiHeaders(true),
        body: JSON.stringify({
          action: "set_value",
          app: "Notes",
          windowId: "win_notes_1",
          elementIndex: 1,
          elementLabel: "Draft Editor",
          value: "Weekly Sync — Phase 25 live preview verified",
          taskId: ctrl.surfaceId,
          sessionId,
        }),
      });
      const draftJson = (await draftRes.json()) as {
        result?: {
          frame?: { url: string; width: number; height: number };
          session?: {
            sessionId: string;
            windowTitle?: string;
            windowBounds?: { x: number; y: number; width: number; height: number };
            targetElement?: {
              index?: number;
              role?: string;
              label: string;
              actionLabel?: string;
              bounds?: { x: number; y: number; width: number; height: number };
            };
            recentActions?: Array<{
              id: string;
              label: string;
              detail?: string;
              verification?: string;
              status: "running" | "done" | "waiting_approval" | "error";
              at: number;
            }>;
          };
        };
      };

      const sess = draftJson.result?.session;
      const frame = draftJson.result?.frame;

      // Submit REAL Tier 2 Delete Note action -> returns real cryptographic proposalId
      const delRes = await fetch(`${ORIGIN}/api/computer-use/act`, {
        method: "POST",
        headers: apiHeaders(true),
        body: JSON.stringify({
          action: "click_element",
          app: "Notes",
          windowId: "win_notes_1",
          elementIndex: 3,
          elementLabel: "Delete Note",
          taskId: ctrl.surfaceId,
          runId: ctrl.runId,
          sessionId,
          previewFrameUrl: frame?.url,
          title: "Confirm Delete Note in Notes",
          summary: "Deleting an old draft note requires your confirmation.",
        }),
      });
      const delJson = (await delRes.json()) as {
        proposal?: {
          proposalId: string;
          runId: string;
          taskId: string;
          toolName: string;
          actionKind: string;
          family: string;
          title: string;
          summary: string;
          riskLevel: "normal" | "high";
          fields: Array<{ key: string; label: string; value: string; editable?: boolean }>;
          createdAt: string;
          expiresAt: string;
          status: "pending";
        };
      };

      // Emit activity_step + computer_use_live + task_approval_required BEFORE any final tokens!
      ctrl.send({
        type: "activity_step",
        step: {
          id: "cu:draft",
          kind: "computer_use",
          title: "Notes · Type Draft Editor",
          status: "done",
          detail: "Updated Draft Editor via Accessibility value write and verified read-back.",
          chips: ["Notes", "Verified ✓"],
          startedAt: t0,
          finishedAt: t0 + 300,
          durationMs: 300,
        },
      });
      ctrl.send({
        type: "computer_use_live",
        snapshot: {
          sessionId,
          taskId: ctrl.surfaceId,
          appName: "Notes",
          windowTitle: sess?.windowTitle || "Notes — Weekly Sync",
          windowBounds: sess?.windowBounds || { x: 80, y: 70, width: 920, height: 640 },
          status: "waiting_approval",
          frameUrl: frame?.url,
          frameWidth: frame?.width || 640,
          frameHeight: frame?.height || 390,
          targetElement: sess?.targetElement || {
            index: 1,
            role: "AXTextArea",
            label: "Draft Editor",
            actionLabel: "Type",
            bounds: { x: 360, y: 140, width: 580, height: 340 },
          },
          verification: "verified",
          recentActions: sess?.recentActions || [
            {
              id: "act_1",
              label: "Type Draft Editor",
              detail: "Verified read-back",
              verification: "verified",
              status: "done",
              at: t0 + 300,
            },
          ],
          pendingProposalId: delJson.proposal?.proposalId,
        },
      });
      if (delJson.proposal) {
        ctrl.send({
          type: "task_approval_required",
          taskId: ctrl.surfaceId,
          proposal: delJson.proposal,
        });
      }

      await cuCommitGate;

      ctrl.send({ type: "start", mode: "create", provider: "codex" });
      const md = "# Notes Updated\n\nDraft saved and confirmed in Notes.";
      ctrl.send({ type: "text_delta", delta: md });
      ctrl.send({ type: "commit", markdown: md, title: "Notes Updated" });
      ctrl.end();
    };

    await openCleanApp(page, "t2");

    const composer = page.locator("[data-pa]").first();
    await composer.fill("Update my Weekly Sync draft in Notes");
    await composer.press("Enter");

    // 1. Live Computer Use Console auto-mounts immediately BEFORE any tokens stream!
    const cuConsole = page.locator("[data-live-cu-console]").first();
    await expect(cuConsole).toBeVisible({ timeout: 12_000 });
    await expect(cuConsole.locator("[data-cu-preview-img]")).toBeVisible();

    // 2. Target element highlight bounding box & floating action badge render accurately!
    const highlightBox = cuConsole.locator("[data-cu-highlight-box]");
    await expect(highlightBox).toBeVisible();
    await expect(cuConsole.locator("[data-cu-highlight-tag]")).toContainText(
      "Type: Draft Editor",
    );

    // 3. Verified AX action log renders "Verified ✓"
    await expect(
      cuConsole.locator("[data-cu-action-verification='verified']").first(),
    ).toContainText("Verified ✓");

    // 4. Inline Take over -> Resume works right inside the Live Computer Use Console!
    await cuConsole.locator("[data-live-cu-takeover]").click();
    await expect(cuConsole.locator("[data-live-cu-takeover-callout]")).toBeVisible({
      timeout: 8_000,
    });
    await expect(cuConsole.locator("[data-live-cu-resume]")).toBeVisible();

    await cuConsole.locator("[data-live-cu-resume]").click();
    await expect(cuConsole.locator("[data-live-cu-takeover]")).toBeVisible({
      timeout: 8_000,
    });

    // 5. Inline Tier 2 ActionConfirmCard approval works right inside the stage!
    const approvalCard = cuConsole.locator("[data-live-cu-approval]");
    await expect(approvalCard).toBeVisible({ timeout: 8_000 });
    await approvalCard.locator("[data-approval-confirm]").click();
    await expect(approvalCard).toHaveAttribute("data-approval-status", "approved", {
      timeout: 10_000,
    });

    // 6. Verify 390x844 mobile zero horizontal overflow while Live Computer Use Console is visible!
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth - document.documentElement.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(2);

    // Release commit and verify smooth docking into ExecutionTraceBar
    releaseCuCommit();
    await expect(
      page.getByRole("heading", { name: "Notes Updated" }),
    ).toBeVisible({ timeout: 12_000 });
    await expect(page.locator("[data-execution-trace-bar]").first()).toBeVisible({
      timeout: 8_000,
    });
  });
});
