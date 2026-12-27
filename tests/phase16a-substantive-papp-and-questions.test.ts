import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CAMPUS_GEOFENCE_RADIUS_KM,
  buildCrossAppRecommendationSpec,
  buildGeofenceBbox,
  enrichCuratedItemsWithGeolocation,
  extractAnchorLocation,
  haversineDistanceKm,
  isWithinGeofence,
  planCrossAppResearch,
  resolveCampusZoneCoordinate,
  shouldRunCrossAppResearch,
} from "../bridge/crossAppResearch.ts";
import { listServicePlugins } from "../bridge/servicePlugins.ts";
import {
  hasExplicitBudgetIntent,
  isExplicitBlankLogbookRequest,
  validateSubstantivePApp,
} from "../bridge/substantiveGate.ts";
import { STATIC_STREAM_PREFIX } from "../bridge/promptOptimizer.ts";
import { PAPP_CURATE_RULES } from "../bridge/codex.ts";
import {
  codexCreationOutputSchema,
  curatedPAppPayloadSchema,
  llmPAppActuationSchema,
  parseLlmCurationOutput,
} from "../bridge/pappLlmSchemas.ts";
import {
  normalizePaQuestions,
  sanitizeInitialRows,
} from "../src/paQuestions.ts";
import {
  compileArchetype,
  makeArchetypeSelection,
} from "../src/ui/archetypes.ts";
import {
  applyStreamEvent,
  createStreamSession,
  finalizeStreamSpec,
  validateStreamOp,
} from "../src/ui/stream.ts";
import { blankWorkspace, UNAPP_WORKSPACE_SCHEMA_VERSION } from "../src/model.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";
import type { Command } from "../src/protocol.ts";
import type { CrossAppPrefetchedData } from "../src/crossAppResearchTypes.ts";
import { z } from "zod/v4";

function makeCmd(text: string, lang: "zh" | "en" = "zh"): Command {
  return {
    lang,
    provider: "codex",
    text,
    today: "2026-12-27",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
  };
}

