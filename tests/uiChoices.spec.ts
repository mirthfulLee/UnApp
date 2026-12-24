import { test, expect, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { bind } from "../src/blueprints.ts";

const origin = process.env.P1_ORIGIN || "http://127.0.0.1:4217";
const key = "personal-agent.ui-choices.1";
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const select = (p: Page, name: string) =>
  p.getByRole("combobox", { name, exact: true });
const input = (p: Page) => p.locator("[data-pa]");
async function start(p: Page) {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== origin || u.pathname.startsWith("/api/")) return r.abort();
    if (
      process.env.CHOICES_DIST &&
      /^\/(?:assets\/[\w.-]+|mark\.svg)?$/.test(u.pathname)
    )
      return r.fulfill({
        path: resolve(
          process.env.CHOICES_DIST,
          u.pathname.slice(1) || "index.html",
        ),
      });
    return r.continue();
  });
  await p.goto(origin);
  await expect(input(p)).toBeVisible();
}
async function create(p: Page, text: string, title: string) {
  await button(p, "New task").click();
  await input(p).fill(text);
  await input(p).press("Enter");
  await expect(p.locator(".studio h1")).toHaveText(title);
}
async function settings(p: Page) {
  await button(p, "Settings").click();
  await p.locator(".choiceSettings").scrollIntoViewIfNeeded();
}
async function spacing(p: Page, target: string, value: string) {
  await select(p, "Spacing for").selectOption(target);
  await select(p, "App density").selectOption(value);
}
async function close(p: Page) {
  await p.keyboard.press("Escape");
  await expect(p.locator(".choiceSettings")).toHaveCount(0);
}
async function fits(p: Page) {
  const out = await p
    .locator("body,main,.studio,.habitBar,.choiceSettings,.modal")
    .evaluateAll((items) =>
      items
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.className),
    );
  expect(out).toEqual([]);
}

test("Different profiles and PAs start clean, persistent overrides retain drafts, pins and rows", async ({
  page: p,
  browser,
}) => {
  await p.setViewportSize({ width: 1440, height: 940 });
  await start(p);
  await settings(p);
  await select(p, "Default layout").selectOption("table");
  await select(p, "Default density").selectOption("compact");
  await close(p);
  await create(p, "Create a reading tracker", "Reading progress");
  await expect(select(p, "Record layout")).toHaveValue("table");
  await expect(select(p, "App density")).toHaveValue("compact");
  await button(p, "Add record").click();
  await p.locator(".stForm input").first().fill("Synthetic Atlas");
  await p.locator('.stForm input[type="number"]').nth(0).fill("24");
  await p.locator('.stForm input[type="number"]').nth(1).fill("80");
  await button(p, "Save").click();
  await input(p).fill("Draft sentinel");
  await select(p, "Record layout").selectOption("cards");
  await spacing(p, "recordsSpacing", "comfortable");
  await expect(p.locator(".stRow")).toHaveCSS("padding-top", "16px");
  await expect(p.locator(".stMetrics")).toHaveCSS("padding-top", "9px");
  await expect(input(p)).toHaveValue("Draft sentinel");
  await button(p, "Pin").click();
  await p.getByRole("button", { name: /App with records/ }).click();
  await settings(p);
  await button(p, "Restore defaults").click();
  await close(p);
  await p.reload();
  await expect(select(p, "Record layout")).toHaveValue("cards");
  await expect(select(p, "App density")).toHaveValue("compact");
  await expect(p.locator(".stRow")).toContainText("Synthetic Atlas");
  await expect(input(p)).toHaveValue("Draft sentinel");
  await fits(p);
  if (process.env.CHOICES_SHOTS)
    await p.screenshot({ path: "evidence/choices-en.png" });
  const [chart, records] = await Promise.all([
    p.locator(".st-chart").boundingBox(),
    p.locator(".st-records").boundingBox(),
  ]);
  expect(chart!.y).toEqual(records!.y);
  const metrics = await p.locator(".stMetrics").boundingBox();
  expect(metrics!.y + metrics!.height).toBeLessThan(records!.y);
  await button(p, "Reset this view").click();
  await expect(select(p, "App density")).toHaveValue("comfortable");
  await expect(input(p)).toHaveValue("Draft sentinel");
  await expect(p.locator(".stRow")).toContainText("Synthetic Atlas");
  await settings(p);
  await select(p, "Default density").selectOption("compact");
  await close(p);

  const isolated = await browser.newPage();
  try {
    await start(isolated);
    expect(
      await isolated.evaluate((k) => localStorage.getItem(k), key),
    ).toBeNull();
    await settings(isolated);
    await expect(select(isolated, "Default density")).toHaveValue("auto");
  } finally {
    await isolated.close();
  }
  const pa = await p.evaluate(() => {
    const id = crypto.randomUUID();
    localStorage.setItem(
      "personal-agent.directory.1",
      JSON.stringify({
        profiles: [
          { id: "default", name: "Personal", role: "Personal assistant" },
          { id, name: "Sample", role: "Demo" },
        ],
        shared: {},
      }),
    );
    sessionStorage.setItem("personal-agent.selected.1", id);
    return id;
  });
  await p.reload();
  await settings(p);
  await expect(select(p, "Default density")).toHaveValue("auto");
  await select(p, "Default layout").selectOption("cards");
  expect(
    await p.evaluate(
      (k) => JSON.parse(localStorage.getItem(k)!).defaults,
      key + "." + pa,
    ),
  ).toEqual({ layout: "cards" });
  expect(
    await p.evaluate((k) => JSON.parse(localStorage.getItem(k)!).defaults, key),
  ).toEqual({ density: "compact" });
});

