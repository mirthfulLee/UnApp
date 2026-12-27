import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const PORT = Number(process.env.UNAPP_PHASE17B_PORT?.trim() || "4386");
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

function makeSolidPng(width: number, height: number, rgb: [number, number, number] = [230, 155, 76]): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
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

// Valid 240x150 warm-amber PNG served for mocked /api/media/image good URLs (passes R65 >= 180x110 gate)
const VALID_PNG_BYTES = makeSolidPng(240, 150);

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

function buildSplitExplorerFixture(rawQuery: string) {
  // 4 venues placed ~120–240m apart (~30–60px at zoom 15): pins stay distinct and hoverable
  // while their text labels would collide without 4-way avoidance & folding.
  const recs = [
    {
      id: "venue-1",
      title: "迎宾小馆",
      name: "迎宾小馆",
      category: "杭帮菜",
      environment: "indoor",
      visualMotif: "dining",
      imageUrl: "/api/media/image?u=https%3A%2F%2Fcdn.example.com%2Fgood-dish.png&sig=0123456789abcdef01234567",
      summary: "口碑稳定的家常杭帮菜，现炒热菜出餐快。",
      highlights: "口碑稳定的家常杭帮菜，现炒热菜出餐快。",
      tags: ["杭帮菜", "室内", "包厢充足", "人均65"],
      contextFit: "适合多人聚餐",
      lat: 30.2618,
      lng: 120.1642,
      distanceKm: 0.2,
      proximityLabelZh: "步行 3 分钟 · 0.2 km",
      proximityLabelEn: "3 min walk · 0.2 km",
      scoreMetrics: [{ label: "口碑", score: 92, maxScore: 100, valueLabel: "4.6/5" }],
      sources: [{ title: "本地食客攻略", url: "https://example.com/guide-1" }],
    },
    {
      id: "venue-2",
      title: "湖畔茶社",
      name: "湖畔茶社",
      category: "茶点",
      environment: "indoor",
      visualMotif: "dining",
      imageUrl: "/api/media/image?u=https%3A%2F%2Fcdn.example.com%2Fbroken-404.png&sig=0123456789abcdef01234567",
      summary: "临窗安静雅座，现泡龙井配手工点心。",
      highlights: "临窗安静雅座，现泡龙井配手工点心。",
      tags: ["茶点", "安静聊天", "临窗景观"],
      contextFit: "午后小聚",
      lat: 30.2614,
      lng: 120.1656,
      distanceKm: 0.25,
      proximityLabelZh: "步行 4 分钟 · 0.25 km",
      proximityLabelEn: "4 min walk · 0.25 km",
    },
    {
      id: "venue-3",
      title: "东门面馆",
      name: "东门面馆",
      category: "面食",
      environment: "indoor",
      visualMotif: "dining",
      summary: "片儿川与拌川现炒浇头，翻台快不排队。",
      highlights: "片儿川与拌川现炒浇头，翻台快不排队。",
      tags: ["面食", "性价比高", "快捷"],
      lat: 30.2606,
      lng: 120.1649,
      distanceKm: 0.28,
      proximityLabelZh: "步行 4 分钟 · 0.28 km",
      proximityLabelEn: "4 min walk · 0.28 km",
    },
    {
      id: "venue-4",
      title: "松木烤肉",
      name: "松木烤肉",
      category: "烧烤",
      environment: "indoor",
      visualMotif: "dining",
      summary: "炭火鲜切牛五花，晚间聚会氛围轻松。",
      highlights: "炭火鲜切牛五花，晚间聚会氛围轻松。",
      tags: ["烧烤", "晚间聚会", "鲜切牛肉"],
      lat: 30.2624,
      lng: 120.1651,
      distanceKm: 0.3,
      proximityLabelZh: "步行 5 分钟 · 0.3 km",
      proximityLabelEn: "5 min walk · 0.3 km",
    },
  ];

  return {
    version: 1,
    query: rawQuery,
    queriedAt: "2026-12-27T08:00:00Z",
    headline: "周边聚餐高口碑精选",
    curatedByLlm: true,
    suggestedViewMode: "cards",
    suggestedSortBy: "recommended",
    anchor: {
      label: "西湖中心",
      displayName: "杭州西湖中心",
      lat: 30.2611,
      lng: 120.1634,
    },
    takeawayZh: "4 家步行 5 分钟内可达餐厅，覆盖热炒、茶点与烤肉。",
    takeawayEn: "4 walkable picks within 5 minutes.",
    composition: {
      moodPalette: "warm-amber",
      layoutTopology: "split-explorer",
      blocks: [
        {
          type: "hero-spotlight",
          id: "hero-dining",
          title: "周边聚餐高口碑精选",
          insight: "4 家步行 5 分钟内可达餐厅，覆盖热炒、茶点与烤肉。",
          chips: [
            { label: "精选餐厅", value: "4 家", tone: "accent" },
            { label: "步行可达", value: "≤ 5 分钟", tone: "positive" },
          ],
          visualMotif: "dining",
        },
        {
          type: "visual-card-catalog",
          id: "catalog-dining",
          variant: "grid",
        },
        {
          type: "spatial-map",
          id: "map-dining",
          title: "步行圈分布地图",
        },
      ],
    },
    recommendations: recs,
    guides: [],
    sources: [{ pluginId: "maps", label: "Maps", labelZh: "地图定位", status: "ok", itemCount: 4 }],
  };
}

