import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_PORT = Number(process.env.UNAPP_PHASE7_PORT?.trim() || "4313");
const TEST_ORIGIN = `http://127.0.0.1:${TEST_PORT}`;

const TRANSPARENT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const MOCK_PAPP_RESEARCH = {
  version: 1,
  query: "Hangzhou West Lake weekend picks",
  queriedAt: "2026-12-26T10:00:00.000Z",
  headline: "West Lake Weekend PApp",
  curatedByLlm: true,
  targetDateLabelEn: "Weekend",
  targetDateLabelZh: "周末",
  takeawayEn:
    "Mild 19°C weekend with light afternoon breeze — ideal for lakeside tea houses and indoor galleries.",
  takeawayZh:
    "周末 19°C 微风舒适，适合西湖茶馆慢游与室内美术馆体验。",
  anchor: {
    label: "West Lake",
    displayName: "West Lake, Hangzhou",
    lat: 30.259,
    lng: 120.13,
    city: "Hangzhou",
    geocoder: "nominatim",
  },
  weather: {
    city: "Hangzhou",
    unit: "C",
    current: { temperature: 19, condition: "Partly Cloudy" },
    tomorrow: {
      date: "2026-12-27",
      weekdayEn: "Sun",
      weekdayZh: "周日",
      tempMin: 12,
      tempMax: 20,
      condition: "Partly Cloudy",
      conditionEn: "Partly Cloudy",
      conditionZh: "多云",
      precipitationProb: 15,
      windSpeedMax: 12,
      comfortHintEn: "Light jacket recommended",
      comfortHintZh: "建议穿轻薄外套",
    },
    daily: [
      {
        date: "2026-12-27",
        weekdayEn: "Sun",
        weekdayZh: "周日",
        tempMin: 12,
        tempMax: 20,
        condition: "Partly Cloudy",
        conditionEn: "Partly Cloudy",
        conditionZh: "多云",
        precipitationProb: 15,
        windSpeedMax: 12,
        comfortHintEn: "Light jacket recommended",
        comfortHintZh: "建议穿轻薄外套",
      },
    ],
  },
  recommendations: [
    {
      id: "china-national-tea-museum",
      name: "China National Tea Museum",
      title: "China National Tea Museum",
      category: "Museum",
      environment: "indoor",
      indoorOutdoor: "indoor",
      lat: 30.236,
      lng: 120.118,
      distanceKm: 2.8,
      proximityLabelEn: "2.8 km · 10 min drive",
      proximityLabelZh: "2.8 公里 · 驾车约 10 分钟",
      contextFit: "Great for breezy afternoon",
      summary: "Quiet lakeside tea heritage pavilions surrounded by Longjing terraced hills.",
      highlights: "Quiet lakeside tea heritage pavilions surrounded by Longjing terraced hills.",
      detailHighlights: [
        "Free admission with serene garden courtyards",
        "Guided Longjing tea tasting sessions available on site",
      ],
      bestTime: "10:00–12:00",
      tips: "Closed Mondays; pair with a stroll toward Maojiabu.",
      tags: ["Tea", "Indoor", "Culture"],
      sources: [
        {
          title: "Hangzhou Tea Culture Guide",
          url: "https://example.org/hangzhou-tea",
          source: "example.org",
        },
      ],
    },
    {
      id: "maojiabu-wetland-boardwalk",
      name: "Maojiabu Wetland Boardwalk",
      title: "Maojiabu Wetland Boardwalk",
      category: "Scenic",
      environment: "outdoor",
      indoorOutdoor: "outdoor",
      lat: 30.244,
      lng: 120.125,
      distanceKm: 1.7,
      proximityLabelEn: "1.7 km · 20 min walk",
      proximityLabelZh: "1.7 公里 · 步行约 20 分钟",
      contextFit: "Calm photo loop",
      summary: "Peaceful wooden boardwalk over reed marshes with far fewer crowds than Broken Bridge.",
      highlights: "Peaceful wooden boardwalk over reed marshes with far fewer crowds than Broken Bridge.",
      detailHighlights: [
        "Golden hour reflections along quiet stone bridges",
        "Flat lakeside path suitable for relaxed walks",
      ],
      bestTime: "15:30–17:30",
      tips: "Enter from Yanggong Causeway for immediate water views.",
      tags: ["Walk", "Outdoor", "Quiet"],
      sources: [
        {
          title: "Hidden West Lake Trails",
          url: "https://example.org/maojiabu",
          source: "example.org",
        },
      ],
    },
    {
      id: "zhejiang-art-museum",
      name: "Zhejiang Art Museum",
      title: "Zhejiang Art Museum",
      category: "Museum",
      environment: "indoor",
      indoorOutdoor: "indoor",
      lat: 30.231,
      lng: 120.148,
      distanceKm: 3.5,
      proximityLabelEn: "3.5 km · 12 min drive",
      proximityLabelZh: "3.5 公里 · 驾车约 12 分钟",
      contextFit: "Rain-proof backup",
      summary: "Modern architecture overlooking Nanshan Road with rotating ink painting and design shows.",
      highlights: "Modern architecture overlooking Nanshan Road with rotating ink painting and design shows.",
      detailHighlights: [
        "Spacious daylight galleries overlooking West Lake",
        "Bookshop and coffee terrace on the upper floor",
      ],
      bestTime: "13:30–16:00",
      tips: "Reserve free timed entry on weekends.",
      tags: ["Art", "Indoor", "Design"],
      sources: [
        {
          title: "Zhejiang Art Exhibitions",
          url: "https://example.org/zj-art",
          source: "example.org",
        },
      ],
    },
  ],
  guides: [],
  sources: [
    {
      pluginId: "weather",
      label: "Open-Meteo",
      labelZh: "实时天气",
      status: "ok",
    },
    {
      pluginId: "guides",
      label: "Local Guides",
      labelZh: "本地攻略",
      status: "ok",
    },
  ],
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
  throw new Error(`Timed out waiting for isolated Phase 7 server at ${url}`);
}

