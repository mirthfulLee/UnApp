import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_P4C_PORT?.trim() || "4311");
const ORIGIN = `http://127.0.0.1:${PORT}`;

const FORBIDDEN_JARGON = [
  /\bPolyline\b/i,
  /\bOSRM\b/i,
  /\bJSON-LD\b/i,
  /\bOp\s*Patch\b/i,
  /\bSubSurfaceStream\b/i,
  /\bMCP\b/,
  /\bWorkspace\b/i,
  /工作区/,
  /\bVault\b/,
  /\bSSRF\b/,
  /\bSQLite\b/i,
  /\bDemo\s*Stream\b/i,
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
  throw new Error(`Timed out waiting for isolated Phase 4C server at ${url}`);
}

async function assertCleanUiAndNoOverflow(page: Page, label: string, checkMobile = false) {
  const text = await page.locator("body").innerText();
  for (const re of FORBIDDEN_JARGON) {
    expect(text, `Forbidden jargon ${re} detected in ${label}`).not.toMatch(re);
  }
  if (checkMobile) {
    const prev = page.viewportSize() ?? { width: 1440, height: 920 };
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(120);
    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(
      scrollWidth,
      `${label} (390px mobile): scrollWidth ${scrollWidth} > clientWidth ${clientWidth}`,
    ).toBeLessThanOrEqual(clientWidth + 1);
    await page.setViewportSize(prev);
  }
}

async function openExamplesAndServices(page: Page): Promise<void> {
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.locator(".commandModal");
  await expect(palette).toBeVisible();
  await palette.locator("input").fill("Examples & services");
  await palette.locator('[data-cmd-id="goal"]').click();
}

