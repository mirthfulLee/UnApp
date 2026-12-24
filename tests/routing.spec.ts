import { test, expect, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
test.use({
  baseURL: "http://127.0.0.1:4217/",
  viewport: { width: 1350, height: 870 },
});
const examples = {
  ordinary:
    "Compare mock offers A at $40 for 45 minutes and B at $55 for 30 minutes. What is the extra cost per minute saved?",
  solo: "请单独完成，不要让其他 PA 参与。模拟报价 32 元加 18 元，与另一个报价 55 元相比，哪个更便宜？",
  missing:
    "Collaborate with a quality specialist to assess a sample batch with 3 defects per 100 against a two percent ceiling.",
  explicit:
    "Please collaborate with the cost specialist PA to compare two mock offers. A costs $25 + $12. B costs $19 + $20. Which is cheaper?",
  necessary:
    "Synthetic controls test. The lead prepared a $60 estimate for two fees ($45 and $18). Internal policy requires an independent cost check separate from the estimate's author. Does the estimate pass?",
};
async function setup(p: Page, disabled = false) {
  await p.goto("/");
  await p.evaluate((disabled) => {
    localStorage.setItem("personal-agent.model.2", "codex");
    localStorage.setItem(
      "personal-agent.directory.1",
      JSON.stringify({
        profiles: [
          {
            id: "default",
            name: "Iris",
            role: "General planner",
            ...(disabled ? { coordinate: false } : {}),
          },
          {
            id: crypto.randomUUID(),
            name: "Atlas",
            role: "Independent cost auditor",
            grants: ["budget"],
          },
          {
            id: crypto.randomUUID(),
            name: "Tempo",
            role: "Time analyst",
            grants: ["duration"],
          },
          {
            id: crypto.randomUUID(),
            name: "Scout",
            role: "Risk analyst",
            grants: ["risk"],
          },
          { id: crypto.randomUUID(), name: "Locked", role: "Quality expert" },
        ],
        shared: {},
      }),
    );
  }, disabled);
  await p.reload();
  await expect(p.locator(".paSwitch")).toContainText("Iris");
}
async function send(p: Page, text: string) {
  await p.locator("[data-pa]").fill(text);
  await p.locator("[data-pa]").press("Enter");
}
if (process.env.REAL_ROUTING === "1")
  for (const [name, text] of Object.entries(examples)) {
    test("Real WSL routing " + name, async ({ page: p }) => {
      test.setTimeout(360000);
      await setup(p);
      const start = Date.now();
      const events: { step: string; ms: number; output: any }[] = [];
      p.on("response", async (res) => {
        if (!/\/api\/(intent|coordinate)$/.test(res.url())) return;
        const q = res.request().postDataJSON();
        const entry = {
          step: q.phase ?? "intent",
          ms: Date.now() - start,
          output: await res.json(),
        };
        events.push(entry);
        console.log(name, JSON.stringify(entry));
      });
      await send(p, text);
      await expect(
        p
          .locator(
            ".decision,.coord .rejected,.composerWrap:not(:has(.sendTools button[aria-label='Stop generating'])) .response",
          )
          .first(),
      ).toBeVisible({ timeout: 335000 });
      await expect.poll(() => events.length).toBeGreaterThan(0);
      await p.screenshot({ path: "evidence/routing-" + name + ".png" });
      writeFileSync(
        "evidence/routing-" + name + ".json",
        JSON.stringify({ name, text, events }, null, 2),
      );
      const team = name === "explicit" || name === "necessary";
      expect(events.map((x) => x.step)).toEqual(
        team ? ["intent", "plan", "work", "combine"] : ["intent"],
      );
      await expect(p.locator(".decision")).toBeVisible();
      if (team)
        await expect(p.locator(".routingNote")).toContainText(
          name === "explicit"
            ? "Collaboration requested"
            : "Why involve specialists",
        );
      if (name === "missing")
        await expect(p.locator(".routingNote")).toContainText(
          "No matching authorized specialist",
        );
    });
  }
