import { test, expect, type Page } from "@playwright/test";
import type { Advice } from "../src/routing.ts";
test.use({ baseURL: "http://127.0.0.1:4217/" });
const rationale =
  "The estimate author cannot also provide its independent cost review.";
const goal =
  "The estimate author cannot self-certify. Audit two sums of $45 and $18.";
const lead: Advice = {
  action: "answer",
  title: "Estimate",
  answer: "The total is $63.",
  basis: "independent_review",
  evidence: "cannot self-certify",
  reason: rationale,
  skills: ["budget"],
};
const rows = [{ ref: 1, value: 63, detail: "45 + 18" }];
async function run(
  p: Page,
  text: string,
  intent: Advice,
  opts: {
    manual?: boolean;
    decline?: boolean;
    zh?: boolean;
    noGrants?: boolean;
  } = {},
) {
  const calls: string[] = [];
  await p.goto("/");
  await p.evaluate((opts) => {
    localStorage.removeItem("personal-agent.workspace.1");
    localStorage.setItem("personal-agent.model.2", "codex");
    if (opts.zh) localStorage.setItem("personal-agent.language.1", "zh");
    const profiles = [
      {
        id: "default",
        name: "Lead",
        role: "Planner",
        coordinate: !opts.manual,
      },
      {
        id: crypto.randomUUID(),
        name: "Fin",
        role: "Cost accountant",
        grants: ["budget", "quality"],
      },
      {
        id: crypto.randomUUID(),
        name: "Editor",
        role: "Editor",
        grants: ["quality"],
      },
      {
        id: crypto.randomUUID(),
        name: "Atlas",
        role: "Logistics",
        grants: ["duration"],
      },
    ];
    localStorage.setItem(
      "personal-agent.directory.1",
      JSON.stringify({
        profiles: opts.noGrants ? profiles.slice(0, 1) : profiles,
        shared: { style: "PRIVATE_STYLE" },
      }),
    );
  }, opts);
  await p.reload();
  await p.route("**/api/intent", async (route) => {
    const q = route.request().postDataJSON();
    expect(q).not.toHaveProperty("available");
    expect(JSON.stringify(q)).not.toMatch(/Fin|Atlas|Editor/);
    calls.push("intent");
    await route.fulfill({ json: { intent } });
  });
  await p.route("**/api/coordinate", async (route) => {
    const q = route.request().postDataJSON();
    calls.push(q.phase);
    expect(JSON.stringify(q)).not.toMatch(
      /PRIVATE_STYLE|PRIVATE_ANSWER|Editor|Atlas|quality|personal|preferences/,
    );
    expect(q).not.toHaveProperty("reason");
    if (q.phase === "plan") {
      await expect(p.locator(".coord .routingNote")).toContainText(
        intent.reason,
      );
      expect(q.available).toEqual([
        { name: "Fin", role: "Cost accountant", grants: ["budget"] },
      ]);
      expect(q.mandate).toEqual({ basis: intent.basis, skills: ["budget"] });
      await route.fulfill({
        json: opts.decline
          ? {
              route: "solo",
              title: "Decline",
              answer: "No match",
              steps: [],
              subjects: [],
            }
          : {
              route: "team",
              title: "Audit",
              answer: "",
              subjects: ["Sum"],
              steps: [
                {
                  skill: "budget",
                  pa: "Fin",
                  brief: "Add 45 and 18",
                  after: [],
                },
              ],
            },
      });
    } else if (q.phase === "work") {
      expect(q).not.toHaveProperty("goal");
      await route.fulfill({ json: { metric: "Total", unit: "USD", rows } });
    } else
      await route.fulfill({
        json: { ranking: [1], answer: "The reviewed total is $63." },
      });
  });
  await p.locator("[data-pa]").fill(text);
  await p.locator("[data-pa]").press("Enter");
  await expect(p.locator(".decision")).toBeVisible();
  return calls;
}
test("Three granted PAs and a legacy enabled lead do not add a planner call to a comparison", async ({
  page: p,
}) => {
  const calls = await run(p, "Compare two offers by budget, time and risk", {
    ...lead,
    basis: "solo",
    skills: [],
    reason: "",
    evidence: "",
  });
  expect(calls).toEqual(["intent"]);
  await expect(p.locator(".decision .verdict")).toContainText("Baseline answer.");
  await expect(p.locator(".decision")).not.toContainText("Independent answer");
  await expect(p.locator(".decision")).not.toContainText("Codex ×");
});
test("Solo instructions veto conflicting collaboration suggestions in both languages", async ({
  page: p,
}) => {
  for (const veto of [
    "Please work alone, no delegation.",
    "请单独处理，不要分工。",
  ]) {
    const calls = await run(p, veto + " " + goal, {
      ...lead,
      basis: "requested",
    });
    expect(calls).toEqual(["intent"]);
    await p.unrouteAll();
  }
});
test("Explicit collaboration runs only the authorized subset, with rationale", async ({
  page: p,
}) => {
  const calls = await run(p, "Use another PA for a second opinion. " + goal, {
    ...lead,
    basis: "requested",
    evidence: "Use another PA",
    answer: "PRIVATE_ANSWER",
  });
  expect(calls).toEqual(["intent", "plan", "work", "combine"]);
  await expect(p.locator(".routingNote")).toContainText(
    "Collaboration requested",
  );
});
test("Necessary independent review is explained during work and after reload", async ({
  page: p,
}) => {
  const calls = await run(p, goal, lead);
  expect(calls).toEqual(["intent", "plan", "work", "combine"]);
  await p.reload();
  await expect(p.locator(".routingNote")).toContainText(rationale);
  await expect(p.locator(".decision .verdict")).toContainText("Combined recommendation.");
});
test("Uncertain rationale or invented evidence cannot trigger a planner", async ({
  page: p,
}) => {
  for (const patch of [{ reason: "" }, { evidence: "made up" }]) {
    const calls = await run(p, goal, { ...lead, ...patch });
    expect(calls).toEqual(["intent"]);
    await expect(p.locator(".routingNote")).toContainText("unclear");
    await p.unrouteAll();
  }
});
test("Missing skill, no grants and disabled lead each explain independent fallback", async ({
  page: p,
}) => {
  const a = { ...lead, basis: "requested" as const };
  expect(await run(p, goal, { ...a, skills: ["risk"] }, { zh: true })).toEqual([
    "intent",
  ]);
  await expect(p.locator(".routingNote")).toContainText("没有符合要求");
  await p.unrouteAll();
  await p.evaluate(() => localStorage.removeItem("personal-agent.language.1"));
  expect(await run(p, goal, a, { noGrants: true })).toEqual(["intent"]);
  await expect(p.locator(".routingNote")).toContainText("No matching");
  await p.unrouteAll();
  expect(await run(p, goal, a, { manual: true })).toEqual(["intent"]);
  await expect(p.locator(".routingNote")).toContainText("disabled");
});
test("A second-pass refusal falls back to the lead without a second intent", async ({
  page: p,
}) => {
  const calls = await run(p, goal, lead, { decline: true });
  expect(calls).toEqual(["intent", "plan"]);
  await expect(p.locator(".routingNote")).toContainText("No suitable");
  await expect(p.locator(".decision")).toContainText(lead.answer);
});
