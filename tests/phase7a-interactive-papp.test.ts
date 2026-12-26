import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod/v4";
import {
  cleanLeadGenText,
  countLeadGenSpamSignals,
  extractArticleFromHtml,
  isLeadGenSpamText,
  isSeoMultiPipeTitle,
  stripLeadGenParagraphs,
} from "../bridge/pluginDrivers/htmlExtract.ts";
import {
  filterAndRerankSearchResults,
  isGenericPortalNoise,
} from "../bridge/pluginDrivers/searchDrivers.ts";
import {
  curatedPAppPayloadSchema,
  llmPAppActuationSchema,
  parseLlmCurationOutput,
} from "../bridge/pappLlmSchemas.ts";
import {
  MAX_CARD_SUMMARY_ZH_CHARS,
  applyPAppActions,
  parsePAppActions,
  sanitizeCardMicroCopy,
  sanitizeCuratedPAppItem,
} from "../src/pappContract.ts";
import {
  actuatePAppWithProvider,
  attachCommandResearch,
  curatePAppWithProvider,
  enrichCuratedItemsWithGeolocation,
  executeCrossAppResearch,
} from "../bridge/crossAppResearch.ts";
import {
  MAX_RESEARCH_DOSSIER_CHARS,
  STATIC_STREAM_PREFIX,
  buildPrefixStablePrompt,
  summarizeSurfaceOutline,
} from "../bridge/promptOptimizer.ts";
import {
  MAX_SURFACE_CONTEXT_BYTES,
  assertSafeSurfaceContext,
  buildActiveSurfaceContext,
} from "../src/surfaceContext.ts";
import { applyPAppActionsToTask, hydrateMiniWithResearch } from "../src/crossAppHydrate.ts";
import { active, blankWorkspace } from "../src/model.ts";
import { install } from "../src/studio.ts";
import { buildCrossAppRecommendationSpec } from "../bridge/crossAppResearch.ts";
import type { Command } from "../src/protocol.ts";
import type { CrossAppPrefetchedData } from "../src/crossAppResearchTypes.ts";

