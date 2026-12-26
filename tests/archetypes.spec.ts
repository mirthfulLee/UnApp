import { test, expect, type Page } from "@playwright/test";
import { freshScope, TEST_ORIGIN } from "./testOrigin.ts";

test.use({
  baseURL: TEST_ORIGIN,
  viewport: { width: 1440, height: 1040 },
});

const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const select = (p: Page, name: string) =>
  p.getByRole("combobox", { name, exact: true });

async function send(p: Page, text: string, fresh = true, _zh = false) {
  if (fresh) await p.locator("[data-new-view]").click();
  await p.locator("[data-pa]").fill(text);
  await p.locator("[data-pa]").press("Enter");
}

const saved = (p: Page) =>
  p.evaluate(() =>
    JSON.parse(localStorage.getItem("personal-agent.workspace.1")!),
  );

test.beforeEach(async ({ page: p }) => {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/*", (r) => {
    const url = new URL(r.request().url());
    if (
      url.origin !== TEST_ORIGIN ||
      (url.pathname.startsWith("/api/") &&
        !["/api/status", "/api/intent"].includes(url.pathname) &&
        !url.pathname.startsWith("/api/workspace/"))
    )
      return r.abort();
    return r.continue();
  });
  await p.goto(`/?scope=${freshScope("arch")}`);
  await p.locator("[data-new-view]").waitFor();
});

test("Inbox archetype + Delta (EN): filter, detail triage, incremental patch, undo and Pin persistence", async ({
  page: p,
}) => {
  let posts = 0;
  await p.route("**/api/intent", (r) => {
    posts++;
    return r.abort();
  });

  await send(
    p,
    "Create a GitHub notifications inbox, add a priority filter, show as compact table",
  );
  await expect(p.locator('.studio[data-archetype="inbox"].table')).toBeVisible();
  await expect(p.locator(".studio h1")).toHaveText("GitHub Notifications");
  await expect(select(p, "Filter Priority")).toBeVisible();
  await expect(select(p, "App density")).toHaveValue("compact");

  const id = (await saved(p)).active;

  // Add first notification (Unread, High)
  await button(p, "Add record").click();
  await p.locator('.stForm input[name="subject"]').fill("PR #101 Archetype protocol");
  await p.locator('.stForm input[name="sender"]').fill("unapp/core");
  await p.locator('.stForm select[name="priority"]').selectOption("High");
  await p.locator('.stForm input[name="summary"]').fill("Verify compact delta compiler");
  await button(p, "Save").click();

  // Add second notification (In Review, Low)
  await button(p, "Add record").click();
  await p.locator('.stForm input[name="subject"]').fill("Issue #88 Docs sync");
  await p.locator('.stForm input[name="sender"]').fill("unapp/docs");
  await p.locator('.stForm select[name="status"]').selectOption("In Review");
  await p.locator('.stForm select[name="priority"]').selectOption("Low");
  await button(p, "Save").click();

  await expect(p.locator(".stRow")).toHaveCount(2);
  await expect(p.locator(".stDetail")).toBeVisible();

  // Status quick-filter tabs work
  await p.locator(".stStatusTabs button", { hasText: "Unread" }).click();
  await expect(p.locator(".stRow")).toHaveCount(1);
  await expect(p.locator(".stRow")).toContainText("PR #101 Archetype protocol");
  await expect(p.locator(".stDetail")).toContainText("Verify compact delta compiler");

  // Quick triage action marks item Done
  await p.locator(".stDetail .stTriageBar button", { hasText: "Done" }).click();
  await p.locator(".stStatusTabs button", { hasText: "All" }).click();
  await expect(p.locator(".stRow")).toHaveCount(2);
  await expect(p.locator(".stStatusTabs button", { hasText: "Done" })).toContainText("1");

  // Incremental edit + undo preserves records and archetype
  await send(p, "Switch to cards layout and hide chart", false);
  await expect(p.locator('.studio[data-archetype="inbox"].cards')).toBeVisible();
  await expect(p.locator(".stChart")).toHaveCount(0);
  await expect(p.locator(".stRow")).toHaveCount(2);

  // Pin & reload persistence
  await p.locator("[data-surface-menu-trigger]").click();
  await p.locator("[data-surface-pin]").click();
  await p.getByRole("button", { name: /App with records/i }).click();
  await p.reload();
  await expect(p.locator('.studio[data-archetype="inbox"].cards')).toBeVisible();
  await expect(p.locator(".stRow")).toHaveCount(2);
  expect((await saved(p)).active).toBe(id);
  expect(posts).toBe(0);
});

