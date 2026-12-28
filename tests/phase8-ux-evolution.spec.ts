import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_PORT = Number(process.env.UNAPP_PHASE8_PORT?.trim() || "4314");
const TEST_ORIGIN = `http://127.0.0.1:${TEST_PORT}`;

const TRANSPARENT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const MOCK_DISCOVERY_RESEARCH = {
  version: 1,
  query: "杭州西湖明天可能下雨，推荐附近室内游玩",
  queriedAt: "2026-12-26T10:00:00.000Z",
  headline: "西湖周边室内游玩精选",
  curatedByLlm: true,
  targetDateLabelEn: "Tomorrow",
  targetDateLabelZh: "明天",
  takeawayEn: "Light rain tomorrow (9–15°C) — ideal for indoor shopping hubs and galleries near West Lake.",
  takeawayZh: "明天小雨 9–15°C，建议优先安排杭州嘉里中心与文化展馆等室内去处。",
  anchor: {
    label: "西湖音乐喷泉",
    displayName: "西湖音乐喷泉, 杭州",
    lat: 30.2591,
    lng: 120.1636,
    city: "杭州",
    geocoder: "nominatim",
  },
  weather: {
    city: "杭州",
    unit: "C",
    current: { temperature: 12, condition: "小雨" },
    tomorrow: {
      date: "2026-12-27",
      weekdayEn: "Sun",
      weekdayZh: "周日",
      tempMin: 9,
      tempMax: 15,
      condition: "小雨",
      conditionEn: "Light Rain",
      conditionZh: "小雨",
      precipitationProb: 60,
      windSpeedMax: 14,
      comfortHintEn: "Bring an umbrella",
      comfortHintZh: "建议带伞并优先选择室内场所",
    },
    daily: [
      {
        date: "2026-12-27",
        weekdayEn: "Sun",
        weekdayZh: "周日",
        tempMin: 9,
        tempMax: 15,
        condition: "小雨",
        conditionEn: "Light Rain",
        conditionZh: "小雨",
        precipitationProb: 60,
        windSpeedMax: 14,
        comfortHintEn: "Bring an umbrella",
        comfortHintZh: "建议带伞并优先选择室内场所",
      },
    ],
  },
  recommendations: [
    {
      id: "hangzhou-kerry-center",
      name: "杭州嘉里中心",
      title: "杭州嘉里中心",
      category: "Mall",
      environment: "indoor",
      indoorOutdoor: "indoor",
      lat: 30.2624,
      lng: 120.1652,
      distanceKm: 0.45,
      proximityLabelEn: "0.45 km · 6 min walk",
      proximityLabelZh: "0.45 公里 · 步行约 6 分钟",
      contextFit: "雨天一站式避雨优选",
      summary: "紧邻湖滨与地铁凤起路站，餐饮、买手店与室内休闲一站配齐。",
      highlights: "紧邻湖滨与地铁凤起路站，餐饮、买手店与室内休闲一站配齐。",
      detailHighlights: [
        "地铁 1/2 号线凤起路站直达，雨天零淋雨",
        "负一层与三四层餐饮选择丰富",
      ],
      bestTime: "13:30–19:30",
      tips: "周末傍晚餐饮高峰建议提前取号。",
      tags: ["室内避雨", "餐饮丰富", "交通便利"],
      sources: [
        {
          title: "杭州湖滨室内攻略",
          url: "https://example.org/kerry-center",
          source: "example.org",
        },
      ],
    },
    {
      id: "zhejiang-museum-zhijiang",
      name: "浙江省博物馆之江馆区",
      title: "浙江省博物馆之江馆区",
      category: "Museum",
      environment: "indoor",
      indoorOutdoor: "indoor",
      lat: 30.1558,
      lng: 120.0894,
      distanceKm: 12.6,
      proximityLabelEn: "12.6 km · 25 min drive",
      proximityLabelZh: "12.6 公里 · 驾车约 25 分钟",
      contextFit: "文化深度避雨",
      summary: "大型室内文化展馆，涵盖越地历史与宋韵文物展陈。",
      highlights: "大型室内文化展馆，涵盖越地历史与宋韵文物展陈。",
      detailHighlights: [
        "常设通史展与特展内容扎实",
        "馆内恒温舒适适合半日慢逛",
      ],
      bestTime: "10:00–15:00",
      tips: "免费预约入馆，周一闭馆。",
      tags: ["室内展馆", "免费预约", "文化"],
      sources: [
        {
          title: "浙博之江馆参观指南",
          url: "https://example.org/zj-museum",
          source: "example.org",
        },
      ],
    },
  ],
  guides: [],
  sources: [
    { pluginId: "weather", label: "Open-Meteo", labelZh: "实时天气", status: "ok" },
    { pluginId: "guides", label: "Local Guides", labelZh: "本地攻略", status: "ok" },
  ],
};

