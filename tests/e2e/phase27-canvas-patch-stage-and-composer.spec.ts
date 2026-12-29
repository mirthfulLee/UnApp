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

const BACKEND_PORT = Number(process.env.UNAPP_PHASE27_BACKEND_PORT?.trim() || "4357");
const PROXY_PORT = Number(process.env.UNAPP_PHASE27_PROXY_PORT?.trim() || "4356");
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

const TURN1_CANVAS_PROGRAM = [
  'root = Canvas("居家寿喜烧与火锅备菜计划", [hero, metrics, checklist], "2 人份周末宅家方案", "warm-amber")',
  'hero = Callout("建议准备牛油+菌菇鸳鸯锅底，搭配经典肥牛与蔬菜拼盘。", "总览", "info")',
  'metrics = MetricBento([Metric("预计预算", "¥220"), Metric("用餐人数", "2 人"), Metric("备菜耗时", "35 分钟")])',
  'checklist = Checklist("hotpot-shop", [CheckItem("i1", "肥牛卷 300g", "原切冰鲜"), CheckItem("i2", "娃娃菜与金针菇", "洗净沥干")], "核心采购清单")',
].join("\n");

const TURN2_PATCH_PART1 =
  'checklist = Checklist("hotpot-shop", [CheckItem("i1", "和牛肥牛卷 300g", "寿喜烧薄切"), ';
const TURN2_PATCH_PART2 =
  'CheckItem("i2", "寿喜烧风味汤底 1 袋", "日式甜咸口"), CheckItem("i3", "无菌蛋 4 枚", "蘸料必备")], "寿喜烧采购清单")';
const TURN2_FULL_PATCH = TURN2_PATCH_PART1 + TURN2_PATCH_PART2;

const TURN3_PATCH =
  'checklist = Checklist("hotpot-shop", [CheckItem("i1", "和牛肥牛卷 300g", "寿喜烧薄切"), CheckItem("i2", "寿喜烧风味汤底 1 袋", "日式甜咸口"), CheckItem("i3", "无菌蛋 4 枚", "蘸料必备"), CheckItem("i4", "乌冬面 2 份", "收尾主食")], "寿喜烧采购清单（含主食）")';

