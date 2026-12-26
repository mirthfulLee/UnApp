import { test, expect, type Page } from "@playwright/test";
import { freshScope, TEST_ORIGIN } from "./testOrigin.ts";

const origin = TEST_ORIGIN;
test.use({
  baseURL: origin,
  viewport: { width: 1280, height: 800 },
});

const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const select = (p: Page, name: string) =>
  p.getByRole("combobox", { name, exact: true });

async function isolateOffline(p: Page) {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/*", (r) => {
    const url = new URL(r.request().url());
    if (url.origin !== origin) return r.abort();
    return r.continue();
  });
}

async function assertNoHorizontalOverflow(p: Page) {
  const metrics = await p.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

async function send(p: Page, text: string, fresh = true) {
  if (fresh) {
    const newBtn = p.locator("[data-new-view]").first();
    if (await newBtn.isVisible()) {
      await newBtn.click();
    } else {
      await p.locator("[data-sidebar-expand]").click();
      await p.locator(".modal.drawer [data-new-view]").click();
    }
  }
  await p.locator("[data-pa]").fill(text);
  await p.locator("[data-pa]").press("Enter");
}

async function openSettings(p: Page, isMobile: boolean) {
  if (isMobile) {
    await p.locator("[data-sidebar-expand]").click();
    await p.locator("[data-settings-trigger-mobile]").click();
  } else {
    await p.locator("[data-settings-trigger]").click();
  }
  await expect(p.locator(".choiceSettings")).toBeVisible();
}

test("Desktop / Tablet / Mobile five component adaptations (inbox, board, table, filters, overlays) with zero horizontal overflow", async ({
  page: p,
}) => {
  await isolateOffline(p);
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.goto(`/?scope=${freshScope("resp")}`);
  await p.locator("[data-new-view]").waitFor();

  // 1. Inbox: Desktop split -> Tablet drawer -> Mobile full-page detail sub-view
  await send(p, "Create a GitHub notifications inbox");
  await expect(p.locator('.studio[data-archetype="inbox"]')).toBeVisible();
  await expect(p.locator(".shell")).toHaveAttribute("data-viewport", "desktop");
  await expect(p.locator(".studio")).toHaveAttribute("data-viewport", "desktop");

  for (const [subject, sender] of [
    ["Alpha Inbox", "org/alpha"],
    ["Beta Inbox", "org/beta"],
  ]) {
    await button(p, "Add record").click();
    await p.locator('.stForm input[name="subject"]').fill(subject);
    await p.locator('.stForm input[name="sender"]').fill(sender);
    await button(p, "Save").click();
  }

  await expect(p.locator('[data-inbox-presentation="split"]')).toBeVisible();
  await expect(p.locator("aside.stDetail")).toBeVisible();

  // Tablet (820x1180): inbox clicks open right-hand controlled drawer
  await p.setViewportSize({ width: 820, height: 1180 });
  await expect(p.locator(".studio")).toHaveAttribute("data-viewport", "tablet");
  await expect(p.locator('[data-inbox-presentation="drawer"]')).toBeVisible();
  await expect(p.locator("aside.stDetail")).toHaveCount(0);
  await p.locator(".stRow", { hasText: "Beta Inbox" }).click();
  const tabletDrawer = p.locator(
    '[data-overlay-kind="drawer"][data-overlay-presentation="drawer"]',
  );
  await expect(tabletDrawer).toBeVisible();
  await expect(tabletDrawer).toContainText("Beta Inbox");
  await p.keyboard.press("Escape");
  await expect(tabletDrawer).toHaveCount(0);
  await assertNoHorizontalOverflow(p);

  // Mobile (390x844): inbox clicks push W5 full-page detail sub-view + Back restores list
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(p.locator(".studio")).toHaveAttribute("data-viewport", "mobile");
  await expect(p.locator('[data-inbox-presentation="subview"]')).toBeVisible();
  await p.locator(".stRow", { hasText: "Alpha Inbox" }).click();
  const mobileSubView = p.locator('.stSubView[data-sub-view="detail"]');
  await expect(mobileSubView).toBeVisible();
  await expect(mobileSubView).toContainText("Alpha Inbox");
  await assertNoHorizontalOverflow(p);
  await button(p, "Back").click();
  await expect(mobileSubView).toHaveCount(0);
  await assertNoHorizontalOverflow(p);

  // 2. Board: Desktop multi-columns -> Tablet compact columns -> Mobile top status tabs + Bottom Sheet
  await p.setViewportSize({ width: 1280, height: 800 });
  await send(p, "Create an issue tracking board");
  await expect(p.locator('.studio[data-archetype="board"]')).toBeVisible();
  await button(p, "Add record").click();
  await p.locator('.stForm input[name="title"]').fill("Ship W7 Mobile");
  await button(p, "Save").click();
  await button(p, "Add record").click();
  await p.locator('.stForm input[name="title"]').fill("Audit Tablet Grid");
  const statusSelect = p.locator('.stForm select[name="status"]');
  await statusSelect.selectOption({ index: 2 });
  await button(p, "Save").click();

  await expect(p.locator('[data-board-presentation="columns"]')).toBeVisible();
  expect(await p.locator(".stBoard .stLane").count()).toBeGreaterThanOrEqual(3);

  await p.setViewportSize({ width: 820, height: 1180 });
  await expect(p.locator('[data-board-presentation="compact-columns"]')).toBeVisible();
  await assertNoHorizontalOverflow(p);

  await p.setViewportSize({ width: 390, height: 844 });
  await expect(p.locator('[data-board-presentation="status-tabs"]')).toBeVisible();
  const boardTabs = p.locator('.stBoardTabBar [role="tab"]');
  expect(await boardTabs.count()).toBeGreaterThanOrEqual(3);
  await expect(p.locator(".stBoard .stLane")).toHaveCount(1);
  await boardTabs.nth(1).click();
  await expect(boardTabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(p.locator(".stBoard .stLane")).toContainText("Audit Tablet Grid");

  // Click card on Mobile -> opens Bottom Sheet with drag handle
  await p.locator(".stBoard .stRow", { hasText: "Audit Tablet Grid" }).click();
  const mobileSheet = p.locator(
    '[data-overlay-kind="drawer"][data-overlay-presentation="bottom-sheet"]',
  );
  await expect(mobileSheet).toBeVisible();
  await expect(mobileSheet.locator(".stSheetHandle")).toBeVisible();
  await assertNoHorizontalOverflow(p);
  await p.keyboard.press("Escape");
  await expect(mobileSheet).toHaveCount(0);

  // 3. Table -> Stacked Cards on Mobile + Mobile Filters Drawer + Add Record Bottom Sheet
  await select(p, "Record layout").selectOption("table");
  await expect(p.locator('[data-table-presentation="stacked-cards"]')).toBeVisible();
  const firstStackedCardLabels = p
    .locator(".stTable.stStackedCards .stRow")
    .first()
    .locator(".stCell small");
  expect(await firstStackedCardLabels.count()).toBeGreaterThanOrEqual(2);
  await expect(firstStackedCardLabels.first()).toBeVisible();
  await assertNoHorizontalOverflow(p);

  // Filters collapsed to trigger button + bottom drawer with all filter & sort controls
  await expect(p.locator('[data-filters-presentation="drawer-trigger"]')).toBeVisible();
  const filterTrigger = p.locator('[data-filter-trigger="true"]');
  await expect(filterTrigger).toBeVisible();
  await filterTrigger.click();
  const filterDrawer = p.locator(
    '[data-filter-drawer="true"][data-overlay-presentation="bottom-sheet"]',
  );
  await expect(filterDrawer).toBeVisible();
  await expect(filterDrawer.locator(".stSheetHandle")).toBeVisible();
  await filterDrawer.locator('.stSearch input[type="search"]').fill("Ship");
  await filterDrawer.getByRole("combobox", { name: "Record order" }).selectOption("首列升序");
  await filterDrawer.getByRole("button", { name: "Done", exact: true }).click();
  await expect(filterDrawer).toHaveCount(0);
  await expect(p.locator(".stFilterBadge")).toHaveAttribute("data-filter-count", "2");
  await expect(p.locator(".stRow")).toHaveCount(1);
  await assertNoHorizontalOverflow(p);

  // Add Record modal renders as Bottom Sheet on Mobile with zero overflow
  await button(p, "Add record").click();
  const formSheet = p.locator('.modal.stBottomSheet[data-overlay-presentation="bottom-sheet"]');
  await expect(formSheet).toBeVisible();
  await expect(formSheet.locator(".stSheetHandle")).toBeVisible();
  await assertNoHorizontalOverflow(p);
  await p.keyboard.press("Escape");
  await expect(formSheet).toHaveCount(0);
});

test("Dynamic resize Desktop -> Mobile -> Desktop preserves .studio/.stMainSurface DOM identity, search, filters, and Dataset", async ({
  page: p,
}) => {
  await isolateOffline(p);
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.goto(`/?scope=${freshScope("resp")}`);
  await p.locator("[data-new-view]").waitFor();

  await send(p, "Create a GitHub notifications inbox");
  await expect(p.locator('.studio[data-archetype="inbox"]')).toBeVisible();

  await button(p, "Add record").click();
  await p.locator('.stForm input[name="subject"]').fill("Resize Sentinel");
  await p.locator('.stForm input[name="sender"]').fill("core/runtime");
  await button(p, "Save").click();

  await p.locator('.stSearch input[type="search"]').fill("Resize");
  await expect(p.locator(".stRow")).toHaveCount(1);

  const initialDatasetId = await p.locator(".studio").getAttribute("data-dataset-id");
  await p.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__w7StudioEl = document.querySelector(".studio");
    w.__w7MainEl = document.querySelector(".stMainSurface");
  });

  // Resize Desktop -> Mobile
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(p.locator(".studio")).toHaveAttribute("data-viewport", "mobile");
  await expect(p.locator(".stFilterBadge")).toHaveAttribute("data-filter-count", "1");
  await assertNoHorizontalOverflow(p);

  const onMobile = await p.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      sameStudio: w.__w7StudioEl === document.querySelector(".studio"),
      sameMain: w.__w7MainEl === document.querySelector(".stMainSurface"),
      datasetId: document.querySelector(".studio")?.getAttribute("data-dataset-id"),
    };
  });
  expect(onMobile.sameStudio).toBe(true);
  expect(onMobile.sameMain).toBe(true);
  expect(onMobile.datasetId).toBe(initialDatasetId);

  // Resize Mobile -> Desktop
  await p.setViewportSize({ width: 1280, height: 800 });
  await expect(p.locator(".studio")).toHaveAttribute("data-viewport", "desktop");

  const backDesktop = await p.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      sameStudio: w.__w7StudioEl === document.querySelector(".studio"),
      sameMain: w.__w7MainEl === document.querySelector(".stMainSurface"),
      searchVal: (
        document.querySelector('.stSearch input[type="search"]') as HTMLInputElement
      )?.value,
      datasetId: document.querySelector(".studio")?.getAttribute("data-dataset-id"),
    };
  });
  expect(backDesktop.sameStudio).toBe(true);
  expect(backDesktop.sameMain).toBe(true);
  expect(backDesktop.searchVal).toBe("Resize");
  expect(backDesktop.datasetId).toBe(initialDatasetId);
  await expect(p.locator(".stRow")).toContainText("Resize Sentinel");
});

test("Per-viewport uiChoices isolate Desktop and Mobile preferences and restore both from SQLite after localStorage.clear()", async ({
  page: p,
}) => {
  await isolateOffline(p);
  const scope = `pw-w7-choices-${Date.now()}`;
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.goto(`/?storage=sqlite&scope=${scope}`);
  await expect(p.locator("[data-pa]")).toBeVisible();
  await expect(p.locator(".shell")).toHaveAttribute("data-storage", "server");

  // Set Desktop tier preferences
  await openSettings(p, false);
  await expect(p.locator('[data-viewport-tier="desktop"]')).toBeVisible();
  await select(p, "Default layout").selectOption("table");
  await select(p, "Default density").selectOption("compact");
  await p.keyboard.press("Escape");
  await expect(p.locator(".choiceSettings")).toHaveCount(0);

  // Switch to Mobile tier and set independent preferences
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(p.locator(".shell")).toHaveAttribute("data-viewport", "mobile");
  await openSettings(p, true);
  await expect(p.locator('[data-viewport-tier="mobile"]')).toBeVisible();
  await select(p, "Default layout").selectOption("cards");
  await select(p, "Default density").selectOption("comfortable");
  await p.keyboard.press("Escape");
  await expect(p.locator(".choiceSettings")).toHaveCount(0);

  // Confirm Desktop preferences were not overwritten by Mobile
  await p.setViewportSize({ width: 1280, height: 800 });
  await expect(p.locator(".shell")).toHaveAttribute("data-viewport", "desktop");
  await openSettings(p, false);
  await expect(select(p, "Default layout")).toHaveValue("table");
  await expect(select(p, "Default density")).toHaveValue("compact");
  await p.keyboard.press("Escape");

  // Wait for SQLite persistence to flush
  await expect
    .poll(async () =>
      Number(await p.locator(".shell").getAttribute("data-storage-version")),
    )
    .toBeGreaterThanOrEqual(2);

  // Wipe browser storage completely and reload
  await p.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await p.reload();
  await expect(p.locator("[data-pa]")).toBeVisible();
  await expect(p.locator(".shell")).toHaveAttribute("data-storage", "server");

  // Verify Desktop tier restored from SQLite
  await openSettings(p, false);
  await expect(select(p, "Default layout")).toHaveValue("table");
  await expect(select(p, "Default density")).toHaveValue("compact");
  await p.keyboard.press("Escape");

  // Verify Mobile tier ALSO restored from SQLite
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(p.locator(".shell")).toHaveAttribute("data-viewport", "mobile");
  await openSettings(p, true);
  await expect(select(p, "Default layout")).toHaveValue("cards");
  await expect(select(p, "Default density")).toHaveValue("comfortable");
  await assertNoHorizontalOverflow(p);
});

test("Mobile viewport hint is sent in demo-stream request and Pinned app expands cleanly on Desktop", async ({
  page: p,
}) => {
  await isolateOffline(p);
  let capturedViewport: string | undefined;
  await p.route("**/api/intent/stream*", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    if (body && typeof body.viewport === "string") {
      capturedViewport = body.viewport;
    }
    await route.continue();
  });

  await p.setViewportSize({ width: 390, height: 844 });
  await p.goto(`/?stream=demo-stream&delayMs=20&scope=${freshScope("resp-mob")}`);
  await expect(p.locator("[data-pa]")).toBeVisible();
  await expect(p.locator(".shell")).toHaveAttribute("data-viewport", "mobile");

  await send(p, "Create a Mobile Field Notes app", false);
  await expect(p.locator('.studio[data-streaming="false"]')).toBeVisible({
    timeout: 15000,
  });
  expect(capturedViewport).toBe("mobile");
  await expect(select(p, "Record layout")).toHaveValue("cards");
  await assertNoHorizontalOverflow(p);

  // Pin the generated app on Mobile via top-right ⋯ SurfaceActionMenu
  await p.locator("[data-surface-menu-trigger]").click();
  await p.locator("[data-surface-pin]").click();
  await p.getByRole("button", { name: /App with records/ }).click();

  // Switch back to Desktop -> pinned app renders spaciously with zero overflow
  await p.setViewportSize({ width: 1280, height: 800 });
  await expect(p.locator(".studio")).toHaveAttribute("data-viewport", "desktop");
  await expect(p.locator('[data-filters-presentation="inline"]')).toBeVisible();
  await expect(p.locator("aside nav .recents")).not.toContainText("Nothing pinned");
  await assertNoHorizontalOverflow(p);
});
