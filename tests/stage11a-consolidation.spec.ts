import { expect, test } from "@playwright/test";
import { TEST_ORIGIN, freshScope } from "./testOrigin";

test.use({ baseURL: TEST_ORIGIN });

test.describe("Stage 11A Consolidation & Live Dogfooding Bugfixes", () => {
  test("Fresh workspace welcome screen, Settings Service Market 26 plugins, single active tab highlight, and zero phantom scrollbar", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const scope = freshScope("stage11a-ui");
    await page.setViewportSize({ width: 1360, height: 860 });
    await page.goto(`/?scope=${scope}`);

    // 1. Clean empty Welcome Screen with 0 fake prototype tasks
    await expect(page.locator(".home h1")).toBeVisible();
    const sidebarText = await page.locator("aside.paSidebar").innerText();
    expect(sidebarText).not.toContain("项目评审会");
    expect(sidebarText).not.toContain("Project review");
    expect(sidebarText).not.toContain("出差准备");
    expect(sidebarText).not.toContain("今日待办");

    // 2. Clean 2-row Welcome footer: 3 starter pills + single centered Explore examples button (no duplicate Examples & services)
    const starterRow = page.locator("[data-welcome-starters]");
    await expect(starterRow.locator("button")).toHaveCount(3);
    const exploreRow = page.locator("[data-welcome-explore-row]");
    await expect(exploreRow.locator("[data-showcase-trigger]")).toHaveCount(1);
    await expect(page.locator(".home")).not.toContainText("Examples & services");
    await expect(page.locator(".home")).not.toContainText("示例与服务");

    // 3. Empty 1-line Composer textarea has overflow-y: hidden (no phantom grey scrollbar!)
    const composerOverflowY = await page
      .locator(".composer textarea")
      .evaluate((el) => getComputedStyle(el).overflowY);
    expect(composerOverflowY).toBe("hidden");

    // 4. Open Settings via PA Rail Usage button -> switch to General -> Personalization -> Service Market
    const usageRailBtn = page.locator("[data-pa-rail-usage]");
    await usageRailBtn.click();
    await expect(page.locator("[data-settings-panel]")).toBeVisible();
    await expect(usageRailBtn).toHaveClass(/\bactive\b/);
    await expect(
      page.locator('.settingsTabBtn[aria-selected="true"]'),
    ).toHaveCount(1);
    await expect(
      page.locator('[data-settings-tab-btn="usage"]'),
    ).toHaveAttribute("aria-selected", "true");

    // Switch to General -> strictly 1 active tab, PA Rail Usage highlight cleared!
    await page.locator('[data-settings-tab-btn="general"]').click();
    await expect(
      page.locator('.settingsTabBtn[aria-selected="true"]'),
    ).toHaveCount(1);
    await expect(
      page.locator('[data-settings-tab-btn="general"]'),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      page.locator('[data-settings-tab-btn="usage"]'),
    ).toHaveAttribute("aria-selected", "false");
    await expect(usageRailBtn).not.toHaveClass(/\bactive\b/);

    // Switch to Personalization -> strictly 1 active tab
    await page.locator('[data-settings-tab-btn="personalization"]').click();
    await expect(
      page.locator('.settingsTabBtn[aria-selected="true"]'),
    ).toHaveCount(1);
    await expect(
      page.locator('[data-settings-tab-btn="personalization"]'),
    ).toHaveAttribute("aria-selected", "true");

    // Switch to AI Assistants -> updated PApp copy
    await page.locator('[data-settings-tab-btn="agents"]').click();
    await expect(
      page.locator('.settingsTabBtn[aria-selected="true"]'),
    ).toHaveCount(1);
    await expect(page.locator("[data-settings-panel]")).toContainText(
      /Default assistant for new PApps|新建 PApp 的默认助手/,
    );

    // 5. Switch to Service Market tab -> renders 26 plugins cleanly with ZERO crash & ZERO legacy views
    await page.locator('[data-settings-tab-btn="connections"]').click();
    await expect(
      page.locator('.settingsTabBtn[aria-selected="true"]'),
    ).toHaveCount(1);
    await expect(page.locator("[data-service-store]")).toBeVisible();
    await expect(page.locator("[data-runtime-legacy-views]")).toHaveCount(0);
    await expect
      .poll(async () => page.locator("[data-plugin-card]").count(), {
        timeout: 10000,
      })
      .toBeGreaterThanOrEqual(26);

    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
  });

  test("Second fresh browser context hydrates existing server SQLite PApps instead of wiping them, and idle does not spam PUTs", async ({
    browser,
  }) => {
    const scope = freshScope("stage11a-sync");
    const ctx1 = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    const page1 = await ctx1.newPage();
    const errors1: string[] = [];
    page1.on("pageerror", (e) => errors1.push(e.message));

    await page1.goto(`${TEST_ORIGIN}/?scope=${scope}`);
    await expect(page1.locator(".home h1")).toBeVisible();

    // Create a real PApp (checklist) via local demo command in Browser 1
    await page1.locator(".composer textarea").fill("Create a travel list: Passport, Boarding Pass");
    await page1.locator(".composer .send").click();
    await expect(page1.locator(".checklist")).toBeVisible({ timeout: 10000 });

    // Confirm leftover Conversation button above Composer is gone
    await expect(page1.locator("footer .conversationLink")).toHaveCount(0);

    // Wait for Browser 1's PApp to persist in SQLite
    await expect
      .poll(
        async () =>
          page1.evaluate(async (sc) => {
            const r = await fetch(
              `/api/workspace/state?scope=${encodeURIComponent(sc)}&paId=default`,
              { credentials: "same-origin", headers: { "x-personal-agent": "1" } },
            );
            const d = await r.json();
            return d.exists && Array.isArray(d.workspace?.tasks)
              ? d.workspace.tasks.length
              : 0;
          }, scope),
        { timeout: 8000 },
      )
      .toBe(1);

    const vAfterBrowser1 = await page1.evaluate(async (sc) => {
      const r = await fetch(
        `/api/workspace/state?scope=${encodeURIComponent(sc)}&paId=default`,
        { credentials: "same-origin", headers: { "x-personal-agent": "1" } },
      );
      return (await r.json()).version as number;
    }, scope);
    expect(vAfterBrowser1).toBeGreaterThanOrEqual(1);

    // Open a completely fresh Browser Context 2 (empty localStorage) pointing at the same scope!
    const ctx2 = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    const page2 = await ctx2.newPage();
    const errors2: string[] = [];
    page2.on("pageerror", (e) => errors2.push(e.message));

    let putRequestsFromBrowser2 = 0;
    page2.on("request", (req) => {
      if (
        req.method() === "PUT" &&
        req.url().includes("/api/workspace/state")
      ) {
        putRequestsFromBrowser2 += 1;
      }
    });

    await page2.goto(`${TEST_ORIGIN}/?scope=${scope}`);
    // Browser 2 MUST hydrate Browser 1's PApp from SQLite instead of wiping it!
    await expect(page2.locator(".checklist")).toBeVisible({ timeout: 10000 });
    await expect(page2.locator(".checklist")).toContainText("Passport");

    // Wait briefly and verify Browser 2 did NOT spam PUT /api/workspace/state on hydration/idle
    await page2.waitForTimeout(800);
    expect(putRequestsFromBrowser2).toBe(0);

    const stateAfterBrowser2 = await page2.evaluate(async (sc) => {
      const r = await fetch(
        `/api/workspace/state?scope=${encodeURIComponent(sc)}&paId=default`,
        { credentials: "same-origin", headers: { "x-personal-agent": "1" } },
      );
      return r.json();
    }, scope);
    expect(stateAfterBrowser2.version).toBe(vAfterBrowser1);
    expect(stateAfterBrowser2.workspace.tasks.length).toBe(1);

    expect(errors1).toEqual([]);
    expect(errors2).toEqual([]);
    await ctx1.close();
    await ctx2.close();
  });
});
