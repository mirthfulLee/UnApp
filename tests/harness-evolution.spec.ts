import { test, expect, type Page } from "@playwright/test";
import { freshScope, TEST_ORIGIN } from "./testOrigin.ts";

const origin = TEST_ORIGIN;
test.use({ baseURL: origin, viewport: { width: 1420, height: 960 } });
test.describe.configure({ mode: "serial" });

const send = async (p: Page, text: string) => {
  await p.locator("[data-pa]").fill(text);
  await p.locator(".composer .send").click();
};

async function isolateOffline(p: Page) {
  const consoleMessages: string[] = [];
  p.on("pageerror", (e) => {
    throw e;
  });
  p.on("console", (msg) => {
    consoleMessages.push(msg.text());
  });
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== origin) return r.abort();
    return r.continue();
  });
  return { consoleMessages };
}

test("Harness Self-Evolution E2E: repeated corrections -> Shadow Replay -> runtime behavior change -> surgical Forget rollback", async ({
  page: p,
}) => {
  await isolateOffline(p);
  await p.goto(`/?extensions=harness-evolution&scope=${freshScope("harness-e2e")}`);
  await expect(p.locator("[data-pa]")).toBeVisible();
  await expect(p.locator(".shell")).toHaveAttribute(
    "data-extensions",
    "harness-evolution",
  );

  // Task 1: create inbox, manually patch to table layout + add Reviewer field
  await send(p, "Create a GitHub notifications inbox");
  await expect(p.locator(".studio h1")).toHaveText("GitHub Notifications");
  await expect(p.getByLabel("Record layout")).toHaveValue("cards");
  await send(p, "Switch to table layout and add a Reviewer field");
  await expect(p.getByLabel("Record layout")).toHaveValue("table");

  // Task 2: create another inbox, repeat the exact same manual correction
  await p.locator("[data-new-view]").click();
  await send(p, "Create a new support inbox");
  await expect(p.locator(".studio h1")).toHaveText("Support Queue");
  await expect(p.getByLabel("Record layout")).toHaveValue("cards");
  await send(p, "Switch to table layout and add a Reviewer field");
  await expect(p.getByLabel("Record layout")).toHaveValue("table");

  // Open lazy-loaded HarnessPanel from Settings -> Personalization -> Advanced details
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator('[data-settings-tab-btn="personalization"]').click();
  await p.locator("[data-personalization-advanced] summary").click();
  await p.locator('[data-open-harness="true"]').click();
  await expect(p.locator('[data-harness-panel="true"]')).toBeVisible();
  await expect(p.locator("[data-harness-trace-count]")).toContainText("2 / 40");

  // Trigger offline Shadow Replay evolution
  await p.locator('[data-harness-run="true"]').click();
  await expect(p.locator('[data-harness-notice="true"]')).toContainText(
    "Shadow Replay verified and applied 1 proposal(s)",
  );

  const activeEntry = p.locator('[data-harness-status="active"]').first();
  await expect(activeEntry).toBeVisible();
  await expect(activeEntry.locator("[data-harness-cue]")).toContainText("inbox");
  await expect(activeEntry.locator("[data-harness-lesson]")).toContainText("table");
  await expect(activeEntry.locator("[data-harness-lesson]")).toContainText("Reviewer");
  await expect(activeEntry.locator("[data-harness-evidence]")).toContainText("PASS");
  await p.keyboard.press("Escape");

  // Task 3: same intent class now hits table layout + Reviewer field in ONE step!
  await p.locator("[data-new-view]").click();
  await send(p, "Create another mail inbox");
  await expect(p.locator(".studio h1")).toHaveText("Mail Triage");
  await expect(p.getByLabel("Record layout")).toHaveValue("table");
  await p.getByRole("button", { name: "Add record" }).click();
  await expect(p.locator('.stForm label', { hasText: "Reviewer" })).toBeVisible();
  await p.keyboard.press("Escape");

  // Open HarnessPanel via Command Palette (Ctrl+K / Meta+K) and click Forget
  await p.getByRole("button", { name: "Command palette" }).click();
  await p.locator(".cmdSearch input").fill("Adaptive");
  await p.keyboard.press("Enter");
  await expect(p.locator('[data-harness-panel="true"]')).toBeVisible();

  await p.locator("[data-harness-forget]").first().click();
  await expect(p.locator('[data-harness-status="forgotten"]').first()).toBeVisible();
  await expect(p.locator("[data-harness-active-count]")).toHaveText("0");
  await p.keyboard.press("Escape");

  // Task 4: after Forget, creating an inbox reverts to factory baseline (cards, no Reviewer field)
  await p.locator("[data-new-view]").click();
  await send(p, "Create another support inbox");
  await expect(p.locator(".studio h1")).toHaveText("Support Queue");
  await expect(p.getByLabel("Record layout")).toHaveValue("cards");
  await p.getByRole("button", { name: "Add record" }).click();
  await expect(p.locator('.stForm label', { hasText: "Reviewer" })).toHaveCount(0);
});

