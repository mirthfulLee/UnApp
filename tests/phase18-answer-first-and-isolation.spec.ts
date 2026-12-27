import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const PORT = Number(process.env.UNAPP_PHASE18_PORT?.trim() || "4388");
const ORIGIN = `http://127.0.0.1:${PORT}`;

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeSolidPng(
  width: number,
  height: number,
  rgb: [number, number, number] = [212, 134, 62],
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const off = y * rowSize;
    raw[off] = 0;
    for (let x = 0; x < width; x += 1) {
      raw[off + 1 + x * 3] = rgb[0];
      raw[off + 2 + x * 3] = rgb[1];
      raw[off + 3 + x * 3] = rgb[2];
    }
  }
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", deflateSync(raw)),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const GOOD_PHOTO_PNG = makeSolidPng(260, 160, [215, 145, 72]);
const TINY_ICON_PNG = makeSolidPng(40, 40, [140, 140, 140]);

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

function makeMiniSpec(title: string) {
  return {
    title,
    layout: "cards",
    fields: [
      { id: "name", label: "名称", type: "text", required: true, options: [] },
      { id: "category", label: "分类", type: "choice", required: true, options: ["推荐", "备选"] },
    ],
    month: null,
    filters: ["category"],
    metrics: [
      {
        id: "count",
        label: "条目数",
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
  };
}

function buildSpatialAnswerFixture(rawQuery: string) {
  return {
    version: 1,
    query: rawQuery,
    queriedAt: "2026-12-27T11:00:00Z",
    headline: "八人聚餐优选位置指南",
    curatedByLlm: true,
    suggestedViewMode: "map",
    suggestedSortBy: "recommended",
    anchor: {
      label: "中心广场",
      displayName: "中心广场",
      lat: 30.303,
      lng: 120.086,
    },
    takeawayZh: "4 处均支持 8 人同桌聚餐，按所在片区在右侧地图一览分布。",
    takeawayEn: "4 group-friendly dining spots mapped across east and west zones.",
    composition: {
      moodPalette: "warm-amber",
      layoutTopology: "split-explorer",
      blocks: [
        {
          type: "hero-spotlight",
          id: "hero-group",
          title: "八人聚餐优选位置指南",
          insight: "4 处均支持 8 人同桌聚餐，按所在片区在右侧地图一览分布。",
          chips: [
            { label: "精选方案", value: "4 处", tone: "accent" },
            { label: "适合人数", value: "8 人圆桌/拼桌", tone: "positive" },
          ],
        },
        {
          type: "visual-card-catalog",
          id: "catalog-group",
          variant: "grid",
        },
        {
          type: "spatial-map",
          id: "map-group",
          title: "东区与西区分布",
        },
      ],
    },
    recommendations: [
      {
        id: "spot-photo",
        title: "临湖桌餐厅",
        name: "临湖桌餐厅",
        category: "中式餐厅",
        environment: "indoor",
        imageUrl: "/api/media/image?u=https%3A%2F%2Fcdn.example.com%2Fgood-260x160.png&sig=0123456789abcdef01234567",
        summary: "独立圆桌包厢支持 8–10 人点菜聚餐，临窗视野开阔。",
        highlights: "独立圆桌包厢支持 8–10 人点菜聚餐，临窗视野开阔。",
        tags: ["可订包厢", "临湖视野"],
        contextFit: "8人圆桌",
        detailHighlights: ["二楼设多个 8–12 人独立圆桌包厢", "建议提前一天电话确认空桌"],
        lat: 30.3045,
        lng: 120.0885,
        distanceKm: 0.3,
        proximityLabelZh: "东区南侧 · 步行 4 分钟",
        proximityLabelEn: "East Zone · 4 min walk",
        sources: [{ title: "本地聚餐实测攻略", url: "https://example.com/spot-photo" }],
      },
      {
        id: "spot-tiny",
        title: "西区风味馆",
        name: "西区风味馆",
        category: "特色餐饮",
        environment: "indoor",
        imageUrl: "/api/media/image?u=https%3A%2F%2Fcdn.example.com%2Ftiny-40x40.png&sig=0123456789abcdef01234567",
        summary: "地方特色热炒与小火锅，二楼卡座适合 8 人拼桌。",
        highlights: "地方特色热炒与小火锅，二楼卡座适合 8 人拼桌。",
        tags: ["热炒小火锅", "二楼卡座"],
        lat: 30.3022,
        lng: 120.0825,
        distanceKm: 0.4,
        proximityLabelZh: "西区生活区 · 步行 5 分钟",
        proximityLabelEn: "West Zone · 5 min walk",
      },
      {
        id: "spot-broken",
        title: "东区大食堂三层",
        name: "东区大食堂三层",
        category: "学生食堂",
        environment: "indoor",
        imageUrl: "/api/media/image?u=https%3A%2F%2Fcdn.example.com%2Fmissing-404.png&sig=0123456789abcdef01234567",
        summary: "宽敞大桌区可直接拼两张四人桌，人均实惠出餐快。",
        highlights: "宽敞大桌区可直接拼两张四人桌，人均实惠出餐快。",
        tags: ["出餐快", "高性价比"],
        lat: 30.3052,
        lng: 120.0902,
        distanceKm: 0.5,
        proximityLabelZh: "东区中心 · 步行 6 分钟",
        proximityLabelEn: "East Center · 6 min walk",
      },
      {
        id: "spot-no-img",
        title: "北门茶餐厅",
        name: "北门茶餐厅",
        category: "学生食堂",
        environment: "indoor",
        summary: "港式烧腊与砂锅菜品丰富，靠窗长桌适合多人聚会。",
        highlights: "港式烧腊与砂锅菜品丰富，靠窗长桌适合多人聚会。",
        tags: ["港式风味", "靠窗长桌"],
        lat: 30.3065,
        lng: 120.085,
        distanceKm: 0.6,
        proximityLabelZh: "北门广场 · 步行 7 分钟",
        proximityLabelEn: "North Gate · 7 min walk",
      },
    ],
    guides: [],
    sources: [{ pluginId: "maps", label: "Maps", labelZh: "地图定位", status: "ok", itemCount: 4 }],
  };
}

async function setupZhHost(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("personal-agent.language.1", "zh");
  });
  await page.route("**/api/status", async (route) => {
    await route.fulfill({
      json: {
        ready: true,
        provider: "codex",
        providers: {
          codex: { ready: true, label: "Codex" },
          claude: { ready: false, label: "Claude Code" },
        },
        activeAgentId: "codex",
        enabledAgentIds: ["codex"],
        agents: [
          {
            id: "codex",
            name: "Codex",
            kind: "codex",
            ready: true,
            enabled: true,
            detected: true,
          },
        ],
      },
    });
  });
  await page.route("**/api/agents/models*", async (route) => {
    await route.fulfill({ json: { agentId: "codex", models: [], efforts: [] } });
  });
  await page.route("**/api/plugins/invoke", async (route) => {
    const req = route.request().postDataJSON() as { method?: string };
    if (req?.method === "plan_route" || req?.method === "route") {
      return route.fulfill({
        json: {
          ok: true,
          data: {
            mode: "driving",
            distanceMeters: 420,
            durationSeconds: 310,
            geometry: [
              [30.303, 120.086],
              [30.3045, 120.0885],
            ],
          },
        },
      });
    }
    return route.fulfill({ json: { ok: true, data: { items: [] } } });
  });
  await page.route("**/api/media/image*", async (route) => {
    const url = route.request().url();
    if (url.includes("good-260x160.png")) {
      return route.fulfill({
        status: 200,
        contentType: "image/png",
        body: GOOD_PHOTO_PNG,
      });
    }
    if (url.includes("tiny-40x40.png")) {
      return route.fulfill({
        status: 200,
        contentType: "image/png",
        body: TINY_ICON_PNG,
      });
    }
    return route.fulfill({ status: 404, body: "Not Found" });
  });
  await page.route(/^https:\/\/[abc]\.tile\.openstreetmap\.org\//, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: TINY_ICON_PNG,
    });
  });
}

