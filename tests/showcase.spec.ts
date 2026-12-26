import { test, expect, type Page } from "@playwright/test";
import { freshScope, TEST_ORIGIN } from "./testOrigin.ts";

const origin = TEST_ORIGIN;
test.use({
  baseURL: origin,
  viewport: { width: 1440, height: 920 },
});
test.describe.configure({ mode: "serial" });

async function isolateOffline(p: Page) {
  const errors: string[] = [];
  p.on("pageerror", (e) => {
    errors.push(e.message);
    throw e;
  });
  p.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== origin) return r.abort();
    return r.continue();
  });
  return { errors };
}

test("Zero-config 1-min Showcase: archetypes, streaming Op Patch, multi-view dynamic compare, local-files & github MCP, revoke-to-clear, Pin and SQLite reload", async ({
  page: p,
}) => {
  const { errors } = await isolateOffline(p);
  await p.goto(`/?scope=${freshScope("showcase")}`);
  await expect(p.locator("[data-pa]")).toBeVisible();
  await expect(p.locator(".home")).toBeVisible();

  // Command palette includes the Explore examples action without cluttering the empty home
  await p.keyboard.press("ControlOrMeta+k");
  const combo = p.getByRole("combobox", { name: "Search commands and tasks" });
  await expect(combo).toBeVisible();
  await combo.fill("Explore");
  await expect(p.getByRole("option", { name: /Explore examples/ })).toBeVisible();
  await p.keyboard.press("Escape");

  // 1. Open Showcase via blank-home chip -> L1 Classic Archetype (Inbox)
  await p.locator("[data-showcase-trigger]").click();
  await expect(p.locator("[data-showcase-panel]")).toBeVisible();
  await p.locator('[data-showcase-action="archetype-inbox"]').click();
  await expect(p.locator('.studio[data-archetype="inbox"]')).toBeVisible();

  // 2. W3 Streaming Op Patch via offline demo-stream
  await p.locator("[data-new-view]").click();
  await p.locator("[data-showcase-trigger]").click();
  await p.locator('[data-showcase-action="stream-demo"]').click();
  await expect(p.locator(".studio")).toBeVisible({ timeout: 15000 });
  await expect(p.locator('.studio[data-streaming="false"]')).toBeVisible({
    timeout: 15000,
  });

  // 3. W5 Multi-View Explore + Compare Modal + Dynamic Sub-Surface Analysis
  await p.locator("[data-new-view]").click();
  await p.locator("[data-showcase-trigger]").click();
  await p.locator('[data-showcase-action="multiview-explore"]').click();
  await expect(p.locator('.studio[data-archetype="explore"]')).toBeVisible();
  await expect(p.locator(".stRow")).toHaveCount(3);
  await p.getByRole("button", { name: "Compare modal" }).click();
  const modal = p.locator('[data-overlay-kind="modal"]');
  await expect(modal).toBeVisible();
  await expect(modal.locator(".stCompareCard")).toHaveCount(3);
  await modal.getByRole("button", { name: /Expand dynamic/i }).click();
  await expect(modal.locator('[data-sub-stream-status="committed"]')).toBeVisible({
    timeout: 15000,
  });
  await p.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);

  // 4. W6 local-files MCP -> W2 Dataset hydration into Inbox -> Read excerpt -> Revoke-to-clear
  await p.locator("[data-new-view]").click();
  await p.locator("[data-showcase-trigger]").click();
  await p.locator('[data-showcase-action="mcp-local-files"]').click();
  const lfStudio = p.locator(
    '.studio[data-dataset-id="mcp:local-files:list_files"]',
  );
  await expect(lfStudio).toBeVisible({ timeout: 12000 });
  await expect(lfStudio).toHaveAttribute("data-dataset-status", "ready");
  expect(await lfStudio.locator(".stRow").count()).toBeGreaterThan(0);

  // Read safe file excerpt from the real local-files connector
  await lfStudio.locator("[data-mcp-read-excerpt]").click();
  await expect(lfStudio.locator("[data-mcp-excerpt]")).toBeVisible({
    timeout: 10000,
  });

  // Revoke local-files -> dataset status flips to revoked, rows and excerpt clear immediately
  await lfStudio.locator('[data-mcp-revoke="local-files"]').click();
  await expect(lfStudio).toHaveAttribute("data-dataset-status", "revoked");
  await expect(lfStudio.locator('[data-mcp-revoked="local-files"]')).toBeVisible();
  await expect(lfStudio.locator(".stRow")).toHaveCount(0);
  await expect(lfStudio.locator("[data-mcp-excerpt]")).toHaveCount(0);

  // 5. W6 GitHub PRs (Board · Offline Mock) -> Detail Drawer -> Pin + SQLite persistence across reload -> Revoke-to-clear
  await p.locator("[data-new-view]").click();
  await p.locator("[data-showcase-trigger]").click();
  await p.locator('[data-showcase-action="mcp-github-prs"]').click();
  const ghStudio = p.locator('.studio[data-dataset-id="mcp:github:list_prs"]');
  await expect(ghStudio).toBeVisible({ timeout: 12000 });
  await expect(ghStudio).toHaveAttribute("data-archetype", "board");
  await expect(ghStudio).toHaveAttribute("data-dataset-status", "ready");
  expect(await ghStudio.locator(".stRow").count()).toBeGreaterThan(0);

  // Open controlled detail drawer from a PR card
  await ghStudio.locator(".stRow").first().click();
  const drawer = p.locator('[data-overlay-kind="drawer"]');
  await expect(drawer).toBeVisible();
  await p.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);

  // Pin the GitHub PR Board via the single top-right surface menu & reload (auto SQLite persistence active)
  await p.locator("[data-surface-menu-trigger]").click();
  await p.locator("[data-surface-pin]").click();
  await p.getByRole("button", { name: /App with records|Resume task/ }).first().click();

  // Wait briefly for server SQLite persist, then reload and verify pinned app survives
  await p.waitForTimeout(400);
  await p.reload();
  await expect(p.locator(".shell")).toHaveAttribute("data-storage", "server", {
    timeout: 10000,
  });
  await expect(
    p.locator("aside .recents button", { hasText: "GitHub PR Board" }).first(),
  ).toBeVisible();

  // Open the pinned GitHub PR Board and revoke github authorization -> immediate clearing
  await p
    .locator("aside .recents button", { hasText: "GitHub PR Board" })
    .first()
    .click();
  const ghAfterReload = p.locator(
    '.studio[data-dataset-id="mcp:github:list_prs"]',
  );
  await expect(ghAfterReload).toBeVisible();
  await ghAfterReload.locator('[data-mcp-revoke="github"]').click();
  await expect(ghAfterReload).toHaveAttribute("data-dataset-status", "revoked");
  await expect(ghAfterReload.locator(".stRow")).toHaveCount(0);

  // Verify zero token leakage in localStorage and zero console errors
  const leaked = await p.evaluate(() =>
    JSON.stringify(localStorage).includes("GITHUB_TOKEN"),
  );
  expect(leaked).toBe(false);
  expect(errors).toEqual([]);
});

