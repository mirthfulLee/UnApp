import { test, expect, type Page, type Route } from "@playwright/test";
import { blankWorkspace, createList } from "../src/model";
import type { Command } from "../src/protocol";
test.use({
  baseURL: "http://127.0.0.1:4217",
  viewport: { width: 1340, height: 900 },
});
const b = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const pa = (p: Page) => p.locator("[data-pa]");
const send = async (p: Page, text: string) => {
  await pa(p).fill(text);
  await pa(p).press("Enter");
};
const saved = async (p: Page) =>
  p.evaluate(() =>
    JSON.parse(localStorage.getItem("personal-agent.workspace.1")!),
  );
async function control(p: Page, lists = false) {
  const requests: Command[] = [],
    gates: Route[] = [];
  p.on("pageerror", (error) => {
    throw error;
  });
  await p.route("**/api/intent", async (r) => {
    requests.push(r.request().postDataJSON());
    gates.push(r);
  });
  await p.goto("/");
  const state = blankWorkspace();
  if (lists) {
    createList(state, "Alpha", ["initial"]);
    createList(state, "Beta", ["other"]);
  }
  await p.evaluate((s) => {
    localStorage.setItem("personal-agent.model.2", "codex");
    localStorage.setItem("personal-agent.workspace.1", JSON.stringify(s));
  }, state);
  await p.reload();
  await expect(pa(p)).toBeVisible();
  async function at(i: number) {
    await expect.poll(() => requests.length).toBe(i + 1);
    return requests[i];
  }
  async function finish(
    i: number,
    intent: object = { action: "createList", title: "Result " + i, items: [] },
  ) {
    await gates[i].fulfill({ json: { intent } }).catch(() => {});
    if (
      "action" in intent &&
      intent.action === "createList" &&
      !["stale", "discard", "one\ntwo"].includes(requests[i].text)
    ) {
      await expect(p.getByRole("dialog")).toContainText("Result " + i);
      await p.locator(".modal .primary").click();
    }
  }
  return { requests, gates, at, finish };
}
test("multiline Enter, IME, FIFO, removal and latest state", async ({
  page: p,
}) => {
  const { requests, at, finish } = await control(p);
  await pa(p).fill("first");
  await pa(p).press("Shift+Enter");
  await p.keyboard.type("line two");
  await expect(pa(p)).toHaveValue("first\nline two");
  await pa(p).dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    isComposing: true,
    bubbles: true,
  });
  await pa(p).dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    repeat: true,
    bubbles: true,
  });
  expect(requests).toHaveLength(0);
  await pa(p).press("Enter");
  expect((await at(0)).text).toBe("first\nline two");
  await send(p, "remove");
  await send(p, "second\npart");
  await send(p, "third");
  await pa(p).fill("new draft");
  await expect(p.locator(".outbox .row")).toHaveCount(3);
  await b(p, "Remove request").first().click();
  expect(requests).toHaveLength(1);
  await p.screenshot({ path: "evidence/workspace-queue.png" });
  await finish(0);
  expect((await at(1)).text).toBe("second\npart");
  expect(requests[1].lists[0].title).toBe("Result 0");
  await finish(1);
  expect((await at(2)).text).toBe("third");
  expect(requests[2].lists.length).toBe(2);
  await finish(2);
  await expect(b(p, "Stop generating")).toHaveCount(0);
  await expect(pa(p)).toHaveValue("new draft");
  await expect.poll(async () => (await saved(p)).tasks.length).toBe(3);
});
test("interrupt wins, late reply ignored; override works in both directions and preference persists", async ({
  page: p,
}) => {
  const { at, requests, finish } = await control(p);
  await b(p, "Settings").click();
  await p.locator(".settingsList select").last().selectOption("interrupt");
  await p.reload();
  await b(p, "Settings").click();
  await expect(p.locator(".settingsList select").last()).toHaveValue(
    "interrupt",
  );
  await p.keyboard.press("Escape");
  await send(p, "stale");
  await at(0);
  await pa(p).fill("keep");
  await b(p, "Add to queue").click();
  await send(p, "urgent");
  expect((await at(1)).text).toBe("urgent");
  await finish(0);
  await finish(1);
  expect((await at(2)).text).toBe("keep");
  await finish(2);
  await expect.poll(async () => (await saved(p)).tasks.length).toBe(2);
  expect((await saved(p)).tasks.map((t: any) => t.title)).not.toContain(
    "Result 0",
  );
  await b(p, "Settings").click();
  await p.locator(".settingsList select").last().selectOption("queue");
  await p.keyboard.press("Escape");
  await send(p, "discard");
  await at(3);
  await pa(p).fill("once");
  await b(p, "Interrupt and send").click();
  expect((await at(4)).text).toBe("once");
  await finish(4);
  await finish(3);
  await expect.poll(async () => (await saved(p)).tasks.length).toBe(3);
  expect(requests).toHaveLength(5);
});
test("queue uses source not foreground and waits for review; preserves drafts", async ({
  page: p,
}) => {
  const { at, requests, finish } = await control(p, true);
  await send(p, "add beta item");
  const first = await at(0);
  expect(first.lists[first.activeList! - 1].title).toBe("Beta");
  await send(p, "check beta");
  await b(p, "Alpha").click();
  await send(p, "check alpha");
  await pa(p).fill("Alpha pending");
  await finish(0, {
    action: "add",
    list: first.activeList,
    items: ["beta added"],
  });
  await expect(p.getByRole("dialog")).toBeVisible();
  expect(requests.length).toBe(1);
  await p.screenshot({ path: "evidence/workspace-review.png" });
  await p.locator(".modal .primary").click();
  const second = await at(1);
  expect(second.lists[second.activeList! - 1].title).toBe("Beta");
  expect(second.lists[second.activeList! - 1].items).toHaveLength(2);
  await finish(1, { action: "openList", list: second.activeList });
  const third = await at(2);
  expect(third.lists[third.activeList! - 1].title).toBe("Alpha");
  await finish(2, { action: "openList", list: third.activeList });
  await expect(pa(p)).toHaveValue("Alpha pending");
  await expect(p.locator(".checklist h1")).toHaveText("Alpha");
});
test("stop, failure, paused reload and explicit resume on mobile", async ({
  page: p,
}) => {
  const { at, requests, gates, finish } = await control(p);
  await p.setViewportSize({ width: 320, height: 750 });
  await pa(p).fill("one");
  await pa(p).press("Shift+Enter");
  await expect(pa(p)).toHaveValue("one\n");
  await p.keyboard.type("two");
  await p.locator(".send").click();
  await at(0);
  await send(p, "later");
  await p.screenshot({ path: "evidence/workspace-queue-mobile.png" });
  expect(
    await p
      .locator(".composer")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await p.locator(".sendTools button").first().click();
  await expect(pa(p)).toHaveValue("one\ntwo");
  await finish(0);
  await p.reload();
  await expect(b(p, "Resume queue")).toBeVisible();
  expect(requests).toHaveLength(1);
  await b(p, "Resume queue").click();
  expect((await at(1)).text).toBe("later");
  await gates[1].fulfill({ json: { error: "timeout" } });
  await expect(b(p, "Resume queue")).toBeVisible();
  await expect(pa(p)).toHaveValue("one\ntwo");
  await b(p, "Resume queue").click();
  expect((await at(2)).text).toBe("later");
  await finish(2);
  await expect.poll(async () => (await saved(p)).tasks.length).toBe(1);
});

test("new app and queued follow-up use latest definitions, not snapshots or unsent input", async ({
  page: p,
}) => {
  const { at, finish, requests } = await control(p, true);
  await send(p, "first read");
  const first = await at(0);
  await send(p, "second read");
  await pa(p).fill("draft untouched");
  await finish(0, { action: "openList", list: first.activeList });
  const second = await at(1);
  expect(second.activeList).toBe(first.activeList);
  expect(JSON.stringify(second)).not.toContain("draft untouched");
  await finish(1, { action: "openList", list: second.activeList });
  await expect(b(p, "Stop generating")).toBeHidden();
  await expect(pa(p)).toHaveValue("draft untouched");
  expect(requests).toHaveLength(2);
});

const outbox = (p: Page) =>
  p.evaluate(() =>
    JSON.parse(sessionStorage.getItem("personal-agent.outbox.1") || "[]"),
  );
const editor = (p: Page) => p.locator(".revision textarea");
test("inline edits wait through a review, keep source, FIFO and both drafts", async ({
  page: p,
}) => {
  const { at, finish, requests } = await control(p, true);
  await send(p, "Add a planning meeting");
  const first = await at(0);
  await send(p, "Review the agenda");
  await pa(p).fill("Beta draft");
  await b(p, "Alpha").click();
  await send(p, "Check availability");
  await pa(p).fill("Notes for next week\nPrepare a summary");
  const [, old, last] = await outbox(p);
  await b(p, "Edit request").first().click();
  await expect(editor(p)).toHaveValue(old.text);
  await editor(p).fill("  ");
  await expect(b(p, "Save changes")).toBeDisabled();
  await editor(p).press("Enter");
  await editor(p).fill("Review the agenda for Friday");
  await editor(p).press("Shift+Enter");
  await p.keyboard.type("Include the project milestones");
  const text = "Review the agenda for Friday\nInclude the project milestones";
  await expect(editor(p)).toHaveValue(text);
  await p.mouse.move(0, 0);
  await p.screenshot({ path: "evidence/workspace-edit.png" });
  await finish(0, {
    action: "add",
    list: first.activeList,
    items: ["Planning meeting"],
  });
  await expect(p.getByRole("dialog")).toBeVisible();
  await p.locator(".modal .primary").click();
  await expect(b(p, "Stop generating")).toHaveCount(0);
  await expect(editor(p)).toHaveValue(text);
  expect(await outbox(p)).toEqual([old, last]);
  await expect(p.getByRole("status")).toContainText("Waiting for your edit");
  await editor(p).dispatchEvent("compositionstart");
  await editor(p).dispatchEvent("keydown", { key: "Enter" });
  await editor(p).dispatchEvent("compositionend");
  for (const data of [
    { isComposing: true },
    { keyCode: 229 },
    { repeat: true },
  ]) {
    for (const key of ["Enter", "Escape"])
      await editor(p).dispatchEvent("keydown", { key, ...data });
  }
  await expect(editor(p)).toHaveValue(text);
  expect(requests).toHaveLength(1);
  await editor(p).press("Enter");
  const second = await at(1);
  expect(await outbox(p)).toEqual([{ ...old, text }, last]);
  expect(second.text).toBe(text);
  expect(second.lists[second.activeList! - 1].title).toBe("Beta");
  expect(second.lists[second.activeList! - 1].items).toHaveLength(2);
  await finish(1, { action: "openList", list: second.activeList });
  const third = await at(2);
  expect(third.text).toBe(last.text);
  expect(third.lists[third.activeList! - 1].title).toBe("Alpha");
  await finish(2, { action: "openList", list: third.activeList });
  await expect(b(p, "Stop generating")).toHaveCount(0);
  await expect(pa(p)).toHaveValue("Notes for next week\nPrepare a summary");
  await b(p, "Beta").click();
  await expect(pa(p)).toHaveValue("Beta draft");
});

test("cancel at the front requires resume, reload drops only the unsaved revision", async ({
  page: p,
}) => {
  const { at, requests, finish } = await control(p);
  await send(p, "Create a list");
  await at(0);
  await send(p, "original");
  await b(p, "Edit request").click();
  await editor(p).fill("unfinished");
  await finish(0);
  await expect(p.locator("footer .revision textarea")).toHaveValue(
    "unfinished",
  );
  await editor(p).press("Escape");
  await expect(b(p, "Resume queue")).toBeEnabled();
  await expect(p.locator(".outbox")).toContainText("original");
  await b(p, "Edit request").click();
  await expect(b(p, "Resume queue")).toBeDisabled();
  await editor(p).fill("changed");
  await b(p, "Save changes").click();
  await b(p, "Edit request").click();
  await editor(p).fill("not saved");
  await p.reload();
  await expect(p.locator(".outbox")).toContainText("changed");
  expect(requests).toHaveLength(1);
  await b(p, "Resume queue").click();
  expect((await at(1)).text).toBe("changed");
  await finish(1);
});

test("mobile Chinese edit, cancel, save and newline replace a selection in place", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 375, height: 720 });
  const { at, finish, requests } = await control(p);
  await p.evaluate(() =>
    localStorage.setItem("personal-agent.language.1", "zh"),
  );
  await p.reload();
  await expect(p.locator("html")).toHaveAttribute("lang", "zh-CN");
  await send(p, "整理下周行程");
  await at(0);
  await send(p, "列出周一的会议");
  await send(p, "查看出差清单");
  await pa(p).fill("预留半小时\n记录出差安排");
  await b(p, "编辑请求").first().click();
  await editor(p).fill("字".repeat(280));
  await editor(p).press("Shift+Enter");
  await expect(editor(p)).toHaveValue("字".repeat(280));
  await b(p, "取消编辑").click();
  await b(p, "编辑请求").first().click();
  await expect(editor(p)).toHaveValue("列出周一的会议");
  await editor(p).fill("列出周一的会议，按时间排序");
  await editor(p).evaluate((el: HTMLTextAreaElement) =>
    el.setSelectionRange(7, 8),
  );
  await editor(p).press("Shift+Enter");
  await p.keyboard.insertText("再");
  await expect(editor(p)).toHaveValue("列出周一的会议\n再按时间排序");
  await p.mouse.move(0, 0);
  await p.screenshot({ path: "evidence/workspace-edit-mobile-zh.png" });
  await b(p, "保存修改").click();
  await expect(pa(p)).toHaveValue("预留半小时\n记录出差安排");
  expect(requests).toHaveLength(1);
  await finish(0);
  expect((await at(1)).text).toBe("列出周一的会议\n再按时间排序");
  await finish(1);
  expect((await at(2)).text).toBe("查看出差清单");
  await finish(2);
});

