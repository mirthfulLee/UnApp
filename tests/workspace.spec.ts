import { test, expect, type Page } from "@playwright/test";
import { seed } from "../src/demoFixtures";
import { bookmark } from "../src/scenes";
import { compose, meeting } from "../src/services";
test.use({
  baseURL: "http://127.0.0.1:4217",
  viewport: { width: 1440, height: 940 },
});
const b = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const pa = (p: Page) => p.locator("[data-pa]");
const send = async (p: Page, text: string) => {
  await pa(p).fill(text);
  await pa(p).press("Enter");
};
const snap = async (p: Page, n: string) => {
  expect(
    await p
      .locator("body,main,.board,.scroller,.explore,.modal,header")
      .evaluateAll((nodes) =>
        nodes
          .filter((x) => x.clientWidth && x.scrollWidth > x.clientWidth + 1)
          .map((x) => x.className),
      ),
  ).toEqual([]);
  await p.screenshot({ path: "evidence/workspace-" + n + ".png" });
};
const saved = async (p: Page) =>
  p.evaluate(() =>
    JSON.parse(localStorage.getItem("personal-agent.workspace.1")!),
  );
const blur = async (p: Page) => p.locator("main").focus();
const key = async (p: Page, k: string) => {
  await blur(p);
  await p.keyboard.press("Alt+Shift+" + k);
};
test.beforeEach(async ({ page: p }) => {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.goto("/");
  await expect(pa(p)).toBeVisible();
});