function makeTempEnv(prefix: string, extra: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_RUNTIME_CONFIG: join(dir, "runtime.json"),
    UNAPP_VAULT_DIR: join(dir, "vault"),
    UNAPP_VAULT_DISABLE: "1",
    UNAPP_OFFLINE_PLUGINS: "",
    UNAPP_PLUGIN_TEST_BASE_URL: "",
    ...extra,
  };
  return {
    dir,
    env,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeCommand(text: string, overrides: Partial<Command> = {}): Command {
  return {
    lang: "zh",
    provider: "codex",
    text,
    today: "2026-12-26",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
    ...overrides,
  };
}

function makeSampleResearch(): CrossAppPrefetchedData {
  return {
    version: 1,
    query: "杭州浙大玉泉校区明天天气与圣诞活动推荐",
    queriedAt: "2026-12-26T10:00:00.000Z",
    headline: "杭州圣诞活动 · 玉泉出发",
    curatedByLlm: true,
    targetDateLabelZh: "明天",
    targetDateLabelEn: "Tomorrow",
    anchor: {
      label: "浙大玉泉校区",
      displayName: "杭州 · 浙江大学玉泉校区",
      lat: 30.2661,
      lng: 120.1181,
      city: "杭州",
      geocoder: "photon",
    },
    takeawayZh: "明日晴冷（2–10°C），推荐傍晚先逛天目里冬日市集，再去湖滨银泰看圣诞灯光。",
    recommendations: [
      {
        id: "tianmuli",
        title: "天目里冬日市集",
        name: "天目里冬日市集",
        placeQuery: "杭州天目里",
        category: "圣诞市集",
        environment: "mixed",
        indoorOutdoor: "mixed",
        summary: "离玉泉最近的艺术街区市集，热红酒与手作摊位氛围感十足。",
        highlights: "离玉泉最近的艺术街区市集，热红酒与手作摊位氛围感十足。",
        tags: ["热红酒", "手作市集", "近玉泉"],
        contextFit: "明日晴冷 · 傍晚打卡佳",
        detailHighlights: [
          "下沉广场有冬日限定手作与热红酒摊位",
          "怕冷可随时进美术馆与茑屋书店暖和逛展",
        ],
        bestTime: "15:30–20:30",
        tips: "周末傍晚人流增多，建议提前打车或骑行前往。",
        lat: 30.2672,
        lng: 120.0956,
        distanceKm: 2.2,
        directionZh: "西",
        proximityLabelZh: "距浙大玉泉校区 2.2 km · 西 · 骑行约 10 分钟",
        sources: [
          {
            title: "杭州天目里冬日市集实测",
            url: "https://example.com/guides/tianmuli",
            source: "xiaohongshu",
          },
        ],
      },
      {
        id: "hubin-in77",
        title: "湖滨银泰in77圣诞树",
        name: "湖滨银泰in77圣诞树",
        placeQuery: "杭州湖滨银泰in77",
        category: "街区夜游",
        environment: "indoor",
        indoorOutdoor: "indoor",
        summary: "西湖边地标巨型圣诞树与整点灯光秀，室内外逛吃一站式。",
        highlights: "西湖边地标巨型圣诞树与整点灯光秀，室内外逛吃一站式。",
        tags: ["巨型圣诞树", "灯光秀", "地铁直达"],
        contextFit: "室内温暖 · 晚间打卡佳",
        lat: 30.2571,
        lng: 120.1588,
        distanceKm: 4.0,
        directionZh: "东",
        proximityLabelZh: "距浙大玉泉校区 4.0 km · 东 · 打车约 12 分钟",
      },
      {
        id: "kerry-center",
        title: "杭州嘉里中心圣诞小镇",
        name: "杭州嘉里中心圣诞小镇",
        placeQuery: "杭州嘉里中心",
        category: "艺术展演",
        environment: "indoor",
        indoorOutdoor: "indoor",
        summary: "中庭欧式圣诞小镇与定时飘雪互动，室内温暖好出片。",
        highlights: "中庭欧式圣诞小镇与定时飘雪互动，室内温暖好出片。",
        tags: ["飘雪互动", "欧式小镇"],
        contextFit: "全天候室内 · 保暖舒适",
        lat: 30.2626,
        lng: 120.1636,
        distanceKm: 4.4,
        directionZh: "东",
        proximityLabelZh: "距浙大玉泉校区 4.4 km · 东 · 打车约 13 分钟",
      },
    ],
    guides: [
      {
        title: "杭州天目里冬日市集实测",
        url: "https://example.com/guides/tianmuli",
        snippet: "天目里冬日市集热红酒与手作摊位全攻略。",
        source: "social-guides",
      },
    ],
    sources: [
      { pluginId: "weather", label: "Weather", labelZh: "实时天气", status: "ok", itemCount: 2 },
      { pluginId: "social-guides", label: "Guides", labelZh: "社区攻略", status: "ok", itemCount: 3 },
    ],
  };
}

test("Anti-spam filter & HTML extractor eliminate tour-agency ads, WeChat/phone lead-gen, and multi-pipe SEO titles", () => {
  // Multi-pipe SEO stuffed titles
  assert.equal(
    isSeoMultiPipeTitle("杭州旅游攻略 | 杭州酒店推荐 | 杭州必去景点 | 杭州旅行社自由行"),
    true,
  );
  assert.equal(isSeoMultiPipeTitle("杭州天目里圣诞市集打卡攻略"), false);

  // Tour-agency & WeChat hotline lead-gen detection
  const spamSamples = [
    "幸好朋友推荐了趣哇旅游本地金牌领队小黄☎️24小时热线：18107445547【长按复制微信搜索添加】",
    "2026十一月杭州五日游纯玩无购物人均只需1280，宝国国际旅行许可证号L-SH-00076",
    "免费咨询金牌导游加微信同号13800138000，纯玩团无强制购物",
  ];
  for (const s of spamSamples) {
    assert.equal(isLeadGenSpamText(s), true, `Expected spam detection for: ${s}`);
    assert.ok(countLeadGenSpamSignals(s) >= 2);
  }
  assert.equal(
    isLeadGenSpamText("天目里下沉广场本周末有热红酒与手作圣诞市集，地铁3号线可达。"),
    false,
  );

  // Mixed article: HTML extractor excises spam paragraphs while retaining genuine guide paragraphs
  const mixedHtml = `
    <!doctype html><html><head><title>杭州圣诞周末攻略</title></head><body>
      <article>
        <p>第一站推荐天目里冬日市集，手作摊位和热红酒氛围超浓，傍晚亮灯特别出片。</p>
        <p>幸好朋友推荐了趣哇旅游本地金牌领队小黄☎️24小时热线：18107445547【长按复制微信搜索添加】，纯玩无购物人均只需880。</p>
        <p>第二站去湖滨银泰in77，中庭有巨型圣诞树灯光秀，晚饭后顺路沿着西湖边散步。</p>
        <p>宝国国际旅行许可证号L-SH-00076，欢迎扫码咨询跟团报价。</p>
      </article>
    </body></html>
  `;
  const extracted = extractArticleFromHtml(mixedHtml, "https://example.com/mixed-guide");
  assert.equal(extracted.paragraphs.length, 2);
  assert.ok(extracted.paragraphs[0].includes("天目里"));
  assert.ok(extracted.paragraphs[1].includes("湖滨银泰"));
  assert.equal(
    extracted.paragraphs.some((p) => /趣哇旅游|18107445547|许可证号|长按复制微信/.test(p)),
    false,
  );

  const stripped = stripLeadGenParagraphs([
    "正常攻略段落：嘉里中心中庭每晚七点有飘雪互动表演。",
    "联系本地金牌领队小黄18107445547长按复制微信免费咨询。",
  ]);
  assert.equal(stripped.clean.length, 1);
  assert.equal(stripped.removedCount, 1);
  assert.equal(cleanLeadGenText("天目里很好玩【长按复制微信18107445547】值得一去").includes("18107445547"), false);

  // Search reranker rejects lead-gen spam & multi-pipe SEO while ranking real seasonal guides top
  const query = "杭州 圣诞 活动 攻略";
  const candidates = [
    {
      title: "杭州旅游 | 酒店预订 | 热门景点预约 | 自由行纯玩团",
      url: "https://spam.example.com/seo",
      snippet: "杭州热门景点预约三四月间来最美。",
      source: "web-search",
    },
    {
      title: "杭州圣诞3天怎么玩？趣哇旅游金牌领队推荐",
      url: "https://www.163.com/dy/article/spam-ad.html",
      snippet: "本地金牌领队小黄☎️24小时热线：18107445547【长按复制微信搜索添加】",
      source: "web-search",
    },
    {
      title: "小红书杭州圣诞市集攻略：天目里与湖滨银泰in77",
      url: "https://www.xiaohongshu.com/explore/real-xmas",
      snippet: "今年圣诞杭州最值得打卡的热红酒市集、巨型圣诞树与室内艺术展。",
      source: "social-guides",
    },
  ];
  assert.equal(isGenericPortalNoise(candidates[0], query), true);
  assert.equal(isGenericPortalNoise(candidates[1], query), true);
  assert.equal(isGenericPortalNoise(candidates[2], query), false);

  const ranked = filterAndRerankSearchResults(candidates, query, 10);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].url, "https://www.xiaohongshu.com/explore/real-xmas");
});

