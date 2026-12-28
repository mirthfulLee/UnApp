import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_PHASE19_PORT?.trim() || "4387");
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

async function setupZhHost(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("personal-agent.language.1", "zh");
  });
  await page.route("**/api/status", async (route) => {
    await route.fulfill({
      json: {
        ready: true,
        provider: "codex",
        providers: {
          codex: { ready: true, label: "Codex" },
        },
        activeAgentId: "codex",
        enabledAgentIds: ["codex"],
        agents: [
          {
            id: "codex",
            name: "Codex",
            kind: "codex",
            ready: true,
            enabled: true,
            detected: true,
          },
        ],
      },
    });
  });
  await page.route("**/api/agents/models*", async (route) => {
    await route.fulfill({ json: { agentId: "codex", models: [], efforts: [] } });
  });
}

function makeMiniSpec(title: string) {
  return {
    title,
    layout: "cards" as const,
    fields: [
      { id: "name", label: "项目", type: "text" as const, required: true, options: [] },
      { id: "mode", label: "交互方式", type: "choice" as const, required: true, options: ["桌面 GUI", "终端 TUI"] },
    ],
    month: null,
    filters: ["mode"],
    metrics: [
      {
        id: "count",
        label: "候选数",
        op: "count" as const,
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

function makeCompareSpec(title: string) {
  return {
    title,
    layout: "table" as const,
    fields: [
      { id: "repo", label: "仓库", type: "text" as const, required: true, options: [] },
      { id: "stars", label: "Star 数", type: "text" as const, required: true, options: [] },
      { id: "tier", label: "梯队", type: "choice" as const, required: true, options: ["首选", "备选"] },
    ],
    month: null,
    filters: ["tier"],
    metrics: [
      {
        id: "total",
        label: "对比项目",
        op: "count" as const,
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

test.describe("Phase 19 (R68 + R69 + R70): Clean progress bar + full-request hover, single-turn scrubber preview, and cancel snapshot", () => {
  test.setTimeout(90_000);

  let server: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase19-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
      UNAPP_VAULT_DISABLE: "1",
      UNAPP_OFFLINE_PLUGINS: "1",
    };
    delete childEnv.UNAPP_ENABLE_TEST_DEMO;
    delete childEnv.UNAPP_AGENT;
    delete childEnv.UNAPP_PROVIDER;

    server = spawn(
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
    if (server && !server.killed) {
      server.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 350));
      if (!server.killed) server.kill("SIGKILL");
    }
    server = null;
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("R68: Composer running & queued rows strip agent/title/processing prefixes and show complete multi-line request popover on hover", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await setupZhHost(page);
    await page.setViewportSize({ width: 1280, height: 820 });

    const surfaceTitle = "开源 Coding Agent 管理工作台推荐";
    let releaseFollowup!: () => void;
    const followupGate = new Promise<void>((r) => {
      releaseFollowup = r;
    });
    let releaseQueued!: () => void;
    const queuedGate = new Promise<void>((r) => {
      releaseQueued = r;
    });

    await page.route("**/api/intent/stream", async (route) => {
      await route.fulfill({ status: 404, body: "fallback" });
    });

    let callIndex = 0;
    await page.route("**/api/intent", async (route) => {
      callIndex += 1;
      if (callIndex === 1) {
        return route.fulfill({
          json: {
            intent: {
              action: "answer",
              title: surfaceTitle,
              answer: "推荐先看 Agent Deck 和 Superset。",
              basis: "solo",
              evidence: "",
              reason: "",
              skills: [],
            },
          },
        });
      }
      if (callIndex === 2) {
        await followupGate;
        return route.fulfill({
          json: {
            intent: {
              action: "answer",
              title: surfaceTitle,
              answer: "已根据补充确认把 Superset 排在首位。",
              basis: "solo",
              evidence: "",
              reason: "",
              skills: [],
            },
          },
        });
      }
      await queuedGate;
      return route.fulfill({
        json: {
          intent: {
            action: "answer",
            title: surfaceTitle,
            answer: "已补充排队对比结果。",
            basis: "solo",
            evidence: "",
            reason: "",
            skills: [],
          },
        },
      });
    });

    await page.goto(`${ORIGIN}/?scope=p19-r68-${Date.now()}`, {
      waitUntil: "networkidle",
    });

    const input = page.locator("[data-pa]");
    await expect(input).toBeVisible();

    // Open initial 轻应用
    await input.fill("推荐开源 Coding Agent 管理工作台");
    await input.press("Enter");
    await expect(page.locator("main")).toContainText(surfaceTitle, {
      timeout: 10_000,
    });

    // 1) Send long multi-line follow-up request held in flight
    const longFollowup = [
      "补充确认：",
      "- 你最希望这个统一工作台具备哪种能力？：图形化开发工作台，同时能管理多个终端与 Git Worktree",
      "- 是否需要原生支持 Codex、Claude Code、Antigravity 和 pi 四个工具？：需要，并且要看到实时状态与最终结尾标记END_R68_ACTIVE",
    ].join("\n");
    await input.fill(longFollowup);
    await input.press("Enter");

    // 2) Assert composer progress row has spinner + request preview, ZERO redundant prefixes, ZERO raw title
    const runningRow = page.locator('[data-composer-status="running"]');
    await expect(runningRow).toBeVisible({ timeout: 5_000 });
    await expect(runningRow.locator("svg.spin")).toBeVisible();
    await expect(runningRow.locator("span")).not.toHaveAttribute("title");

    const runningText = await runningRow.innerText();
    expect(runningText).toContain("补充确认：");
    expect(runningText).not.toContain("Codex ·");
    expect(runningText).not.toContain(surfaceTitle);
    expect(runningText).not.toContain("正在处理");
    expect(runningText).not.toContain("Processing");

    // 3) Hover over running progress row -> full multi-line popover appears immediately above the bar
    await runningRow.hover();
    const popover = page.locator(
      '[data-request-preview-popover="true"][data-request-preview-kind="running"]',
    );
    await expect(popover).toBeVisible();
    await expect(popover).toHaveAttribute("role", "tooltip");

    const popoverBody = popover.locator("[data-request-preview-body]");
    const popoverText = await popoverBody.innerText();
    expect(popoverText).toBe(longFollowup);
    expect(popoverText).toContain("END_R68_ACTIVE");
    expect(popoverText).toContain("\n- 你最希望这个统一工作台具备哪种能力？");

    const whiteSpace = await popoverBody.evaluate(
      (el) => getComputedStyle(el).whiteSpace,
    );
    expect(whiteSpace).toBe("pre-wrap");

    // Verify popover is cleanly positioned above the progress row and unclipped inside viewport
    const statusBox = await runningRow.boundingBox();
    const popBox = await popover.boundingBox();
    expect(statusBox).not.toBeNull();
    expect(popBox).not.toBeNull();
    expect(popBox!.y).toBeGreaterThanOrEqual(8);
    expect(popBox!.x).toBeGreaterThanOrEqual(8);
    expect(popBox!.x + popBox!.width).toBeLessThanOrEqual(1280 - 8);
    expect(popBox!.y + popBox!.height).toBeLessThanOrEqual(statusBox!.y + 1);

    // Move mouse away -> popover dismisses cleanly
    await page.mouse.move(20, 20);
    await expect(popover).toHaveCount(0, { timeout: 2_000 });

    // 4) Queue a second multi-line request while the first is still running
    const longQueued = [
      "第二条排队需求：",
      "- 请按 GitHub Star 数与近 30 天活跃度排序",
      "- 并标注是否支持 macOS 原生客户端与快捷键切换 END_R68_QUEUED",
    ].join("\n");
    await input.fill(longQueued);
    await input.press("Enter");

    const queuedTrigger = page.locator("[data-queued-request-trigger]").first();
    await expect(queuedTrigger).toBeVisible();
    await expect(queuedTrigger).not.toHaveAttribute("title");

    const queuedRowText = await queuedTrigger.innerText();
    expect(queuedRowText).toContain("第二条排队需求：");
    expect(queuedRowText).not.toContain("Codex ·");
    expect(queuedRowText).not.toContain(surfaceTitle);

    // Hover over queued item -> full multi-line queued request appears above
    await queuedTrigger.hover();
    const queuedPopover = page.locator(
      '[data-request-preview-popover="true"][data-request-preview-kind="queued"]',
    );
    await expect(queuedPopover).toBeVisible();
    const queuedPopoverText = await queuedPopover
      .locator("[data-request-preview-body]")
      .innerText();
    expect(queuedPopoverText).toBe(longQueued);
    expect(queuedPopoverText).toContain("END_R68_QUEUED");

    // Move mouse away -> popover closes cleanly
    await page.mouse.move(20, 20);
    await expect(queuedPopover).toHaveCount(0, { timeout: 2_000 });

    // Cleanly release pending requests before ending
    releaseFollowup();
    releaseQueued();
    await expect(page.locator('[data-composer-status="running"]')).toHaveCount(
      0,
      { timeout: 10_000 },
    );
    expect(errors).toEqual([]);
  });

  test("R69 + R70: Single-turn focused scrubber preview (zero neighbor leak, Markdown-free snippet, in-flight Turn #3, diagonal aim lock) and Cancel Snapshot across scrubber & Snapshots modal", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.localStorage.setItem("personal-agent.enable-snapshots.1", "1");
    });
    await setupZhHost(page);
    await page.setViewportSize({ width: 1360, height: 860 });

    let releaseTurn3!: () => void;
    const turn3Gate = new Promise<void>((r) => {
      releaseTurn3 = r;
    });

    await page.route("**/api/intent/stream", async (route) => {
      await route.fulfill({ status: 404, body: "fallback" });
    });

    let turnIndex = 0;
    await page.route("**/api/intent", async (route) => {
      turnIndex += 1;
      if (turnIndex === 1) {
        return route.fulfill({
          json: {
            intent: {
              action: "design",
              spec: makeMiniSpec("开源 Coding Agent 管理工作台推荐"),
            },
          },
        });
      }
      if (turnIndex === 2) {
        // Turn 2 morphs into a new spec -> triggers PA auto-snapshot on Turn 1,
        // and carries raw Markdown in its answer/note to verify R69 stripping!
        return route.fulfill({
          json: {
            intent: {
              action: "answer",
              title: "图形化 Coding Agent 工作台首选",
              answer:
                "根据你的偏好，我会把 **Superset 放在第一位**。你需要集中管理 Agent、终端与 Git 分支。\n\n### 最值得尝试的 3 个项目\n| 项目 | 交互方式 | 核心优势 |\n| --- | --- | --- |\n| [Superset](https://example.com) | 桌面 GUI | 多 `Worktree` 隔离 |",
              basis: "solo",
              evidence: "",
              reason: "",
              skills: [],
            },
          },
        });
      }
      await turn3Gate;
      return route.fulfill({
        json: {
          intent: {
            action: "design",
            spec: makeCompareSpec("工作台 Star 与 Commit 活跃度对比"),
          },
          evolutionMode: "morph",
          proactiveSnapshotTitle: "图形化工作台阶段",
        },
      });
    });

    await page.goto(`${ORIGIN}/?scope=p19-r69-r70-${Date.now()}`, {
      waitUntil: "networkidle",
    });

    const input = page.locator("[data-pa]");
    await expect(input).toBeVisible();

    const prompt1 = "我现在有很多不同的 coding agent，有没有统一管理工作台？";
    const prompt2 = "补充确认：- 图形化开发工作台优先";
    const prompt3 = "对比一下这些项目的 star 数和 commit 数量";

    // Turn 1
    await input.fill(prompt1);
    await input.press("Enter");
    await expect(page.locator("main")).toContainText("开源 Coding Agent 管理工作台推荐", {
      timeout: 10_000,
    });

    // Turn 2 (morphs Mini -> Decision, auto-creating PA auto-snapshot on Turn 1!)
    await input.fill(prompt2);
    await input.press("Enter");
    await expect(page.locator("main")).toContainText("Superset 放在第一位", {
      timeout: 10_000,
    });

    // Turn 3 (held in-flight via turn3Gate)
    await input.fill(prompt3);
    await input.press("Enter");

    const rail = page.locator("[data-papp-timeline-rail]");
    await expect(rail).toBeVisible();
    // 3 ticks: completed #1, completed #2, and in-flight #3!
    await expect(rail.locator("[data-timeline-tick]")).toHaveCount(3, {
      timeout: 5_000,
    });
    const tick0 = rail.locator('[data-timeline-tick="0"]');
    const tick1 = rail.locator('[data-timeline-tick="1"]');
    const tick2 = rail.locator('[data-timeline-tick="2"]');
    await expect(tick2).toHaveAttribute("data-in-flight", "true");

    // 1) R69: Hover Tick #2 while Turn #3 is in-flight -> ONLY Turn #2 preview card, ZERO neighbor turns, Markdown stripped!
    await tick1.hover();
    const previewCard = page.locator("[data-timeline-preview-card]");
    await expect(previewCard).toBeVisible();
    await expect(previewCard).toHaveAttribute("data-preview-index", "1");
    await expect(previewCard.locator("[data-timeline-adjacent]")).toHaveCount(0);

    const card2Text = await previewCard.innerText();
    expect(card2Text).toContain("#2");
    expect(card2Text).toContain(prompt2);
    expect(card2Text).toContain("Superset 放在第一位");
    expect(card2Text).not.toContain(prompt1);
    expect(card2Text).not.toContain(prompt3);
    expect(card2Text).not.toContain("**");
    expect(card2Text).not.toContain("###");
    expect(card2Text).not.toContain("|");

    // 2) R69: Hover Tick #3 while in-flight -> ONLY Turn #3 preview card with Generating badge
    await tick2.hover();
    await expect(previewCard).toHaveAttribute("data-preview-index", "2");
    await expect(previewCard).toHaveAttribute("data-in-flight", "true");
    await expect(previewCard.locator("[data-timeline-in-flight-badge]")).toBeVisible();
    const card3InFlightText = await previewCard.innerText();
    expect(card3InFlightText).toContain("#3");
    expect(card3InFlightText).toContain(prompt3);
    expect(card3InFlightText).not.toContain(prompt2);

    // 3) Release Turn #3 -> completes cleanly and updates Tick #3
    releaseTurn3();
    await expect(tick2).not.toHaveAttribute("data-in-flight", "true", {
      timeout: 10_000,
    });
    await expect(page.locator("main")).toContainText("工作台 Star 与 Commit 活跃度对比", {
      timeout: 10_000,
    });

    // Move away first, then hover Tick #3 directly and sweep diagonally into the preview card
    await page.mouse.move(40, 40);
    await expect(previewCard).toHaveCount(0, { timeout: 2_000 });

    await tick2.hover();
    await expect(previewCard).toBeVisible();
    await expect(previewCard).toHaveAttribute("data-preview-index", "2");
    const card3Box = await previewCard.boundingBox();
    expect(card3Box).not.toBeNull();

    // Diagonal multi-step sweep from bottom Tick #3 up-left toward the center of Preview Card #3 -> MUST stay on #3!
    await page.mouse.move(
      card3Box!.x + card3Box!.width * 0.5,
      card3Box!.y + card3Box!.height * 0.45,
      { steps: 10 },
    );
    await page.waitForTimeout(260);
    await expect(previewCard).toBeVisible();
    await expect(previewCard).toHaveAttribute("data-preview-index", "2");
    await expect(previewCard).toContainText(prompt3);

    // 4) R70: Save snapshot on Turn #1 from scrubber card -> tick turns emerald & button toggles to "取消快照",
    // then click "取消快照" right inside scrubber card -> reverts tick & toggles button back to "存为快照"
    await page.mouse.move(40, 40);
    await expect(previewCard).toHaveCount(0, { timeout: 2_000 });
    await tick0.hover();
    await expect(previewCard).toHaveAttribute("data-preview-index", "0");

    const saveBtn = previewCard.locator("[data-timeline-save-snapshot-btn]");
    await expect(saveBtn).toBeVisible();
    await expect(saveBtn).toContainText("存为快照");
    await saveBtn.click();

    await expect(tick0).toHaveAttribute("data-has-snapshot", "true");
    await expect(tick0).toHaveAttribute("data-snapshot-source", "user");
    await expect(previewCard.locator("[data-timeline-save-snapshot-btn]")).toHaveCount(0);
    const cancelSnapBtn = previewCard.locator("[data-timeline-remove-snapshot-btn]");
    await expect(cancelSnapBtn).toBeVisible();
    await expect(cancelSnapBtn).toContainText("取消快照");

    // Click "取消快照" right inside the scrubber preview card -> reverts tick & toggles button back to "存为快照"
    await cancelSnapBtn.click();
    await expect(tick0).toHaveAttribute("data-has-snapshot", "false");
    await expect(previewCard.locator("[data-timeline-remove-snapshot-btn]")).toHaveCount(0);
    await expect(previewCard.locator("[data-timeline-save-snapshot-btn]")).toBeVisible();

    // 5) R70: Verify canceling the PA auto-snapshot (created on Turn #2 during Turn #3 morph) from Snapshots & History modal (`快照与历史`)
    await expect(tick1).toHaveAttribute("data-has-snapshot", "true");
    await expect(tick1).toHaveAttribute("data-snapshot-source", "pa");
    await expect(page.locator("[data-pa-auto-snapshot-pill]")).toBeVisible();

    // Open Snapshots & History modal via top-right ⋯ menu
    await page.mouse.move(40, 40);
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-snapshot]").click();
    const modal = page.locator("[data-snapshot-modal]");
    await expect(modal).toBeVisible();

    // Saved snapshot card has explicit "取消快照" button
    const modalRemoveBtn = modal.locator("[data-snapshot-remove-btn]").first();
    await expect(modalRemoveBtn).toBeVisible();
    await expect(modalRemoveBtn).toContainText("取消快照");
    await modalRemoveBtn.click();

    // Saved snapshots list becomes empty cleanly; all turns remain intact
    await expect(modal.locator("[data-snapshot-item]")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Tick #2 reverted to ordinary tick, PA auto-snapshot banner gone, and all 3 turns stay intact!
    await expect(tick1).toHaveAttribute("data-has-snapshot", "false");
    await expect(page.locator("[data-pa-auto-snapshot-pill]")).toHaveCount(0);
    await expect(rail.locator("[data-timeline-tick]")).toHaveCount(3);

    // Command Palette no longer lists the canceled snapshot either
    await page.getByRole("button", { name: "命令面板" }).click();
    const palette = page.locator(".commandModal");
    await expect(palette).toBeVisible();
    await expect(palette).not.toContainText("图形化工作台阶段");
    await page.keyboard.press("Escape");

    expect(errors).toEqual([]);
  });
});
