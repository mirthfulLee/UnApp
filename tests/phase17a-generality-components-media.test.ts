import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod/v4";
import {
  PAPP_COMPONENT_BLOCK_TYPES,
  PAPP_LAYOUT_TOPOLOGIES,
  PAPP_MOOD_PALETTES,
  type CrossAppPrefetchedData,
} from "../src/crossAppResearchTypes.ts";
import {
  areTopicTitlesSimilar,
  evaluatePaAutoEvolutionEligibility,
  type PaEvolutionTurnRecord,
} from "../src/evolutionGate.ts";
import {
  checkedChanges,
  consolidateReflectionObservations,
  validateGeneralizableEvolution,
  type Batch,
} from "../src/reflection.ts";
import {
  createInitialHarnessState,
  composeProposalIntoLedger,
  proposeHarnessEvolutions,
  recordCorrectionTrace,
  type CorrectionTrace,
} from "../src/harness/index.ts";
import {
  applyStreamEvent,
  createStreamSession,
  finalizeStreamSpec,
  validateStreamOp,
} from "../src/ui/stream.ts";
import {
  blankWorkspace,
  createList,
  type Task,
  UNAPP_WORKSPACE_SCHEMA_VERSION,
} from "../src/model.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";
import {
  deriveAdaptiveSpatialBounds,
  expandPlaceCandidates,
  searchPlacesWithFallback,
} from "../bridge/pluginDrivers/travelDrivers.ts";
import {
  enrichCuratedItemsWithGeolocation,
  isWithinSpatialBounds,
  resolveAnchorSpatialBounds,
} from "../bridge/crossAppResearch.ts";
import {
  extractArticleFromHtml,
  extractPrimaryImageUrl,
} from "../bridge/pluginDrivers/htmlExtract.ts";
import {
  clearMediaProxyCache,
  enrichAndSignPAppImages,
  handleMediaImageRoute,
  signMediaImageUrl,
  verifyMediaImageSignature,
} from "../bridge/mediaProxy.ts";
import { dedupePAppCopy } from "../bridge/copyDedupe.ts";
import {
  codexCreationOutputSchema,
  curatedPAppPayloadSchema,
  llmPAppActuationSchema,
  normalizePaNote,
  normalizePAppComposition,
  parseLlmCurationOutput,
} from "../bridge/pappLlmSchemas.ts";
import { applyProactiveGuidancePolicy } from "../bridge/substantiveGate.ts";
import { PAPP_CURATE_RULES } from "../bridge/codex.ts";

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

function assertStrictOpenAiJsonSchema(schemaObj: unknown, path = "$"): void {
  if (!schemaObj || typeof schemaObj !== "object") return;
  if (Array.isArray(schemaObj)) {
    schemaObj.forEach((v, i) => assertStrictOpenAiJsonSchema(v, `${path}[${i}]`));
    return;
  }
  const rec = schemaObj as Record<string, unknown>;
  if (rec.type === "object" && rec.properties && typeof rec.properties === "object") {
    assert.equal(
      rec.additionalProperties,
      false,
      `${path}: OpenAI strict schema requires additionalProperties: false`,
    );
    const propKeys = Object.keys(rec.properties as Record<string, unknown>);
    const reqKeys = Array.isArray(rec.required) ? (rec.required as string[]) : [];
    for (const k of propKeys) {
      assert.ok(
        reqKeys.includes(k),
        `${path}.${k}: OpenAI strict schema requires every property in required[]`,
      );
    }
  }
  for (const [k, v] of Object.entries(rec)) {
    if (k === "additionalProperties" && v !== false) {
      assert.fail(`${path}.additionalProperties must be false, got ${JSON.stringify(v)}`);
    }
    assertStrictOpenAiJsonSchema(v, `${path}.${k}`);
  }
}

test("17A.1 (R59): Codebase de-overfitting hygiene — zero hardcoded campus alias dicts, fake quadrant fabrication, or case prompts", () => {
  const filesToCheck = [
    "bridge/crossAppResearch.ts",
    "bridge/pluginDrivers/travelDrivers.ts",
    "bridge/pluginDrivers/searchDrivers.ts",
    "bridge/substantiveGate.ts",
    "bridge/promptOptimizer.ts",
    "bridge/codex.ts",
  ];
  const forbiddenSymbols = [
    "CN_LANDMARK_ABBREVS",
    "KNOWN_CAMPUS_ANCHORS",
    "isCampusOrParkAnchor",
    "CAMPUS_GEOFENCE_RADIUS_KM",
    "resolveCampusZoneCoordinate",
    "浙江大学紫金港校区",
    "临湖餐厅",
    "白沙综合楼",
    "紫金港大食堂",
  ];
  for (const relPath of filesToCheck) {
    const content = readFileSync(relPath, "utf8");
    for (const sym of forbiddenSymbols) {
      assert.equal(
        content.includes(sym),
        false,
        `${relPath} must not contain removed case-specific patch symbol "${sym}"`,
      );
    }
  }
  // expandPlaceCandidates stays domain-agnostic without hardcoded university dictionary expansion
  const expanded = expandPlaceCandidates("杭州西湖区文三路");
  assert.equal(expanded.broadCity, "杭州");
  assert.ok(expanded.specific.includes("杭州 西湖区文三路"));
});