test("LLM structured curation parser, hard micro-copy sanitizer, and post-curation geolocation enforce strict quality & accuracy", async () => {
  // Micro-copy sanitizer caps card face to 1 concise sentence <= 56 zh chars and strips raw spam
  const hugeRawScrape =
    "杭州热门景点预约攻略三四月间西湖最美。幸好朋友推荐了趣哇旅游本地金牌领队小黄☎️24小时热线：18107445547【长按复制微信搜索添加】。" +
    "这里还有超长三百字游记废话".repeat(12);
  const micro = sanitizeCardMicroCopy(hugeRawScrape, "天目里市集");
  assert.ok(micro.length <= MAX_CARD_SUMMARY_ZH_CHARS, `Summary too long: ${micro.length}`);
  assert.equal(/18107445547|趣哇旅游|长按复制微信/.test(micro), false);

  const sanitizedItem = sanitizeCuratedPAppItem(
    {
      id: "Hubin IN77!",
      title: "湖滨银泰in77圣诞树 | 酒店 | 攻略 | 广告",
      category: "街区夜游",
      environment: "indoor",
      summary: "西湖边巨型圣诞树与整点灯光秀，室内温暖逛吃一站式体验。第二句不应该出现在主卡片正面上以免造成文字墙。",
      tags: ["巨型圣诞树", "灯光秀", "地铁直达", "多余第四个标签"],
      detailHighlights: ["亮灯时间每晚18:00开始", "B区中庭有热红酒快闪店"],
      sources: [
        { title: "有效来源", url: "https://example.com/guide-1" },
        { title: "危险链接", url: "javascript:alert(1)" },
      ],
    },
    0,
    "zh",
  );
  assert.equal(sanitizedItem.id, "hubin-in77");
  assert.equal(sanitizedItem.title, "湖滨银泰in77圣诞树");
  assert.ok((sanitizedItem.summary?.length ?? 0) <= MAX_CARD_SUMMARY_ZH_CHARS);
  assert.equal(sanitizedItem.summary?.includes("第二句"), false);
  assert.equal(sanitizedItem.tags?.length, 3);
  assert.equal(sanitizedItem.sources?.length, 1);
  assert.equal(sanitizedItem.sources?.[0].url, "https://example.com/guide-1");

  // Verify OpenAI-strict JSON schema on both LLM curation and actuation schemas
  for (const sc of [
    z.toJSONSchema(curatedPAppPayloadSchema),
    z.toJSONSchema(llmPAppActuationSchema),
  ]) {
    function visit(node: any) {
      if (!node || typeof node !== "object") return;
      if (node.type === "object") {
        assert.equal(node.additionalProperties, false);
        const props = Object.keys(node.properties ?? {});
        const req = new Set(node.required ?? []);
        for (const p of props) assert.ok(req.has(p), `Missing required prop ${p}`);
      }
      for (const v of Object.values(node)) {
        if (Array.isArray(v)) v.forEach(visit);
        else visit(v);
      }
    }
    visit(sc);
  }

  // End-to-end curatePAppWithProvider + post-curation geolocation (rejects out-of-city namesake & city-centroid)
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const q = url.searchParams.get("q") || "";
    if (url.pathname === "/maps/photon") {
      if (/湖滨银泰|in77/i.test(q)) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            features: [
              // Out-of-city namesake in Beijing MUST be rejected!
              {
                geometry: { coordinates: [116.4, 39.9] },
                properties: { name: "银泰in88", city: "北京市", osm_value: "mall" },
              },
              // Real Hangzhou Hubin in77
              {
                geometry: { coordinates: [120.1588, 30.2571] },
                properties: { name: "湖滨银泰in77", city: "杭州市", osm_value: "mall" },
              },
            ],
          }),
        );
        return;
      }
      if (/天目里/.test(q)) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            features: [
              {
                geometry: { coordinates: [120.0956, 30.2672] },
                properties: { name: "天目里", city: "杭州市", osm_value: "arts_centre" },
              },
            ],
          }),
        );
        return;
      }
      // Generic city-centroid fallback MUST be rejected!
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          features: [
            {
              geometry: { coordinates: [120.1551, 30.2741] },
              properties: { name: "杭州市", city: "杭州市", osm_value: "city" },
            },
          ],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const { env, cleanup } = makeTempEnv("unapp-7a-curate-", {
    UNAPP_PLUGIN_TEST_BASE_URL: baseUrl,
  });

  try {
    const baseResearch = makeSampleResearch();
    baseResearch.recommendations = [];
    const mockProvider = {
      id: "codex" as const,
      async infer(req: any) {
        assert.equal(req.pappTask, "curate");
        assert.ok(req.evidence.length >= 1);
        return {
          headline: "杭州圣诞精选 · 玉泉出发",
          takeaway: "明日晴冷适合傍晚出行，优先逛天目里市集与湖滨银泰圣诞树。",
          suggestedViewMode: "map",
          suggestedSortBy: "distance",
          items: [
            {
              id: "tianmuli",
              title: "天目里冬日市集",
              placeQuery: "杭州天目里",
              addressHint: "西湖区天目山路398号",
              category: "圣诞市集",
              environment: "mixed",
              summary: "离玉泉仅2公里多的艺术街区市集，热红酒与手作氛围拉满。",
              tags: ["热红酒", "手作市集", "近玉泉"],
              contextFit: "明日晴冷 · 傍晚打卡佳",
              highlights: ["下沉广场热红酒与圣诞树", "室内美术馆和茑屋书店随时取暖"],
              bestTime: "15:30–20:30",
              tips: "傍晚降温快记得戴围巾。",
              sourceIndices: [0],
            },
            {
              id: "in77",
              title: "湖滨银泰in77圣诞树",
              placeQuery: "杭州湖滨银泰in77",
              addressHint: "延安路258号",
              category: "街区夜游",
              environment: "indoor",
              summary: "西湖湖滨地标巨型圣诞树灯光秀，室内餐饮购物很方便。",
              tags: ["巨型圣诞树", "灯光秀"],
              contextFit: "室内温暖 · 晚间打卡佳",
              highlights: ["B区中庭巨型圣诞装置", "湖滨步行街夜景"],
              bestTime: "17:30–21:30",
              tips: "地铁1号线龙翔桥站直达。",
              sourceIndices: [0],
            },
            {
              id: "unindexed-spot",
              title: "未知小众快闪展",
              placeQuery: "杭州未知小众快闪展",
              addressHint: "",
              category: "艺术展演",
              environment: "indoor",
              summary: "独立设计师冬日限定快闪，安静适合喝咖啡聊天。",
              tags: ["小众展览", "安静"],
              contextFit: "室内舒适",
              highlights: ["需提前预约入场"],
              bestTime: "13:00–18:00",
              tips: "建议避开下午高峰。",
              sourceIndices: [0],
            },
          ],
        };
      },
    };

    const curated = await curatePAppWithProvider(
      mockProvider,
      makeCommand("杭州浙大玉泉校区明天天气如何？搜一下小红书圣诞节活动推荐几个"),
      {
        plan: {
          shouldRun: true,
          isMultiApp: true,
          isRecommendationOrSynthesis: true,
          anchorQuery: "杭州浙大玉泉校区",
          broadCity: "杭州",
          temporalTarget: "tomorrow",
          calls: [],
        },
        prefetched: baseResearch,
        dossierText: "dossier",
        executedQueries: [],
      },
      { signal: new AbortController().signal, env },
    );

    assert.ok(curated);
    assert.equal(curated.curatedByLlm, true);
    assert.equal(curated.recommendations.length, 3);

    const tml = curated.recommendations.find((r) => r.id === "tianmuli")!;
    const in77 = curated.recommendations.find((r) => r.id === "in77")!;
    const unindexed = curated.recommendations.find((r) => r.id === "unindexed-spot")!;

    assert.ok(typeof tml.distanceKm === "number" && tml.distanceKm >= 1.5 && tml.distanceKm <= 3.0);
    assert.equal(tml.directionZh, "西");
    assert.ok(typeof in77.distanceKm === "number" && in77.distanceKm >= 3.5 && in77.distanceKm <= 4.5);
    assert.equal(in77.directionZh, "东");
    assert.equal(in77.sources?.[0].url, "https://example.com/guides/tianmuli");
    // City-centroid fallback for unindexed spot MUST be rejected (no bogus 5.2km coordinate!)
    assert.equal(unindexed.lat, undefined);
    assert.equal(unindexed.distanceKm, undefined);

    // Direct parseLlmCurationOutput check
    const parsedDirect = parseLlmCurationOutput({ invalid: true }, baseResearch.guides, "zh");
    assert.equal(parsedDirect, null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup();
  }
});

