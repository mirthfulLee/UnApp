import { test, expect, type Page, type Route } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { blankWorkspace, createList } from "../src/model";
test.use({
  baseURL: "http://127.0.0.1:4217",
  viewport: { width: 1360, height: 920 },
});
const goal =
  "Use a team of PAs to choose a trip. Rail: $60 fare + $10 transfer, 85 + 15 min. Bus: $35 + $5, 130 + 10 min. Air: $100 + $25, 45 + 20 min. Compare total costs and total times independently, then assess risk using both totals against $80 and 110 min caps. Recommend one.";
const directory = {
  profiles: [
    { id: "default", name: "Iris", role: "Travel planner" },
    {
      id: crypto.randomUUID(),
      name: "Atlas",
      role: "Travel cost accountant",
      grants: ["budget"],
    },
    {
      id: crypto.randomUUID(),
      name: "Tempo",
      role: "Transit duration analyst",
      grants: ["duration"],
    },
    {
      id: crypto.randomUUID(),
      name: "Scout",
      role: "Risk analyst for joint budget and time constraints",
      grants: ["risk"],
    },
    { id: crypto.randomUUID(), name: "Hidden", role: "NO_GRANT" },
  ],
  shared: { habit: "PRIVATE_SHARED" },
};
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function send(p: Page, text = goal) {
  const a = p.locator("[data-pa]");
  await a.fill(text);
  await a.press("Enter");
}
async function setup(p: Page) {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.goto("/");
  const ws = blankWorkspace();
  createList(ws, "PRIVATE_TASK", ["PRIVATE_ITEM"]);
  ws.active = "";
  await p.evaluate(
    ({ directory, ws }) => {
      localStorage.setItem(
        "personal-agent.directory.1",
        JSON.stringify(directory),
      );
      localStorage.setItem("personal-agent.workspace.1", JSON.stringify(ws));
      localStorage.setItem("personal-agent.model.2", "codex");
      localStorage.setItem(
        "personal-agent.workspace.1." + directory.profiles[1].id,
        "SECRET_RECIPIENT",
      );
    },
    { directory, ws },
  );
  await p.reload();
  await expect(p.locator(".paSwitch")).toContainText("Iris");
}
const board = (p: Page) => p.locator(".decision");
async function snap(p: Page, name: string) {
  expect(
    await p
      .locator("main,.decision,.coord,.modal,.choice,footer")
      .evaluateAll((nodes) =>
        nodes
          .filter((e) => e.scrollWidth > e.clientWidth + 1)
          .map((e) => e.className),
      ),
  ).toEqual([]);
  await p.screenshot({
    path: "evidence/coordination-" + name + ".png",
    animations: "disabled",
  });
}
async function interact(p: Page, live = false) {
  await expect(p.locator(".choice")).toHaveCount(3);
  if (live) await snap(p, "live");
  const saved = await p.evaluate(
    () =>
      JSON.parse(localStorage.getItem("personal-agent.workspace.1")!).tasks[0],
  );
  expect(saved.turns).toHaveLength(1);
  expect(saved.turns[0].user).toBe(goal);
  const b = saved.plan.steps.findIndex((s: any) => s.skill === "budget"),
    d = saved.plan.steps.findIndex((s: any) => s.skill === "duration");
  expect(
    saved.reports[b].rows
      .map((r: any) => r.value)
      .sort((x: number, y: number) => x - y),
  ).toEqual([40, 70, 125]);
  expect(
    saved.reports[d].rows
      .map((r: any) => r.value)
      .sort((x: number, y: number) => x - y),
  ).toEqual([65, 100, 140]);
  const limits = p.locator(".limits input");
  await limits.nth(b).fill("80");
  await expect(p.locator(".choice")).toHaveCount(2);
  await limits.nth(d).fill("110");
  await expect(p.locator(".choice")).toHaveCount(1);
  await expect(p.locator(".choice")).toContainText(/rail/i);
  await button(p, "Choose").click();
  await p.reload();
  await expect(button(p, "Selected")).toBeVisible();
  await p.locator(".decision summary").click();
  await expect(board(p)).toContainText("Uses steps");
  if (live) {
    await snap(p, "selected");
    await p.locator(".decision details").scrollIntoViewIfNeeded();
    await snap(p, "sources");
  }
  await button(p, "Reset filters").click();
  await expect(p.locator(".choice")).toHaveCount(3);
}
test("Real WSL parallel specialists, dependent risk and unified selection", async ({
  page: p,
}) => {
  test.skip(process.env.REAL_COORD !== "1");
  test.setTimeout(300000);
  await setup(p);
  const start = Date.now();
  let intents = 0;
  const calls = new Map<any, any>();
  p.on("request", (req) => {
    if (req.url().endsWith("/api/intent")) intents++;
    if (req.url().endsWith("/api/coordinate"))
      calls.set(req, { ms: Date.now() - start, input: req.postDataJSON() });
  });
  p.on("response", async (res) => {
    const r = calls.get(res.request());
    if (r) {
      r.end = Date.now() - start;
      r.output = await res.json();
      console.log(JSON.stringify(r));
    }
  });
  await send(p);
  await expect(p.locator(".decision,.coord .rejected").first()).toBeVisible({
    timeout: 280000,
  });
  const trace = [...calls.values()];
  if (trace.length === 5 && trace.every((x) => x.output && !x.output.error))
    writeFileSync(
      "test-results-coord-real.json",
      JSON.stringify(trace, null, 2),
    );
  expect(trace).toHaveLength(5);
  expect(trace[1].end).toBeGreaterThan(trace[2].ms);
  expect(trace[3].ms).toBeGreaterThanOrEqual(
    Math.max(trace[1].end, trace[2].end),
  );
  expect(trace[3].input.inputs).toHaveLength(2);
  expect(trace[4].input.inputs).toHaveLength(3);
  expect(JSON.stringify(trace)).not.toMatch(/PRIVATE_|SECRET_|NO_GRANT/);
  await interact(p, true);
  expect(intents).toBe(1);
  expect(calls.size).toBe(5);
});
const plan = {
  route: "team",
  title: "Trip options",
  answer: "",
  subjects: ["Rail", "Bus", "Air"],
  steps: [
    {
      pa: "Atlas",
      skill: "budget",
      brief: "Add fares and transfers",
      after: [],
    },
    { pa: "Tempo", skill: "duration", brief: "Add journey times", after: [] },
    { pa: "Scout", skill: "risk", brief: "Check both limits", after: [1, 2] },
  ],
};
const report = (skill: string) => ({
  metric: skill,
  unit: skill === "budget" ? "USD" : skill === "duration" ? "min" : "",
  rows: (skill === "budget"
    ? [70, 40, 125]
    : skill === "duration"
      ? [100, 140, 65]
      : [null, null, null]
  ).map((value, i) => ({
    ref: i + 1,
    value,
    detail: ["within budget and time", "over time", "over budget"][i],
  })),
});
const summary = { answer: "Take rail", ranking: [1, 2, 3] };
const lead = {
  action: "answer",
  basis: "requested",
  title: "Trip",
  answer: "Rail fits both limits.",
  reason: "The user asked for a team comparison of costs, time and risk.",
  evidence: "Use a team of PAs",
  skills: ["budget", "duration", "risk"],
};
async function routeLead(p: Page) {
  let count = 0;
  await p.route("**/api/intent", async (r) => {
    expect(++count).toBe(1);
    await r.fulfill({ json: { intent: lead } });
  });
}
async function simulate(p: Page, hold: string) {
  await routeLead(p);
  const trace: string[] = [],
    waiting: Route[] = [];
  await p.route("**/api/coordinate", async (r) => {
    const q = r.request().postDataJSON();
    const name = q.skill ?? q.phase;
    trace.push(name);
    if (name === hold && !waiting.length) {
      waiting.push(r);
      return;
    }
    await r.fulfill({
      json:
        q.phase === "plan"
          ? plan
          : q.phase === "work"
            ? report(q.skill)
            : summary,
    });
  });
  await setup(p);
  await send(p);
  await expect.poll(() => waiting.length).toBe(1);
  return { trace, route: waiting[0] };
}
test("Failed step retries once, retains peers, filters and restores history", async ({
  page: p,
}) => {
  const { trace, route } = await simulate(p, "duration");
  await route.fulfill({ json: { error: "failed" } });
  await expect(p.locator(".coord .rejected")).toHaveCount(1);
  expect(trace).toEqual(["plan", "budget", "duration"]);
  await snap(p, "retry");
  await p.reload();
  await p.getByRole("button", { name: /Retry .*Tempo/ }).click();
  await interact(p);
  expect(trace).toEqual([
    "plan",
    "budget",
    "duration",
    "duration",
    "risk",
    "combine",
  ]);
  await p.setViewportSize({ width: 390, height: 844 });
  await p.evaluate(() =>
    localStorage.setItem("personal-agent.language.1", "zh"),
  );
  await p.reload();
  await expect(p.locator(".decision summary")).toContainText("分工与来源");
  await snap(p, "mobile-zh");
});
test("Reload in flight pauses without replay and retries just synthesis", async ({
  page: p,
}) => {
  const { trace, route } = await simulate(p, "combine");
  await p.reload();
  await expect(p.locator(".coord .rejected")).toHaveCount(1);
  await route.fulfill({ json: summary }).catch(() => {});
  await expect(board(p)).toHaveCount(0);
  expect(trace.length).toBe(5);
  await p.getByRole("button", { name: /Retry .*Synthesis/ }).click();
  await expect(board(p)).toHaveCount(1);
  expect(trace.slice(4)).toEqual(["combine", "combine"]);
});
test("Cancellation drops late replies and keeps a paused queue", async ({
  page: p,
}) => {
  const { trace, route } = await simulate(p, "duration");
  await send(p, "Next queued request");
  await button(p, "Cancel run").click();
  await expect(button(p, "Resume queue")).toBeVisible();
  await route.fulfill({ json: report("duration") }).catch(() => {});
  await expect(board(p)).toHaveCount(0);
  expect(trace.length).toBe(3);
  await p.reload();
  await expect(p.locator(".outbox")).toContainText("Next queued request");
});
test("Revocation rejects late replies and prevents dependents", async ({
  page: p,
}) => {
  const { trace, route } = await simulate(p, "duration");
  await p.evaluate(() => {
    const k = "personal-agent.directory.1";
    const d = JSON.parse(localStorage.getItem(k)!);
    d.profiles[2].grants = [];
    localStorage.setItem(k, JSON.stringify(d));
    window.dispatchEvent(new Event("pa-change"));
  });
  await route.fulfill({ json: report("duration") }).catch(() => {});
  await expect(p.locator(".coord")).toHaveCount(0);
  await expect(board(p)).toHaveCount(0);
  expect(trace.length).toBe(3);
});
test("Grant through PA center, simple solo answer and manual routing", async ({
  page: p,
}) => {
  await p.goto("/");
  await p.locator(".paSwitch").click();
  await button(p, "New PA").click();
  await p.getByLabel("PA name").fill("Fin");
  await p.getByLabel("Role", { exact: true }).fill("Expense expert");
  await p.getByLabel("Cost", { exact: true }).check();
  await snap(p, "grant");
  await button(p, "Create PA").click();
  await expect(p.locator(".teamRow")).toHaveCount(2);
  await p.keyboard.press("Escape");
  await p.evaluate(() =>
    localStorage.setItem("personal-agent.model.2", "codex"),
  );
  await p.reload();
  let calls = 0;
  await p.route("**/api/intent", async (r) => {
    calls++;
    expect(r.request().postDataJSON()).not.toHaveProperty("available");
    await r.fulfill({
      json: {
        intent: {
          action: "answer",
          basis: "solo",
          title: "Sum",
          answer: "Five",
          evidence: "",
          reason: "",
          skills: [],
        },
      },
    });
  });
  await p.route("**/api/coordinate", async (r) => {
    calls++;
    await r.abort();
  });
  await send(p, "Two plus three?");
  await expect(board(p)).toContainText("Five");
  await send(p, "Ask Fin to Total: 5, 6");
  await expect(button(p, "Delegate")).toBeVisible();
  expect(calls).toBe(1);
});
test("Replay synthetic WSL trace, archive and restore without another call", async ({
  page: p,
}) => {
  const trace = JSON.parse(
    readFileSync("tests/fixtures/coordination-trace.json", "utf8"),
  );
  await routeLead(p);
  // Reuse the original structured reports. New requests carry a mandate
  // and the example now makes the request for collaboration explicit.
  trace[0].input.mandate = { basis: lead.basis, skills: lead.skills };
  for (const row of trace) if (row.input.goal) row.input.goal = goal;
  const sent: string[] = [];
  await p.route("**/api/coordinate", async (route) => {
    const q = route.request().postDataJSON();
    const event = trace.find(
      (e: any) => e.input.phase === q.phase && e.input.skill === q.skill,
    );
    expect(q).toEqual(event.input);
    sent.push(q.phase);
    await route.fulfill({ json: event.output });
  });
  await setup(p);
  await send(p);
  await interact(p);
  await p.locator("main").focus();
  await p.keyboard.press("Alt+Shift+x");
  await button(p, "History").click();
  await button(p, "Conversation · " + trace[0].output.title).click();
  await expect(p.locator(".transcript")).toContainText(trace[4].output.answer);
  await expect(p.locator(".transcript section")).toHaveCount(1);
  await p.keyboard.press("Escape");
  await p.locator(".past button[data-current]").click();
  await expect(button(p, "Selected")).toBeVisible();
  expect(sent).toEqual(["plan", "work", "work", "work", "combine"]);
});
test("A cloned checkpoint cannot spend a second retry", async ({ page: p }) => {
  const { route } = await simulate(p, "duration");
  await route.fulfill({ json: { error: "failed" } });
  await expect(p.locator(".coord .rejected")).toHaveCount(1);
  const k = "personal-agent.outbox.1";
  const paused = await p.evaluate((k) => sessionStorage.getItem(k)!, k);
  const other = await p.context().newPage();
  let count = 0;
  await other.route("**/api/coordinate", async (r) => {
    count++;
    await r.abort();
  });
  await other.goto("http://127.0.0.1:4217/");
  await other.evaluate(({ k, paused }) => sessionStorage.setItem(k, paused), {
    k,
    paused,
  });
  await other.reload();
  await expect(other.locator(".coord .rejected")).toHaveCount(1);
  await p.getByRole("button", { name: /Retry .*Tempo/ }).click();
  await expect(board(p)).toHaveCount(1);
  await other.getByRole("button", { name: /Retry .*Tempo/ }).click();
  await expect(other.locator(".coord")).toHaveCount(0);
  expect(count).toBe(0);
  await other.close();
});
test("A normal workspace change retains its original review gate", async ({
  page: p,
}) => {
  await setup(p);
  let plans = 0;
  await p.route("**/api/coordinate", async (r) => {
    plans++;
    await r.abort();
  });
  await p.route("**/api/intent", (r) =>
    r.fulfill({
      json: {
        intent: {
          action: "createList",
          title: "Flight checklist",
          items: ["map"],
        },
      },
    }),
  );
  await send(p, "Create a flight checklist: map");
  await expect(p.getByRole("dialog")).toContainText("Flight checklist");
  expect(plans).toBe(0);
  await p.keyboard.press("Escape");
  await expect(p.locator(".checklist")).toHaveCount(0);
});