function makeTempEnv(prefix: string, extra: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_RUNTIME_CONFIG: join(dir, "runtime.json"),
    UNAPP_VAULT_DISABLE: "1",
    ...extra,
  };
  return {
    dir,
    env,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("16A.1: shouldRunCrossAppResearch triggers campus/dining/location multi-source research WITHOUT irrelevant weather", () => {
  const { env, cleanup } = makeTempEnv("unapp-16a-plan-");
  try {
    const enabled = listServicePlugins(env).plugins.filter((p) => p.enabled);

    const zjgPrompt =
      "浙大紫金港有哪些食堂支持多人聚餐（大概8人），分别在学校的什么位置？";
    assert.equal(shouldRunCrossAppResearch(makeCmd(zjgPrompt), enabled), true);

    const plan = planCrossAppResearch(makeCmd(zjgPrompt), enabled);
    assert.equal(plan.shouldRun, true);
    assert.equal(plan.isMultiApp, true);
    assert.equal(plan.isRecommendationOrSynthesis, true);
    assert.equal(plan.broadCity, "杭州");
    assert.equal(plan.isCampusOrPark, true);
    assert.equal(plan.inCampusScope, true);
    assert.equal(plan.campusFullName, "浙江大学紫金港校区");

    // Must trigger web-search, social-guides, and maps-routing — and MUST NOT pull unrelated weather!
    assert.ok(plan.calls.some((c) => c.pluginId === "social-guides"));
    assert.ok(plan.calls.some((c) => c.pluginId === "web-search"));
    assert.ok(plan.calls.some((c) => c.pluginId === "maps-routing"));
    assert.equal(
      plan.calls.some((c) => c.pluginId === "weather"),
      false,
      "Pure indoor campus dining/location query must NOT trigger irrelevant weather forecast",
    );

    // Explicit weather + outing prompt still triggers weather cleanly
    const weatherPlan = planCrossAppResearch(
      makeCmd("杭州浙大玉泉校区明天天气如何？搜一下小红书圣诞节活动推荐几个"),
      enabled,
    );
    assert.ok(weatherPlan.calls.some((c) => c.pluginId === "weather"));
    assert.equal(Boolean(weatherPlan.inCampusScope), false);

    // Spec built without weather must NOT contain weather_fit field
    const noWeatherSpec = buildCrossAppRecommendationSpec(
      {
        version: 1,
        query: zjgPrompt,
        queriedAt: new Date().toISOString(),
        headline: "浙大紫金港8人聚餐食堂指南",
        anchor: {
          label: "浙江大学紫金港校区",
          displayName: "浙江大学紫金港校区",
          city: "杭州",
          lat: 30.3036,
          lng: 120.0865,
          isCampusOrPark: true,
          inCampusScope: true,
          campusFullName: "浙江大学紫金港校区",
        },
        recommendations: [
          {
            id: "linhu",
            name: "临湖餐厅",
            title: "临湖餐厅",
            category: "点菜包厢餐厅",
            summary: "东区启真湖畔，支持8人以上圆桌与包厢点菜。",
            highlights: "东区启真湖畔，支持8人以上圆桌与包厢点菜。",
            contextFit: "8人圆桌/可包厢",
          },
          {
            id: "yinquan",
            name: "银泉餐厅",
            title: "银泉餐厅",
            category: "特色风味聚餐",
            summary: "西区生活区附近，二楼适合同学多人聚餐。",
            highlights: "西区生活区附近，二楼适合同学多人聚餐。",
            contextFit: "西区人气聚餐",
          },
        ],
        guides: [],
        sources: [],
      },
      "zh",
    );
    assert.equal(noWeatherSpec.limit, null);
    assert.equal(
      noWeatherSpec.fields.some((f) => f.id === "weather_fit"),
      false,
      "Non-weather guide spec should not include weather_fit field",
    );
  } finally {
    cleanup();
  }
});

test("16A.2: Campus/park 3.5 km geofence rejects out-of-province/far fake POIs and anchors unindexed canteens in valid campus zones", async () => {
  const anchor = {
    label: "浙江大学紫金港校区",
    displayName: "浙江大学紫金港校区",
    city: "杭州",
    lat: 30.3036,
    lng: 120.0865,
    isCampusOrPark: true,
    inCampusScope: true,
    campusFullName: "浙江大学紫金港校区",
  };

  const bbox = buildGeofenceBbox(anchor, CAMPUS_GEOFENCE_RADIUS_KM);
  assert.ok(bbox.minLat < anchor.lat && bbox.maxLat > anchor.lat);
  assert.ok(bbox.minLng < anchor.lng && bbox.maxLng > anchor.lng);
  assert.equal(isWithinGeofence(anchor, { lat: 30.3065, lng: 120.0912 }, 3.5), true);
  // 15 km away in downtown Hangzhou or another province MUST fail 3.5 km geofence
  assert.equal(isWithinGeofence(anchor, { lat: 30.18, lng: 120.22 }, 3.5), false);
  assert.equal(isWithinGeofence(anchor, { lat: 39.9042, lng: 116.4074 }, 3.5), false);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const q = url.searchParams.get("q") || "";
    if (url.pathname === "/maps/photon") {
      if (/临湖餐厅/.test(q)) {
        // Return a Beijing fake namesake + real Zijingang Linhu Canteen
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            features: [
              {
                geometry: { coordinates: [116.39, 39.91] },
                properties: { name: "临湖餐厅", city: "北京市", osm_value: "restaurant" },
              },
              {
                geometry: { coordinates: [120.0908, 30.3049] },
                properties: {
                  name: "浙江大学紫金港校区临湖餐厅",
                  city: "杭州市",
                  district: "西湖区",
                  osm_value: "restaurant",
                },
              },
            ],
          }),
        );
        return;
      }
      if (/银泉餐厅/.test(q)) {
        // Return ONLY a far-away wrong-district fake hit (18 km away) -> MUST be rejected and fall back to campus West zone!
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            features: [
              {
                geometry: { coordinates: [120.25, 30.21] },
                properties: { name: "银泉大酒店", city: "杭州市", osm_value: "restaurant" },
              },
            ],
          }),
        );
        return;
      }
      // Return empty for unindexed canteen -> triggers campus zone fallback
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ features: [] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const { env, cleanup } = makeTempEnv("unapp-16a-geo-", {
    UNAPP_PLUGIN_TEST_BASE_URL: `http://127.0.0.1:${addr.port}`,
  });

  try {
    const items = [
      {
        id: "linhu",
        title: "临湖餐厅",
        name: "临湖餐厅",
        placeQuery: "临湖餐厅",
        addressHint: "东区·启真湖畔",
        category: "点菜包厢",
        environment: "indoor" as const,
        summary: "启真湖东畔，支持8人以上圆桌与包厢点菜。",
        highlights: "启真湖东畔，支持8人以上圆桌与包厢点菜。",
      },
      {
        id: "yinquan",
        title: "银泉餐厅",
        name: "银泉餐厅",
        placeQuery: "银泉餐厅",
        addressHint: "西区生活区·蓝田学园旁",
        category: "聚餐餐厅",
        environment: "indoor" as const,
        summary: "西区生活区二楼有大桌，适合8人同学聚餐。",
        highlights: "西区生活区二楼有大桌，适合8人同学聚餐。",
      },
      {
        id: "chengyue",
        title: "澄月餐厅",
        name: "澄月餐厅",
        placeQuery: "澄月餐厅",
        addressHint: "西区·求是大讲堂附近",
        category: "风味餐厅",
        environment: "indoor" as const,
        summary: "西区环境安静宽敞，可拼8人桌。",
        highlights: "西区环境安静宽敞，可拼8人桌。",
      },
      {
        id: "dashitang",
        title: "紫金港大食堂（风味餐厅）",
        name: "紫金港大食堂（风味餐厅）",
        placeQuery: "紫金港大食堂",
        addressHint: "东区·白沙综合楼旁",
        category: "校内大食堂",
        environment: "indoor" as const,
        summary: "东区规模最大食堂，二楼点菜区适合多人拼桌。",
        highlights: "东区规模最大食堂，二楼点菜区适合多人拼桌。",
      },
    ];

    const enriched = await enrichCuratedItemsWithGeolocation(items, anchor, {
      broadCity: "杭州",
      env,
    });
    assert.equal(enriched.length, 4);

    // Every single canteen must have valid coordinates strictly inside Zijingang campus bounds
    for (const item of enriched) {
      assert.equal(typeof item.lat, "number", `${item.name} must have lat`);
      assert.equal(typeof item.lng, "number", `${item.name} must have lng`);
      assert.ok(
        item.lat! >= 30.29 && item.lat! <= 30.32,
        `${item.name} lat ${item.lat} out of Zijingang range`,
      );
      assert.ok(
        item.lng! >= 120.06 && item.lng! <= 120.1,
        `${item.name} lng ${item.lng} out of Zijingang range`,
      );
      assert.ok(
        isWithinGeofence(anchor, { lat: item.lat!, lng: item.lng! }, 3.5),
        `${item.name} exceeded 3.5 km campus geofence`,
      );
    }

    // Real OSM match used for 临湖餐厅
    const linhu = enriched.find((x) => x.id === "linhu")!;
    assert.equal(linhu.lat, 30.3049);
    assert.equal(linhu.lng, 120.0908);

    // 银泉餐厅 rejected the 18 km fake hit and anchored honestly in West zone (lng < anchor.lng)
    const yinquan = enriched.find((x) => x.id === "yinquan")!;
    assert.ok(yinquan.lng! < anchor.lng, "West zone canteen should anchor west of campus center");

    // No two pins collapse onto identical coordinates
    for (let i = 0; i < enriched.length; i += 1) {
      for (let j = i + 1; j < enriched.length; j += 1) {
        const d = haversineDistanceKm(
          { lat: enriched[i].lat!, lng: enriched[i].lng! },
          { lat: enriched[j].lat!, lng: enriched[j].lng! },
        );
        assert.ok(d >= 0.03, `Pins ${enriched[i].name} and ${enriched[j].name} overlapped (${d} km)`);
      }
    }

    // Verify helper zone anchor directly
    const eastZone = resolveCampusZoneCoordinate(anchor, "东区·白沙综合楼旁", 0);
    assert.ok(eastZone.lng > anchor.lng);
  } finally {
    server.close();
    cleanup();
  }
});