test("Dual-Actor surfaceContext serializes live pappState cleanly within byte cap and preserves it in prompt outline", () => {
  const research = makeSampleResearch();
  research.interactionState = {
    activeCategoryFilter: "圣诞市集",
    activeEnvFilter: "indoor",
    sortBy: "distance",
    viewMode: "shortlist",
    shortlistedIds: ["tianmuli", "hubin-in77"],
    activeDetailItemId: "tianmuli",
    activeRoute: { itemId: "hubin-in77", mode: "cycling" },
  };

  const ws = blankWorkspace();
  const spec = buildCrossAppRecommendationSpec(research, "zh");
  install(ws, spec, "Codex", undefined, research.query);
  const task = active(ws);
  assert.equal(task.kind, "mini");
  hydrateMiniWithResearch(task, research, "zh");

  const ctx = buildActiveSurfaceContext(ws, { viewport: "desktop" });
  assert.ok(ctx);
  assert.ok(ctx.pappState);
  assert.equal(ctx.pappState.activeCategoryFilter, "圣诞市集");
  assert.equal(ctx.pappState.activeEnvFilter, "indoor");
  assert.equal(ctx.pappState.sortBy, "distance");
  assert.equal(ctx.pappState.viewMode, "shortlist");
  assert.deepEqual(
    ctx.pappState.shortlistedItems.map((x) => x.id),
    ["tianmuli", "hubin-in77"],
  );
  assert.deepEqual(ctx.pappState.activeDetailItem, {
    id: "tianmuli",
    title: "天目里冬日市集",
  });
  assert.equal(ctx.pappState.activeRoute?.screen, "route");
  assert.equal(ctx.pappState.activeRoute?.itemId, "hubin-in77");
  assert.equal(ctx.pappState.activeRoute?.mode, "cycling");
  assert.equal(ctx.pappState.activeRoute?.canGoBack, true);
  assert.equal(ctx.pappState.activeRoute?.canGoForward, false);
  assert.equal(ctx.pappState.allItemsOutline.length, 3);
  assert.ok(ctx.pappState.supportedPAppActions.includes("update_shortlist"));

  // Must pass strict surfaceContext security guards & byte budget
  assert.doesNotThrow(() => assertSafeSurfaceContext(ctx));
  assert.ok(Buffer.byteLength(JSON.stringify(ctx), "utf8") <= MAX_SURFACE_CONTEXT_BYTES);

  // Prompt outline retains pappState for LLM awareness while keeping STATIC_STREAM_PREFIX byte-identical
  const outline = summarizeSurfaceOutline(ctx);
  assert.ok(outline?.pappState);
  assert.equal(outline?.pappState?.shortlistedItems.length, 2);

  const cmd = makeCommand("按我刚选的这两个排个下午加晚上的路线", { surfaceContext: ctx });
  const baseline = buildPrefixStablePrompt({
    mode: "stream",
    data: makeCommand("查明天天气"),
    enabledPlugins: [],
  });
  attachCommandResearch(cmd, {
    plan: {
      shouldRun: true,
      isMultiApp: true,
      isRecommendationOrSynthesis: true,
      temporalTarget: "tomorrow",
      calls: [],
    },
    prefetched: research,
    dossierText: "A".repeat(MAX_RESEARCH_DOSSIER_CHARS + 500),
    executedQueries: [],
  });
  const withPApp = buildPrefixStablePrompt({
    mode: "stream",
    data: cmd,
    enabledPlugins: [],
  });
  assert.equal(withPApp.staticPrefix, STATIC_STREAM_PREFIX);
  assert.equal(
    Buffer.compare(
      Buffer.from(baseline.staticPrefix, "utf8"),
      Buffer.from(withPApp.staticPrefix, "utf8"),
    ),
    0,
  );
  assert.ok(withPApp.dynamicSuffix.includes("shortlistedItems"));
});

