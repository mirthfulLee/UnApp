import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Command } from "../src/protocol.ts";
import { localDiscovery } from "../src/discover.ts";
import { assertPureViewSpec } from "../src/ui/datasets.ts";
import { applyStreamEvent, createStreamSession } from "../src/ui/stream.ts";
import { install } from "../src/studio.ts";
import { active, blankWorkspace } from "../src/model.ts";
import { hydrateMiniWithResearch } from "../src/crossAppHydrate.ts";
import { RESEARCH_BUNDLE_DATASET_ID } from "../src/crossAppResearchTypes.ts";
import {
  parseBingHtml,
  parseSo360Html,
} from "../bridge/pluginDrivers/htmlExtract.ts";
import {
  buildSocialGuideQueries,
  decomposeSearchQueries,
  filterAndRerankSearchResults,
  isGenericPortalNoise,
  sanitizeSearchQuery,
} from "../bridge/pluginDrivers/searchDrivers.ts";
import {
  expandPlaceCandidates,
  isFineGrainedPlaceQuery,
} from "../bridge/pluginDrivers/travelDrivers.ts";
import {
  attachCommandResearch,
  buildCrossAppRecommendationSpec,
  cardinalDirection,
  executeCrossAppResearch,
  extractAnchorLocation,
  haversineDistanceKm,
  isCompoundOrRecommendationIntent,
  planCrossAppResearch,
  shouldUpgradeIntentWithResearch,
} from "../bridge/crossAppResearch.ts";
import {
  STATIC_STREAM_PREFIX,
  buildPrefixStablePrompt,
  estimateTokens,
} from "../bridge/promptOptimizer.ts";
import { invokeServicePlugin, listServicePlugins } from "../bridge/servicePlugins.ts";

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

test("Cross-app search sanitization: strips filler, decomposes OR compound queries, and prevents localDiscovery web hijack", () => {
  const compoundOr =
    "杭州浙大玉泉校区 2026年12月27日天气预报 OR 小红书 杭州浙大玉泉校区附近 2026年圣诞节前后好玩的活动";
  const decomposed = decomposeSearchQueries(compoundOr);
  assert.ok(decomposed.length >= 1 && decomposed.length <= 3);
  for (const q of decomposed) {
    assert.equal(/\bOR\b/i.test(q), false, `Query must not contain OR: ${q}`);
    assert.ok(q.split(/\s+/).length <= 6, `Sub-query too long: ${q}`);
  }
  assert.ok(
    decomposed.some((q) => q.includes("圣诞") && q.includes("活动")),
    `Expected clean activity sub-query, got: ${JSON.stringify(decomposed)}`,
  );

  const sanitized = sanitizeSearchQuery(
    "帮我搜一下小红书，圣诞节附近有什么可以玩的活动？推荐几个",
  );
  assert.equal(sanitized.includes("帮我搜一下"), false);
  assert.equal(sanitized.includes("推荐几个"), false);
  assert.ok(sanitized.includes("圣诞"));

  const xhsFanOut = buildSocialGuideQueries("杭州 圣诞 活动", "xiaohongshu");
  assert.equal(xhsFanOut.length, 3);
  assert.ok(xhsFanOut[0].startsWith("site:xiaohongshu.com "));
  assert.ok(xhsFanOut[1].includes("小红书") && xhsFanOut[1].includes("攻略"));
  assert.equal(xhsFanOut.some((q) => /\bOR\b/.test(q)), false);

  // Compound weather + Xiaohongshu + recommendation prompt MUST NOT be hijacked by localDiscovery
  const dogfoodPrompt =
    "杭州浙大玉泉校区明天的天气如何？帮我搜一下小红书，圣诞节附近有什么可以玩的活动。推荐几个";
  assert.equal(isCompoundOrRecommendationIntent(dogfoodPrompt), true);
  assert.equal(localDiscovery(dogfoodPrompt), undefined);
  assert.equal(localDiscovery("帮我搜一下小红书杭州圣诞活动推荐几个"), undefined);
  // Simple standalone web search still works
  assert.equal(localDiscovery("搜索上海博物馆")?.view, "web");
});