test("17A.2 (R59): Native geocoding boundingbox/extent parsing and honest empty coordinates on unindexed POIs", async () => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const q = url.searchParams.get("q") || "";
    if (url.pathname === "/maps/photon") {
      if (q.includes("TechPark")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            features: [
              {
                geometry: { coordinates: [121.601, 31.205] },
                properties: {
                  name: "Example TechPark",
                  city: "Shanghai",
                  type: "commercial",
                  extent: [121.585, 31.218, 121.618, 31.192],
                },
              },
            ],
          }),
        );
        return;
      }
      if (q.includes("VerifiedCafe")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            features: [
              {
                geometry: { coordinates: [121.605, 31.207] },
                properties: { name: "VerifiedCafe", city: "Shanghai", osm_value: "cafe" },
              },
            ],
          }),
        );
        return;
      }
      // Out-of-bounds namesake 25 km away
      if (q.includes("FarFakeSpot")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            features: [
              {
                geometry: { coordinates: [121.3, 31.1] },
                properties: { name: "FarFakeSpot", city: "Shanghai", osm_value: "cafe" },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ features: [] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const { env, cleanup } = makeTempEnv("unapp-17a-bbox-", {
    UNAPP_PLUGIN_TEST_BASE_URL: `http://127.0.0.1:${addr.port}`,
  });

  try {
    const anchorSearch = await searchPlacesWithFallback("Example TechPark", 3, {
      prefs: {},
      secrets: {},
      signal: new AbortController().signal,
      env,
    });
    assert.equal(anchorSearch.items.length, 1);
    const parent = anchorSearch.items[0];
    assert.ok(parent.bbox, "Photon extent must be parsed into native bbox");
    assert.equal(parent.bbox!.minLat, 31.192);
    assert.equal(parent.bbox!.maxLat, 31.218);
    assert.equal(parent.bbox!.minLng, 121.585);
    assert.equal(parent.bbox!.maxLng, 121.618);

    const anchor = {
      label: parent.name,
      displayName: parent.name,
      lat: parent.lat,
      lng: parent.lng,
      city: "Shanghai",
      bbox: parent.bbox,
      placeType: parent.placeType,
    };
    const bounds = resolveAnchorSpatialBounds(anchor);
    assert.equal(bounds.source, "native-bbox");
    assert.equal(isWithinSpatialBounds({ lat: 31.207, lng: 121.605 }, bounds.bbox), true);
    assert.equal(isWithinSpatialBounds({ lat: 31.1, lng: 121.3 }, bounds.bbox), false);

    // Fallback smooth envelope when geocoder returned point-only with generic placeType
    const cityBounds = deriveAdaptiveSpatialBounds({ lat: 31.23, lng: 121.47, placeType: "city" });
    const parkBounds = deriveAdaptiveSpatialBounds({ lat: 31.23, lng: 121.47, placeType: "park" });
    assert.equal(cityBounds.source, "type-envelope");
    assert.ok(cityBounds.maxRadiusKm > parkBounds.maxRadiusKm);

    const enriched = await enrichCuratedItemsWithGeolocation(
      [
        {
          id: "v1",
          title: "VerifiedCafe",
          name: "VerifiedCafe",
          placeQuery: "VerifiedCafe",
          category: "Cafe",
          environment: "indoor",
          summary: "Quiet workspace inside park.",
          highlights: "Quiet workspace inside park.",
        },
        {
          id: "v2",
          title: "FarFakeSpot",
          name: "FarFakeSpot",
          placeQuery: "FarFakeSpot",
          category: "Cafe",
          environment: "indoor",
          summary: "Should reject distant hit.",
          highlights: "Should reject distant hit.",
        },
        {
          id: "v3",
          title: "UnindexedLounge",
          name: "UnindexedLounge",
          placeQuery: "UnindexedLounge",
          category: "Lounge",
          environment: "indoor",
          summary: "No map record exists.",
          highlights: "No map record exists.",
        },
      ],
      anchor,
      { broadCity: "Shanghai", env },
    );

    const v1 = enriched.find((x) => x.id === "v1")!;
    assert.equal(v1.lat, 31.207);
    assert.equal(v1.lng, 121.605);

    // Out-of-bounds and unindexed entries MUST stay honestly empty (never fabricated!)
    const v2 = enriched.find((x) => x.id === "v2")!;
    assert.equal(v2.lat, undefined);
    assert.equal(v2.lng, undefined);

    const v3 = enriched.find((x) => x.id === "v3")!;
    assert.equal(v3.lat, undefined);
    assert.equal(v3.lng, undefined);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup();
  }
});

test("17A.3 (R60): Self-evolution anti-overfitting three guardrails — abstraction prompt, cross-task diversity gate, and generalization validator", () => {
  // Guardrail 1: Reflection rules distinguish episodic topics/proper nouns from transferable habits
  const codexSrc = readFileSync("bridge/codex.ts", "utf8");
  assert.match(codexSrc, /DE-INSTANCE ABSTRACTION/);
  assert.match(codexSrc, /Transferable Habits/);

  // Guardrail 2A: Soul auto-evolution requires >= 2 distinct PApps with non-similar topic titles
  const now = Date.UTC(2026, 11, 27, 12, 0, 0);
  const HOUR = 3_600_000;
  const lastReflectedAt = now - 30 * HOUR;

  // Single PApp with 8 turns -> blocked!
  const singlePapp = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt,
    now,
    turns: Array.from({ length: 8 }, (_, i) => ({
      at: now - (10 - i) * HOUR,
      pappId: "papp-only-1",
      pappTitle: "周末露营清单",
      status: "completed",
      user: `u${i}`,
      answer: `a${i}`,
    })),
  });
  assert.equal(singlePapp.eligible, false);
  assert.equal(singlePapp.reason, "insufficient-task-diversity");

  // 2 PApps with near-identical topic titles -> blocked!
  assert.equal(areTopicTitlesSimilar("周末露营装备清单", "周末露营装备推荐"), true);
  const duplicateTopicPapps = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt,
    now,
    turns: [
      ...Array.from({ length: 3 }, (_, i) => ({
        at: now - (8 - i) * HOUR,
        pappId: "papp-dup-1",
        pappTitle: "周末露营装备清单",
        status: "completed" as const,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        at: now - (4 - i) * HOUR,
        pappId: "papp-dup-2",
        pappTitle: "周末露营装备推荐",
        status: "completed" as const,
      })),
    ],
  });
  assert.equal(duplicateTopicPapps.eligible, false);
  assert.equal(duplicateTopicPapps.reason, "insufficient-task-diversity");

  // 2 distinct PApps with genuinely different topics -> allowed!
  const diverseTurns: PaEvolutionTurnRecord[] = [
    ...Array.from({ length: 3 }, (_, i) => ({
      at: now - (8 - i) * HOUR,
      pappId: "papp-travel",
      pappTitle: "周末露营装备清单",
      status: "completed" as const,
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      at: now - (4 - i) * HOUR,
      pappId: "papp-reading",
      pappTitle: "年度深度阅读追踪",
      status: "completed" as const,
    })),
  ];
  const diverseRes = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt,
    now,
    turns: diverseTurns,
  });
  assert.equal(diverseRes.eligible, true);
  assert.equal(diverseRes.reason, "ready");
  assert.equal(diverseRes.recentDistinctTopics72h, 2);

  // Guardrail 2B: Harness evolution does NOT promote tweaks from a single PApp
  const harnessState = createInitialHarnessState();
  const mkTrace = (pappId: string, intentCue: string): CorrectionTrace =>
    recordCorrectionTrace([], {
      pappId,
      intentCue,
      archetypeId: "explore",
      initial: {
        archetypeId: "explore",
        layout: "cards",
        fieldIds: ["name", "category"],
        fieldLabels: ["Name", "Category"],
        hiddenBlocks: [],
        hasChart: false,
      },
      correction: { kind: "layout", from: "cards", to: "table" },
      outcome: { finalArchetypeId: "explore", finalLayout: "table" },
    })[0];

  const samePappTraces = [
    mkTrace("papp-1", "compare monitors"),
    mkTrace("papp-1", "compare monitors"),
    mkTrace("papp-1", "compare monitors"),
  ];
  assert.equal(
    proposeHarnessEvolutions(samePappTraces, harnessState.effectiveSpec, { minSupport: 2 }).length,
    0,
    "Repeated tweaks on a single PApp must not promote global Harness rules",
  );

  const diverseTraces = [
    mkTrace("papp-1", "compare ergonomic chairs"),
    mkTrace("papp-2", "compare cloud databases"),
  ];
  assert.ok(
    proposeHarnessEvolutions(diverseTraces, harnessState.effectiveSpec, { minSupport: 2 }).length >=
      1,
    "Consistent corrections across >= 2 distinct PApps should propose a global Harness rule",
  );

  // Guardrail 3: validateGeneralizableEvolution rejects literal copies, proper nouns, and narrow regexes
  assert.equal(
    validateGeneralizableEvolution({
      text: "回答保持简洁分点表达，先给核心结论。",
      kind: "soul",
    }).ok,
    true,
  );
  assert.equal(
    validateGeneralizableEvolution({
      text: "在杭州西湖景区和浙江大学推荐时都用表格布局",
      kind: "soul",
    }).code,
    "narrow_proper_noun",
  );
  assert.equal(
    validateGeneralizableEvolution({
      text: "帮我查一下附近有哪些高评分咖啡馆推荐几个",
      kind: "soul",
      sourcePrompts: ["帮我查一下附近有哪些高评分咖啡馆推荐几个"],
    }).code,
    "literal_prompt_copy",
  );
  assert.equal(
    validateGeneralizableEvolution({
      text: "alpha|beta|gamma|delta|epsilon|zeta|eta",
      kind: "harness-regex",
    }).code,
    "narrow_regex",
  );

  // Reflection checkedChanges rejects narrow entity rules
  const batch: Batch = {
    lang: "zh",
    evidence: [
      { facet: "visual", source: "直接反馈", text: "以后杭州餐厅推荐都用表格布局" },
    ],
    current: [],
  };
  assert.throws(() =>
    checkedChanges(batch, {
      changes: [
        {
          op: "add",
          facet: "visual",
          value: "杭州餐厅推荐默认采用表格布局",
          reason: "按用户反馈设置表格布局",
          ref: 1,
        },
      ],
    }),
  );

  // Harness ledger rejects overfitted proposals with `overfit_rejected`
  const overfitProbe = composeProposalIntoLedger(
    { ...harnessState, traces: diverseTraces },
    {
      id: "prop_overfit_1",
      createdAt: new Date(now).toISOString(),
      cue: "Shanghai Hospital compare",
      lesson: "Always use table for Shanghai Hospital",
      evidence: { traceIds: [diverseTraces[0].id], sampleCount: 1, summary: "test" },
      diff: {
        l1: {
          archetypeCueRules: {
            upsert: [
              {
                id: "cue.explore.overfit",
                cue: "Shanghai Hospital",
                keywords: ["Shanghai", "Hospital"],
                targetArchetype: "explore",
                defaultLayout: "table",
                priority: 60,
              },
            ],
          },
        },
      },
      targetArchetype: "explore",
      source: "offline-replay",
    },
    now,
  );
  assert.equal(overfitProbe.accepted, false);
  assert.equal(overfitProbe.entry.probeSummary.reason, "overfit_rejected");

  // Consolidate redundant observations per facet
  const merged = consolidateReflectionObservations([
    { data: { facet: "voice", source: "直接反馈", text: "回答简洁" }, at: "2026-12-26T10:00:00Z" },
    { data: { facet: "voice", source: "直接反馈", text: "回答简洁且分点" }, at: "2026-12-27T10:00:00Z" },
    { data: { facet: "visual", source: "跨任务选择", text: "偏好卡片布局" }, at: "2026-12-27T09:00:00Z" },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged.find((m) => m.data.facet === "voice")?.data.text, "回答简洁且分点");
});

