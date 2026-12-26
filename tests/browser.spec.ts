import "./zh.ts";
import { seed } from "../src/demoFixtures.ts";
import { test, expect, type Page } from "@playwright/test";
import { TEST_ORIGIN } from "./testOrigin.ts";

test.use({
  baseURL: TEST_ORIGIN,
  locale: "zh-CN",
  storageState: {
    cookies: [],
    origins: [
      {
        origin: TEST_ORIGIN,
        localStorage: [
          { name: "personal-agent.workspace.1", value: JSON.stringify(seed()) },
          { name: "personal-agent.language.1", value: "zh" },
        ],
      },
    ],
  },
  timezoneId: "Asia/Shanghai",
  viewport: { width: 1440, height: 900 },
});
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });
const input = (page: Page, name: string) =>
  page.getByLabel(name, { exact: true });
async function say(page: Page, text: string, fresh = false) {
  if (fresh) await button(page, "新任务").click();
  await input(page, fresh ? "新目标" : "任务指令").fill(text);
  await button(page, "发送指令").last().click();
}
async function checkLayout(page: Page) {
  const overflow = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        "body,main,header,section,.inner,.option,.fields,.composer,.filters,.todo,.modal",
      ),
    )
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => [e.tagName, e.className, e.scrollWidth, e.clientWidth]),
  );
  expect(overflow).toEqual([]);
}
const errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("request", (req) => {
    if (
      !req.url().startsWith(TEST_ORIGIN + "/") &&
      !req.url().startsWith("data:")
    )
      errors.push(req.url());
  });
  await page.goto("/");
  await expect(heading(page, "项目评审会")).toBeVisible();
});
test.afterEach(() => expect(errors).toEqual([]));
test("Google Mock: offline queries, conflict, filtering, scenarios and clean reset", async ({
  page,
  context,
}) => {
  const external: string[] = [];
  const requests: string[] = [];
  await context.addCookies([
    { name: "unapp_google", value: "sentinel", url: TEST_ORIGIN + "/" },
  ]);
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const local = url.origin === TEST_ORIGIN;
    if (local && url.pathname === "/api/mock-google") {
      expect(await req.headerValue("cookie")).toBeNull();
      expect(await req.headerValue("authorization")).toBeNull();
      requests.push(req.postDataJSON().action.op);
      return route.continue();
    }
    if (
      local &&
      (!url.pathname.startsWith("/api/") ||
        (url.pathname === "/api/mcp" &&
          req.postDataJSON().action.op === "status"))
    )
      return route.continue();
    external.push(url.pathname);
    return route.abort();
  });
  await page.setViewportSize({ width: 1440, height: 1060 });
  await page.goto("/?offline=1#google-mock");
  const query = button(page, "查收件箱 ICS 邀请");
  const grid = page.locator(".googleGrid");
  const scenario = input(page, "测试场景");
  await expect(button(page, "离线 Mock")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(button(page, "登录授权")).toHaveCount(0);
  await query.click();
  await expect(grid).toContainText("设计评审");
  await page.screenshot({ path: "test-results-mock/mock-invites.png" });
  await button(page, /设计评审 · 10:00/).click();
  await button(page, "查忙闲 · 上海时间").click();
  await expect(page.locator(".mockMeeting")).toContainText("时间冲突");
  await expect(grid).toContainText("2030-04-06 11:00");
  await page.screenshot({ path: "test-results-mock/mock-conflict.png" });
  await input(page, "示例邀请").selectOption("1");
  await expect(page.locator(".mockMeeting")).toContainText("无冲突");
  await button(page, /建议时段/).click();
  await expect(grid).toContainText("14:30");
  await input(page, "表格标题").fill("交通");
  await button(page, "搜索表格").click();
  await expect(grid).toContainText("交通预算");
  await button(page, "选用此表").click();
  await button(page, "读取 A1:C20").click();
  await expect(grid).toContainText("地铁");
  await page.setViewportSize({ width: 390, height: 844 });
  await grid.scrollIntoViewIfNeeded();
  await checkLayout(page);
  await page.screenshot({ path: "test-results-mock/mock-mobile.png" });
  for (const [key, label] of [
    ["empty", "未返回记录"],
    ["expired", "401"],
    ["failure", "503"],
  ]) {
    await scenario.selectOption(key);
    await query.click();
    await expect(page.locator(".googlePanel")).toContainText(label);
  }
  await page.locator(".modal").evaluate((el) => el.scrollTo(0, 0));
  await page.screenshot({ path: "test-results-mock/mock-error.png" });
  await button(page, "重置样例").click();
  await expect(scenario).toHaveValue("normal");
  await expect(input(page, "表格 ID")).toHaveValue("abcdef012345");
  await expect(input(page, "表格标题")).toHaveValue("预算");
  await expect(input(page, "示例邀请")).toHaveValue("0");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(grid).toHaveCount(0);
  await button(page, "读取 A1:C20").click();
  await expect(grid).toContainText("1200");
  await page.setViewportSize({ width: 320, height: 780 });
  await checkLayout(page);
  await page.reload();
  await expect(query).toBeVisible();
  await expect(grid).toHaveCount(0);
  expect(requests).toEqual([
    "invites",
    "busy",
    "slots",
    "find",
    "cells",
    "invites",
    "invites",
    "invites",
    "cells",
  ]);
  expect(external).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "travel_2030_mock",
  );
  console.log("Google Mock: 9 offline queries, no external or model requests");
});