test("SERP parsers and portal noise filter reject Baidu Baike, gov portals, and map index homepages while ranking real guides top", () => {
  const encodedTarget =
    "a1" + Buffer.from("https://www.xiaohongshu.com/explore/hz-christmas-1", "utf8").toString("base64");
  const bingHtml = `
    <ol id="b_results">
      <li class="b_algo">
        <h2><a href="https://cn.bing.com/ck/a?u=${encodedTarget}">杭州圣诞市集打卡攻略：湖滨银泰in77与天目里</a></h2>
        <div class="b_caption"><p>超全小红书杭州圣诞树拍照路线与周末市集活动盘点。</p></div>
      </li>
      <li class="b_algo">
        <h2><a href="https://baike.baidu.com/item/%E6%9D%AD%E5%B7%9E%E5%B8%82">杭州市_百度百科</a></h2>
        <div class="b_caption"><p>杭州市，简称杭，浙江省省会。</p></div>
      </li>
    </ol>
  `;
  const bingParsed = parseBingHtml(bingHtml);
  assert.equal(bingParsed.length, 2);
  assert.equal(bingParsed[0].url, "https://www.xiaohongshu.com/explore/hz-christmas-1");

  const so360Html = `
    <ul>
      <li class="res-list">
        <h3 class="res-title"><a href="https://www.so.com/link?m=xyz" data-mdurl="https://www.163.com/dy/article/hz-xmas.html">杭州圣诞超强攻略：嘉里中心圣诞树与湖滨银泰市集</a></h3>
        <p class="res-desc">湖滨银泰in77、杭州嘉里中心、天目里三大热门圣诞打卡活动汇总。</p>
      </li>
      <li class="res-list">
        <h3 class="res-title"><a data-mdurl="https://www.hangzhou.gov.cn/">杭州市人民政府门户网站</a></h3>
        <p class="res-desc">杭州市政府政务公开与办事服务。</p>
      </li>
      <li class="res-list">
        <h3 class="res-title"><a data-mdurl="https://ditu.amap.com/">杭州地图_杭州高清地图·行政区划图·实时交通路况_高德地图</a></h3>
        <p class="res-desc">高德地图提供杭州高清地图查询。</p>
      </li>
    </ul>
  `;
  const soParsed = parseSo360Html(so360Html);
  assert.equal(soParsed.length, 3);
  assert.equal(soParsed[0].url, "https://www.163.com/dy/article/hz-xmas.html");

  const query = "杭州 圣诞 活动 攻略";
  const allCandidates = [
    ...bingParsed,
    ...soParsed,
    {
      title: "小红书 - 你的生活指南",
      url: "https://www.xiaohongshu.com/explore",
      snippet: "登录查看更多",
      source: "bing",
    },
  ];

  assert.equal(isGenericPortalNoise(bingParsed[1], query), true);
  assert.equal(isGenericPortalNoise(soParsed[1], query), true);
  assert.equal(isGenericPortalNoise(soParsed[2], query), true);

  const ranked = filterAndRerankSearchResults(allCandidates, query, 10);
  assert.equal(ranked.length, 2);
  assert.ok(ranked.every((it) => !/百度百科|人民政府|高清地图/.test(it.title)));
  assert.ok(ranked[0].title.includes("圣诞"));
});

