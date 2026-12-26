import { test, expect, type Page } from "@playwright/test";
import { freshScope, TEST_ORIGIN } from "./testOrigin.ts";

const origin = TEST_ORIGIN;
test.use({
  baseURL: origin,
  viewport: { width: 1440, height: 900 },
});

const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });

async function send(p: Page, text: string, fresh = true) {
  if (fresh) await p.locator("[data-new-view]").click();
  await p.locator("[data-pa]").fill(text);
  await p.locator("[data-pa]").press("Enter");
}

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

test("Inbox: detail drawer, full detail sub-view + breadcrumbs back preserve search & scrollTop with zero remount, plus confirm delete", async ({
  page: p,
}) => {
  await isolateOffline(p);
  await p.goto(`/?scope=${freshScope("nav")}`);
  await p.locator("[data-new-view]").waitFor();

  await send(p, "Create a GitHub notifications inbox");
  await expect(p.locator('.studio[data-archetype="inbox"]')).toBeVisible();

  // Add enough records to make .scroller genuinely scrollable
  for (let i = 1; i <= 10; i++) {
    await button(p, "Add record").click();
    await p.locator('.stForm input[name="subject"]').fill(`Alpha Item #${i}`);
    await p.locator('.stForm input[name="sender"]').fill(`team/repo-${i}`);
    await p
      .locator('.stForm input[name="summary"]')
      .fill(`Summary payload for item ${i}`);
    await button(p, "Save").click();
  }
  await expect(p.locator(".stRow")).toHaveCount(10);

  // Set search filter and scroll down
  const searchInput = p.locator('.stSearch input[type="search"]');
  await searchInput.fill("Alpha");
  await expect(p.locator(".stRow")).toHaveCount(10);

  await p.evaluate(() => {
    const sc = document.querySelector(".scroller") as HTMLElement;
    sc.scrollTop = 220;
    const w = window as unknown as Record<string, unknown>;
    w.__studioEl = document.querySelector(".studio");
    w.__mainEl = document.querySelector(".stMainSurface");
    w.__searchEl = document.querySelector('.stSearch input[type="search"]');
  });
  const scrollBefore = await p.evaluate(
    () => (document.querySelector(".scroller") as HTMLElement).scrollTop,
  );
  expect(scrollBefore).toBeGreaterThan(100);

  // 1. Open controlled right-hand Detail drawer
  await button(p, "Detail drawer").click();
  const drawer = p.locator('[data-overlay-kind="drawer"]');
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("Alpha Item #10");

  // Triage inside drawer
  await drawer.locator(".stTriageBar button", { hasText: "Done" }).click();
  await expect(drawer.locator(".stBadge").first()).toContainText("Done");

  // Close drawer via Escape -> zero remount and scroll/search preserved
  await p.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  const afterDrawer = await p.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      sameStudio: w.__studioEl === document.querySelector(".studio"),
      sameMain: w.__mainEl === document.querySelector(".stMainSurface"),
      sameSearch:
        w.__searchEl === document.querySelector('.stSearch input[type="search"]'),
      searchVal: (
        document.querySelector('.stSearch input[type="search"]') as HTMLInputElement
      ).value,
      scrollTop: (document.querySelector(".scroller") as HTMLElement).scrollTop,
    };
  });
  expect(afterDrawer.sameStudio).toBe(true);
  expect(afterDrawer.sameMain).toBe(true);
  expect(afterDrawer.sameSearch).toBe(true);
  expect(afterDrawer.searchVal).toBe("Alpha");
  expect(afterDrawer.scrollTop).toBeGreaterThan(100);

  // 2. Navigate to Full detail sub-view -> verify breadcrumbs -> Back restores ViewState & scrollTop with ZERO remount
  await button(p, "Full view").click();
  const subView = p.locator('.stSubView[data-sub-view="detail"]');
  await expect(subView).toBeVisible();
  await expect(subView.locator(".stBreadcrumbs")).toContainText("GitHub Notifications");
  await expect(subView.locator(".stBreadcrumbs")).toContainText("Alpha Item #10");

  await button(p, "Back").click();
  await expect(subView).toHaveCount(0);
  await expect
    .poll(() =>
      p.evaluate(() => (document.querySelector(".scroller") as HTMLElement).scrollTop),
    )
    .toBeGreaterThan(100);

  const afterBack = await p.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      sameStudio: w.__studioEl === document.querySelector(".studio"),
      sameMain: w.__mainEl === document.querySelector(".stMainSurface"),
      sameSearch:
        w.__searchEl === document.querySelector('.stSearch input[type="search"]'),
      searchVal: (
        document.querySelector('.stSearch input[type="search"]') as HTMLInputElement
      ).value,
    };
  });
  expect(afterBack.sameStudio).toBe(true);
  expect(afterBack.sameMain).toBe(true);
  expect(afterBack.sameSearch).toBe(true);
  expect(afterBack.searchVal).toBe("Alpha");

  // 3. Delete item via controlled confirm overlay
  await p.locator(".stDetailActions button", { hasText: "Delete" }).click();
  const confirm = p.locator('[data-overlay-kind="confirm"]');
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(p.locator(".stRow")).toHaveCount(9);
});

