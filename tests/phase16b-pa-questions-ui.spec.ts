import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_PHASE16B_PORT?.trim() || "4382");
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

const DINING_QUESTIONS = [
  {
    id: "budget",
    prompt: "这次聚餐的人均预算大概是多少？",
    options: [
      { id: "mid", label: "50–100元", description: "周边热门聚餐餐厅" },
      { id: "low", label: "20–50元", description: "校内食堂或高性价比简餐" },
      { id: "high", label: "100元以上", description: "包厢聚会或特色餐厅" },
    ],
    recommendedOptionId: "mid",
  },
  {
    id: "seating",
    prompt: "8个人对座位和支付有什么要求？",
    multiSelect: true,
    options: [
      { id: "room", label: "独立包厢" },
      { id: "quiet", label: "安静好聊天" },
      { id: "walk", label: "步行10分钟内" },
    ],
    recommendedOptionId: "room",
  },
];

const SINGLE_QUESTION = [
  {
    id: "dessert",
    prompt: "饭后需要顺便推荐步行5分钟内的甜品或咖啡店吗？",
    options: [
      { id: "yes", label: "需要，附2家甜品店" },
      { id: "no", label: "不需要，专心聚餐即可" },
    ],
    recommendedOptionId: "yes",
  },
];

function makeDiningSpec(title: string) {
  return {
    title,
    layout: "cards",
    fields: [
      { id: "name", label: "餐厅", type: "text", required: true, options: [] },
      {
        id: "area",
        label: "位置",
        type: "choice",
        required: true,
        options: ["校内", "东门", "南门"],
      },
      { id: "budget", label: "人均", type: "money", required: false, options: [] },
      { id: "note", label: "推荐理由", type: "text", required: false, options: [] },
    ],
    month: null,
    filters: ["area"],
    metrics: [
      {
        id: "count",
        label: "候选数",
        op: "count",
        field: null,
        where: null,
        equals: null,
        minus: null,
      },
    ],
    chart: null,
    limit: null,
    progress: null,
  };
}