function buildDiscoverySpec() {
  return {
    title: "西湖室内游玩精选",
    layout: "cards" as const,
    fields: [
      { id: "name", label: "地点", type: "text" as const, required: true, options: [] },
      { id: "category", label: "分类", type: "choice" as const, required: true, options: ["Mall", "Museum"] },
    ],
    month: null,
    filters: ["category"],
    metrics: [
      {
        id: "count",
        label: "精选",
        op: "count" as const,
        field: null,
        where: null,
        equals: null,
        minus: null,
      },
    ],
    chart: null,
    limit: null,
    progress: null,
  };
}

function buildMorphedScheduleSpec() {
  return {
    title: "杭州嘉里中心半日行程表",
    layout: "cards" as const,
    fields: [
      { id: "title", label: "环节", type: "text" as const, required: true, options: [] },
      { id: "time", label: "时间", type: "text" as const, required: true, options: [] },
      { id: "place", label: "地点", type: "text" as const, required: false, options: [] },
      { id: "status", label: "状态", type: "choice" as const, required: true, options: ["待开始", "已完成"] },
    ],
    month: null,
    filters: ["status"],
    metrics: [
      {
        id: "stops",
        label: "环节数",
        op: "count" as const,
        field: null,
        where: null,
        equals: null,
        minus: null,
      },
    ],
    chart: null,
    limit: null,
    progress: null,
  };
}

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
  throw new Error(`Timed out waiting for isolated Phase 8 server at ${url}`);
}

let scopeSeq = 0;
async function openIsolatedHome(page: Page, prefix: string) {
  scopeSeq += 1;
  const scope = `${prefix}-${Date.now()}-${scopeSeq}`;
  await page.goto(`${TEST_ORIGIN}/?storage=sqlite&scope=${scope}`);
  await expect(page.locator("[data-pa]")).toBeVisible({ timeout: 10_000 });
  return scope;
}

