import test from "node:test";
import assert from "node:assert/strict";
import {
  computeMapLabelLayout,
  formatCompactMapLabel,
  rectsOverlap,
  type MapLabelPinInput,
} from "../src/mapLabelLayout.ts";
import {
  dedupeCardTags,
  isPromptEchoText,
  resolvePAppMediaUrl,
} from "../src/pappMedia.ts";
import {
  buildShareSnapshotPayload,
  generateShareSnapshotHtml,
} from "../src/shareSnapshot.ts";
import { blankWorkspace, type Task } from "../src/model.ts";
import type { CrossAppPrefetchedData } from "../src/crossAppResearchTypes.ts";

function assertZeroPairwiseOverlap(
  placements: ReturnType<typeof computeMapLabelLayout>,
) {
  const visible = placements.filter((p) => p.visible);
  for (let i = 0; i < visible.length; i += 1) {
    for (let j = i + 1; j < visible.length; j += 1) {
      assert.equal(
        rectsOverlap(visible[i].rect, visible[j].rect, 0),
        false,
        `Labels "${visible[i].id}" (${visible[i].direction}) and "${visible[j].id}" (${visible[j].direction}) must not overlap`,
      );
    }
  }
}

test("17B.1 (R61): formatCompactMapLabel strips redundant distance suffixes cleanly", () => {
  assert.equal(formatCompactMapLabel("1. 迎宾餐厅 (0.8 km)"), "1. 迎宾餐厅");
  assert.equal(formatCompactMapLabel("2. 西湖咖啡馆（步行 5 分钟）"), "2. 西湖咖啡馆");
  assert.equal(formatCompactMapLabel("3. Harbor Bistro · 1.2 km"), "3. Harbor Bistro");
});

test("17B.2 (R61): computeMapLabelLayout places nearby pair in distinct collision-free directions", () => {
  const viewport = { width: 640, height: 420 };
  const pins: MapLabelPinInput[] = [
    { id: "p1", x: 300, y: 200, label: "1. 迎宾餐厅 (0.3 km)", priority: 2000 },
    { id: "p2", x: 326, y: 204, label: "2. 湖畔小馆 (0.4 km)", priority: 1900 },
  ];
  const layout = computeMapLabelLayout(pins, viewport);
  assert.equal(layout.length, 2);
  assert.equal(layout[0].visible, true);
  assert.equal(layout[1].visible, true);
  assert.notEqual(
    layout[0].direction,
    layout[1].direction,
    "Close pair should pick distinct cardinal directions to avoid collision",
  );
  assertZeroPairwiseOverlap(layout);
});

test("17B.3 (R61): Dense 5-pin cluster folds crowded lower-priority labels, hover reveals folded pin, zoom-in expands all", () => {
  const viewport = { width: 520, height: 360 };
  // Tight cluster around (260, 180)
  const denseCoords = [
    { id: "pin-1", x: 260, y: 180, label: "1. 东门特色菜馆", priority: 2000 },
    { id: "pin-2", x: 274, y: 186, label: "2. 南苑茶社小馆", priority: 1900 },
    { id: "pin-3", x: 252, y: 194, label: "3. 湖畔创意厨房", priority: 1800 },
    { id: "pin-4", x: 268, y: 168, label: "4. 书院咖啡空间", priority: 1700 },
    { id: "pin-5", x: 282, y: 174, label: "5. 夜市风味排档", priority: 1600 },
  ];

  const denseLayout = computeMapLabelLayout(denseCoords, viewport);
  assertZeroPairwiseOverlap(denseLayout);

  const visibleDense = denseLayout.filter((p) => p.visible);
  const foldedDense = denseLayout.filter((p) => !p.visible);
  assert.ok(visibleDense.length >= 1, "At least the highest-priority pin label must be visible");
  assert.ok(
    foldedDense.length >= 1,
    "Dense 5-pin cluster at low zoom should fold colliding lower-priority labels",
  );

  // Hovering a folded pin promotes it to highest priority and forces it visible
  const targetFoldedId = foldedDense[0].id;
  const hoveredInputs = denseCoords.map((p) =>
    p.id === targetFoldedId
      ? { ...p, priority: 10_000, forceVisible: true }
      : p,
  );
  const hoveredLayout = computeMapLabelLayout(hoveredInputs, viewport);
  const hoveredPlacement = hoveredLayout.find((p) => p.id === targetFoldedId);
  assert.equal(hoveredPlacement?.visible, true, "Hovering folded pin must immediately reveal its label");

  // Zooming in (spreading coordinates apart from center) unfolds all 5 labels with zero overlap
  const zoomedCoords = denseCoords.map((p, idx) => ({
    ...p,
    x: 90 + (idx % 3) * 170,
    y: 95 + Math.floor(idx / 3) * 150,
  }));
  const zoomedLayout = computeMapLabelLayout(zoomedCoords, viewport);
  assert.equal(
    zoomedLayout.filter((p) => p.visible).length,
    5,
    "All 5 pins should expand automatically once zoom spreads them apart",
  );
  assertZeroPairwiseOverlap(zoomedLayout);
});