test("empty home, keyboard, composition, archive, focus and bilingual navigation", async ({
  page: p,
}) => {
  expect((await saved(p)).tasks).toEqual([]);
  await snap(p, "home");
  await blur(p);
  await p.keyboard.press("/");
  await expect(pa(p)).toBeFocused();
  await pa(p).fill("Create a trip list: map, guide");
  await pa(p).dispatchEvent("keydown", {
    code: "Enter",
    key: "Enter",
    isComposing: true,
    bubbles: true,
  });
  await p.keyboard.press("Alt+Shift+x");
  await expect(p.locator(".home")).toBeVisible();
  await send(p, "Create a trip list: map, guide");
  await expect(p.locator(".checklist")).toBeVisible();
  await pa(p).fill("keep me");
  await pa(p).press("ControlOrMeta+k");
  const combo = p.getByRole("combobox", { name: "Search commands and PApps" });
  await expect(combo).toBeFocused();
  await combo.press("ArrowDown");
  await expect(combo).toHaveAttribute("aria-activedescendant", "cmd-1");
  await combo.press("ArrowUp");
  await expect(combo).toHaveAttribute("aria-activedescendant", "cmd-0");
  await combo.fill("Rename");
  await combo.dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    isComposing: true,
    bubbles: true,
  });
  await expect(combo).toBeVisible();
  await combo.press("Escape");
  await expect(pa(p)).toBeFocused();
  await p.keyboard.press("ControlOrMeta+k");
  await combo.fill("Rename");
  await combo.press("Enter");
  await p.getByLabel("Name", { exact: true }).fill("Weekend");
  await p.keyboard.press("Alt+Shift+x");
  await p.keyboard.press("ControlOrMeta+k");
  await expect(combo).toBeHidden();
  await b(p, "Save").click();
  await expect(p.locator(".checklist h1")).toHaveText("Weekend");
  await key(p, "p");
  await b(p, "Resume task").click();
  await key(p, "n");
  await send(p, "Build a reading tracker");
  await expect(p.locator(".studio")).toBeVisible();
  await key(p, "ArrowUp");
  await expect(pa(p)).toHaveValue("keep me");
  await key(p, "ArrowDown");
  await expect(p.locator(".studio")).toBeVisible();
  await key(p, "x");
  await expect(pa(p)).toHaveValue("keep me");
  await key(p, "r");
  await expect(p.locator(".studio")).toBeVisible();
  await key(p, "b");
  await expect(p.locator("aside")).toBeHidden();
  await key(p, "b");
  await b(p, "Command palette").click();
  await snap(p, "commands");
  await combo.fill("Weekend");
  await combo.press("Enter");
  await expect(pa(p)).toHaveValue("keep me");
  await blur(p);
  await p.keyboard.press("?");
  await expect(p.locator(".cmdInfo")).toHaveCount(3);
  await expect(p.getByText("Shift + Enter", { exact: true })).toBeVisible();
  await snap(p, "help");
  await p.keyboard.press("Escape");
  await blur(p);
  await p.locator("main").dispatchEvent("keydown", {
    key: "X",
    code: "KeyX",
    shiftKey: true,
    altKey: true,
    repeat: true,
    bubbles: true,
  });
  await p.locator("main").dispatchEvent("keydown", {
    key: "X",
    code: "KeyX",
    shiftKey: true,
    altKey: true,
    isComposing: true,
    bubbles: true,
  });
  await p.evaluate(() => {
    const el = document.createElement("div");
    el.contentEditable = "true";
    document.querySelector("main")!.append(el);
    el.focus();
  });
  await p.keyboard.press("Alt+Shift+x");
  await p.keyboard.press("ControlOrMeta+k");
  await expect(combo).toBeHidden();
  await expect(pa(p)).toHaveValue("keep me");
  await key(p, "p");
  await expect(b(p, "Pin")).toBeVisible();
  await p.locator("header .language").selectOption("zh");
  await expect(b(p, "设置")).toBeVisible();
  await expect(pa(p)).toHaveValue("keep me");
  await b(p, "命令面板").click();
  await expect(p.getByLabel("搜索命令和任务")).toBeVisible();
  await snap(p, "commands-zh");
});
test("pinned view changes, failed refresh, unpin and clear cache", async ({
  page: p,
}) => {
  let reads = 0,
    models = 0;
  p.on("request", (r) => {
    if (r.url().endsWith("/api/intent")) models++;
  });
  await p.route("**/api/mcp", async (r) => {
    const { action } = r.request().postDataJSON();
    expect(action).toEqual({
      op: "lookup",
      tool: "repositories",
      mode: "live",
      args: { topic: "ai-agents" },
    });
    reads++;
    await r.fulfill({
      json:
        reads >= 3
          ? { problem: "down" }
          : {
              value: {
                at: new Date().toISOString(),
                items: [
                  {
                    name: "sample/agent-" + reads,
                    description: "Change test",
                    stars: 123,
                    forks: 2,
                    pushed: "2026-01-01T00:00:00Z",
                    language: "Python",
                  },
                ],
              },
            },
    });
  });
  await send(p, "关注 GitHub 热门 Agent 项目");
  await expect(p.locator(".repos")).toContainText("agent-1");
  await b(p, "List").click();
  await p.getByLabel("Sort projects").selectOption("forks");
  await p.getByLabel("Filter projects").fill("agent");
  await b(p, "Pin").click();
  await p.getByRole("button", { name: /Refresh on open/ }).click();
  await b(p, "New task").click();
  await b(p, "Settings").click();
  await b(p, "Clear interface cache").click();
  await p.keyboard.press("Escape");
  expect(
    await p.evaluate(() => localStorage.getItem("personal-agent.templates.1")),
  ).toBeNull();
  await p.locator("nav .recents button").first().click();
  await expect(p.locator(".repos.list")).toContainText("agent-2");
  await expect(p.getByLabel("Sort projects")).toHaveValue("forks");
  await expect(p.getByLabel("Filter projects")).toHaveValue("agent");
  await key(p, "x");
  await b(p, "History").click();
  await p.locator(".historyList .conversationLink").click();
  await expect(p.locator(".transcript")).toContainText(
    "关注 GitHub 热门 Agent 项目",
  );
  expect(reads).toBe(2);
  expect(models).toBe(0);
  await p.keyboard.press("Escape");
  await p.locator(".historyList button[data-current]").click();
  await expect(p.getByRole("alert")).toBeVisible();
  await expect(p.locator(".repos")).toContainText("agent-2");
  await snap(p, "stale-controlled");
  await key(p, "p");
  await p.reload();
  await expect(p.locator(".repos")).toContainText("agent-2");
  expect(reads).toBe(3);
  expect(models).toBe(0);
  expect((await saved(p)).tasks).toHaveLength(1);
});
test("old scene pins, original drafts and templates survive migration", async ({
  page: p,
}) => {
  const s = seed();
  compose(s, meeting, "manual");
  s.tasks[0].input = "saved draft";
  bookmark(s, "Legacy");
  s.personal.scenes[0].pinned = true;
  await p.evaluate(
    (s) =>
      localStorage.setItem("personal-agent.workspace.1", JSON.stringify(s)),
    s,
  );
  await p.reload();
  await b(p, "New task").click();
  await b(p, "Legacy").click();
  await expect(pa(p)).toHaveValue("saved draft");
  expect((await saved(p)).personal.scenes).toEqual(s.personal.scenes);
});
test("invisible template creates clean instance, keeps archived data and separates topics", async ({
  page: p,
}) => {
  let calls = 0;
  await p.route("**/api/intent", async (r) => {
    calls++;
    await r.fulfill({
      json: {
        intent: {
          action: "discover",
          view: "web",
          query: "example " + calls,
          destination: "",
          usd: null,
        },
      },
    });
  });
  await p.evaluate(() =>
    localStorage.setItem("personal-agent.model.2", "codex"),
  );
  await p.reload();
  await send(p, "Search for example");
  await expect(p.locator(".exForm input")).toHaveValue("example 1");
  await pa(p).fill("private draft");
  await b(p, "New task").click();
  await send(p, "Search for example");
  await expect(pa(p)).toHaveValue("private draft");
  expect((await saved(p)).tasks).toHaveLength(1);
  await key(p, "x");
  await send(p, "Search for example");
  await expect(p.locator(".exForm input")).toHaveValue("example 1");
  await expect(pa(p)).toHaveValue("");
  expect(calls).toBe(1);
  await b(p, "New task").click();
  await send(p, "Search for different");
  await expect(p.locator(".exForm input")).toHaveValue("example 2");
  expect(calls).toBe(2);
  await key(p, "r");
  await expect(pa(p)).toHaveValue("private draft");
});
test("mobile mock projects and no overflow", async ({ page: p }) => {
  await p.setViewportSize({ width: 320, height: 760 });
  await snap(p, "mobile-home");
  await send(p, "Mock GitHub popular AI agents");
  await expect(p.locator(".repos article")).toHaveCount(3, { timeout: 12000 });
  await snap(p, "mobile-mock");
  await b(p, "Pin").click();
  await snap(p, "mobile-pin");
  await p.keyboard.press("Escape");
  await expect(p.getByRole("dialog")).toBeHidden();
  await p.setViewportSize({ width: 390, height: 844 });
  await b(p, "Open sidebar").click();
  await snap(p, "drawer");
});
if (process.env.REAL_BOARD === "1")
  test("real Codex with public GitHub and pinned refresh", async ({
    page: p,
  }) => {
    test.setTimeout(135000);
    await p.evaluate(() =>
      localStorage.setItem("personal-agent.model.2", "codex"),
    );
    await p.reload();
    const calls: string[] = [];
    p.on("request", (r) => {
      if (r.url().endsWith("/api/intent")) calls.push(r.url());
    });
    const resp = p.waitForResponse((r) => r.url().endsWith("/api/intent"), {
      timeout: 70000,
    });
    await send(p, "Track popular AI agent projects on GitHub");
    const result = await (await resp).json();
    console.log(
      "intent",
      result.intent?.action,
      result.intent?.view,
      result.intent?.query,
      result.error,
    );
    expect(result.intent).toBeTruthy();
    const repos = p.locator(".repos article");
    await expect(repos.first()).toBeVisible({ timeout: 25000 });
    console.log("repos", await repos.count(), await repos.first().innerText());
    await expect(repos.first().locator("a")).toHaveAttribute(
      "href",
      /^https:\/\/github.com\//,
    );
    await b(p, "Pin").click();
    await p.getByRole("button", { name: /Refresh on open/ }).click();
    await snap(p, "github");
    const at = (await saved(p)).tasks[0].live.repos.at;
    await b(p, "List").click();
    await b(p, "New task").click();
    await p.locator("nav .recents button").first().click();
    await expect
      .poll(async () => (await saved(p)).tasks[0].live.repos.at, {
        timeout: 26000,
      })
      .not.toBe(at);
    await expect(p.locator(".repos.list")).toBeVisible();
    expect(calls.length).toBe(1);
    await p.setViewportSize({ width: 390, height: 844 });
    await snap(p, "github-mobile");
  });