test("17A.4 (R63): OpenAI Strict JSON Schema compliance & PAppComposition normalization across all 8 component blocks + 5 palettes", () => {
  // Verify strict OpenAI Structured Outputs compatibility for all 3 LLM schemas
  for (const [name, s] of [
    ["curatedPAppPayloadSchema", curatedPAppPayloadSchema],
    ["codexCreationOutputSchema", codexCreationOutputSchema],
    ["llmPAppActuationSchema", llmPAppActuationSchema],
  ] as const) {
    const jsonSchema = z.toJSONSchema(s);
    assertStrictOpenAiJsonSchema(jsonSchema, name);
  }

  assert.equal(PAPP_MOOD_PALETTES.length, 5);
  assert.equal(PAPP_LAYOUT_TOPOLOGIES.length, 5);
  assert.equal(PAPP_COMPONENT_BLOCK_TYPES.length, 8);
  assert.match(PAPP_CURATE_RULES, /comparison-arena/);
  assert.match(PAPP_CURATE_RULES, /metric-bento/);
  assert.match(PAPP_CURATE_RULES, /paNote/);

  const items = [
    {
      id: "opt-a",
      title: "SQLite",
      name: "SQLite",
      category: "Embedded",
      summary: "Zero-config transactional engine.",
      highlights: "Zero-config transactional engine.",
      visualMotif: "tech" as const,
    },
    {
      id: "opt-b",
      title: "DuckDB",
      name: "DuckDB",
      category: "Analytics",
      summary: "Columnar OLAP speed in-process.",
      highlights: "Columnar OLAP speed in-process.",
      visualMotif: "tech" as const,
    },
  ];

  // Test normalizing all 8 block types (including comparison-arena cells -> valuesByItemId)
  const rawBlocksFirstBatch = {
    moodPalette: "ocean-indigo",
    layoutTopology: "comparison-arena",
    blocks: [
      {
        type: "hero-spotlight",
        id: "hero-1",
        title: "Database Verdict",
        insight: "Pick SQLite for OLTP writes, DuckDB for analytical scans.",
        chips: [{ label: "Candidates", value: "2", tone: "accent" }],
        visualMotif: "tech",
      },
      {
        type: "comparison-arena",
        id: "cmp-1",
        title: "Head-to-Head",
        itemIds: ["opt-a", "opt-b"],
        dimensions: [
          {
            label: "Workload",
            cells: [
              { itemId: "opt-a", value: "Transactional" },
              { itemId: "opt-b", value: "Analytical" },
            ],
          },
        ],
        verdict: "Use both together when apps need local CRUD plus BI.",
      },
      {
        type: "metric-bento",
        id: "met-1",
        title: "Key Indicators",
        metrics: [
          { label: "Write Latency", value: "<1 ms", ratio: 0.92, rangeLabel: "SQLite", tone: "positive" },
          { label: "Scan Throughput", value: "2.4 GB/s", ratio: 0.96, rangeLabel: "DuckDB", tone: "accent" },
        ],
      },
      {
        type: "visual-card-catalog",
        id: "cat-1",
        title: null,
        variant: "bento-featured",
        itemIds: ["opt-a", "opt-b"],
      },
    ],
  };

  const normA = normalizePAppComposition(rawBlocksFirstBatch, items, {
    headline: "Database Comparison",
    takeaway: "Pick by workload.",
    hasSpatialCoords: false,
    lang: "en",
  });
  assert.equal(normA.moodPalette, "ocean-indigo");
  assert.equal(normA.layoutTopology, "comparison-arena");
  // R66/R67: compositions are restrained to <= 3 primary blocks
  assert.equal(normA.blocks.length, 3);
  const cmpBlock = normA.blocks.find((b) => b.type === "comparison-arena");
  assert.ok(cmpBlock && cmpBlock.type === "comparison-arena");
  assert.deepEqual(cmpBlock.dimensions[0].valuesByItemId, {
    "opt-a": "Transactional",
    "opt-b": "Analytical",
  });

  // Test remaining 4 block types: spatial-map, step-timeline, interactive-checklist, accordion-guide
  const rawBlocksSecondBatch = {
    moodPalette: "forest-sage",
    layoutTopology: "journey-timeline",
    blocks: [
      { type: "spatial-map", id: "map-1", title: "Route Map", itemIds: ["opt-a"], defaultZoom: 13 },
      {
        type: "step-timeline",
        id: "tl-1",
        title: "Migration Steps",
        steps: [
          { stepLabel: "Step 1", title: "Benchmark", detail: "Run query profile", linkedItemId: "opt-a" },
          { stepLabel: "Step 2", title: "Rollout", detail: "Enable WAL mode", linkedItemId: null },
        ],
      },
      {
        type: "interactive-checklist",
        id: "ck-1",
        title: "Readiness",
        mode: "checklist",
        items: [
          { id: "c1", label: "Backup schema", hint: "Export DDL", defaultChecked: true, weight: 1 },
          { id: "c2", label: "Verify indexes", hint: null, defaultChecked: false, weight: 2 },
        ],
      },
      {
        type: "accordion-guide",
        id: "acc-1",
        title: "Deep Dive",
        sections: [
          {
            id: "s1",
            heading: "Concurrency",
            summary: "Single writer vs vectorized read",
            bullets: ["Enable WAL for concurrent readers", "Batch bulk inserts"],
            defaultOpen: true,
          },
        ],
      },
    ],
  };

  const normB = normalizePAppComposition(rawBlocksSecondBatch, items, {
    headline: "Migration Plan",
    takeaway: "Step-by-step.",
    hasSpatialCoords: true,
    lang: "en",
  });
  assert.deepEqual(
    normB.blocks.map((b) => b.type),
    ["spatial-map", "step-timeline", "interactive-checklist"],
  );
  const normAccordion = normalizePAppComposition(
    {
      moodPalette: "clean-slate",
      layoutTopology: "bento-mosaic",
      blocks: [
        {
          type: "accordion-guide",
          id: "acc-1",
          title: "Deep Dive",
          sections: [
            {
              id: "s1",
              heading: "Locking",
              summary: "WAL mode",
              bullets: ["Allows concurrent readers"],
              defaultOpen: true,
            },
          ],
        },
      ],
    },
    items,
    { headline: "Deep Dive", takeaway: "Guide", hasSpatialCoords: false, lang: "en" },
  );
  assert.deepEqual(
    normAccordion.blocks.map((b) => b.type),
    ["accordion-guide"],
  );

  // Parse full LLM curation output with paNote (paQuestions empty)
  const curated = parseLlmCurationOutput(
    {
      headline: "轻量数据库选型对比",
      takeaway: "事务优先选 SQLite，分析扫描优先选 DuckDB。",
      suggestedViewMode: "cards",
      suggestedSortBy: "recommended",
      composition: rawBlocksFirstBatch,
      items: [
        {
          id: "sqlite",
          title: "SQLite",
          placeQuery: "",
          addressHint: "",
          category: "嵌入式事务库",
          environment: "general",
          visualMotif: "tech",
          summary: "零运维单文件数据库，高并发读与可靠事务表现成熟。",
          tags: ["单文件", "ACID"],
          contextFit: "本地持久化首选",
          highlights: ["WAL 模式支持多读单写", "几乎零内存占用"],
          bestTime: "",
          tips: "建议开启 PRAGMA journal_mode=WAL。",
          scoreMetrics: [{ label: "稳定性", score: 96, maxScore: 100, valueLabel: "极高" }],
          sourceIndices: [],
        },
      ],
      paQuestions: [],
      paNote: "如果偏重移动端同步、海量分析或全文检索，随时告诉我我帮你细调。",
    },
    [],
    "zh",
  );
  assert.ok(curated);
  assert.equal(curated!.composition.moodPalette, "ocean-indigo");
  assert.equal(curated!.paQuestions.length, 0);
  assert.ok(curated!.paNote && curated!.paNote.length <= 48);
});