test("Component learning crosses compatible apps, with pause, explicit layout, clear and bilingual mobile", async ({
  page: p,
}) => {
  await start(p);
  await settings(p);
  await select(p, "Default layout").selectOption("cards");
  await select(p, "Default density").selectOption("compact");
  await close(p);
  for (const [goal, title] of [
    ["Create a reading tracker", "Reading progress"],
    ["Create a course tracker", "Course progress"],
  ]) {
    await create(p, goal, title);
    await select(p, "Record layout").selectOption("table");
    await spacing(p, "metricsSpacing", "comfortable");
    await expect(p.locator(".stMetrics")).toHaveCSS("padding-top", "20px");
  }
  await create(p, "Create a project tracker", "Project progress");
  await expect(select(p, "Record layout")).toHaveValue("table");
  await expect(select(p, "App density")).toHaveValue("compact");
  await expect(p.locator(".stMetrics")).toHaveCSS("padding-top", "20px");
  await create(p, "Create another course tracker in cards", "Course progress");
  await expect(select(p, "Record layout")).toHaveValue("cards");
  await expect(p.locator(".stMetrics")).toHaveCSS("padding-top", "20px");
  await create(p, "Build a travel budget", "Travel budget");
  await expect(select(p, "Record layout")).toHaveValue("cards");
  await expect(p.locator(".stMetrics")).toHaveCSS("padding-top", "9px");
  await settings(p);
  const toggle = p.getByRole("checkbox", { name: "Learn from similar apps" });
  if (process.env.CHOICES_SHOTS)
    await p.screenshot({ path: "evidence/choices-settings.png" });
  await toggle.uncheck();
  await close(p);
  await create(p, "Create another reading tracker", "Reading progress");
  await expect(select(p, "Record layout")).toHaveValue("cards");
  await settings(p);
  await toggle.check();
  await select(p, "Default density").selectOption("comfortable");
  await close(p);
  await create(p, "Create another project tracker", "Project progress");
  await expect(select(p, "Record layout")).toHaveValue("table");
  await expect(select(p, "App density")).toHaveValue("comfortable");
  await settings(p);
  await button(p, "Clear learned combinations").click();
  await expect(button(p, "Clear learned combinations")).toBeDisabled();
  await close(p);
  await create(p, "Create another course tracker", "Course progress");
  await expect(select(p, "Record layout")).toHaveValue("cards");
  await p.locator(".language").selectOption("zh");
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(select(p, "当前密度")).toHaveValue("comfortable");
  await select(p, "间距范围").selectOption("metricsSpacing");
  await select(p, "当前密度").selectOption("compact");
  await expect(p.locator(".stMetrics")).toHaveCSS("padding-top", "9px");
  await fits(p);
  if (process.env.CHOICES_SHOTS)
    await p.screenshot({ path: "evidence/choices-zh.png" });
  await button(p, "打开侧栏").click();
  await button(p, "设置").click();
  await expect(select(p, "默认布局")).toHaveValue("cards");
  await fits(p);
});

test("A progressive draft overrides only its layout over learned metrics and PA defaults", async ({
  page: p,
}) => {
  await start(p);
  await p.evaluate(() =>
    localStorage.setItem("personal-agent.model.2", "codex"),
  );
  await p.reload();
  await settings(p);
  await select(p, "Default density").selectOption("compact");
  await select(p, "Default layout").selectOption("table");
  await close(p);
  for (const [goal, title] of [
    ["Create a reading tracker", "Reading progress"],
    ["Create a course tracker", "Course progress"],
  ]) {
    await create(p, goal, title);
    await spacing(p, "metricsSpacing", "comfortable");
  }
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let requests = 0;
  await p.route("**/api/intent", async (r) => {
    requests++;
    await gate;
    await r.fulfill({
      json: {
        intent: { action: "design", spec: bind({ subject: "reading" }) },
      },
    });
  });
  await button(p, "New task").click();
  await input(p).fill(
    "Build an unusual orbit tracker app with Book (text) and orbits (integer).",
  );
  await input(p).press("Enter");
  await p.locator(".prepFields select").first().selectOption("cards");
  await p.locator(".prepFields input").first().fill("Draft example");
  finish();
  await expect(p.locator(".studio.cards")).toBeVisible();
  await expect(select(p, "App density")).toHaveValue("compact");
  await expect(p.locator(".stMetrics")).toHaveCSS("padding-top", "20px");
  await expect(p.locator(".earlyRecord")).toContainText("Draft example");
  await select(p, "Record layout").selectOption("table");
  await expect(p.locator(".earlyRecord")).toContainText("Draft example");
  await expect(p.locator(".stRow")).toHaveCount(0);
  expect(requests).toBe(1);
});
