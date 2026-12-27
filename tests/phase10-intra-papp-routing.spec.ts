import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_PORT = Number(process.env.UNAPP_TEST_PORT?.trim() || "4311");
const TEST_ORIGIN = `http://127.0.0.1:${TEST_PORT}`;

const TRANSPARENT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const MOCK_RESEARCH = {
  version: 1,
  query: "Hangzhou Kerry Center indoor picks",
  queriedAt: "2026-12-26T10:00:00.000Z",
  headline: "Hangzhou Picks",
  curatedByLlm: true,
  suggestedViewMode: "cards",
  suggestedSortBy: "recommended",
  targetDateLabelZh: "明天",
  targetDateLabelEn: "Tomorrow",
  anchor: {
    label: "Kerry Center",
    displayName: "Hangzhou Kerry Center",
    lat: 30.2588,
    lng: 120.1636,
    city: "Hangzhou",
  },
  weather: {
    city: "Hangzhou",
    unit: "C",
    current: { temperature: 11, condition: "Cloudy" },
    today: {
      date: "2026-12-26",
      tempMin: 6,
      tempMax: 13,
      condition: "Cloudy",
      conditionEn: "Cloudy",
      conditionZh: "多云",
      precipitationProb: 20,
      windSpeedMax: 12,
      comfortHintEn: "Good for indoor & short walks",
      comfortHintZh: "适合室内慢逛",
    },
    tomorrow: {
      date: "2026-12-27",
      tempMin: 5,
      tempMax: 12,
      condition: "Light Rain",
      conditionEn: "Light Rain",
      conditionZh: "小雨",
      precipitationProb: 65,
      windSpeedMax: 14,
      comfortHintEn: "Indoor venues recommended",
      comfortHintZh: "建议优先室内场馆",
    },
    daily: [
      {
        date: "2026-12-26",
        tempMin: 6,
        tempMax: 13,
        condition: "Cloudy",
        conditionEn: "Cloudy",
        conditionZh: "多云",
      },
      {
        date: "2026-12-27",
        tempMin: 5,
        tempMax: 12,
        condition: "Light Rain",
        conditionEn: "Light Rain",
        conditionZh: "小雨",
      },
    ],
  },
  recommendations: [
    {
      id: "kerry-center",
      title: "Hangzhou Kerry Center",
      name: "Hangzhou Kerry Center",
      category: "Mall",
      environment: "indoor",
      indoorOutdoor: "indoor",
      summary: "Warm indoor mall with dining, coffee, and seasonal art installations.",
      highlights: "Warm indoor mall with dining and seasonal art.",
      tags: ["Indoor", "Dining"],
      contextFit: "Rain-proof indoor",
      detailHighlights: [
        "Direct metro access and dry indoor walkways",
        "Curated coffee roasters and B1 dining hall",
      ],
      bestTime: "14:00 - 18:00",
      tips: "Head to the atrium terrace before dusk.",
      lat: 30.2588,
      lng: 120.1636,
      distanceKm: 0.2,
      proximityLabelEn: "0.2 km · 3 min walk",
      proximityLabelZh: "距起点 0.2 km · 步行 3 分钟",
      sources: [
        {
          title: "Kerry Center Winter Guide",
          url: "https://example.com/guides/kerry-winter",
          source: "Local Guide",
        },
      ],
      sourceTitle: "Kerry Center Winter Guide",
      sourceUrl: "https://example.com/guides/kerry-winter",
    },
    {
      id: "zhejiang-art-museum",
      title: "Zhejiang Art Museum",
      name: "Zhejiang Art Museum",
      category: "Museum",
      environment: "indoor",
      indoorOutdoor: "indoor",
      summary: "Spacious lakeside art gallery with free entry and quiet viewing rooms.",
      highlights: "Spacious lakeside art gallery with free entry.",
      tags: ["Art", "Quiet"],
      contextFit: "Ideal for rainy afternoon",
      detailHighlights: [
        "Free admission with quick QR registration",
        "Panoramic floor-to-ceiling West Lake views",
      ],
      bestTime: "13:30 - 16:30",
      tips: "Closed on Mondays.",
      lat: 30.2286,
      lng: 120.1558,
      distanceKm: 3.4,
      proximityLabelEn: "3.4 km · 12 min drive",
      proximityLabelZh: "距起点 3.4 km · 驾车 12 分钟",
    },
    {
      id: "su-causeway",
      title: "Su Causeway Walk",
      name: "Su Causeway Walk",
      category: "Scenic",
      environment: "outdoor",
      indoorOutdoor: "outdoor",
      summary: "Classic tree-lined lakeside promenade across West Lake.",
      highlights: "Classic tree-lined lakeside promenade.",
      tags: ["Lake", "Walk"],
      contextFit: "Bring umbrella",
      detailHighlights: ["Six historic arched bridges along the lake"],
      lat: 30.242,
      lng: 120.136,
      distanceKm: 2.6,
      proximityLabelEn: "2.6 km · 10 min bike",
      proximityLabelZh: "距起点 2.6 km · 骑行 10 分钟",
    },
  ],
  guides: [
    {
      title: "Kerry Center Winter Guide",
      url: "https://example.com/guides/kerry-winter",
      snippet: "Indoor coffee, exhibitions, and dinner picks near West Lake.",
      source: "Local Guide",
    },
  ],
  sources: [
    { pluginId: "weather", label: "Weather", labelZh: "天气", status: "ok", itemCount: 2 },
    { pluginId: "maps-routing", label: "Maps", labelZh: "地图", status: "ok", itemCount: 3 },
  ],
  takeawayEn: "Rain expected tomorrow; prioritize Kerry Center and Zhejiang Art Museum.",
  takeawayZh: "明日有小雨，优先安排嘉里中心与浙江美术馆室内行程。",
};

