import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_PHASE20_PORT?.trim() || "4389");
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
  throw new Error(`Timed out waiting for isolated Phase 20 server at ${url}`);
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

function makeTurn1Spec() {
  return {
    title: "西湖周末室内精选",
    layout: "cards" as const,
    fields: [
      { id: "name", label: "地点", type: "text" as const, required: true, options: [] },
      { id: "kind", label: "类型", type: "choice" as const, required: true, options: ["展馆", "书店"] },
    ],
    month: null,
    filters: ["kind"],
    metrics: [
      {
        id: "count",
        label: "精选数",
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

function makeTurn2Spec() {
  return {
    title: "嘉里中心半日行程表",
    layout: "table" as const,
    fields: [
      { id: "step", label: "环节", type: "text" as const, required: true, options: [] },
      { id: "slot", label: "时段", type: "choice" as const, required: true, options: ["上午", "下午"] },
    ],
    month: null,
    filters: ["slot"],
    metrics: [
      {
        id: "steps",
        label: "行程段",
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

test.describe("Phase 20 (R71): Progressive Disclosure for Snapshots & Fork (Default OFF) with Always-On Session History Preview", () => {
  test.setTimeout(90_000);

  let server: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase20-"));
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

  test("1. Default OFF: zero snapshot/fork leaks anywhere, PA auto-snapshot suppressed on morph, and historical session preview works cleanly via rail & History modal", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await setupZhHost(page);
    await page.setViewportSize({ width: 1360, height: 860 });

    await page.route("**/api/intent/stream", async (route) => {
      await route.fulfill({ status: 404, body: "fallback" });
    });

    let turn = 0;
    await page.route("**/api/intent", async (route) => {
      turn += 1;
      if (turn === 1) {
        return route.fulfill({
          json: {
            intent: {
              action: "design",
              spec: makeTurn1Spec(),
            },
          },
        });
      }
      return route.fulfill({
        json: {
          intent: {
            action: "design",
            spec: makeTurn2Spec(),
          },
          evolutionMode: "morph",
          proactiveSnapshotTitle: "室内精选阶段",
        },
      });
    });

    await page.goto(`${ORIGIN}/?scope=p20-default-off-${Date.now()}`, {
      waitUntil: "networkidle",
    });

    const input = page.locator("[data-pa]");
    await expect(input).toBeVisible();

    // Turn 1
    await input.fill("推荐杭州西湖附近室内去处");
    await input.press("Enter");
    await expect(page.locator("main")).toContainText("西湖周末室内精选", {
      timeout: 10_000,
    });

    // Turn 2: bold morph -> PA auto-snapshot MUST be suppressed when enableSnapshots is OFF!
    await input.fill("把嘉里中心做成半日行程表");
    await input.press("Enter");
    await expect(page.locator("main")).toContainText("嘉里中心半日行程表", {
      timeout: 10_000,
    });

    // Zero PA auto-snapshot pill & zero snapshot strip
    await expect(page.locator("[data-pa-auto-snapshot-pill]")).toHaveCount(0);
    await expect(page.locator("[data-snapshot-strip]")).toHaveCount(0);

    // Right-edge scrubber rail is visible with 2 clean uniform ticks (zero snapshot styling)
    const rail = page.locator("[data-papp-timeline-rail]");
    await expect(rail).toBeVisible();
    await expect(rail.locator("[data-timeline-tick]")).toHaveCount(2);
    const tick0 = rail.locator('[data-timeline-tick="0"]');
    const tick1 = rail.locator('[data-timeline-tick="1"]');
    await expect(tick0).toHaveAttribute("data-has-snapshot", "false");
    await expect(tick1).toHaveAttribute("data-has-snapshot", "false");

    // Hover Turn #1 -> card shows ONLY "预览", ZERO snapshot or fork buttons/badges
    await tick0.hover();
    const previewCard = page.locator("[data-timeline-preview-card]");
    await expect(previewCard).toBeVisible();
    await expect(previewCard.locator("[data-timeline-preview-btn]")).toBeVisible();
    await expect(previewCard.locator("[data-timeline-preview-btn]")).toContainText("预览");
    await expect(previewCard.locator("[data-timeline-save-snapshot-btn]")).toHaveCount(0);
    await expect(previewCard.locator("[data-timeline-remove-snapshot-btn]")).toHaveCount(0);
    await expect(previewCard.locator("[data-timeline-fork-btn]")).toHaveCount(0);
    await expect(previewCard.locator("[data-timeline-snapshot-badge]")).toHaveCount(0);

    // Click "预览" -> stage previews Turn #1 cleanly with clean banner ("返回最新", zero fork/snapshot buttons)
    await previewCard.locator("[data-timeline-preview-btn]").click();
    await expect(page.locator("main")).toContainText("西湖周末室内精选");
    const banner = page.locator("[data-snapshot-preview-banner]");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("返回最新");
    await expect(banner).not.toContainText("快照");
    await expect(banner.locator("[data-snapshot-fork]")).toHaveCount(0);
    await expect(banner.locator("[data-snapshot-split-compare]")).toHaveCount(0);

    // Composer read-only notice also hides "分叉后修改" and "快照"
    const roNotice = page.locator("[data-composer-readonly-notice]");
    await expect(roNotice).toBeVisible();
    await expect(roNotice).not.toContainText("分叉");
    await expect(roNotice).not.toContainText("快照");

    // Hover Turn #1 while currently previewed -> card shows "返回最新"
    await tick0.hover();
    await expect(previewCard.locator("[data-timeline-return-latest]")).toBeVisible();
    await expect(previewCard.locator("[data-timeline-return-latest]")).toContainText("返回最新");

    // Click "返回最新" on banner -> returns to Turn #2 latest surface
    await banner.locator("[data-snapshot-exit-preview]").click();
    await expect(banner).toHaveCount(0);
    await expect(page.locator("main")).toContainText("嘉里中心半日行程表");

    // Top-right ⋯ menu: shows "历史会话", ZERO "快照与历史" & ZERO "分叉此轻应用"
    await page.mouse.move(30, 30);
    await page.locator("[data-surface-menu-trigger]").click();
    const surfaceMenu = page.locator("[data-surface-menu]");
    await expect(surfaceMenu).toBeVisible();
    const historyMenuItem = surfaceMenu.locator("[data-surface-snapshot]");
    await expect(historyMenuItem).toHaveText("历史会话");
    await expect(surfaceMenu.locator("[data-surface-fork]")).toHaveCount(0);
    await expect(surfaceMenu).not.toContainText("快照");
    await expect(surfaceMenu).not.toContainText("分叉");

    // Open "历史会话" modal -> clean chronological preview list, zero snapshot save/list, zero fork
    await historyMenuItem.click();
    const historyModal = page.locator("[data-snapshot-modal]");
    await expect(historyModal).toBeVisible();
    const modalDialog = page.locator(".bookmarkModal");
    await expect(modalDialog).toContainText("历史会话");
    await expect(modalDialog).not.toContainText("快照");
    await expect(historyModal.locator("[data-snapshot-save-btn]")).toHaveCount(0);
    await expect(historyModal.locator("[data-snapshot-list]")).toHaveCount(0);
    await expect(historyModal.locator("[data-checkpoint-fork-btn]")).toHaveCount(0);
    await expect(historyModal.locator("[data-checkpoint-snapshot-btn]")).toHaveCount(0);

    // Click "预览" on Turn #1 inside modal -> previews Turn #1, then exit back to latest
    const checkpointItems = historyModal.locator("[data-checkpoint-item]");
    await expect(checkpointItems).toHaveCount(2);
    await checkpointItems.last().locator("[data-checkpoint-preview-btn]").click();
    await expect(page.locator("main")).toContainText("西湖周末室内精选");
    await page.locator("[data-snapshot-exit-preview]").click();
    await expect(page.locator("main")).toContainText("嘉里中心半日行程表");

    // Sidebar right-click context menu: shows "历史会话…", zero fork & zero snapshot
    const sidebarRow = page
      .locator('[data-sidebar-section="recent"]')
      .filter({ hasText: "嘉里中心半日行程表" });
    await sidebarRow.click({ button: "right" });
    const ctxMenu = page.locator("[data-papp-context-menu]");
    await expect(ctxMenu).toBeVisible();
    await expect(ctxMenu.locator("[data-papp-menu-snapshots]")).toHaveText("历史会话…");
    await expect(ctxMenu.locator("[data-papp-menu-fork]")).toHaveCount(0);
    await expect(ctxMenu).not.toContainText("快照");
    await expect(ctxMenu).not.toContainText("分叉");
    await page.keyboard.press("Escape");

    // Cmd+K Command Palette: clean placeholder, "历史会话", zero fork commands & zero snapshot items
    await page.getByRole("button", { name: "命令面板" }).click();
    const cmdModal = page.locator(".commandModal");
    await expect(cmdModal).toBeVisible();
    await expect(cmdModal.locator(".cmdSearch input")).toHaveAttribute(
      "placeholder",
      "搜索命令和轻应用",
    );
    await expect(cmdModal.locator('[data-cmd-id="bookmarks"]')).toContainText("历史会话");
    await expect(cmdModal.locator('[data-cmd-id="fork"]')).toHaveCount(0);
    await expect(cmdModal.locator('[data-cmd-id="forkSplit"]')).toHaveCount(0);
    await expect(cmdModal.locator('[data-cmd-id^="bookmark:"]')).toHaveCount(0);
    await expect(cmdModal).not.toContainText("快照");
    await expect(cmdModal).not.toContainText("分叉");
    await page.keyboard.press("Escape");

    expect(errors).toEqual([]);
  });

  test("2. Settings -> General toggles persist across reload and unlock full Snapshots (save/cancel/Cmd+K) & Fork workflows", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await setupZhHost(page);
    await page.setViewportSize({ width: 1360, height: 860 });

    await page.route("**/api/intent/stream", async (route) => {
      await route.fulfill({ status: 404, body: "fallback" });
    });

    let turn = 0;
    await page.route("**/api/intent", async (route) => {
      turn += 1;
      if (turn === 1) {
        return route.fulfill({
          json: {
            intent: {
              action: "design",
              spec: makeTurn1Spec(),
            },
          },
        });
      }
      return route.fulfill({
        json: {
          intent: {
            action: "design",
            spec: makeTurn2Spec(),
          },
          evolutionMode: "morph",
        },
      });
    });

    const scope = `p20-opt-in-${Date.now()}`;
    await page.goto(`${ORIGIN}/?scope=${scope}`, { waitUntil: "networkidle" });

    // Create a 2-turn PApp first while toggles are default OFF
    const input = page.locator("[data-pa]");
    await input.fill("推荐杭州西湖附近室内去处");
    await input.press("Enter");
    await expect(page.locator("main")).toContainText("西湖周末室内精选", {
      timeout: 10_000,
    });
    await input.fill("把嘉里中心做成半日行程表");
    await input.press("Enter");
    await expect(page.locator("main")).toContainText("嘉里中心半日行程表", {
      timeout: 10_000,
    });

    // Open Settings -> General and verify both switches default to OFF
    await page.locator("[data-settings-trigger]").click();
    const settingsPanel = page.locator("[data-settings-panel]");
    await expect(settingsPanel).toBeVisible();
    await expect(settingsPanel).toHaveAttribute("data-settings-tab", "general");

    const snapToggle = settingsPanel.locator("[data-settings-enable-snapshots]");
    const forkToggle = settingsPanel.locator("[data-settings-enable-fork]");
    await expect(snapToggle).toBeVisible();
    await expect(forkToggle).toBeVisible();
    await expect(snapToggle).not.toBeChecked();
    await expect(forkToggle).not.toBeChecked();

    // Enable both switches
    await snapToggle.check();
    await forkToggle.check();
    await expect(snapToggle).toBeChecked();
    await expect(forkToggle).toBeChecked();
    await page.keyboard.press("Escape");

    // Reload page and confirm both switches persisted
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator("main")).toContainText("嘉里中心半日行程表", {
      timeout: 10_000,
    });
    await page.locator("[data-settings-trigger]").click();
    await expect(page.locator("[data-settings-enable-snapshots]")).toBeChecked();
    await expect(page.locator("[data-settings-enable-fork]")).toBeChecked();
    await page.keyboard.press("Escape");

    // Hover Turn #1 on right-edge scrubber -> "存为快照" and "分叉" now appear & work!
    const rail = page.locator("[data-papp-timeline-rail]");
    const tick0 = rail.locator('[data-timeline-tick="0"]');
    await tick0.hover();
    const previewCard = page.locator("[data-timeline-preview-card]");
    await expect(previewCard).toBeVisible();

    const saveSnapBtn = previewCard.locator("[data-timeline-save-snapshot-btn]");
    const forkBtn = previewCard.locator("[data-timeline-fork-btn]");
    await expect(saveSnapBtn).toBeVisible();
    await expect(forkBtn).toBeVisible();

    // Save snapshot -> toggles cleanly to "取消快照", then cancel -> reverts cleanly
    await saveSnapBtn.click();
    await expect(tick0).toHaveAttribute("data-has-snapshot", "true");
    await expect(tick0).toHaveAttribute("data-snapshot-source", "user");
    const removeSnapBtn = previewCard.locator("[data-timeline-remove-snapshot-btn]");
    await expect(removeSnapBtn).toBeVisible();
    await removeSnapBtn.click();
    await expect(tick0).toHaveAttribute("data-has-snapshot", "false");
    await expect(previewCard.locator("[data-timeline-save-snapshot-btn]")).toBeVisible();

    // Save again to verify top-right ⋯ menu & Cmd+K snapshot search
    await previewCard.locator("[data-timeline-save-snapshot-btn]").click();
    await expect(tick0).toHaveAttribute("data-has-snapshot", "true");

    // Top-right ⋯ menu now exposes "快照与历史" & "分叉此轻应用"
    await page.mouse.move(30, 30);
    await page.locator("[data-surface-menu-trigger]").click();
    const surfaceMenu = page.locator("[data-surface-menu]");
    await expect(surfaceMenu.locator("[data-surface-snapshot]")).toContainText("快照与历史");
    await expect(surfaceMenu.locator("[data-surface-fork]")).toContainText("分叉此轻应用");
    await page.keyboard.press("Escape");

    // Cmd+K now exposes snapshot search placeholder, "快照与历史", "分叉此轻应用", and saved snapshot jump item
    await page.getByRole("button", { name: "命令面板" }).click();
    const cmdModal = page.locator(".commandModal");
    await expect(cmdModal.locator(".cmdSearch input")).toHaveAttribute(
      "placeholder",
      "搜索命令、轻应用和快照",
    );
    await expect(cmdModal.locator('[data-cmd-id="bookmarks"]')).toContainText("快照与历史");
    await expect(cmdModal.locator('[data-cmd-id="fork"]')).toContainText("分叉此轻应用");
    await expect(cmdModal.locator('[data-cmd-id^="bookmark:"]')).toHaveCount(1);
    await page.keyboard.press("Escape");

    // Click "分叉" on Turn #1 scrubber card -> forks independent branch from Turn #1!
    await tick0.hover();
    await previewCard.locator("[data-timeline-fork-btn]").click();
    await expect(page.locator("[data-forked-from]")).toBeVisible({ timeout: 5_000 });
    await expect(page.locator("main")).toContainText("分支");
    await expect(page.locator("main")).toContainText("精选数");
    await expect(page.locator("main")).toContainText("展馆");

    expect(errors).toEqual([]);
  });
});
