import { test, expect, type Page } from "@playwright/test";
test.use({
  baseURL: "http://127.0.0.1:4217",
  viewport: { width: 1440, height: 1040 },
});
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function send(p: Page, text: string, fresh = true) {
  if (fresh) await button(p, "New task").click();
  await p.locator("[data-pa]").fill(text);
  await p.locator("[data-pa]").press("Enter");
}
const saved = (p: Page) =>
  p.evaluate(() =>
    JSON.parse(localStorage.getItem("personal-agent.workspace.1")!),
  );
const metrics = (p: Page) =>
  p.evaluate(() =>
    JSON.parse(localStorage.getItem("personal-agent.ui-metrics.1") ?? "{}"),
  );
test.beforeEach(async ({ page: p }) => {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/*", (r) => {
    const url = new URL(r.request().url());
    if (
      url.origin !== "http://127.0.0.1:4217" ||
      (url.pathname.startsWith("/api/") &&
        !["/api/status", "/api/intent"].includes(url.pathname))
    )
      return r.abort();
    return r.continue();
  });
  await p.goto("/");
  await button(p, "New task").waitFor();
  await p.evaluate(() =>
    localStorage.setItem("personal-agent.model.2", "codex"),
  );
  await p.reload();
});
test("Synonyms, data isolation, patches and metrics across reload", async ({
  page: p,
}) => {
  let posts = 0;
  await p.route("**/api/intent", (r) => {
    posts++;
    return r.abort();
  });
  await send(p, "Create a reading progress tracker");
  await expect(p.locator(".studio.cards")).toBeVisible();
  const id = (await saved(p)).active;
  await button(p, "Add record").click();
  await p.locator(".stForm input").first().fill("Synthetic Atlas");
  await p.locator('.stForm input[type="number"]').nth(0).fill("24");
  await p.locator('.stForm input[type="number"]').nth(1).fill("80");
  await button(p, "Save").click();
  await expect(p.locator(".stRow")).toContainText("Synthetic Atlas");
  await send(p, "Switch to table layout and hide chart", false);
  await expect(p.locator(".studio.table")).toBeVisible();
  await expect(p.locator(".stChart")).toHaveCount(0);
  await expect(p.locator(".stRow")).toContainText("Synthetic Atlas");
  await p.screenshot({ path: "evidence/fast-edit.png" });
  await p.reload();
  await send(p, "打开阅读进度管理应用");
  await expect(p.locator(".studio.table")).toBeVisible();
  expect((await saved(p)).active).toBe(id);
  await send(p, "Create another reading tracker");
  await expect(p.locator(".studio.cards")).toBeVisible();
  await expect(p.locator(".stRow")).toHaveCount(0);
  expect((await saved(p)).active).not.toBe(id);
  await send(p, "Create a course progress tracker with a chart");
  await expect(p.locator(".studio h1")).toHaveText("Course progress");
  await expect(p.locator(".stChart")).toBeVisible();
  await p.screenshot({ path: "evidence/fast-course.png" });
  await send(p, "Build a travel budget of 2400");
  await expect(p.locator(".stLimit")).toContainText("2,400");
  await send(p, "创建一个活动预算表上限6500元");
  await expect(p.locator(".stLimit")).toContainText("6,500");
  expect(
    await p.evaluate(() => localStorage.getItem("personal-agent.templates.2")),
  ).not.toMatch(/Synthetic|2400|6500|Atlas|Create|query|grant|input/i);
  await expect
    .poll(async () => Object.keys(await metrics(p)))
    .toEqual(expect.arrayContaining(["compose", "cache", "edit", "reopen"]));
  await button(p, "Settings").click();
  await button(p, "Clear UI statistics").scrollIntoViewIfNeeded();
  await p.screenshot({ path: "evidence/fast-metrics.png" });
  await button(p, "Clear interface cache").click();
  expect(
    await p.evaluate(() => localStorage.getItem("personal-agent.templates.2")),
  ).toBeNull();
  expect(
    (await saved(p)).tasks.find((t: { id: string }) => t.id === id).rows,
  ).toHaveLength(1);
  await p.keyboard.press("Escape");
  await p.locator(".language").selectOption("zh");
  await button(p, "新任务").click();
  await send(p, "新建一个旅行预算表上限3200元", false);
  await expect(p.locator(".studio h1")).toHaveText("旅行预算");
  await expect(p.locator(".stLimit")).toContainText("3,200");
  await send(p, "切换表格并隐藏图表", false);
  await expect(p.locator(".stChart")).toHaveCount(0);
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({ path: "evidence/fast-zh.png" });
  expect(posts).toBe(0);
});
if (process.env.REAL_FAST === "1")
  test("WSL Codex synthetic design miss, exact reuse and model patch", async ({
    page: p,
  }) => {
    test.setTimeout(165000);
    const usage: number[] = [];
    const live = async (text: string, fresh: boolean) => {
      const result = p.waitForResponse((r) => r.url().endsWith("/api/intent"), {
        timeout: 70000,
      });
      await send(p, text, fresh);
      const res = await result;
      const body = await res.json();
      const header = res.headers()["x-unapp-usage"];
      console.log(body.intent?.action, body.error, header);
      expect(res.ok()).toBeTruthy();
      expect(body.intent?.action).toBe(fresh ? "design" : "patch");
      const counts = JSON.parse(header);
      usage.push(counts.input_tokens + counts.output_tokens);
    };
    const prompt =
      "Create a tiny tracker app titled Orbit Log with exactly two fields, object name (text) and passes (integer). Show total passes. Use a table.";
    await live(prompt, true);
    await expect(p.locator(".studio h1")).toHaveText("Orbit Log");
    const id = (await saved(p)).active;
    await send(p, prompt);
    await expect(p.locator(".studio h1")).toHaveText("Orbit Log");
    expect((await saved(p)).active).toBe(id);
    await live(
      "For this fictional lab please rename the app to Orbit Journal, keeping everything else just as it is.",
      false,
    );
    await expect(p.locator(".studio h1")).toHaveText("Orbit Journal");
    await expect.poll(async () => (await metrics(p)).model?.requests).toBe(2);
    const stats = await metrics(p);
    expect(stats.model.input + stats.model.output).toBe(
      usage.reduce((a, b) => a + b, 0),
    );
    console.log(JSON.stringify(stats));
    await p.screenshot({ path: "evidence/fast-live.png" });
  });
