import { blankWorkspace, createList } from "../src/model.ts";
import type { Command } from "../src/protocol.ts";
import { test, expect, type Page, type Route } from "@playwright/test";
test.use({
  baseURL: "http://127.0.0.1:4217",
  viewport: { width: 1360, height: 880 },
});
const b = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const pa = (p: Page) => p.locator("[data-pa]");
const team = (p: Page) => p.locator(".paSwitch").click();
const close = (p: Page) => p.keyboard.press("Escape");
const send = async (p: Page, text: string) => {
  await pa(p).fill(text);
  await pa(p).press("Enter");
};
const snap = async (p: Page, file: string) => {
  expect(
    await p
      .locator("main,header,.modal,.past,.transcript section,footer")
      .evaluateAll((nodes) =>
        nodes
          .filter((x) => x.scrollWidth > x.clientWidth + 1)
          .map((x) => x.className),
      ),
  ).toEqual([]);
  await p.screenshot({
    path: "evidence/" + file + ".png",
    animations: "disabled",
  });
};
async function switchPA(p: Page, name: string) {
  await p
    .locator(".teamRow")
    .filter({ hasText: name })
    .getByRole("button", { name: "Switch" })
    .click();
  await expect(p.locator(".paSwitch")).toContainText(name);
}
async function setup(p: Page) {
  await p.goto("/");
  await team(p);
  await b(p, "Edit PA").click();
  await p.getByLabel("PA name").fill("Iris");
  await b(p, "Save PA").click();
  await expect(p.locator(".paSwitch")).toHaveText("Iris");
  await b(p, "New PA").click();
  await p.getByLabel("PA name").fill("Atlas");
  await p.getByLabel("Role", { exact: true }).fill("Budget analyst");
  await b(p, "Create PA").click();
  await expect(p.locator(".teamRow")).toHaveCount(2);
  await close(p);
}
const workspaceKey = "personal-agent.workspace.1";
const saved = (p: Page) =>
  p.evaluate((key) => localStorage.getItem(key), workspaceKey);
// Allow testing an isolated production build without switching the shared preview.
if (process.env.TRANSCRIPT_DIST) {
  test.beforeEach(async ({ page }) => {
    await page.route("http://127.0.0.1:4217/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith("/api/")) return route.abort();
      return route.fulfill({
        path:
          process.env.TRANSCRIPT_DIST + (path === "/" ? "/index.html" : path),
      });
    });
  });
}
test.beforeEach(async ({ page: p }) => {
  p.on("pageerror", (e) => {
    throw e;
  });
});
test("Conversation stays with the task across navigation, reload and archive", async ({
  page: p,
}) => {
  await setup(p);
  const calls: string[] = [];
  p.on("request", (r) => {
    if (r.url().includes("/api/")) calls.push(r.url());
  });
  await send(p, "Create a travel list: camera, passport");
  await expect(p.locator(".checklist")).toBeVisible();
  const firstAnswer = await p.locator(".conversationLink small").innerText();
  await send(p, "Add task tickets");
  await expect(p.locator(".conversationLink")).toContainText("2");
  const secondAnswer = await p.locator(".conversationLink small").innerText();
  await pa(p).fill("unsent note");
  await p.reload();
  await expect(p.locator(".transcript")).toHaveCount(0);
  await snap(p, "conversation-closed");
  await b(p, "Conversation").click();
  const log = p.locator(".transcript");
  await expect(log.locator("section")).toHaveCount(2);
  await expect(log).toContainText("Create a travel list: camera, passport");
  await expect(log.locator("section p:last-child")).toHaveText([
    firstAnswer,
    secondAnswer,
  ]);
  await expect(log.locator("section p:first-of-type")).toHaveText([
    "Create a travel list: camera, passport",
    "Add task tickets",
  ]);
  await expect(log.locator("section b")).toHaveCount(0);
  await expect(log).not.toContainText("PA · Iris");
  await expect(log).not.toContainText("unsent note");
  await snap(p, "conversation-open");
  await close(p);
  await p.locator("main").focus();
  await p.keyboard.press("Alt+Shift+x");
  await b(p, "History").click();
  const archived = await saved(p);
  await b(p, "Conversation · travel list").click();
  await expect(log).toContainText("Archived · Read only");
  await snap(p, "conversation-archive");
  await expect(log.locator("section")).toHaveCount(2);
  await expect(p.locator(".home")).toBeVisible();
  await close(p);
  await expect(p.locator(".past")).toBeVisible();
  expect(await saved(p)).toBe(archived);
  await p.locator(".past button[data-current]").click();
  await expect(pa(p)).toHaveValue("unsent note");
  await team(p);
  await switchPA(p, "Atlas");
  await send(p, "Create a budget list: train, bus");
  await b(p, "Conversation").click();
  await expect(log).not.toContainText("tickets");
  await close(p);
  await team(p);
  await switchPA(p, "Iris");
  await p.locator("header .language").selectOption("zh");
  await expect(b(p, "对话记录")).toBeVisible();
  await send(p, "添加待办：换汇");
  await expect(p.locator(".conversationLink")).toContainText("3");
  await p.setViewportSize({ width: 320, height: 760 });
  await b(p, "对话记录").click();
  await expect(log.locator("section p:last-child").first()).toHaveText(
    firstAnswer,
  );
  await expect(log).toContainText("添加待办：换汇");
  await expect(log).not.toContainText("train, bus");
  await snap(p, "conversation-mobile-zh");
  expect(calls).toEqual([]);
});