test.describe("Phase 16B (R58): Non-blocking PA Question Pill, Sidebar Dots, Lazy Popover with Recommended & Other..., Backend Session Reuse, and Dismiss Persistence", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase16b-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
      UNAPP_VAULT_DISABLE: "1",
    };
    delete childEnv.UNAPP_ENABLE_TEST_DEMO;
    delete childEnv.UNAPP_AGENT;
    delete childEnv.UNAPP_PROVIDER;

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
        stdio: "ignore",
      },
    );
    await waitForServer(ORIGIN);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("Full R58 flow: zero auto-popup, pill + sidebar/rail dots, Recommended pre-selected + Other... custom input, Escape preserves draft, Confirm reuses backendSession & surfaceContext.confirmedPreferences, mobile 390px zero-overflow", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const capturedIntents: Array<{
      text: string;
      pappId?: string;
      backendSession?: { agentId: string; sessionId: string; turnCount?: number };
      surfaceContext?: {
        taskKind?: string;
        title?: string;
        confirmedPreferences?: string[];
      };
    }> = [];

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== ORIGIN) return route.abort();

      if (u.pathname === "/api/intent") {
        const body = req.postDataJSON() as {
          text: string;
          pappId?: string;
          backendSession?: { agentId: string; sessionId: string; turnCount?: number };
          surfaceContext?: {
            taskKind?: string;
            title?: string;
            confirmedPreferences?: string[];
          };
        };
        capturedIntents.push({
          text: body.text,
          pappId: body.pappId,
          backendSession: body.backendSession,
          surfaceContext: body.surfaceContext,
        });

        // Turn 1: Create substantive dining PApp with non-blocking paQuestions & backendSession
        if (capturedIntents.length === 1) {
          return route.fulfill({
            json: {
              intent: {
                action: "design",
                spec: makeDiningSpec("紫金港8人聚餐推荐"),
              },
              initialRows: [
                {
                  id: "r1",
                  values: {
                    name: "银泉餐厅二楼包厢",
                    area: "校内",
                    budget: "65",
                    note: "校内步行可达，支持8人大桌",
                  },
                },
                {
                  id: "r2",
                  values: {
                    name: "老娘舅·剑桥公社店",
                    area: "东门",
                    budget: "42",
                    note: "出餐快、高性价比",
                  },
                },
              ],
              paQuestions: DINING_QUESTIONS,
              backendSession: {
                agentId: "codex",
                sessionId: "sess-16b-dining-1",
                turnCount: 1,
                updatedAt: Date.now(),
                contextUsage: { usedTokens: 18000, maxTokens: 272000, ratio: 0.066 },
              },
            },
          });
        }

        // Turn 2: After user confirms preferences -> updates PApp in place via patch & returns no new questions
        return route.fulfill({
          json: {
            intent: {
              action: "patch",
              ops: [
                {
                  op: "title",
                  value: "紫金港8人聚餐 · 独立包厢精选",
                },
                {
                  op: "layout",
                  value: "table",
                },
              ],
            },
            backendSession: {
              agentId: "codex",
              sessionId: body.backendSession?.sessionId ?? "sess-16b-dining-1",
              turnCount: 2,
              updatedAt: Date.now(),
              contextUsage: { usedTokens: 31000, maxTokens: 272000, ratio: 0.114 },
            },
          },
        });
      }

      return route.continue();
    });

    await page.goto(`${ORIGIN}/?scope=phase16b-main-${Date.now()}&stream=off`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // Switch to Simplified Chinese via Settings -> General
    await page.locator("[data-pa-rail] [data-settings-trigger]").click();
    await page.locator('[data-runtime-lang="zh"]').click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await page.keyboard.press("Escape");

    // 1. Submit initial prompt -> substantive PApp renders with ZERO auto-opened modal/popover!
    await page.locator("[data-pa]").fill("今晚紫金港8个人聚餐推荐几家餐厅");
    await page.locator(".composer .send").click();

    await expect(page.locator(".studio h1")).toHaveText("紫金港8人聚餐推荐");
    await expect(page.locator(".studio")).toContainText("银泉餐厅二楼包厢");
    await expect(page.locator("[data-pa-question-popover]")).toHaveCount(0);

    // Independent pill above Composer + soft dots in sidebar & PA rail
    const pill = page.locator("[data-pa-question-pill]");
    await expect(pill).toBeVisible();
    await expect(pill).toHaveAttribute("data-pa-question-count", "2");
    await expect(pill).toContainText("PA 有 2 个小问题");
    await expect(pill).toContainText("点击查看");
    await expect(page.locator("[data-pa-sidebar] [data-pa-question-dot]")).toHaveCount(1);
    await expect(
      page.locator("[data-pa-rail] [data-pa-rail-question-dot]"),
    ).toHaveCount(1);

    // 2. Click pill -> lazy-loaded PaQuestionPopover opens with Recommended pre-selected & built-in Other...
    await page.locator("[data-pa-question-trigger]").click();
    const popover = page.locator("[data-pa-question-popover]");
    await expect(popover).toBeVisible();

    const budgetSection = popover.locator('[data-pa-question-item="budget"]');
    const firstBudgetOpt = budgetSection.locator("[data-pa-question-option]").first();
    await expect(firstBudgetOpt).toHaveAttribute("data-recommended", "true");
    await expect(firstBudgetOpt).toHaveAttribute("aria-pressed", "true");
    await expect(
      firstBudgetOpt.locator("[data-pa-recommended-badge]"),
    ).toHaveText("推荐");
    await expect(
      budgetSection.locator('[data-pa-other-option="budget"]'),
    ).toContainText("其他…");

    // Switch budget single-select to "20–50元"
    await budgetSection.locator('[data-pa-question-option="low"]').click();
    await expect(
      budgetSection.locator('[data-pa-question-option="low"]'),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(firstBudgetOpt).toHaveAttribute("aria-pressed", "false");

    // Click Other... on seating -> empty custom input disables submit and shows hint
    const seatingSection = popover.locator('[data-pa-question-item="seating"]');
    await seatingSection.locator('[data-pa-other-option="seating"]').click();
    const otherInput = seatingSection.locator('[data-pa-other-input="seating"]');
    await expect(otherInput).toBeVisible();
    await expect(popover.locator("[data-pa-question-validation]")).toBeVisible();
    await expect(popover.locator("[data-pa-question-submit]")).toBeDisabled();

    // Type custom preference, press Escape to hide -> draft MUST be preserved when reopened!
    await otherInput.fill("需要独立包厢且支持校外人员微信支付");
    await expect(popover.locator("[data-pa-question-submit]")).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    // Pill is still visible (Escape did NOT dismiss questions)
    await expect(pill).toBeVisible();

    // Reopen popover -> both changed selection & typed Other text are preserved!
    await page.locator("[data-pa-question-trigger]").click();
    await expect(popover).toBeVisible();
    await expect(
      popover.locator('[data-pa-question-item="budget"] [data-pa-question-option="low"]'),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      popover.locator('[data-pa-other-input="seating"]'),
    ).toHaveValue("需要独立包厢且支持校外人员微信支付");

    // Check mobile 390x844 viewport with popover open AND with pill visible: ZERO horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOverflowPopover = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(mobileOverflowPopover).toBe(false);
    const popBox = await popover.boundingBox();
    expect(popBox).not.toBeNull();
    expect(popBox!.x).toBeGreaterThanOrEqual(0);
    expect(popBox!.x + popBox!.width).toBeLessThanOrEqual(391);
    await page.setViewportSize({ width: 1440, height: 920 });

    // 3. Click "确认并更新" -> pill & dots vanish immediately, reuses backendSession & sends confirmedPreferences!
    await popover.locator("[data-pa-question-submit]").click();

    await expect(page.locator("[data-pa-question-popover]")).toHaveCount(0);
    await expect(page.locator("[data-pa-question-pill]")).toHaveCount(0);
    await expect(page.locator("[data-pa-sidebar] [data-pa-question-dot]")).toHaveCount(0);
    await expect(
      page.locator("[data-pa-rail] [data-pa-rail-question-dot]"),
    ).toHaveCount(0);

    // PApp updated cleanly and old answered questions NEVER resurrect after commitRun!
    await expect(page.locator(".studio h1")).toHaveText("紫金港8人聚餐 · 独立包厢精选");
    await expect(page.locator("[data-pa-question-pill]")).toHaveCount(0);

    // Verify Turn 2 request payload
    expect(capturedIntents.length).toBe(2);
    expect(capturedIntents[1].backendSession?.sessionId).toBe("sess-16b-dining-1");
    expect(capturedIntents[1].text).toContain("补充确认：");
    expect(capturedIntents[1].text).toContain("20–50元");
    expect(capturedIntents[1].text).toContain("需要独立包厢且支持校外人员微信支付");
    expect(capturedIntents[1].surfaceContext?.confirmedPreferences?.length).toBe(2);
    expect(
      capturedIntents[1].surfaceContext?.confirmedPreferences?.some((s) =>
        s.includes("需要独立包厢且支持校外人员微信支付"),
      ),
    ).toBe(true);

    expect(errors).toEqual([]);
  });

  test("Dismiss via × or Dismiss button makes ZERO /api/intent* calls and persists across reload", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    let intentCallCount = 0;

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== ORIGIN) return route.abort();

      if (u.pathname === "/api/intent" || u.pathname === "/api/intent/stream") {
        intentCallCount += 1;
        return route.fulfill({
          json: {
            intent: {
              action: "design",
              spec: makeDiningSpec("聚餐甜品备选"),
            },
            initialRows: [
              {
                id: "d1",
                values: {
                  name: "紫金港甜品屋",
                  area: "南门",
                  budget: "28",
                  note: "手工芋圆口碑好",
                },
              },
            ],
            paQuestions: SINGLE_QUESTION,
          },
        });
      }
      return route.continue();
    });

    await page.goto(`${ORIGIN}/?scope=phase16b-dismiss-${Date.now()}`);
    await page.locator("[data-pa-rail] [data-settings-trigger]").click();
    await page.locator('[data-runtime-lang="zh"]').click();
    await page.keyboard.press("Escape");

    await page.locator("[data-pa]").fill("找一家紫金港附近甜品店");
    await page.locator(".composer .send").click();
    await expect(page.locator(".studio h1")).toHaveText("聚餐甜品备选");
    expect(intentCallCount).toBe(1);

    // Single-question pill previews exact prompt + "选择偏好"
    const pill = page.locator("[data-pa-question-pill]");
    await expect(pill).toBeVisible();
    await expect(pill).toContainText("PA 想确认：饭后需要顺便推荐步行5分钟内的甜品或咖啡店吗？");
    await expect(pill).toContainText("选择偏好");
    await expect(page.locator("[data-pa-sidebar] [data-pa-question-dot]")).toHaveCount(1);

    // Open popover and click "暂不回答" -> closes immediately with ZERO extra /api/intent* calls
    await page.locator("[data-pa-question-trigger]").click();
    await expect(page.locator("[data-pa-question-popover]")).toBeVisible();
    await page.locator("[data-pa-question-dismiss]").click();

    await expect(page.locator("[data-pa-question-popover]")).toHaveCount(0);
    await expect(page.locator("[data-pa-question-pill]")).toHaveCount(0);
    await expect(page.locator("[data-pa-sidebar] [data-pa-question-dot]")).toHaveCount(0);
    await expect(
      page.locator("[data-pa-rail] [data-pa-rail-question-dot]"),
    ).toHaveCount(0);
    expect(intentCallCount).toBe(1);

    // Reload page -> dismissed state persists and pill NEVER resurrects!
    await page.reload();
    await expect(page.locator(".studio h1")).toHaveText("聚餐甜品备选");
    await expect(page.locator("[data-pa-question-pill]")).toHaveCount(0);
    await expect(page.locator("[data-pa-sidebar] [data-pa-question-dot]")).toHaveCount(0);
    expect(intentCallCount).toBe(1);

    expect(errors).toEqual([]);
  });

  test("Quick × on pill dismisses directly with ZERO /api/intent* calls and persists across reload", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    let intentCallCount = 0;

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== ORIGIN) return route.abort();

      if (u.pathname === "/api/intent" || u.pathname === "/api/intent/stream") {
        intentCallCount += 1;
        return route.fulfill({
          json: {
            intent: {
              action: "design",
              spec: makeDiningSpec("Campus Coffee Picks"),
            },
            initialRows: [
              {
                id: "c1",
                values: {
                  name: "East Gate Roasters",
                  area: "东门",
                  budget: "32",
                  note: "Quiet pour-over bar",
                },
              },
            ],
            paQuestions: [
              {
                id: "wifi",
                prompt: "Do you need power outlets and fast Wi-Fi?",
                options: [
                  { id: "yes", label: "Yes, for laptop work" },
                  { id: "no", label: "No, casual chat only" },
                ],
                recommendedOptionId: "yes",
              },
            ],
          },
        });
      }
      return route.continue();
    });

    await page.goto(`${ORIGIN}/?scope=phase16b-pillx-${Date.now()}`);
    await page.locator("[data-pa]").fill("Find quiet coffee shops near East Gate");
    await page.locator(".composer .send").click();
    await expect(page.locator(".studio h1")).toHaveText("Campus Coffee Picks");
    expect(intentCallCount).toBe(1);

    const pill = page.locator("[data-pa-question-pill]");
    await expect(pill).toBeVisible();
    await expect(pill).toContainText("PA asks: Do you need power outlets and fast Wi-Fi?");
    await expect(pill).toContainText("Choose");

    // Click × directly on the pill without even opening popover
    await page.locator("[data-pa-question-dismiss-pill]").click();
    await expect(pill).toHaveCount(0);
    await expect(page.locator("[data-pa-sidebar] [data-pa-question-dot]")).toHaveCount(0);
    expect(intentCallCount).toBe(1);

    // Reload -> stays dismissed
    await page.reload();
    await expect(page.locator(".studio h1")).toHaveText("Campus Coffee Picks");
    await expect(page.locator("[data-pa-question-pill]")).toHaveCount(0);
    expect(intentCallCount).toBe(1);

    expect(errors).toEqual([]);
  });
});
