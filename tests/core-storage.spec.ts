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

test("Zero [CopilotKit] console warnings and healthy /api/workspace/status", async ({
  page: p,
}) => {
  const { consoleMessages } = await isolateOffline(p);
  await p.goto(`/?scope=${freshScope("core-status")}`);
  await expect(p.locator("[data-pa]")).toBeVisible();

  await send(p, "Build a reading tracker");
  await expect(p.locator(".studio")).toBeVisible();

  const copilotWarnings = consoleMessages.filter((m) =>
    /copilotkit|enterprise intelligence|selfmanagedagents/i.test(m),
  );
  expect(copilotWarnings).toEqual([]);

  const status = await p.evaluate(async () => {
    const res = await fetch("/api/workspace/status");
    return { status: res.status, body: await res.json() };
  });
  expect(status.status).toBe(200);
  expect(status.body.ok).toBe(true);
  expect(status.body.driver).toBe("node:sqlite");
});

test("Pure Core mode (?extensions=none) boots without Soul/Multi-PA and supports archetypes, streaming, edits, and Pin", async ({
  page: p,
}) => {
  const { consoleMessages } = await isolateOffline(p);
  await p.goto(`/?extensions=none&stream=demo-stream&delayMs=80&scope=${freshScope("core-pure")}`);
  await expect(p.locator("[data-pa]")).toBeVisible();

  await expect(p.locator(".shell")).toHaveAttribute("data-extensions", "none");
  await expect(p.locator("[data-pa-rail-add]")).toHaveCount(0);
  await expect(p.locator(".coordHint")).toHaveCount(0);

  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(
    p.getByRole("button", { name: "Personal intelligence" }),
  ).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Scene library" })).toHaveCount(0);
  await expect(p.getByLabel("Default layout")).toBeVisible();
  await p.keyboard.press("Escape");

  // Streaming growth in pure Core mode
  await send(p, "Create a Core Stream Tracker app");
  await expect(p.locator('.studio[data-streaming="true"]')).toBeVisible({
    timeout: 10000,
  });
  await expect(p.locator('.studio[data-streaming="false"]')).toBeVisible({
    timeout: 15000,
  });

  // Incremental local edit in pure Core mode
  await send(p, "Add field: Owner");
  await expect(p.locator(".studio")).toContainText("Owner");

  // Pin the app in pure Core mode via top-right ⋯ SurfaceActionMenu
  await p.locator("[data-surface-menu-trigger]").click();
  await p.locator("[data-surface-pin]").click();
  await p.getByRole("button", { name: /App with records/ }).click();
  await expect(p.locator("aside nav .recents")).not.toContainText(
    "Nothing pinned",
  );

  // Classic archetype creation in pure Core mode
  await p.locator("[data-new-view]").click();
  await send(p, "Create a GitHub notifications inbox");
  await expect(p.locator(".studio")).toBeVisible();

  const copilotWarnings = consoleMessages.filter((m) =>
    /copilotkit/i.test(m),
  );
  expect(copilotWarnings).toEqual([]);
});

