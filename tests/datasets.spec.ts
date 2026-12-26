import { test, expect, type Page } from "@playwright/test";
import { freshScope, TEST_ORIGIN } from "./testOrigin.ts";

test.use({
  baseURL: TEST_ORIGIN,
  viewport: { width: 1440, height: 1040 },
});

const button = (p: Page, name: string | RegExp) =>
  p.getByRole("button", { name, exact: typeof name === "string" });

async function send(p: Page, text: string, fresh = true) {
  if (fresh) await p.locator("[data-new-view]").click();
  await p.locator("[data-pa]").fill(text);
  await p.locator("[data-pa]").press("Enter");
}

const saved = (p: Page) =>
  p.evaluate(() =>
    JSON.parse(localStorage.getItem("personal-agent.workspace.1")!),
  );

test.beforeEach(async ({ page: p }) => {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/*", (r) => {
    const url = new URL(r.request().url());
    if (url.origin !== TEST_ORIGIN) return r.abort();
    return r.continue();
  });
  await p.goto(`/?scope=${freshScope("ds")}`);
  await p.locator("[data-new-view]").waitFor();
});

test("Explorer Dataset hydration & local fault tolerance preserve filter, layout, and prior snapshot on same readKey", async ({
  page: p,
}) => {
  let attempt = 0;
  await p.route("**/api/mcp", async (r) => {
    const body = r.request().postDataJSON();
    if (body?.action?.op === "lookup" && body?.action?.tool === "repositories") {
      attempt++;
      if (attempt === 1) {
        return r.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            value: {
              at: "2026-12-20T10:00:00.000Z",
              items: [
                {
                  name: "acme/alpha-agent",
                  description: "Alpha autonomous agent",
                  language: "TypeScript",
                  stars: 5200,
                  forks: 410,
                  pushed: "2026-12-19T08:00:00.000Z",
                },
                {
                  name: "acme/beta-runner",
                  description: "Beta workflow runner",
                  language: "Python",
                  stars: 3100,
                  forks: 220,
                  pushed: "2026-12-18T08:00:00.000Z",
                },
              ],
            },
          }),
        });
      }
      if (attempt === 2) {
        return r.fulfill({
          contentType: "application/json",
          body: JSON.stringify({ problem: "Upstream rate limit" }),
        });
      }
      return r.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          value: {
            at: "2026-12-20T10:05:00.000Z",
            items: [
              {
                name: "acme/alpha-agent",
                description: "Alpha autonomous agent v2",
                language: "TypeScript",
                stars: 5400,
                forks: 430,
                pushed: "2026-12-20T09:50:00.000Z",
              },
              {
                name: "acme/alpha-sdk",
                description: "Alpha SDK",
                language: "TypeScript",
                stars: 1800,
                forks: 90,
                pushed: "2026-12-20T09:30:00.000Z",
              },
            ],
          },
        }),
      });
    }
    return r.continue();
  });

  await send(p, "Track popular AI agent projects on GitHub");
  const explore = p.locator('.explore[data-dataset-id="discover:live:repos"]');
  await expect(explore).toHaveAttribute("data-dataset-status", "ready");
  const rev1 = Number(await explore.getAttribute("data-dataset-rev"));
  expect(rev1).toBeGreaterThanOrEqual(1);
  await expect(p.locator(".repos article")).toHaveCount(2);

  // User enters a filter and switches to list layout (ViewState).
  const filterInput = p.getByLabel("Filter projects");
  await filterInput.fill("alpha");
  await button(p, "List").click();
  await expect(p.locator(".repos.list article")).toHaveCount(1);
  await expect(p.locator(".repos.list article").first()).toContainText(
    "acme/alpha-agent",
  );

  // Trigger a failing refresh under the same readKey: old data + filter + layout must survive.
  await button(p, "Refresh").click();
  await expect(explore).toHaveAttribute("data-dataset-status", "error");
  const rev2 = Number(await explore.getAttribute("data-dataset-rev"));
  expect(rev2).toBeGreaterThan(rev1);
  await expect(p.getByRole("alert").first()).toBeVisible();
  await expect(filterInput).toHaveValue("alpha");
  await expect(p.locator(".repos.list article")).toHaveCount(1);
  await expect(p.locator(".repos.list article").first()).toContainText(
    "acme/alpha-agent",
  );

  // Recover with a third refresh: new data hydrates while keeping ViewState intact.
  await button(p, "Refresh").click();
  await expect(explore).toHaveAttribute("data-dataset-status", "ready");
  const rev3 = Number(await explore.getAttribute("data-dataset-rev"));
  expect(rev3).toBeGreaterThan(rev2);
  await expect(filterInput).toHaveValue("alpha");
  await expect(p.locator(".repos.list article")).toHaveCount(2);
});