test("17B.4 (R63): resolvePAppMediaUrl handles same-origin desktop, cross-origin mobile companion, and unsafe URLs", () => {
  const signedPath = "/api/media/image?u=https%3A%2F%2Fcdn.example.com%2Fdish.jpg&sig=0123456789abcdef01234567";

  // Desktop same-origin keeps relative signed proxy URL
  assert.equal(
    resolvePAppMediaUrl(signedPath, {
      activeDesktopOrigin: "http://127.0.0.1:4217",
      pageOrigin: "http://127.0.0.1:4217",
    }),
    signedPath,
  );

  // Mobile companion cross-origin prepends active remote desktop origin
  assert.equal(
    resolvePAppMediaUrl(signedPath, {
      activeDesktopOrigin: "https://my-mac.tailnet.ts.net/",
      pageOrigin: "https://mobile.unapp.app",
    }),
    `https://my-mac.tailnet.ts.net${signedPath}`,
  );

  // Direct HTTPS passes; unsafe protocols are rejected
  assert.equal(
    resolvePAppMediaUrl("https://images.example.com/photo.webp"),
    "https://images.example.com/photo.webp",
  );
  assert.equal(resolvePAppMediaUrl("javascript:alert(1)"), undefined);
  assert.equal(resolvePAppMediaUrl("data:text/html,<script>alert(1)</script>"), undefined);
  assert.equal(resolvePAppMediaUrl("file:///etc/passwd"), undefined);
});

test("17B.5 (R63): dedupeCardTags and isPromptEchoText eliminate duplicate micro-copy", () => {
  const tags = dedupeCardTags({
    title: "知味观·味庄",
    name: "知味观·味庄",
    category: "杭帮菜",
    proximityLabelZh: "步行 8 分钟 · 0.6 km",
    contextFit: "室内暖气足",
    environment: "indoor",
    summary: "西湖边经典老字号，适合家庭聚餐",
    highlights: "西湖边经典老字号，适合家庭聚餐",
    tags: ["杭帮菜", "室内", "老字号", "人均80", "湖景包厢", "超出上限"],
  });
  assert.deepEqual(tags, ["人均80", "湖景包厢"]);

  assert.equal(
    isPromptEchoText("帮我推荐杭州西湖附近适合8人聚餐的餐厅", "帮我推荐杭州西湖附近适合8人聚餐的餐厅"),
    true,
  );
  assert.equal(
    isPromptEchoText("已精选 4 家步行可达的包厢聚餐餐厅", "帮我推荐杭州西湖附近适合8人聚餐的餐厅"),
    false,
  );
});

test("17B.6 (R63): Offline HTML share snapshot preserves mood palette + art motif covers and strips local proxy URLs", () => {
  const research: CrossAppPrefetchedData = {
    version: 1,
    query: "杭州美食推荐",
    queriedAt: "2026-12-27T08:00:00Z",
    headline: "西湖口碑美食精选",
    takeawayZh: "4 家高口碑餐厅覆盖杭帮菜与江浙小吃。",
    composition: {
      moodPalette: "warm-amber",
      layoutTopology: "split-explorer",
      blocks: [
        {
          type: "hero-spotlight",
          id: "hero-1",
          insight: "4 家高口碑餐厅覆盖杭帮菜与江浙小吃。",
        },
        {
          type: "visual-card-catalog",
          id: "cat-1",
          variant: "grid",
        },
      ],
    },
    recommendations: [
      {
        id: "r1",
        title: "楼外楼",
        name: "楼外楼",
        category: "杭帮菜",
        summary: "百年名店，西湖醋鱼口碑经典。",
        highlights: "百年名店，西湖醋鱼口碑经典。",
        imageUrl: "/api/media/image?u=https%3A%2F%2Fcdn.example.com%2Fa.jpg&sig=0123456789abcdef01234567",
        visualMotif: "dining",
        distanceKm: 0.7,
        proximityLabelZh: "步行 9 分钟",
        sourceUrl: "https://example.com/louwailou",
      },
    ],
    guides: [],
    sources: [],
  };

  const ws = blankWorkspace();
  const task: Task = {
    ...ws.tasks[0],
    id: "t-share-17b",
    kind: "mini",
    title: "西湖口碑美食精选",
    source: "实时推荐",
    input: "",
    note: "",
    surface: [],
    rows: [],
    search: "",
    filter: {},
    month: "",
    order: "default",
    research,
  } as unknown as Task;

  const payload = buildShareSnapshotPayload(task, { language: "zh" });
  assert.equal(payload.moodPalette, "warm-amber");
  assert.equal(payload.items.length, 1);
  assert.equal(payload.items[0].visualMotif, "dining");

  const html = generateShareSnapshotHtml(task, { language: "zh" });
  assert.ok(html.includes('body[data-mood="warm-amber"]'), "Offline HTML should include mood palette CSS");
  assert.ok(html.includes("data-offline-motif"), "Offline HTML should render inline SVG vector motif covers");
  assert.equal(
    html.includes("/api/media/image?"),
    false,
    "Offline HTML must never embed local /api/media/image proxy URLs that break offline",
  );
});