const BRIEFING_SPEC = {
  title: "Hangzhou Weekend PApp",
  layout: "cards",
  fields: [
    { id: "name", label: "Place", type: "text", required: true, options: [] },
    { id: "category", label: "Category", type: "choice", required: true, options: ["Mall", "Museum", "Scenic"] },
  ],
  month: null,
  filters: ["category"],
  metrics: [{ id: "count", label: "Picks", op: "count", field: null, where: null, equals: null, minus: null }],
  chart: null,
  limit: null,
  progress: null,
};

const SHOPPING_STUDIO_SPEC = {
  title: "Headphone Compare Studio",
  layout: "cards",
  fields: [
    { id: "name", label: "Product", type: "text", required: true, options: [] },
    { id: "category", label: "Brand", type: "choice", required: true, options: ["Sony", "Bose", "Apple"] },
    { id: "price", label: "Price", type: "number", required: true, options: [] },
    { id: "score", label: "Score", type: "number", required: false, options: [] },
  ],
  month: null,
  filters: ["category"],
  metrics: [{ id: "count", label: "Models", op: "count", field: null, where: null, equals: null, minus: null }],
  chart: null,
  limit: null,
  progress: null,
};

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
  throw new Error(`Timed out waiting for isolated server at ${url}`);
}

test.describe("Intra-PApp Multi-Page Router (Back/Forward History Stack, Dedicated Screens & Shortcuts)", () => {
  test.setTimeout(90_000);

  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase10-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(TEST_PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
      UNAPP_USAGE_LEDGER: join(tmpDir, "usage-ledger.json"),
      UNAPP_VAULT_DISABLE: "1",
      UNAPP_OFFLINE_PLUGINS: "1",
    };
    delete childEnv.UNAPP_ENABLE_TEST_DEMO;
    delete childEnv.UNAPP_AGENT;
    delete childEnv.UNAPP_PROVIDER;
    serverProc = spawn(
      process.execPath,
      [
        join(process.cwd(), "node_modules", "vite", "bin", "vite.js"),
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        String(TEST_PORT),
        "--strictPort",
      ],
      {
        cwd: process.cwd(),
        env: childEnv,
        stdio: "ignore",
      },
    );
    await waitForServer(`${TEST_ORIGIN}/api/workspace/status`);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 400));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("1. 3-level intra-PApp routing (Home -> Detail -> Route & Reader), state preservation, keyboard/palette Back/Forward, and Command Palette cleanup", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => {
      console.log("PAGEERROR:", e.message);
      errors.push(e.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        console.log("CONSOLE_ERR:", msg.text());
        errors.push(msg.text());
      }
    });

    let capturedActiveRoute: Record<string, unknown> | undefined;

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.hostname.includes("openstreetmap")) {
        return route.fulfill({ status: 200, contentType: "image/png", body: TRANSPARENT_PNG });
      }
      if (u.origin !== TEST_ORIGIN) return route.abort();

      if (u.pathname === "/api/intent") {
        const body = (req.postDataJSON() ?? {}) as {
          text?: string;
          surfaceContext?: { pappState?: { activeRoute?: Record<string, unknown> } };
        };
        const text = String(body.text ?? "");
        if (text.includes("open art museum detail")) {
          capturedActiveRoute = body.surfaceContext?.pappState?.activeRoute;
          return route.fulfill({
            json: {
              pappActions: [{ type: "open_detail", itemId: "zhejiang-art-museum" }],
            },
          });
        }
        return route.fulfill({
          json: {
            intent: { action: "design", spec: BRIEFING_SPEC },
            research: MOCK_RESEARCH,
          },
        });
      }

      if (u.pathname === "/api/plugins/invoke") {
        const payload = req.postDataJSON() as { method?: string; args?: { mode?: string } };
        if (payload.method === "plan_route") {
          return route.fulfill({
            json: {
              ok: true,
              data: {
                mode: payload.args?.mode || "driving",
                distanceMeters: 3400,
                durationSeconds: 720,
                geometry: [
                  [30.2588, 120.1636],
                  [30.244, 120.159],
                  [30.2286, 120.1558],
                ],
              },
            },
          });
        }
        if (payload.method === "read_article") {
          return route.fulfill({
            json: {
              ok: true,
              data: {
                title: "Kerry Center Winter Guide",
                url: "https://example.com/guides/kerry-winter",
                siteName: "Local Guide",
                paragraphs: [
                  "Start at the south atrium for seasonal coffee pop-ups.",
                  "Head upstairs for covered dining overlooking the courtyard.",
                ],
              },
            },
          });
        }
      }

      return route.continue();
    });

    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto(`${TEST_ORIGIN}/?scope=p10-route-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    await page.locator("[data-pa]").fill("Plan Hangzhou Kerry Center indoor picks");
    await page.locator("[data-pa]").press("Enter");

    const briefing = page.locator('[data-cross-app-briefing="true"]');
    await expect(briefing.locator('[data-papp-screen="home"]')).toBeVisible({ timeout: 10_000 });
    // Route bar stays hidden at root with no history
    await expect(briefing.locator("[data-papp-route-bar]")).toHaveCount(0);
    // ZERO inline bottom detail drawer or portal filter console on Home
    await expect(briefing.locator(".cabDetailDrawer")).toHaveCount(0);
    await expect(briefing.locator("[data-papp-controls]")).toHaveCount(0);
    // All 3 curated cards visible immediately; shortlist Kerry Center on Home
    await expect(briefing.locator(".cabRecCard")).toHaveCount(3);
    await briefing.locator('[data-papp-shortlist-toggle="kerry-center"]').click();
    await expect(
      briefing.locator('[data-papp-shortlist-toggle="kerry-center"]'),
    ).toHaveAttribute("aria-pressed", "true");

    // 1) Home -> Detail Screen (direct card click)
    await briefing.locator('[data-rec-id="kerry-center"]').click();
    const detailScreen = briefing.locator('[data-papp-screen="detail"]');
    await expect(detailScreen).toBeVisible();
    await expect(detailScreen).toHaveAttribute("data-papp-detail-id", "kerry-center");
    await expect(briefing.locator('[data-papp-screen="home"]')).toHaveCount(0);

    const routeBar = briefing.locator("[data-papp-route-bar]");
    await expect(routeBar).toBeVisible();
    await expect(routeBar.locator("[data-papp-nav-back]")).toBeEnabled();
    await expect(routeBar.locator("[data-papp-nav-forward]")).toBeDisabled();
    await expect(routeBar.locator("[data-papp-breadcrumb]")).toHaveCount(2);

    // 2) Detail -> Route Screen (3 breadcrumb levels!)
    await detailScreen.locator('[data-papp-push-route="kerry-center"]').click();
    const routeScreen = briefing.locator('[data-papp-screen="route"]');
    await expect(routeScreen).toBeVisible();
    await expect(routeScreen.locator("[data-cross-app-map]")).toBeVisible();
    await expect(routeScreen.locator(".cabRouteBar")).toContainText(/3\.4\s*km/);
    await expect(routeBar.locator("[data-papp-breadcrumb]")).toHaveCount(3);

    // 3) Keyboard Back (Meta+[) -> returns to Detail, Forward becomes enabled!
    await page.locator("main").click({ position: { x: 12, y: 12 } });
    await page.keyboard.press("Meta+[");
    await expect(briefing.locator('[data-papp-screen="detail"]')).toBeVisible();
    await expect(routeBar.locator("[data-papp-nav-forward]")).toBeEnabled();

    // Detail -> Reader Screen (in-app source guide reader), then Back to Detail
    await briefing.locator("[data-papp-push-reader]").first().click();
    const readerScreen = briefing.locator('[data-papp-screen="reader"]');
    await expect(readerScreen).toBeVisible();
    await expect(readerScreen).toContainText("Start at the south atrium for seasonal coffee pop-ups.");
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(briefing.locator('[data-papp-screen="detail"]')).toBeVisible();

    // Back again via Meta+[ -> returns to Home with all 3 cards & shortlist intact!
    await page.keyboard.press("Meta+[");
    await expect(briefing.locator('[data-papp-screen="home"]')).toBeVisible();
    await expect(briefing.locator(".cabRecCard")).toHaveCount(3);
    await expect(
      briefing.locator('[data-papp-shortlist-toggle="kerry-center"]'),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(routeBar).toBeVisible();
    await expect(routeBar.locator("[data-papp-nav-back]")).toBeDisabled();
    await expect(routeBar.locator("[data-papp-nav-forward]")).toBeEnabled();

    // Verify typing inside composer NEVER fires Meta+[ or Alt+ArrowLeft!
    await page.locator("[data-pa]").focus();
    await page.keyboard.press("Meta+]");
    await expect(briefing.locator('[data-papp-screen="home"]')).toBeVisible();

    // Blur input -> press Meta+] -> goes forward to Detail again!
    await page.locator("main").click({ position: { x: 12, y: 12 } });
    await page.keyboard.press("Meta+]");
    await expect(briefing.locator('[data-papp-screen="detail"]')).toBeVisible();

    // Click Forward button -> goes forward to Reader screen!
    await routeBar.locator("[data-papp-nav-forward]").click();
    await expect(briefing.locator('[data-papp-screen="reader"]')).toBeVisible();

    // 4) Verify Command Palette (Cmd+K): Previous/Next screen bound to intra-PApp history & NO Close & archive!
    await page.keyboard.press("ControlOrMeta+k");
    const cmdList = page.locator("#actions");
    await expect(cmdList).toBeVisible();
    const prevCmd = cmdList.locator('[data-cmd-id="previous"]');
    const nextCmd = cmdList.locator('[data-cmd-id="next"]');
    await expect(prevCmd).toBeVisible();
    await expect(prevCmd).toBeEnabled();
    await expect(nextCmd).toBeVisible();
    await expect(nextCmd).toBeDisabled();
    await expect(cmdList.locator('[data-cmd-id="archive"]')).toHaveCount(0);
    await expect(cmdList).not.toContainText("Close to history");
    await expect(cmdList).not.toContainText("Close & archive");

    // Click Previous screen in Command Palette -> navigates back to Detail inside PApp
    await prevCmd.click();
    await expect(briefing.locator('[data-papp-screen="detail"]')).toBeVisible();

    // 5) PA pappActions live route actuation + activeRoute in surfaceContext
    await page.locator("[data-pa]").fill("Please open art museum detail screen");
    await page.locator("[data-pa]").press("Enter");
    await expect(briefing.locator('[data-papp-detail-id="zhejiang-art-museum"]')).toBeVisible({
      timeout: 10_000,
    });
    expect(capturedActiveRoute?.screen).toBe("detail");
    expect(capturedActiveRoute?.itemId).toBe("kerry-center");
    expect(capturedActiveRoute?.canGoBack).toBe(true);

    // 6) Verify Chinese Command Palette labels (上一个界面 / 下一个界面, zero 关闭并归档)
    await page.locator("[data-settings-trigger]").click();
    await page.locator('[data-runtime-lang="zh"]').click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.locator('#actions [data-cmd-id="previous"]')).toContainText("上一个界面");
    await expect(page.locator('#actions [data-cmd-id="next"]')).toContainText("下一个界面");
    await expect(page.locator("#actions")).not.toContainText("关闭并归档");
    await page.keyboard.press("Escape");

    // Mobile 390px zero horizontal overflow on Detail screen
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(overflow).toBe(false);

    expect(errors).toEqual([]);
  });

  test("2. Shortlist Compare Screen routing & StudioView multi-view PApp Back/Forward parity", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => {
      console.log("PAGEERROR:", e.message);
      errors.push(e.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        console.log("CONSOLE_ERR:", msg.text());
        errors.push(msg.text());
      }
    });

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.hostname.includes("openstreetmap")) {
        return route.fulfill({ status: 200, contentType: "image/png", body: TRANSPARENT_PNG });
      }
      if (u.origin !== TEST_ORIGIN) return route.abort();

      if (u.pathname === "/api/intent") {
        const body = (req.postDataJSON() ?? {}) as { text?: string };
        const text = String(body.text ?? "");
        if (text.includes("headphone")) {
          return route.fulfill({
            json: {
              intent: {
                action: "design",
                spec: SHOPPING_STUDIO_SPEC,
              },
            },
          });
        }
        return route.fulfill({
          json: {
            intent: { action: "design", spec: BRIEFING_SPEC },
            research: MOCK_RESEARCH,
          },
        });
      }
      return route.continue();
    });

    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto(`${TEST_ORIGIN}/?scope=p10-compare-studio-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // Part A: Shortlist Compare Screen routing in CrossAppBriefing
    await page.locator("[data-pa]").fill("Compare Hangzhou picks");
    await page.locator("[data-pa]").press("Enter");

    const briefing = page.locator('[data-cross-app-briefing="true"]');
    await expect(briefing.locator('[data-papp-screen="home"]')).toBeVisible({ timeout: 10_000 });

    // Shortlist 2 items -> Compare Selected (2) button appears
    await briefing.locator('[data-papp-shortlist-toggle="kerry-center"]').click();
    await briefing.locator('[data-papp-shortlist-toggle="zhejiang-art-museum"]').click();
    const compareBtn = briefing.locator("[data-papp-open-compare]");
    await expect(compareBtn).toBeVisible();
    await compareBtn.click();

    const compareScreen = briefing.locator('[data-papp-screen="compare"]');
    await expect(compareScreen).toBeVisible();
    await expect(compareScreen.locator("[data-compare-item]")).toHaveCount(2);

    // Click Back -> returns cleanly to Home with Forward enabled
    await briefing.locator("[data-papp-nav-back]").click();
    await expect(briefing.locator('[data-papp-screen="home"]')).toBeVisible();
    await expect(briefing.locator("[data-papp-nav-forward]")).toBeEnabled();

    // Part B: StudioView multi-view PApp Back & Forward parity (Shopping Product List -> Product Detail)
    await page.locator("[data-new-view]").click();
    await page.locator("[data-pa]").fill("Build a headphone shopping compare app");
    await page.locator("[data-pa]").press("Enter");

    const studio = page.locator(".studio");
    await expect(studio).toBeVisible({ timeout: 10_000 });

    // Add 2 products to the Shopping Studio PApp
    for (const [name, price, score] of [
      ["Sony WH-1000XM5", "2499", "9.4"],
      ["Bose QC Ultra", "2899", "9.2"],
    ] as const) {
      await studio.getByRole("button", { name: "Add record" }).click();
      await page.getByLabel("Product").fill(name);
      await page.getByLabel("Price").fill(price);
      await page.getByLabel("Score").fill(score);
      await page.getByRole("button", { name: "Save" }).click();
    }
    await expect(studio.locator("[data-row-drilldown]")).toHaveCount(2);

    // Click first product row -> routes into StudioSubView detail screen
    await studio.locator("[data-row-drilldown]").first().click();
    const subView = studio.locator('[data-sub-view="detail"]');
    await expect(subView).toBeVisible();
    await expect(subView.locator("[data-papp-nav-back]")).toBeEnabled();
    await expect(subView.locator("[data-papp-nav-forward]")).toBeDisabled();

    // Press Meta+[ -> returns to main product list with Forward button enabled!
    await page.locator("main").click({ position: { x: 12, y: 12 } });
    await page.keyboard.press("Meta+[");
    await expect(studio).toHaveAttribute("data-active-view", "main");
    await expect(studio.locator("[data-papp-nav-forward]")).toBeEnabled();

    // Press Meta+] -> goes forward back into product detail!
    await page.keyboard.press("Meta+]");
    await expect(studio.locator('[data-sub-view="detail"]')).toBeVisible();

    // Click Back button -> returns to main list, then click Forward button -> returns to detail!
    await studio.locator("[data-papp-nav-back]").click();
    await expect(studio).toHaveAttribute("data-active-view", "main");
    await studio.locator("[data-papp-nav-forward]").click();
    await expect(studio.locator('[data-sub-view="detail"]')).toBeVisible();

    expect(errors).toEqual([]);
  });
});