test("width changes reflow both fields; desktop and mobile cap, scroll, shrink and reset", async ({
  page: p,
}) => {
  const { at, finish } = await control(p);
  await send(p, "Prepare the itinerary");
  await at(0);
  await send(p, "Review the itinerary");
  await b(p, "Edit request").click();
  const fields = [pa(p), editor(p)];
  const heights = () =>
    Promise.all(fields.map((f) => f.evaluate((el) => el.clientHeight)));
  for (const f of fields)
    await f.fill("Monday Tuesday Wednesday Thursday Friday Saturday Sunday");
  const wide = await heights();
  await p.setViewportSize({ width: 320, height: 540 });
  await expect
    .poll(async () => (await heights()).every((h, i) => h > wide[i]))
    .toBeTruthy();
  for (const [width, height] of [
    [320, 540],
    [1340, 900],
  ]) {
    await p.setViewportSize({ width, height });
    for (const f of fields) await f.fill("Day 1");
    const short = await heights();
    for (const f of fields)
      await f.fill(
        Array.from({ length: 20 }, (_, i) => `Day ${i + 1} · Plan`).join("\n"),
      );
    for (const [i, f] of fields.entries()) {
      const m = await f.evaluate((el) => ({
        h: el.clientHeight,
        content: el.scrollHeight,
        scroll: getComputedStyle(el).overflowY,
      }));
      expect(m.h).toBeGreaterThan(short[i]);
      expect(m.h).toBeCloseTo(
        Math.round(
          i ? Math.min(104, height * 0.16) : Math.min(140, height * 0.22),
        ),
        0,
      );
      expect(m.content).toBeGreaterThan(m.h);
      expect(m.scroll).toBe("auto");
    }
    expect(
      await p
        .locator(".composerWrap")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await expect(p.locator(".send")).toBeInViewport({ ratio: 1 });
    await expect(b(p, "Save changes")).toBeInViewport({ ratio: 1 });
    await p.mouse.move(0, 0);
    await p.screenshot({ path: `evidence/workspace-grow-${width}.png` });
    for (const f of fields) await f.fill("");
    expect(await heights()).toEqual(short);
  }
  await b(p, "Cancel edit").click();
  await finish(0);
  await at(1);
  await finish(1);
});

test("editing a later item allows earlier reads and interrupts, but blocks a stale send", async ({
  page: p,
}) => {
  const { at, finish, requests } = await control(p, true);
  await send(p, "stale");
  await at(0);
  await send(p, "before");
  await send(p, "old");
  await b(p, "Edit request").last().click();
  await editor(p).fill("partial");
  await pa(p).fill("urgent");
  await b(p, "Interrupt and send").click();
  const urgent = await at(1);
  await finish(0);
  await finish(1, { action: "openList", list: urgent.activeList });
  const before = await at(2);
  expect(before.text).toBe("before");
  await finish(2, { action: "openList", list: before.activeList });
  await expect(p.locator(".composerWrap [role=status]")).toContainText(
    "Waiting for your edit",
  );
  await send(p, "after");
  await pa(p).fill("private draft");
  await expect(editor(p)).toHaveValue("partial");
  await editor(p).fill("final");
  await b(p, "Save changes").click();
  const edited = await at(3);
  expect(edited.text).toBe("final");
  await finish(3, { action: "openList", list: edited.activeList });
  const last = await at(4);
  expect(last.text).toBe("after");
  await finish(4, { action: "openList", list: last.activeList });
  await expect(b(p, "Stop generating")).toHaveCount(0);
  await expect(pa(p)).toHaveValue("private draft");
  expect(requests.map((r) => r.text)).toEqual([
    "stale",
    "urgent",
    "before",
    "final",
    "after",
  ]);
});
