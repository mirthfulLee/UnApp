import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  extractPrimaryImageUrl,
  hasAcceptableImageDimensions,
  isLowReferenceValueImageUrl,
  normalizeCandidateImageUrl,
} from "../bridge/pluginDrivers/htmlExtract.ts";
import {
  clearMediaProxyCache,
  enrichAndSignPAppImages,
  isAlignedWikipediaEntityTitle,
  signResearchMediaUrls,
} from "../bridge/mediaProxy.ts";
import {
  parseLlmCurationOutput,
} from "../bridge/pappLlmSchemas.ts";
import { PAPP_CURATE_RULES } from "../bridge/codex.ts";
import { STATIC_STREAM_PREFIX } from "../bridge/promptOptimizer.ts";
import {
  SUPPORTED_PAPP_ACTIONS,
  defaultPAppInteractionState,
  type CrossAppPrefetchedData,
} from "../src/crossAppResearchTypes.ts";
import { parsePAppActions } from "../src/pappContract.ts";
import { isAcceptableLoadedImage } from "../src/pappMedia.ts";
import { generateShareSnapshotHtml } from "../src/shareSnapshot.ts";
import { blankWorkspace, type Task } from "../src/model.ts";
import { createOptimisticBuildingPApp } from "../src/optimisticPApp.ts";
import {
  commitRun,
  forRun,
  isJobForTask,
  jobTargetTaskId,
  selectNextRunnableJobs,
  selectScopedComposerState,
  type Job,
} from "../src/queue.ts";

test("R65: Domain-agnostic reference-value image gate rejects logos, emblems, vector badges, tiny/ribbon images & keeps real photos", () => {
  const rejectedUrls = [
    "https://example.org/assets/site-logo.png",
    "https://example.org/static/favicon.ico",
    "https://example.org/img/default-share-card.jpg",
    "https://example.org/img/brand_banner.webp",
    "https://example.org/users/avatar-123.png",
    "https://example.org/images/qrcode-wechat.png",
    "https://example.org/static/watermark.png",
    "https://example.org/icons/sprite-ui.png",
    "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Institution_Seal.svg/640px-Institution_Seal.svg.png",
    "https://upload.wikimedia.org/wikipedia/commons/thumb/b/b2/Flag_of_Region.png",
    "https://upload.wikimedia.org/wikipedia/commons/thumb/c/c3/City_emblem.png",
    "https://example.org/media/photo_120x80.jpg",
    "https://example.org/media/ribbon_1200x200.jpg",
    "https://example.org/media/thumb?w=100&h=100",
    "https://example.org/media/150px-small.jpg",
    "https://example.org/vector/badge.svg",
  ];
  for (const url of rejectedUrls) {
    assert.equal(
      isLowReferenceValueImageUrl(url),
      true,
      `Expected low-value image URL to be rejected: ${url}`,
    );
    assert.equal(normalizeCandidateImageUrl(url), undefined);
  }

  const acceptedUrls = [
    "https://images.example.org/venues/dining-hall-interior.jpg",
    "https://upload.wikimedia.org/wikipedia/commons/thumb/1/12/Lakeside_Pavilion.jpg/640px-Lakeside_Pavilion.jpg",
    "https://cdn.example.org/products/headphones-studio-800x600.webp",
  ];
  for (const url of acceptedUrls) {
    assert.equal(
      isLowReferenceValueImageUrl(url),
      false,
      `Expected high-value photo URL to be accepted: ${url}`,
    );
    assert.equal(normalizeCandidateImageUrl(url), url);
  }

  // Dimension helper checks
  assert.equal(hasAcceptableImageDimensions(640, 420), true);
  assert.equal(hasAcceptableImageDimensions(160, 120), false);
  assert.equal(hasAcceptableImageDimensions(400, 90), false);
  assert.equal(hasAcceptableImageDimensions(1200, 200), false); // 6:1 ribbon
  assert.equal(hasAcceptableImageDimensions(200, 600), false); // 1:3 vertical strip

  // Client natural-dimension secondary gate
  assert.equal(isAcceptableLoadedImage({ naturalWidth: 400, naturalHeight: 300 }), true);
  assert.equal(isAcceptableLoadedImage({ naturalWidth: 160, naturalHeight: 160 }), false);
  assert.equal(isAcceptableLoadedImage({ naturalWidth: 300, naturalHeight: 90 }), false);
  assert.equal(isAcceptableLoadedImage({ naturalWidth: 800, naturalHeight: 150 }), false);

  // HTML extraction rejects tiny og:image dimensions and emblem/banner body images
  const htmlWithTinyOg = `<html><head>
    <meta property="og:image" content="https://cdn.example.org/photos/cover.jpg" />
    <meta property="og:image:width" content="120" />
    <meta property="og:image:height" content="80" />
  </head><body><article>
    <img src="https://cdn.example.org/photos/ribbon.jpg" width="900" height="140" />
    <img src="https://cdn.example.org/photos/emblem.jpg" alt="University Seal Emblem" width="400" height="400" />
    <img src="https://cdn.example.org/photos/courtyard.jpg" width="640" height="420" alt="Courtyard seating" />
  </article></body></html>`;
  assert.equal(
    extractPrimaryImageUrl(htmlWithTinyOg, "https://example.org/post"),
    "https://cdn.example.org/photos/courtyard.jpg",
  );
});