test.describe("Phase 4C: Native App Multi-Level Drilldown & 0-Token Detail/Route Deep-Fetch", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-p4c-e2e-"));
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

  test("1. Taobao-style Shopping: list filter/sort/select -> 0-Token detail specs/pros/cons -> lossless Back -> side-by-side compare matrix (ZERO /api/intent* calls)", async ({
    page,
  }) => {
    const errors: string[] = [];
    const intentCalls: string[] = [];
    const pluginCalls: Array<{ pluginId: string; method: string }> = [];

    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.route("**/*", (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== ORIGIN) return route.abort();
      if (u.pathname.startsWith("/api/intent")) {
        intentCalls.push(u.pathname);
      }
      if (u.pathname === "/api/plugins/invoke" && req.method() === "POST") {
        try {
          const parsed = JSON.parse(req.postData() || "{}") as {
            pluginId?: string;
            method?: string;
          };
          if (parsed.pluginId && parsed.method) {
            pluginCalls.push({ pluginId: parsed.pluginId, method: parsed.method });
          }
        } catch {
          /* ignore */
        }
      }
      return route.continue();
    });

    await page.goto(`${ORIGIN}/?scope=p4c-shop-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // Open Shopping via Command Palette -> Examples & services -> Shopping (0 LLM tokens!)
    await openExamplesAndServices(page);
    await page.getByRole("button", { name: "Shopping", exact: true }).click();

    const shopRoot = page.locator("[data-shopping-drilldown]");
    await expect(shopRoot).toBeVisible({ timeout: 12000 });
    await shopRoot.locator("[data-shop-search-input]").fill("降噪耳机");
    await shopRoot.locator("[data-shop-search-submit]").click();
    await expect(shopRoot.locator("[data-product-card]")).toHaveCount(4, { timeout: 12000 });

    // Apply sort (price_asc) and filter keyword ("版"), and select 2 items for comparison
    await shopRoot.locator("[data-shop-sort-select]").selectOption("price_asc");
    await shopRoot.locator("[data-shop-filter-input]").fill("版");
    await expect(shopRoot.locator("[data-product-card]")).toHaveCount(3);

    // Verify ascending price sort (Air ¥699 before Pro ¥1299 before Ultra ¥1899)
    await expect(shopRoot.locator("[data-product-card]").first()).toContainText("¥699");

    const checks = shopRoot.locator("[data-compare-toggle]");
    await checks.nth(0).check();
    await checks.nth(1).check();
    await expect(shopRoot.locator("[data-open-compare-btn]")).toContainText("(2)");

    // Click second product card (Pro) -> instant Level 2 detail view + 0-Token product_detail
    await shopRoot.locator("[data-product-card]").nth(1).click();
    await expect(shopRoot).toHaveAttribute("data-drilldown-level", "detail");
    const detailView = shopRoot.locator("[data-product-detail-view]");
    await expect(detailView).toBeVisible();

    // Verify 0-Token specs table and pros/cons cards rendered
    await expect(detailView.locator("[data-product-specs]")).toBeVisible({ timeout: 10000 });
    await expect(detailView.locator("[data-product-specs]")).toContainText("40 小时");
    await expect(detailView.locator("[data-product-pros]")).toBeVisible();
    await expect(detailView.locator("[data-product-cons]")).toBeVisible();

    // On-demand AI advice button exists and stays idle (0 tokens!)
    await expect(detailView.locator('[data-sub-stream-status="idle"]')).toBeVisible();
    await assertCleanUiAndNoOverflow(page, "shopping-detail", true);

    // Click Back -> 100% preserves filter, sort, and both compare checkboxes!
    await shopRoot.locator("[data-drilldown-back]").click();
    await expect(shopRoot).toHaveAttribute("data-drilldown-level", "list");
    await expect(shopRoot.locator("[data-shop-filter-input]")).toHaveValue("版");
    await expect(shopRoot.locator("[data-shop-sort-select]")).toHaveValue("price_asc");
    await expect(checks.nth(0)).toBeChecked();
    await expect(checks.nth(1)).toBeChecked();

    // Click "Compare selected (2)" -> enters Level 3 horizontal comparison matrix
    await shopRoot.locator("[data-open-compare-btn]").click();
    await expect(shopRoot).toHaveAttribute("data-drilldown-level", "compare");
    const matrix = shopRoot.locator("[data-product-compare-matrix]");
    await expect(matrix).toBeVisible();
    await expect(matrix.locator("[data-compare-col]")).toHaveCount(2);
    await expect(matrix.locator("[data-compare-spec-row]").first()).toBeVisible({ timeout: 10000 });
    await assertCleanUiAndNoOverflow(page, "shopping-compare", true);

    // Assert ZERO LLM /api/intent* calls and real 0-Token plugin invocations!
    expect(intentCalls).toEqual([]);
    expect(pluginCalls.some((c) => c.method === "search_products")).toBe(true);
    expect(pluginCalls.some((c) => c.method === "product_detail")).toBe(true);
    expect(errors).toEqual([]);
  });

  test("2. AMap-style Map & Places: map+places -> 0-Token shop detail + weather -> same-map Leaflet route polyline & Driving/Walking switch", async ({
    page,
  }) => {
    const errors: string[] = [];
    const intentCalls: string[] = [];
    const pluginCalls: Array<{ pluginId: string; method: string }> = [];

    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.route("**/*", (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== ORIGIN) return route.abort();
      if (u.pathname.startsWith("/api/intent")) intentCalls.push(u.pathname);
      if (u.pathname === "/api/plugins/invoke" && req.method() === "POST") {
        try {
          const parsed = JSON.parse(req.postData() || "{}") as {
            pluginId?: string;
            method?: string;
          };
          if (parsed.pluginId && parsed.method) {
            pluginCalls.push({ pluginId: parsed.pluginId, method: parsed.method });
          }
        } catch {
          /* ignore */
        }
      }
      return route.continue();
    });

    await page.goto(`${ORIGIN}/?scope=p4c-map-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // Open Directions / Map view via Command Palette -> Examples & services -> Directions (0 LLM tokens!)
    await openExamplesAndServices(page);
    await page.getByRole("button", { name: "Directions", exact: true }).click();

    const mapRoot = page.locator("[data-map-drilldown]");
    await expect(mapRoot).toBeVisible({ timeout: 12000 });
    await expect(mapRoot.locator("[data-place-card]")).toHaveCount(3, { timeout: 12000 });
    await expect(mapRoot.locator("[data-map-canvas] .leaflet-overlay-pane path").first()).toBeVisible();

    // Level 1 -> Level 2: click first shop card -> shop detail + opening hours + live weather
    await mapRoot.locator("[data-place-card]").first().click();
    await expect(mapRoot).toHaveAttribute("data-drilldown-level", "detail");
    const detail = mapRoot.locator("[data-place-detail-view]");
    await expect(detail).toBeVisible();
    await expect(detail.locator("[data-place-opening-hours]")).toBeVisible({ timeout: 10000 });
    await expect(detail.locator("[data-place-weather]")).toBeVisible({ timeout: 10000 });
    await expect(detail.locator("[data-amap-link]")).toHaveAttribute("href", /^https:\/\/uri\.amap\.com\//);
    await expect(detail.locator("[data-gmaps-link]")).toHaveAttribute(
      "href",
      /^https:\/\/www\.google\.com\/maps\//,
    );
    await assertCleanUiAndNoOverflow(page, "map-place-detail", true);

    // Level 2 -> Level 3: click Directions -> same-map real route polyline & summary
    await detail.locator("[data-open-route-btn]").click();
    await expect(mapRoot).toHaveAttribute("data-drilldown-level", "route");
    const routeView = mapRoot.locator("[data-route-planner-view]");
    await expect(routeView.locator('[data-route-result][data-route-active-mode="driving"]')).toBeVisible({
      timeout: 10000,
    });
    const drivingSummary = await routeView.locator("[data-route-summary]").innerText();
    expect(drivingSummary.length).toBeGreaterThan(3);

    // Assert Leaflet map SVG overlay genuinely rendered the interactive route polyline!
    const routePath = mapRoot.locator(".leaflet-overlay-pane path.leaflet-interactive.unapp-route-line");
    await expect(routePath).toHaveCount(1);
    const dAttrDriving = await routePath.getAttribute("d");
    expect(dAttrDriving && dAttrDriving.length > 10).toBe(true);
    await expect(routeView.locator("[data-route-steps] li")).toHaveCount(3);

    // Switch Driving -> Walking on the SAME map (0-Token plan_route!)
    await routeView.locator('[data-route-mode="walking"]').click();
    await expect(routeView.locator('[data-route-result][data-route-active-mode="walking"]')).toBeVisible({
      timeout: 10000,
    });
    const walkingSummary = await routeView.locator("[data-route-summary]").innerText();
    expect(walkingSummary).not.toEqual(drivingSummary);
    await expect(routePath).toHaveCount(1);
    await assertCleanUiAndNoOverflow(page, "map-route-walking", true);

    // Step back cleanly: Level 3 -> Level 2 -> Level 1
    await mapRoot.locator("[data-drilldown-back]").click();
    await expect(mapRoot).toHaveAttribute("data-drilldown-level", "detail");
    await mapRoot.locator("[data-drilldown-back]").click();
    await expect(mapRoot).toHaveAttribute("data-drilldown-level", "list");
    await expect(mapRoot.locator("[data-place-card]")).toHaveCount(3);

    expect(intentCalls).toEqual([]);
    expect(pluginCalls.some((c) => c.method === "search_places")).toBe(true);
    expect(pluginCalls.some((c) => c.method === "place_detail")).toBe(true);
    expect(pluginCalls.some((c) => c.method === "forecast")).toBe(true);
    expect(pluginCalls.filter((c) => c.method === "plan_route").length).toBeGreaterThanOrEqual(2);
    expect(errors).toEqual([]);
  });

  test("3. Article reader, Mail inbox detail, and Universal StudioView row drilldown with zero jargon & 390px zero overflow", async ({
    page,
  }) => {
    const errors: string[] = [];
    const drilldownIntentCalls: string[] = [];
    let allowOneDesignIntent = false;
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== ORIGIN) return route.abort();
      if (u.pathname.startsWith("/api/intent")) {
        if (allowOneDesignIntent && u.pathname === "/api/intent") {
          allowOneDesignIntent = false;
          return route.fulfill({
            json: {
              intent: {
                action: "design",
                spec: {
                  title: "Podcast Queue",
                  layout: "cards",
                  month: null,
                  filters: ["topic"],
                  fields: [
                    { id: "episode", label: "Episode", type: "text", required: true, options: [] },
                    { id: "show", label: "Show", type: "text", required: false, options: [] },
                    {
                      id: "topic",
                      label: "Topic",
                      type: "choice",
                      required: true,
                      options: ["Tech", "Design", "History"],
                    },
                    { id: "notes", label: "Notes", type: "text", required: false, options: [] },
                  ],
                  metrics: [
                    { id: "total", label: "Episodes", op: "count", field: null, where: null, equals: null, minus: null },
                  ],
                  chart: null,
                  limit: null,
                  progress: null,
                },
              },
            },
          });
        }
        drilldownIntentCalls.push(u.pathname);
        return route.fulfill({ status: 404, json: { error: "fallback" } });
      }
      return route.continue();
    });

    await page.goto(`${ORIGIN}/?scope=p4c-universal-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // A) Article Search -> Clean In-App Reader Drilldown (0-Token)
    await openExamplesAndServices(page);
    await page.getByRole("button", { name: "Web search", exact: true }).click();
    const artRoot = page.locator("[data-article-drilldown]");
    await expect(artRoot).toBeVisible({ timeout: 12000 });
    await artRoot.locator("[data-article-search-input]").fill("上海周末攻略");
    await artRoot.locator("[data-article-search-submit]").click();
    await expect(artRoot.locator("[data-article-card]")).toHaveCount(3, { timeout: 12000 });
    await artRoot.locator("[data-article-card]").first().click();
    await expect(artRoot).toHaveAttribute("data-drilldown-level", "reader");
    await expect(artRoot.locator("[data-article-reader-body]")).toContainText("核心");
    await assertCleanUiAndNoOverflow(page, "article-reader", true);
    await artRoot.locator("[data-drilldown-back]").click();
    await expect(artRoot).toHaveAttribute("data-drilldown-level", "list");

    // B) Mail Inbox -> Single Email Detail Drilldown (0-Token)
    await page.evaluate(async () => {
      await fetch("/api/plugins/update", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Personal-Agent": "1" },
        body: JSON.stringify({ toggle: { pluginId: "imap-mail", enabled: true } }),
      });
    });
    await page.locator("[data-new-view]").click();
    await openExamplesAndServices(page);
    await page.getByRole("button", { name: "Mail inbox", exact: true }).click();
    const mailRoot = page.locator("[data-mail-drilldown]");
    await expect(mailRoot).toBeVisible({ timeout: 12000 });
    await expect(mailRoot.locator("[data-mail-row]")).toHaveCount(3, { timeout: 12000 });
    await mailRoot.locator("[data-mail-row]").first().click();
    await expect(mailRoot).toHaveAttribute("data-drilldown-level", "message");
    await expect(mailRoot.locator("[data-mail-detail-body]")).toContainText("A302");
    await assertCleanUiAndNoOverflow(page, "mail-detail", true);
    await mailRoot.locator("[data-drilldown-back]").click();
    await expect(mailRoot).toHaveAttribute("data-drilldown-level", "inbox");

    // C) Universal StudioView Default Row Drilldown on a custom Agent-generated list (no preset archetype!)
    await page.locator("[data-new-view]").click();
    allowOneDesignIntent = true;
    await page.locator("[data-pa]").fill("Make a custom podcast queue");
    await page.locator("[data-pa]").press("Enter");
    const studio = page.locator(".studio");
    await expect(studio).toBeVisible({ timeout: 12000 });
    await expect(studio).toContainText("Podcast Queue");

    // Reset intent counter before drilling into rows
    drilldownIntentCalls.length = 0;

    // Add 2 podcast episodes
    await page.getByRole("button", { name: "Add record", exact: true }).click();
    await page.locator('.stForm input[name="episode"]').fill("Local-First Software Deep Dive");
    await page.locator('.stForm input[name="show"]').fill("Systems Weekly");
    await page.locator('.stForm input[name="notes"]').fill("Covers offline sync and malleable interfaces.");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    await page.getByRole("button", { name: "Add record", exact: true }).click();
    await page.locator('.stForm input[name="episode"]').fill("Calm Everyday UX");
    await page.locator('.stForm input[name="show"]').fill("Design Craft");
    await page.locator('.stForm input[name="notes"]').fill("Zero jargon and smooth back stacks.");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    // Filter to 1 episode, click the card -> universal drilldown detail sub-view!
    const searchInput = studio.locator('.stSearch input[type="search"]');
    await searchInput.fill("Calm");
    await expect(studio.locator('.stRow[data-row-drilldown="true"]')).toHaveCount(1);
    await studio.locator('.stRow[data-row-drilldown="true"]').first().click();

    const subView = studio.locator('.stSubView[data-sub-view="detail"]');
    await expect(subView).toBeVisible();
    await expect(subView).toContainText("Calm Everyday UX");
    await expect(subView).toContainText("Design Craft");
    await expect(subView).toContainText("Zero jargon and smooth back stacks.");
    // On-demand expand details button present and idle (0 tokens by default!)
    await expect(subView.locator('[data-sub-stream-status="idle"]')).toBeVisible();
    await assertCleanUiAndNoOverflow(page, "studio-universal-drilldown", true);

    // Back restores search filter cleanly with ZERO model calls!
    await subView.locator(".stBackBtn").click();
    await expect(subView).toHaveCount(0);
    await expect(searchInput).toHaveValue("Calm");
    expect(drilldownIntentCalls).toEqual([]);
    expect(errors).toEqual([]);
  });
});