test("Legacy tasks never invent turns, repeated PA messages preserve verbatim input and wrap on mobile", async ({
  page: p,
}) => {
  const s = blankWorkspace();
  const list = createList(s, "Existing", []);
  list.note = "Old unsourced note";
  list.input = "private draft";
  await p.goto("/");
  await p.evaluate(
    ([key, raw]) => localStorage.setItem(key, raw),
    [workspaceKey, JSON.stringify(s)],
  );
  await p.reload();
  await b(p, "Conversation").click();
  const log = p.locator(".transcript");
  await expect(log).toContainText("No recorded conversation");
  await expect(log.locator("section")).toHaveCount(0);
  await expect(log).not.toContainText(/unsourced|private/);
  await close(p);
  const text =
    "  Unknown request\n<img src=/api/unwanted> " + "x".repeat(185) + "  ";
  const calls: string[] = [];
  p.on("request", (r) => calls.push(r.url()));
  await send(p, text);
  const message = await p.locator(".response span").innerText();
  expect(message).toBeTruthy();
  await send(p, text);
  await expect(p.locator(".conversationLink")).toContainText("2");
  await pa(p).fill("replacement draft");
  await p.setViewportSize({ width: 320, height: 570 });
  await b(p, "Conversation").click();
  expect(
    await log.locator("section p:first-of-type").allTextContents(),
  ).toEqual([text, text]);
  await expect(log.locator("section p:last-child")).toHaveText([
    message,
    message,
  ]);
  await expect(log).not.toContainText(/receipt|unsourced|draft/i);
  await log.locator("section").last().scrollIntoViewIfNeeded();
  await expect(log.getByRole("button", { name: "Close" })).toBeInViewport();
  expect(await log.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  expect(calls).toEqual([]);
});

test("Only approved final text reaches the resolved task after an edit, interruption and late response", async ({
  page: p,
}) => {
  const routes: Route[] = [];
  await p.route("**/api/intent", (r) => {
    routes.push(r);
  });
  const s = blankWorkspace();
  createList(s, "Alpha", ["one"]);
  createList(s, "Beta", ["two"]);
  await p.goto("/");
  await p.evaluate(
    ([key, raw]) => {
      localStorage.setItem("personal-agent.model.2", "codex");
      localStorage.setItem(key, raw);
    },
    [workspaceKey, JSON.stringify(s)],
  );
  await p.reload();
  async function request(index: number, expected: string) {
    await expect.poll(() => routes.length).toBe(index + 1);
    const cmd: Command = routes[index].request().postDataJSON();
    expect(cmd.text).toBe(expected);
    expect(JSON.stringify(cmd)).not.toMatch(/"turns"/);
    expect(cmd.lists[cmd.activeList! - 1].title).toBe("Beta");
    return cmd.activeList;
  }
  await send(p, "interrupted");
  const beta = await request(0, "interrupted");
  await send(p, "before edit");
  await b(p, "Edit request").click();
  const edited = "saved edit\nsecond line";
  await p.getByLabel("Queued message").fill(edited);
  await b(p, "Save changes").click();
  await pa(p).fill("urgent");
  await b(p, "Interrupt and send").click();
  expect(await request(1, "urgent")).toBe(beta);
  await b(p, "Alpha").click();
  await pa(p).fill("Alpha draft");
  await routes[1].fulfill({
    json: { intent: { action: "add", list: beta, items: ["approved"] } },
  });
  await expect(p.getByRole("dialog")).toContainText("approved");
  expect(await saved(p)).not.toContain("urgent");
  await p.locator(".modal .primary").click();
  // Switching to Alpha reorders the list indices in the next request.
  const editedList = await request(2, edited);
  await routes[2].fulfill({
    json: { intent: { action: "openList", list: editedList } },
  });
  await expect(b(p, "Stop generating")).toHaveCount(0);
  await routes[0]
    .fulfill({ json: { intent: { action: "openList", list: beta } } })
    .catch(() => {});
  await expect(pa(p)).toHaveValue("Alpha draft");
  await b(p, "Conversation").click();
  await expect(p.locator(".transcript section")).toHaveCount(0);
  await close(p);
  await b(p, "Beta").click();
  await p.reload();
  await b(p, "Conversation").click();
  const log = p.locator(".transcript");
  expect(
    await log.locator("section p:first-of-type").allTextContents(),
  ).toEqual(["urgent", edited]);
  await expect(log).not.toContainText(
    /interrupted|before edit|Alpha draft|approved/,
  );
  const times = await log
    .locator("time")
    .evaluateAll((nodes) => nodes.map((t) => t.getAttribute("datetime")));
  expect(times).toEqual([...times].sort());
  expect(routes.length).toBe(3);
});

test("Reading a pinned archive never refreshes it or sends a model request", async ({
  page: p,
}) => {
  await p.route("**/api/mcp", (r) =>
    r.fulfill({ json: { value: { at: new Date().toISOString(), items: [] } } }),
  );
  await p.goto("/");
  const prompt = "关注 GitHub 热门 Agent 项目";
  await send(p, prompt);
  await expect(p.locator(".repos")).toHaveCount(1);
  await b(p, "Pin").click();
  await p.getByRole("button", { name: /Refresh on open/ }).click();
  await p.locator("main").focus();
  await p.keyboard.press("Alt+Shift+x");
  await b(p, "History").click();
  await p.setViewportSize({ width: 320, height: 640 });
  await expect(p.locator(".past")).toBeVisible();
  const before = await saved(p);
  const requests: string[] = [];
  await p.route("**/*", (r) => {
    requests.push(r.request().url());
    return r.abort();
  });
  await p.locator(".past .conversationLink").click();
  await expect(p.locator(".transcript")).toContainText(prompt);
  await expect(p.locator(".repos")).toHaveCount(0);
  await close(p);
  await expect(p.locator(".past")).toBeVisible();
  expect(
    await p.locator(".past").evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  expect(await saved(p)).toBe(before);
  expect(requests).toEqual([]);
});