test("Fine-grained landmark weather geocoding cascade resolves campus via POI fallback and returns rich today/tomorrow forecast", async () => {
  assert.equal(isFineGrainedPlaceQuery("杭州浙大玉泉校区"), true);
  assert.equal(isFineGrainedPlaceQuery("杭州"), false);
  const expanded = expandPlaceCandidates("杭州浙大玉泉校区");
  assert.equal(expanded.broadCity, "杭州");
  assert.ok(expanded.specific.some((c) => c.includes("浙江大学玉泉校区")));

  const geoRequests: string[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    geoRequests.push(url.pathname + url.search);

    if (url.pathname === "/weather/geocode") {
      // Simulate Open-Meteo returning 0 results for campus landmark
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ generationtime_ms: 0.2 }));
      return;
    }
    if (url.pathname === "/maps/photon") {
      // Simulate Photon returning exact Yuquan Campus coordinates
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          features: [
            {
              geometry: { coordinates: [120.1181, 30.2661] },
              properties: {
                name: "浙江大学玉泉校区",
                city: "杭州市",
                district: "西湖区",
                osm_type: "W",
                osm_id: 268100,
              },
            },
          ],
        }),
      );
      return;
    }
    if (url.pathname === "/weather/forecast") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          current: {
            temperature_2m: 9.5,
            apparent_temperature: 7.2,
            relative_humidity_2m: 58,
            wind_speed_10m: 9.4,
            weather_code: 1,
          },
          daily: {
            time: ["2026-12-26", "2026-12-27"],
            temperature_2m_min: [3.0, 2.0],
            temperature_2m_max: [11.5, 10.5],
            apparent_temperature_min: [0.5, -0.5],
            apparent_temperature_max: [9.5, 8.8],
            weather_code: [1, 2],
            precipitation_probability_max: [10, 15],
            precipitation_sum: [0, 0],
            wind_speed_10m_max: [14, 12],
          },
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
  const { env, cleanup } = makeTempEnv("unapp-p6a-weather-", {
    UNAPP_PLUGIN_TEST_BASE_URL: baseUrl,
  });

  try {
    const result = (await invokeServicePlugin(
      {
        pluginId: "weather",
        method: "forecast",
        args: { city: "杭州浙大玉泉校区" },
      },
      new AbortController().signal,
      env,
    )) as {
      city: string;
      geocoder?: string;
      lat: number;
      lng: number;
      today?: { date: string; tempMin: number; tempMax: number };
      tomorrow?: {
        date: string;
        weekdayZh?: string;
        tempMin: number;
        tempMax: number;
        conditionZh?: string;
        comfortHintZh?: string;
      };
    };

    assert.ok(result.city.includes("浙江大学玉泉校区"));
    assert.equal(result.geocoder, "photon");
    assert.ok(Math.abs(result.lat - 30.2661) < 0.01);
    assert.ok(Math.abs(result.lng - 120.1181) < 0.01);
    assert.equal(result.today?.date, "2026-12-26");
    assert.equal(result.tomorrow?.date, "2026-12-27");
    assert.equal(result.tomorrow?.weekdayZh, "周日");
    assert.equal(result.tomorrow?.tempMin, 2);
    assert.equal(result.tomorrow?.tempMax, 10.5);
    assert.equal(result.tomorrow?.conditionZh, "多云");
    assert.ok(result.tomorrow?.comfortHintZh?.includes("保暖"));
    assert.ok(geoRequests.some((r) => r.startsWith("/maps/photon")));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup();
  }
});