test("direct New and stable three-way cycling, empty and single workspace", async ({
  page: p,
}) => {
  const direct = (code: string) => p.keyboard.press("Alt+Shift+" + code);
  const title = p.locator(".checklist h1");
  await blur(p);
  await direct("ArrowUp");
  await direct("ArrowDown");
  await expect(p.locator(".home")).toBeVisible();
  await expect(b(p, "Previous app")).toBeDisabled();
  for (const name of ["First", "Second", "Third"]) {
    await blur(p);
    await direct("n");
    await expect(pa(p)).toBeFocused();
    await send(p, "Create a " + name + " list: rent, book");
    await expect(title).toHaveText(name + " list");
    await pa(p).fill("draft " + name);
    await b(p, "Open").click();
    if (name === "First") {
      await expect(b(p, "Next app")).toBeDisabled();
      await direct("ArrowDown");
      await direct("ArrowUp");
      await expect(pa(p)).toHaveValue("draft First");
    }
  }
  await blur(p);
  const names = () => p.locator("nav .recents button span").allTextContents();
  expect(await names()).toEqual(["First list", "Second list", "Third list"]);
  for (const direction of ["ArrowDown", "ArrowUp"]) {
    for (const name of direction === "ArrowDown"
      ? ["First", "Second", "Third", "First"]
      : ["Third", "Second", "First"]) {
      await direct(direction);
      await expect(title).toHaveText(name + " list");
      await expect(pa(p)).toHaveValue("draft " + name);
      await expect(b(p, "Open")).toHaveAttribute("aria-pressed", "true");
      expect(await names()).toEqual([
        "First list",
        "Second list",
        "Third list",
      ]);
    }
  }
  await expect(b(p, "Next app")).toHaveAttribute(
    "title",
    process.platform === "darwin" ? /⌥.*⇧.*↓/ : /Alt.*Shift.*↓/,
  );
  await snap(p, "cycle");
  await p.reload();
  await expect(title).toHaveText("First list");
  await blur(p);
  await direct("ArrowUp");
  await expect(title).toHaveText("Third list");
});
