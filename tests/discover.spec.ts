import "./zh.ts";
import { test, expect, type Page } from "@playwright/test";
test.use({
  baseURL: "http://127.0.0.1:4217",
  locale: "zh-CN",
  storageState: {
    cookies: [],
    origins: [
      {
        origin: "http://127.0.0.1:4217",
        localStorage: [{ name: "personal-agent.language.1", value: "zh" }],
      },
    ],
  },
  viewport: { width: 1440, height: 980 },
});
const b = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true }).first();
const field = (p: Page, name: string) => p.getByLabel(name, { exact: true });
const live = process.env.REAL_SEARCH === "1";
async function goal(p: Page, text: string) {
  await b(p, "新任务").click();
  await field(p, "新目标").fill((live ? "" : "模拟") + text);
  await p.getByRole("button", { name: "发送指令" }).last().click();
  await expect(p.locator(".explore")).toBeVisible();
}
async function snap(p: Page, name: string) {
  if (name.startsWith("nav")) {
    await p
      .locator(".exMap")
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
    if (live) {
      await expect
        .poll(
          () => p.locator(".leaflet-tile:not(.leaflet-tile-loaded)").count(),
          { timeout: 15000 },
        )
        .toBe(0);
      await expect(p.locator(".leaflet-tile-loaded").first()).toBeVisible();
      await p.waitForFunction(() =>
        [...document.querySelectorAll(".leaflet-tile-container")].some(
          (x) =>
            Number(getComputedStyle(x).opacity) === 1 &&
            x.querySelectorAll(".leaflet-tile-loaded").length >= 2,
        ),
      );
    }
  }
  await p.screenshot({
    path: "evidence/" + (live ? "live" : "mock") + "-" + name + ".png",
  });
  const overflow = await p
    .locator("main,.inner,.explore,.exForm")
    .evaluateAll((nodes) =>
      nodes
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.className),
    );
  expect(overflow).toEqual([]);
}
test.beforeEach(async ({ page: p }) => {
  test.setTimeout(80000);
  p.on("pageerror", (error) => {
    throw error;
  });
  p.on("request", (req) => {
    if (
      !live &&
      !req.url().startsWith("http://127.0.0.1:4217/") &&
      !req.url().startsWith("data:")
    )
      throw Error(req.url());
    if (req.url().endsWith("/api/intent")) throw Error("model");
  });
  await p.goto("/");
});
test("search, load more, switch, edit, reset", async ({ page: p }) => {
  await goal(p, "搜索上海博物馆");
  await b(p, live ? "查询" : "模拟查询").click();
  const hits = p.locator(".explore article");
  await expect(hits).toHaveCount(5, { timeout: 20000 });
  if (live)
    await expect(hits.first().locator("a")).toHaveAttribute("href", /^https?:/);
  await snap(p, "search");
  await b(p, "加载更多").click();
  expect(await hits.count()).toBeGreaterThan(5);
  await b(p, "新任务").click();
  await b(p, "示例与服务").click();
  await b(p, "地点导航").click();
  await p
    .locator("nav .recents button")
    .filter({ hasText: "上海博物馆" })
    .click();
  expect(await hits.count()).toBeGreaterThan(5);
  await p.setViewportSize({ width: 390, height: 844 });
  await snap(p, "search-mobile");
  await field(p, "网页关键词").fill(live ? "TypeScript" : "空");
  await b(p, live ? "查询" : "模拟查询").click();
  if (live) await expect(hits.first()).toBeVisible({ timeout: 20000 });
  else {
    await expect(p.getByText(/没有匹配的网页/)).toBeVisible();
    await field(p, "网页关键词").fill("失败");
    await b(p, "模拟查询").click();
    await expect(p.getByRole("alert")).toBeVisible();
    await b(p, "重置样例").click();
    await expect(field(p, "网页关键词")).toHaveValue("上海博物馆");
  }
});
test("navigation, disambiguation, route, map, steps, swap", async ({
  page: p,
}) => {
  await goal(p, "从人民广场到外滩怎么走");
  await expect(field(p, "终点")).toHaveValue("外滩");
  for (const k of ["起点", "终点"]) {
    await b(p, "查找" + k).click();
    const choices = p.locator(".exChoices button");
    await expect(choices.first()).toBeVisible({ timeout: 20000 });
    await choices.first().click();
  }
  await b(p, "规划驾车路线").click();
  await expect(p.locator(".explore ol li").first()).toBeVisible({
    timeout: 20000,
  });
  if (live) {
    await expect(p.getByRole("link", { name: /继续导航/ })).toHaveAttribute(
      "href",
      /origin=.*destination=/,
    );
    await expect(p.locator(".leaflet-tile-loaded").first()).toBeVisible({
      timeout: 16000,
    });
    await expect
      .poll(() => p.locator(".leaflet-tile-loaded").count(), { timeout: 10000 })
      .toBeGreaterThan(3);
  }
  await expect(p.locator(".leaflet-overlay-pane path").first()).toBeVisible();
  await snap(p, "nav");
  await p.setViewportSize({ width: 390, height: 844 });
  await p.locator(".exMap").scrollIntoViewIfNeeded();
  await snap(p, "nav-mobile");
  await b(p, "交换起终点").click();
  await expect(field(p, "起点")).toHaveValue("外滩");
  await expect(p.locator(".explore ol")).toHaveCount(0);
});
test("shopping compare and persist, price filter, quantity, isolation", async ({
  page: p,
}) => {
  await goal(p, "买300美元以内的键盘");
  await expect(field(p, "商品关键词")).toHaveValue("键盘");
  await expect(field(p, "单价上限 USD")).toHaveValue("300");
  await b(p, live ? "查询" : "模拟查询").click();
  await expect(b(p, "加入对比")).toBeVisible({ timeout: 20000 });
  await field(p, "商品排序").selectOption("低价优先");
  await b(p, "加入清单").click();
  await b(p, "增加数量").click();
  await b(p, "加入对比").click();
  await b(p, "加入对比").click();
  await expect(p.locator(".exCompare article")).toHaveCount(2);
  await p.reload();
  await expect(p.locator(".explore")).toContainText("2 件");
  await snap(p, "shop");
  await p.setViewportSize({ width: 390, height: 844 });
  await snap(p, "shop-mobile");
  await field(p, "单价上限 USD").fill("0");
  await expect(p.getByText(/没有符合预算/)).toBeVisible();
  await b(p, live ? "离线模拟" : "真实查询").click();
  await expect(p.locator(".explore")).toContainText("0 件");
  await b(p, live ? "真实查询" : "离线模拟").click();
  await expect(p.locator(".explore")).toContainText("2 件");
  if (!live) {
    await b(p, "重置样例").click();
    await expect(p.locator(".explore")).toContainText("0 件");
  }
});
test("GUI cancel and discard late result", async ({ page: p }) => {
  await b(p, "示例与服务").click();
  await b(p, "网页搜索").click();
  await field(p, "网页关键词").fill("示例");
  let release!: () => void;
  const delay = new Promise<void>((resolve) => (release = resolve));
  await p.route("**/api/mcp", async (route) => {
    await delay;
    await route.fulfill({
      json: { value: { items: [], at: new Date().toISOString() } },
    });
  });
  await b(p, "查询").click();
  await expect(b(p, "取消")).toBeVisible();
  await field(p, "网页关键词").fill("新的");
  release();
  await expect(b(p, "取消")).not.toBeVisible();
  await expect(p.locator(".explore")).not.toContainText("没有匹配");
});