test("Board: click card opens detail drawer, controlled edit modal saves with independent draft, confirm deletes, zero remount", async ({
  page: p,
}) => {
  await isolateOffline(p);
  await p.goto(`/?scope=${freshScope("nav")}`);
  await p.locator("[data-new-view]").waitFor();

  await send(p, "Create an issue tracking board");
  await expect(p.locator('.studio[data-archetype="board"]')).toBeVisible();

  await button(p, "Add record").click();
  await p.locator('.stForm input[name="title"]').fill("Refactor navigation stack");
  await button(p, "Save").click();

  await button(p, "Add record").click();
  await p.locator('.stForm input[name="title"]').fill("Audit overlay focus trap");
  await button(p, "Save").click();

  await p.locator('.stSearch input[type="search"]').fill("navigation");
  await expect(p.locator(".stRow")).toHaveCount(1);

  await p.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__boardStudio = document.querySelector(".studio");
    w.__boardEl = document.querySelector(".stBoard");
  });

  // Click card to open controlled right-hand drawer
  await p.locator(".stRow").first().click();
  const drawer = p.locator('[data-overlay-kind="drawer"]');
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("Refactor navigation stack");

  // Advance status inside drawer
  await drawer.locator(".stTriageBar button", { hasText: "In Progress" }).click();
  await expect(
    p.locator('.stLane[data-status="In Progress"] .stRow'),
  ).toContainText("Refactor navigation stack");

  // Open controlled Edit modal from drawer (independent form draft)
  await drawer.getByRole("button", { name: "Edit", exact: true }).click();
  const editModal = p.locator('[data-overlay-kind="modal"]');
  await expect(editModal).toBeVisible();
  await editModal
    .locator('input[name="title"]')
    .fill("Refactor navigation stack v2");
  await editModal.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editModal).toHaveCount(0);
  await expect(p.locator(".stRow").first()).toContainText(
    "Refactor navigation stack v2",
  );

  // Underlying board never remounted and search filter preserved
  const identity = await p.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      sameStudio: w.__boardStudio === document.querySelector(".studio"),
      sameBoard: w.__boardEl === document.querySelector(".stBoard"),
      search: (
        document.querySelector('.stSearch input[type="search"]') as HTMLInputElement
      ).value,
    };
  });
  expect(identity.sameStudio).toBe(true);
  expect(identity.sameBoard).toBe(true);
  expect(identity.search).toBe("navigation");

  // Open drawer -> controlled confirm delete
  await p.locator(".stRow").first().click();
  await p
    .locator('[data-overlay-kind="drawer"]')
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(p.locator('[data-overlay-kind="confirm"]')).toBeVisible();
  await p.locator("[data-overlay-kind=\"confirm\"]").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(p.locator(".stRow")).toHaveCount(0);
});