test("Deterministic pappActions reducer & actuatePAppWithProvider handle all 10 actions while preserving user state", async () => {
  const research = makeSampleResearch();
  const initialState = {
    activeCategoryFilter: "",
    activeEnvFilter: "all" as const,
    sortBy: "recommended",
    viewMode: "cards" as const,
    shortlistedIds: ["tianmuli"],
    activeDetailItemId: null,
    activeRoute: null,
  };

  // 1. Filter + Sort + Add to shortlist (must preserve existing user shortlist item "tianmuli"!)
  const step1 = applyPAppActions(
    research,
    initialState,
    parsePAppActions([
      { type: "set_filter", category: null, environment: "indoor" },
      { type: "set_sort", sortBy: "distance" },
      { type: "update_shortlist", itemIds: ["hubin-in77"], mode: "add" },
      { type: "open_detail", itemId: "hubin-in77" },
    ]),
    { lang: "zh" },
  );
  assert.equal(step1.state.activeEnvFilter, "indoor");
  assert.equal(step1.state.sortBy, "distance");
  assert.deepEqual(step1.state.shortlistedIds, ["tianmuli", "hubin-in77"]);
  assert.equal(step1.state.activeDetailItemId, "hubin-in77");
  assert.ok(step1.summary.includes("PA 已为你"));

  // 2. Plan route + Close detail + Upsert new item + Update banner
  const step2 = applyPAppActions(
    step1.research,
    step1.state,
    parsePAppActions([
      { type: "close_detail" },
      { type: "plan_route", itemId: "tianmuli", travelMode: "cycling" },
      {
        type: "upsert_items",
        items: [
          {
            id: "by-art-cafe",
            title: "单向空间冬日书店咖啡",
            category: "主题餐饮",
            environment: "indoor",
            summary: "安静温暖的独立书店咖啡馆，适合逛完市集歇脚聊天。多余长句测试截断。",
            tags: ["安静咖啡", "书店"],
            highlights: ["手冲咖啡与圣诞限定甜品"],
          },
        ],
      },
      {
        type: "update_banner",
        headline: "杭州圣诞双人慢游路线",
        takeaway: "下午15:30逛天目里市集，18:30骑行至湖滨银泰看圣诞灯光并吃晚饭。",
        assistantActionSummary: "PA 已为你按已选 2 项生成下午+晚上顺路行程并补充咖啡馆",
      },
    ]),
    { lang: "zh" },
  );
  assert.equal(step2.state.activeDetailItemId, null);
  assert.deepEqual(step2.state.activeRoute, { itemId: "tianmuli", mode: "cycling" });
  assert.equal(step2.state.viewMode, "map");
  assert.equal(step2.research.recommendations.length, 4);
  assert.equal(step2.research.headline, "杭州圣诞双人慢游路线");
  assert.equal(
    step2.state.lastPaActionSummary,
    "PA 已为你按已选 2 项生成下午+晚上顺路行程并补充咖啡馆",
  );
  const addedCafe = step2.research.recommendations.find((r) => r.id === "by-art-cafe")!;
  assert.ok((addedCafe.summary?.length ?? 0) <= MAX_CARD_SUMMARY_ZH_CHARS);

  // 3. Remove item + Replace/Remove shortlist + Switch viewMode
  const step3 = applyPAppActions(
    step2.research,
    step2.state,
    parsePAppActions([
      { type: "remove_items", itemIds: ["tianmuli"] },
      { type: "update_shortlist", itemIds: ["hubin-in77", "by-art-cafe"], mode: "replace" },
      { type: "update_shortlist", itemIds: ["by-art-cafe"], mode: "remove" },
      { type: "set_view_mode", viewMode: "shortlist" },
    ]),
    { lang: "zh" },
  );
  assert.equal(step3.research.recommendations.some((r) => r.id === "tianmuli"), false);
  // Active route pointing to removed item must be cleaned up automatically
  assert.equal(step3.state.activeRoute, null);
  assert.deepEqual(step3.state.shortlistedIds, ["hubin-in77"]);
  assert.equal(step3.state.viewMode, "shortlist");

  // 4. applyPAppActionsToTask updates a Mini task in-place and preserves dataset sync
  const ws = blankWorkspace();
  const spec = buildCrossAppRecommendationSpec(research, "zh");
  install(ws, spec, "Codex", undefined, research.query);
  const task = active(ws);
  assert.equal(task.kind, "mini");
  hydrateMiniWithResearch(task, research, "zh");
  const applied = applyPAppActionsToTask(
    task,
    [
      { type: "set_filter", environment: "indoor" },
      { type: "update_shortlist", itemIds: ["hubin-in77", "kerry-center"], mode: "replace" },
    ],
    "zh",
  );
  assert.equal(applied.applied, true);
  assert.deepEqual(task.research?.interactionState?.shortlistedIds, [
    "hubin-in77",
    "kerry-center",
  ]);

  // 5. actuatePAppWithProvider calls active provider with pappState and enriches upserted places
  const ctx = buildActiveSurfaceContext(ws, { viewport: "desktop" })!;
  const mockProvider = {
    id: "codex" as const,
    async infer(req: any) {
      assert.equal(req.pappTask, "actuate");
      assert.equal(req.pappState.shortlistedItems.length, 2);
      return {
        assistantActionSummary: "PA 已筛选室内活动并切换至已选候选视图",
        actions: [
          { type: "set_filter", category: null, environment: "indoor" },
          { type: "set_view_mode", viewMode: "shortlist" },
        ],
      };
    },
  };
  const actuated = await actuatePAppWithProvider(
    mockProvider,
    makeCommand("只看我选的室内候选", { surfaceContext: ctx }),
    { signal: new AbortController().signal },
  );
  assert.ok(actuated);
  assert.ok(actuated.pappActions.some((a) => a.type === "set_filter" && a.environment === "indoor"));
  assert.ok(actuated.pappActions.some((a) => a.type === "set_view_mode" && a.viewMode === "shortlist"));
});