test("SQLite persistence (?storage=sqlite) restores Harness ledger and effective rules after localStorage.clear()", async ({
  page: p,
}) => {
  await isolateOffline(p);
  const scope = `w8-sqlite-${Date.now()}`;
  const url = `/?storage=sqlite&scope=${scope}&extensions=harness-evolution`;
  await p.goto(url);
  await expect(p.locator(".shell")).toHaveAttribute("data-storage", "server");

  // Repeat 2 consistent corrections on inbox
  await send(p, "Create a GitHub notifications inbox");
  await expect(p.locator(".studio")).toBeVisible();
  await send(p, "Switch to table layout and add a Tag field");
  await expect(p.getByLabel("Record layout")).toHaveValue("table");

  await p.locator("[data-new-view]").click();
  await send(p, "Create a new support inbox");
  await expect(p.locator(".studio")).toBeVisible();
  await send(p, "Switch to table layout and add a Tag field");
  await expect(p.getByLabel("Record layout")).toHaveValue("table");

  // Run Shadow Replay -> persisted to SQLite
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator('[data-settings-tab-btn="personalization"]').click();
  await p.locator("[data-personalization-advanced] summary").click();
  await p.locator('[data-open-harness="true"]').click();
  await p.locator('[data-harness-run="true"]').click();
  await expect(p.locator('[data-harness-status="active"]')).toHaveCount(1);
  await p.keyboard.press("Escape");

  // Wait briefly for async PUT /api/workspace/state to settle in SQLite
  await expect
    .poll(async () => {
      return await p.evaluate(async (sc) => {
        const res = await fetch(`/api/workspace/state?scope=${sc}`, {
          headers: { "x-personal-agent": "1" },
        });
        const data = await res.json();
        return data?.harness?.effectiveSpec?.l1?.archetypeCueRules?.length ?? 0;
      }, scope);
    })
    .toBe(1);

  // Wipe browser localStorage completely and reload under ?storage=sqlite
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await expect(p.locator(".shell")).toHaveAttribute("data-storage", "server");

  // Verify ledger & active count restored from SQLite
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator('[data-settings-tab-btn="personalization"]').click();
  await p.locator("[data-personalization-advanced] summary").click();
  await p.locator('[data-open-harness="true"]').click();
  await expect(p.locator('[data-harness-status="active"]')).toHaveCount(1);
  await expect(p.locator("[data-harness-active-count]")).toHaveText("1");
  await p.keyboard.press("Escape");

  // Verify restored active rule still takes effect at runtime
  await p.locator("[data-new-view]").click();
  await send(p, "Create another mail inbox");
  await expect(p.getByLabel("Record layout")).toHaveValue("table");
  await p.getByRole("button", { name: "Add record" }).click();
  await expect(p.locator('.stForm label', { hasText: "Tag" })).toBeVisible();
});

test("Pure Core mode (?extensions=none) does not mount Harness extension and logs zero errors", async ({
  page: p,
}) => {
  const { consoleMessages } = await isolateOffline(p);
  await p.goto(`/?extensions=none&scope=${freshScope("harness-none")}`);
  await expect(p.locator("[data-pa]")).toBeVisible();
  await expect(p.locator(".shell")).toHaveAttribute("data-extensions", "none");

  // Settings -> Personalization tab has no Harness evolution button
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator('[data-settings-tab-btn="personalization"]').click();
  await expect(p.locator('[data-open-harness="true"]')).toHaveCount(0);
  await p.keyboard.press("Escape");

  // Command palette has no Harness evolution entry
  await p.getByRole("button", { name: "Command palette" }).click();
  await p.locator(".cmdSearch input").fill("Harness");
  await expect(p.locator(".cmdList button")).toHaveCount(0);
  await p.keyboard.press("Escape");

  // Normal archetype & edit still works cleanly without recording harness storage
  await send(p, "Create a GitHub notifications inbox");
  await expect(p.locator(".studio h1")).toHaveText("GitHub Notifications");
  await send(p, "Switch to table layout");
  await expect(p.getByLabel("Record layout")).toHaveValue("table");

  const storedHarness = await p.evaluate(() =>
    localStorage.getItem("personal-agent.harness.1"),
  );
  expect(storedHarness).toBeNull();
  const errorLogs = consoleMessages.filter((m) => /error|uncaught/i.test(m));
  expect(errorLogs).toEqual([]);
});