test.describe("Phase 8: Optimistic Building Stage, Morph Auto-Snapshots, Context Menus, PA Controls & Map Z-Index", () => {
  test.setTimeout(90_000);

  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase8-pw-"));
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

  test("1. 0ms optimistic PApp transition with live building stage, Recent spinner, and no .homeBack on welcome", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });

    await page.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== TEST_ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        await responseGate;
        return route.fulfill({
          json: {
            intent: {
              action: "createList",
              title: "Weekend Packing List",
              items: ["Umbrella", "Power bank"],
            },
          },
        });
      }
      return route.continue();
    });

    await openIsolatedHome(page, "p8-optimistic");

    // Welcome screen has ZERO .homeBack button
    await expect(page.locator(".homeBack")).toHaveCount(0);

    // Submit prompt -> immediately leaves welcome screen and mounts building stage at T=0ms
    await page.locator("[data-pa]").fill("Build a weekend trip packing checklist");
    await page.locator("[data-pa]").press("Enter");

    await expect(page.locator(".home")).toHaveCount(0);
    const buildStage = page.locator("[data-papp-building-stage]");
    await expect(buildStage).toBeVisible();
    await expect(buildStage).toHaveAttribute("data-building-status", "building");
    await expect(buildStage.locator("[data-building-steps]")).toBeVisible();
    await expect(buildStage.locator("[data-building-elapsed]")).toBeVisible();
    await expect(
      page.locator('[data-pa-sidebar] [data-papp-building="true"]'),
    ).toHaveCount(1);

    // Release delayed response -> settles smoothly
    releaseResponse();
    await page
      .getByRole("button", { name: "Apply changes", exact: true })
      .click();
    await expect(page.locator(".checklist h1")).toHaveText("Weekend Packing List", {
      timeout: 10_000,
    });
    await expect(page.locator("[data-papp-building-stage]")).toHaveCount(0);

    // Return to welcome screen -> still ZERO .homeBack button
    await page.locator("[data-new-view]").click();
    await expect(page.locator(".home h1")).toBeVisible();
    await expect(page.locator(".homeBack")).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test("2. Multi-turn bold morph creates PA proactive auto-snapshot with provenance pill, preview & restore", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.localStorage.setItem("personal-agent.enable-snapshots.1", "1");
    });

    let intentTurn = 0;
    await page.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (u.hostname.includes("openstreetmap")) {
        return route.fulfill({
          status: 200,
          contentType: "image/png",
          body: TRANSPARENT_PNG,
        });
      }
      if (u.origin !== TEST_ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        intentTurn += 1;
        if (intentTurn === 1) {
          return route.fulfill({
            json: {
              intent: {
                action: "design",
                spec: buildDiscoverySpec(),
              },
              research: MOCK_DISCOVERY_RESEARCH,
            },
          });
        }
        return route.fulfill({
          json: {
            intent: {
              action: "design",
              spec: buildMorphedScheduleSpec(),
            },
          },
        });
      }
      return route.continue();
    });

    await openIsolatedHome(page, "p8-morph-snapshot");

    // Turn 1: Discovery briefing PApp
    await page.locator("[data-pa]").fill("杭州西湖明天可能下雨，推荐附近室内游玩");
    await page.locator("[data-pa]").press("Enter");
    await expect(page.locator("[data-cross-app-briefing]")).toBeVisible({
      timeout: 12_000,
    });
    await expect(page.locator("[data-cross-app-briefing]")).toContainText(
      "杭州嘉里中心",
    );

    // Turn 2: Cross-phase morph prompt around chosen venue
    await page
      .locator("[data-pa]")
      .fill("围绕「杭州嘉里中心」帮我安排一个半日行程表");
    await page.locator("[data-pa]").press("Enter");

    // Morphed into schedule PApp (CrossAppBriefing detached)
    await expect(page.locator(".studio h1")).toContainText("杭州嘉里中心半日行程表", {
      timeout: 12_000,
    });
    await expect(page.locator("[data-cross-app-briefing]")).toHaveCount(0);

    // PA proactive auto-snapshot provenance pill appears at top!
    const paPill = page.locator("[data-pa-auto-snapshot-pill]");
    await expect(paPill).toBeVisible();

    // Open Snapshots modal and verify snapshotSource="pa" & badge
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-snapshot]").click();
    const snapModal = page.locator("[data-snapshot-modal]");
    await expect(snapModal).toBeVisible();
    const paSnapItem = snapModal.locator(
      '[data-snapshot-item][data-snapshot-source="pa"]',
    );
    await expect(paSnapItem).toHaveCount(1);
    await expect(paSnapItem.locator("[data-snapshot-pa-badge]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(snapModal).toBeHidden();

    // Click provenance pill View -> previews prior discovery PApp cleanly
    await page.locator("[data-pa-auto-snapshot-view]").click();
    await expect(page.locator("[data-snapshot-preview-banner]")).toBeVisible();
    await expect(page.locator("[data-cross-app-briefing]")).toBeVisible();

    // Exit preview -> back to latest morphed schedule PApp
    await page.locator("[data-snapshot-exit-preview]").click();
    await expect(page.locator("[data-snapshot-preview-banner]")).toHaveCount(0);
    await expect(page.locator(".studio h1")).toContainText("杭州嘉里中心半日行程表");

    expect(errors).toEqual([]);
  });

  test("3. Sidebar PApp right-click & ⋯ menu parity, clean chrome, and mandatory delete confirmation across reload", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.localStorage.setItem("personal-agent.enable-snapshots.1", "1");
      window.localStorage.setItem("personal-agent.enable-fork.1", "1");
    });

    await page.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== TEST_ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        const body = (route.request().postDataJSON() ?? {}) as { text?: string };
        const title = String(body.text ?? "Checklist")
          .replace(/^Create list:\s*/i, "")
          .trim();
        return route.fulfill({
          json: {
            intent: { action: "createList", title, items: ["First step"] },
          },
        });
      }
      return route.continue();
    });

    await openIsolatedHome(page, "p8-sidebar-menu");

    const createList = async (name: string) => {
      await page.locator("[data-new-view]").click();
      await page.locator("[data-pa]").fill(`Create list: ${name}`);
      await page.locator("[data-pa]").press("Enter");
      await page
        .getByRole("button", { name: "Apply changes", exact: true })
        .click();
      await expect(page.locator(".checklist h1")).toHaveText(name, {
        timeout: 10_000,
      });
    };

    await createList("Alpha Plan");
    await createList("Beta Notes");

    const sidebar = page.locator("[data-pa-sidebar]");

    // Clean Column 2 sidebar chrome checks
    await expect(sidebar.locator("[data-delete-papp]")).toHaveCount(0);
    await expect(sidebar.locator("[data-clear-recent-papps]")).toHaveCount(0);
    await expect(
      sidebar.getByRole("button", { name: "Previous view", exact: true }),
    ).toHaveCount(0);
    await expect(
      sidebar.getByRole("button", { name: "Next view", exact: true }),
    ).toHaveCount(0);
    await expect(
      sidebar.getByRole("button", { name: "History", exact: true }),
    ).toHaveCount(0);

    const betaRow = sidebar
      .locator('[data-sidebar-section="recent"]')
      .filter({ hasText: "Beta Notes" });

    // Click ⋯ trigger -> opens portaled [data-papp-context-menu]
    await betaRow.hover();
    await betaRow.locator("[data-papp-menu-trigger]").click();
    const menu = page.locator("[data-papp-context-menu]");
    await expect(menu).toBeVisible();
    for (const sel of [
      "[data-papp-menu-pin]",
      "[data-papp-menu-rename]",
      "[data-papp-menu-snapshots]",
      "[data-papp-menu-transcript]",
      "[data-papp-menu-fork]",
      "[data-papp-menu-delete]",
    ]) {
      await expect(menu.locator(sel)).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // Right-clicking the row opens the EXACT same context menu
    await betaRow.click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.locator("[data-papp-menu-delete]").click();

    // Mandatory Delete Confirmation Modal -> Cancel keeps it
    const confirmModal = page.locator("[data-delete-confirm-modal]");
    await expect(confirmModal).toBeVisible();
    await expect(confirmModal).toContainText("Beta Notes");
    await confirmModal.locator("[data-delete-confirm-cancel]").click();
    await expect(confirmModal).toHaveCount(0);
    await expect(
      sidebar
        .locator('[data-sidebar-section="recent"]')
        .filter({ hasText: "Beta Notes" }),
    ).toHaveCount(1);

    // Confirm deletion -> permanently removed across reload
    await betaRow.click({ button: "right" });
    await page.locator("[data-papp-menu-delete]").click();
    await page.locator("[data-delete-confirm-submit]").click();
    await expect(
      sidebar
        .locator('[data-sidebar-section="recent"]')
        .filter({ hasText: "Beta Notes" }),
    ).toHaveCount(0);

    await expect
      .poll(async () =>
        Number(
          await page.locator(".shell").getAttribute("data-storage-version"),
        ),
      )
      .toBeGreaterThanOrEqual(2);

    await page.reload();
    await expect(page.locator("[data-pa]")).toBeVisible();
    await expect(
      sidebar
        .locator('[data-sidebar-section="recent"]')
        .filter({ hasText: "Beta Notes" }),
    ).toHaveCount(0);
    await expect(
      sidebar
        .locator('[data-sidebar-section="recent"]')
        .filter({ hasText: "Alpha Plan" }),
    ).toHaveCount(1);

    expect(errors).toEqual([]);
  });

  test("4. Single top-left PA avatar (Column 1 only) + PA Rail right-click Edit, Pause/Resume & Delete confirmation", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await openIsolatedHome(page, "p8-pa-rail");

    // Column 2 header has ZERO avatar <img> elements; avatars live ONLY in Column 1 PA Rail
    await expect(
      page.locator("[data-pa-sidebar] .paSidebarHead img"),
    ).toHaveCount(0);
    await expect(
      page.locator("[data-pa-rail] [data-pa-rail-item] img.paRailAvatar"),
    ).toHaveCount(1);

    // Right-click sole PA -> Delete PA is disabled when total PAs <= 1
    const defaultPaBtn = page.locator(
      '[data-pa-rail] [data-pa-rail-item="default"]',
    );
    await defaultPaBtn.click({ button: "right" });
    const paMenu = page.locator('[data-pa-context-menu="default"]');
    await expect(paMenu).toBeVisible();
    await expect(paMenu.locator("[data-pa-menu-edit]")).toBeEnabled();
    await expect(paMenu.locator("[data-pa-menu-toggle-pause]")).toBeEnabled();
    await expect(paMenu.locator("[data-pa-menu-delete]")).toBeDisabled();

    // Pause active PA -> avatar shows paused indicator, Column 2 shows Paused badge, Composer shows 1-click Resume
    await paMenu.locator("[data-pa-menu-toggle-pause]").click();
    await expect(defaultPaBtn).toHaveAttribute("data-pa-paused", "true");
    await expect(
      page.locator("[data-pa-sidebar] [data-pa-sidebar-paused]"),
    ).toBeVisible();
    await expect(page.locator("[data-pa-paused-banner]")).toBeVisible();
    await expect(page.locator("[data-pa-resume-inline]")).toBeVisible();

    // 1-click inline Resume PA restores active state immediately
    await page.locator("[data-pa-resume-inline]").click();
    await expect(defaultPaBtn).not.toHaveAttribute("data-pa-paused", "true");
    await expect(page.locator("[data-pa-paused-banner]")).toHaveCount(0);

    // Create a 2nd PA so Delete PA becomes enabled
    await page.locator("[data-pa-rail] [data-pa-rail-add]").click();
    const createModal = page.locator('[data-pa-modal="create"]');
    await expect(createModal).toBeVisible();
    await createModal.locator('[data-pa-preset="travel"]').click();
    await createModal.locator("[data-pa-submit]").click();
    await expect(
      page.locator("[data-pa-rail] [data-pa-rail-item]"),
    ).toHaveCount(2);

    // Right-click the 2nd PA -> Delete PA enabled & confirmed
    const secondPaBtn = page
      .locator("[data-pa-rail] [data-pa-rail-item]")
      .nth(1);
    const secondPaId = await secondPaBtn.getAttribute("data-pa-rail-item");
    expect(secondPaId).toBeTruthy();

    await secondPaBtn.click({ button: "right" });
    const secondMenu = page.locator(`[data-pa-context-menu="${secondPaId}"]`);
    await expect(secondMenu).toBeVisible();
    await expect(secondMenu.locator("[data-pa-menu-delete]")).toBeEnabled();
    await secondMenu.locator("[data-pa-menu-delete]").click();

    // Delete Confirmation Modal -> confirm deletes PA permanently
    const confirmModal = page.locator(
      '[data-delete-confirm-modal][data-delete-confirm-kind="pa"]',
    );
    await expect(confirmModal).toBeVisible();
    await confirmModal.locator("[data-delete-confirm-submit]").click();

    await expect(
      page.locator("[data-pa-rail] [data-pa-rail-item]"),
    ).toHaveCount(1);

    await page.reload();
    await expect(
      page.locator("[data-pa-rail] [data-pa-rail-item]"),
    ).toHaveCount(1);

    expect(errors).toEqual([]);
  });

  test("5. Leaflet map z-index zero bleed under Conversation log (Transcript) and Snapshots modals", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (u.hostname.includes("openstreetmap")) {
        return route.fulfill({
          status: 200,
          contentType: "image/png",
          body: TRANSPARENT_PNG,
        });
      }
      if (u.origin !== TEST_ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        return route.fulfill({
          json: {
            intent: {
              action: "design",
              spec: buildDiscoverySpec(),
            },
            research: MOCK_DISCOVERY_RESEARCH,
          },
        });
      }
      return route.continue();
    });

    await openIsolatedHome(page, "p8-leaflet-zindex");

    await page.locator("[data-pa]").fill("杭州西湖周边室内游玩地图");
    await page.locator("[data-pa]").press("Enter");
    await expect(page.locator("[data-cross-app-briefing]")).toBeVisible({
      timeout: 12_000,
    });

    // Switch to Map tab so Leaflet map & controls are actively rendered
    const mapTab = page.locator(".cabSegBtn").filter({
      hasText: /Map|地图/,
    });
    if ((await mapTab.count()) > 0) {
      await mapTab.first().click();
    }
    const leafletMap = page.locator(".leaflet-container").first();
    await expect(leafletMap).toBeVisible({ timeout: 10_000 });
    const mapBox = await leafletMap.boundingBox();
    expect(mapBox).toBeTruthy();
    const mapCenterX = Math.round(mapBox!.x + mapBox!.width / 2);
    const mapCenterY = Math.round(mapBox!.y + mapBox!.height / 2);

    const zoomControl = leafletMap.locator(".leaflet-control-zoom").first();
    const zoomBox = await zoomControl.boundingBox();
    expect(zoomBox).toBeTruthy();
    const zoomX = Math.round(zoomBox!.x + zoomBox!.width / 2);
    const zoomY = Math.round(zoomBox!.y + zoomBox!.height / 2);

    const assertNoLeafletBleed = async () => {
      for (const [x, y] of [
        [mapCenterX, mapCenterY],
        [zoomX, zoomY],
      ]) {
        const hit = await page.evaluate(
          ([px, py]) => {
            const el = document.elementFromPoint(px, py);
            if (!el) return { ok: false, cls: "null", inLeaflet: false };
            const inLeaflet = Boolean(
              el.closest(".leaflet-container, .leaflet-pane, .leaflet-control"),
            );
            const inModalOrShade = Boolean(el.closest(".modal, .shade"));
            return {
              ok: !inLeaflet && inModalOrShade,
              cls: el.className,
              inLeaflet,
              inModalOrShade,
            };
          },
          [x, y] as const,
        );
        expect(hit.inLeaflet).toBe(false);
        expect(hit.inModalOrShade).toBe(true);
      }
    };

    // 1. Open Conversation log (Transcript) via top-right ⋯ SurfaceActionMenu
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-transcript]").click();
    await expect(page.locator(".modal.transcript")).toBeVisible();
    await assertNoLeafletBleed();
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal.transcript")).toHaveCount(0);

    // 2. Open Snapshots modal via top-right ⋯ SurfaceActionMenu
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-snapshot]").click();
    await expect(page.locator("[data-snapshot-modal]")).toBeVisible();
    await assertNoLeafletBleed();
    await page.keyboard.press("Escape");

    expect(errors).toEqual([]);
  });
});