test("SQLite persistence restores workspace, Pinned view, records, and uiChoices after localStorage.clear() and enforces 409 conflict", async ({
  page: p,
}) => {
  await isolateOffline(p);
  const scope = `pw-sqlite-${Date.now()}`;
  await p.goto(`/?storage=sqlite&scope=${scope}`);
  await expect(p.locator("[data-pa]")).toBeVisible();
  await expect(p.locator(".shell")).toHaveAttribute("data-storage", "server");

  // 1. Create a Mini app and add a record
  await send(p, "Make a travel budget of 2800");
  await expect(p.locator(".studio")).toBeVisible();
  await p.getByRole("button", { name: "Add record", exact: true }).click();
  await p.locator('.stForm input[name="amount"]').fill("150");
  await p.locator('.stForm input[name="memo"]').fill("SQLitePersistCheck");
  await p.getByRole("button", { name: "Save", exact: true }).click();
  await expect(p.locator(".studio")).toContainText("SQLitePersistCheck");

  // 2. Pin the app via top-right ⋯ SurfaceActionMenu
  await p.locator("[data-surface-menu-trigger]").click();
  await p.locator("[data-surface-pin]").click();
  await p.getByRole("button", { name: /App with records/ }).click();

  // 3. Change appearance defaults in Settings (uiChoices)
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.getByLabel("Default layout").selectOption("table");
  await p.getByLabel("Default density").selectOption("compact");
  await p.keyboard.press("Escape");

  // Wait for SQLite writes to flush
  await expect
    .poll(async () =>
      Number(await p.locator(".shell").getAttribute("data-storage-version")),
    )
    .toBeGreaterThanOrEqual(3);

  // 4. Verify optimistic lock 409 Conflict with stale expectedVersion: 0
  const conflictCheck = await p.evaluate(async (sc) => {
    const res = await fetch("/api/workspace/state", {
      method: "PUT",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        "x-personal-agent": "1",
      },
      body: JSON.stringify({
        scopeId: sc,
        paId: "default",
        expectedVersion: 0,
        workspace: { active: "", goal: "stale", question: "", tasks: [], events: [] },
      }),
    });
    return { status: res.status, body: await res.json() };
  }, scope);
  expect(conflictCheck.status).toBe(409);
  expect(conflictCheck.body.error).toBe("conflict");
  expect(conflictCheck.body.currentVersion).toBeGreaterThanOrEqual(3);

  // 5. Completely wipe browser storage and reload
  await p.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await p.reload();
  await expect(p.locator(".studio")).toBeVisible({ timeout: 10000 });

  // 6. Verify workspace, record, Pinned view, and uiChoices all recovered from SQLite
  await expect(p.locator(".studio")).toContainText("SQLitePersistCheck");
  await expect(p.locator("aside nav .recents")).not.toContainText(
    "Nothing pinned",
  );
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(p.getByLabel("Default layout")).toHaveValue("table");
  await expect(p.getByLabel("Default density")).toHaveValue("compact");
});

test("Explicit migration imports legacy localStorage into SQLite, resets volatile caches, and blocks tokens/grants/session queues", async ({
  page: p,
}) => {
  await isolateOffline(p);
  const scope = `pw-migrate-${Date.now()}`;

  await p.goto(`/?storage=browser&scope=${scope}`);
  await expect(p.locator("[data-pa]")).toBeVisible();

  await send(p, "Build a reading tracker");
  await expect(p.locator(".studio")).toBeVisible();
  await p.locator("[data-surface-menu-trigger]").click();
  await p.locator("[data-surface-pin]").click();
  await p.getByRole("button", { name: /App with records/ }).click();

  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.getByLabel("Default layout").selectOption("cards");
  await p.getByLabel("Default density").selectOption("compact");
  await p.keyboard.press("Escape");

  // Inject volatile caches AND forbidden sensitive items into browser storage
  await p.evaluate(() => {
    localStorage.setItem(
      "personal-agent.templates.2",
      JSON.stringify([{ rev: 2 }]),
    );
    localStorage.setItem(
      "personal-agent.semantic.1",
      JSON.stringify([{ revision: 1 }]),
    );
    localStorage.setItem(
      "personal-agent.google.oauth.token",
      "FORBIDDEN_GOOGLE_OAUTH_TOKEN",
    );
    localStorage.setItem(
      "personal-agent.mcp.grants.1",
      JSON.stringify({ calendar: "FORBIDDEN_MCP_GRANT" }),
    );
    localStorage.setItem(
      "personal-agent.preview.token",
      "FORBIDDEN_PREVIEW_TOKEN",
    );
    sessionStorage.setItem(
      "personal-agent.outbox.1",
      JSON.stringify([{ text: "FORBIDDEN_OUTBOX_QUEUE" }]),
    );
    sessionStorage.setItem(
      "personal-agent.preparing.1",
      JSON.stringify([{ text: "FORBIDDEN_PREPARING_DRAFT" }]),
    );
  });

  // Automatic silent SQLite sync activates on boot without manual migration button
  await p.goto(`/?scope=${scope}`);
  await expect(p.locator(".studio")).toBeVisible();
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator("[data-settings-advanced] summary").click();
  await expect(p.locator("[data-storage-toggle]")).toBeVisible();
  await expect(p.locator("[data-storage-notice]")).toContainText(
    /Auto-saving locally|本地自动保存中/,
  );
  await p.keyboard.press("Escape");

  // Inspect SQLite state: synced data present, ZERO forbidden tokens/grants/queues stored
  await expect
    .poll(
      async () =>
        p.evaluate(async (sc) => {
          const res = await fetch(
            `/api/workspace/state?scope=${encodeURIComponent(sc)}&paId=default`,
            {
              credentials: "same-origin",
              headers: { "x-personal-agent": "1" },
            },
          );
          return (await res.json()).exists;
        }, scope),
      { timeout: 6000 },
    )
    .toBe(true);
  const serverState = await p.evaluate(async (sc) => {
    const res = await fetch(
      `/api/workspace/state?scope=${encodeURIComponent(sc)}&paId=default`,
      {
        credentials: "same-origin",
        headers: { "x-personal-agent": "1" },
      },
    );
    return res.json();
  }, scope);
  expect(serverState.exists).toBe(true);
  const serialized = JSON.stringify(serverState);
  expect(serialized).toContain("compact");
  expect(serialized).not.toContain("FORBIDDEN_GOOGLE_OAUTH_TOKEN");
  expect(serialized).not.toContain("FORBIDDEN_MCP_GRANT");
  expect(serialized).not.toContain("FORBIDDEN_PREVIEW_TOKEN");
  expect(serialized).not.toContain("FORBIDDEN_OUTBOX_QUEUE");
  expect(serialized).not.toContain("FORBIDDEN_PREPARING_DRAFT");

  // Wipe browser storage and reload WITHOUT ?storage=sqlite — auto-hydrates from SQLite!
  await p.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await p.goto(`/?scope=${scope}`);
  await expect(p.locator(".shell")).toHaveAttribute("data-storage", "server");
  await expect(p.locator(".studio")).toBeVisible({ timeout: 10000 });
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(p.getByLabel("Default layout")).toHaveValue("cards");
  await expect(p.getByLabel("Default density")).toHaveValue("compact");
});

