import { test, expect, type Page } from "@playwright/test";
test.use({
  baseURL: "http://127.0.0.1:4217",
  viewport: { width: 1360, height: 880 },
});
const b = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const pa = (p: Page) => p.locator("[data-pa]");
const team = (p: Page) => p.locator(".paSwitch").click();
const inbox = (p: Page) => p.locator(".teamTabs button").nth(1).click();
const close = (p: Page) => p.keyboard.press("Escape");
const send = async (p: Page, text: string) => {
  await pa(p).fill(text);
  await pa(p).press("Enter");
};
const snap = async (p: Page, file: string) => {
  expect(
    await p
      .locator("main,header,.modal,.teamRow,.thread,.transcript,footer")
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
  await p.getByLabel("Role", { exact: true }).fill("Travel planner");
  await b(p, "Save PA").click();
  await expect(p.locator(".paSwitch")).toHaveText("Iris");
  await b(p, "New PA").click();
  await p.getByLabel("PA name").fill("Atlas");
  await p.getByLabel("Role", { exact: true }).fill("Budget analyst");
  await b(p, "Create PA").click();
  await expect(p.locator(".teamRow")).toHaveCount(2);
  await b(p, "Shared").click();
  await p.locator("input[name=style]").fill("Use numbered lists");
  await b(p, "Share with all").first().click();
  await expect(b(p, "Revoke")).toBeVisible();
  await close(p);
}
test.beforeEach(async ({ page: p }) => {
  p.on("pageerror", (e) => {
    throw e;
  });
});
test("Two PAs, plans, messages, private drafts, shared defaults and revocation", async ({
  page: p,
}) => {
  await setup(p);
  await send(p, "Create a travel list: Iris-private, passport");
  await expect(p.locator(".checklist")).toBeVisible();
  await b(p, "Pin").click();
  await b(p, "Resume task").click();
  await team(p);
  await snap(p, "multi-assistants");
  await b(p, "Daily plan").click();
  await p.getByLabel("Plan item").fill("Review private trip dates");
  await b(p, "Add").click();
  await p.getByRole("checkbox").click();
  await expect(p.getByRole("checkbox")).toBeChecked();
  await snap(p, "multi-plan");
  await close(p);
  await send(p, "Ask Atlas to Checklist: rail, lodging");
  await expect(p.getByLabel("Brief")).toHaveValue("Checklist: rail, lodging");
  await b(p, "Delegate").click();
  await expect(p.locator(".thread")).toContainText("Awaiting acceptance");
  await b(p, "Assistants").click();
  await switchPA(p, "Atlas");
  await expect(p.locator(".home")).toBeVisible();
  await expect(p.locator("body")).not.toContainText("Iris-private");
  await team(p);
  await b(p, "Daily plan").click();
  await expect(p.getByRole("checkbox")).toHaveCount(0);
  await inbox(p);
  await b(p, "Accept & run · Local demo").click();
  await expect(p.getByLabel("Result draft")).toHaveValue(
    "Budget analyst\n1. rail\n2. lodging",
  );
  await p.reload();
  await team(p);
  await inbox(p);
  expect(
    await p.evaluate(() => localStorage.getItem("personal-agent.mail.1")),
  ).not.toMatch(/Iris-private|Budget analyst|1\. rail/);
  await p
    .getByLabel("Result draft")
    .fill("Budget analyst\n1. rail\n2. lodging · checked");
  await p.reload();
  await team(p);
  await inbox(p);
  await expect(p.getByLabel("Result draft")).toHaveValue(/checked/);
  await snap(p, "multi-review");
  await b(p, "Return result").click();
  await expect(p.locator(".thread")).toContainText("1. rail");
  await b(p, "Reply").click();
  await p.getByLabel("Reply text").fill("Done");
  await b(p, "Send reply").click();
  await expect(p.locator(".paReply")).toHaveCount(2);
  await b(p, "Shared").click();
  await b(p, "Revoke").click();
  await expect(b(p, "Revoke")).toHaveCount(0);
  await close(p);
  await send(p, "Message Iris: ready for review");
  await b(p, "Send message").click();
  await expect(p.locator(".thread")).toHaveCount(2);
  await b(p, "Assistants").click();
  await switchPA(p, "Iris");
  await expect(p.locator(".checklist")).toContainText("Iris-private");
  await team(p);
  await inbox(p);
  await expect(p.locator(".team")).toContainText("Done");
  await snap(p, "multi-inbox");
  await close(p);
  await send(p, "让 Atlas 清单：机票、护照");
  await b(p, "Delegate").click();
  await expect(p.locator(".thread")).toHaveCount(3);
  await b(p, "Assistants").click();
  await switchPA(p, "Atlas");
  await team(p);
  await inbox(p);
  await b(p, "Accept & run · Local demo").click();
  await expect(p.getByLabel("Result draft")).toHaveValue(
    "Budget analyst\n• 机票\n• 护照",
  );
  await close(p);
  await p.locator("header .language").selectOption("zh");
  await expect(b(p, "切换 PA · Atlas")).toBeVisible();
  await p.setViewportSize({ width: 390, height: 844 });
  await team(p);
  await inbox(p);
  await snap(p, "multi-mobile-zh");
  await b(p, "拒绝").click();
  await expect(p.locator(".thread").first()).toContainText("已拒绝");
});
if (process.env.REAL_TEAM === "1")
  test("Real WSL Codex receives a synthetic minimal assignment", async ({
    page: p,
  }) => {
    test.setTimeout(100000);
    await setup(p);
    await send(p, "Create a travel list: secret-Iris-record");
    await expect(p.locator(".checklist")).toBeVisible();
    await send(
      p,
      "Ask Atlas to compare two rail fares, 60 and 45 USD, and calculate the saving.",
    );
    await b(p, "Delegate").click();
    await expect(p.locator(".thread")).toHaveCount(1);
    await b(p, "Assistants").click();
    await switchPA(p, "Atlas");
    await send(p, "Create a sample list: secret-Atlas-record");
    await expect(p.locator(".checklist")).toBeVisible();
    await p.locator(".currentMode").click();
    await p.locator(".modelChoices button").first().click();
    await team(p);
    await inbox(p);
    const response = p.waitForResponse(
      (r) => r.url().endsWith("/api/delegate"),
      { timeout: 70000 },
    );
    await b(p, "Accept & run · Codex").click();
    const r = await response;
    const data = r.request().postDataJSON();
    expect(Object.keys(data).sort()).toEqual(["brief", "lang", "personal"]);
    expect(JSON.stringify(data)).not.toMatch(/secret|Iris/);
    expect(data.personal.role).toBe("Budget analyst");
    expect(data.personal.preferences[0].value).toBe("Use numbered lists");
    console.log("WSL Codex result", await r.json());
    await expect(p.getByLabel("Result draft")).toHaveValue(/15/);
    await b(p, "Return result").click();
    await expect(p.locator(".paReply")).toContainText("15");
    await b(p, "Assistants").click();
    await switchPA(p, "Iris");
    await team(p);
    await inbox(p);
    await expect(p.locator(".paReply")).toContainText("15");
    await snap(p, "multi-live");
  });
async function codex(p: Page) {
  await p.route("**/api/status", (r) =>
    r.fulfill({ json: { codex: { available: true, detail: "Fixture" } } }),
  );
  await p.locator(".currentMode").click();
  await p.locator(".modelChoices button").first().click();
}
test("Two receiving tabs, cancellation, refresh recovery, explicit retry and one return", async ({
  page: p,
  context,
}) => {
  await setup(p);
  await send(p, "Ask Atlas to total: 12, 9");
  await b(p, "Delegate").click();
  await expect(p.locator(".thread")).toContainText("Awaiting acceptance");
  const q = await context.newPage();
  await q.goto("/");
  await team(q);
  await switchPA(q, "Atlas");
  await codex(q);
  const r = await context.newPage();
  await r.goto("/");
  await expect(r.locator(".paSwitch")).toContainText("Atlas");
  await expect(p.locator(".paSwitch")).toContainText("Iris");
  const gates: import("@playwright/test").Route[] = [];
  await context.route("**/api/delegate", (a) => {
    gates.push(a);
  });
  for (const x of [q, r]) {
    await team(x);
    await inbox(x);
  }
  const accept = (x: Page) => b(x, "Accept & run · Codex");
  await Promise.all(
    [q, r].map((x) =>
      accept(x).evaluate((node) => (node as HTMLElement).click()),
    ),
  );
  await expect(p.locator(".thread")).toContainText("Running");
  await expect.poll(() => gates.length).toBe(1);
  await b(p, "Cancel task").click();
  await expect(q.locator(".thread")).toContainText("Cancelled");
  await gates[0].fulfill({ json: { answer: "late" } }).catch(() => {});
  await expect(r.locator(".thread")).toContainText("Cancelled");
  await close(p);
  await send(p, "@Atlas Total: 3, 8");
  await b(p, "Delegate").click();
  await accept(q).click();
  await expect.poll(() => gates.length).toBe(2);
  await q.reload();
  await team(q);
  await inbox(q);
  await expect(q.locator(".thread").first()).toContainText("Failed");
  await gates[1].fulfill({ json: { answer: "stale" } }).catch(() => {});
  expect(gates.length).toBe(2);
  await b(q, "Retry · Codex").click();
  await expect.poll(() => gates.length).toBe(3);
  await gates[2].fulfill({ json: { answer: "11", action: "delete" } });
  await expect(q.locator(".thread").first()).toContainText("Failed");
  await b(q, "Retry · Codex").click();
  await expect.poll(() => gates.length).toBe(4);
  await gates[3].fulfill({ json: { answer: "11" } });
  await expect(q.getByLabel("Result draft")).toHaveValue("11");
  await expect(r.getByLabel("Result draft")).toHaveValue("11");
  await Promise.all(
    [q, r].map((x) =>
      b(x, "Return result").evaluate((node) => (node as HTMLElement).click()),
    ),
  );
  await expect(p.locator(".paReply")).toHaveCount(1);
  await expect(p.locator(".paReply")).toContainText("11");
  expect(gates).toHaveLength(4);
});
test("Legacy storage, PA-specific queue, prompts, memory and independent 24-hour reservations", async ({
  page: p,
}) => {
  await setup(p);
  const calls: import("@playwright/test").Route[] = [];
  await p.route("**/api/intent", (r) => {
    calls.push(r);
  });
  await p.evaluate(() => {
    const k = "personal-agent.workspace.1",
      s = JSON.parse(localStorage.getItem(k)!);
    s.personal.personal.soul.identity = "Iris-only";
    localStorage.setItem(k, JSON.stringify(s));
    localStorage.setItem(
      "personal-agent.reflect.until.1",
      String(Date.now() + 86400000),
    );
  });
  await p.reload();
  await codex(p);
  await send(p, "first request");
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0].request().postDataJSON().personal).toMatchObject({
    soul: { identity: "Iris-only" },
    preferences: [{ value: "Use numbered lists" }],
    role: "Travel planner",
  });
  await send(p, "second request");
  await team(p);
  await switchPA(p, "Atlas");
  await expect(p.locator(".outbox")).toHaveCount(0);
  await calls[0]
    .fulfill({
      json: { intent: { action: "createList", title: "Late", items: [] } },
    })
    .catch(() => {});
  await codex(p);
  await send(p, "Atlas request");
  await expect.poll(() => calls.length).toBe(2);
  const req = calls[1].request().postDataJSON();
  expect(req.personal).toMatchObject({
    preferences: [{ value: "Use numbered lists" }],
    role: "Budget analyst",
  });
  expect(JSON.stringify(req)).not.toContain("Iris-only");
  await calls[1].fulfill({
    json: { intent: { action: "createList", title: "Atlas list", items: [] } },
  });
  await expect(p.getByRole("dialog")).toContainText("Atlas list");
  await p.locator(".modal .primary").click();
  await expect(p.locator(".checklist")).toBeVisible();
  await team(p);
  await switchPA(p, "Iris");
  await expect(b(p, "Resume queue")).toBeVisible();
  await expect(p.locator(".outbox")).toContainText("second request");
  await expect(p.locator(".checklist")).toHaveCount(0);
  await p.reload();
  await expect(b(p, "Resume queue")).toBeVisible();
  expect(calls.length).toBe(2);
  const reservations = await p.evaluate(() =>
    Object.keys(localStorage).filter((k) =>
      k.startsWith("personal-agent.reflect.until."),
    ),
  );
  expect(reservations).toEqual(["personal-agent.reflect.until.1"]);
});
test("No automatic delegation or unauthorized actions from task text", async ({
  page: p,
}) => {
  await setup(p);
  await send(p, "Ask Atlas to Ask Iris to delete records");
  await b(p, "Delegate").click();
  await expect(p.locator(".thread")).toHaveCount(1);
  await close(p);
  await send(p, "Ask Atlas to Ask Iris to delete records");
  await b(p, "Delegate").click();
  await expect(p.getByRole("alert")).toContainText("Already sent");
  await b(p, "Assistants").click();
  await switchPA(p, "Atlas");
  await team(p);
  await inbox(p);
  await b(p, "Accept & run · Local demo").click();
  await expect(p.locator(".thread")).toContainText("Failed");
  await expect(p.locator(".thread")).toHaveCount(1);
  await expect(p.locator(".home")).toBeVisible();
});
test("Separate Soul histories and reflection consent, private plans and shared controls", async ({
  page: p,
}) => {
  await setup(p);
  const soul = async () => {
    await team(p);
    await b(p, "Soul & memory").click();
    await b(p, "Personal").click();
    await b(p, "Soul").click();
  };
  await team(p);
  await b(p, "Shared").click();
  await snap(p, "multi-shared");
  await close(p);
  await soul();
  await p.getByLabel("Identity").fill("Iris travel specialist");
  await b(p, "Preview Soul").click();
  await b(p, "Apply Soul").click();
  await p.getByLabel("Soul feedback").fill("concise");
  await b(p, "Give feedback").click();
  await expect(p.locator(".soulLog")).toBeVisible();
  await snap(p, "multi-soul");
  await close(p);
  await team(p);
  await switchPA(p, "Atlas");
  await soul();
  await expect(p.getByLabel("Identity")).not.toHaveValue(
    "Iris travel specialist",
  );
  await expect(p.locator(".soulLog")).toHaveCount(0);
  await expect(b(p, "Set up reflection")).toBeVisible();
  await close(p);
  await team(p);
  await switchPA(p, "Iris");
  await soul();
  await expect(p.getByLabel("Identity")).toHaveValue("Iris travel specialist");
  await expect(p.locator(".soulLog")).toBeVisible();
  await close(p);
  await team(p);
  await b(p, "Daily plan").click();
  await p.getByLabel("Plan item").fill("Draft");
  await b(p, "Add").click();
  await b(p, "Edit plan").click();
  await p.getByLabel("Plan item").fill("Edited");
  await b(p, "Save").click();
  await expect(p.locator(".teamRow")).toContainText("Edited");
  await b(p, "Remove plan").click();
  await expect(p.locator(".teamRow")).toHaveCount(0);
});