test("Google Mock: switching and reset reject late OAuth navigation and results", async ({
  page,
}) => {
  // Intentionally ignore AbortSignal to emulate a response already queued for delivery.
  await page.evaluate(() => {
    const original = window.fetch;
    const state = window as Window & { release?: () => void; calls?: string[] };
    state.calls = [];
    window.fetch = async (input, init) => {
      const path = String(input);
      if (!["/api/google", "/api/mock-google"].includes(path))
        return original(input, init);
      const body = JSON.parse(String(init?.body));
      const op = body.op ?? body.action.op;
      state.calls!.push(path + ":" + op);
      const authorized = state.calls!.includes("/api/google:login");
      const list = [
        {
          service: "gmail",
          state: authorized ? "connected" : "ready",
          configured: true,
          authorized,
        },
      ];
      if (op === "status") return Response.json({ list });
      await new Promise<void>((resolve) => {
        state.release = resolve;
      });
      state.release = undefined;
      return Response.json(
        op === "login"
          ? { list, login: "https://accounts.google.com/o/oauth2/v2/auth" }
          : {
              mock: path === "/api/mock-google",
              list,
              grid: { columns: ["stale"], rows: [["stale"]] },
            },
      );
    };
  });
  const release = async () => {
    await page.evaluate(() =>
      (window as Window & { release?: () => void }).release!(),
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
  };
  await button(page, "设置").click();
  await page.locator('[data-settings-tab-btn="connections"]').click();
  await button(page, "Google Workspace").click();
  await button(page, "登录授权").click();
  await button(page, "离线 Mock").click();
  await release();
  await expect(page).toHaveURL(/#google-mock$/);
  await button(page, "查收件箱 ICS 邀请").click();
  await button(page, "重置样例").click();
  await release();
  await expect(page.locator(".googleGrid")).toHaveCount(0);
  await input(page, "表格 ID").fill("not_for_real_1234");
  await button(page, "读取 A1:C20").click();
  await button(page, "真实 Google").click();
  await release();
  await expect(button(page, "断开并清除令牌")).toBeEnabled();
  await expect(page.locator(".googleGrid")).toHaveCount(0);
  await page.getByRole("checkbox", { name: /确认仅查询/ }).check();
  await button(page, "查收件箱 ICS 邀请").click();
  await button(page, "离线 Mock").click();
  await release();
  await expect(page.locator(".googleGrid")).toHaveCount(0);
  await expect(input(page, "表格 ID")).toHaveValue("abcdef012345");
  expect(
    await page.evaluate(() => (window as Window & { calls?: string[] }).calls),
  ).toEqual([
    "/api/google:status",
    "/api/google:login",
    "/api/mock-google:invites",
    "/api/mock-google:cells",
    "/api/google:status",
    "/api/google:invites",
  ]);
});
test("Google read-only panel: disconnected, blocked, mock preview, no local data", async ({
  page,
}) => {
  const calls: string[] = [];
  let state = "missing";
  await page.route("**/api/google", (route) => {
    const a = route.request().postDataJSON();
    calls.push(a.op);
    if (a.op === "probe") state = "unreachable";
    if (a.op === "disconnect") state = "ready";
    const list = [
      {
        service: "gmail",
        state,
        configured: state !== "missing",
        authorized: state === "connected",
        check: state === "unreachable" ? { MCP: false } : undefined,
      },
    ];
    return route.fulfill({
      json: {
        list,
        grid:
          a.op === "invites"
            ? { columns: ["示例主题"], rows: [["mock-invite-marker"]] }
            : undefined,
      },
    });
  });
  await button(page, "设置").click();
  await page.locator('[data-settings-tab-btn="connections"]').click();
  await button(page, "Google Workspace").click();
  await expect(button(page, "登录授权")).toBeDisabled();
  await button(page, "检查连接").click();
  await expect(page.locator(".googlePanel")).toContainText("MCP 不可达");
  state = "connected";
  await button(page, "已注册服务").click();
  await button(page, "Google Workspace").click();
  await expect(button(page, "查收件箱 ICS 邀请")).toBeDisabled();
  await page.getByRole("checkbox", { name: /确认仅查询/ }).check();
  await button(page, "查收件箱 ICS 邀请").click();
  await expect(page.locator(".googleGrid")).toContainText("mock-invite-marker");
  await button(page, "断开并清除令牌").click();
  await expect(page.locator(".googleGrid")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "mock-invite-marker",
  );
  expect(calls).toEqual(["status", "probe", "status", "invites", "disconnect"]);
});
if (process.env.GOOGLE_PUBLIC === "1")
  test("Google public metadata only: deployed Google panel", async ({
    page,
  }) => {
    test.setTimeout(75000);
    await button(page, "设置").click();
    await button(page, "MCP 服务").click();
    await button(page, "Google Workspace").click();
    await expect(page.locator(".googleService")).toHaveCount(4);
    await page.locator(".googleService").first().getByText("检查连接").click();
    await expect(page.locator(".googleCheck")).toBeVisible({ timeout: 58000 });
    console.log(
      "WSL anonymous probe",
      await page.locator(".googleCheck").innerText(),
    );
    await page.screenshot({ path: "test-results/google-desktop.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    await checkLayout(page);
    await page.screenshot({ path: "test-results/google-mobile.png" });
    await page.setViewportSize({ width: 320, height: 720 });
    await checkLayout(page);
  });
test.afterEach(async ({ page }) => {
  // Release only this isolated Playwright browser's stdio servers.
  if (!page.isClosed())
    await page.evaluate(async () => {
      const workspace = localStorage.getItem("unapp.mcp.browser.1");
      if (!workspace) return;
      async function post(action: object) {
        const res = await fetch("/api/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Personal-Agent": "1",
          },
          body: JSON.stringify({ workspace, action }),
        });
        return res.json();
      }
      for (const link of (await post({ op: "status" })).value ?? [])
        if (link.connected) await post({ op: "disconnect", id: link.id });
    });
});

async function meetingScenario(page: Page, prefix: string) {
  await button(page, "授权示例服务并继续").click();
  await button(page, /产品评审会/).click();
  await button(page, "检查日历").click();
  await expect(page.locator(".clash")).toContainText("团队周会");
  await button(page, /设计开放日/).click();
  await button(page, "检查日历").click();
  await expect(page.locator(".clear")).toHaveText("所选时段无冲突");
  await button(page, "比较路线").click();
  await button(page, /地铁/).click();
  await page.getByLabel("提前（分）").fill("15");
  await expect(button(page, /地铁/)).toContainText("13:17");
  await checkLayout(page);
  await page.screenshot({ path: "test-results/" + prefix + "-routes.png" });
  await page.reload();
  await expect(button(page, /地铁/)).toHaveAttribute("aria-pressed", "true");
  await button(page, "预览加入示例日历").click();
  await expect(page.getByRole("dialog")).toContainText("13:17");
  await button(page, "取消").click();
  await button(page, "预览加入示例日历").click();
  await button(page, "确认加入").waitFor();
  await page.screenshot({ path: "test-results/" + prefix + "-preview.png" });
  await button(page, "确认加入").click();
  await expect(heading(page, "已加入示例日历")).toBeVisible();
  await page.reload();
  await expect(page.locator(".receipt")).toContainText("设计开放日");
  await page.screenshot({ path: "test-results/" + prefix + "-saved.png" });
}
test("MCP GUI: permission denial, revocation, confirmation, restore without inference", async ({
  page,
}) => {
  const model: string[] = [];
  page.on("request", (r) => {
    if (/api\/(intent|status)/.test(r.url())) model.push(r.url());
  });
  await button(page, "设置").click();
  await button(page, "示例与服务").click();
  await button(page, "规划参会").click();
  await button(page, "读取邀请").click();
  await expect(page.locator(".flowFeedback")).toContainText("权限不足");
  await meetingScenario(page, "desktop");
  await button(page, "服务").click();
  await page
    .locator(".linkRow")
    .filter({ hasText: "邀请邮件" })
    .getByText("撤销授权")
    .click();
  await expect(page.locator(".linkRow").first()).toContainText("未授权");
  await page.screenshot({ path: "test-results/services.png" });
  await button(page, "关闭").click();
  await button(page, "设置").click();
  await button(page, "示例与服务").click();
  await button(page, "规划参会").first().click();
  await button(page, "读取邀请").click();
  await expect(page.locator(".flowFeedback")).toContainText("权限不足");
  await button(page, "新任务").click();
  await button(page, "示例与服务").click();
  await page.locator(".manualFlow summary").click();
  await page.getByRole("checkbox", { name: "文件表格" }).check();
  await page.getByRole("checkbox", { name: "出行方案" }).check();
  await button(page, "创建组合任务").click();
  await expect(page.locator(".flow section")).toHaveCount(2);
  await expect(page.locator(".flowTrail")).toContainText("出行方案");
  expect(model).toEqual([]);
});
test("MCP mobile: dynamic plan, table, sandbox and switching", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await say(page, "从邮件邀请规划参会，查冲突、比较路线并加入日历", true);
  await meetingScenario(page, "mobile");
  await say(page, "查看预算表格", true);
  await button(page, "授权示例服务并继续").click();
  await expect(page.frameLocator("iframe").getByText(/预算合计/)).toBeVisible();
  await expect(page.locator("iframe")).toHaveAttribute("sandbox", "");
  await page.getByPlaceholder("筛选表格").fill("小周");
  await expect(page.locator("tr")).toHaveCount(3);
  await page.screenshot({ path: "test-results/table.png" });
  await page.setViewportSize({ width: 320, height: 800 });
  await checkLayout(page);
  await button(page, "打开侧栏").click();
  await page
    .getByRole("dialog")
    .getByText(/从邮件邀请/)
    .click();
  await expect(page.locator(".receipt")).toContainText("设计开放日");
});
if (process.env.REAL_CODEX === "1")
  test("MCP live plan", async ({ page }) => {
    test.setTimeout(105000);
    await chooseCodex(page);
    const response = page.waitForResponse(
      (r) => r.url().endsWith("/api/intent"),
      { timeout: 70000 },
    );
    await say(
      page,
      "从邮件选一封会议邀请，检查日历冲突，比较出发路线，最后让我确认加入示例日历。",
      true,
    );
    const answer = await (await response).json();
    console.log("Sample Codex plan:", answer);
    expect(answer.intent.action).toEqual("compose");
    await meetingScenario(page, "codex");
  });
if (process.env.REAL_ROAD === "1")
  test("MCP OSRM public landmarks", async ({ page }) => {
    await say(page, "比较出发路线", true);
    await button(page, "真实驾车路线").click();
    const row = page.locator(".linkRow").filter({ hasText: "OSRM" });
    await row.getByText("连接", { exact: true }).click();
    await row.getByText("授权读取").click();
    await expect(row).toContainText("只读");
    await button(page, "关闭").click();
    await button(page, "真实驾车路线").click();
    await expect(button(page, /驾车 1/)).toContainText("公里", {
      timeout: 12000,
    });
    await page.screenshot({ path: "test-results/road.png" });
  });

async function chooseCodex(page: Page) {
  await button(page, "切换模型：本地演示").click();
  const option = button(page, /^Codex/);
  await expect(option).toContainText("WSL · 本机 Codex 配置", {
    timeout: 12000,
  });
  await expect(page.getByRole("dialog")).toContainText("可能按调用量计费");
  if (process.env.REAL_CODEX)
    await page.screenshot({ path: "test-results/model.png" });
  await option.click();
  await expect(button(page, "切换模型：Codex")).toBeVisible();
}

const liveMode = process.env.REAL_CODEX === "1";
test(
  (liveMode ? "Live Codex" : "Offline fixtures") +
    ": schedule, contextual edit, confirm, and checklist",
  async ({ page }) => {
    test.setTimeout(235000);
    if (!liveMode) {
      await page.route("**/api/status", (route) =>
        route.fulfill({
          json: {
            codex: { available: true, detail: "WSL · 本机 Codex 配置（测试）" },
          },
        }),
      );
      let turn = 0;
      await page.route("**/api/intent", (route) => {
        const c = route.request().postDataJSON();
        const date = c.plans.find(
          (p: { title: string }) => p.title === "团队周会",
        ).original.date;
        const answers = [
          { action: "move", plan: 2, date, start: "16:00", minutes: 45 },
          { action: "move", plan: 2, date, start: "16:15", minutes: 30 },
          { action: "done", list: 1, item: 2 },
        ];
        if (turn === 1)
          expect(c.plans[c.activePlan - 1].draft).toMatchObject({
            start: "16:00",
            end: "16:45",
          });
        if (turn === 2)
          expect(c.lists[c.activeList - 1].items[1].done).toBe(false);
        return route.fulfill({ json: { intent: answers[turn++] } });
      });
    }
    await chooseCodex(page);
    async function live(text: string, fresh = false) {
      const response = page.waitForResponse(
        (r) => r.url().endsWith("/api/intent"),
        { timeout: 70000 },
      );
      await say(page, text, fresh);
      const res = await response;
      const answer = await res.json();
      if (liveMode)
        console.log("WSL Codex (sample data):", JSON.stringify(answer));
      expect(res.request().postDataJSON().provider).toBe("codex");
      expect(answer.intent).toBeTruthy();
      await expect(button(page, "停止生成")).toHaveCount(0);
    }
    await live(
      "项目评审会放到明天下午四点整吧，给大家留出四十五分钟就好。",
      true,
    );
    await expect(input(page, "开始")).toHaveValue("16:00");
    await expect(input(page, "结束")).toHaveValue("16:45");
    await live("刚才那个方案，开场再往后挪一刻钟，散会的时间保持不变。");
    await expect(input(page, "开始")).toHaveValue("16:15");
    await expect(input(page, "结束")).toHaveValue("16:45");
    await expect(
      page.getByText("待确认", { exact: true }).first(),
    ).toBeVisible();
    const stored = () =>
      page.evaluate(() =>
        JSON.parse(
          localStorage.getItem("personal-agent.workspace.1")!,
        ).events.find((e: { title: string }) => e.title === "项目评审会"),
      );
    expect((await stored()).start).toBe("14:00");
    if (liveMode) await page.screenshot({ path: "test-results/draft.png" });
    await button(page, "确认改期").click();
    await page.reload();
    await expect(heading(page, "已更新本地日程")).toBeVisible();
    await expect(button(page, "切换模型：Codex")).toBeVisible();
    expect((await stored()).start).toBe("16:15");
    await button(page, "今日待办").click();
    const check = page.getByRole("checkbox", { name: "回复客户邮件" });
    await expect(check).not.toBeChecked();
    await live("客户的邮件我刚刚已经回过了，把对应的那一项勾掉吧。");
    await expect(page.getByRole("dialog")).toContainText(
      "完成「回复客户邮件」",
    );
    if (liveMode)
      await page.screenshot({ path: "test-results/list-review.png" });
    await expect(page.locator("input[type=checkbox]").nth(1)).not.toBeChecked();
    await button(page, "确认改动").click();
    await expect(check).toBeChecked();
    await page.reload();
    await expect(check).toBeChecked();
    await page.setViewportSize({ width: 320, height: 780 });
    await checkLayout(page);
    if (liveMode) await page.screenshot({ path: "test-results/mobile.png" });
  },
);

if (process.env.CHECK_UNAVAILABLE === "1") {
  test("Local authentication unavailable: real client status and existing selection", async ({
    page,
  }) => {
    test.setTimeout(60000);
    await button(page, "切换模型：本地演示").click();
    await expect(button(page, /^Codex/)).toContainText(/配置异常|未找到|超时/, {
      timeout: 12000,
    });
    await expect(button(page, /^Codex/)).toBeDisabled();
    await page.screenshot({ path: "test-results/win-login.png" });
    await page.evaluate(() =>
      localStorage.setItem("personal-agent.model.2", "codex"),
    );
    await page.reload();
    await say(page, "提前半小时");
    await expect(page.getByRole("status")).toContainText("检查未通过", {
      timeout: 12000,
    });
    await expect(input(page, "任务指令")).toHaveValue("提前半小时");
    await expect(input(page, "开始")).toHaveValue("16:00");
    await expect(button(page, "切换模型：Codex")).toBeVisible();
    await page.screenshot({ path: "test-results/win-rejected.png" });
  });
}

test("An older mode preference does not opt in to provider charges or reset the workspace", async ({
  page,
}) => {
  await input(page, "任务指令").fill("先保留这份草稿");
  await page.evaluate(() =>
    localStorage.setItem("personal-agent.model.1", "codex"),
  );
  await page.reload();
  await expect(button(page, "切换模型：本地演示")).toBeVisible();
  await expect(input(page, "任务指令")).toHaveValue("先保留这份草稿");
});

test("Codex error and cancellation never fall back to demo or apply stale changes", async ({
  page,
}) => {
  await page.route("**/api/status", (route) =>
    route.fulfill({
      json: {
        codex: { available: true, detail: "WSL · 本机 Codex 配置（测试）" },
      },
    }),
  );
  await chooseCodex(page);
  await page.route(
    "**/api/intent",
    (route) => route.fulfill({ json: { error: "timeout" } }),
    {
      times: 1,
    },
  );
  await say(page, "提前半小时");
  await expect(page.getByRole("status")).toContainText("超时");
  await expect(input(page, "开始")).toHaveValue("16:00");
  await expect(input(page, "任务指令")).toHaveValue("提前半小时");
  await page.route(
    "**/api/intent",
    (route) => route.fulfill({ json: { intent: { action: "confirm" } } }),
    { times: 1 },
  );
  await say(page, "确认");
  await expect(page.getByRole("status")).toContainText("有效指令");
  await expect(button(page, "确认改期")).toBeVisible();
  await page.route("**/api/intent", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 750));
    await route.fulfill({ json: { intent: { action: "option", option: 2 } } });
  });
  let sent = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/intent")) sent++;
  });
  await say(page, "选择第二个");
  await button(page, "停止生成").click();
  await expect(button(page, "发送指令")).toBeVisible();
  await input(page, "开始").fill("16:15");
  await page.unrouteAll({ behavior: "wait" });
  expect(sent).toBe(1);
  await expect(input(page, "开始")).toHaveValue("16:15");
  await expect(input(page, "任务指令")).toHaveValue("选择第二个");
  await page.route("**/api/status", (route) =>
    route.fulfill({
      json: {
        codex: { available: false, detail: "WSL 配置异常，已暂停调用。" },
      },
    }),
  );
  await button(page, "切换模型：Codex").click();
  await expect(button(page, /^Codex/)).toContainText("配置异常");
  await expect(button(page, /^Codex/)).toBeDisabled();
  await button(page, /^本地演示/).click();
  await expect(button(page, "切换模型：本地演示")).toBeVisible();
});