test("16A.3: validateSubstantivePApp blocks 0-row empty shells on Class A queries, recovers substantive content, strips fake budget, and allows Class B blank logbooks", () => {
  const emptyExploreIntent = {
    action: "archetype" as const,
    archetype: makeArchetypeSelection({
      id: "explore",
      title: "食堂聚餐对比",
      params: { preset: "general", ceiling: 1000 },
    }),
  };

  // Class A query with 0 rows and 0 research -> MUST intercept empty shell & strip fake ¥1,000 budget!
  const classAResult = validateSubstantivePApp({
    text: "浙大紫金港有哪些食堂支持多人聚餐（大概8人），分别在学校的什么位置？",
    lang: "zh",
    intent: emptyExploreIntent,
    initialRows: [],
  });
  assert.equal(classAResult.repairedEmptyShell, true);
  assert.equal(classAResult.strippedFakeBudget, true);
  assert.equal(
    classAResult.intent.action,
    "answer",
    "Empty 0-row shell on Class A query must be blocked and converted to substantive answer",
  );

  // Class A query with 0 rows BUT prefetched research guides -> recovers substantive cards!
  const sampleResearch: CrossAppPrefetchedData = {
    version: 1,
    query: "浙大紫金港有哪些食堂支持多人聚餐",
    queriedAt: new Date().toISOString(),
    recommendations: [],
    guides: [
      {
        title: "浙大紫金港食堂聚餐攻略：临湖与银泉二楼实测",
        url: "https://example.com/zjg-dining",
        snippet: "临湖餐厅和银泉餐厅二楼支持8-10人圆桌聚餐，性价比很高。",
        source: "web-search",
      },
    ],
    sources: [],
  };
  const recoveredResearch = validateSubstantivePApp({
    text: "浙大紫金港有哪些食堂支持多人聚餐（大概8人），分别在学校的什么位置？",
    lang: "zh",
    intent: emptyExploreIntent,
    research: sampleResearch,
  });
  assert.equal(recoveredResearch.repairedEmptyShell, true);
  assert.ok((recoveredResearch.research?.recommendations.length ?? 0) >= 1);

  // Class A query WITH populated initialRows passes through cleanly while scrubbing unsolicited ¥1,000 budget!
  const populatedResult = validateSubstantivePApp({
    text: "对比三款轻量级开源数据库",
    lang: "zh",
    intent: emptyExploreIntent,
    initialRows: [
      { id: "r1", values: { name: "SQLite", category: "主力", status: "精选", notes: "零配置嵌入式" } },
      { id: "r2", values: { name: "DuckDB", category: "主力", status: "精选", notes: "分析型列存" } },
    ],
  });
  assert.equal(populatedResult.repairedEmptyShell, false);
  assert.equal(populatedResult.strippedFakeBudget, true);
  assert.equal(populatedResult.intent.action, "archetype");
  assert.equal(populatedResult.intent.archetype.params.ceiling, null);
  assert.equal(populatedResult.initialRows?.length, 2);

  // Class B explicit blank personal logbook request -> allowed to remain an empty tracker!
  assert.equal(isExplicitBlankLogbookRequest("帮我创建一个空白记账本让我自己逐条录入"), true);
  assert.equal(isExplicitBlankLogbookRequest("Create an empty expense tracker for me"), true);
  assert.equal(
    isExplicitBlankLogbookRequest("浙大紫金港有哪些食堂支持多人聚餐（大概8人），分别在学校的什么位置？"),
    false,
  );
  assert.equal(hasExplicitBudgetIntent("浙大紫金港有哪些食堂支持多人聚餐"), false);
  assert.equal(hasExplicitBudgetIntent("做一个商品比价工具，上限 2000 元"), true);

  const blankBudgetIntent = {
    action: "archetype" as const,
    archetype: makeArchetypeSelection({
      id: "budget",
      params: { preset: "home" },
    }),
  };
  const classBResult = validateSubstantivePApp({
    text: "帮我创建一个空白家庭记账本让我自己逐条录入",
    lang: "zh",
    intent: blankBudgetIntent,
    initialRows: [],
  });
  assert.equal(classBResult.repairedEmptyShell, false);
  assert.equal(classBResult.intent.action, "archetype");
});

