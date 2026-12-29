import { test, expect } from "@playwright/test";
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

const BACKEND_PORT = Number(process.env.UNAPP_PHASE28_BACKEND_PORT?.trim() || "4389");
const PROXY_PORT = Number(process.env.UNAPP_PHASE28_PROXY_PORT?.trim() || "4388");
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

type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
};

function createDeferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const TURN1_HEADPHONE_PROGRAM = [
  'root = Canvas("降噪耳机选购对比", [hero, metrics, checklist], "2000 元内通勤降噪横评", "ocean-cobalt")',
  'hero = Callout("优先比较佩戴舒适度、地铁低频降噪与多设备切换体验。", "对比总览", "info")',
  'metrics = MetricBento([Metric("预算上限", "¥2,000"), Metric("候选机型", "3 款"), Metric("重点场景", "通勤降噪")])',
  'checklist = Checklist("hp-checks", [CheckItem("c1", "Sony WH-1000XM5", "降噪最强"), CheckItem("c2", "Bose QC Ultra", "佩戴最轻")], "试听清单")',
].join("\n");

const TURN2_METRICS_PATCH =
  'metrics = MetricBento([Metric("预算上限", "¥1,500"), Metric("候选机型", "3 款"), Metric("重点场景", "通勤降噪")])';

const TURN2_COMMITTED_PROGRAM = [
  'root = Canvas("降噪耳机选购对比", [hero, metrics, checklist], "2000 元内通勤降噪横评", "ocean-cobalt")',
  'hero = Callout("优先比较佩戴舒适度、地铁低频降噪与多设备切换体验。", "对比总览", "info")',
  TURN2_METRICS_PATCH,
  'checklist = Checklist("hp-checks", [CheckItem("c1", "Sony WH-1000XM5", "降噪最强"), CheckItem("c2", "Bose QC Ultra", "佩戴最轻")], "试听清单")',
].join("\n");

const TURN3_KYOTO_ROOT =
  'root = Canvas("京都秋季 3 日赏枫行程", [k_hero, k_days], "错峰古寺与红叶路线", "forest-sage")';
const TURN3_KYOTO_HERO =
  'k_hero = Callout("建议按岚山 → 东山 → 哲学之道三天分区游览，避开团队高峰。", "行程总览", "info")';
const TURN3_KYOTO_DAYS =
  'k_days = Checklist("kyoto-days", [CheckItem("d1", "Day 1 岚山竹林与天龙寺", "07:30 错峰入园"), CheckItem("d2", "Day 2 永观堂与南禅寺", "午后光影最佳")], "每日核心节点")';
const TURN3_KYOTO_FULL = [TURN3_KYOTO_ROOT, TURN3_KYOTO_HERO, TURN3_KYOTO_DAYS].join("\n");