test("17A.5 (R63): HTML image extraction, keyless Wikipedia enrichment, and /api/media/image HMAC + SSRF + MIME security proxy", async () => {
  clearMediaProxyCache();

  // HTML extraction prefers og:image, resolves relative URLs, filters svg/favicon/logo/1x1
  const htmlWithOg = `<html><head>
    <meta property="og:image" content="/covers/hero-photo.jpg" />
  </head><body><article><img src="/img/favicon.ico" /></article></body></html>`;
  assert.equal(
    extractPrimaryImageUrl(htmlWithOg, "https://example.org/post/1"),
    "https://example.org/covers/hero-photo.jpg",
  );

  const htmlFilteringJunk = `<html><body><article>
    <img src="https://cdn.example.org/logo.png" alt="site logo" />
    <img src="https://cdn.example.org/icon.svg" />
    <img src="https://cdn.example.org/pixel.gif" width="1" height="1" />
    <img src="https://cdn.example.org/thumb.jpg" width="48" height="48" />
    <img data-src="https://cdn.example.org/photos/real-dish.webp" width="800" height="600" />
  </article></body></html>`;
  assert.equal(
    extractPrimaryImageUrl(htmlFilteringJunk, "https://example.org/guide"),
    "https://cdn.example.org/photos/real-dish.webp",
  );
  const article = extractArticleFromHtml(htmlWithOg, "https://example.org/post/1");
  assert.equal(article.imageUrl, "https://example.org/covers/hero-photo.jpg");

  // Start mock upstream image + Wikipedia server on ephemeral port 0
  const tinyPng = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
    "hex",
  );
  let pngHits = 0;

  const upstream = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/valid.png") {
      pngHits += 1;
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(tinyPng);
      return;
    }
    if (url.pathname === "/evil.svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      res.end(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);
      return;
    }
    if (url.pathname === "/evil.html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><html><body>not an image</body></html>`);
      return;
    }
    if (url.pathname === "/spoofed.png") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(`<svg><script>alert(1)</script></svg>`);
      return;
    }
    if (url.pathname === "/wiki/pageimages") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          query: {
            pages: {
              "123": {
                thumbnail: { source: `http://127.0.0.1:${(upstream.address() as { port: number }).port}/valid.png` },
              },
            },
          },
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upPort = (upstream.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${upPort}`;
  const { env, cleanup } = makeTempEnv("unapp-17a-media-", {
    UNAPP_MEDIA_PROXY_SECRET: "test-secret-0123456789abcdef",
    UNAPP_PLUGIN_TEST_BASE_URL: baseUrl,
  });

  // Start proxy test server on ephemeral port 0
  const proxyServer = http.createServer((req, res) => {
    void handleMediaImageRoute(req, res, env);
  });
  await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
  const proxyPort = (proxyServer.address() as { port: number }).port;
  const proxyOrigin = `http://127.0.0.1:${proxyPort}`;

  try {
    const validTarget = `${baseUrl}/valid.png`;
    const signedPath = signMediaImageUrl(validTarget, env)!;
    assert.ok(signedPath.startsWith("/api/media/image?u="));
    const parsedSigned = new URL(signedPath, proxyOrigin);
    assert.equal(
      verifyMediaImageSignature(validTarget, parsedSigned.searchParams.get("sig")!, env),
      true,
    );
    assert.equal(verifyMediaImageSignature(validTarget, "deadbeef0000000000000000", env), false);

    // 1. Missing/invalid signature -> 403
    const badSigRes = await fetch(`${proxyOrigin}/api/media/image?u=${encodeURIComponent(validTarget)}&sig=000000000000000000000000`);
    assert.equal(badSigRes.status, 403);

    // 2. SSRF private/metadata IP -> 403 even with valid HMAC sig (different host from test base)
    const ssrfUrl = "http://169.254.169.254/latest/meta-data/iam.png";
    const ssrfSigned = signMediaImageUrl(ssrfUrl, env)!;
    const ssrfRes = await fetch(`${proxyOrigin}${ssrfSigned}`);
    assert.equal(ssrfRes.status, 403);

    // 3. Block image/svg+xml, text/html, and spoofed SVG-in-PNG -> 415
    for (const evilPath of ["/evil.svg", "/evil.html", "/spoofed.png"]) {
      // Sign directly bypassing extension filter for evil.svg test
      const target = `${baseUrl}${evilPath}`;
      const signed =
        signMediaImageUrl(target, env) ??
        `/api/media/image?u=${encodeURIComponent(target)}&sig=${new URL(signMediaImageUrl(`${baseUrl}/valid.png`, env)!, proxyOrigin).searchParams.get("sig")}`;
      if (evilPath === "/evil.svg") {
        // signMediaImageUrl proactively blocks .svg URLs at signing time!
        assert.equal(signMediaImageUrl(target, env), undefined);
        continue;
      }
      const res = await fetch(`${proxyOrigin}${signed}`);
      assert.equal(res.status, 415, `${evilPath} must be rejected with 415`);
    }

    // 4. Valid PNG -> 200 with strict CSP/caching headers, and second fetch hits LRU cache!
    const okRes1 = await fetch(`${proxyOrigin}${signedPath}`);
    assert.equal(okRes1.status, 200);
    assert.equal(okRes1.headers.get("content-type"), "image/png");
    assert.equal(okRes1.headers.get("content-security-policy"), "default-src 'none'");
    assert.equal(okRes1.headers.get("cache-control"), "public, max-age=3600");
    assert.equal(okRes1.headers.get("x-unapp-media-cache"), "MISS");
    const bytes1 = Buffer.from(await okRes1.arrayBuffer());
    assert.deepEqual(bytes1, tinyPng);

    const okRes2 = await fetch(`${proxyOrigin}${signedPath}`);
    assert.equal(okRes2.status, 200);
    assert.equal(okRes2.headers.get("x-unapp-media-cache"), "HIT");
    assert.equal(pngHits, 1, "Second request must be served from LRU cache without hitting upstream");

    // 5. Keyless Wikipedia image enrichment + signing (optional imageUrl, no forced placeholder motif)
    const enrichedItems = await enrichAndSignPAppImages(
      [
        {
          id: "i1",
          title: "Kyoto Garden",
          name: "Kyoto Garden",
          category: "Park",
          summary: "Peaceful autumn foliage garden.",
          highlights: "Peaceful autumn foliage garden.",
        },
      ],
      { lang: "en", env },
    );
    assert.ok(enrichedItems[0].imageUrl?.startsWith("/api/media/image?u="));
  } finally {
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    clearMediaProxyCache();
    cleanup();
  }
});