test.describe("Phase 27M: LiveExecutionStage layout & spinners, default-on ContextUsageRing, smart hover suppression, and zero-blanking incremental OpenUI patching", () => {
  let backendProc: ChildProcess | null = null;
  let proxyServer: Server | null = null;
  let tempDir = "";

  let streamTurnCount = 0;
  let turn1Gate = createDeferred();
  let turn2MidGate1 = createDeferred();
  let turn2MidGate2 = createDeferred();
  let turn3Gate = createDeferred();
  let evictedPayloads: Array<Record<string, unknown>> = [];

  test.beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "unapp-phase27-e2e-"));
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

      if (urlPath === "/api/sessions/evict" && req.method === "POST") {
        const raw = await readReqBody(req);
        try {
          evictedPayloads.push(JSON.parse(raw) as Record<string, unknown>);
        } catch {
          evictedPayloads.push({});
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, evicted: 1 }));
        return;
      }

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
          emit("activity_step", {
            step: {
              id: "phase:understand",
              kind: "plan",
              title: "正在理解需求并规划服务…",
              status: "running",
              startedAt: now,
            },
          });
          emit("activity_step", {
            step: {
              id: "phase:reply",
              kind: "synthesis",
              title: "正在整理食材与锅底建议…",
              status: "running",
              startedAt: now + 300,
            },
          });
          emit("activity_step", {
            step: {
              id: "phase:reasoning",
              kind: "reasoning",
              title: "正在生成交互式采购画布…",
              status: "running",
              startedAt: now + 600,
            },
          });

          await turn1Gate.promise;

          emit("text_delta", { delta: TURN1_CANVAS_PROGRAM });
          const contextUsage = {
            usedTokens: 40_800,
            maxTokens: 272_000,
            ratio: 0.15,
            estimated: false,
          };
          emit("commit", {
            openuiProgram: TURN1_CANVAS_PROGRAM,
            title: "居家寿喜烧与火锅备菜计划",
            backendSession: {
              agentId: "codex",
              sessionId: "sess-p27-1",
              turnCount: 1,
              updatedAt: Date.now(),
              contextUsage,
            },
            contextUsage,
          });
          res.end();
          return;
        }

        if (turn === 2) {
          emit("start", { mode: "patch", provider: "codex" });
          emit("activity_step", {
            step: {
              id: "phase:patch",
              kind: "synthesis",
              title: "正在原地更新采购清单…",
              status: "running",
              startedAt: now,
            },
          });
          // Send incomplete line first -> existing hero/metrics/checklist must stay mounted with zero blanking!
          emit("text_delta", { delta: TURN2_PATCH_PART1 });

          await turn2MidGate1.promise;

          // Complete balanced statement mid-stream -> live statement-level merge updates checklist in place!
          emit("text_delta", { delta: TURN2_PATCH_PART2 });

          await turn2MidGate2.promise;

          const contextUsage = {
            usedTokens: 108_800,
            maxTokens: 272_000,
            ratio: 0.4,
            estimated: false,
          };
          emit("commit", {
            openuiProgram: TURN2_FULL_PATCH,
            title: "居家寿喜烧与火锅备菜计划",
            backendSession: {
              agentId: "codex",
              sessionId: "sess-p27-1",
              turnCount: 2,
              updatedAt: Date.now(),
              contextUsage,
            },
            contextUsage,
          });
          res.end();
          return;
        }

        // Turn 3+: long multi-line prompt verifying positive hover preview
        emit("start", { mode: "patch", provider: "codex" });
        emit("activity_step", {
          step: {
            id: "phase:patch3",
            kind: "synthesis",
            title: "正在补充收尾主食清单…",
            status: "running",
            startedAt: now,
          },
        });

        await turn3Gate.promise;

        emit("text_delta", { delta: TURN3_PATCH });
        const contextUsage = {
          usedTokens: 149_600,
          maxTokens: 272_000,
          ratio: 0.55,
          estimated: false,
        };
        emit("commit", {
          openuiProgram: TURN3_PATCH,
          title: "居家寿喜烧与火锅备菜计划",
          backendSession: {
            agentId: "codex",
            sessionId: "sess-p27-1",
            turnCount: 3,
            updatedAt: Date.now(),
            contextUsage,
          },
          contextUsage,
        });
        res.end();
        return;
      }

      // Proxy all other HTTP requests to the isolated vite preview server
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
    turn1Gate.resolve();
    turn2MidGate1.resolve();
    turn2MidGate2.resolve();
    turn3Gate.resolve();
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

  test("End-to-end R82 + R83 + R84 + R85 + Mobile 390x844 checks", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto(`${ORIGIN}/?scope=phase27-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // --- R83 (Default-ON): ContextUsageRing is visible by default in .sendTools at 0% ---
    const ring = page.locator('.sendTools [data-testid="composer-context-ring"]');
    await expect(ring).toBeVisible();
    await expect(ring).toHaveAttribute("data-context-ratio", "0");
    await expect(ring).toHaveAttribute("data-has-session", "false");
    await expect(ring.locator(".ctxRingArc")).toHaveCount(0);

    // --- R82: Submit a long multi-line prompt and verify LiveExecutionStage geometry, sequential spinners, & expandable full request ---
    const longMultilinePrompt = [
      "我周日准备自己在家做一顿日式寿喜烧火锅，帮我规划 2 人份采购清单和预算：",
      "1. 核心肉类与蔬菜搭配（预算控制在 220 元左右）",
      "2. 锅底调配与蘸料准备步骤",
    ].join("\n");

    await page.locator("[data-pa]").fill(longMultilinePrompt);
    await page.locator(".composer .send").click();

    const liveStage = page.locator("[data-live-execution-stage]");
    await expect(liveStage).toBeVisible();

    // Verify task <h1> sits cleanly ABOVE the unified stage card (never sandwiched)
    const headerH1 = liveStage.locator("[data-live-task-header] h1");
    const stageCard = liveStage.locator("[data-live-stage-card]");
    await expect(headerH1).toBeVisible();
    await expect(stageCard).toBeVisible();
    const h1Box = await headerH1.boundingBox();
    const cardBox = await stageCard.boundingBox();
    expect(h1Box).not.toBeNull();
    expect(cardBox).not.toBeNull();
    expect(h1Box!.y + h1Box!.height).toBeLessThanOrEqual(cardBox!.y + 4);

    // Verify only the final sequential step spins while prior steps auto-completed with checkmarks
    const stepUnderstand = liveStage.locator('[data-building-step="phase:understand"]');
    const stepReply = liveStage.locator('[data-building-step="phase:reply"]');
    const stepReasoning = liveStage.locator('[data-building-step="phase:reasoning"]');
    await expect(stepUnderstand).toHaveAttribute("data-step-status", "done");
    await expect(stepReply).toHaveAttribute("data-step-status", "done");
    await expect(stepReasoning).toHaveAttribute("data-step-status", "running");
    await expect(stepUnderstand.locator(".spin")).toHaveCount(0);
    await expect(stepReply.locator(".spin")).toHaveCount(0);
    await expect(stepReasoning.locator(".spin")).toHaveCount(1);

    // Verify on-demand expandable & collapsible full sent-request disclosure
    const disclosure = liveStage.locator('[data-testid="sent-request-disclosure"]');
    const toggleBtn = disclosure.locator('[data-testid="sent-request-toggle"]');
    await expect(disclosure).toBeVisible();
    await expect(toggleBtn).toBeVisible();
    await expect(disclosure.locator('[data-testid="sent-request-full"]')).toHaveCount(0);

    await toggleBtn.click();
    const fullReq = disclosure.locator('[data-testid="sent-request-full"]');
    await expect(fullReq).toBeVisible();
    await expect(fullReq).toContainText("1. 核心肉类与蔬菜搭配");
    await expect(fullReq).toContainText("2. 锅底调配与蘸料准备步骤");
    const whiteSpace = await fullReq.evaluate((el) => getComputedStyle(el).whiteSpace);
    expect(whiteSpace).toBe("pre-wrap");

    await toggleBtn.click();
    await expect(disclosure.locator('[data-testid="sent-request-full"]')).toHaveCount(0);

    // Release Turn 1 -> canvas renders & ContextUsageRing updates live to 15%
    turn1Gate.resolve();

    const canvas = page.locator('[data-openui-canvas="true"]');
    await expect(canvas).toBeVisible();
    await expect(canvas).toContainText("牛油+菌菇鸳鸯锅底");
    await expect(canvas.locator('[data-openui-metric-bento="true"]')).toContainText("¥220");
    await expect(canvas.locator('[data-openui-checklist="hotpot-shop"]')).toContainText("肥牛卷 300g");

    // R83: Ring updated immediately to 15% with visible progress arc
    await expect(ring).toHaveAttribute("data-context-ratio", "15");
    await expect(ring).toHaveAttribute("data-has-session", "true");
    await expect(ring.locator(".ctxRingArc")).toHaveCount(1);

    // --- R84 (Short prompt suppression) + R85 (Zero-blanking incremental OpenUI patch) ---
    const shortFollowUp = "我好久没吃寿喜烧火锅了，准备自己做一下试试。";
    await page.locator("[data-pa]").fill(shortFollowUp);
    await page.locator(".composer .send").click();

    // Wait for compact top execution banner to mount during Turn 2
    const compactStage = page.locator('[data-live-execution-stage][data-compact="true"]');
    await expect(compactStage).toBeVisible();

    // R84: Short single-line running prompt fits completely -> hovering does NOT open duplicate popover!
    const runningRow = page.locator('[data-composer-status="running"]');
    await expect(runningRow).toBeVisible();
    await expect(runningRow).toContainText(shortFollowUp);
    await expect(runningRow).toHaveAttribute("data-running-request-previewable", "false");
    await runningRow.hover();
    await page.waitForTimeout(200);
    await expect(page.locator('[data-request-preview-popover="true"]')).toHaveCount(0);

    // R85 mid-stream check #1 (while incomplete trailing line is buffered):
    // Existing <OpenUICanvas>, untouched hero & metrics remain continuously mounted with ZERO skeleton blanking!
    await expect(canvas).toBeVisible();
    await expect(canvas).toContainText("牛油+菌菇鸳鸯锅底");
    await expect(canvas.locator('[data-openui-metric-bento="true"]')).toContainText("¥220");
    await expect(canvas.locator('[data-openui-metric-bento="true"]')).toContainText("35 分钟");
    await expect(page.locator(".pappBuildSkeleton")).toHaveCount(0);

    // R85 mid-stream check #2: emit balanced partial checklist patch BEFORE commit -> live in-place update!
    turn2MidGate1.resolve();
    await expect(canvas.locator('[data-openui-checklist="hotpot-shop"]')).toContainText("寿喜烧风味汤底 1 袋");
    await expect(canvas.locator('[data-openui-checklist="hotpot-shop"]')).toContainText("无菌蛋 4 枚");
    await expect(canvas).toContainText("牛油+菌菇鸳鸯锅底");
    await expect(canvas.locator('[data-openui-metric-bento="true"]')).toContainText("¥220");
    await expect(page.locator(".pappBuildSkeleton")).toHaveCount(0);

    // Finish Turn 2 commit -> preserved hero/metrics + updated checklist + ContextUsageRing grows to 40%!
    turn2MidGate2.resolve();
    await expect(compactStage).toHaveCount(0);
    await expect(canvas).toContainText("牛油+菌菇鸳鸯锅底");
    await expect(canvas.locator('[data-openui-metric-bento="true"]')).toContainText("¥220");
    await expect(canvas.locator('[data-openui-checklist="hotpot-shop"]')).toContainText("寿喜烧风味汤底 1 袋");
    await expect(ring).toHaveAttribute("data-context-ratio", "40");

    // --- R84 (Positive case): Long / multi-line follow-up DOES open hover preview popover ---
    const longFollowUp = [
      "顺便帮我把收尾主食也加到采购清单里，特别是乌冬面和魔芋丝，",
      "另外备注一下每人份量和下锅顺序，方便我周末直接照着买。",
    ].join("\n");
    await page.locator("[data-pa]").fill(longFollowUp);
    await page.locator(".composer .send").click();

    await expect(runningRow).toBeVisible();
    await expect(runningRow).toHaveAttribute("data-running-request-previewable", "true");
    await runningRow.hover();
    const hoverPopover = page.locator('[data-request-preview-popover="true"]');
    await expect(hoverPopover).toBeVisible();
    await expect(hoverPopover).toContainText("顺便帮我把收尾主食也加到采购清单里");
    await expect(hoverPopover).toContainText("另外备注一下每人份量和下锅顺序");

    turn3Gate.resolve();
    await expect(canvas.locator('[data-openui-checklist="hotpot-shop"]')).toContainText("乌冬面 2 份");
    await expect(ring).toHaveAttribute("data-context-ratio", "55");

    // --- R83: Popover token details, 1-click Reset context preserving canvas, & Settings toggle ---
    await ring.click();
    const ctxPopover = page.locator("[data-context-popover]");
    await expect(ctxPopover).toBeVisible();
    await expect(ctxPopover.locator("[data-context-summary]")).toContainText("55%");
    await expect(ctxPopover.locator("[data-context-summary]")).toContainText("150k");
    await expect(ctxPopover.locator("[data-context-summary]")).toContainText("272k");

    await ctxPopover.locator("[data-context-reset-btn]").click();
    await expect(ring).toHaveAttribute("data-context-ratio", "0");
    await expect(ring).toHaveAttribute("data-has-session", "false");
    await expect(ring.locator(".ctxRingArc")).toHaveCount(0);
    // Canvas stays intact after resetting context!
    await expect(canvas).toContainText("牛油+菌菇鸳鸯锅底");
    await expect(canvas.locator('[data-openui-checklist="hotpot-shop"]')).toContainText("乌冬面 2 份");
    expect(evictedPayloads.some((p) => p.sessionId === "sess-p27-1")).toBe(true);

    // Toggle OFF in Settings -> General hides ring; toggle back ON shows it again
    await page.locator("[data-pa-rail] [data-settings-trigger]").click();
    const settingsPanel = page.locator("[data-settings-panel]");
    await expect(settingsPanel).toBeVisible();
    const ctxToggle = settingsPanel.locator("[data-settings-show-context-usage]");
    await expect(ctxToggle).toBeChecked();
    await ctxToggle.click();
    await expect(ctxToggle).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid="composer-context-ring"]')).toHaveCount(0);

    await page.locator("[data-pa-rail] [data-settings-trigger]").click();
    await expect(ctxToggle).not.toBeChecked();
    await ctxToggle.click();
    await expect(ctxToggle).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(ring).toBeVisible();

    // --- Mobile 390x844: zero horizontal overflow & zero banned jargon ---
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const overflowInfo = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      bodyText: document.body.innerText,
    }));
    expect(overflowInfo.scrollWidth).toBeLessThanOrEqual(overflowInfo.clientWidth + 1);
    expect(overflowInfo.bodyText).not.toMatch(/\bPApp\b|轻应用/);

    expect(errors).toEqual([]);
  });
});
