import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  active,
  blankWorkspace,
  createList,
  openTask,
  type Task,
  type TaskCheckpoint,
} from "../src/model.ts";
import {
  MAX_AUTO_CHECKPOINTS,
  getCheckpointSnapshotAt,
  getCheckpointSnapshotName,
  getCheckpointSnapshotSource,
  getTaskCheckpoints,
  getTaskSnapshots,
  materializeCheckpointTask,
  recordTaskCheckpoint,
  removeTaskSnapshot,
  renameTaskSnapshot,
  saveTaskSnapshot,
} from "../src/checkpoints.ts";
import {
  autoSnapshotBeforeMorph,
  classifyMultiTurnEvolution,
  computeSpecReplacementRatio,
  detectStructuralMorph,
  projectMorphedRowsFromResearch,
} from "../src/pappEvolution.ts";
import {
  appendBuildingStageEntry,
  createOptimisticBuildingPApp,
  deriveProvisionalPAppTitle,
} from "../src/optimisticPApp.ts";
import { hydrateMiniWithResearch } from "../src/crossAppHydrate.ts";
import { preview } from "../src/intents.ts";
import { commitRun, forRun, type Job } from "../src/queue.ts";
import { buildActiveSurfaceContext } from "../src/surfaceContext.ts";
import { install, tree, type Mini, type Spec } from "../src/studio.ts";
import { compileArchetype, makeArchetypeSelection } from "../src/ui/archetypes.ts";
import { SseLineParser, applyStreamEvent, createStreamSession } from "../src/ui/stream.ts";
import type { CrossAppPrefetchedData } from "../src/crossAppResearchTypes.ts";
import type { Command } from "../src/protocol.ts";
import { openHome } from "../src/workspace.ts";
import {
  STATIC_STREAM_PREFIX,
  buildPrefixStablePrompt,
} from "../bridge/promptOptimizer.ts";
import { buildIntentSchemaJson, buildPromptForData } from "../bridge/codex.ts";
import {
  privateBridge,
  shouldActuateActivePApp,
  startSseProgressHeartbeat,
} from "../bridge/preview.ts";
import { buildCrossAppRecommendationSpec } from "../bridge/crossAppResearch.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";