test.describe("Phase 28 (R87): Explicit Dual-Mode Multi-Turn Canvas Evolution (patch vs redraw)", () => {
  let backendProc: ChildProcess | null = null;
  let proxyServer: Server | null = null;
  let tempDir = "";

  let streamTurnCount = 0;
  let turn2PendingGate = createDeferred();
  let turn2PatchedGate = createDeferred();
  let turn3PendingGate = createDeferred();
  let turn3ClearedGate = createDeferred();
  let turn3HalfRootGate = createDeferred();
  let turn3StreamingGate = createDeferred();

  test.beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "unapp-phase28-e2e-"));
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

      if (urlPath === "/api/intent/stream" && req.method === "POST") {
        const raw = await readReqBody(req);
        const body = JSON.parse(raw) as {
          text?: string;
          stream?: { runId?: string; surfaceId?: string; baseRevision?: number };
        };
        const runId = body.stream?.runId || `run-${Date.now()}`;
        const surfaceId = body.stream?.surfaceId || `surf-${Date.now()}`;
        const baseRevision = body.stream?.baseRevision ?? 0;
        let seq = 0;
        const emit = (type: string, extra: Record<string, unknown> = {}) => {
          seq += 1;
          writeSseFrame(res, type, {
            type,
            runId,
            surfaceId,
            baseRevision,
            seq,
            ...extra,
          });
        };

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });

        streamTurnCount += 1;
        const turn = streamTurnCount;
        const now = Date.now();

        if (turn === 1) {
          emit("start", { mode: "create", provider: "codex" });
          emit("text_delta", { delta: TURN1_HEADPHONE_PROGRAM });
          emit("commit", {
            openuiProgram: TURN1_HEADPHONE_PROGRAM,
            title: "降噪耳机选购对比",
          });
          res.end();
          return;
        }

        if (turn === 2) {
          emit("start", { mode: "create", provider: "codex" });
          emit("activity_step", {
            step: {
              id: "phase:patch",
              kind: "synthesis",
              title: "正在按新预算局部更新…",
              status: "running",
              startedAt: now,
            },
          });
          // Send partial directive prefix first ("pending" state)
          emit("text_delta", { delta: "# mode: pat" });
          await turn2PendingGate.promise;

          // Resolve `# mode: patch` and stream partial metrics statement
          emit("canvas_mode", { mode: "patch" });
          emit("text_delta", { delta: `ch\n${TURN2_METRICS_PATCH}` });
          await turn2PatchedGate.promise;

          emit("commit", {
            openuiProgram: TURN2_COMMITTED_PROGRAM,
            title: "降噪耳机选购对比",
            canvasMode: "patch",
            evolutionMode: "refine",
          });
          res.end();
          return;
        }

        // Turn 3: Explicit `# mode: redraw`
        emit("start", { mode: "create", provider: "codex" });
        emit("activity_step", {
          step: {
            id: "phase:redraw",
            kind: "synthesis",
            title: "正在清空旧画布并重新规划行程…",
            status: "running",
            startedAt: now,
          },
        });
        // Step 3A: Partial prefix `# mode: red` -> still pending (must keep old canvas until resolved)
        emit("text_delta", { delta: "# mode: red" });
        await turn3PendingGate.promise;

        // Step 3B: Directive completes -> emit canvas_mode: "redraw" + newline -> old canvas MUST clear immediately!
        emit("canvas_mode", { mode: "redraw" });
        emit("text_delta", { delta: "raw\n" });
        await turn3ClearedGate.promise;

        // Step 3C: Half-typed root line -> must stay in clean redraw build stage with zero old headphone blocks
        emit("text_delta", { delta: 'root = Canvas("京都秋季 3 日赏枫行程", [' });
        await turn3HalfRootGate.promise;

        // Step 3D: Complete fresh root + first child -> fresh canvas streams cleanly from scratch
        emit("text_delta", {
          delta: `k_hero, k_days], "错峰古寺与红叶路线", "forest-sage")\n${TURN3_KYOTO_HERO}\n`,
        });
        await turn3StreamingGate.promise;

        // Step 3E: Second child + commit
        emit("text_delta", { delta: TURN3_KYOTO_DAYS });
        emit("commit", {
          openuiProgram: TURN3_KYOTO_FULL,
          title: "京都秋季 3 日赏枫行程",
          canvasMode: "redraw",
          evolutionMode: "morph",
        });
        res.end();
        return;
      }

      const proxyReq = httpRequest(
        {
          hostname: "127.0.0.1",
          port: BACKEND_PORT,
          path: req.url || "/",
          method: req.method,
          headers: {
            ...req.headers,
            host: `127.0.0.1:${BACKEND_PORT}`,
            origin: `http://127.0.0.1:${BACKEND_PORT}`,
          },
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

    await new Promise<void>((resolve) => {
      proxyServer!.listen(PROXY_PORT, "127.0.0.1", resolve);
    });
  });

  test.afterAll(async () => {
    turn2PendingGate.resolve();
    turn2PatchedGate.resolve();
    turn3PendingGate.resolve();
    turn3ClearedGate.resolve();
    turn3HalfRootGate.resolve();
    turn3StreamingGate.resolve();
    if (proxyServer) {
      await new Promise<void>((resolve) => proxyServer!.close(() => resolve()));
    }
    if (backendProc && !backendProc.killed) {
      backendProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!backendProc.killed) backendProc.kill("SIGKILL");
    }
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  test("Turn 1 initial -> Turn 2 # mode: patch keeps subject -> Turn 3 # mode: redraw clears old canvas first -> timeline scrubber previews prior turns", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto(`${ORIGIN}/?scope=phase28-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // --- Turn 1: Initial headphone comparison canvas ---
    await page.locator("[data-pa]").fill("帮我对比 2000 元内适合通勤的降噪耳机");
    await page.locator(".composer .send").click();

    const canvas = page.locator('[data-openui-canvas="true"]');
    await expect(canvas).toBeVisible();
    await expect(canvas).toContainText("优先比较佩戴舒适度");
    await expect(canvas.locator('[data-openui-metric-bento="true"]')).toContainText("¥2,000");
    await expect(canvas.locator('[data-openui-checklist="hp-checks"]')).toContainText("Sony WH-1000XM5");

    // --- Turn 2: `# mode: patch` keeps untouched blocks mounted & streams partial changes in place ---
    await page.locator("[data-pa]").fill("把预算上限调成 1500 元，其它保持不变");
    await page.locator(".composer .send").click();

    const compactStage = page.locator('[data-live-execution-stage][data-compact="true"]');
    await expect(compactStage).toBeVisible();

    // While `# mode: pat` is pending: Turn 1 canvas stays continuously visible with zero directive text leak!
    await expect(canvas).toBeVisible();
    const hpChecklist = canvas.locator('[data-openui-checklist="hp-checks"]');
    const boxBeforePatch = await hpChecklist.boundingBox();
    expect(boxBeforePatch).not.toBeNull();
    expect(boxBeforePatch!.height).toBeGreaterThan(20);
    await expect(page.locator("body")).not.toContainText("# mode:");

    // Release patch delta -> metrics updates LIVE to ¥1,500 while hero & checklist stay continuously visible!
    turn2PendingGate.resolve();
    await expect(canvas.locator('[data-openui-metric-bento="true"]')).toContainText("¥1,500");
    await expect(canvas).toContainText("优先比较佩戴舒适度");
    await expect(hpChecklist).toContainText("Sony WH-1000XM5");
    await expect(page.locator('[data-canvas-evolution-mode="patch"]')).toBeVisible();
    await expect(page.locator("body")).not.toContainText("# mode:");

    // Finish Turn 2 commit
    turn2PatchedGate.resolve();
    await expect(compactStage).toHaveCount(0);
    await expect(canvas.locator('[data-openui-metric-bento="true"]')).toContainText("¥1,500");
    await expect(hpChecklist).toContainText("Sony WH-1000XM5");

    // --- Turn 3: `# mode: redraw` clears old canvas IMMEDIATELY, then streams brand-new screen from scratch ---
    await page.locator("[data-pa]").fill("算了，帮我彻底重画成一份京都秋季 3 日赏枫行程");
    await page.locator(".composer .send").click();

    // Step 3A: While `# mode: red` is still pending, old canvas hasn't flashed away prematurely and zero directive leaks
    await expect(canvas).toBeVisible();
    await expect(hpChecklist).toContainText("Sony WH-1000XM5");
    await expect(page.locator("body")).not.toContainText("# mode:");

    // Step 3B: `# mode: redraw` resolves -> old headphone canvas MUST unmount/clear immediately into clean build stage!
    turn3PendingGate.resolve();
    const redrawClearingStage = page.locator('[data-canvas-redraw-clearing="true"]');
    await expect(redrawClearingStage).toBeVisible();
    await expect(redrawClearingStage).toHaveAttribute("data-canvas-evolution-mode", "redraw");
    await expect(page.locator('[data-openui-canvas="true"]')).toHaveCount(0);
    await expect(page.locator('[data-openui-checklist="hp-checks"]')).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("Sony WH-1000XM5");
    await expect(page.locator("body")).not.toContainText("# mode:");

    // Step 3C: Half-typed `root = Canvas(` keeps redraw stage clean with zero old blocks
    turn3ClearedGate.resolve();
    await page.waitForTimeout(150);
    await expect(redrawClearingStage).toBeVisible();
    await expect(page.locator('[data-openui-checklist="hp-checks"]')).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("Sony WH-1000XM5");

    // Step 3D: Fresh root + k_hero arrives -> brand-new Kyoto canvas streams cleanly with zero old headphone blocks!
    turn3HalfRootGate.resolve();
    await expect(canvas).toBeVisible();
    await expect(canvas).toContainText("岚山");
    await expect(page.locator('[data-canvas-evolution-mode="redraw"]')).toBeVisible();
    await expect(page.locator('[data-openui-checklist="hp-checks"]')).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("Sony WH-1000XM5");
    await expect(page.locator("body")).not.toContainText("# mode:");

    // Step 3E: Commit Turn 3 -> complete fresh Kyoto itinerary canvas, zero old blocks, zero directive text
    turn3StreamingGate.resolve();
    await expect(canvas.locator('[data-openui-checklist="kyoto-days"]')).toContainText("Day 1 岚山竹林与天龙寺");
    await expect(canvas.locator('[data-openui-checklist="kyoto-days"]')).toContainText("Day 2 永观堂与南禅寺");
    await expect(page.locator('[data-openui-checklist="hp-checks"]')).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("Sony WH-1000XM5");
    await expect(page.locator("body")).not.toContainText("# mode:");

    // --- Right-edge timeline scrubber preserves Turn 1 & Turn 2 history cleanly ---
    const rail = page.locator("[data-papp-timeline-rail]").first();
    await expect(rail).toBeVisible();
    const tickCount = await rail.locator("[data-timeline-tick]").count();
    expect(tickCount).toBeGreaterThanOrEqual(3);

    await rail.locator('[data-timeline-tick="0"]').hover();
    const previewCard = page.locator("[data-timeline-preview-card]");
    await expect(previewCard).toBeVisible();
    await previewCard.locator("[data-timeline-preview-btn]").click();

    // Previewing Turn 1 restores the original headphone canvas!
    await expect(canvas).toContainText("Sony WH-1000XM5");
    await expect(canvas.locator('[data-openui-metric-bento="true"]')).toContainText("¥2,000");

    // Return to latest Turn 3 Kyoto canvas via latest tick
    const lastTickIdx = tickCount - 1;
    await rail.locator(`[data-timeline-tick="${lastTickIdx}"]`).hover();
    await expect(previewCard).toBeVisible();
    await previewCard.locator("[data-timeline-return-latest]").click();
    await expect(canvas.locator('[data-openui-checklist="kyoto-days"]')).toContainText("Day 1 岚山竹林与天龙寺");
    await expect(page.locator("body")).not.toContainText("Sony WH-1000XM5");

    // --- Mobile 390x844 viewport check + zero banned terms ---
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const mobileAudit = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      bodyText: document.body.innerText,
    }));
    expect(mobileAudit.scrollWidth).toBeLessThanOrEqual(mobileAudit.clientWidth + 1);
    expect(mobileAudit.bodyText).not.toMatch(/\bPApp\b|轻应用/);
    expect(mobileAudit.bodyText).not.toMatch(/# ?mode:/i);

    expect(errors).toEqual([]);
  });
});