test("R65: Strict Wikipedia entity-title alignment blocks parent institution emblems and generic matches", async () => {
  assert.equal(isAlignedWikipediaEntityTitle("Kyoto Botanical Garden", "Kyoto Botanical Garden"), true);
  assert.equal(isAlignedWikipediaEntityTitle("West Lake", "West Lake (Hangzhou)"), true);
  assert.equal(isAlignedWikipediaEntityTitle("North Campus Lakeside Hall", "Lakeside Hall"), true);

  // Must reject parent-only match when querying a specific sub-entity!
  assert.equal(isAlignedWikipediaEntityTitle("North Campus Lakeside Hall", "North Campus"), false);
  assert.equal(isAlignedWikipediaEntityTitle("某高校 临湖餐厅", "某高校"), false);
  assert.equal(isAlignedWikipediaEntityTitle("Lakeside Hall", "List of dining halls"), false);
  assert.equal(isAlignedWikipediaEntityTitle("Lakeside Hall", "Category:Architecture"), false);

  // End-to-end enrichment against mock Wikipedia endpoint
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const q = url.searchParams.get("q") || "";
    res.writeHead(200, { "Content-Type": "application/json" });
    if (q.includes("SubVenue")) {
      // Returns generic parent article with an emblem .svg.png -> MUST be rejected
      res.end(
        JSON.stringify({
          query: {
            pages: {
              "1": {
                title: "Parent University",
                thumbnail: {
                  source: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Parent_Seal.svg/640px-Parent_Seal.svg.png",
                  width: 640,
                  height: 640,
                },
              },
            },
          },
        }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        query: {
          pages: {
            "2": {
              title: "Lakeside Pavilion",
              thumbnail: {
                source: "https://images.example.org/real/lakeside-pavilion.jpg",
                width: 640,
                height: 420,
              },
            },
          },
        },
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_PLUGIN_TEST_BASE_URL: `http://127.0.0.1:${addr.port}`,
    UNAPP_OFFLINE_PLUGINS: "0",
    UNAPP_MEDIA_PROXY_SECRET: "phase18-test-secret-key-1234567890",
  };

  try {
    const enriched = await enrichAndSignPAppImages(
      [
        {
          id: "sub-1",
          title: "Parent University SubVenue",
          name: "Parent University SubVenue",
          category: "Dining",
          summary: "Group tables near the lake.",
          highlights: "Group tables near the lake.",
        },
        {
          id: "exact-1",
          title: "Lakeside Pavilion",
          name: "Lakeside Pavilion",
          category: "Landmark",
          summary: "Historic waterside terrace.",
          highlights: "Historic waterside terrace.",
        },
      ],
      { lang: "en", env },
    );

    assert.equal(
      enriched[0].imageUrl,
      undefined,
      "Generic parent institution emblem must NOT be attached to a specific sub-venue",
    );
    assert.ok(
      enriched[1].imageUrl?.startsWith("/api/media/image?u="),
      "Exact entity photo with acceptable dimensions should be signed",
    );

    // signResearchMediaUrls must not fabricate hero coverImageUrl when hero had none
    const signed = signResearchMediaUrls(
      {
        version: 1,
        query: "test",
        queriedAt: new Date().toISOString(),
        recommendations: enriched,
        guides: [],
        sources: [],
        composition: {
          moodPalette: "forest-sage",
          layoutTopology: "bento-mosaic",
          blocks: [
            { type: "hero-spotlight", id: "h1", insight: "Concise answer" },
            { type: "visual-card-catalog", id: "c1", variant: "grid" },
          ],
        },
      },
      env,
    );
    const hero = signed.composition?.blocks[0];
    assert.ok(hero && hero.type === "hero-spotlight");
    assert.equal(hero.coverImageUrl, undefined);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    clearMediaProxyCache();
  }
});

test("R65 + R66 + R67: Zero placeholder covers in share export, shared multi-item guide image dedupe, 3-block cap & no set_filter", () => {
  // 1. Prompt & schema rules enforce Answer-First 1-3 blocks and optional images
  assert.ok(PAPP_CURATE_RULES.includes("max 3 total"));
  assert.ok(PAPP_CURATE_RULES.includes("NEVER AUTO-FILTER INITIAL ANSWERS"));
  assert.ok(STATIC_STREAM_PREFIX.includes("max 3 total"));
  assert.ok(STATIC_STREAM_PREFIX.includes("Real images are strictly optional"));

  // 2. set_filter is removed from SUPPORTED_PAPP_ACTIONS & parsePAppActions
  assert.equal((SUPPORTED_PAPP_ACTIONS as readonly string[]).includes("set_filter"), false);
  const parsedActions = parsePAppActions([
    { type: "set_filter", category: "Dining", environment: "indoor" },
    { type: "open_detail", itemId: "item-1" },
  ]);
  assert.equal(parsedActions.length, 1);
  assert.equal(parsedActions[0].type, "open_detail");

  // 3. Shared generic article image across multiple curated items is omitted; blocks capped at 3
  const curated = parseLlmCurationOutput(
    {
      headline: "Four Group Spots",
      takeaway: "All four options accommodate 8 guests comfortably.",
      suggestedViewMode: "map",
      suggestedSortBy: "recommended",
      composition: {
        moodPalette: "warm-amber",
        layoutTopology: "split-explorer",
        blocks: [
          { type: "hero-spotlight", id: "h1", title: null, insight: "Direct answer.", chips: [], visualMotif: null },
          { type: "visual-card-catalog", id: "c1", title: null, variant: "grid", itemIds: [] },
          { type: "spatial-map", id: "m1", title: "Overview Map", itemIds: [], defaultZoom: null },
        ],
      },
      items: [
        {
          id: "spot-1",
          title: "East Hall",
          placeQuery: "East Hall",
          addressHint: "East Zone",
          category: "Hall",
          environment: "indoor",
          visualMotif: "dining",
          summary: "Large round tables on floor 2.",
          tags: ["Round Table"],
          contextFit: "8 guests",
          highlights: ["Quiet corner available"],
          bestTime: "17:30",
          tips: "Arrive early.",
          scoreMetrics: [],
          sourceIndices: [0],
        },
        {
          id: "spot-2",
          title: "West Bistro",
          placeQuery: "West Bistro",
          addressHint: "West Zone",
          category: "Bistro",
          environment: "indoor",
          visualMotif: "dining",
          summary: "Private booths for group dining.",
          tags: ["Booths"],
          contextFit: "8 guests",
          highlights: ["Group set menu"],
          bestTime: "18:00",
          tips: "Reserve ahead.",
          scoreMetrics: [],
          sourceIndices: [0],
        },
      ],
      paQuestions: [],
      paNote: null,
    },
    [
      {
        title: "Roundup guide",
        url: "https://example.org/roundup",
        source: "web",
        snippet: "Roundup of spots",
        imageUrl: "https://images.example.org/roundup-banner-800x500.jpg",
      },
    ],
    "en",
  );
  assert.ok(curated);
  assert.equal(curated.composition.blocks.length, 3);
  assert.equal(curated.recommendations[0].imageUrl, undefined);
  assert.equal(curated.recommendations[1].imageUrl, undefined);

  // 4. Default interaction state has no auto-filtering
  const defaultState = defaultPAppInteractionState();
  assert.equal("activeCategoryFilter" in defaultState, false);
  assert.equal("activeEnvFilter" in defaultState, false);

  // 5. Offline HTML share export has ZERO placeholder SVG motif banners
  const ws = blankWorkspace();
  const research: CrossAppPrefetchedData = {
    version: 1,
    query: "group spots",
    queriedAt: new Date().toISOString(),
    headline: "Four Group Spots",
    recommendations: curated.recommendations,
    guides: [],
    sources: [],
    composition: curated.composition,
  };
  const task: Task = {
    id: "t-share-18",
    kind: "mini",
    title: "Four Group Spots",
    source: "Curated",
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
  const html = generateShareSnapshotHtml(task, { language: "en" });
  assert.equal(html.includes("data-offline-motif"), false);
  assert.equal(html.includes("motifBanner"), false);
  assert.ok(html.includes("East Hall"));
  assert.ok(html.includes("West Bistro"));
  void ws;
});

test("R64: Per-PApp job scoping isolates Welcome & idle PApps, supports concurrent builds, and prevents background focus hijack", () => {
  const shellAId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const shellBId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const finalAId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const finalBId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  const jobA: Job = {
    id: "11111111-1111-4111-8111-111111111111",
    source: "",
    shellTaskId: shellAId,
    text: "Build PApp A",
    mode: "codex",
  };
  const jobAFollowUp: Job = {
    id: "22222222-2222-4222-8222-222222222222",
    source: shellAId,
    text: "Refine PApp A",
    mode: "codex",
  };
  const jobB: Job = {
    id: "33333333-3333-4333-8333-333333333333",
    source: "",
    shellTaskId: shellBId,
    text: "Build PApp B",
    mode: "codex",
  };

  assert.equal(jobTargetTaskId(jobA), shellAId);
  assert.equal(isJobForTask(jobA, shellAId), true);
  assert.equal(isJobForTask(jobA, shellBId), false);
  // Welcome screen ("") must NEVER match any background job
  assert.equal(isJobForTask(jobA, ""), false);

  const activeSet = new Set([jobA.id]);
  const allJobs = [jobA, jobAFollowUp, jobB];

  // Welcome screen sees ZERO running job and ZERO queued jobs
  const welcomeScope = selectScopedComposerState(allJobs, activeSet, "");
  assert.equal(welcomeScope.runningJob, undefined);
  assert.deepEqual(welcomeScope.queuedJobs, []);
  assert.equal(welcomeScope.isBusy, false);

  // Idle PApp C sees ZERO running job and ZERO queued jobs
  const idleScope = selectScopedComposerState(allJobs, activeSet, "papp-c");
  assert.equal(idleScope.runningJob, undefined);
  assert.deepEqual(idleScope.queuedJobs, []);
  assert.equal(idleScope.isBusy, false);

  // PApp A sees its own running job AND its own queued follow-up (not PApp B!)
  const scopeA = selectScopedComposerState(allJobs, activeSet, shellAId);
  assert.equal(scopeA.runningJob?.id, jobA.id);
  assert.deepEqual(
    scopeA.queuedJobs.map((j) => j.id),
    [jobAFollowUp.id],
  );
  assert.equal(scopeA.isBusy, true);

  // Scheduler allows PApp B to run CONCURRENTLY with PApp A, while holding jobAFollowUp behind jobA
  const nextRunnable = selectNextRunnableJobs(allJobs, activeSet, {
    ready: true,
    paused: false,
    hasReview: false,
    resolvingReview: false,
  });
  assert.deepEqual(
    nextRunnable.map((j) => j.id),
    [jobB.id],
  );

  // Background commit zero focus hijack:
  // User started PApp A, then clicked "+ 新建轻应用" (active = "") and typed draft text in goal
  const live = blankWorkspace();
  createOptimisticBuildingPApp(live, { id: shellAId, prompt: "Build PApp A", now: 1000 });
  const baseA = forRun(live, jobA);

  // User navigates back to Welcome screen and starts typing a new prompt
  live.active = "";
  live.goal = "Unsent draft for PApp B";

  // Meanwhile PApp A completes in the background
  const resultA = structuredClone(baseA);
  resultA.tasks.push({
    id: finalAId,
    kind: "decision",
    title: "PApp A Done",
    input: "",
    note: "",
    question: "Build PApp A",
    plan: {
      answer: "Completed answer A",
      basis: "solo",
      evidence: "",
      reason: "",
      skills: [],
    },
  } as unknown as Task);
  resultA.active = finalAId;
  resultA.question = "Background question should not overwrite Welcome";

  const committedA = commitRun(live, baseA, resultA, jobA);
  // Focus MUST remain on Welcome screen ("") with user's unsent draft untouched!
  assert.equal(committedA.active, "");
  assert.equal(committedA.goal, "Unsent draft for PApp B");
  assert.equal(committedA.question, "");
  const hydratedA = committedA.tasks.find((t) => t.id === finalAId);
  assert.ok(hydratedA, "PApp A should be silently hydrated in background");
  assert.equal(hydratedA.building, undefined);

  // Concurrent PApp B started while PApp A was still a shell, then finishes AFTER PApp A
  const liveWithBoth = blankWorkspace();
  createOptimisticBuildingPApp(liveWithBoth, { id: shellAId, prompt: "Build PApp A", now: 1000 });
  const baseA2 = forRun(liveWithBoth, jobA);
  createOptimisticBuildingPApp(liveWithBoth, { id: shellBId, prompt: "Build PApp B", now: 2000 });
  const baseB2 = forRun(liveWithBoth, jobB);
  assert.equal(liveWithBoth.active, shellBId);

  const resA2 = structuredClone(baseA2);
  resA2.tasks.push({ ...resultA.tasks[0], id: finalAId });
  resA2.active = finalAId;
  const afterA = commitRun(liveWithBoth, baseA2, resA2, jobA);
  // While user is watching PApp B build, PApp A finishing must NOT hijack focus from shellBId
  assert.equal(afterA.active, shellBId);
  assert.ok(afterA.tasks.some((t) => t.id === finalAId));
  assert.ok(afterA.tasks.some((t) => t.id === shellBId));

  const resB2 = structuredClone(baseB2);
  resB2.tasks.push({ ...resultA.tasks[0], id: finalBId, title: "PApp B Done" });
  resB2.active = finalBId;
  const afterBoth = commitRun(afterA, baseB2, resB2, jobB);
  // Since user WAS watching shellBId, PApp B finishing focuses finalBId while keeping finalAId intact
  assert.equal(afterBoth.active, finalBId);
  assert.ok(afterBoth.tasks.some((t) => t.id === finalAId));
  assert.ok(afterBoth.tasks.some((t) => t.id === finalBId));
  assert.equal(afterBoth.tasks.some((t) => Boolean(t.building)), false);
});