function buildComparisonArenaFixture(rawQuery: string) {
  const recs = [
    {
      id: "laptop-a",
      title: "AirBook 14 Pro",
      name: "AirBook 14 Pro",
      category: "轻薄本",
      visualMotif: "tech",
      summary: "1.28kg 铝合金机身，续航 17 小时适合全天移动办公。",
      highlights: "1.28kg 铝合金机身，续航 17 小时适合全天移动办公。",
      tags: ["轻薄本", "长续航", "静音风扇"],
      scoreMetrics: [
        { label: "便携性", score: 95, maxScore: 100, valueLabel: "95" },
        { label: "性能释放", score: 82, maxScore: 100, valueLabel: "82" },
      ],
      detailHighlights: ["1.28kg 轻巧随身携带", "双雷电 4 接口支持一线通"],
    },
    {
      id: "laptop-b",
      title: "Creator 16 Studio",
      name: "Creator 16 Studio",
      category: "全能本",
      visualMotif: "tech",
      summary: "16 寸高色准大屏搭配独立显卡，剪辑编译效率领先。",
      highlights: "16 寸高色准大屏搭配独立显卡，剪辑编译效率领先。",
      tags: ["全能本", "高色准屏", "独显加速"],
      scoreMetrics: [
        { label: "便携性", score: 72, maxScore: 100, valueLabel: "72" },
        { label: "性能释放", score: 96, maxScore: 100, valueLabel: "96" },
      ],
      detailHighlights: ["96W 满血独显性能释放", "3.2K 120Hz P3 广色域屏幕"],
    },
  ];

  return {
    version: 1,
    query: rawQuery,
    queriedAt: "2026-12-27T08:05:00Z",
    headline: "两款开发办公笔电深度横评",
    curatedByLlm: true,
    suggestedViewMode: "cards",
    suggestedSortBy: "recommended",
    takeawayZh: "通勤优先选 AirBook 14 Pro，重度编译剪辑选 Creator 16 Studio。",
    composition: {
      moodPalette: "ocean-indigo",
      layoutTopology: "comparison-arena",
      blocks: [
        {
          type: "hero-spotlight",
          id: "hero-tech",
          title: "两款开发办公笔电深度横评",
          insight: "通勤优先选 AirBook 14 Pro，重度编译剪辑选 Creator 16 Studio。",
          chips: [{ label: "核心对比维度", value: "3 项", tone: "accent" }],
          visualMotif: "tech",
        },
        {
          type: "comparison-arena",
          id: "arena-tech",
          title: "关键规格横向 PK",
          itemIds: ["laptop-a", "laptop-b"],
          dimensions: [
            {
              label: "重量与续航",
              valuesByItemId: {
                "laptop-a": "1.28 kg · 17h",
                "laptop-b": "1.89 kg · 11h",
              },
            },
            {
              label: "屏幕素质",
              valuesByItemId: {
                "laptop-a": "14 寸 2.8K OLED",
                "laptop-b": "16 寸 3.2K 120Hz",
              },
            },
          ],
          verdict: "高频外带选 AirBook 14 Pro；桌面主力与 GPU 负载选 Creator 16 Studio。",
        },
        {
          type: "metric-bento",
          id: "metrics-tech",
          title: "核心能力指数",
          metrics: [
            { label: "移动续航达标率", value: "95%", ratio: 0.95, tone: "positive" },
            { label: "性能冗余度", value: "96分", ratio: 0.96, tone: "accent" },
            { label: "预算匹配度", value: "88%", ratio: 0.88, tone: "neutral" },
          ],
        },
        {
          type: "visual-card-catalog",
          id: "catalog-tech",
          variant: "grid",
        },
      ],
    },
    recommendations: recs,
    guides: [],
    sources: [],
  };
}