test("Explore: compare modal & sub-view stream on-demand demo-stream locally, abort cleanly on close, zero remount & zero cache pollution", async ({
  page: p,
}) => {
  await isolateOffline(p);
  let streamRequests = 0;
  p.on("request", (req) => {
    if (req.url().includes("/api/intent/stream")) streamRequests++;
  });

  await p.goto(`/?delayMs=140&scope=${freshScope("nav-dyn")}`);
  await p.locator("[data-new-view]").waitFor();

  await send(p, "Create a hotel comparison tool with budget 2000");
  await expect(p.locator('.studio[data-archetype="explore"]')).toBeVisible();

  await button(p, "Add record").click();
  await p.locator('.stForm input[name="name"]').fill("Harbor Inn");
  await p.locator('.stForm input[name="price"]').fill("1800");
  await p.locator('.stForm input[name="score"]').fill("8.4");
  await button(p, "Save").click();

  await button(p, "Add record").click();
  await p.locator('.stForm input[name="name"]').fill("Garden Suites");
  await p.locator('.stForm input[name="price"]').fill("950");
  await p.locator('.stForm input[name="score"]').fill("9.3");
  await button(p, "Save").click();

  // Select both items for comparison
  const checks = p.locator(".stCompareCheck");
  await checks.nth(0).check();
  await checks.nth(1).check();

  // Clear global caches and capture outer DOM node identity
  await p.evaluate(() => {
    localStorage.removeItem("personal-agent.templates.2");
    localStorage.removeItem("personal-agent.semantic.1");
    const w = window as unknown as Record<string, unknown>;
    w.__exploreStudio = document.querySelector(".studio");
    w.__exploreMain = document.querySelector(".stMainSurface");
  });

  // 1. Open Compare modal -> instant W2 Dataset hydration (zero latency)
  await button(p, "Compare modal").click();
  const modal = p.locator('[data-overlay-kind="modal"][data-overlay-view="compare"]');
  await expect(modal).toBeVisible();
  await expect(modal.locator(".stCompareCard")).toHaveCount(2);
  await expect(modal).toContainText("Harbor Inn");
  await expect(modal).toContainText("Garden Suites");

  // 2. Trigger on-demand local dynamic comparison stream inside modal
  await modal.locator('[data-sub-stream-trigger="true"]').click();
  await expect(modal.locator('[data-sub-stream-status="streaming"]')).toBeVisible({
    timeout: 5000,
  });
  await expect(modal.locator('[data-sub-stream-status="committed"]')).toBeVisible({
    timeout: 15000,
  });
  await expect(modal.locator('[data-sub-stream-ready="true"]')).toBeVisible();
  await expect(modal.locator(".stSubStream")).toContainText("Comparison Insights");
  expect(streamRequests).toBeGreaterThanOrEqual(1);

  // 3. Re-trigger stream and close modal mid-stream -> clean abort, zero remount, zero cache pollution
  await modal.locator('[data-sub-stream-trigger="true"]').click();
  await expect(modal.locator('[data-sub-stream-status="streaming"]')).toBeVisible({
    timeout: 5000,
  });
  await p.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);

  // Wait briefly to ensure aborted stream emits no late errors or cache writes
  await p.waitForTimeout(250);
  const checkAfterModal = await p.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      sameStudio: w.__exploreStudio === document.querySelector(".studio"),
      sameMain: w.__exploreMain === document.querySelector(".stMainSurface"),
      templatesCache: localStorage.getItem("personal-agent.templates.2"),
      semanticCache: localStorage.getItem("personal-agent.semantic.1"),
    };
  });
  expect(checkAfterModal.sameStudio).toBe(true);
  expect(checkAfterModal.sameMain).toBe(true);
  expect(checkAfterModal.templatesCache).toBeNull();
  expect(checkAfterModal.semanticCache).toBeNull();

  // 4. Open Compare sub-view -> stream dynamic analysis -> Back preserves checked selection & zero remount
  await p.locator(".stCompareBtn").click();
  const compareView = p.locator('.stSubView[data-sub-view="compare"]');
  await expect(compareView).toBeVisible();
  await expect(compareView.locator(".stCompareCard")).toHaveCount(2);
  await compareView.locator('[data-sub-stream-trigger="true"]').click();
  await expect(
    compareView.locator('[data-sub-stream-status="committed"]'),
  ).toBeVisible({ timeout: 15000 });

  await button(p, "Back").click();
  await expect(compareView).toHaveCount(0);
  await expect(checks.nth(0)).toBeChecked();
  await expect(checks.nth(1)).toBeChecked();

  const checkAfterSubView = await p.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      sameStudio: w.__exploreStudio === document.querySelector(".studio"),
      sameMain: w.__exploreMain === document.querySelector(".stMainSurface"),
      templatesCache: localStorage.getItem("personal-agent.templates.2"),
      semanticCache: localStorage.getItem("personal-agent.semantic.1"),
    };
  });
  expect(checkAfterSubView.sameStudio).toBe(true);
  expect(checkAfterSubView.sameMain).toBe(true);
  expect(checkAfterSubView.templatesCache).toBeNull();
  expect(checkAfterSubView.semanticCache).toBeNull();
});