function makeSampleResearch(): CrossAppPrefetchedData {
  return {
    version: 1,
    query: "杭州浙大玉泉校区明天天气与圣诞活动推荐",
    queriedAt: "2026-12-26T10:00:00.000Z",
    headline: "圣诞周边去处海选",
    curatedByLlm: true,
    targetDateLabelZh: "明天",
    targetDateLabelEn: "Tomorrow",
    anchor: {
      label: "浙大玉泉校区",
      displayName: "杭州 · 浙江大学玉泉校区",
      lat: 30.2661,
      lng: 120.1181,
      city: "杭州",
    },
    weather: {
      city: "杭州",
      lat: 30.2661,
      lng: 120.1181,
      source: "open-meteo",
      unit: "C",
      current: { temperature: 6, weatherCode: 0, condition: "Clear", conditionZh: "晴", conditionEn: "Clear", windSpeed: 8 },
      today: { date: "2026-12-26", weatherCode: 0, tempMin: 2, tempMax: 10, condition: "Clear", conditionZh: "晴", conditionEn: "Clear" },
      tomorrow: { date: "2026-12-27", weatherCode: 0, tempMin: 1, tempMax: 9, condition: "Clear", conditionZh: "晴冷", conditionEn: "Crisp & Clear" },
      daily: [],
    },
    recommendations: [
      {
        id: "kerry-center",
        title: "杭州嘉里中心圣诞小镇",
        name: "杭州嘉里中心圣诞小镇",
        category: "圣诞市集",
        environment: "indoor",
        indoorOutdoor: "indoor",
        summary: "中庭欧式圣诞小镇与定时飘雪互动，室内温暖好出片。",
        highlights: "中庭欧式圣诞小镇与定时飘雪互动，室内温暖好出片。",
        tips: "傍晚亮灯后拍照最佳，餐饮建议提前取号。",
        lat: 30.2626,
        lng: 120.1636,
        distanceKm: 4.4,
        proximityLabelZh: "距浙大玉泉校区 4.4 km · 东 · 打车约 13 分钟",
        proximityLabelEn: "4.4 km E of ZJU Yuquan · ~13 min drive",
      },
      {
        id: "tianmuli",
        title: "天目里冬日市集",
        name: "天目里冬日市集",
        category: "艺术街区",
        environment: "mixed",
        indoorOutdoor: "mixed",
        summary: "离玉泉最近的艺术街区市集，热红酒与手作摊位氛围感十足。",
        highlights: "离玉泉最近的艺术街区市集，热红酒与手作摊位氛围感十足。",
        lat: 30.2672,
        lng: 120.0956,
        distanceKm: 2.2,
        proximityLabelZh: "距浙大玉泉校区 2.2 km · 西 · 骑行约 10 分钟",
        proximityLabelEn: "2.2 km W of ZJU Yuquan · ~10 min bike",
      },
    ],
    guides: [],
    sources: [],
    interactionState: {
      activeCategoryFilter: "",
      activeEnvFilter: "all",
      sortBy: "recommended",
      viewMode: "cards",
      shortlistedIds: ["kerry-center", "tianmuli"],
      activeDetailItemId: "kerry-center",
      activeRoute: null,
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

test("Lossless Bookmark -> Snapshot migration & snapshotSource (user | pa) persistence across SQLite", () => {
  const s = blankWorkspace();
  const list = createList(s, "Holiday Plan", ["Pack coat"]) as ReturnType<typeof createList> & Task;

  // Inject a legacy checkpoint saved BEFORE the Snapshot rename (only bookmarkName/bookmarkedAt)
  const legacyCp: TaskCheckpoint = {
    id: "legacy-bm-1",
    createdAt: 1000,
    turnCount: 1,
    summary: "Legacy step",
    bookmarkName: "Old Bookmark Title",
    bookmarkedAt: 1500,
    snapshot: structuredClone(list) as unknown as Record<string, unknown>,
  };
  list.checkpoints = [legacyCp];

  // Legacy bookmark is read losslessly as a named user snapshot
  const snaps = getTaskSnapshots(list);
  assert.equal(snaps.length, 1);
  assert.equal(getCheckpointSnapshotName(snaps[0]), "Old Bookmark Title");
  assert.equal(getCheckpointSnapshotAt(snaps[0]), 1500);
  assert.equal(getCheckpointSnapshotSource(snaps[0]), "user");

  // Save a PA auto-snapshot and a new user snapshot
  list.items.push({ id: "i2", label: "Book dinner", done: false, important: true });
  const paSnap = saveTaskSnapshot(list, "海选阶段快照", {
    source: "pa",
    note: "形态跃迁前由 PA 自动保存",
    now: 2000,
  });
  assert.ok(paSnap);
  assert.equal(paSnap.snapshotSource, "pa");
  assert.equal(paSnap.snapshotName, "海选阶段快照");
  assert.equal(paSnap.bookmarkName, "海选阶段快照");
  assert.equal(paSnap.snapshotNote, "形态跃迁前由 PA 自动保存");

  // Roll past MAX_AUTO_CHECKPOINTS (12) — both legacy & PA named snapshots must survive
  for (let i = 0; i < 16; i += 1) {
    list.items.push({ id: `auto-${i}`, label: `Step ${i}`, done: false, important: false });
    recordTaskCheckpoint(list, { summary: `Auto ${i}`, force: true, now: 3000 + i * 10 });
  }
  const survivingNamed = getTaskSnapshots(list);
  assert.equal(survivingNamed.length, 2);
  assert.deepEqual(
    survivingNamed.map((c) => getCheckpointSnapshotName(c)),
    ["Old Bookmark Title", "海选阶段快照"],
  );
  const unnamed = getTaskCheckpoints(list).filter((c) => !getCheckpointSnapshotName(c));
  assert.equal(unnamed.length, MAX_AUTO_CHECKPOINTS);

  // Roundtrip through isolated temp SQLite WorkspaceDb
  const tempDir = mkdtempSync(join(tmpdir(), "unapp-8a-snap-db-"));
  const dbPath = join(tempDir, "workspace.sqlite");
  try {
    const db = new WorkspaceDatabase(dbPath);
    const writeRes = db.writeState({
      scopeId: "test-scope",
      paId: "pa-main",
      workspace: s,
      activate: true,
    });
    assert.equal(writeRes.ok, true);
    const loaded = db.readState({ scopeId: "test-scope", paId: "pa-main" });
    db.close();

    const loadedTask = (loaded.workspace as typeof s).tasks[0];
    const loadedSnaps = getTaskSnapshots(loadedTask);
    assert.equal(loadedSnaps.length, 2);
    assert.equal(getCheckpointSnapshotName(loadedSnaps[0]), "Old Bookmark Title");
    assert.equal(getCheckpointSnapshotSource(loadedSnaps[0]), "user");
    assert.equal(getCheckpointSnapshotName(loadedSnaps[1]), "海选阶段快照");
    assert.equal(getCheckpointSnapshotSource(loadedSnaps[1]), "pa");
    assert.equal(loadedSnaps[1].snapshotNote, "形态跃迁前由 PA 自动保存");

    // Rename & materialize legacy snapshot losslessly
    assert.equal(renameTaskSnapshot(loadedTask, "legacy-bm-1", "Renamed Snapshot"), true);
    const materialized = materializeCheckpointTask(loadedTask, loadedSnaps[0]);
    assert.equal(materialized.kind, "list");
    assert.equal((materialized as typeof list).items.length, 1);

    // Removing snapshot clears PA metadata too
    loadedTask.lastPaAutoSnapshot = {
      checkpointId: paSnap.id,
      title: "海选阶段快照",
      createdAt: 2000,
    };
    assert.equal(removeTaskSnapshot(loadedTask, paSnap.id), true);
    assert.equal(loadedTask.lastPaAutoSnapshot, undefined);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Dual-mode refine vs morph classification, prompt/schema unlock, and PA proactive auto-snapshot", () => {
  const ws = blankWorkspace();
  const research = makeSampleResearch();
  const initialSpec = buildCrossAppRecommendationSpec(research, "zh");
  install(ws, initialSpec, "Codex");
  const mini = active(ws) as Mini & Task;
  mini.agentId = "codex";
  mini.modelId = "gpt-5.4";
  mini.effort = "high";
  hydrateMiniWithResearch(mini, research, "zh");

  const surfaceContext = buildActiveSurfaceContext(ws, { viewport: "desktop" })!;
  assert.ok(surfaceContext.pappState);

  // 1) Same-phase refine prompts stay in refine mode & allow pappActions actuation
  for (const refinePrompt of [
    "只看室内活动",
    "按距离从近到远排序",
    "切到地图视图",
    "添加字段：成员",
    "filter by indoor only",
  ]) {
    const cls = classifyMultiTurnEvolution(refinePrompt, surfaceContext);
    assert.equal(cls.mode, "refine", `Expected refine for "${refinePrompt}"`);
  }
  assert.equal(
    shouldActuateActivePApp(makeCommand("只看室内活动", { surfaceContext })),
    true,
  );

  // 2) Cross-phase morph prompts break out of CrossAppBriefing / pappActions lock
  const kerryCtaPrompt =
    "围绕「杭州嘉里中心圣诞小镇」帮我继续安排前后衔接的玩法、用餐或交通建议";
  const morphCases: Array<[string, string | undefined]> = [
    [kerryCtaPrompt, "schedule"],
    ["按我选的这两个地方排一个下午到晚上的完整行程，含晚餐推荐", "schedule"],
    ["把这几个候选做成横向对比表格", "explore"],
    ["拆解成执行看板来分工", "board"],
    ["整理成完整出行攻略文档", "doc"],
    ["做成费用预算表估算花销", "budget"],
    ["Turn these picks into a half-day itinerary with dinner", "schedule"],
  ];
  for (const [prompt, expectedArch] of morphCases) {
    const cls = classifyMultiTurnEvolution(prompt, surfaceContext);
    assert.equal(cls.mode, "morph", `Expected morph for "${prompt}"`);
    if (expectedArch) {
      assert.equal(cls.suggestedArchetype, expectedArch);
    }
    assert.equal(
      shouldActuateActivePApp(makeCommand(prompt, { surfaceContext })),
      false,
      `Morph prompt must NOT be trapped in pappActions actuation: "${prompt}"`,
    );
  }

  // 3) Prompt optimizer & Codex schema unlock archetype/design on morph turns while keeping STATIC_STREAM_PREFIX stable
  const morphCmd = makeCommand(kerryCtaPrompt, {
    app: tree(mini).spec,
    surfaceContext,
  });
  const refineCmd = makeCommand("添加字段：成员", {
    app: tree(mini).spec,
    surfaceContext,
  });

  const optMorph = buildPrefixStablePrompt({ mode: "stream", data: morphCmd });
  const optRefine = buildPrefixStablePrompt({ mode: "stream", data: refineCmd });
  assert.equal(optMorph.staticPrefix, STATIC_STREAM_PREFIX);
  assert.equal(optRefine.staticPrefix, STATIC_STREAM_PREFIX);
  assert.ok(optMorph.dynamicSuffix.includes('"evolutionMode":"morph"'));
  assert.ok(optMorph.dynamicSuffix.includes('"suggestedArchetype":"schedule"'));
  assert.ok(optMorph.dynamicSuffix.includes("杭州嘉里中心圣诞小镇"));

  const morphSchema = buildIntentSchemaJson(morphCmd);
  const refineSchema = buildIntentSchemaJson(refineCmd);
  assert.ok(morphSchema.includes('"archetype"'), "Morph turn schema must permit archetype redesign");
  assert.ok(morphSchema.includes('"design"'), "Morph turn schema must permit custom design redesign");
  assert.ok(!refineSchema.includes('"archetype"'), "Refine turn schema stays focused on patch");
  assert.ok(buildPromptForData(morphCmd).includes('"evolutionMode":"morph"'));

  // 4) Execute bold morph (CrossAppBriefing -> schedule itinerary) via preview + commitRun
  const scheduleSelection = makeArchetypeSelection({
    id: "schedule",
    title: "嘉里中心圣诞半日行程",
    params: { preset: "daily" },
  });
  const compiledSchedule = compileArchetype(scheduleSelection, "zh");
  const morphedRows = projectMorphedRowsFromResearch(
    research,
    compiledSchedule.spec,
    "schedule",
    "zh",
    kerryCtaPrompt,
  );
  assert.ok(morphedRows.length >= 3, "Schedule morph must populate rich itinerary slots");
  assert.ok(
    morphedRows.some((r) => JSON.stringify(r.values).includes("杭州嘉里中心圣诞小镇")),
    "Morphed itinerary must carry forward activeDetailItem/shortlisted venue",
  );

  const liveBeforeMorph = structuredClone(ws);
  const baseBeforeMorph = structuredClone(ws);
  const morphedDraft = preview(
    baseBeforeMorph,
    { action: "archetype", archetype: scheduleSelection },
    false,
    "Codex",
    { morphedRows },
  );

  const morphedTaskInDraft = active(morphedDraft.next) as Mini & Task;
  assert.equal(morphedTaskInDraft.id, mini.id, "Bold morph evolves in-place preserving PApp ID");
  assert.equal(morphedTaskInDraft.archetype?.id, "schedule");
  assert.equal(morphedTaskInDraft.research, undefined, "Stale CrossAppBriefing detached after morph");
  assert.equal(morphedTaskInDraft.rows.length, morphedRows.length);

  const morphJob: Job = {
    id: crypto.randomUUID(),
    source: mini.id,
    text: kerryCtaPrompt,
    mode: "codex",
  };
  const committed = commitRun(liveBeforeMorph, baseBeforeMorph, morphedDraft.next, morphJob, {
    mode: "morph",
    proactiveSnapshotTitle: "圣诞周边去处海选",
  });
  const finalTask = committed.tasks.find((t) => t.id === mini.id) as Mini & Task;
  assert.ok(finalTask);
  assert.equal(finalTask.archetype?.id, "schedule");

  // PA proactively saved a permanent named snapshot of the outgoing CrossAppBriefing!
  const paSnapshots = getTaskSnapshots(finalTask);
  assert.equal(paSnapshots.length, 1);
  assert.equal(getCheckpointSnapshotName(paSnapshots[0]), "圣诞周边去处海选");
  assert.equal(getCheckpointSnapshotSource(paSnapshots[0]), "pa");
  assert.equal(finalTask.lastPaAutoSnapshot?.checkpointId, paSnapshots[0].id);
  assert.equal(finalTask.lastPaAutoSnapshot?.title, "圣诞周边去处海选");

  // Verify materialized PA snapshot faithfully restores outgoing CrossAppBriefing + shortlistedIds
  const restoredStage1 = materializeCheckpointTask(finalTask, paSnapshots[0]) as Mini & Task;
  assert.ok(restoredStage1.research, "PA snapshot must preserve full outgoing research payload");
  assert.deepEqual(
    restoredStage1.research.interactionState?.shortlistedIds,
    ["kerry-center", "tianmuli"],
  );

  // 5) Minor refine (adding 1 field via patch) must NOT spam a PA auto-snapshot
  const refineBase = structuredClone(committed);
  const refineLive = structuredClone(committed);
  const refinedDraft = preview(
    refineBase,
    {
      action: "patch",
      ops: [
        {
          op: "addField",
          field: {
            id: "budget_est",
            label: "预估花费",
            type: "money",
            options: [],
          },
        },
      ],
    },
    false,
    "Codex",
  );
  const beforeSpec = tree(finalTask).spec;
  const afterSpec = tree(active(refinedDraft.next) as Mini).spec;
  assert.ok(
    computeSpecReplacementRatio(beforeSpec, afterSpec) < 0.7,
    "Adding 1 field is a minor refine (< 70% structural replacement)",
  );
  assert.equal(
    detectStructuralMorph(finalTask, active(refinedDraft.next)).isMorph,
    false,
  );
  const committedAfterRefine = commitRun(
    refineLive,
    refineBase,
    refinedDraft.next,
    {
      id: crypto.randomUUID(),
      source: mini.id,
      text: "添加字段：预估花费",
      mode: "codex",
    },
  );
  const taskAfterRefine = committedAfterRefine.tasks.find((t) => t.id === mini.id)!;
  assert.equal(
    getTaskSnapshots(taskAfterRefine).length,
    1,
    "Minor refine must NOT create duplicate PA auto-snapshots",
  );

  // 6) Deduplication: calling autoSnapshotBeforeMorph twice on identical outgoing state skips duplicates
  const dupTarget = structuredClone(taskAfterRefine);
  const firstSnap = autoSnapshotBeforeMorph(dupTarget, finalTask, {
    title: "行程初稿",
    lang: "zh",
    now: 5000,
  });
  assert.ok(firstSnap);
  const countAfterFirst = getTaskSnapshots(dupTarget).length;
  // Simulate outgoingTask already having that named snapshot as its latest checkpoint
  const outgoingWithSnap = structuredClone(finalTask);
  outgoingWithSnap.checkpoints = structuredClone(dupTarget.checkpoints);
  const dupTarget2 = structuredClone(taskAfterRefine);
  autoSnapshotBeforeMorph(dupTarget2, outgoingWithSnap, {
    title: "行程初稿",
    lang: "zh",
    now: 5010,
  });
  assert.equal(
    getTaskSnapshots(dupTarget2).length,
    countAfterFirst,
    "Duplicate auto-snapshot on identical latest named state must be skipped",
  );
});

test("0ms initial SSE flush, stage events, and 2.5s progress heartbeat on /api/intent/stream", async () => {
  // 1) Unit test startSseProgressHeartbeat: emits thinking beats, respects suppression & AbortSignal
  const emitted: Array<{ stage: string; label: string; labelZh: string }> = [];
  const ac = new AbortController();
  let lastAt = Date.now() - 1000;
  let suppressed = false;
  const stop = startSseProgressHeartbeat({
    lang: "zh",
    signal: ac.signal,
    intervalMs: 60,
    getLastEventAt: () => lastAt,
    isSuppressed: () => suppressed,
    emit: (upd) => {
      lastAt = Date.now();
      emitted.push(upd);
    },
  });

  await new Promise((r) => setTimeout(r, 150));
  assert.ok(emitted.length >= 1, "Heartbeat must emit progress event during quiet thinking window");
  assert.equal(emitted[0].stage, "thinking");

  // Suppression pauses heartbeats while ops are actively streaming
  suppressed = true;
  const countWhileSuppressed = emitted.length;
  await new Promise((r) => setTimeout(r, 140));
  assert.equal(emitted.length, countWhileSuppressed);

  // Abort cleanly stops timer with zero leaks
  suppressed = false;
  ac.abort();
  stop();
  const countAfterAbort = emitted.length;
  await new Promise((r) => setTimeout(r, 140));
  assert.equal(emitted.length, countAfterAbort);

  // 2) Live HTTP /api/intent/stream on isolated ephemeral port (never touching 4217!)
  const prevDemo = process.env.UNAPP_ENABLE_TEST_DEMO;
  process.env.UNAPP_ENABLE_TEST_DEMO = "1";
  const middlewares: Array<(req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void> = [];
  const hook = privateBridge.configurePreviewServer;
  if (typeof hook === "function") {
    hook.call(
      {} as never,
      {
        config: { root: process.cwd(), build: { outDir: "dist" }, preview: { host: "127.0.0.1", headers: {} } },
        middlewares: { use: (fn: (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void) => middlewares.push(fn) },
      } as never,
    );
  }

  const server = http.createServer((req, res) => {
    const mw = middlewares[0];
    if (!mw) {
      res.writeHead(404);
      res.end();
      return;
    }
    mw(req, res, () => {
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const prevPort = process.env.UNAPP_PORT;
  process.env.UNAPP_PORT = String(port);

  try {
    const runId = crypto.randomUUID();
    const surfaceId = crypto.randomUUID();
    const body = JSON.stringify({
      lang: "zh",
      provider: "demo-stream",
      text: "做一个家庭收支管理工具",
      today: "2026-12-26",
      activePlan: null,
      activeList: null,
      plans: [],
      lists: [],
      stream: { runId, surfaceId, baseRevision: 0, delayMs: 25 },
    });

    const t0 = Date.now();
    const payloadBuf = Buffer.from(body, "utf8");
    const { statusCode, contentType, events, firstProgressMs } = await new Promise<{
      statusCode: number;
      contentType: string;
      events: Array<Record<string, unknown>>;
      firstProgressMs: number;
    }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/api/intent/stream?provider=demo-stream&delayMs=25",
          method: "POST",
          headers: {
            Host: `127.0.0.1:${port}`,
            Origin: `http://127.0.0.1:${port}`,
            "Sec-Fetch-Site": "same-origin",
            "X-Personal-Agent": "1",
            "X-UnApp-Language": "zh",
            "Content-Type": "application/json",
            "Content-Length": String(payloadBuf.byteLength),
            Accept: "text/event-stream",
          },
        },
        (res) => {
          const parser = new SseLineParser();
          const collected: Array<Record<string, unknown>> = [];
          let firstMs = -1;
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            for (const msg of parser.push(chunk)) {
              const ev = JSON.parse(msg.data) as Record<string, unknown>;
              if (ev.type === "progress" && firstMs === -1) {
                firstMs = Date.now() - t0;
              }
              collected.push(ev);
            }
          });
          res.on("end", () => {
            for (const msg of parser.flush()) {
              const ev = JSON.parse(msg.data) as Record<string, unknown>;
              collected.push(ev);
            }
            resolve({
              statusCode: res.statusCode ?? 0,
              contentType: String(res.headers["content-type"] ?? ""),
              events: collected,
              firstProgressMs: firstMs,
            });
          });
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end(payloadBuf);
    });

    assert.equal(statusCode, 200);
    assert.match(contentType, /text\/event-stream/);

    assert.ok(firstProgressMs >= 0 && firstProgressMs < 500, `Initial SSE stage must flush immediately (got ${firstProgressMs}ms)`);
    assert.equal(events[0]?.type, "progress");
    assert.equal(events[0]?.stage, "understand");

    // Feed ALL events into StreamSession and confirm strict monotonic seq & clean commit
    const session = createStreamSession({
      runId,
      surfaceId,
      baseRevision: 0,
      lang: "zh",
      mode: "create",
    });
    for (const ev of events) {
      const applied = applyStreamEvent(session, ev);
      assert.equal(applied.accepted, true, `Event rejected: ${JSON.stringify(ev)} (${applied.reason})`);
    }
    assert.equal(session.status, "committed");
    assert.ok(session.opCount >= 1);
  } finally {
    if (prevDemo === undefined) delete process.env.UNAPP_ENABLE_TEST_DEMO;
    else process.env.UNAPP_ENABLE_TEST_DEMO = prevDemo;
    if (prevPort === undefined) delete process.env.UNAPP_PORT;
    else process.env.UNAPP_PORT = prevPort;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("0ms optimistic PApp lifecycle, live stages, background stream isolation & Welcome cleanup", () => {
  // 1) Provisional title derivation
  assert.equal(deriveProvisionalPAppTitle("帮我做一个杭州圣诞周末去处攻略"), "杭州圣诞周末去处攻略");
  assert.equal(deriveProvisionalPAppTitle("Please build a reading tracker for 2026"), "reading tracker for 2026");

  // 2) 0ms synchronous optimistic shell creation on submit from Welcome
  const ws = blankWorkspace();
  const existingPApp = createList(ws, "Existing Notes", ["Item A"]);
  openHome(ws);
  ws.goal = "杭州周末去处推荐";
  ws.draftAgentId = "codex";
  ws.draftModelId = "gpt-5.4";
  ws.draftEffort = "high";

  const shellId = crypto.randomUUID();
  const shell = createOptimisticBuildingPApp(ws, {
    id: shellId,
    prompt: "杭州周末去处推荐",
    agentId: "codex",
    modelId: "gpt-5.4",
    effort: "high",
    now: 1000,
  });
  assert.equal(ws.active, shellId, "Active PApp switches synchronously at T=0ms");
  assert.equal(ws.goal, "");
  assert.equal(ws.draftAgentId, undefined);
  assert.equal(shell.building?.status, "building");
  assert.equal(shell.agentId, "codex");
  assert.equal(shell.modelId, "gpt-5.4");
  assert.equal(shell.effort, "high");

  // Live stage progression merges thinking heartbeats without duplicate spam
  let stages = shell.building!.stages!;
  stages = appendBuildingStageEntry(stages, "guides", "Searching community guides…", 1200);
  stages = appendBuildingStageEntry(stages, "thinking", "Thinking beat 1", 2500);
  stages = appendBuildingStageEntry(stages, "thinking", "Thinking beat 2", 5000);
  assert.equal(stages.length, 3);
  assert.equal(stages[2].label, "Thinking beat 2");

  // 3) forRun hides the placeholder shell from model context
  const job: Job = {
    id: crypto.randomUUID(),
    source: "",
    shellTaskId: shellId,
    text: "杭州周末去处推荐",
    mode: "codex",
    agentId: "codex",
    modelId: "gpt-5.4",
    effort: "high",
  };
  const baseForModel = forRun(ws, job);
  assert.equal(baseForModel.active, "");
  assert.equal(
    baseForModel.tasks.some((t) => t.id === shellId),
    false,
    "Placeholder shell must never leak into model prompt context",
  );

  // 4) Background stream isolation: user switches to existingPApp while shellId is still building
  const liveSwitched = structuredClone(ws);
  openTask(liveSwitched, existingPApp.id);
  assert.equal(liveSwitched.active, existingPApp.id);

  // Model finishes and builds a real Mini using shellId
  const resultSpec: Spec = {
    title: "杭州周末去处",
    layout: "cards",
    fields: [{ id: "spot", label: "地点", type: "text", required: true, options: [] }],
    month: null,
    filters: [],
    metrics: [{ id: "count", label: "数量", op: "count", field: null, where: null, equals: null, minus: null }],
    chart: null,
    limit: null,
    progress: null,
  };
  const modelResult = preview(
    baseForModel,
    { action: "design", spec: resultSpec },
    true,
    "Codex",
    { surfaceId: shellId },
  ).next;

  const committedInBg = commitRun(liveSwitched, baseForModel, modelResult, job);
  assert.equal(
    committedInBg.active,
    existingPApp.id,
    "Background PApp completion must NOT hijack the user's current active PApp",
  );
  const finishedShell = committedInBg.tasks.find((t) => t.id === shellId) as Mini & Task;
  assert.ok(finishedShell);
  assert.equal(finishedShell.building, undefined, "Building flag cleared on commit");
  assert.equal(finishedShell.title, "杭州周末去处");
  assert.equal(finishedShell.agentId, "codex");

  // 5) Deletion guard: deleting the building shell mid-flight prevents resurrection
  const liveDeleted = structuredClone(ws);
  liveDeleted.tasks = liveDeleted.tasks.filter((t) => t.id !== shellId);
  liveDeleted.active = "";
  const committedAfterDelete = commitRun(liveDeleted, baseForModel, modelResult, job);
  assert.equal(
    committedAfterDelete.tasks.some((t) => t.id === shellId),
    false,
    "Deleted building PApp must never be resurrected on late commit",
  );

  // 6) Verify Welcome screen has zero .homeBack cross-PApp return button & Composer has zero CircleHelp (?) icon
  const appSrc = readFileSync("src/App.tsx", "utf8");
  const composerSrc = readFileSync("src/Composer.tsx", "utf8");
  assert.ok(!appSrc.includes('className="homeBack"'), "Welcome screen must not render redundant homeBack return button");
  assert.ok(!composerSrc.includes("CircleHelp"), "Composer status bar must not render confusing (?) icon");
});