test("Fallback venue extraction never emits truncated landmark names or mislabels wetlands/temples as indoor", async () => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/weather/geocode") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({}));
      return;
    }
    if (url.pathname === "/weather/forecast") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          current: { temperature_2m: 7, weather_code: 0, wind_speed_10m: 6 },
          daily: {
            time: ["2026-12-26", "2026-12-27"],
            temperature_2m_min: [1, 0],
            temperature_2m_max: [10, 9],
            weather_code: [0, 0],
            precipitation_probability_max: [0, 0],
            precipitation_sum: [0, 0],
            wind_speed_10m_max: [8, 7],
          },
        }),
      );
      return;
    }
    if (url.pathname === "/maps/photon") {
      const q = url.searchParams.get("q") || "";
      const hit = /玉泉/.test(q)
        ? { lat: 30.2661, lng: 120.1181, name: "浙江大学玉泉校区" }
        : /西溪湿地/.test(q)
          ? { lat: 30.2682, lng: 120.0628, name: "西溪国家湿地公园" }
          : /湖滨银泰/.test(q)
            ? { lat: 30.2571, lng: 120.1588, name: "湖滨银泰in77" }
            : null;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          features: hit
            ? [
                {
                  geometry: { coordinates: [hit.lng, hit.lat] },
                  properties: { name: hit.name, city: "杭州市", osm_value: "attraction" },
                },
              ]
            : [],
        }),
      );
      return;
    }
    if (url.pathname === "/ddg/html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`
        <html><body>
          <div class="result">
            <a class="result__a" href="https://example.com/hz-guide">杭州圣诞活动与周边打卡推荐：湖滨银泰in77与西溪湿地</a>
            <a class="result__snippet">湖滨银泰in77有室内圣诞展，白天也可以去西溪湿地散步看芦苇。</a>
          </div>
        </body></html>
      `);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const { env, cleanup } = makeTempEnv("unapp-7a-fallback-", {
    UNAPP_PLUGIN_TEST_BASE_URL: baseUrl,
  });

  try {
    const res = await executeCrossAppResearch(
      makeCommand("杭州浙大玉泉校区明天天气如何？搜一下小红书圣诞节附近有什么可以玩的活动推荐几个"),
      { env },
    );
    assert.ok(res);
    for (const r of res.prefetched.recommendations) {
      assert.notEqual(r.name, "西溪湿", "Truncated landmark name must never appear");
      assert.ok((r.summary?.length ?? r.highlights.length) <= MAX_CARD_SUMMARY_ZH_CHARS);
    }
    const xixi = res.prefetched.recommendations.find((r) => r.name.includes("西溪湿地"));
    const in77 = res.prefetched.recommendations.find((r) => r.name.includes("湖滨银泰"));
    if (xixi) {
      assert.equal(xixi.environment, "outdoor");
    }
    if (in77) {
      assert.equal(in77.environment, "indoor");
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup();
  }
});