test("Flow per-block hydration, local fault tolerance, and immediate MCP revocation clearing", async ({
  page: p,
}) => {
  let failInboxOnce = false;
  await p.route("**/api/mcp", async (r) => {
    const body = r.request().postDataJSON();
    if (
      failInboxOnce &&
      body?.action?.op === "call" &&
      body?.action?.tool === "invites"
    ) {
      failInboxOnce = false;
      return r.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ problem: "Temporary mail server error" }),
      });
    }
    return r.continue();
  });

  // Create a custom Flow containing both inbox (mail) and sheet (files) via Command Palette -> Examples & services.
  await p.keyboard.press("ControlOrMeta+k");
  const palette = p.locator(".commandModal");
  await expect(palette).toBeVisible();
  await palette.locator("input").fill("Examples & services");
  await palette.locator('[data-cmd-id="goal"]').click();
  await p.locator(".manualFlow summary").click();
  await p.getByRole("checkbox", { name: "Meeting invitation" }).check();
  await p.getByRole("checkbox", { name: "Spreadsheet" }).check();
  await button(p, "Create workflow").click();

  const inboxSec = p.locator('section[data-step="inbox"]');
  const sheetSec = p.locator('section[data-step="sheet"]');
  await expect(inboxSec).toHaveAttribute("data-dataset-id", "mcp:mail:invites");
  await expect(sheetSec).toHaveAttribute("data-dataset-id", "mcp:files:table");

  // Authorize sample services & load inbox (auto-loads first step) and sheet.
  await button(p, "Authorize samples and continue").click();
  await expect(inboxSec).toHaveAttribute("data-dataset-status", "ready");
  const inviteCount = await inboxSec.locator(".pick button").count();
  expect(inviteCount).toBeGreaterThan(0);

  await sheetSec.getByRole("button", { name: /Read|Load|Spreadsheet/i }).click();
  await expect(sheetSec).toHaveAttribute("data-dataset-status", "ready");
  await expect(sheetSec.locator("table tr").first()).toBeVisible();

  // Type a local filter in the sheet section (ViewState).
  const sheetFilter = sheetSec.getByPlaceholder("Filter rows");
  await sheetFilter.fill("Zhou");
  const filteredRows = await sheetSec.locator("table tr").count();
  expect(filteredRows).toBeGreaterThan(1);

  // Inject a failure on inbox refresh: inbox shows local error + retains old invites,
  // while sheet stays ready and preserves user filter!
  failInboxOnce = true;
  await inboxSec.getByRole("button", { name: /Refresh/i }).click();
  await expect(inboxSec).toHaveAttribute("data-dataset-status", "error");
  await expect(inboxSec.locator('.datasetNotice[data-status="error"]')).toContainText(
    "Showing previous snapshot.",
  );
  await expect(inboxSec.locator(".pick button")).toHaveCount(inviteCount);
  await expect(sheetSec).toHaveAttribute("data-dataset-status", "ready");
  await expect(sheetFilter).toHaveValue("Zhou");

  // Revoke mail authorization: inbox dataset MUST clear immediately; sheet MUST stay intact.
  await button(p, "Services").click();
  await p
    .locator(".linkRow")
    .filter({ hasText: "Invitations" })
    .getByRole("button", { name: "Revoke" })
    .click();
  await button(p, "Close").click();

  await expect(inboxSec).toHaveAttribute("data-dataset-status", "revoked");
  await expect(inboxSec.locator('.datasetNotice[data-status="revoked"]')).toContainText(
    "Authorization revoked",
  );
  await expect(inboxSec.locator(".pick button")).toHaveCount(0);
  await expect(sheetSec).toHaveAttribute("data-dataset-status", "ready");
  await expect(sheetFilter).toHaveValue("Zhou");

  // Verify persisted workspace has zero leaked mail payload even after page reload.
  const wsBeforeReload = await saved(p);
  const flowBefore = wsBeforeReload.tasks.find((t: { kind: string }) => t.kind === "flow");
  expect(flowBefore.datasets["mcp:mail:invites"].status).toBe("revoked");
  expect(flowBefore.datasets["mcp:mail:invites"].data).toBeUndefined();
  expect(flowBefore.invites).toBeUndefined();
  expect(flowBefore.datasets["mcp:files:table"].status).toBe("ready");

  await p.reload();
  await expect(inboxSec).toHaveAttribute("data-dataset-status", "revoked");
  await expect(inboxSec.locator(".pick button")).toHaveCount(0);
  await expect(sheetSec).toHaveAttribute("data-dataset-status", "ready");
});