test("GitHub Issues (Inbox · Offline Mock) hydrates via MCP Services panel and clears on revocation", async ({
  page: p,
}) => {
  const { errors } = await isolateOffline(p);
  await p.goto(`/?extensions=none&scope=${freshScope("showcase-gh")}`);
  await expect(p.locator(".shell")).toHaveAttribute("data-extensions", "none");

  // Open Service Market tab via Settings and expand Active view permissions to launch GitHub Issues (Sample)
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator('[data-settings-tab-btn="connections"]').click();
  await p.locator("[data-runtime-legacy-views] summary").click();
  await expect(p.locator("[data-connector-guides]")).toBeVisible();
  await p
    .getByRole("button", { name: "Open GitHub Issues (Sample)" })
    .click();

  const ghInbox = p.locator(
    '.studio[data-dataset-id="mcp:github:list_issues"]',
  );
  await expect(ghInbox).toBeVisible({ timeout: 12000 });
  await expect(ghInbox).toHaveAttribute("data-archetype", "inbox");
  await expect(ghInbox).toHaveAttribute("data-dataset-status", "ready");
  expect(await ghInbox.locator(".stRow").count()).toBeGreaterThan(0);

  // Revoke from Service Market -> Active view permissions -> clears the Inbox dataset immediately
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator('[data-settings-tab-btn="connections"]').click();
  await p.locator("[data-runtime-legacy-views] summary").click();
  const ghRow = p.locator(".linkRow").filter({ hasText: "GitHub Issues & PRs" });
  await ghRow.getByRole("button", { name: "Revoke" }).click();
  await p.keyboard.press("Escape");

  await expect(ghInbox).toHaveAttribute("data-dataset-status", "revoked");
  await expect(ghInbox.locator(".stRow")).toHaveCount(0);
  expect(errors).toEqual([]);
});