test("Manual edits, Agent runs, task drafts, confirm and cancel survive reload", async ({
  page,
}) => {
  await checkLayout(page);
  await expect(page.getByText(/有时间冲突/)).toBeVisible();
  await button(page, /今天 17:00/).click();
  await expect(input(page, "开始")).toHaveValue("17:00");
  await say(page, "提前半小时");
  await expect(input(page, "开始")).toHaveValue("16:30");
  await input(page, "开始").fill("15:30");
  await expect(button(page, "确认改期")).toBeDisabled();
  await input(page, "开始").fill("16:15");
  await input(page, "结束").fill("17:00");
  await input(page, "任务指令").fill("再推迟半小时");
  await button(page, "今日待办").click();
  await input(page, "添加待办").fill("未提交的待办");
  await input(page, "任务指令").fill("待办草稿");
  await page.getByRole("checkbox", { name: "回复客户邮件" }).check();
  await page.reload();
  await expect(input(page, "添加待办")).toHaveValue("未提交的待办");
  await expect(
    page.getByRole("checkbox", { name: "回复客户邮件" }),
  ).toBeChecked();
  await button(page, /项目评审会 待确认/).click();
  await expect(input(page, "开始")).toHaveValue("16:15");
  await expect(input(page, "结束")).toHaveValue("17:00");
  await expect(input(page, "任务指令")).toHaveValue("再推迟半小时");
  await button(page, "发送指令").click();
  await expect(input(page, "开始")).toHaveValue("16:45");
  await expect(input(page, "结束")).toHaveValue("17:30");
  await button(page, "确认改期").click();
  await page.reload();
  await expect(heading(page, "已更新本地日程")).toBeVisible();
  await expect(button(page, /项目评审会 16:45/)).toHaveCount(1);
  await expect(button(page, /项目评审会 14:00/)).toHaveCount(0);
  await say(page, "改到明天上午九点");
  await expect(input(page, "开始")).toHaveValue("09:00");
  await button(page, "取消").click();
  await expect(heading(page, "已保留原定时间")).toBeVisible();
  await expect(button(page, /项目评审会 16:45/)).toBeVisible();
  await button(page, "今日待办").click();
  await expect(input(page, "任务指令")).toHaveValue("待办草稿");
});