function buildJourneyTimelineFixture(rawQuery: string) {
  const recs = [
    {
      id: "trail-1",
      title: "九溪烟树步道",
      name: "九溪烟树步道",
      category: "自然徒步",
      visualMotif: "nature",
      summary: "溪流林荫平缓好走，清晨空气清冽。",
      highlights: "溪流林荫平缓好走，清晨空气清冽。",
      tags: ["自然徒步", "平缓林荫", "溪水"],
    },
    {
      id: "trail-2",
      title: "龙井村茶园观景台",
      name: "龙井村茶园观景台",
      category: "茶园风光",
      visualMotif: "nature",
      summary: "俯瞰层叠茶山，顺路歇脚品新茶。",
      highlights: "俯瞰层叠茶山，顺路歇脚品新茶。",
      tags: ["茶园风光", "观景歇脚"],
    },
  ];

  return {
    version: 1,
    query: rawQuery,
    queriedAt: "2026-12-27T08:10:00Z",
    headline: "周末轻徒步动线与行前准备",
    curatedByLlm: true,
    suggestedViewMode: "cards",
    suggestedSortBy: "recommended",
    takeawayZh: "从九溪入口沿溪上行至龙井村，全程约 3 小时轻松不累。",
    paNote: "先按轻松半日徒步节奏排好啦，如果想加上午后咖啡或亲子玩法，直接告诉我~",
    composition: {
      moodPalette: "forest-sage",
      layoutTopology: "journey-timeline",
      blocks: [
        {
          type: "hero-spotlight",
          id: "hero-trail",
          title: "周末轻徒步动线与行前准备",
          insight: "从九溪入口沿溪上行至龙井村，全程约 3 小时轻松不累。",
          chips: [{ label: "全程耗时", value: "约 3 小时", tone: "positive" }],
          visualMotif: "nature",
        },
        {
          type: "step-timeline",
          id: "timeline-trail",
          title: "推荐动线节奏",
          steps: [
            {
              stepLabel: "09:00",
              title: "九溪入口沿溪慢走",
              detail: "林荫避晒，沿途溪石打卡拍照。",
              linkedItemId: "trail-1",
            },
            {
              stepLabel: "11:00",
              title: "登顶龙井村茶园歇脚",
              detail: "俯瞰茶山喝一杯明前绿茶补给。",
              linkedItemId: "trail-2",
            },
          ],
        },
        {
          type: "interactive-checklist",
          id: "check-gear",
          title: "出发装备清单",
          mode: "checklist",
          items: [
            { id: "g1", label: "防滑徒步鞋", hint: "溪边石板偶有湿滑", defaultChecked: true },
            { id: "g2", label: "饮用水 1L", hint: "途中补水", defaultChecked: false },
          ],
        },
        {
          type: "interactive-checklist",
          id: "calc-budget",
          title: "出行预算测算（元/人）",
          mode: "calculator",
          items: [
            { id: "c1", label: "交通往返", defaultChecked: true, weight: 30 },
            { id: "c2", label: "茶园品茶与简餐", defaultChecked: true, weight: 80 },
          ],
        },
        {
          type: "accordion-guide",
          id: "guide-trail",
          title: "实用小贴士",
          sections: [
            {
              id: "s1",
              heading: "交通与避峰建议",
              summary: "推荐 9 点前抵达",
              bullets: ["**周末 10 点后**景区路口易拥堵，建议地铁转公交。"],
              defaultOpen: true,
            },
          ],
        },
        {
          type: "visual-card-catalog",
          id: "catalog-trail",
          variant: "bento-featured",
        },
      ],
    },
    recommendations: recs,
    guides: [],
    sources: [],
  };
}