test("Two-hop cross-app research orchestrator enriches venues with distances, preserves byte-identical Prefix Cache, and upgrades bare search hijacks into pure fused surfaces", async () => {
  const promptText =
    "杭州浙大玉泉校区明天的天气如何？帮我搜一下小红书，圣诞节附近有什么可以玩的活动。推荐几个";
  const anchorExtracted = extractAnchorLocation(promptText);
  assert.equal(anchorExtracted.anchorQuery, "杭州浙大玉泉校区");
  assert.equal(anchorExtracted.broadCity, "杭州");

  const distTest = haversineDistanceKm(
    { lat: 30.2661, lng: 120.1181 },
    { lat: 30.2571, lng: 120.1588 },
  );
  assert.ok(distTest >= 3.5 && distTest <= 4.5, `Expected ~4.0 km, got ${distTest}`);
  assert.equal(
    cardinalDirection({ lat: 30.2661, lng: 120.1181 }, { lat: 30.2571, lng: 120.1588 }).zh,
    "东",
  );

  let baseUrl = "";
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const q = url.searchParams.get("q") || url.searchParams.get("name") || "";

    if (url.pathname === "/weather/geocode") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({}));
      return;
    }
    if (url.pathname === "/weather/forecast") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          current: { temperature_2m: 8.4, weather_code: 0, wind_speed_10m: 8 },
          daily: {
            time: ["2026-12-26", "2026-12-27"],
            temperature_2m_min: [2.0, -1.0],
            temperature_2m_max: [10.0, 9.0],
            weather_code: [0, 0],
            precipitation_probability_max: [5, 0],
            precipitation_sum: [0, 0],
            wind_speed_10m_max: [10, 7],
          },
        }),
      );
      return;
    }
    if (url.pathname === "/maps/photon") {
      const coordsByPlace: Array<[RegExp, string, number, number]> = [
        [/玉泉/, "浙江大学玉泉校区", 30.2661, 120.1181],
        [/湖滨银泰|in77/i, "湖滨银泰in77", 30.2571, 120.1588],
        [/嘉里中心/, "杭州嘉里中心", 30.2626, 120.1636],
        [/天目里/, "天目里", 30.2672, 120.0956],
      ];
      const match = coordsByPlace.find(([re]) => re.test(q));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          features: match
            ? [
                {
                  geometry: { coordinates: [match[3], match[2]] },
                  properties: { name: match[1], city: "杭州市" },
                },
              ]
            : [],
        }),
      );
      return;
    }
    if (url.pathname === "/ddg/html") {
      // Include portal noise alongside real guides to verify end-to-end filtering
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`
        <html><body>
          <div class="result">
            <a class="result__a" href="https://baike.baidu.com/item/%E6%9D%AD%E5%B7%9E%E5%B8%82">杭州市_百度百科</a>
            <a class="result__snippet">杭州市是浙江省省会。</a>
          </div>
          <div class="result">
            <a class="result__a" href="https://www.hangzhou.gov.cn/">杭州市人民政府门户网站</a>
            <a class="result__snippet">市政府门户网站导航。</a>
          </div>
          <div class="result">
            <a class="result__a" href="${baseUrl}/guide/xmas-hz-1">小红书杭州圣诞活动打卡攻略：湖滨银泰in77、杭州嘉里中心、天目里市集</a>
            <a class="result__snippet">今年圣诞推荐打卡湖滨银泰in77巨型圣诞树、杭州嘉里中心圣诞市集与天目里冬日限定展览。</a>
          </div>
          <div class="result">
            <a class="result__a" href="${baseUrl}/guide/xmas-hz-2">杭州圣诞周末去哪玩？天目里与嘉里中心室内外市集全攻略</a>
            <a class="result__snippet">西湖边湖滨银泰in77与天目里都有冬日市集和热红酒摊位，晚上拍照超有氛围。</a>
          </div>
        </body></html>
      `);
      return;
    }
    if (url.pathname.startsWith("/guide/")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`
        <!doctype html><html><head><title>杭州圣诞活动实测攻略</title></head><body>
          <article>
            <h1>杭州圣诞活动实测攻略</h1>
            <p>第一站推荐天目里冬日市集，距离玉泉校区很近，有手作摊位、热红酒和室内美术馆展览，怕冷也能随时进室内逛。</p>
            <p>第二站去湖滨银泰in77，B区中庭和湖滨步行街都有巨型圣诞树灯光秀，适合傍晚散步打卡。</p>
            <p>第三站杭州嘉里中心有整片圣诞主题小镇和飘雪互动，周末人流较旺建议提前预约餐厅。</p>
          </article>
        </body></html>
      `);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  const { env, cleanup } = makeTempEnv("unapp-p6a-e2e-", {
    UNAPP_PLUGIN_TEST_BASE_URL: baseUrl,
  });

  try {
    const enabled = listServicePlugins(env).plugins.filter((p) => p.enabled);
    const cmd = makeCommand(promptText);
    const plan = planCrossAppResearch(cmd, enabled);
    assert.equal(plan.shouldRun, true);
    assert.equal(plan.isMultiApp, true);
    assert.ok(plan.calls.some((c) => c.pluginId === "weather"));
    assert.ok(plan.calls.some((c) => c.pluginId === "social-guides"));
    assert.ok(plan.calls.some((c) => c.pluginId === "maps-routing"));

    const progressStages: string[] = [];
    const research = await executeCrossAppResearch(cmd, {
      env,
      enabledPlugins: enabled,
      onProgress: (u) => progressStages.push(u.stage),
    });

    assert.ok(research, "Cross-app research must return rich bundle");
    assert.ok(progressStages.includes("weather"));
    assert.ok(progressStages.includes("guides"));
    assert.ok(progressStages.includes("enrich"));
    assert.ok(progressStages.includes("synthesize"));

    // Verify zero portal noise & deep body extraction
    assert.ok(research.prefetched.guides.length >= 2);
    assert.equal(
      research.prefetched.guides.some((g) => /百度百科|人民政府/.test(g.title)),
      false,
    );
    assert.ok(
      research.prefetched.guides.some(
        (g) => (g.contentExcerpt?.length ?? 0) >= 80 && g.contentExcerpt!.includes("热红酒"),
      ),
      "Expected concurrent deep article extraction to populate contentExcerpt",
    );

    // Verify Hop-2 spatial enrichment (anchor + geocoded venues + Haversine distances)
    assert.ok(research.prefetched.anchor);
    assert.ok(research.prefetched.recommendations.length >= 3);
    const tianmuli = research.prefetched.recommendations.find((r) =>
      r.name.includes("天目里"),
    );
    const in77 = research.prefetched.recommendations.find((r) =>
      r.name.includes("湖滨银泰"),
    );
    assert.ok(tianmuli && typeof tianmuli.distanceKm === "number" && tianmuli.distanceKm < 5);
    assert.ok(in77 && typeof in77.distanceKm === "number" && in77.distanceKm < 6);
    assert.ok(in77?.weatherFitZh);

    // Verify Prefix Cache invariance: staticPrefix MUST stay 100% byte-identical!
    const baselinePrompt = buildPrefixStablePrompt({
      mode: "stream",
      data: makeCommand("查一下明天天气"),
      enabledPlugins: enabled,
      env,
    });
    attachCommandResearch(cmd, research);
    const enrichedPrompt = buildPrefixStablePrompt({
      mode: "stream",
      data: cmd,
      enabledPlugins: enabled,
      env,
    });
    assert.equal(enrichedPrompt.staticPrefix, STATIC_STREAM_PREFIX);
    assert.equal(
      Buffer.compare(
        Buffer.from(baselinePrompt.staticPrefix, "utf8"),
        Buffer.from(enrichedPrompt.staticPrefix, "utf8"),
      ),
      0,
      "Static prompt prefix must remain 100% byte-identical with researchDossier attached",
    );
    assert.ok(enrichedPrompt.dynamicSuffix.includes("researchDossier"));
    assert.ok(enrichedPrompt.dynamicSuffix.includes("湖滨银泰"));
    assert.ok(estimateTokens(research.dossierText) <= 4500);

    // Verify anti-hijack upgrade: bare discover(view=web) MUST upgrade to a pure fused surface
    assert.equal(
      shouldUpgradeIntentWithResearch(
        { action: "discover", view: "web", query: "foo OR bar", destination: "", usd: null },
        research,
      ),
      true,
    );
    const spec = buildCrossAppRecommendationSpec(research.prefetched, "zh");
    assert.doesNotThrow(() => assertPureViewSpec(spec, "SynthesizedSpec"));

    // Verify host-side hydration attaches research dataset + rows cleanly onto Mini
    const ws = blankWorkspace();
    install(ws, spec, "Codex", undefined, promptText);
    const created = active(ws);
    assert.equal(created.kind, "mini");
    hydrateMiniWithResearch(created, research.prefetched, "zh");
    assert.ok(created.research);
    assert.ok(created.datasets?.[RESEARCH_BUNDLE_DATASET_ID]);
    assert.ok(created.rows.length >= 3);

    // Verify StreamSession accepts progress events + commit.research with monotonic seq
    const session = createStreamSession({
      runId: "run-p6a",
      surfaceId: "11111111-1111-4111-8111-111111111111",
      baseRevision: 0,
      lang: "zh",
    });
    const pEv = applyStreamEvent(session, {
      type: "progress",
      runId: "run-p6a",
      surfaceId: "11111111-1111-4111-8111-111111111111",
      baseRevision: 0,
      seq: 1,
      stage: "weather",
      label: "正在查询杭州浙大玉泉校区天气…",
    });
    assert.equal(pEv.accepted, true);
    assert.equal(session.progressLabel, "正在查询杭州浙大玉泉校区天气…");
    assert.equal(
      applyStreamEvent(session, {
        type: "start",
        runId: "run-p6a",
        surfaceId: "11111111-1111-4111-8111-111111111111",
        baseRevision: 0,
        seq: 2,
        mode: "create",
        provider: "codex",
      }).accepted,
      true,
    );
    assert.equal(
      applyStreamEvent(session, {
        type: "commit",
        runId: "run-p6a",
        surfaceId: "11111111-1111-4111-8111-111111111111",
        baseRevision: 0,
        seq: 3,
        intent: { action: "design", spec },
        research: research.prefetched,
      }).accepted,
      true,
    );
    assert.ok(session.committedResearch);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup();
  }
});