test("17A.6 (R63): dedupePAppCopy removes echoed prompt subtitles, redundant #tags, oversized summaries, and duplicate detail bullets", () => {
  const input: CrossAppPrefetchedData = {
    version: 1,
    query: "推荐几款适合安静办公的降噪耳机并对比续航和佩戴舒适度",
    queriedAt: new Date().toISOString(),
    headline: "办公降噪耳机对比",
    takeawayZh: "推荐几款适合安静办公的降噪耳机并对比续航和佩戴舒适度。",
    composition: {
      moodPalette: "ocean-indigo",
      layoutTopology: "comparison-arena",
      blocks: [
        {
          type: "hero-spotlight",
          id: "hero-1",
          title: "办公降噪耳机对比",
          insight: "推荐几款适合安静办公的降噪耳机并对比续航和佩戴舒适度",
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
        id: "hp-1",
        title: "QuietStudio Pro",
        name: "QuietStudio Pro",
        category: "头戴旗舰",
        environment: "indoor",
        summary: "主打低频主动降噪与轻量记忆海绵耳罩，连续佩戴四小时依然不夹头且支持双设备秒切办公会议。",
        highlights: "主打低频主动降噪与轻量记忆海绵耳罩，连续佩戴四小时依然不夹头且支持双设备秒切办公会议。",
        contextFit: "室内办公优选",
        tags: ["头戴旗舰", "室内", "轻量记忆海绵", "35小时续航"],
        detailHighlights: [
          "主打低频主动降噪与轻量记忆海绵耳罩，连续佩戴四小时不夹头。", // near-duplicate of summary -> strip!
          "支持 USB-C 有线无损模式与 10 分钟快充补电 5 小时。", // genuinely new -> keep!
          "支持 USB-C 有线无损模式以及 10 分钟快充补电 5 小时。", // duplicate of previous bullet -> strip!
        ],
        tips: "支持 USB-C 有线无损模式与 10 分钟快充补电 5 小时。", // duplicate of bullet -> strip!
      },
    ],
    guides: [],
    sources: [],
  };

  const cleaned = dedupePAppCopy(input, { userPrompt: input.query, lang: "zh" });

  // Echoed takeaway cleared; hero insight replaced with non-echoing incremental summary
  assert.equal(cleaned.takeawayZh, undefined);
  const hero = cleaned.composition?.blocks.find((b) => b.type === "hero-spotlight");
  assert.ok(hero && hero.type === "hero-spotlight");
  assert.notEqual(hero.insight, input.query);

  const rec = cleaned.recommendations[0];
  assert.ok((rec.summary?.length ?? 0) <= 36, `Summary exceeded 36 zh chars: ${rec.summary}`);
  // Redundant tags overlapping category/environment/summary are removed; incremental tag stays
  assert.deepEqual(rec.tags, ["35小时续航"]);
  // Duplicate detail highlights & duplicate tips are removed
  assert.equal(rec.detailHighlights?.length, 1);
  assert.ok(rec.detailHighlights![0].includes("USB-C"));
  assert.equal(rec.tips, undefined);
});

test("17A.7 (R62): Restrained paQuestions multi-turn cooldown, mutual exclusion with paNote, stream setNote op, and WorkspaceDatabase persistence", () => {
  const sampleQ = [
    {
      id: "q-budget",
      prompt: "更偏向哪个预算档位？",
      options: [
        { id: "mid", label: "性价比档" },
        { id: "pro", label: "旗舰档" },
      ],
      recommendedOptionId: "mid",
    },
  ];
  const sampleNote = "如果对续航、重量或佩戴方式有侧重，随时告诉我我帮你微调。";

  // Tier 1: non-empty paQuestions suppresses paNote (mutually exclusive)
  const tier1 = applyProactiveGuidancePolicy({
    paQuestions: sampleQ,
    paNote: sampleNote,
    lang: "zh",
  });
  assert.equal(tier1.paQuestions.length, 1);
  assert.equal(tier1.paNote, undefined);
  assert.equal(tier1.suppressedByCooldown, false);

  // Tier 2: open-ended exploration with empty paQuestions keeps concise warm paNote
  const tier2 = applyProactiveGuidancePolicy({
    paQuestions: [],
    paNote: sampleNote,
    lang: "zh",
  });
  assert.equal(tier2.paQuestions.length, 0);
  assert.equal(tier2.paNote, sampleNote);
  assert.ok(normalizePaNote("a".repeat(200), "en")!.length <= 110);
  assert.ok(normalizePaNote("这是一段非常长的中文陪伴附言用于测试程序化截断能力确保不会超过四十八个汉字的上限限制。", "zh")!.length <= 48);

  // Multi-turn cooldown: same-phase refine turn when prior paQuestions existed -> suppresses consecutive paQuestions!
  const cooled = applyProactiveGuidancePolicy({
    paQuestions: sampleQ,
    paNote: sampleNote,
    surfaceContext: {
      taskKind: "mini",
      title: "耳机对比",
      hadPriorPaQuestions: true,
    },
    evolutionMode: "refine",
    lang: "zh",
  });
  assert.equal(cooled.suppressedByCooldown, true);
  assert.equal(cooled.paQuestions.length, 0);
  assert.equal(cooled.paNote, sampleNote);

  // Cross-stage morph turn IS allowed to ask a fresh high-leverage fork question
  const morphed = applyProactiveGuidancePolicy({
    paQuestions: sampleQ,
    paNote: sampleNote,
    surfaceContext: {
      taskKind: "mini",
      title: "耳机对比",
      hadPriorPaQuestions: true,
    },
    evolutionMode: "morph",
    lang: "zh",
  });
  assert.equal(morphed.suppressedByCooldown, false);
  assert.equal(morphed.paQuestions.length, 1);
  assert.equal(morphed.paNote, undefined);

  // Stream setNote op & commit.paNote
  const session = createStreamSession({
    runId: "run-17a-note",
    surfaceId: "00000000-0000-4000-8000-000000000017",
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
      op: validateStreamOp({
        op: "initSkeleton",
        title: "探索卡片",
        fields: [{ id: "name", label: "名称", type: "text", required: true, options: [] }],
      }),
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
      op: validateStreamOp({
        op: "addMetric",
        metric: { id: "cnt", label: "总数", op: "count", field: null, where: null, equals: null, minus: null },
      }),
    }).accepted,
    true,
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      runId: session.runId,
      surfaceId: session.surfaceId,
      baseRevision: 0,
      seq: 4,
      op: validateStreamOp({
        op: "setNote",
        note: "想看更多风格或补充预算，随时告诉我。",
      }),
    }).accepted,
    true,
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "commit",
      runId: session.runId,
      surfaceId: session.surfaceId,
      baseRevision: 0,
      seq: 5,
      paNote: "想看更多风格或补充预算，随时告诉我。",
    }).accepted,
    true,
  );
  const finalized = finalizeStreamSpec(session);
  assert.equal(finalized.paNote, "想看更多风格或补充预算，随时告诉我。");
  assert.equal(session.committedPaNote, "想看更多风格或补充预算，随时告诉我。");

  // WorkspaceDatabase persists Task.paNote losslessly
  const { dir, cleanup } = makeTempEnv("unapp-17a-db-");
  try {
    const db = new WorkspaceDatabase(join(dir, "workspace.sqlite"));
    const ws = blankWorkspace();
    ws.schemaVersion = UNAPP_WORKSPACE_SCHEMA_VERSION;
    const task: Task = createList(ws, "旅行清单", ["护照"]);
    task.paNote = "如果同行人数或天数有变化，告诉我就能帮你顺手调整。";
    const writeRes = db.writeState({ workspace: ws });
    assert.equal(writeRes.ok, true);
    const loaded = db.readState();
    const savedTasks = (loaded.workspace as { tasks: Array<{ paNote?: string }> }).tasks;
    assert.equal(
      savedTasks[0]?.paNote,
      "如果同行人数或天数有变化，告诉我就能帮你顺手调整。",
    );
    db.close();
  } finally {
    cleanup();
  }
});
