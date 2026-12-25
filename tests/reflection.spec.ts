import { test, expect, type Page } from "@playwright/test";
test.use({
  baseURL: "http://127.0.0.1:4217",
  locale: "zh-CN",
  viewport: { width: 1440, height: 1060 },
});
const b = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const open = async (p: Page) => {
  await b(p, "Settings").click();
  await p.locator('[data-settings-tab-btn="personalization"]').click();
  await b(p, "Personal intelligence").click();
  await b(p, "Personal").click();
  await b(p, "Soul").click();
};
async function enable(p: Page) {
  await p.goto("/");
  await b(p, "Settings").click();
  await b(p, "Model settings").click();
  await p.getByRole("button", { name: /^Codex/ }).click({ timeout: 12000 });
  await open(p);
  await b(p, "Set up reflection").click();
  await expect(p.getByText(/Each check with new evidence/)).toBeVisible();
  await b(p, "Agree and enable").click();
}
async function tell(p: Page, s: string) {
  await p.getByLabel("Soul feedback").fill(s);
  await b(p, "Give feedback").click();
  await expect(p.getByText("Queued for reflection")).toBeVisible();
}
const note = "Please end new app titles with Journal.";
if (process.env.REAL_LANG === "1")
  test("Chinese interface and input with explicit English output", async ({
    page: p,
  }) => {
    test.setTimeout(90000);
    await p.goto("/");
    await p.locator(".language").selectOption("zh");
    await b(p, "设置").click();
    await b(p, "模型设置").click();
    await p.getByRole("button", { name: /^Codex/ }).click({ timeout: 12000 });
    await b(p, "新任务").click();
    await p
      .getByLabel("新目标")
      .fill(
        "请用英文做一个阅读时长记录小应用，标题、字段、统计均用英文。包含书名和分钟。",
      );
    const response = p.waitForResponse((r) => r.url().endsWith("/api/intent"), {
      timeout: 68000,
    });
    await b(p, "发送指令").last().click();
    const r = await response;
    expect(r.request().postDataJSON().lang).toBe("zh");
    const spec = (await r.json()).intent?.spec;
    expect(spec).toBeTruthy();
    const labels = [
      spec.title,
      ...spec.fields.map((f: { label: string }) => f.label),
      ...spec.metrics.map((m: { label: string }) => m.label),
    ];
    console.log(labels);
    for (const label of labels) expect(label).toMatch(/^[^\u4e00-\u9fff]+$/);
    await expect(p.locator(".studio h1")).toHaveText(spec.title);
    await p.screenshot({
      path: "evidence/reflect-output-override.png",
      animations: "disabled",
    });
  });