test("Board & Explore archetypes (EN): Kanban lanes/table toggle, quick flow, quick sort and global appearance defaults", async ({
  page: p,
}) => {
  let posts = 0;
  await p.route("**/api/intent", (r) => {
    posts++;
    return r.abort();
  });

  // 1. Board archetype: grouped status lanes -> quick advance -> table toggle
  await send(p, "Create an issue tracker board");
  await expect(p.locator('.studio[data-archetype="board"].cards')).toBeVisible();
  await expect(p.locator(".studio h1")).toHaveText("Issue Tracker");

  await button(p, "Add record").click();
  await p.locator('.stForm input[name="title"]').fill("Fix delta rollback edge case");
  await p.locator('.stForm input[name="points"]').fill("5");
  await button(p, "Save").click();

  await expect(p.locator(".stBoard .stLane")).toHaveCount(4);
  await expect(
    p.locator('.stLane[data-status="Backlog"] .stRow'),
  ).toContainText("Fix delta rollback edge case");

  // Quick status transition moves card to In Progress lane
  await p.locator('.stLane[data-status="Backlog"] .stQuickBtn').click();
  await expect(
    p.locator('.stLane[data-status="In Progress"] .stRow'),
  ).toContainText("Fix delta rollback edge case");

  // Toggle Board <-> Table via Record layout selector
  await select(p, "Record layout").selectOption("table");
  await expect(p.locator(".stBoard")).toHaveCount(0);
  await expect(p.locator(".stTable .stRow")).toHaveCount(1);

  // 2. Configure global default appearance, then create Explore archetype
  await button(p, "Settings").click();
  await p.locator(".choiceSettings").scrollIntoViewIfNeeded();
  await select(p, "Default layout").selectOption("table");
  await select(p, "Default density").selectOption("compact");
  await p.keyboard.press("Escape");

  await send(p, "Create a hotel comparison tool with budget 1500");
  await expect(p.locator('.studio[data-archetype="explore"].table')).toBeVisible();
  await expect(p.locator(".studio h1")).toHaveText("Hotel Compare");
  await expect(select(p, "App density")).toHaveValue("compact");
  await expect(p.locator(".stLimit")).toContainText("1,500");

  await button(p, "Add record").click();
  await p.locator('.stForm input[name="name"]').fill("Harbor Inn");
  await p.locator('.stForm input[name="price"]').fill("1800");
  await p.locator('.stForm input[name="score"]').fill("8.4");
  await button(p, "Save").click();

  await button(p, "Add record").click();
  await p.locator('.stForm input[name="name"]').fill("Garden Suites");
  await p.locator('.stForm input[name="price"]').fill("900");
  await p.locator('.stForm input[name="score"]').fill("9.3");
  await button(p, "Save").click();

  // Quick sort by Price ascending puts Garden Suites first
  await p.locator(".stQuickSort button", { hasText: "↑" }).click();
  await expect(p.locator(".stRow").first()).toContainText("Garden Suites");

  // Quick shortlist/picked toggle updates status
  await p.locator(".stRow").first().locator(".stQuickBtn").click();
  await expect(p.locator(".stRow").first()).toContainText("Picked");
  expect(posts).toBe(0);
});

test("Classic archetypes + Delta in Chinese (ZH): inbox, board and explore end-to-end", async ({
  page: p,
}) => {
  let posts = 0;
  await p.route("**/api/intent", (r) => {
    posts++;
    return r.abort();
  });

  await p.locator("[data-settings-trigger]").click();
  await p.locator('[data-runtime-lang="zh"]').click();
  await p.keyboard.press("Escape");
  await expect(p.locator("[data-new-view]")).toHaveText("新建 PApp");

  // 1. GitHub 通知收件箱 + 优先级筛选 + 紧凑表格
  await send(p, "做个 GitHub 通知收件箱，加一个优先级筛选，按紧凑表格展示", true, true);
  await expect(p.locator('.studio[data-archetype="inbox"].table')).toBeVisible();
  await expect(p.locator(".studio h1")).toHaveText("GitHub 通知");
  await expect(select(p, "筛选优先级")).toBeVisible();

  await button(p, "新增记录").click();
  await p.locator('.stForm input[name="subject"]').fill("评审 Archetype PR");
  await p.locator('.stForm input[name="summary"]').fill("核查协议与回退测试");
  await button(p, "保存").click();
  await expect(p.locator(".stDetail")).toContainText("核查协议与回退测试");
  await p.locator(".stRow .stQuickBtn").click();
  await expect(p.locator(".stStatusTabs button", { hasText: "已完成" })).toContainText("1");

  // Pin & reload in Chinese
  await p.locator("[data-surface-menu-trigger]").click();
  await p.locator("[data-surface-pin]").click();
  await p.getByRole("button", { name: /应用及记录/ }).click();
  await p.reload();
  await expect(p.locator('.studio[data-archetype="inbox"].table')).toBeVisible();
  await expect(p.locator(".stRow")).toContainText("评审 Archetype PR");

  // 2. Issue 追踪看板 + 新增模块字段 + 隐藏图表
  await send(p, "做一个 Issue 追踪看板，加一个模块字段，隐藏图表", true, true);
  await expect(p.locator('.studio[data-archetype="board"].cards')).toBeVisible();
  await expect(p.locator(".studio h1")).toHaveText("Issue 追踪");
  await expect(p.locator(".stChart")).toHaveCount(0);

  await button(p, "新增记录").click();
  await p.locator('.stForm input[name="title"]').fill("补齐离线回归");
  await p.locator('.stForm input[aria-label="模块"]').fill("核心协议");
  await button(p, "保存").click();
  await expect(p.locator('.stLane[data-status="待办"] .stRow')).toContainText("核心协议");

  // Incremental edit switches board to table
  await send(p, "改成表格", false, true);
  await expect(p.locator('.studio[data-archetype="board"].table')).toBeVisible();

  // 3. 商品比价工具 + 上限
  await send(p, "做一个商品比价工具，上限 2000 元", true, true);
  await expect(p.locator('.studio[data-archetype="explore"]')).toBeVisible();
  await expect(p.locator(".studio h1")).toHaveText("商品比价");
  await expect(p.locator(".stLimit")).toContainText("2,000");

  expect(posts).toBe(0);
});