test("Goals create lists and events; UI edits feed the next Agent turn", async ({
  page,
}) => {
  await say(page, "新建旅行清单：订机票、收拾行李", true);
  await expect(heading(page, "旅行清单")).toBeVisible();
  await input(page, "添加待办").fill("买车票");
  await button(page, "添加").click();
  await button(page, "编辑待办").last().click();
  await input(page, "待办名称").fill("换外币");
  await page.reload();
  await expect(input(page, "待办名称")).toHaveValue("换外币");
  await button(page, "保存修改").click();
  await say(page, "完成换外币");
  await expect(page.getByRole("checkbox", { name: "换外币" })).toBeChecked();
  await button(page, "已完成").click();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await button(page, "全部").click();
  await button(page, "删除待办").first().click();
  await button(page, "确认删除").click();
  await expect(page.getByRole("checkbox")).toHaveCount(2);
  await say(page, "明天上午十点半安排牙医复诊", true);
  await expect(heading(page, "牙医复诊")).toBeVisible();
  await expect(input(page, "开始")).toHaveValue("11:00");
  await say(page, "确认");
  await expect(heading(page, "已更新本地日程")).toBeVisible();
  await say(page, "把项目评审会改到下午三点", true);
  await expect(page.getByText(/有时间冲突/)).toBeVisible();
  await expect(button(page, /项目评审会 14:00/)).toBeVisible();
  await say(page, "今天会下雨吗", true);
  await expect(page.getByRole("status")).toContainText("想调整哪项日程");
  await page.locator(".homeBack").click();
  await expect(input(page, "开始")).toHaveValue("16:00");
});