const reply = {
  changes: [
    {
      op: "add",
      facet: "titles",
      value: "End titles with Journal.",
      reason: "User wants a Journal suffix.",
      ref: 1,
    },
  ],
};
async function fake(p: Page) {
  await p.route("**/api/status", (r) =>
    r.fulfill({ json: { codex: { available: true, detail: "Fixture" } } }),
  );
  await enable(p);
}
test("new English default, switching, old state and bilingual local apps", async ({
  page: p,
}) => {
  await p.goto("/");
  await expect(p.locator("html")).toHaveAttribute("lang", "en-US");
  await expect(b(p, "New task")).toBeVisible();
  await b(p, "Settings").click();
  await p.getByRole("button", { name: /Restore sample|Reset sample/i }).click();
  await p.locator("button.danger").click();
  await p.getByLabel("Task instruction").fill("自定义 User Draft");
  await p.locator(".language").selectOption("zh");
  await expect(b(p, "新任务")).toBeVisible();
  await p.reload();
  await expect(p.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(p.getByLabel("任务指令")).toHaveValue("自定义 User Draft");
  await expect(p.locator(".board h1")).toContainText("Project review");
  await p.locator(".language").selectOption("en");
  await b(p, "New task").click();
  await p.getByLabel("New goal").fill("帮我做一个家庭收支管理工具");
  await b(p, "Send request").last().click();
  await expect(p.locator(".studio h1")).toHaveText("Home budget");
  await expect(p.getByLabel("Record order")).toBeVisible();
  await p.getByLabel("Task instruction").fill("Add field: Notes");
  await b(p, "Send request").click();
  await b(p, "Add record").click();
  await expect(p.getByLabel("Amount")).toBeVisible();
});
test("empty checks, paused collection, due catch-up on reload and no repeat", async ({
  page: p,
}) => {
  let count = 0;
  await p.route("**/api/reflect", async (r) => {
    count++;
    const data = r.request().postDataJSON();
    expect(Object.keys(data).sort()).toEqual(["current", "evidence", "lang"]);
    await r.fulfill({ json: reply });
  });
  await fake(p);
  await expect(b(p, "Reflect now")).toBeDisabled();
  await b(p, "Pause reflection").click();
  await p.getByLabel("Soul feedback").fill(note);
  await b(p, "Give feedback").click();
  await b(p, "Resume reflection").click();
  await expect(b(p, "Reflect now")).toBeDisabled();
  await tell(p, note);
  await p.evaluate(() => {
    const key = "personal-agent.workspace.1",
      s = JSON.parse(localStorage.getItem(key)!);
    s.personal.personal.evolution.reflection.due = Date.now() - 1000;
    localStorage.setItem(key, JSON.stringify(s));
  });
  await p.reload();
  await open(p);
  await expect(p.locator(".soulNow")).toContainText("Journal");
  await b(p, "Undo").first().click();
  await p.reload();
  await open(p);
  await expect(p.locator(".soulNow")).not.toContainText("Journal");
  await expect(b(p, "Reflect now")).toBeDisabled();
  expect(count).toBe(1);
});
for (const phase of ["reservation", "commit"] as const)
  test(`storage failure during ${phase} stops work without applying unpersisted changes`, async ({
    page: p,
  }) => {
    let calls = 0;
    await p.route("**/api/reflect", (r) => {
      calls++;
      return r.fulfill({ json: reply });
    });
    await fake(p);
    await tell(p, note);
    await p.evaluate((phase) => {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (phase === "commit" && key !== "personal-agent.workspace.1")
          return save.call(this, key, value);
        throw new DOMException("Full", "QuotaExceededError");
      };
    }, phase);
    await b(p, "Reflect now").click();
    await expect(p.locator(".reflection")).toContainText(
      "Reflection suspended",
    );
    await expect(b(p, "Reflect now")).toBeDisabled();
    await expect(p.locator(".soulNow")).not.toContainText("Journal");
    expect(calls).toBe(phase === "reservation" ? 0 : 1);
    if (phase === "commit") {
      await p.reload();
      await open(p);
      const until = await p.evaluate(
        () =>
          Number(localStorage.getItem("personal-agent.reflect.until.1")) -
          Date.now(),
      );
      expect(until).toBeGreaterThan(86_340_000);
      expect(calls).toBe(1);
    }
  });
const hour = 3600_000,
  day = 24 * hour;