test.describe("Phase 18 (R64 + R65 + R66 + R67): Answer-first surface, zero placeholder covers, and strict per-PApp run isolation", () => {
  let server: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase18-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
      UNAPP_VAULT_DISABLE: "1",
      UNAPP_OFFLINE_PLUGINS: "1",
    };
    delete childEnv.UNAPP_ENABLE_TEST_DEMO;
    delete childEnv.UNAPP_AGENT;
    delete childEnv.UNAPP_PROVIDER;

    server = spawn(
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
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    await waitForServer(`${ORIGIN}/api/workspace/status`);
  });

  test.afterAll(async () => {
    if (server && !server.killed) {
      server.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 350));
      if (!server.killed) server.kill("SIGKILL");
    }
    server = null;
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("R64: Strict per-PApp isolation on + 新建轻应用, zero background focus hijack, and concurrent second PApp creation", async ({
    page,
  }) => {
    await setupZhHost(page);

    let releaseA!: () => void;
    const gateA = new Promise<void>((r) => {
      releaseA = r;
    });
    let releaseC!: () => void;
    const gateC = new Promise<void>((r) => {
      releaseC = r;
    });
    let releaseD!: () => void;
    const gateD = new Promise<void>((r) => {
      releaseD = r;
    });

    await page.route("**/api/intent/stream", async (route) => {
      await route.fulfill({ status: 404, body: "fallback" });
    });
    await page.route("**/api/intent", async (route) => {
      const body = route.request().postDataJSON() as { text?: string };
      const text = String(body?.text ?? "");
      if (text.includes("任务A")) {
        await gateA;
        return route.fulfill({
          json: {
            intent: {
              action: "answer",
              title: "轻应用A完成",
              answer: "这是轻应用A在后台顺利完成的答案。",
              basis: "solo",
              evidence: "",
              reason: "",
              skills: [],
            },
          },
        });
      }
      if (text.includes("任务C")) {
        await gateC;
        return route.fulfill({
          json: {
            intent: {
              action: "answer",
              title: "轻应用C完成",
              answer: "这是并发任务C的结果。",
              basis: "solo",
              evidence: "",
              reason: "",
              skills: [],
            },
          },
        });
      }
      if (text.includes("任务D")) {
        await gateD;
        return route.fulfill({
          json: {
            intent: {
              action: "answer",
              title: "轻应用D完成",
              answer: "这是并发任务D的结果。",
              basis: "solo",
              evidence: "",
              reason: "",
              skills: [],
            },
          },
        });
      }
      return route.fulfill({
        json: {
          intent: {
            action: "answer",
            title: "默认回复",
            answer: "已完成。",
            basis: "solo",
            evidence: "",
            reason: "",
            skills: [],
          },
        },
      });
    });

    await page.goto(`${ORIGIN}/`, { waitUntil: "networkidle" });
    await expect(page.locator("[data-pa]")).toBeVisible();

    // 1) Launch PApp A (held in flight via gateA)
    await page.locator("[data-pa]").fill("任务A：整理多人聚餐方案");
    await page.locator("[data-pa]").press("Enter");

    const sidebar = page.locator("[data-pa-sidebar]");
    // Sidebar immediately shows running spinner for PApp A
    await expect(sidebar.locator('button[data-papp-running="true"]')).toHaveCount(1);

    // While viewing PApp A's building stage, its own Stop button is available
    await expect(page.getByRole("button", { name: "停止生成" })).toBeVisible();

    // 2) Click "+ 新建轻应用" to return to Welcome screen while PApp A is still running in background
    await sidebar.locator("[data-new-view]").click();
    await expect(page.getByRole("heading", { name: "今天想做什么？" })).toBeVisible();

    // Sidebar STILL shows PApp A's spinner
    await expect(sidebar.locator('button[data-papp-running="true"]')).toHaveCount(1);

    // CRITICAL R64 assertions on Welcome screen:
    // - ZERO progress bar from PApp A above composer
    await expect(page.locator('[data-composer-status="running"]')).toHaveCount(0);
    // - ZERO Stop / Interrupt / Queue busy buttons from PApp A!
    await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "打断并发送" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "加入队列" })).toHaveCount(0);
    // - Clean idle Send button ("发送指令") is present
    await expect(page.getByRole("button", { name: "发送指令" })).toBeVisible();

    // 3) Type unsent draft on Welcome screen, then let PApp A finish in the background -> ZERO focus hijack!
    const draftText = "我正在输入的草稿，绝不能被打断";
    await page.locator("[data-pa]").fill(draftText);
    releaseA();

    // Wait for PApp A to complete in sidebar (spinner disappears & title hydrates)
    await expect(sidebar.locator('button[data-papp-running="true"]')).toHaveCount(0, {
      timeout: 10_000,
    });
    await expect(sidebar).toContainText("轻应用A完成");

    // Focus MUST still be on Welcome screen AND draft text preserved intact!
    await expect(page.getByRole("heading", { name: "今天想做什么？" })).toBeVisible();
    await expect(page.locator("[data-pa]")).toHaveValue(draftText);

    // 4) Concurrent creation: start PApp C, return to + 新建轻应用, immediately start PApp D -> BOTH complete cleanly!
    await page.locator("[data-pa]").fill("任务C：第一项并发需求");
    await page.locator("[data-pa]").press("Enter");
    await expect(sidebar.locator('button[data-papp-running="true"]')).toHaveCount(1);

    await sidebar.locator("[data-new-view]").click();
    await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0);
    await page.locator("[data-pa]").fill("任务D：第二项并发需求");
    await page.locator("[data-pa]").press("Enter");

    // Both C and D are concurrently running in sidebar!
    await expect(sidebar.locator('button[data-papp-running="true"]')).toHaveCount(2);

    // Release C first while user is watching D build -> focus stays on D!
    releaseC();
    await expect(sidebar).toContainText("轻应用C完成", { timeout: 10_000 });
    await expect(sidebar.locator('button[data-papp-running="true"]')).toHaveCount(1);

    // Release D -> D finishes and opens on stage; C is also intact in sidebar
    releaseD();
    await expect(sidebar.locator('button[data-papp-running="true"]')).toHaveCount(0, {
      timeout: 10_000,
    });
    await expect(sidebar).toContainText("轻应用D完成");
    await expect(page.locator("main")).toContainText("这是并发任务D的结果");

    // Clicking C in sidebar verifies C completed into its own surface cleanly
    await sidebar.getByRole("button", { name: "轻应用C完成", exact: true }).click();
    await expect(page.locator("main")).toContainText("这是并发任务C的结果");
  });

  test("R65 + R66 + R67: Answer-first spatial PApp has zero portal toolbars, zero overview travel modes, zero placeholder covers, collapsed bad/tiny media, natural follow-up copy, and 390px mobile zero overflow", async ({
    page,
  }) => {
    await setupZhHost(page);
    await page.setViewportSize({ width: 1280, height: 820 });

    const queryText = "有哪些食堂支持 8 人多人聚餐，分别在什么位置？";
    await page.route("**/api/intent/stream", async (route) => {
      await route.fulfill({ status: 404, body: "fallback" });
    });
    await page.route("**/api/intent", async (route) => {
      return route.fulfill({
        json: {
          intent: { action: "design", spec: makeMiniSpec("八人聚餐优选位置指南") },
          research: buildSpatialAnswerFixture(queryText),
        },
      });
    });

    await page.goto(`${ORIGIN}/`, { waitUntil: "networkidle" });
    await page.locator("[data-pa]").fill(queryText);
    await page.locator("[data-pa]").press("Enter");

    const briefing = page.locator('[data-cross-app-briefing="true"]');
    await expect(briefing).toBeVisible({ timeout: 12_000 });

    // 1) R67 + R66: Zero portal filter/mode/sort/indoor-outdoor toolbars!
    await expect(briefing.locator("[data-papp-controls]")).toHaveCount(0);
    await expect(briefing.locator("[data-papp-env]")).toHaveCount(0);
    await expect(briefing.locator("[data-papp-mode]")).toHaveCount(0);
    await expect(briefing.locator("[data-papp-sort]")).toHaveCount(0);
    await expect(briefing).not.toContainText("不限室内外");
    await expect(briefing).not.toContainText("综合推荐");
    await expect(briefing).not.toContainText("已优先筛选");

    // 2) R67: All 4 curated answer cards + all overview map markers (anchor + 4 items) visible immediately!
    await expect(briefing.locator(".cabRecCard")).toHaveCount(4);
    const mapBlock = briefing.locator('[data-papp-block="spatial-map"]');
    await expect(mapBlock).toBeVisible();
    await expect(mapBlock.locator("[data-map-pin-id]")).toHaveCount(5);

    // 3) R67: ZERO [驾车 / 骑行 / 步行] buttons on overview spatial map!
    await expect(mapBlock.getByRole("button", { name: "驾车" })).toHaveCount(0);
    await expect(mapBlock.getByRole("button", { name: "骑行" })).toHaveCount(0);
    await expect(mapBlock.getByRole("button", { name: "步行" })).toHaveCount(0);

    // 4) R66: Zero card-face button rows (Details / Route / Read guide stripped from card faces)
    await expect(briefing.locator(".cabRecActions")).toHaveCount(0);
    await expect(briefing.locator("[data-papp-open-detail]")).toHaveCount(0);
    await expect(briefing.locator("[data-papp-open-route]")).toHaveCount(0);

    // 5) R65: Zero VisualMotifCover placeholders anywhere; valid 260x160 photo renders,
    // while tiny 40x40 image, 404 broken image, and imageless item all collapse cleanly to 0px!
    await expect(briefing.locator("[data-visual-motif-cover]")).toHaveCount(0);
    const goodImg = briefing.locator('[data-rec-id="spot-photo"] img[data-papp-card-img="true"]');
    await expect(goodImg).toBeVisible();
    const goodW = await goodImg.evaluate((el: HTMLImageElement) => el.naturalWidth);
    expect(goodW).toBeGreaterThanOrEqual(180);

    await expect(briefing.locator('[data-rec-id="spot-tiny"] .pappCardMedia')).toHaveCount(0, {
      timeout: 5_000,
    });
    await expect(briefing.locator('[data-rec-id="spot-broken"] .pappCardMedia')).toHaveCount(0, {
      timeout: 5_000,
    });
    await expect(briefing.locator('[data-rec-id="spot-no-img"] .pappCardMedia')).toHaveCount(0);

    // 6) R67: Active-PApp composer placeholder uses natural phrasing (zero BI jargon)
    const composerInput = page.locator("[data-pa]");
    await expect(composerInput).toHaveAttribute(
      "placeholder",
      "继续追问，或补充你的偏好…",
    );

    // 7) R66: Direct click on card navigates to secondary Detail screen (where Route & Source live)
    await briefing.locator('[data-rec-id="spot-photo"]').click();
    const detailScreen = briefing.locator('[data-papp-screen="detail"]');
    await expect(detailScreen).toBeVisible();
    await expect(detailScreen).toHaveAttribute("data-papp-detail-id", "spot-photo");
    await expect(detailScreen.locator('[data-papp-push-route="spot-photo"]')).toBeVisible();
    await expect(detailScreen.locator("[data-papp-push-reader]")).toBeVisible();

    // 8) R67: Opening Route screen from Detail DOES show travel-mode tabs ([驾车 / 骑行 / 步行])
    await detailScreen.locator('[data-papp-push-route="spot-photo"]').click();
    const routeScreen = briefing.locator('[data-papp-screen="route"]');
    await expect(routeScreen).toBeVisible();
    await expect(routeScreen.locator('[data-papp-route-mode="driving"]')).toBeVisible();
    await expect(routeScreen.locator('[data-papp-route-mode="cycling"]')).toBeVisible();
    await expect(routeScreen.locator('[data-papp-route-mode="walking"]')).toBeVisible();

    // Go back to Home and verify 390x844 mobile zero horizontal overflow
    await briefing.locator('[data-papp-breadcrumb="0"]').click();
    await expect(briefing.locator('[data-papp-screen="home"]')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(mobileOverflow).toBe(false);
  });
});
