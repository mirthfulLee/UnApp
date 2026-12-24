import { test, expect, type Page, type Route } from "@playwright/test";
import { bind } from "../src/blueprints.ts";
const baseURL = process.env.P1_ORIGIN || "http://127.0.0.1:4217";
test.use({ baseURL, viewport: { width: 1420, height: 960 } });
const prompt =
  "Create a tiny tracker app titled Orbit Log with exactly two fields, object name (text) and passes (integer). Show total passes. Use a table.";
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const send = async (p: Page, text: string) => {
  await p.locator("[data-pa]").fill(text);
  await p.locator(".composer .send").click();
};
const saved = (p: Page) =>
  p.evaluate(() =>
    JSON.parse(localStorage.getItem("personal-agent.workspace.1")!),
  );
async function setup(p: Page, live = false) {
  const gates: Route[] = [];
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/*", (r) => {
    const url = new URL(r.request().url());
    if (url.origin !== baseURL) return r.abort();
    if (!url.pathname.startsWith("/api/")) return r.continue();
    if (!["/api/intent", "/api/mcp"].includes(url.pathname)) return r.abort();
    gates.push(r);
    if (live && url.pathname === "/api/intent" && gates.length === 1)
      return r.continue();
  });
  await p.goto("/");
  await p.locator("[data-pa]").waitFor();
  await p.evaluate(() =>
    localStorage.setItem("personal-agent.model.2", "codex"),
  );
  await p.reload();
  await p.locator("[data-pa]").waitFor();
  return gates;
}
const design = {
  action: "design",
  spec: {
    ...bind({ subject: "reading" }),
    title: "Orbit Log",
    fields: [
      {
        id: "object",
        type: "text",
        label: "Object name",
        required: true,
        options: [],
      },
      {
        id: "passes",
        type: "integer",
        label: "Passes",
        required: true,
        options: [],
      },
    ],
    metrics: [
      {
        id: "total",
        op: "sum",
        label: "Total passes",
        field: "passes",
        where: null,
        equals: null,
        minus: null,
      },
    ],
    layout: "table",
    filters: [],
    chart: null,
    progress: null,
  },
};
async function timed(p: Page, live = false) {
  const gates = await setup(p, live);
  const response = p.waitForResponse((r) => r.url().endsWith("/api/intent"), {
    timeout: 72000,
  });
  await p.locator("[data-pa]").fill(prompt);
  await p.locator(".composer .send").evaluate((el) => {
    const start = performance.now();
    (el as HTMLElement).click();
    const clock = () => {
      for (const [name, selector] of [
        ["first", ".prepFields select:enabled"],
        ["complete", ".stTop .primary:enabled"],
      ]) {
        const node = document.querySelector(selector);
        if (
          node &&
          node.getBoundingClientRect().width &&
          !document.body.dataset[name]
        )
          document.body.dataset[name] = (performance.now() - start).toFixed(1);
      }
      if (!document.body.dataset.complete) requestAnimationFrame(clock);
    };
    clock();
  });
  await p.locator(".prepFields select").first().selectOption("cards");
  await p.locator(".prepFields input").first().fill("Synthetic Atlas");
  await p.locator(".prepFields input").last().fill("17");
  expect((await saved(p)).tasks).toHaveLength(0);
  expect(gates).toHaveLength(1);
  expect(gates[0].request().postData()).not.toContain("Synthetic Atlas");
  await p.screenshot({
    path: "evidence/p1-" + (live ? "live" : "slow") + "-first.png",
  });
  if (!live) await gates[0].fulfill({ json: { intent: design } });
  const res = await response;
  const intent = (await res.json()).intent;
  console.log("Usage", res.headers()["x-unapp-usage"], intent?.action);
  expect(intent?.action).toBe("design");
  await expect(p.locator(".studio.cards")).toBeVisible();
  await expect(p.locator(".stRow")).toHaveCount(0);
  await expect(p.locator(".earlyRecord")).toContainText("Synthetic Atlas");
  await p.waitForFunction(() => document.body.dataset.complete);
  const times = await p.evaluate(() => ({
    firstMs: Number(document.body.dataset.first),
    completeMs: Number(document.body.dataset.complete),
  }));
  console.log(JSON.stringify({ ...times, calls: gates.length }));
  expect(times.firstMs).toBeLessThan(times.completeMs);
  await button(p, "Review record").click();
  await expect(p.locator(".stForm input").first()).toHaveValue(
    "Synthetic Atlas",
  );
  await expect(p.locator(".stForm input").last()).toHaveValue("17");
  await button(p, "Save").click();
  await expect(p.locator(".stRow")).toContainText("Synthetic Atlas");
  await expect(p.locator(".earlyRecord")).toHaveCount(0);
  await p.screenshot({
    path: "evidence/p1-" + (live ? "live" : "slow") + "-done.png",
  });
  const id = (await saved(p)).active;
  await button(p, "New task").click();
  await send(p, prompt);
  await expect(p.locator(".stRow")).toContainText("Synthetic Atlas");
  expect((await saved(p)).active).toBe(id);
  expect(gates).toHaveLength(1);
}
test("early inputs merge once, repeat reopens", async ({ page }) =>
  timed(page));
if (process.env.REAL_P1 === "1")
  test("Real WSL Codex one synthetic design and repeat", async ({ page }) => {
    test.setTimeout(96000);
    await timed(page, true);
  });
test("cancel, reload, invalid segment and explicit retry keep user edits", async ({
  page: p,
}) => {
  const gates = await setup(p);
  await send(p, prompt);
  await p.locator(".prepFields input").first().fill("Kept");
  await button(p, "Stop generating").click();
  await gates[0].fulfill({ json: { intent: design } }).catch(() => {});
  await p.reload();
  await button(p, "Retry with draft").click();
  await expect(p.locator(".prepFields input").first()).toHaveValue("Kept");
  await expect.poll(() => gates.length).toBe(2);
  await gates[1].fulfill({
    json: {
      intent: {
        ...design,
        spec: {
          ...design.spec,
          chart: { metric: "bad", style: "bars", group: "object" },
        },
      },
    },
  });
  await expect(button(p, "Retry with draft")).toBeVisible();
  expect((await saved(p)).tasks).toHaveLength(0);
  await button(p, "Retry with draft").click();
  await expect.poll(() => gates.length).toBe(3);
  await gates[2].fulfill({
    json: { intent: { action: "design", spec: bind({ subject: "course" }) } },
  });
  await expect(p.locator(".earlyRecord")).toContainText("Unmatched");
  await expect(p.locator(".earlyRecord")).toContainText("Kept");
  expect((await saved(p)).tasks).toHaveLength(1);
  await p.reload();
  await expect(p.locator(".earlyRecord")).toContainText("Kept");
});
test("manual view and new row survive a concurrent model patch", async ({
  page: p,
}) => {
  const gates = await setup(p);
  await send(p, "Create a reading tracker");
  await p.locator(".studio").waitFor();
  await send(p, "Please use a fictional name for this tracker");
  await expect.poll(() => gates.length).toBe(1);
  await p.locator(".studio .habitBar select").first().selectOption("table");
  await button(p, "Add record").click();
  await p.locator(".stForm input").first().fill("Row kept");
  await p.locator('.stForm input[type="number"]').nth(0).fill("24");
  await p.locator('.stForm input[type="number"]').nth(1).fill("80");
  await button(p, "Save").click();
  await gates[0].fulfill({
    json: {
      intent: { action: "patch", ops: [{ op: "title", value: "New name" }] },
    },
  });
  await expect(p.locator(".studio.table h1")).toHaveText("New name");
  await expect(p.locator(".stRow")).toContainText("Row kept");
  expect(gates).toHaveLength(1);
});
test("changed lookup never shows a stale result or automatically resends", async ({
  page: p,
}) => {
  const gates = await setup(p);
  await send(p, "Mock search for Synthetic");
  await p.locator(".prepFields input").fill("Changed");
  await expect.poll(() => gates.length).toBe(1);
  expect(gates[0].request().url()).toContain("/api/mcp");
  await gates[0].fulfill({
    json: {
      value: {
        at: new Date().toISOString(),
        items: [
          { title: "OLD_REPLY", summary: "old", url: "https://example.org/" },
        ],
      },
    },
  });
  await expect(p.locator(".explore input").first()).toHaveValue("Changed");
  await expect(p.locator(".explore")).not.toContainText("OLD_REPLY");
  expect(JSON.stringify(await saved(p))).not.toContain("OLD_REPLY");
  expect(gates).toHaveLength(1);
});
test("Chinese mobile early controls and safe navigation", async ({
  page: p,
}) => {
  const gates = await setup(p);
  await p.locator(".language").selectOption("zh");
  await p
    .getByRole("button", { name: "新任务", exact: true })
    .first()
    .waitFor();
  await p.setViewportSize({ width: 390, height: 844 });
  await send(p, "新建一个观测应用，字段：对象（文本）和次数（整数），统计次数");
  await p.locator(".prepFields input").first().fill("模拟数据");
  await p.locator(".prepFields select").first().selectOption("cards");
  expect(
    await p.evaluate(() => document.body.scrollWidth <= innerWidth),
  ).toBeTruthy();
  await p.screenshot({ path: "evidence/p1-mobile-zh.png" });
  await p.locator("[data-pa]").fill("保留草稿");
  await gates[0].fulfill({ json: { intent: design } });
  await expect(p.locator(".preparation")).toHaveCount(0);
  await expect(p.locator("[data-pa]")).toHaveValue("保留草稿");
  const s = await saved(p);
  expect(s.active).toBe("");
  expect(s.tasks[0].earlyFields[0].value).toBe("模拟数据");
});
test("semantic hit requires both indexes, fresh data and a matching scope", async ({
  page: p,
}) => {
  const gates = await setup(p);
  await send(p, "Create a reading tracker");
  await p.locator(".studio").waitFor();
  const id = (await saved(p)).active;
  await button(p, "New task").click();
  await send(p, "Help me track my reading progress");
  await p.locator(".studio").waitFor();
  expect((await saved(p)).active).not.toBe(id);
  await expect
    .poll(() =>
      p.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem("personal-agent.ui-metrics.1") || "{}",
          ).semantic?.operations,
      ),
    )
    .toBe(1);
  expect(gates).toHaveLength(0);
  await button(p, "New task").click();
  await p.evaluate(() => localStorage.removeItem("personal-agent.templates.2"));
  await send(p, "Help me track my reading progress");
  await expect.poll(() => gates.length).toBe(1);
  await button(p, "Stop generating").click();
});

test("same in-flight request, permission change and PA scope", async ({
  page: p,
}) => {
  const gates = await setup(p);
  await send(p, prompt);
  await p.locator(".prepFields input").first().fill("Local only");
  await send(p, prompt);
  expect(gates).toHaveLength(1);
  expect(
    await p.evaluate(
      () =>
        JSON.parse(sessionStorage.getItem("personal-agent.outbox.1")!).length,
    ),
  ).toBe(1);
  const second = await p.evaluate(() => {
    const id = crypto.randomUUID();
    localStorage.setItem(
      "personal-agent.directory.1",
      JSON.stringify({
        profiles: [
          {
            id: "default",
            name: "Personal",
            role: "Personal assistant",
            grants: ["budget"],
          },
          { id, name: "Test", role: "Test role" },
        ],
        shared: {},
      }),
    );
    return id;
  });
  await gates[0].fulfill({ json: { intent: design } });
  await expect(button(p, "Retry with draft")).toBeVisible();
  expect((await saved(p)).tasks).toHaveLength(0);
  await p.evaluate(
    (id) => sessionStorage.setItem("personal-agent.selected.1", id),
    second,
  );
  await p.reload();
  await p.locator("[data-pa]").waitFor();
  await expect(p.locator(".preparation")).toHaveCount(0);
  expect(await p.locator("body").innerText()).not.toContain("Local only");
  expect(gates).toHaveLength(1);
});
test("valid service segment is rendered once, invalid links are rejected", async ({
  page: p,
}) => {
  const gates = await setup(p);
  for (const [n, url] of [
    "https://example.org/",
    "javascript:alert(1)",
  ].entries()) {
    if (n) await button(p, "New task").click();
    await send(p, "Mock search for Synthetic" + n);
    await p.locator(".prepFields input").first().waitFor();
    await expect.poll(() => gates.length).toBe(n + 1);
    await gates[n].fulfill({
      json: {
        value: {
          at: new Date().toISOString(),
          items: [{ title: "RESULT_" + n, summary: "fixture", url }],
        },
      },
    });
    await expect(p.locator(".explore")).toBeVisible();
    if (n) await expect(p.locator(".explore")).not.toContainText("RESULT_1");
    else await expect(p.locator(".explore")).toContainText("RESULT_0");
    expect(gates).toHaveLength(n + 1);
  }
});
test("an interrupted draft cannot be merged into the replacement task", async ({
  page: p,
}) => {
  const gates = await setup(p);
  await p.evaluate(() =>
    localStorage.setItem("personal-agent.send-mode.1", "interrupt"),
  );
  await p.reload();
  await send(p, prompt);
  await p.locator(".prepFields input").first().fill("First draft");
  await send(p, "Create a tracker app with Marker (text) and Count (integer).");
  await expect.poll(() => gates.length).toBe(2);
  await p.locator(".prepFields input").first().fill("Second draft");
  await gates[1].fulfill({ json: { intent: design } });
  await expect(p.locator(".earlyRecord")).toContainText("Second draft");
  await gates[0].fulfill({ json: { intent: design } }).catch(() => {});
  await expect(p.locator(".earlyRecord")).not.toContainText("First draft");
  await button(p, "New task").click();
  await expect(p.locator(".preparation")).toContainText("First draft");
  expect((await saved(p)).tasks).toHaveLength(1);
});

test("compact default, reading cards, budget tables and component-specific spacing survive cache clear", async ({
  page: p,
}) => {
  const gates = await setup(p);
  const pick = (name: string, value: string) =>
    p.getByRole("combobox", { name, exact: true }).selectOption(value);
  const create = async (text: string) => {
    await button(p, "New task").click();
    await send(p, text);
    await p.locator(".studio").waitFor();
  };
  await button(p, "Settings").click();
  await pick("Default density", "compact");
  await pick("Default layout", "table");
  await p.keyboard.press("Escape");
  for (let i = 0; i < 2; i++) {
    await create("Create another reading tracker");
    await pick("Record layout", "cards");
    await pick("Spacing for", "metricsSpacing");
    await pick("App density", "comfortable");
    await pick("Spacing for", "recordsSpacing");
    await pick("App density", "compact");
    await create("Build another home budget");
    await pick("Record layout", "table");
  }
  await create("Create another reading tracker");
  await expect(p.locator(".studio.cards")).toBeVisible();
  await expect(p.locator("[data-choice-metrics]")).toHaveAttribute(
    "data-choice-metrics",
    "comfortable",
  );
  await expect(p.locator("[data-choice-records]")).toHaveAttribute(
    "data-choice-records",
    "compact",
  );
  await button(p, "Pin").click();
  await p.getByRole("button", { name: /App with records/ }).click();
  await button(p, "Settings").click();
  await pick("Default layout", "cards");
  await pick("Default density", "comfortable");
  await button(p, "Clear interface cache").click();
  await p.keyboard.press("Escape");
  await create("Build another home budget");
  await expect(p.locator(".studio.table")).toBeVisible();
  await expect(
    p.getByRole("combobox", { name: "App density", exact: true }),
  ).toHaveValue("comfortable");
  await create("Create another reading tracker");
  await expect(p.locator("[data-choice-records]")).toHaveAttribute(
    "data-choice-records",
    "compact",
  );
  await p.screenshot({ path: "evidence/p1-scenes.png" });
  await button(p, "Settings").click();
  await button(p, "Clear learned combinations").click();
  await p.keyboard.press("Escape");
  await create("Build another home budget");
  await expect(p.locator(".studio.cards")).toBeVisible();
  await create("Open Reading progress");
  await expect(p.locator("[data-choice-records]")).toHaveAttribute(
    "data-choice-records",
    "compact",
  );
  expect(gates).toHaveLength(0);
});