test("Mobile drawer, goal creation, day preview and compact widths", async ({
  page,
}) => {
  for (const width of [320, 375, 390, 430, 768, 820, 1024, 1040, 1180, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await checkLayout(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, "查看日程").first().click();
  await expect(page.getByRole("dialog")).toContainText("客户沟通");
  await button(page, "下一周").click();
  await expect(page.getByRole("dialog").getByText("暂无日程")).toBeVisible();
  await button(page, "今天").click();
  await button(page, "关闭").click();
  await button(page, "打开侧栏").click();
  await button(page, "今日待办").click();
  await expect(heading(page, "今日待办")).toBeVisible();
  await checkLayout(page);
  await say(page, "新增待办：取快递", true);
  await expect(page.getByRole("checkbox", { name: "取快递" })).toBeVisible();
  await say(page, "打开日程重排", true);
  await expect(page.getByText(/有时间冲突/)).toBeVisible();
  await button(page, "确认改期").click();
  await page.reload();
  await expect(heading(page, "已更新本地日程")).toBeVisible();
});

test("Studio offline: CRUD, money, periods, chart filters, budget, migrations, undo and persistence", async ({
  page,
}) => {
  test.setTimeout(70000);
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/intent")) calls.push(r.url());
  });
  await say(page, prompts[0], true);
  await expect(heading(page, "家庭收支")).toBeVisible();
  async function add(
    category: string,
    amount: string,
    memo: string,
    type = "支出",
  ) {
    await button(page, "新增记录").click();
    await input(page, "日期").fill("2026-12-08");
    await input(page, "类型").selectOption(type);
    await input(page, "分类").selectOption(category);
    await input(page, "金额").fill(amount);
    await input(page, "备注").fill(memo);
    await button(page, "保存").click();
    await expect(page.locator(".stRecords")).toContainText(memo);
  }
  await add("工资", "8800", "月薪", "收入");
  await add("餐饮", "68.15", "午餐");
  await add("交通", "12.05", "地铁");
  await add("居家", "200", "临时项");
  await button(page, "删除记录").first().click();
  await button(page, "确认删除").click();
  const metrics = page.locator(".stMetrics");
  await expect(metrics).toContainText("8,719.80");
  await button(page, "编辑记录").first().click();
  await input(page, "金额").fill("30.95");
  await button(page, "保存").click();
  await expect(metrics).toContainText("99.10");
  await expect(metrics).toContainText("8,700.90");
  await button(page, "设置月度预算").click();
  await input(page, "预警上限").fill("75");
  await button(page, "保存").click();
  await expect(page.getByRole("alert")).toContainText("24.10");
  await page.locator(".stBar").filter({ hasText: "餐饮" }).click();
  await expect(metrics).toContainText("-¥68.15");
  await expect(page.locator(".stRow")).toHaveCount(1);
  await expect(page.locator(".stBar")).toHaveCount(1);
  await input(page, "筛选分类").selectOption("交通");
  await expect(page.locator(".stBar")).toContainText("30.95");
  await expect(page.getByRole("alert")).toContainText("24.10");
  await button(page, "清空筛选").click();
  await button(page, "上个月").click();
  await expect(page.locator(".stRow")).toHaveCount(0);
  await expect(page.locator(".stBar")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await button(page, "全部月份").click();
  await expect(page.locator(".stRow")).toHaveCount(3);
  await expect(page.locator(".stLimit")).toHaveCount(0);
  await input(page, "统计月份").fill("2026-11");
  await button(page, "下个月").click();
  await expect(page.locator(".stRow")).toHaveCount(3);
  await page.screenshot({ path: "test-results/demo-money.png" });
  await say(page, "添加字段：成员");
  await expect(page.locator(".stRecords")).toContainText("成员");
  await button(page, "编辑记录").first().click();
  await input(page, "成员").fill("小夏");
  await button(page, "保存").click();
  await button(page, "撤销上次调整").click();
  await button(page, "确认撤销").click();
  await expect(page.getByRole("alert").last()).toContainText("不能撤销");
  await button(page, "取消").click();
  await say(page, "改成卡片");
  await expect(page.locator(".stCards")).toBeVisible();
  await button(page, "撤销上次调整").click();
  await button(page, "确认撤销").click();
  await expect(page.locator(".stTable")).toBeVisible();
  await say(page, "添加字段：成员");
  await expect(page.locator(".response")).toContainText("无效");
  await expect(input(page, "任务指令")).toHaveValue("添加字段：成员");
  await input(page, "任务指令").fill("");
  await input(page, "筛选分类").selectOption("交通");
  await say(page, prompts[1], true);
  await expect(heading(page, "阅读进度")).toBeVisible();
  await button(page, "新增记录").click();
  await input(page, "书名").fill("边城");
  await input(page, "作者").fill("沈从文");
  await input(page, "已读页数").fill("201");
  await input(page, "总页数").fill("200");
  await button(page, "保存").click();
  await expect(page.getByRole("alert")).toContainText("不能超过");
  await input(page, "已读页数").fill("85");
  await button(page, "保存").click();
  await expect(page.locator(".stCards")).toContainText("42.5%");
  await page.reload();
  await expect(page.locator(".stCards")).toContainText("边城");
  await page.setViewportSize({ width: 390, height: 844 });
  await checkLayout(page);
  await page.screenshot({ path: "test-results/demo-books-mobile.png" });
  await button(page, "打开侧栏").click();
  await button(page, "家庭收支").click();
  await page.reload();
  await expect(page.locator(".stRecords")).toContainText("小夏");
  await expect(page.locator(".stRow")).toHaveCount(1);
  await expect(page.getByRole("alert")).toContainText("24.10");
  await button(page, "清空筛选").click();
  for (const width of [320, 390, 768, 1040, 1160, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await checkLayout(page);
    await expect(page.locator(".stRow")).toHaveCount(3);
    if (width === 390)
      await page.screenshot({ path: "test-results/demo-money-mobile.png" });
    await button(page, "新增记录").click();
    await checkLayout(page);
    await button(page, "取消").click();
  }
  expect(calls).toEqual([]);
});

test("Studio rejected and interrupted design responses preserve existing rows", async ({
  page,
}) => {
  await say(page, prompts[1], true);
  await button(page, "新增记录").click();
  await input(page, "书名").fill("本地私有样例");
  await input(page, "已读页数").fill("20");
  await input(page, "总页数").fill("60");
  await button(page, "保存").click();
  await page.route("**/api/status", (r) =>
    r.fulfill({
      json: { codex: { available: true, detail: "WSL · 本机 Codex 配置" } },
    }),
  );
  await chooseCodex(page);
  let step = 0;
  await page.route("**/api/intent", async (r) => {
    const body = r.request().postDataJSON();
    expect(body.app.title).toBe("阅读进度");
    expect(JSON.stringify(body)).not.toContain("本地私有样例");
    if (++step === 1)
      return r.fulfill({
        json: {
          intent: { action: "design", spec: { ...body.app, script: "bad" } },
        },
      });
    if (step === 2) return r.fulfill({ json: { error: "failed" } });
    if (step === 3)
      return r.fulfill({
        json: {
          intent: {
            action: "design",
            spec: { ...body.app, fields: body.app.fields.slice(0, -1) },
          },
        },
      });
    return r.fulfill({
      json: {
        intent: { action: "patch",ops:[{op:"layout",value:"table"}] },
      },
    });
  });
  for (const msg of ["有效指令", "调用失败", "有效指令"]) {
    await say(page, "请把现有阅读界面重新排成适合打印的表格样式");
    await expect(page.locator(".response")).toContainText(msg);
    await expect(page.locator(".stCards")).toContainText("本地私有样例");
    await expect(input(page, "任务指令")).toHaveValue("请把现有阅读界面重新排成适合打印的表格样式");
  }
  await say(page, "请把现有阅读界面重新排成适合打印的表格样式");
  await expect(page.locator(".stTable")).toContainText("本地私有样例");
});

import type { Spec } from "../src/studio.ts";
import { prompts } from "../src/demoDesign.ts";
if (liveMode)
  for (const kind of ["money", "books"]) {
    test("Studio live " + kind, async ({ page }) => {
      test.setTimeout(165000);
      await chooseCodex(page);
      let calls = 0;
      page.on("request", (req) => {
        if (req.url().endsWith("/api/intent")) calls++;
      });
      async function design(text: string, fresh = false): Promise<Spec> {
        const response = page.waitForResponse(
          (r) => r.url().endsWith("/api/intent"),
          {
            timeout: 70000,
          },
        );
        await say(page, text, fresh);
        const answer = await (await response).json();
        console.log(text, JSON.stringify(answer));
        expect(answer.intent?.action).toBe("design");
        await expect(button(page, "停止生成")).toHaveCount(0);
        await expect(heading(page, answer.intent.spec.title)).toBeVisible();
        return answer.intent.spec;
      }
      const money = kind === "money";
      const s = await design(
        money
          ? prompts[0]
          : "我想追踪自己的阅读进度。做成图书卡片墙，要有书名、作者、状态、已读页数与总页数的进度条，统计各状态的书本数，能筛选。",
        true,
      );
      if (money) {
        expect(s.month && s.limit && s.chart).toBeTruthy();
        expect(s.filters.length).toBeGreaterThan(0);
      } else {
        expect(s.layout).toBe("cards");
        expect(s.progress).toBeTruthy();
      }
      const target = s.metrics.find((m) => m.id === s.limit?.metric);
      for (let i = 0; i < 3; i++) {
        await button(page, "新增记录").click();
        for (const f of s.fields) {
          const el = page.locator(".stForm [name=" + f.id + "]");
          if (f.type === "choice") {
            if (f.id === target?.where)
              await el.selectOption(
                i === 2
                  ? f.options.find((x) => x !== target.equals)!
                  : target.equals!,
              );
            else {
              const preferred = money
                ? ["餐饮", "交通", "工资"][i]
                : ["想读", "在读", "已读完"][i];
              await el.selectOption(
                f.options.find((x) => x.includes(preferred)) ??
                  f.options[i % f.options.length],
              );
            }
          } else if (f.type === "text")
            await el.fill(
              money
                ? /人|成员/.test(f.label)
                  ? "小夏"
                  : f.label.includes("备注")
                    ? ""
                    : ["午餐", "地铁", "工资"][i]
                : f.label.includes("作者")
                  ? ["沈从文", "老舍", "鲁迅"][i]
                  : ["边城", "茶馆", "呐喊"][i],
            );
          else if (f.type !== "date")
            await el.fill(
              money
                ? ["68.15", "12.05", "8800"][i]
                : f.id === s.progress?.total
                  ? "200"
                  : String([0, 100, 200][i]),
            );
        }
        await button(page, "保存").click();
        await expect(page.locator(".stRow")).toHaveCount(i + 1);
      }
      if (money) {
        await button(page, "设置" + s.limit!.label).click();
        await input(page, "预警上限").fill("60");
        await button(page, "保存").click();
        await expect(page.locator(".stLimit")).toContainText("超出");
        await expect(page.locator(".stLimit")).toContainText("20.20");
      } else await expect(page.locator(".stRecords")).toContainText("50%");
      await checkLayout(page);
      await page.screenshot({ path: "test-results/live-" + kind + ".png" });
      expect(calls).toBe(1);
      const name = money ? "经手人" : "阅读地点";
      const revised = await design(
        "沿用所有已有配置，表单末尾增加一个名为「" +
          name +
          "」的可选文本字段。" +
          (money ? "" : "把布局切换为表格。"),
      );
      expect(revised.fields.some((f) => f.label === name)).toBe(true);
      if (!money) expect(revised.layout).toBe("table");
      await page.reload();
      await expect(page.locator(".stRow")).toHaveCount(3);
      await expect(page.locator(".stRecords")).toContainText(
        money ? "68.15" : "边城",
      );
      await expect(page.locator(".stRecords")).toContainText(name);
      await page.setViewportSize({ width: 390, height: 844 });
      await checkLayout(page);
      await page.screenshot({
        path: "test-results/live-" + kind + "-mobile.png",
      });
      expect(calls).toBe(2);
    });
  }
