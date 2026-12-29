import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_P4D_PORT?.trim() || "4312");
const ORIGIN = `http://127.0.0.1:${PORT}`;

const FORBIDDEN_PATTERNS = [
  /\bWorkspace\b/i,
  /工作区/,
  /\bSQLite\b/i,
  /\bOp\s*Patch\b/i,
  /\bACP\b/,
  /\bMCP\b/,
  /\bVault\b/,
  /\bSSRF\b/,
  /\bdemo-stream\b/i,
];

async function waitForServer(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for isolated Phase 4D server at ${url}`);
}

test.describe("Phase 4D: Named Bookmarks, Fork, Split View & Standalone Interactive HTML Share", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-p4d-e2e-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
      UNAPP_VAULT_DISABLE: "1",
      UNAPP_OFFLINE_PLUGINS: "1",
    };
    delete childEnv.UNAPP_ENABLE_TEST_DEMO;

    serverProc = spawn(
      process.execPath,
      [
        join(process.cwd(), "node_modules", "vite", "bin", "vite.js"),
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        String(PORT),
        "--strictPort",
      ],
      {
        cwd: process.cwd(),
        env: childEnv,
        stdio: "ignore",
      },
    );
    await waitForServer(ORIGIN);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("R18+R19+R20+R21: Named bookmarks, ⌘K search, Fork & provenance jump, Split View (desktop + 390px mobile), and offline interactive .html export", async ({
    page,
    context,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        const body = req.postDataJSON() as { text: string };
        if (body.text.includes("Gadget")) {
          return route.fulfill({
            json: {
              intent: {
                action: "design",
                spec: {
                  title: "Gadget Shortlist",
                  layout: "cards",
                  fields: [
                    { id: "name", label: "Name", type: "text", required: true, options: [] },
                    {
                      id: "tier",
                      label: "Tier",
                      type: "choice",
                      required: true,
                      options: ["Pro", "Value"],
                    },
                    { id: "price", label: "Price", type: "money", required: true, options: [] },
                  ],
                  month: null,
                  filters: ["tier"],
                  metrics: [
                    {
                      id: "count",
                      label: "Total",
                      op: "count",
                      field: null,
                      where: null,
                      equals: null,
                      minus: null,
                    },
                  ],
                  chart: { metric: "count", group: "tier", style: "bars" },
                  limit: null,
                  progress: null,
                },
              },
            },
          });
        }
        return route.fulfill({
          json: {
            intent: {
              action: "createList",
              title: "Trip Packing",
              items: ["Passport", "Adapter", "Camera"],
            },
          },
        });
      }
      return route.continue();
    });

    await page.addInitScript(() => {
      window.localStorage.setItem("personal-agent.enable-snapshots.1", "1");
      window.localStorage.setItem("personal-agent.enable-fork.1", "1");
    });
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.goto(`${ORIGIN}/?scope=phase4d-${Date.now()}&stream=off`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // 1. Create a Studio view ("Gadget Shortlist") & add two records
    await page.locator("[data-pa]").fill("Build Gadget Shortlist");
    await page.locator(".composer .send").click();
    await expect(page.locator(".studio h1")).toHaveText("Gadget Shortlist");

    const addStudioRow = async (name: string, tier: "Pro" | "Value", price: string) => {
      await page.locator(".stTop button.primary").click();
      const modal = page.locator('[role="dialog"]');
      await expect(modal).toBeVisible();
      await modal.getByLabel("Name").fill(name);
      await modal.getByLabel("Tier").selectOption(tier);
      await modal.getByLabel("Price").fill(price);
      await modal.locator('button[type="submit"], button.primary').first().click();
      await expect(modal).toBeHidden();
    };
    await addStudioRow("Studio Headphones", "Pro", "299");
    await addStudioRow("Travel Earbuds", "Value", "79");
    await expect(page.locator(".studio")).toContainText("Studio Headphones");
    await expect(page.locator(".studio")).toContainText("Travel Earbuds");

    // 2. R19: Save a custom named snapshot ("1500 Budget Final") via single top-right menu
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-bookmark]").click();
    const bmModal = page.locator("[data-snapshot-modal]");
    await expect(bmModal).toBeVisible();
    await bmModal.locator("[data-snapshot-name-input]").fill("1500 Budget Final");
    await bmModal.locator("[data-snapshot-save-btn]").click();
    await expect(bmModal.locator("[data-snapshot-list]")).toContainText(
      "1500 Budget Final",
    );
    await page.keyboard.press("Escape");

    // Verify snapshot capsule strip appears above the surface
    const bmStrip = page.locator("[data-snapshot-strip]");
    await expect(bmStrip).toBeVisible();
    await expect(bmStrip).toContainText("1500 Budget Final");

    // 3. Mutate the live view by adding a 3rd record ("Mechanical Keyboard")
    await addStudioRow("Mechanical Keyboard", "Pro", "189");
    await expect(page.locator(".studio")).toContainText("Mechanical Keyboard");

    // 4. Click snapshot pill -> lossless preview shows 2 items (NO Mechanical Keyboard!), read-only banner visible
    await bmStrip.locator("[data-snapshot-pill]").first().click();
    const previewBanner = page.locator("[data-snapshot-preview-banner]");
    await expect(previewBanner).toBeVisible();
    await expect(previewBanner).toContainText("1500 Budget Final");
    await expect(page.locator(".studio")).toContainText("Studio Headphones");
    await expect(page.locator(".studio")).not.toContainText("Mechanical Keyboard");
    await expect(page.locator("[data-composer-readonly-notice]")).toBeVisible();

    // Return to latest -> 3rd record is completely preserved!
    await previewBanner.locator("[data-snapshot-exit-preview]").click();
    await expect(previewBanner).toBeHidden();
    await expect(page.locator(".studio")).toContainText("Mechanical Keyboard");

    // 5. Create a second view ("Trip Packing") and jump back to the bookmark via ⌘K search!
    await page.locator("[data-new-view]").click();
    await page.locator("[data-pa]").fill("Create Trip Packing list");
    await page.locator(".composer .send").click();
    await page.getByRole("button", { name: "Apply changes", exact: true }).click();
    await expect(page.locator(".checklist")).toContainText("Passport");

    // Open Command Palette (⌘K) via sidebar Search button and search bookmark name
    await page.locator("aside .findCmd").click();
    const cmdInput = page.locator(".cmdSearch input");
    await expect(cmdInput).toBeVisible();
    await cmdInput.fill("1500 Budget Final");
    const bmResult = page.locator(".cmdList button", { hasText: "1500 Budget Final" });
    await expect(bmResult).toBeVisible();
    await bmResult.click();

    // Landed directly in Gadget Shortlist at the saved snapshot!
    await expect(page.locator("[data-snapshot-preview-banner]")).toContainText(
      "1500 Budget Final",
    );
    await expect(page.locator(".studio")).not.toContainText("Mechanical Keyboard");

    // 6. R18: Fork from snapshot -> independent branch with provenance link back to parent
    await page.locator("[data-snapshot-fork]").click();
    await expect(page.locator(".studio h1")).toContainText("Gadget Shortlist · Branch");
    await expect(page.locator(".studio")).toContainText("Studio Headphones");
    await expect(page.locator(".studio")).not.toContainText("Mechanical Keyboard");

    const originLink = page.locator("[data-forked-from-link]");
    await expect(originLink).toBeVisible();
    await expect(originLink).toContainText("Gadget Shortlist");
    await expect(originLink).toContainText("1500 Budget Final");

    // Mutate forked branch ("Desk Mat") and jump back to parent to prove deep-clone isolation
    await addStudioRow("Desk Mat", "Value", "29");
    await expect(page.locator(".studio")).toContainText("Desk Mat");
    await originLink.click();
    await expect(page.locator(".studio h1")).toHaveText("Gadget Shortlist");
    await expect(page.locator(".studio")).toContainText("Mechanical Keyboard");
    await expect(page.locator(".studio")).not.toContainText("Desk Mat");

    // 7. R20: Main Canvas Split View (Left = Gadget Shortlist, Right = Trip Packing)
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-split]").click();
    const splitMenu = page.locator("[data-split-menu]");
    await expect(splitMenu).toBeVisible();
    await splitMenu
      .locator("[data-split-option-task]", { hasText: "Trip Packing" })
      .click();

    await expect(page.locator('[data-split-view="true"]')).toBeVisible();
    const leftPane = page.locator('[data-split-pane="left"]');
    const rightPane = page.locator('[data-split-pane="right"]');
    await expect(leftPane).toBeVisible();
    await expect(rightPane).toBeVisible();
    await expect(page.locator("[data-split-resizer]")).toBeVisible();

    // Right pane is focused after opening -> interact independently with right pane checklist!
    await expect(rightPane).toHaveAttribute("data-pane-focused", "true");
    await expect(page.locator("[data-composer-focus-target]")).toContainText(
      "Trip Packing",
    );
    const passportCheckbox = rightPane.locator('.todo input[type="checkbox"]').first();
    await passportCheckbox.check();
    await expect(passportCheckbox).toBeChecked();

    // Click left pane -> focus switches to left pane smoothly
    await leftPane.locator(".studio h1").click();
    await expect(leftPane).toHaveAttribute("data-pane-focused", "true");
    await expect(page.locator("[data-composer-focus-target]")).toContainText(
      "Gadget Shortlist",
    );

    // Swap panes -> verifies swap button works
    await page.locator("[data-split-swap]").click();
    await expect(leftPane).toContainText("Trip Packing");
    await expect(rightPane).toContainText("Gadget Shortlist");
    // Swap back
    await page.locator("[data-split-swap]").click();
    await expect(leftPane).toContainText("Gadget Shortlist");

    // Verify clean product copy (zero forbidden jargon)
    const bodyText = await page.locator("body").innerText();
    for (const re of FORBIDDEN_PATTERNS) {
      expect(bodyText, `Forbidden jargon ${re} in split view`).not.toMatch(re);
    }

    // Mobile 390px narrow degradation: compact Left/Right tab switcher & 0 horizontal overflow!
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(120);
    const mobileTabs = page.locator("[data-split-mobile-tabs]");
    await expect(mobileTabs).toBeVisible();
    const mobileOverflowLeft = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(mobileOverflowLeft, "390px mobile overflow on left split tab").toBe(false);

    await mobileTabs.locator('[data-split-mobile-tab="right"]').click();
    await expect(rightPane).toBeVisible();
    const mobileOverflowRight = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(mobileOverflowRight, "390px mobile overflow on right split tab").toBe(false);

    // Restore desktop and close split view
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.locator("[data-split-close]").click();
    await expect(page.locator('[data-split-view="false"]')).toBeVisible();

    // 8. R21 + R81: Share standalone interactive .html snapshot via smart Share & Export modal!
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-share]").click();
    await expect(page.locator("[data-share-export-modal]")).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('[data-export-format="html"]').click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.html$/);
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const exportedHtml = readFileSync(downloadPath!, "utf8");
    expect(exportedHtml).toContain("<!doctype html>");
    expect(exportedHtml).not.toMatch(/\/Users\/|\/home\/|localDir|SQLite|Workspace|工作区/);

    // Open exported HTML in a brand new offline page with ALL network requests aborted!
    const offlinePage = await context.newPage();
    const offlineErrors: string[] = [];
    offlinePage.on("pageerror", (e) => offlineErrors.push(e.message));
    await offlinePage.route("**/*", (route) => route.abort());
    await offlinePage.setContent(exportedHtml, { waitUntil: "domcontentloaded" });

    await expect(offlinePage.locator("h1")).toHaveText("Gadget Shortlist");
    await expect(offlinePage.locator("[data-share-item]")).toHaveCount(3);

    // Test real offline search filtering
    await offlinePage.locator("[data-share-search]").fill("Headphones");
    await expect(offlinePage.locator("[data-share-item]")).toHaveCount(1);
    await expect(offlinePage.locator("[data-share-item]").first()).toContainText(
      "Studio Headphones",
    );

    // Clear search and test category filter pill
    await offlinePage.locator("[data-share-search]").fill("");
    await expect(offlinePage.locator("[data-share-item]")).toHaveCount(3);
    await offlinePage.locator('[data-share-filter="Value"]').click();
    await expect(offlinePage.locator("[data-share-item]")).toHaveCount(1);
    await expect(offlinePage.locator("[data-share-item]").first()).toContainText(
      "Travel Earbuds",
    );

    // Test Level-2 detail view push & Back to list!
    await offlinePage.locator("[data-share-item]").first().click();
    await expect(offlinePage.locator("[data-share-detail]")).toBeVisible();
    await expect(offlinePage.locator("[data-share-detail]")).toContainText(
      "Travel Earbuds",
    );
    await expect(offlinePage.locator("[data-share-detail]")).toContainText("79");
    await offlinePage.locator("[data-share-back]").click();
    await expect(offlinePage.locator("[data-share-list]")).toBeVisible();

    const offlineText = await offlinePage.locator("body").innerText();
    for (const re of FORBIDDEN_PATTERNS) {
      expect(offlineText, `Forbidden jargon ${re} in exported HTML`).not.toMatch(re);
    }
    expect(offlineErrors).toEqual([]);
    await offlinePage.close();

    expect(errors).toEqual([]);
  });
});