test.describe("Phase 7: Dual-Actor Interactive PApp, Deletion/Undo, Batch Clear & SQLite Last-Item Persistence", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase7-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(TEST_PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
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
    await waitForServer(TEST_ORIGIN);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("1. + New PApp touchpoints, Dual-Actor Interactive PApp (micro-copy cards, controls, Detail Drawer, PA pappActions live actuation)", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    let followUpReceivedPappState = false;
    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.hostname.includes("openstreetmap")) {
        return route.fulfill({
          status: 200,
          contentType: "image/png",
          body: TRANSPARENT_PNG,
        });
      }
      if (u.origin !== TEST_ORIGIN) return route.abort();

      if (u.pathname === "/api/intent") {
        const body = (req.postDataJSON() ?? {}) as {
          text?: string;
          surfaceContext?: {
            pappState?: {
              shortlistedItems?: Array<{ id: string }>;
              activeDetailItem?: { id: string } | null;
            };
          };
        };
        const text = String(body.text ?? "");
        if (text.includes("indoor") || text.includes("shortlist")) {
          if (
            body.surfaceContext?.pappState?.shortlistedItems?.some(
              (item) => item.id === "china-national-tea-museum",
            ) &&
            body.surfaceContext?.pappState?.activeDetailItem?.id ===
              "china-national-tea-museum"
          ) {
            followUpReceivedPappState = true;
          }
          return route.fulfill({
            json: {
              pappActions: [
                { type: "set_sort", sortBy: "distance" },
                {
                  type: "update_shortlist",
                  itemIds: ["zhejiang-art-museum"],
                  mode: "add",
                },
                { type: "open_detail", itemId: "zhejiang-art-museum" },
              ],
            },
          });
        }

        return route.fulfill({
          json: {
            intent: {
              action: "design",
              spec: {
                title: "West Lake Weekend PApp",
                layout: "cards",
                fields: [
                  { id: "name", label: "Spot", type: "text", required: true, options: [] },
                  {
                    id: "category",
                    label: "Category",
                    type: "choice",
                    required: true,
                    options: ["Museum", "Scenic"],
                  },
                ],
                month: null,
                filters: ["category"],
                metrics: [
                  {
                    id: "count",
                    label: "Picks",
                    op: "count",
                    field: null,
                    where: null,
                    equals: null,
                    minus: null,
                  },
                ],
                chart: null,
                limit: null,
                progress: null,
              },
            },
            research: MOCK_PAPP_RESEARCH,
          },
        });
      }
      return route.continue();
    });

    const scope = `p7-dual-${Date.now()}`;
    await page.goto(`${TEST_ORIGIN}/?scope=${scope}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // Verify official + New PApp touchpoint & empty-state labels
    const sidebar = page.locator("[data-pa-sidebar]");
    await expect(sidebar.locator("[data-new-view]")).toHaveText("New PApp");
    await expect(sidebar).toContainText("No pinned PApps yet");
    await expect(sidebar).toContainText("No recent PApps");

    // Create Dual-Actor Interactive PApp
    await page.locator("[data-pa]").fill("Plan West Lake weekend picks");
    await page.locator("[data-pa]").press("Enter");

    await expect(page.locator('[data-cross-app-briefing="true"]')).toBeVisible({
      timeout: 10_000,
    });
    // Zero portal filter/mode/sort toolbars on Answer-First PApp
    await expect(page.locator("[data-papp-controls]")).toHaveCount(0);

    // Verify concise micro-copy cards (3 cards, zero raw text-wall)
    const cards = page.locator(".cabRecCard");
    await expect(cards).toHaveCount(3);
    const summaries = await page.locator(".cabRecSummary").allInnerTexts();
    for (const s of summaries) {
      expect(s.length).toBeGreaterThan(10);
      expect(s.length).toBeLessThanOrEqual(145);
    }

    // User directly operates PApp: shortlist 1 item & click card directly to open Detail Screen
    await page
      .locator('[data-papp-shortlist-toggle="china-national-tea-museum"]')
      .click();
    await expect(
      page.locator('[data-papp-shortlist-toggle="china-national-tea-museum"]'),
    ).toHaveAttribute("aria-pressed", "true");

    await page
      .locator('[data-rec-id="china-national-tea-museum"]')
      .click();
    await expect(
      page.locator('[data-papp-detail-id="china-national-tea-museum"]'),
    ).toBeVisible();

    // PA co-operates live PApp via declarative pappActions (preserving user's shortlist!)
    await page
      .locator("[data-pa]")
      .fill("Sort by distance and shortlist Zhejiang Art Museum");
    await page.locator("[data-pa]").press("Enter");

    await expect(page.locator('[data-papp-pa-feedback="true"]')).toBeVisible({
      timeout: 10_000,
    });
    expect(followUpReceivedPappState).toBe(true);
    // PA routed directly to Zhejiang Art Museum Detail Screen
    await expect(
      page.locator('[data-papp-detail-id="zhejiang-art-museum"]'),
    ).toBeVisible();
    // Navigate back via breadcrumb to Home -> verify all 3 cards & 2 shortlisted items preserved!
    await page.locator('[data-papp-breadcrumb="0"]').click();
    await expect(page.locator(".cabRecCard")).toHaveCount(3);
    await expect(page.locator('[data-papp-shortlist-bar="true"]')).toContainText("2");

    // Verify Chinese 轻应用 touchpoints via live switch
    await page.locator("[data-settings-trigger]").click();
    await page.locator('[data-runtime-lang="zh"]').click();
    await page.keyboard.press("Escape");
    await expect(sidebar.locator("[data-new-view]")).toHaveText("新建轻应用");
    await expect(sidebar).toContainText("还没有固定的轻应用");
    await expect(sidebar).not.toContainText(/新建 PApp|固定的 PApp/);

    // Verify top-right surface action menu uses 轻应用 labels
    await page.locator("[data-surface-menu-trigger]").click();
    const surfaceMenu = page.locator("[data-surface-menu]");
    await expect(surfaceMenu).toContainText("固定此轻应用");
    await expect(surfaceMenu).toContainText("分叉此轻应用");
    await expect(surfaceMenu).toContainText("分享此轻应用");
    await expect(surfaceMenu).toContainText("删除此轻应用");
    await expect(surfaceMenu).not.toContainText(/此 PApp/);
    await page.keyboard.press("Escape");

    // Verify Command Palette uses 轻应用 copy in ZH
    await page.keyboard.press("ControlOrMeta+k");
    const cmdInput = page.locator(".cmdSearch input");
    await expect(cmdInput).toHaveAttribute("placeholder", "搜索命令、轻应用和快照");
    await expect(page.locator(".cmdList")).toContainText("固定此轻应用");
    await expect(page.locator(".cmdList")).toContainText("删除此轻应用");
    await expect(page.locator(".cmdList")).not.toContainText(/新建 PApp|此 PApp/);
    await page.keyboard.press("Escape");

    // Switch back to English -> verify EN continues to render PApp
    await page.locator("[data-settings-trigger]").click();
    await page.locator('[data-runtime-lang="en"]').click();
    await page.keyboard.press("Escape");
    await expect(sidebar.locator("[data-new-view]")).toHaveText("New PApp");
    await page.locator("[data-surface-menu-trigger]").click();
    await expect(page.locator("[data-surface-menu]")).toContainText("Pin PApp");
    await expect(page.locator("[data-surface-menu]")).toContainText("Delete PApp");
    await page.keyboard.press("Escape");

    expect(errors).toEqual([]);
  });

  test("2+3+4. Sidebar 1-click delete + Undo, 2-step Pinned delete, SurfaceActionMenu delete (including Split View), and Clear unpinned Recent keeping Pinned intact", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== TEST_ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        const body = (req.postDataJSON() ?? {}) as { text?: string };
        const text = String(body.text ?? "").trim();
        return route.fulfill({
          json: {
            intent: {
              action: "createList",
              title: text.slice(0, 32) || "Untitled PApp",
              items: ["Item A", "Item B"],
            },
          },
        });
      }
      return route.continue();
    });

    const scope = `p7-del-${Date.now()}`;
    await page.goto(`${TEST_ORIGIN}/?scope=${scope}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    const createListPApp = async (title: string) => {
      await page.locator("[data-new-view]").click();
      await page.locator("[data-pa]").fill(title);
      await page.locator("[data-pa]").press("Enter");
      await page
        .getByRole("button", { name: "Apply changes", exact: true })
        .click();
      await expect(page.locator(".checklist h1")).toHaveText(title, {
        timeout: 10_000,
      });
    };

    const sidebar = page.locator("[data-pa-sidebar]");

    // Create 3 PApps: KeepPinned, DraftOne, DraftTwo
    await createListPApp("KeepPinned");
    // Pin KeepPinned via top-right ⋯ menu
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-pin]").click();
    await page.getByRole("button", { name: /App with records/ }).click();
    await expect(
      sidebar.locator('[data-sidebar-section="pinned"]'),
    ).toHaveCount(1);

    await createListPApp("DraftOne");
    await createListPApp("DraftTwo");

    // 2. Sidebar has zero exposed row delete buttons; delete via ⋯ menu -> mandatory Delete Confirmation Modal
    const draftTwoRow = sidebar
      .locator('[data-sidebar-section="recent"]')
      .filter({ hasText: "DraftTwo" });
    await expect(draftTwoRow.locator("[data-delete-papp]")).toHaveCount(0);
    await draftTwoRow.hover();
    await draftTwoRow.locator("[data-papp-menu-trigger]").click();
    await page.locator("[data-papp-menu-delete]").click();

    // Cancel preserves DraftTwo
    const confirmModal = page.locator("[data-delete-confirm-modal]");
    await expect(confirmModal).toBeVisible();
    await expect(confirmModal).toContainText("DraftTwo");
    await confirmModal.locator("[data-delete-confirm-cancel]").click();
    await expect(confirmModal).toBeHidden();
    await expect(
      sidebar
        .locator('[data-sidebar-section="recent"]')
        .filter({ hasText: "DraftTwo" }),
    ).toHaveCount(1);

    // 3. Open Split View (DraftTwo on left, DraftOne on right) -> Delete active PApp via SurfaceActionMenu + confirm
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-split]").click();
    await page
      .locator("[data-split-menu] button", { hasText: "DraftOne" })
      .click();
    await expect(page.locator('[data-split-view="true"]')).toBeVisible();

    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator('[data-surface-menu-action="delete"]').click();
    await expect(confirmModal).toBeVisible();
    await confirmModal.locator("[data-delete-confirm-submit]").click();

    // Split view exits cleanly and promotes surviving pane ("DraftOne") with zero crashes
    await expect(page.locator('[data-split-view="false"]')).toBeVisible();
    await expect(page.locator(".checklist h1")).toHaveText("DraftOne");
    await expect(
      sidebar
        .locator('[data-sidebar-section="recent"]')
        .filter({ hasText: "DraftTwo" }),
    ).toHaveCount(0);

    // Verify Pinned ("KeepPinned") remains intact and Recent has no batch Clear button
    await expect(sidebar.locator("[data-clear-recent-papps]")).toHaveCount(0);
    await expect(
      sidebar
        .locator('[data-sidebar-section="pinned"]')
        .filter({ hasText: "KeepPinned" }),
    ).toHaveCount(1);

    expect(errors).toEqual([]);
  });

  test("5. Last-PApp deletion persists empty state to SQLite and NEVER resurrects after page.reload() or localStorage wipe", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== TEST_ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        return route.fulfill({
          json: {
            intent: {
              action: "createList",
              title: "Solo PApp To Delete",
              items: ["Temporary item"],
            },
          },
        });
      }
      return route.continue();
    });

    const scope = `p7-last-delete-${Date.now()}`;
    await page.goto(`${TEST_ORIGIN}/?storage=sqlite&scope=${scope}`);
    await expect(page.locator("[data-pa]")).toBeVisible();
    await expect(page.locator(".shell")).toHaveAttribute(
      "data-storage",
      "server",
      { timeout: 10_000 },
    );

    // 1. Create the single PApp
    await page.locator("[data-pa]").fill("Solo PApp To Delete");
    await page.locator("[data-pa]").press("Enter");
    await page
      .getByRole("button", { name: "Apply changes", exact: true })
      .click();
    await expect(page.locator(".checklist h1")).toHaveText(
      "Solo PApp To Delete",
      { timeout: 10_000 },
    );

    // Wait for SQLite to persist version >= 1
    await expect
      .poll(async () =>
        Number(
          await page.locator(".shell").getAttribute("data-storage-version"),
        ),
      )
      .toBeGreaterThanOrEqual(1);
    const versionBeforeDelete = Number(
      await page.locator(".shell").getAttribute("data-storage-version"),
    );

    // 2. Delete that very last remaining PApp via sidebar ⋯ menu + Delete Confirmation Modal
    const soloRow = page
      .locator("[data-pa-sidebar] [data-sidebar-row]")
      .filter({ hasText: "Solo PApp To Delete" });
    await soloRow.hover();
    await soloRow.locator("[data-papp-menu-trigger]").click();
    await page.locator("[data-papp-menu-delete]").click();
    await page.locator("[data-delete-confirm-submit]").click();

    // Immediately returns to clean welcome screen with 0 PApps
    await expect(page.locator("[data-pa-sidebar] [data-sidebar-row]")).toHaveCount(0);
    await expect(page.locator(".home h1")).toBeVisible();

    // 3. Wait for SQLite background save to persist the empty state (version increments!)
    await expect
      .poll(async () =>
        Number(
          await page.locator(".shell").getAttribute("data-storage-version"),
        ),
      )
      .toBeGreaterThan(versionBeforeDelete);

    // Verify directly via GET /api/workspace/state that SQLite stores tasks: []
    const serverState = await page.evaluate(async (sc) => {
      const res = await fetch(
        `/api/workspace/state?scope=${encodeURIComponent(sc)}&paId=default`,
        { credentials: "same-origin", headers: { "x-personal-agent": "1" } },
      );
      return (await res.json()) as {
        version: number;
        workspace: { tasks: unknown[] } | null;
      };
    }, scope);
    expect(serverState.workspace?.tasks).toEqual([]);

    // 4. Reload the browser normally -> 0 PApps remain (zero resurrection!)
    await page.reload();
    await expect(page.locator("[data-pa]")).toBeVisible();
    await expect(page.locator(".shell")).toHaveAttribute(
      "data-storage",
      "server",
      { timeout: 10_000 },
    );
    await expect(page.locator("[data-pa-sidebar] [data-sidebar-row]")).toHaveCount(0);
    await expect(page.locator("[data-pa-sidebar]")).toContainText("No recent PApps");

    // 5. Wipe localStorage completely and reload again -> still 0 PApps from SQLite!
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.reload();
    await expect(page.locator("[data-pa]")).toBeVisible();
    await expect(page.locator(".shell")).toHaveAttribute(
      "data-storage",
      "server",
      { timeout: 10_000 },
    );
    await expect(page.locator("[data-pa-sidebar] [data-sidebar-row]")).toHaveCount(0);
    await expect(page.locator(".home h1")).toBeVisible();

    expect(errors).toEqual([]);
  });
});