async function measureVisibleLabelOverlapArea(page: Page): Promise<{
  count: number;
  maxOverlapArea: number;
  ids: string[];
}> {
  return page.evaluate(() => {
    const nodes = Array.from(
      document.querySelectorAll<HTMLElement>("[data-map-label-id]"),
    ).filter((el) => {
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && r.width > 0 && r.height > 0;
    });

    let maxOverlapArea = 0;
    for (let i = 0; i < nodes.length; i += 1) {
      const a = nodes[i].getBoundingClientRect();
      for (let j = i + 1; j < nodes.length; j += 1) {
        const b = nodes[j].getBoundingClientRect();
        const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (dx > 0 && dy > 0) {
          maxOverlapArea = Math.max(maxOverlapArea, dx * dy);
        }
      }
    }
    return {
      count: nodes.length,
      maxOverlapArea,
      ids: nodes.map((n) => n.dataset.mapLabelId || ""),
    };
  });
}

async function mountIntentMock(
  page: Page,
  fixture: ReturnType<typeof buildSplitExplorerFixture> | ReturnType<typeof buildComparisonArenaFixture> | ReturnType<typeof buildJourneyTimelineFixture>,
  opts?: { handleMedia?: boolean },
) {
  await page.route("**/*", async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.hostname.includes("openstreetmap")) {
      return route.fulfill({
        status: 200,
        contentType: "image/png",
        body: VALID_PNG_BYTES,
      });
    }
    if (u.origin !== ORIGIN) return route.abort();

    if (opts?.handleMedia && u.pathname === "/api/media/image") {
      if (u.search.includes("good-dish.png")) {
        return route.fulfill({
          status: 200,
          contentType: "image/png",
          body: VALID_PNG_BYTES,
        });
      }
      return route.fulfill({ status: 404, body: "not found" });
    }

    if (u.pathname === "/api/intent") {
      return route.fulfill({
        json: {
          intent: { action: "design", spec: makeMiniSpec(fixture.headline) },
          research: fixture,
          ...("paNote" in fixture && fixture.paNote ? { paNote: fixture.paNote } : {}),
        },
      });
    }

    if (u.pathname === "/api/intent/stream") {
      return route.fulfill({ status: 404, body: "fallback to /api/intent" });
    }

    return route.continue();
  });
}