async function timed(p: Page) {
  const time = Date.UTC(2026, 11, 16, 23);
  await p.clock.install({ time });
  await p.clock.pauseAt(time + 1000);
  const calls: number[] = [];
  await p.context().route("**/api/reflect", async (r) => {
    calls.push(await p.evaluate(() => Date.now()));
    await r.fulfill({ json: { changes: [] } });
  });
  await fake(p);
  await expect(p.locator(".reflection")).toContainText(
    "at most once every 24 hours",
  );
  await tell(p, note);
  return calls;
}
test("one minute, rolling 24h across reload and pause, no calls on an empty day", async ({
  page: p,
}) => {
  const calls = await timed(p);
  await p.clock.fastForward(59_999);
  expect(calls).toHaveLength(0);
  await p.clock.fastForward(1);
  await expect(p.locator(".reflection")).toContainText("No new evidence");
  expect(calls).toHaveLength(1);
  await tell(p, note);
  // Simulate an existing installation (no separate dispatch reservation yet).
  await p.evaluate(() => {
    const key = "personal-agent.workspace.1",
      s = JSON.parse(localStorage.getItem(key)!);
    const r = s.personal.personal.evolution.reflection;
    r.due = r.last.at + 6 * 3600_000;
    localStorage.setItem(key, JSON.stringify(s));
    localStorage.removeItem("personal-agent.reflect.until.1");
  });
  await p.clock.fastForward(6 * hour);
  await p.reload();
  await open(p);
  await p.clock.fastForward(2000);
  await b(p, "Pause reflection").click();
  await b(p, "Resume reflection").click();
  await p.clock.fastForward(18 * hour - 2001);
  expect(calls).toHaveLength(1);
  await p.clock.fastForward(1);
  await expect(p.locator(".reflection")).toContainText("No new evidence");
  expect(calls).toEqual([calls[0], calls[0] + day]);
  await p.clock.fastForward(day + 2000);
  await expect(b(p, "Reflect now")).toBeDisabled();
  expect(calls).toHaveLength(2);
});
test("manual reflection restarts the automatic window", async ({ page: p }) => {
  const calls = await timed(p);
  await p.clock.fastForward(60_000);
  await expect(p.locator(".reflection")).toContainText("No new evidence");
  await p.clock.fastForward(6 * hour);
  await tell(p, note);
  await b(p, "Reflect now").click();
  await expect(p.locator(".reflection")).toContainText("No new evidence");
  await tell(p, note);
  await p.clock.fastForward(day - 1);
  expect(calls).toEqual([calls[0], calls[0] + 6 * hour]);
  await p.clock.fastForward(1);
  await expect(p.locator(".reflection")).toContainText("No new evidence");
  expect(calls[2]).toBe(calls[1] + day);
});
test("invalid automatic attempt retains evidence but only manual retry opens after five minutes", async ({
  page: p,
}) => {
  const calls = await timed(p);
  let failures = 0;
  await p.route("**/api/reflect", async (r) => {
    failures++;
    await r.fulfill({ json: { changes: [{ ...reply.changes[0], ref: 99 }] } });
  });
  await p.clock.fastForward(60_000);
  await expect(p.locator(".reflection")).toContainText("Invalid result");
  await expect(b(p, "Reflect now")).toBeDisabled();
  await p.clock.fastForward(300_000);
  await expect(b(p, "Reflect now")).toBeEnabled();
  await p.clock.fastForward(day - 300_001);
  expect(failures).toBe(1);
  await p.unroute("**/api/reflect");
  await p.clock.fastForward(1);
  await expect(p.locator(".reflection")).toContainText("No new evidence");
  expect(calls).toHaveLength(1);
});
test("two due tabs and reload during an unfinished request share one reservation", async ({
  page: p,
}) => {
  const calls = await timed(p);
  const other = await p.context().newPage();
  await other.goto("/");
  await open(other);
  let release!: () => void,
    starts = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await p.context().route("**/api/reflect", async (r) => {
    starts++;
    await gate;
    await r.fulfill({ json: { changes: [] } }).catch(() => {});
  });
  await p.clock.fastForward(60_000);
  await expect.poll(() => starts).toBe(1);
  await Promise.all([p.reload(), other.reload()]);
  release();
  await open(p);
  await open(other);
  await p.clock.fastForward(day - 1);
  await expect(p.locator(".reflection")).toContainText("Pending: 1");
  expect(starts).toBe(1);
  await p.clock.fastForward(1);
  await expect.poll(() => starts).toBe(2);
  await expect
    .poll(() =>
      p.evaluate(
        () =>
          JSON.parse(localStorage.getItem("personal-agent.workspace.1")!)
            .personal.personal.evolution.reflection.queue.length,
      ),
    )
    .toBe(0);
  expect(starts).toBe(2);
  expect(calls).toHaveLength(0);
});
test("invalid model reply backs off; no invalid text in Soul", async ({
  page: p,
}) => {
  await p.route("**/api/reflect", (r) =>
    r.fulfill({ json: { changes: [{ ...reply.changes[0], ref: 99 }] } }),
  );
  await fake(p);
  await tell(p, note);
  await b(p, "Reflect now").click();
  await expect(p.locator(".reflection")).toContainText("Invalid result");
  await expect(b(p, "Reflect now")).toBeDisabled();
  await expect(p.locator(".soulNow")).not.toContainText("Journal");
});
test("single flight and late response discarded after forgetting", async ({
  page: p,
}) => {
  let count = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await p.route("**/api/reflect", async (r) => {
    count++;
    await gate;
    await r.fulfill({ json: reply }).catch(() => {});
  });
  await fake(p);
  await tell(p, note);
  await b(p, "Reflect now").click();
  await expect(b(p, "Reflect now")).toBeDisabled();
  await expect.poll(() => count).toBe(1);
  p.once("dialog", (d) => d.accept());
  await b(p, "Forget feedback").click();
  release();
  await expect(p.locator(".reflection")).toContainText("No new evidence");
  await p.reload();
  await open(p);
  await expect(p.locator(".soulNow")).not.toContainText("Journal");
  expect(count).toBe(1);
});
test("English mobile and built-in service surfaces", async ({ page: p }) => {
  await p.goto("/");
  for (const label of [
    "Plan attendance",
    "Directions",
    "Shopping",
    "Web search",
    "Personal intelligence",
  ]) {
    await b(p, "Settings").click();
    if (label !== "Personal intelligence")
      await b(p, "Examples & services").click();
    else await p.locator('[data-settings-tab-btn="personalization"]').click();
    await b(p, label).click();
    const texts = await p.locator(".board,.modal").allInnerTexts();
    expect(texts.join(" ")).not.toMatch(/[\u4e00-\u9fff]/);
  }
  await b(p, "Personal").click();
  await b(p, "Soul").click();
  for (const width of [390, 320]) {
    await p.setViewportSize({ width, height: 844 });
    expect(
      await p
        .locator("header,.modal,.board,main")
        .evaluateAll((els) =>
          els
            .filter((x) => x.scrollWidth > x.clientWidth + 1)
            .map((x) => x.className),
        ),
    ).toEqual([]);
  }
});
const shot = (p: Page, name: string) =>
  p.screenshot({
    path: "evidence/reflect-" + name + ".png",
    animations: "disabled",
  });