test("16A.4: Mini explore/chart archetypes no longer default to fake ¥1,000 budget; seedInitialRows safely hydrates data while blocking injections", () => {
  // Default explore & chart have NO fake ¥1,000 budget limit!
  const defaultExplore = compileArchetype(
    makeArchetypeSelection({ id: "explore", params: { preset: "general" } }),
    "zh",
  );
  assert.equal(defaultExplore.spec.limit, null);

  const defaultChart = compileArchetype(
    makeArchetypeSelection({ id: "chart", params: { preset: "kpi" } }),
    "zh",
  );
  assert.equal(defaultChart.spec.limit, null);

  // Explicit ceiling still attaches limit cleanly when requested!
  const cappedExplore = compileArchetype(
    makeArchetypeSelection({ id: "explore", params: { preset: "products", ceiling: 2000 } }),
    "zh",
  );
  assert.equal(cappedExplore.spec.limit?.initial, 2000);

  // Stream op `seedInitialRows` + `setQuestions` work while still blocking forbidden grants/writes
  const seedOp = validateStreamOp({
    op: "seedInitialRows",
    entries: [
      { name: "临湖餐厅", category: "主力", status: "精选", notes: "东区启真湖畔 · 8人圆桌" },
    ],
  });
  assert.equal(seedOp.op, "seedInitialRows");

  assert.throws(() =>
    validateStreamOp({
      op: "seedInitialRows",
      entries: [{ name: "Bad", grant: "write" }],
    }),
  );

  // sanitizeInitialRows blocks scripts, prototype keys, and permission keys
  const sanitized = sanitizeInitialRows(
    [
      {
        id: "r1",
        name: "临湖餐厅<script>alert(1)</script>",
        category: "主力",
        status: "精选",
        notes: "东区启真湖畔",
        grant: "write",
      },
    ],
    defaultExplore.spec,
  );
  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].values.name.includes("script"), false);
  assert.equal("grant" in sanitized[0].values, false);

  // StreamSession preserves seeded initialRows + paQuestions on finalization
  const session = createStreamSession({
    runId: "run-16a",
    surfaceId: "00000000-0000-4000-8000-000000000016",
    baseRevision: 0,
    lang: "zh",
  });
  assert.equal(
    applyStreamEvent(session, {
      type: "start",
      runId: session.runId,
      surfaceId: session.surfaceId,
      baseRevision: 0,
      seq: 1,
    }).accepted,
    true,
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      runId: session.runId,
      surfaceId: session.surfaceId,
      baseRevision: 0,
      seq: 2,
      op: {
        op: "setArchetype",
        archetype: makeArchetypeSelection({ id: "explore", title: "紫金港聚餐对比" }),
        lang: "zh",
      },
    }).accepted,
    true,
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      runId: session.runId,
      surfaceId: session.surfaceId,
      baseRevision: 0,
      seq: 3,
      op: seedOp,
    }).accepted,
    true,
  );
  const finalized = finalizeStreamSpec(session);
  assert.equal(finalized.initialRows?.length, 1);
  assert.equal(finalized.spec.limit, null);
});