test("Pinned view auto-refreshes via Dataset channel and legacy workspace migrates losslessly on reload", async ({
  page: p,
}) => {
  let fetches = 0;
  await p.route("**/api/mcp", async (r) => {
    const body = r.request().postDataJSON();
    if (body?.action?.op === "lookup" && body?.action?.tool === "repositories") {
      fetches++;
      return r.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          value: {
            at: `2026-12-20T11:0${fetches}:00.000Z`,
            items: [
              {
                name: `acme/pinned-agent-v${fetches}`,
                description: "Pinned live dataset",
                language: "Rust",
                stars: 1000 + fetches,
                forks: 50,
                pushed: "2026-12-20T10:00:00.000Z",
              },
            ],
          },
        }),
      });
    }
    return r.continue();
  });

  await send(p, "Track popular AI agent projects on GitHub");
  const explore = p.locator('.explore[data-dataset-id="discover:live:repos"]');
  await expect(explore).toHaveAttribute("data-dataset-status", "ready");
  await expect(p.locator(".repos article").first()).toContainText(
    "acme/pinned-agent-v1",
  );

  // Pin with Refresh on open and reload browser to verify automatic dataset refresh.
  await p.locator("[data-surface-menu-trigger]").click();
  await p.locator("[data-surface-pin]").click();
  await p.getByRole("button", { name: /Refresh on open/ }).click();
  await button(p, "List").click();

  await p.reload();
  await expect(explore).toHaveAttribute("data-dataset-status", "ready");
  await expect(p.locator(".repos.list article").first()).toContainText(
    "acme/pinned-agent-v2",
  );
  const wsAfterPin = await saved(p);
  const discTask = wsAfterPin.tasks.find(
    (t: { kind: string }) => t.kind === "discover",
  );
  expect(discTask.datasets["discover:live:repos"].status).toBe("ready");
  expect(discTask.datasets["discover:live:repos"].revision).toBeGreaterThanOrEqual(2);

  // Now create a Mini app, add a record, strip datasets/bindings to simulate pre-W2 storage,
  // reload browser, and verify lossless automatic migration + revision increment on edit.
  await send(p, "Make a travel budget of 2800");
  await expect(p.locator('.studio[data-dataset-id="local:records"]')).toBeVisible();
  await button(p, "Add record").click();
  await p.locator('.stForm input[name="amount"]').fill("150");
  await p.locator('.stForm input[name="memo"]').fill("LegacyMigrationCheck");
  await button(p, "Save").click();
  await expect(p.locator(".stRow")).toHaveCount(1);

  await p.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem("personal-agent.workspace.1")!);
    for (const t of raw.tasks) {
      delete t.datasets;
      delete t.bindings;
    }
    localStorage.setItem("personal-agent.workspace.1", JSON.stringify(raw));
  });

  await p.reload();
  const studio = p.locator('.studio[data-dataset-id="local:records"]');
  await expect(studio).toHaveAttribute("data-dataset-status", "ready");
  await expect(p.locator(".stRow")).toHaveCount(1);
  await expect(p.locator(".stRow").first()).toContainText("LegacyMigrationCheck");
  const revBefore = Number(await studio.getAttribute("data-dataset-rev"));

  await button(p, "Add record").click();
  await p.locator('.stForm input[name="amount"]').fill("75");
  await p.locator('.stForm input[name="memo"]').fill("PostMigrationRow");
  await button(p, "Save").click();
  await expect(p.locator(".stRow")).toHaveCount(2);
  const revAfter = Number(await studio.getAttribute("data-dataset-rev"));
  expect(revAfter).toBeGreaterThan(revBefore);

  // Verify templates cache remains zero-business-data.
  const tplCache = await p.evaluate(
    () => localStorage.getItem("personal-agent.templates.2") ?? "",
  );
  expect(tplCache).not.toMatch(/LegacyMigrationCheck|PostMigrationRow|150/);
});