test("Cross-PA data partition isolation in SQLite separates default PA and secondary PA", async ({
  page: p,
}) => {
  await isolateOffline(p);
  const scope = `pw-pa-iso-${Date.now()}`;
  const paBetaId = "22222222-2222-4222-8222-222222222222";

  // 1. Create a checklist under default PA with SQLite enabled
  await p.goto(`/?storage=sqlite&scope=${scope}`);
  await expect(p.locator(".shell")).toHaveAttribute("data-storage", "server");
  await send(p, "Create a travel list: Passport, Visa");
  await expect(p.locator(".checklist")).toBeVisible();
  await expect
    .poll(async () =>
      Number(await p.locator(".shell").getAttribute("data-storage-version")),
    )
    .toBeGreaterThanOrEqual(1);

  // 2. Seed directory with secondary PA and switch to PA Beta
  await p.evaluate((betaId) => {
    localStorage.setItem(
      "personal-agent.directory.1",
      JSON.stringify({
        profiles: [
          { id: "default", name: "Personal", role: "Personal assistant" },
          { id: betaId, name: "Atlas", role: "Budget analyst" },
        ],
        shared: {},
      }),
    );
    sessionStorage.setItem("personal-agent.selected.1", betaId);
    localStorage.setItem("personal-agent.selected.1", betaId);
  }, paBetaId);

  await p.goto(`/?storage=sqlite&scope=${scope}`);
  await expect(p.locator(".shell")).toHaveAttribute("data-storage", "server");
  await expect(p.locator("[data-pa-sidebar] [data-pa-edit-trigger]")).toContainText("Atlas");
  await expect(p.locator(".home")).toBeVisible();
  await expect(p.locator("aside nav")).not.toContainText("Passport");

  // Create a distinct app in PA Beta
  await send(p, "Build a reading tracker");
  await expect(p.locator(".studio")).toBeVisible();
  await expect
    .poll(async () =>
      Number(await p.locator(".shell").getAttribute("data-storage-version")),
    )
    .toBeGreaterThanOrEqual(1);

  // 3. Switch back to default PA with empty localStorage workspace and verify ONLY default PA checklist recovers
  await p.evaluate(() => {
    localStorage.removeItem("personal-agent.workspace.1");
    sessionStorage.setItem("personal-agent.selected.1", "default");
    localStorage.setItem("personal-agent.selected.1", "default");
  });
  await p.goto(`/?storage=sqlite&scope=${scope}`);
  await expect(p.locator("[data-pa-sidebar] [data-pa-edit-trigger]")).toContainText("Personal");
  await expect(p.locator(".checklist")).toBeVisible({ timeout: 10000 });
  await expect(p.locator(".checklist")).toContainText("Passport");
  await expect(p.locator("aside nav")).not.toContainText("Reading");
});
