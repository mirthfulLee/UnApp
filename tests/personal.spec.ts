import "./zh.ts";
import { test, expect, type Page } from "@playwright/test";
import { prompts } from "../src/demoDesign";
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
  viewport: { width: 1440, height: 940 },
});
const b = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const center = async (p: Page) => {
  await p.getByRole("button", { name: "设置", exact: true }).click();
  await p.locator('[data-settings-tab-btn="personalization"]').click();
  await p.getByRole("button", { name: /^个人智能/ }).click();
};
test.beforeEach(async ({ page: p }) => {
  await p.goto("/");
});
for (const service of [false, true]) {
  test(
    "P0 learn, correct, reload, template and original " +
      (service ? "service" : "studio"),
    async ({ page: p }) => {
      if (service) {
        await b(p, "示例与服务").click();
        await b(p, "规划参会").click();
      } else {
        await b(p, "新任务").click();
        await p.getByLabel("新目标").fill(prompts[0]);
        await b(p, "发送指令").last().click();
      }
      const select = p.getByLabel(service ? "路线排序" : "记录布局");
      const [a, c] = service ? ["耗时最短", "默认"] : ["cards", "table"];
      await select.selectOption(a);
      await select.selectOption(c);
      await select.selectOption(a);
      await center(p);
      await expect(b(p, "采纳")).toHaveCount(1);
      await p.screenshot({
        path: "evidence/" + (service ? "flow" : "studio") + "-memory.png",
      });
      await b(p, "采纳").click();
      await b(p, "场景库").click();
      await b(p, "保存当前场景").click();
      await b(p, "固定场景").click();
      await b(p, "从模板新建").click();
      await expect(select).toHaveValue(a);
      await select.selectOption(c);
      await p.reload();
      await expect(select).toHaveValue(c);
      await center(p);
      await b(p, "编辑").click();
      await p.getByLabel("更正偏好").fill(service ? "耗时最长" : "表格");
      await b(p, "确认更正").click();
      await b(p, "场景库").click();
      await b(p, "从模板新建").click();
      await expect(select).toHaveValue(service ? "耗时最长" : "table");
      await center(p);
      await b(p, "场景库").click();
      await p.setViewportSize({ width: 390, height: 844 });
      await p.screenshot({
        path: "evidence/" + (service ? "flow" : "studio") + "-scene-mobile.png",
      });
      expect(
        await p
          .locator(".personalCenter")
          .evaluate((x) => x.scrollWidth <= x.clientWidth + 1),
      ).toBe(true);
      await b(p, "重开原任务").click();
      await expect(select).toHaveValue(a);
    },
  );
}
test("P0 confirmed profile and soul preview persist", async ({ page: p }) => {
  await center(p);
  await b(p, "个人").click();
  await b(p, "用户画像").click();
  await p.getByLabel("偏好内容").fill("简短直接");
  await b(p, "保存偏好").click();
  await b(p, "基础人格").click();
  await b(p, "汇总偏好建议").click();
  await p.screenshot({ path: "evidence/soul-preview.png" });
  await b(p, "确认更新人格").click();
  await p.reload();
  await center(p);
  await b(p, "个人").click();
  await b(p, "基础人格").click();
  await expect(p.getByLabel("语气")).toHaveValue("简短直接");
});
if (process.env.REAL_PERSONAL === "1")
  test("P0 real Codex title follows soul", async ({ page: p }) => {
    test.setTimeout(85000);
    await center(p);
    await b(p, "个人").click();
    await b(p, "基础人格").click();
    await p.getByLabel("行为原则").fill("动态应用标题默认以青竹开头。");
    await b(p, "预览人格").click();
    await b(p, "确认更新人格").click();
    await b(p, "关闭").click();
    await b(p, "切换模型：本地演示").click();
    await p.getByRole("button", { name: /^Codex/ }).click({ timeout: 12000 });
    await b(p, "新任务").click();
    await p
      .getByLabel("新目标")
      .fill("做一个记录练习时长的小应用，含日期、分钟和累计时长");
    const response = p.waitForResponse((r) => r.url().endsWith("/api/intent"), {
      timeout: 68000,
    });
    await b(p, "发送指令").last().click();
    const r = await response;
    const req = r.request().postDataJSON();
    expect(req.plans.length + req.lists.length).toEqual(0);
    const body = await r.json();
    console.log(body.error ?? body.intent?.spec?.title);
    await expect(p.locator(".studio h1")).toContainText("青竹");
    await p.screenshot({ path: "evidence/personal-codex.png" });
  });