if (process.env.REAL_REFLECT === "1")
  test("real incremental reflection and correction", async ({ page: p }) => {
    test.setTimeout(360000);
    let calls = 0;
    p.on("request", (r) => {
      if (r.url().endsWith("/api/reflect")) calls++;
    });
    await enable(p);
    await tell(p, note);
    await shot(p, "pending");
    for (const [i, suffix] of ["Journal", "Ledger"].entries()) {
      const response = p.waitForResponse(
        (r) => r.url().endsWith("/api/reflect"),
        {
          timeout: 132000,
        },
      );
      if (i) {
        await tell(p, "Use Ledger instead as the ending of new app titles.");
        await b(p, "Reflect now").click();
      }
      const r = await response;
      console.log("Reflection", r.request().postDataJSON(), await r.text());
      await expect(p.locator(".soulNow")).toContainText(suffix);
      await shot(p, "change-" + i);
      await b(p, "Close").click();
      await b(p, "New task").click();
      await p
        .getByLabel("New goal")
        .fill(
          i
            ? "Create a simple mini app to track workouts with date and duration."
            : "Create a simple mini app to track reading minutes with date and duration.",
        );
      const next = p.waitForResponse((r) => r.url().endsWith("/api/intent"), {
        timeout: 70000,
      });
      await b(p, "Send request").last().click();
      const reply = await next,
        body = reply.request().postDataJSON();
      expect(body.lang).toBe("en");
      expect(body.personal.soul.principles).toContain(suffix);
      expect(
        body.plans.length +
          body.lists.length +
          body.personal.preferences.length,
      ).toBe(0);
      expect(body.text).not.toContain(suffix);
      console.log(body.personal, (await reply.json()).intent?.spec?.title);
      await expect(p.locator(".studio h1")).toContainText(suffix);
      await shot(p, "task-" + i);
      await open(p);
    }
    await b(p, "Undo").first().click();
    await expect(p.locator(".soulNow")).toContainText("Journal");
    await expect(p.locator(".soulNow")).not.toContainText("Ledger");
    await shot(p, "undo");
    expect(calls).toBe(2);
  });