test("Cross-app jump with read-only params, one-click return, Pin reload persistence, and ?extensions=none Pure Core mode", async ({
  page: p,
}) => {
  await isolateOffline(p);
  const consoleMessages: string[] = [];
  p.on("console", (msg) => consoleMessages.push(msg.text()));

  await p.goto(`/?extensions=none&scope=${freshScope("nav-core")}`);
  await p.locator("[data-new-view]").waitFor();
  await expect(p.locator('.shell[data-extensions="none"]')).toBeVisible();

  // App 1: GitHub Notifications (Pin it)
  await send(p, "Create a GitHub notifications inbox");
  await expect(p.locator(".studio h1")).toHaveText("GitHub Notifications");
  await button(p, "Add record").click();
  await p.locator('.stForm input[name="subject"]').fill("Harbor release notes");
  await button(p, "Save").click();
  await p.locator("[data-surface-menu-trigger]").click();
  await p.locator("[data-surface-pin]").click();
  await p.locator(".modal .settingsList button").first().click();

  // App 2: Hotel Compare (Pin it)
  await send(p, "Create a hotel comparison tool");
  await expect(p.locator(".studio h1")).toHaveText("Hotel Compare");
  await button(p, "Add record").click();
  await p.locator('.stForm input[name="name"]').fill("Harbor Inn");
  await p.locator('.stForm input[name="price"]').fill("1200");
  await p.locator('.stForm input[name="score"]').fill("9.1");
  await button(p, "Save").click();
  await button(p, "Add record").click();
  await p.locator('.stForm input[name="name"]').fill("Mountain Lodge");
  await p.locator('.stForm input[name="price"]').fill("800");
  await p.locator('.stForm input[name="score"]').fill("8.0");
  await button(p, "Save").click();
  await p.locator("[data-surface-menu-trigger]").click();
  await p.locator("[data-surface-pin]").click();
  await p.locator(".modal .settingsList button").first().click();

  // Switch back to GitHub Notifications, enter search term "Harbor", then cross-app jump to Hotel Compare
  await p.locator("aside button", { hasText: "GitHub Notifications" }).first().click();
  await expect(p.locator(".studio h1")).toHaveText("GitHub Notifications");
  await p.locator('.stSearch input[type="search"]').fill("Harbor");

  const jumpSelect = p.getByRole("combobox", { name: "Jump to workspace app" });
  const hotelOptionValue = await jumpSelect
    .locator("option", { hasText: "Hotel Compare" })
    .getAttribute("value");
  expect(hotelOptionValue).toBeTruthy();
  await jumpSelect.selectOption(hotelOptionValue!);

  // Verify target app opened with read-only search param ("Harbor") AND top Cross-App Return Banner
  await expect(p.locator(".studio h1")).toHaveText("Hotel Compare");
  await expect(p.locator('.stSearch input[type="search"]')).toHaveValue("Harbor");
  await expect(p.locator(".stRow")).toHaveCount(1);
  await expect(p.locator(".stRow").first()).toContainText("Harbor Inn");
  const returnBanner = p.locator('[data-cross-app-return="true"]');
  await expect(returnBanner).toBeVisible();
  await expect(returnBanner).toContainText("Back to GitHub Notifications");

  // One-click cross-app return restores origin app & search state
  await returnBanner.locator(".crossAppBackBtn").click();
  await expect(p.locator(".studio h1")).toHaveText("GitHub Notifications");
  await expect(p.locator('.stSearch input[type="search"]')).toHaveValue("Harbor");
  await expect(p.locator('[data-cross-app-return="true"]')).toHaveCount(0);

  // Reload page under ?extensions=none -> Pinned apps retain multi-view & overlay functionality
  await p.reload();
  await expect(p.locator('.shell[data-extensions="none"]')).toBeVisible();
  await p.locator("aside button", { hasText: "Hotel Compare" }).first().click();
  await expect(p.locator(".studio h1")).toHaveText("Hotel Compare");
  await p.locator('.stSearch input[type="search"]').fill("");
  await button(p, "Compare modal").click();
  const modal = p.locator('[data-overlay-kind="modal"][data-overlay-view="compare"]');
  await expect(modal).toBeVisible();
  await modal.locator('[data-sub-stream-trigger="true"]').click();
  await expect(
    modal.locator('[data-sub-stream-status="committed"]'),
  ).toBeVisible({ timeout: 15000 });
  await p.keyboard.press("Escape");

  // Zero [CopilotKit] console warnings
  expect(consoleMessages.some((m) => m.includes("[CopilotKit]"))).toBe(false);
});
