import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateXlsxBuffer } from "../../bridge/deliverables.ts";
import { extractRoutineIntent } from "../../src/routines.ts";

const BACKEND_PORT = Number(process.env.UNAPP_PHASE26_BACKEND_PORT?.trim() || "4347");
const PROXY_PORT = Number(process.env.UNAPP_PHASE26_PROXY_PORT?.trim() || "4346");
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

function writeSseFrame(
  res: ServerResponse,
  eventName: string,
  payload: Record<string, unknown>,
): void {
  if (res.destroyed || res.writableEnded) return;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function readReqBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function backendHeaders(json = false): Record<string, string> {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    Origin: `http://127.0.0.1:${BACKEND_PORT}`,
    Host: `127.0.0.1:${BACKEND_PORT}`,
    "Sec-Fetch-Site": "same-origin",
    "X-Personal-Agent": "1",
  };
}

test.describe("Phase 26B: Living Canvas Routines, Multi-Format Document Ingestion & Smart Portable Deliverables", () => {
  let backendProc: ChildProcess | null = null;
  let proxyServer: Server | null = null;
  let tempDir = "";
  let routineSseClients = new Set<ServerResponse>();
  let nextRoutineRunMode: "no_change" | "updated" = "no_change";
  let capturedWireAttachments: Array<Record<string, unknown>> = [];

  function broadcastRoutineSse(ev: Record<string, unknown>): void {
    for (const client of routineSseClients) {
      writeSseFrame(client, "routine_event", ev);
    }
  }

  async function readBackendWorkspace(): Promise<{
    workspace: Record<string, unknown>;
    version: number;
  }> {
    const res = await fetch(
      `http://127.0.0.1:${BACKEND_PORT}/api/workspace/state?scope=default&paId=default`,
      { headers: backendHeaders(false) },
    );
    const data = (await res.json()) as {
      workspace: Record<string, unknown>;
      version: number;
    };
    return data;
  }

  async function writeBackendWorkspace(
    workspace: Record<string, unknown>,
    expectedVersion: number,
  ): Promise<void> {
    const res = await fetch(
      `http://127.0.0.1:${BACKEND_PORT}/api/workspace/state?scope=default&paId=default`,
      {
        method: "PUT",
        headers: backendHeaders(true),
        body: JSON.stringify({
          workspace,
          expectedVersion,
          activate: true,
        }),
      },
    );
    if (!res.ok) {
      throw new Error(`Failed to persist backend workspace: ${res.status}`);
    }
  }

  test.beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "unapp-phase26-e2e-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(BACKEND_PORT),
      UNAPP_WORKSPACE_DB: join(tempDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG_PATH: join(tempDir, "runtime.json"),
      UNAPP_COMPUTER_USE_MOCK: "1",
      UNAPP_VAULT_DISABLE: "1",
      UNAPP_ROUTINES_DISABLE_TICK: "1",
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
        stdio: "pipe",
      },
    );

    await waitForServer(`http://127.0.0.1:${BACKEND_PORT}/api/workspace/status`);

    proxyServer = createServer(async (req, res) => {
      const urlPath = (req.url || "/").split("?")[0];

      // 1. Intercept GET /api/routines/events to allow deterministic SSE push in E2E
      if (urlPath === "/api/routines/events" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        routineSseClients.add(res);
        writeSseFrame(res, "ready", { ok: true, ts: new Date().toISOString() });
        req.once("close", () => routineSseClients.delete(res));
        res.once("close", () => routineSseClients.delete(res));
        return;
      }

      // 2. Intercept POST /api/routines/:taskId/run for deterministic no_change vs updated runs
      const runMatch = /^\/api\/routines\/([^/]+)\/run$/.exec(urlPath);
      if (runMatch && req.method === "POST") {
        await readReqBody(req);
        const taskId = decodeURIComponent(runMatch[1]);
        const { workspace, version } = await readBackendWorkspace();
        const tasks = Array.isArray(workspace.tasks)
          ? (workspace.tasks as Array<Record<string, unknown>>)
          : [];
        const target = tasks.find((t) => t?.id === taskId);
        if (!target || !target.routine) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "not_found" }));
          return;
        }
        const checkedAt = new Date().toISOString();
        const prevRoutine = target.routine as Record<string, unknown>;

        if (nextRoutineRunMode === "no_change") {
          const nextRoutine = {
            ...prevRoutine,
            lastCheckedAt: checkedAt,
            lastOutcome: "no_change",
          };
          target.routine = nextRoutine;
          await writeBackendWorkspace(workspace, version);
          const payload = {
            ok: true,
            taskId,
            outcome: "no_change",
            task: target,
            routine: nextRoutine,
            digest: "No changes detected",
            shouldNotify: false,
          };
          broadcastRoutineSse({
            type: "routine_event",
            taskId,
            taskTitle: String(target.title || "Task"),
            outcome: "no_change",
            digest: "No changes detected",
            shouldNotify: false,
            checkedAt,
            routine: nextRoutine,
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(payload));
          return;
        }

        // Updated mode: update canvas in-place, append checkpoint & turn, set unreadUpdate + digest
        const digest = "Price dropped to ¥1,149";
        const updatedProgram = [
          'root = Canvas("Daily AI & Price Watch", [kpis, callout], "Updated live", "forest")',
          'kpis = MetricBento([Metric("Current Price", "¥1,149", "-¥151", "Below ¥1,200 target"), Metric("Status", "Triggered", "Live", "Just checked")])',
          'callout = Callout("Price Alert Triggered", "Sony WH-1000XM5 dropped to ¥1,149 — below your ¥1,200 threshold.", "success")',
        ].join("\n");
        const prevCheckpoints = Array.isArray(target.checkpoints)
          ? (target.checkpoints as Array<Record<string, unknown>>)
          : [];
        const prevTurns = Array.isArray(target.turns)
          ? (target.turns as Array<Record<string, unknown>>)
          : [];
        const nowMs = Date.now();
        const newCpId = `cp-routine-${nowMs.toString(36)}`;
        const nextRoutine = {
          ...prevRoutine,
          lastCheckedAt: checkedAt,
          lastUpdatedAt: checkedAt,
          lastOutcome: "updated",
          lastChangeDigest: digest,
          unreadUpdate: true,
        };
        target.openuiProgram = updatedProgram;
        target.routine = nextRoutine;
        target.turns = [
          ...prevTurns,
          {
            id: `routine_${nowMs.toString(36)}`,
            user: "[Routine] Auto-update check",
            answer: digest,
            at: nowMs,
            author: "PA",
            receipt: true,
          },
        ];
        target.checkpoints = [
          ...prevCheckpoints,
          {
            id: newCpId,
            at: nowMs,
            summary: digest,
            prompt: "Auto-update check",
            snapshot: {
              kind: "canvas",
              mode: "openui",
              title: String(target.title || "Daily AI & Price Watch"),
              openuiProgram: updatedProgram,
            },
          },
        ];
        await writeBackendWorkspace(workspace, version);
        const sseEv = {
          type: "routine_event",
          taskId,
          taskTitle: String(target.title || "Daily AI & Price Watch"),
          outcome: "updated",
          digest,
          shouldNotify: true,
          checkedAt,
          updatedAt: checkedAt,
          routine: nextRoutine,
        };
        broadcastRoutineSse(sseEv);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            taskId,
            outcome: "updated",
            task: target,
            routine: nextRoutine,
            digest,
            shouldNotify: true,
          }),
        );
        return;
      }

      // 3. Intercept POST /api/intent/stream for deterministic offline canvases
      if (urlPath === "/api/intent/stream" && req.method === "POST") {
        const raw = await readReqBody(req);
        const body = JSON.parse(raw) as {
          text?: string;
          attachments?: Array<Record<string, unknown>>;
          stream?: { runId?: string; surfaceId?: string; baseRevision?: number };
        };
        const runId = body.stream?.runId || "run-p26";
        const surfaceId = body.stream?.surfaceId || "surf-p26";
        const baseRevision = body.stream?.baseRevision ?? 0;
        const text = String(body.text || "");
        if (Array.isArray(body.attachments) && body.attachments.length > 0) {
          capturedWireAttachments = body.attachments;
        }

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });

        let seq = 1;
        writeSseFrame(res, "start", {
          type: "start",
          runId,
          surfaceId,
          baseRevision,
          seq: seq++,
          mode: "create",
          provider: "codex",
        });

        const detectedRoutine = extractRoutineIntent(text);

        if (/short answer|what is 2\+2|简单回答/i.test(text)) {
          const md = "2 + 2 equals **4**.";
          writeSseFrame(res, "text_delta", {
            type: "text_delta",
            runId,
            surfaceId,
            baseRevision,
            seq: seq++,
            delta: md,
          });
          writeSseFrame(res, "commit", {
            type: "commit",
            runId,
            surfaceId,
            baseRevision,
            seq: seq++,
            title: "Quick Math Answer",
            markdown: md,
          });
          res.end();
          return;
        }

        if (detectedRoutine) {
          const program = [
            'root = Canvas("Daily AI & Price Watch", [kpis, callout], "Live morning briefing", "forest")',
            'kpis = MetricBento([Metric("Current Price", "¥1,300", "Tracking", "Target < ¥1,200"), Metric("AI Headlines", "5 stories", "Today", "Curated")])',
            'callout = Callout("Monitoring Active", "Baseline captured at ¥1,300. Will update when price drops.", "info")',
          ].join("\n");
          writeSseFrame(res, "text_delta", {
            type: "text_delta",
            runId,
            surfaceId,
            baseRevision,
            seq: seq++,
            delta: program,
          });
          writeSseFrame(res, "commit", {
            type: "commit",
            runId,
            surfaceId,
            baseRevision,
            seq: seq++,
            title: "Daily AI & Price Watch",
            openuiProgram: program,
            detectedRoutine,
          });
          res.end();
          return;
        }

        // Default structured spreadsheet/report analysis OpenUI canvas with DeliverableCard (no pre-minted downloadPath!)
        const program = [
          'root = Canvas("Q4 Revenue Analysis", [kpis, tbl, chart, dlv], "Parsed from uploaded spreadsheet", "ocean")',
          'kpis = MetricBento([Metric("Total Revenue", "$420,000", "+18%", "3 regions"), Metric("Top Region", "APAC", "$190,000", "45% share")])',
          'tbl = DataTable(["Region", "Revenue", "Growth"], [["APAC", "190000", "22%"], ["EMEA", "130000", "15%"], ["AMER", "100000", "12%"]], "Regional Breakdown")',
          'chart = Chart("bar", ["APAC", "EMEA", "AMER"], [Series("Revenue", [190000, 130000, 100000])], "Revenue by Region", "USD")',
          'dlv = DeliverableCard("Q4 Summary Workbook", "xlsx", "q4-summary.xlsx", "1 sheet · 3 rows", "Cleaned regional revenue rollup ready for Excel")',
        ].join("\n");
        writeSseFrame(res, "text_delta", {
          type: "text_delta",
          runId,
          surfaceId,
          baseRevision,
          seq: seq++,
          delta: program,
        });
        writeSseFrame(res, "commit", {
          type: "commit",
          runId,
          surfaceId,
          baseRevision,
          seq: seq++,
          title: "Q4 Revenue Analysis",
          openuiProgram: program,
        });
        res.end();
        return;
      }

      // Proxy all other requests transparently to real Vite preview backend (including /api/documents/ingest, /api/deliverables/*, /api/routines/*, /api/workspace/*)
      const fwdHeaders: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        const low = k.toLowerCase();
        if (low === "host") {
          fwdHeaders[k] = `127.0.0.1:${BACKEND_PORT}`;
        } else if (low === "origin") {
          fwdHeaders[k] = `http://127.0.0.1:${BACKEND_PORT}`;
        } else if (low === "referer") {
          fwdHeaders[k] = String(v).replace(
            `127.0.0.1:${PROXY_PORT}`,
            `127.0.0.1:${BACKEND_PORT}`,
          );
        } else {
          fwdHeaders[k] = v;
        }
      }

      const proxyReq = httpRequest(
        {
          hostname: "127.0.0.1",
          port: BACKEND_PORT,
          path: req.url,
          method: req.method,
          headers: fwdHeaders,
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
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
    for (const c of routineSseClients) {
      try {
        c.end();
      } catch {
        /* ignore */
      }
    }
    routineSseClients.clear();
    if (proxyServer) {
      await new Promise<void>((resolve) => proxyServer!.close(() => resolve()));
      proxyServer = null;
    }
    if (backendProc && !backendProc.killed) {
      backendProc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          backendProc?.kill("SIGKILL");
          resolve();
        }, 3000);
        backendProc!.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
      backendProc = null;
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("1 & 2: Multi-format .xlsx ingestion -> interactive OpenUI canvas + DeliverableCard real download + Smart Share export chooser", async ({
    page,
  }) => {
    capturedWireAttachments = [];
    await page.goto(ORIGIN, { waitUntil: "networkidle" });

    // Generate a real valid .xlsx binary buffer using UnApp's pure-TS generator
    const sampleXlsx = generateXlsxBuffer({
      title: "Q4 Revenue",
      format: "xlsx",
      tables: [
        {
          name: "Regional Sales",
          headers: ["Region", "Revenue", "Growth"],
          rows: [
            ["APAC", 190000, 0.22],
            ["EMEA", 130000, 0.15],
            ["AMER", 100000, 0.12],
          ],
        },
      ],
    });

    // Attach real .xlsx file in Composer -> verifies POST /api/documents/ingest & parsed chip
    const fileInput = page.locator("[data-composer-file-input]");
    await fileInput.setInputFiles({
      name: "q4-revenue.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: sampleXlsx.buffer,
    });

    const chip = page.locator('[data-attachment-item="q4-revenue.xlsx"]');
    await expect(chip).toBeVisible();
    await expect(chip.locator('[data-attachment-badge="XLSX"]')).toBeVisible();
    await expect(chip.locator("[data-attachment-summary]")).not.toContainText(
      /Parsing|正在解析/,
    );
    await expect(chip.locator("[data-attachment-summary]")).toContainText(
      /sheet|row|工作表|行/i,
    );

    // Submit prompt -> renders interactive OpenUI canvas + DeliverableCard
    const input = page.locator("[data-pa]");
    await input.fill("Analyze Q4 revenue breakdown and prepare a summary workbook");
    await input.press("Enter");

    await expect(page.locator("[data-openui-metric-bento]")).toBeVisible();
    await expect(page.locator("[data-openui-chart]")).toBeVisible();
    await expect(page.locator('[data-openui-deliverable="xlsx"]')).toBeVisible();

    // Verify structured WireAttachment reached /api/intent/stream
    expect(capturedWireAttachments.length).toBeGreaterThan(0);
    expect(capturedWireAttachments[0].kind).toBe("document");
    expect(capturedWireAttachments[0].docKind).toBe("xlsx");
    expect(typeof capturedWireAttachments[0].promptDigest).toBe("string");

    // Ordinary task MUST have 0px routine pill!
    await expect(page.locator('[data-testid="routine-status-pill"]')).toHaveCount(0);

    // Click Download on LLM-emitted DeliverableCard (which had NO pre-minted downloadPath!)
    // -> must auto-mint via POST /api/deliverables/export and download a real ZIP/XLSX binary!
    const [cardDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('[data-deliverable-download="xlsx"]').click(),
    ]);
    expect(cardDownload.suggestedFilename()).toMatch(/\.xlsx$/i);
    const cardPath = await cardDownload.path();
    expect(cardPath).toBeTruthy();
    const cardBytes = readFileSync(cardPath!);
    expect(cardBytes.length).toBeGreaterThan(100);
    expect(cardBytes[0]).toBe(0x50); // 'P'
    expect(cardBytes[1]).toBe(0x4b); // 'K'
    expect(cardBytes[2]).toBe(0x03);
    expect(cardBytes[3]).toBe(0x04);

    // Smart Share chooser on structured tabular canvas: MUST show html, md, pdf, xlsx, csv, pptx
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-share]").click();
    const shareModal = page.locator("[data-share-export-modal]");
    await expect(shareModal).toBeVisible();
    for (const fmt of ["html", "md", "pdf", "xlsx", "csv", "pptx"]) {
      await expect(
        shareModal.locator(`[data-export-format="${fmt}"]`),
      ).toBeVisible();
    }

    // Download .pptx from Smart Share modal & verify valid ZIP header
    const [pptxDownload] = await Promise.all([
      page.waitForEvent("download"),
      shareModal.locator('[data-export-format="pptx"]').click(),
    ]);
    expect(pptxDownload.suggestedFilename()).toMatch(/\.pptx$/i);
    const pptxBytes = readFileSync((await pptxDownload.path())!);
    expect(pptxBytes.length).toBeGreaterThan(100);
    expect(pptxBytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(
      true,
    );

    // Download .pdf from Smart Share modal & verify valid %PDF- header
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-share]").click();
    const [pdfDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('[data-export-format="pdf"]').click(),
    ]);
    expect(pdfDownload.suggestedFilename()).toMatch(/\.pdf$/i);
    const pdfBytes = readFileSync((await pdfDownload.path())!);
    expect(pdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // Now test a short 1-sentence Markdown Q&A task: Smart Share MUST hide xlsx & pptx!
    await page.locator("[data-new-view]").click();
    await page.locator("[data-pa]").fill("Short answer: what is 2+2?");
    await page.locator("[data-pa]").press("Enter");
    await expect(page.locator('[data-openui-mode="markdown"]')).toContainText("4");

    // Zero permanent export bar on canvas!
    await expect(page.locator("[data-share-export-modal]")).toHaveCount(0);
    await expect(page.locator('[data-export-format="xlsx"]')).toHaveCount(0);

    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-share]").click();
    const shortModal = page.locator("[data-share-export-modal]");
    await expect(shortModal).toBeVisible();
    await expect(shortModal.locator('[data-export-format="html"]')).toBeVisible();
    await expect(shortModal.locator('[data-export-format="md"]')).toBeVisible();
    await expect(shortModal.locator('[data-export-format="pdf"]')).toBeVisible();
    await expect(shortModal.locator('[data-export-format="xlsx"]')).toHaveCount(0);
    await expect(shortModal.locator('[data-export-format="pptx"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("3 & 4: Living Canvas Routines (NL auto-bind, no-op check, live SSE in-place update + timeline scrubber + sidebar unread ack) & 390px mobile layout", async ({
    page,
  }) => {
    nextRoutineRunMode = "no_change";
    await page.goto(ORIGIN, { waitUntil: "networkidle" });

    // Create a Living Canvas via natural-language scheduling prompt
    await page.locator("[data-new-view]").click();
    await page
      .locator("[data-pa]")
      .fill("每天早上 8:30 帮我更新今日天气和 AI 要闻，价格跌破 1200 元提醒我");
    await page.locator("[data-pa]").press("Enter");

    // Header living routine pill appears automatically (zero cron syntax!)
    const pill = page.locator('[data-testid="routine-status-pill"]');
    await expect(pill).toBeVisible();
    const pillText = (await pill.innerText()).trim();
    expect(pillText).toMatch(/08:30/);
    expect(pillText.toLowerCase()).not.toContain("cron");
    expect(pillText).not.toMatch(/\*\s+\*/);

    // Pin this task so we also test pinned sidebar unread digest!
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-pin]").click();
    const pinnedRow = page.locator('[data-sidebar-row][data-sidebar-pinned="true"]').first();
    await expect(pinnedRow).toBeVisible();
    const pinnedTaskId = await pinnedRow.getAttribute("data-sidebar-row");
    expect(pinnedTaskId).toBeTruthy();

    // Record initial right-edge Timeline Scrubber dot count
    const timelineTicks = page.locator("[data-timeline-tick]");
    const initialTickCount = await timelineTicks.count();
    expect(initialTickCount).toBeGreaterThanOrEqual(1);

    // Open RoutinePopover via header pill and run "Check now" on a `no_change` response
    await pill.click();
    const routineModal = page.locator("[data-routine-popover]");
    await expect(routineModal).toBeVisible();
    await routineModal.locator("[data-routine-check-now]").click();

    await expect(
      routineModal.locator("[data-routine-check-feedback]"),
    ).toContainText(/No new changes|暂无新变化/i);
    await page.keyboard.press("Escape");

    // Canvas text & timeline scrubber dot count MUST remain unchanged after no_change!
    await expect(page.locator("[data-openui-canvas]")).toContainText("¥1,300");
    await expect(timelineTicks).toHaveCount(initialTickCount);

    // Now switch proxy to `updated` mode and trigger routine check in background
    nextRoutineRunMode = "updated";
    const runRes = await fetch(
      `${ORIGIN}/api/routines/${encodeURIComponent(pinnedTaskId!)}/run`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: ORIGIN,
          "Sec-Fetch-Site": "same-origin",
          "X-Personal-Agent": "1",
        },
        body: "{}",
      },
    );
    expect(runRes.ok).toBe(true);

    // Verify SSE refreshed OpenUI canvas IN-PLACE (showing new price ¥1,149)!
    await expect(page.locator("[data-openui-canvas]")).toContainText("¥1,149");

    // Verify Timeline Scrubber gained a new checkpoint dot!
    await expect(timelineTicks).toHaveCount(initialTickCount + 1);

    // Verify pinned sidebar row displays unread badge + 1-line digest
    const unreadDot = page.locator(`[data-routine-unread="${pinnedTaskId}"]`);
    const unreadDigest = page.locator(`[data-routine-digest="${pinnedTaskId}"]`);
    await expect(unreadDot).toBeVisible();
    await expect(unreadDigest).toContainText("¥1,149");

    // Clicking the sidebar row acknowledges the update and clears the unread badge!
    await page.locator(`[data-pinned-item="${pinnedTaskId}"]`).click();
    await expect(unreadDot).toHaveCount(0);

    // Mobile 390x844 viewport check: zero horizontal overflow & zero banned jargon!
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(pill).toBeVisible();
    const hasOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(hasOverflow, "390px mobile viewport must have zero horizontal overflow").toBe(
      false,
    );

    const visibleText = await page.evaluate(() => document.body.innerText);
    expect(visibleText).not.toMatch(/\bPApp\b|轻应用|\bcron\b/i);
  });
});