test.describe("Phase 17B: Visual Diversity, Art Covers, Zero Prompt Echo, Companion paNote & Smart Interactive Map", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase17b-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
      UNAPP_VAULT_DISABLE: "1",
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
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 350));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("17B.E2E.1: warm-amber split-explorer renders real proxy image + SVG fallback, zero prompt echo, zero-overlap map labels, hover reveal & pinch/scroll zoom", async ({
    page,
  }) => {
    const rawPrompt = "请帮我找西湖中心步行5分钟内适合聚餐的高口碑餐厅并带地图";
    const fixture = buildSplitExplorerFixture(rawPrompt);

    await mountIntentMock(page, fixture, { handleMedia: true });

    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(`${ORIGIN}/?scope=p17b-split-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    await page.locator("[data-pa]").fill(rawPrompt);
    await page.locator("[data-pa]").press("Enter");

    const briefing = page.locator('[data-cross-app-briefing="true"]');
    await expect(briefing).toBeVisible({ timeout: 12_000 });
    await expect(briefing).toHaveAttribute("data-papp-mood", "warm-amber");
    await expect(briefing).toHaveAttribute("data-papp-topology", "split-explorer");

    // Raw user prompt must NOT be echoed inside the briefing canvas
    await expect(briefing).not.toContainText(rawPrompt);

    // Card 1: signed proxy image loads cleanly (naturalWidth > 0)
    const card1Img = briefing.locator('[data-rec-id="venue-1"] img[data-papp-card-img="true"]');
    await expect(card1Img).toBeVisible();
    const naturalWidth = await card1Img.evaluate((el: HTMLImageElement) => el.naturalWidth);
    expect(naturalWidth).toBeGreaterThan(0);

    // Card 1 tags deduplicated: "杭帮菜" (category) and "室内" (env) stripped, max 2 kept
    const card1Tags = await briefing
      .locator('[data-rec-id="venue-1"] .cabMicroTag')
      .allTextContents();
    expect(card1Tags).toEqual(["#包厢充足", "#人均65"]);

    // Card 2 (404 broken image) & Card 3 (no image) cleanly collapse media slot to 0px with zero placeholder covers (R65)
    await expect(briefing.locator("[data-visual-motif-cover]")).toHaveCount(0);
    await expect(briefing.locator('[data-rec-id="venue-2"] .pappCardMedia')).toHaveCount(0);
    await expect(briefing.locator('[data-rec-id="venue-3"] .pappCardMedia')).toHaveCount(0);

    // Spatial map is visible side-by-side and renders numbered pins + collision-avoided labels
    const mapContainer = briefing.locator("[data-cross-app-map]");
    await expect(mapContainer).toBeVisible();
    await expect(briefing.locator("[data-map-pin-id]")).toHaveCount(5); // anchor + 4 venues
    await page.waitForTimeout(250);

    const initialOverlap = await measureVisibleLabelOverlapArea(page);
    expect(initialOverlap.count).toBeGreaterThanOrEqual(1);
    expect(initialOverlap.maxOverlapArea).toBe(0);

    // Hover a folded pin (or any venue pin not currently labeled) -> label immediately appears
    const allVenueIds = ["venue-1", "venue-2", "venue-3", "venue-4"];
    const foldedId = allVenueIds.find((id) => !initialOverlap.ids.includes(id)) ?? "venue-4";
    const targetPin = briefing.locator(`[data-map-pin-id="${foldedId}"]`);
    await targetPin.hover({ force: true });
    await expect(briefing.locator(`[data-map-label-id="${foldedId}"]`)).toBeVisible();

    // Test Mac trackpad pinch-to-zoom (`wheel` with `ctrlKey: true, deltaY: -45`)
    const zoomBeforePinch = Number(
      (await mapContainer.getAttribute("data-map-zoom")) || "0",
    );
    const scaleBefore = await page.evaluate(() => window.visualViewport?.scale ?? 1);

    await mapContainer.evaluate((el) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -45,
          ctrlKey: true,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await page.waitForTimeout(150);

    const zoomAfterPinch = Number(
      (await mapContainer.getAttribute("data-map-zoom")) || "0",
    );
    const scaleAfter = await page.evaluate(() => window.visualViewport?.scale ?? 1);
    expect(zoomAfterPinch).toBeGreaterThan(zoomBeforePinch);
    expect(scaleAfter).toBe(scaleBefore);

    // Test two-finger scroll zoom (`wheel` with `deltaY: -140`)
    await mapContainer.evaluate((el) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -140,
          ctrlKey: false,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await page.waitForTimeout(350);

    const zoomAfterScroll = Number(
      (await mapContainer.getAttribute("data-map-zoom")) || "0",
    );
    expect(zoomAfterScroll).toBeGreaterThan(zoomAfterPinch);

    // Zoom in further via pinch so pins spread apart and verify zero overlap remains 0
    for (let i = 0; i < 4; i += 1) {
      await mapContainer.evaluate((el) => {
        const r = el.getBoundingClientRect();
        el.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: -60,
            ctrlKey: true,
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height / 2,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    }
    await page.waitForTimeout(200);
    const zoomedOverlap = await measureVisibleLabelOverlapArea(page);
    expect(zoomedOverlap.count).toBeGreaterThanOrEqual(initialOverlap.count);
    expect(zoomedOverlap.maxOverlapArea).toBe(0);
  });

  test("17B.E2E.2: ocean-indigo comparison-arena renders PK matrix + metric-bento rings and opens candidate detail", async ({
    page,
  }) => {
    const rawPrompt = "帮我对比 AirBook 14 Pro 和 Creator 16 Studio 这两款电脑";
    const fixture = buildComparisonArenaFixture(rawPrompt);

    await mountIntentMock(page, fixture);

    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(`${ORIGIN}/?scope=p17b-arena-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();
    await page.locator("[data-pa]").fill(rawPrompt);
    await page.locator("[data-pa]").press("Enter");

    const briefing = page.locator('[data-cross-app-briefing="true"]');
    await expect(briefing).toBeVisible({ timeout: 12_000 });
    await expect(briefing).toHaveAttribute("data-papp-mood", "ocean-indigo");
    await expect(briefing).toHaveAttribute("data-papp-topology", "comparison-arena");

    const arena = briefing.locator('[data-papp-block="comparison-arena"]');
    await expect(arena).toBeVisible();
    await expect(arena).toContainText("1.28 kg · 17h");
    await expect(arena.locator("[data-arena-verdict]")).toContainText("AirBook 14 Pro");

    const metricBento = briefing.locator('[data-papp-block="metric-bento"]');
    await expect(metricBento).toBeVisible();
    await expect(metricBento.locator("[data-metric-tile]")).toHaveCount(3);
    await expect(metricBento.locator(".pappMetricRing")).toHaveCount(3);

    // Click candidate header -> pushes Detail Screen cleanly
    await arena.locator('[data-arena-candidate="laptop-b"]').click();
    await expect(briefing.locator('[data-papp-screen="detail"]')).toBeVisible();
    await expect(briefing.locator('[data-papp-detail-id="laptop-b"]')).toBeVisible();
    await briefing.locator("[data-papp-nav-back]").click();
    await expect(briefing.locator('[data-papp-screen="home"]')).toBeVisible();
  });

  test("17B.E2E.3: forest-sage journey-timeline + interactive checklist/calculator + warm paNote with zero sidebar dots & mobile 390px zero overflow", async ({
    page,
  }) => {
    const rawPrompt = "周末去九溪和龙井村徒步怎么安排行程和装备预算";
    const fixture = buildJourneyTimelineFixture(rawPrompt);

    await mountIntentMock(page, fixture);

    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(`${ORIGIN}/?scope=p17b-journey-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();
    await page.locator("[data-pa]").fill(rawPrompt);
    await page.locator("[data-pa]").press("Enter");

    const briefing = page.locator('[data-cross-app-briefing="true"]');
    await expect(briefing).toBeVisible({ timeout: 12_000 });
    await expect(briefing).toHaveAttribute("data-papp-mood", "forest-sage");
    await expect(briefing).toHaveAttribute("data-papp-topology", "journey-timeline");

    // Step timeline renders & links to item detail
    await expect(briefing.locator('[data-papp-block="step-timeline"] [data-timeline-step]')).toHaveCount(2);

    // Interactive checklist toggles & updates live progress
    const checklist = briefing.locator(
      '[data-papp-block="interactive-checklist"][data-checklist-mode="checklist"]',
    );
    await expect(checklist.locator("[data-checklist-progress]")).toContainText("1/2 · 50%");
    await checklist.locator('[data-checklist-item="g2"]').click();
    await expect(checklist.locator("[data-checklist-progress]")).toContainText("2/2 · 100%");

    // Interactive calculator updates total when incrementing multiplier
    const calc = briefing.locator(
      '[data-papp-block="interactive-checklist"][data-checklist-mode="calculator"]',
    );
    await expect(calc.locator("[data-calc-total]")).toHaveAttribute("data-calc-total", "110");
    await calc.locator("[data-calc-inc]").click();
    await expect(calc.locator("[data-calc-multiplier]")).toHaveText("×2");
    await expect(calc.locator("[data-calc-total]")).toHaveAttribute("data-calc-total", "220");

    // R62 warm paNote renders with mini PA avatar, zero pending question pill/popover, zero sidebar dots
    const companionNote = page.locator('[data-pa-companion-note="true"]');
    await expect(companionNote).toBeVisible();
    await expect(companionNote).toContainText("先按轻松半日徒步节奏排好啦");
    await expect(companionNote.locator('[data-pa-companion-avatar="true"]')).toBeVisible();
    await expect(page.locator("[data-pa-question-pill]")).toHaveCount(0);
    await expect(page.locator("[data-pa-question-popover]")).toHaveCount(0);
    await expect(page.locator("[data-pa-question-dot]")).toHaveCount(0);
    await expect(page.locator("[data-pa-rail-question-dot]")).toHaveCount(0);

    // Verify 390x844 mobile layout has zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // Dismissing paNote hides it cleanly
    await companionNote.locator("[data-pa-companion-dismiss]").click({ force: true });
    await expect(companionNote).toHaveCount(0);
  });
});