test("16A.5: normalizePaQuestions enforces recommended-first, strips Other/其他, trims long prompts, validates strict schemas, and persists losslessly in SQLite", () => {
  const normalized = normalizePaQuestions(
    [
      {
        id: "q_budget",
        prompt:
          "这次8人聚餐大家更倾向什么人均预算档位呢？为了帮你进一步缩小范围并推荐最合适的食堂包厢与点菜方案请选一项？",
        options: [
          { id: "low", label: "人均 30 元以内（实惠）" },
          { id: "mid", label: "人均 40–60 元（点菜合菜）", description: "适合临湖/银泉合菜" },
          { id: "other_x", label: "其他..." },
          { id: "other_en", label: "Other" },
          { id: "high", label: "人均 80 元以上（包厢宴请）" },
          { id: "dup_mid", label: "人均 40–60 元（点菜合菜）" },
        ],
        recommendedOptionId: "mid",
      },
      {
        id: "q_zone",
        prompt: "大家集合更方便在哪个校区片区？",
        options: [
          { id: "west", label: "西区生活区" },
          { id: "east", label: "东区·启真湖周边" },
          { id: "custom", label: "其他" },
        ],
        recommendedOptionId: "invalid-id-fallback",
      },
      {
        id: "q_dropped_too_few",
        prompt: "仅剩一个有效选项的无效提问？",
        options: [
          { id: "only", label: "唯一选项" },
          { id: "other", label: "其他" },
        ],
        recommendedOptionId: "only",
      },
      {
        id: "q_third",
        prompt: "是否需要安静独立包厢？",
        options: [
          { id: "hall", label: "大厅圆桌即可" },
          { id: "room", label: "需要独立包厢" },
        ],
        recommendedOptionId: "room",
      },
      {
        id: "q_fourth_capped",
        prompt: "第四个问题应被上限截断？",
        options: [
          { id: "a", label: "选项A" },
          { id: "b", label: "选项B" },
        ],
        recommendedOptionId: "a",
      },
    ],
    "zh",
  );

  // Max 3 valid questions, invalid 1-option question dropped
  assert.equal(normalized.length, 3);

  // Prompt trimmed cleanly <= 50 chars for Chinese
  assert.ok(normalized[0].prompt.length <= 50, `Prompt too long: ${normalized[0].prompt.length}`);
  // Recommended option moved to options[0]
  assert.equal(normalized[0].recommendedOptionId, "mid");
  assert.equal(normalized[0].options[0].id, "mid");
  // "其他..." / "Other" / duplicate stripped
  assert.equal(normalized[0].options.length, 3);
  assert.equal(
    normalized[0].options.some((o) => /其他|other/i.test(o.label)),
    false,
  );

  // Fallback recommendedOptionId lands on valid options[0]
  assert.equal(normalized[1].recommendedOptionId, normalized[1].options[0].id);
  assert.equal(normalized[1].options.length, 2);

  // Third question moved recommended "room" to index 0
  assert.equal(normalized[2].options[0].id, "room");
  assert.equal(normalized[2].recommendedOptionId, "room");

  // Verify OpenAI-strict JSON Schema compliance on codexCreationOutputSchema, curatedPAppPayloadSchema, llmPAppActuationSchema
  for (const sc of [
    z.toJSONSchema(codexCreationOutputSchema),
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

  // Verify parseLlmCurationOutput normalizes paQuestions cleanly
  const curatedParsed = parseLlmCurationOutput(
    {
      headline: "浙大紫金港8人聚餐食堂",
      takeaway: "优先临湖餐厅与银泉餐厅二楼，支持8人以上圆桌与点菜。",
      suggestedViewMode: "map",
      suggestedSortBy: "recommended",
      items: [
        {
          id: "linhu",
          title: "临湖餐厅",
          placeQuery: "浙江大学紫金港校区 临湖餐厅",
          addressHint: "东区·启真湖畔",
          category: "点菜包厢",
          environment: "indoor",
          summary: "启真湖东畔，有大圆桌与包厢，适合8人点菜聚餐。",
          tags: ["8人圆桌", "支持包厢", "启真湖畔"],
          contextFit: "8人聚餐首选",
          highlights: ["位于东区启真湖畔", "支持多人圆桌点菜"],
          bestTime: "11:30前或17:30前到店",
          tips: "周末聚餐建议提前占座或预约。",
          sourceIndices: [],
        },
      ],
      paQuestions: [
        {
          id: "q1",
          prompt: "这次8人聚餐更偏向哪种形式？",
          options: [
            { id: "self", label: "各自打饭拼长桌", description: "快捷人均20元" },
            { id: "order", label: "桌餐点菜/圆桌", description: "适合聊天聚会" },
            { id: "other", label: "其他", description: null },
          ],
          recommendedOptionId: "order",
          multiSelect: false,
        },
      ],
    },
    [],
    "zh",
  );
  assert.ok(curatedParsed);
  assert.equal(curatedParsed.paQuestions.length, 1);
  assert.equal(curatedParsed.paQuestions[0].options[0].id, "order");
  assert.equal(curatedParsed.paQuestions[0].options.length, 2);

  // Verify prompt rules embed Content-First + Non-Blocking Questions guidance
  assert.match(STATIC_STREAM_PREFIX, /CONTENT-FIRST|ZERO EMPTY SHELLS/i);
  assert.match(STATIC_STREAM_PREFIX, /paQuestions|setQuestions/i);
  assert.match(PAPP_CURATE_RULES, /CONTENT-FIRST|paQuestions/i);
  assert.match(PAPP_CURATE_RULES, /recommendedOptionId/i);

  // Verify SQLite WorkspaceDatabase persists Task.paQuestions losslessly
  const db = new WorkspaceDatabase(":memory:");
  try {
    const ws = blankWorkspace();
    ws.schemaVersion = UNAPP_WORKSPACE_SCHEMA_VERSION;
    ws.tasks.push({
      kind: "decision",
      id: "task-q-1",
      title: "浙大紫金港聚餐",
      input: "",
      note: "",
      goal: "浙大紫金港有哪些食堂支持多人聚餐",
      lead: "default",
      calls: 1,
      plan: {
        route: "solo",
        title: "浙大紫金港聚餐",
        answer: "推荐临湖餐厅、银泉餐厅。",
        steps: [],
        subjects: [],
      },
      reports: [],
      limits: [],
      paQuestions: normalized,
    });
    ws.active = "task-q-1";
    const writeRes = db.writeState({ workspace: ws });
    assert.equal(writeRes.ok, true);

    const readRes = db.readState();
    const savedTasks = (readRes.workspace as { tasks: Array<{ paQuestions?: unknown[] }> }).tasks;
    assert.equal(savedTasks.length, 1);
    assert.deepEqual(savedTasks[0].paQuestions, normalized);
  } finally {
    db.close();
  }
});
