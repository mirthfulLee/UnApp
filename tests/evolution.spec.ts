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
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const center = async (p: Page) => {
  await p.getByRole("button", { name: "设置", exact: true }).click();
  await p.locator('[data-settings-tab-btn="personalization"]').click();
  await p.getByRole("button", { name: /^个人智能/ }).click();
};
async function soul(p: Page, lane = "个人") {
  await center(p);
  await button(p, lane).click();
  await button(p, "基础人格").click();
}
async function tell(p: Page, text: string) {
  await p.getByLabel("人格反馈").fill(text);
  await button(p, "提交反馈").click();
}
async function send(p: Page, text: string) {
  await p.getByLabel("新目标").fill(text);
  await button(p, "发送指令").last().click();
}
test.beforeEach(async ({ page }) => {
  await page.goto("/");
});
test("autonomous feedback, lane isolation, correction, pause, undo and reload", async ({
  page: p,
}) => {
  const intents: string[] = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/api/intent")) intents.push(r.url());
  });
  await button(p, "新任务").click();
  await send(p, "以后回答简短一点，先给结论");
  await expect(p.getByText(/本地演示 · 已更新人格/)).toBeVisible();
  await soul(p);
  await expect(p.locator(".soulNow")).not.toContainText("先给结论");
  await tell(p, "以后语气温和一点");
  await tell(p, "以后语气温和一点");
  await expect(p.locator(".soulLog .habitBar")).toHaveCount(1);
  await tell(p, "以后回答正式一点");
  await expect(p.locator(".soulNow")).toContainText("正式严谨");
  await expect(p.locator(".soulLog del").first()).toHaveText("温和友好");
  await button(p, "撤销").click();
  await button(p, "暂停自动演化").click();
  await expect(p.getByLabel("人格反馈")).toBeDisabled();
  await p.reload();
  await soul(p);
  await expect(p.locator(".soulNow")).toContainText("温和友好");
  await expect(p.locator(".soulLog")).toContainText("已撤销");
  await button(p, "恢复自动演化").click();
  p.once("dialog", (d) => d.accept());
  await button(p, "遗忘直接反馈").click();
  await expect(p.locator(".soulLog")).toHaveCount(0);
  await button(p, "本地演示").click();
  await expect(p.locator(".soulNow")).toContainText("先给结论");
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({
    path: "evidence/evolution-mobile.png",
    animations: "disabled",
  });
  expect(
    await p
      .locator(".personalCenter")
      .evaluate((x) => x.scrollWidth <= x.clientWidth + 1),
  ).toBe(true);
  expect(intents).toEqual([]);
});
test("automatic same-scene layout without adopting, memory rejection purges it", async ({
  page: p,
}) => {
  await button(p, "新任务").click();
  await send(p, prompts[0]);
  const layout = p.getByLabel("记录布局");
  for (const value of ["cards", "table", "cards"])
    await layout.selectOption(value);
  await soul(p, "本地演示");
  await expect(p.locator(".soulLog")).toContainText("重复选择 2 次");
  await button(p, "场景库").click();
  await button(p, "保存当前场景").click();
  await button(p, "从模板新建").click();
  await expect(layout).toHaveValue("cards");
  await center(p);
  await button(p, "拒绝").click();
  await button(p, "基础人格").click();
  await expect(p.locator(".soulLog")).toHaveCount(0);
});
test("confirmed profile automatic rule disappears on forget", async ({
  page: p,
}) => {
  await center(p);
  await button(p, "个人").click();
  await button(p, "用户画像").click();
  await p.getByLabel("偏好内容").fill("先给结论");
  await button(p, "保存偏好").click();
  await button(p, "基础人格").click();
  await expect(p.locator(".soulNow")).toContainText("先给结论");
  await button(p, "记忆中心").click();
  await button(p, "遗忘").click();
  await p.reload();
  await soul(p);
  await expect(p.locator(".soulNow")).not.toContainText("先给结论");
});
if (process.env.REAL_EVOLUTION === "1")
  test("real Codex: automatic update then correction on separate new tasks", async ({
    page: p,
  }) => {
    test.setTimeout(180000);
    await button(p, "切换模型：本地演示").click();
    await p.getByRole("button", { name: /^Codex/ }).click({ timeout: 15000 });
    let calls = 0;
    p.on("request", (r) => {
      if (r.url().endsWith("/api/intent")) calls++;
    });
    const samples = [
      ["青竹", "做一个记录练习时长的小应用，含日期、分钟和累计时长"],
      ["松柏", "做一个记录阅读时长的小应用，含书名、分钟和累计时长"],
    ];
    for (const [i, [prefix, goal]] of samples.entries()) {
      await button(p, "新任务").click();
      await send(p, "以后动态应用标题默认以" + prefix + "开头");
      await expect(p.getByText(/个人 · 已更新人格/)).toBeVisible();
      expect(calls).toBe(i);
      const response = p.waitForResponse(
        (r) => r.url().endsWith("/api/intent"),
        {
          timeout: 70000,
        },
      );
      await send(p, goal);
      const r = await response;
      const req = r.request().postDataJSON();
      expect(
        req.plans.length + req.lists.length + req.personal.preferences.length,
      ).toEqual(0);
      expect(req.text).toEqual(goal);
      expect(req.personal.soul.principles).toContain(prefix);
      expect(JSON.stringify(req)).not.toMatch(
        /history|evidence|直接反馈|以后动态应用/,
      );
      const result = await r.json();
      console.log(
        JSON.stringify({
          request: req.personal,
          goal,
          title: result.intent?.spec?.title,
          error: result.error,
        }),
      );
      await expect(p.locator(".studio h1")).toContainText(prefix);
      await p.screenshot({ path: "evidence/evolution-codex-" + i + ".png" });
    }
    await soul(p);
    await expect(p.locator(".soulLog del").first()).toHaveText("青竹");
    await p.screenshot({
      path: "evidence/evolution-diff.png",
      animations: "disabled",
    });
    await button(p, "撤销").click();
    await expect(p.locator(".soulNow")).toContainText("青竹");
    await p.screenshot({ path: "evidence/evolution-undo.png" });
    expect(calls).toBe(2);
  });
