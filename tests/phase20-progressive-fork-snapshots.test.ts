import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getCheckpointSnapshotName,
  getCheckpointSnapshotSource,
  getTaskCheckpoints,
  getTaskSnapshots,
  materializeCheckpointTask,
  recordTaskCheckpoint,
  saveTaskSnapshot,
} from "../src/checkpoints.ts";
import { chooseLanguage } from "../src/i18n.ts";
import {
  active,
  blankWorkspace,
  createList,
  type Task,
  type Workspace,
} from "../src/model.ts";
import {
  DEFAULT_POWER_FEATURE_PREFS,
  ENABLE_FORK_KEY,
  ENABLE_SNAPSHOTS_KEY,
  filterActionsByPowerPrefs,
  getCommandPaletteSearchPlaceholder,
  getHistoryEntryLabel,
  readEnableFork,
  readEnableSnapshots,
  readPowerFeaturePrefs,
  writeEnableFork,
  writeEnableSnapshots,
} from "../src/powerPrefs.ts";
import { commitRun, type Job } from "../src/queue.ts";
import { compile, install, type Mini, type Spec } from "../src/studio.ts";
import { buildTimelineRailNodes } from "../src/timelineRailData.ts";

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function makeMiniSpec(title: string, fieldId: string, fieldLabel: string): Spec {
  return {
    title,
    layout: "cards",
    fields: [
      { id: fieldId, label: fieldLabel, type: "text", required: true, options: [] },
      {
        id: `${fieldId}_tier`,
        label: "Tier",
        type: "choice",
        required: true,
        options: ["Top", "Alt"],
      },
    ],
    month: null,
    filters: [`${fieldId}_tier`],
    metrics: [
      {
        id: `${fieldId}_count`,
        label: "Count",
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

function buildMiniWorkspace(title: string, fieldId: string, rowValue: string): Workspace {
  const ws = blankWorkspace();
  const spec = makeMiniSpec(title, fieldId, "Name");
  install(ws, spec, "Codex");
  const mini = active(ws) as Mini & Task;
  assert.ok(mini);
  mini.rows = [{ id: "row-1", values: { [fieldId]: rowValue, [`${fieldId}_tier`]: "Top" } }];
  mini.turns = [
    {
      id: "turn-1",
      user: `Build ${title}`,
      answer: `Created ${title}`,
      at: 1_700_000_001_000,
      author: "Personal",
    },
  ];
  recordTaskCheckpoint(mini, {
    summary: `Build ${title}`,
    force: true,
    now: 1_700_000_001_500,
  });
  return ws;
}

test("R71: enableSnapshots and enableFork default to false and persist cleanly", () => {
  assert.deepEqual(DEFAULT_POWER_FEATURE_PREFS, {
    enableSnapshots: false,
    enableFork: false,
  });

  const mem = new MemoryStorage();
  assert.equal(readEnableSnapshots(mem), false);
  assert.equal(readEnableFork(mem), false);
  assert.deepEqual(readPowerFeaturePrefs(mem), {
    enableSnapshots: false,
    enableFork: false,
  });

  // Enable snapshots only
  writeEnableSnapshots(true, mem);
  assert.equal(mem.getItem(ENABLE_SNAPSHOTS_KEY), "1");
  assert.equal(readEnableSnapshots(mem), true);
  assert.equal(readEnableFork(mem), false);

  // Enable fork too
  writeEnableFork(true, mem);
  assert.equal(mem.getItem(ENABLE_FORK_KEY), "1");
  assert.deepEqual(readPowerFeaturePrefs(mem), {
    enableSnapshots: true,
    enableFork: true,
  });

  // Disable both -> removes persisted keys cleanly
  writeEnableSnapshots(false, mem);
  writeEnableFork(false, mem);
  assert.equal(mem.getItem(ENABLE_SNAPSHOTS_KEY), null);
  assert.equal(mem.getItem(ENABLE_FORK_KEY), null);
  assert.deepEqual(readPowerFeaturePrefs(mem), {
    enableSnapshots: false,
    enableFork: false,
  });

  // Graceful fallback when storage throws
  const broken = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("denied");
    },
    removeItem() {
      throw new Error("denied");
    },
  };
  assert.equal(readEnableSnapshots(broken), false);
  assert.equal(readEnableFork(broken), false);
  assert.doesNotThrow(() => writeEnableSnapshots(true, broken));
  assert.doesNotThrow(() => writeEnableFork(true, broken));
});

test("R71: Command Palette filtering, search placeholder, and history entry label adapt to enableSnapshots & enableFork", () => {
  const sampleActions = [
    { id: "new", label: "New PApp", run: () => {} },
    { id: "bookmarks", label: "Session history", run: () => {} },
    { id: "fork", label: "Fork PApp", run: () => {} },
    { id: "forkSplit", label: "Fork PApp in split view", run: () => {} },
    { id: "bookmark:task1:cp1", label: "Initial · Task 1", group: "Snapshots", run: () => {} },
    { id: "settings", label: "Settings", run: () => {} },
  ];

  // Default OFF/OFF: hides fork, forkSplit, and snapshot jump items; keeps Session history
  const offIds = filterActionsByPowerPrefs(sampleActions, {
    enableSnapshots: false,
    enableFork: false,
  }).map((a) => a.id);
  assert.deepEqual(offIds, ["new", "bookmarks", "settings"]);

  // Snapshots ON, Fork OFF: reveals snapshot jump items, keeps fork hidden
  const snapOnlyIds = filterActionsByPowerPrefs(sampleActions, {
    enableSnapshots: true,
    enableFork: false,
  }).map((a) => a.id);
  assert.deepEqual(snapOnlyIds, ["new", "bookmarks", "bookmark:task1:cp1", "settings"]);

  // Fork ON, Snapshots OFF: reveals fork actions, keeps snapshot items hidden
  const forkOnlyIds = filterActionsByPowerPrefs(sampleActions, {
    enableSnapshots: false,
    enableFork: true,
  }).map((a) => a.id);
  assert.deepEqual(forkOnlyIds, ["new", "bookmarks", "fork", "forkSplit", "settings"]);

  // Both ON: everything exposed
  const allIds = filterActionsByPowerPrefs(sampleActions, {
    enableSnapshots: true,
    enableFork: true,
  }).map((a) => a.id);
  assert.deepEqual(allIds, sampleActions.map((a) => a.id));

  // Bilingual placeholder and history labels
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const langStore = new MemoryStorage();
  (globalThis as { localStorage?: unknown }).localStorage = langStore;
  try {
    chooseLanguage("zh");
    assert.equal(getHistoryEntryLabel(false), "历史会话");
    assert.equal(getHistoryEntryLabel(true), "快照与历史");
    assert.equal(getCommandPaletteSearchPlaceholder(false), "搜索命令和轻应用");
    assert.equal(getCommandPaletteSearchPlaceholder(true), "搜索命令、轻应用和快照");

    chooseLanguage("en");
    assert.equal(getHistoryEntryLabel(false), "Session history");
    assert.equal(getHistoryEntryLabel(true), "Snapshots & history");
    assert.equal(getCommandPaletteSearchPlaceholder(false), "Search commands and PApps");
    assert.equal(
      getCommandPaletteSearchPlaceholder(true),
      "Search commands, PApps, and snapshots",
    );
  } finally {
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }
});

test("R71: buildTimelineRailNodes keeps per-turn preview checkpoints while hiding snapshot styling when includeSnapshots is false", () => {
  const ws = blankWorkspace();
  const task: Task = createList(ws, "Travel Plan", ["Book flight"]);
  task.turns = [
    {
      id: "t1",
      user: "List initial travel tasks",
      answer: "Added Book flight",
      at: 1_700_000_001_000,
      author: "Personal",
    },
  ];
  const cp1 = recordTaskCheckpoint(task, {
    summary: "Turn 1",
    snapshotName: "Initial Stage",
    snapshotSource: "pa",
    now: 1_700_000_001_500,
  });

  task.turns.push({
    id: "t2",
    user: "Add hotel booking",
    answer: "Added hotel booking",
    at: 1_700_000_002_000,
    author: "Personal",
  });
  const cp2 = recordTaskCheckpoint(task, {
    summary: "Turn 2",
    force: true,
    now: 1_700_000_002_500,
  });
  saveTaskSnapshot(task, "User Milestone", {
    checkpointId: cp2.id,
    source: "user",
    now: 1_700_000_002_600,
  });

  // Orphan snapshot outside turns
  const orphan = recordTaskCheckpoint(task, {
    summary: "Orphan",
    snapshotName: "Archived Milestone",
    snapshotSource: "user",
    force: true,
    now: 1_700_000_000_500,
  });
  orphan.turnCount = 0;

  // Snapshots OFF: 2 clean uniform turn ticks, BOTH have checkpoints for lossless preview, ZERO snapshot metadata, ZERO orphans
  const hiddenNodes = buildTimelineRailNodes(task, { includeSnapshots: false });
  assert.equal(hiddenNodes.length, 2);
  assert.equal(hiddenNodes[0].turnNumber, 1);
  assert.equal(hiddenNodes[0].checkpoint?.id, cp1.id);
  assert.equal(hiddenNodes[0].snapshot, undefined);
  assert.equal(hiddenNodes[0].snapshotName, undefined);
  assert.equal(hiddenNodes[0].snapshotSource, undefined);
  assert.equal(hiddenNodes[1].turnNumber, 2);
  assert.equal(hiddenNodes[1].checkpoint?.id, cp2.id);
  assert.equal(hiddenNodes[1].snapshot, undefined);

  // Snapshots ON: restores full named snapshot metadata & orphan
  const enabledNodes = buildTimelineRailNodes(task, { includeSnapshots: true });
  assert.equal(enabledNodes.length, 3);
  const turn1Enabled = enabledNodes.find((n) => n.turnNumber === 1);
  const turn2Enabled = enabledNodes.find((n) => n.turnNumber === 2);
  assert.equal(turn1Enabled?.snapshotName, "Initial Stage");
  assert.equal(turn1Enabled?.snapshotSource, "pa");
  assert.equal(turn2Enabled?.snapshotName, "User Milestone");
  assert.equal(turn2Enabled?.snapshotSource, "user");
});

test("R71: commitRun suppresses PA auto-snapshots on morph when enableSnapshots is false while preserving lossless historical preview checkpoints", () => {
  const base = buildMiniWorkspace("Discovery Picks", "place", "West Lake Museum");
  const live = structuredClone(base);
  const targetId = live.active;

  // Simulate user editing a row in Turn 1 before sending the morph prompt
  const liveMini = live.tasks.find((t) => t.id === targetId) as Mini & Task;
  liveMini.rows.push({
    id: "row-2",
    values: { place: "Kerry Center", place_tier: "Top" },
  });

  // Keep base aligned with liveMini content (as forRun does right before running Turn 2)
  const baseForMorph = structuredClone(live);
  const resultForMorph = structuredClone(baseForMorph);
  const morphedTask = resultForMorph.tasks.find((t) => t.id === targetId) as Mini & Task;
  const nextSpec = makeMiniSpec("Half-Day Itinerary", "step", "Step");
  morphedTask.title = nextSpec.title;
  morphedTask.surface = compile(targetId, nextSpec);
  morphedTask.rows = [
    { id: "step-1", values: { step: "10:00 Kerry Center Coffee", step_tier: "Top" } },
  ];

  const morphJob: Job = {
    id: crypto.randomUUID(),
    source: targetId,
    text: "Turn this into a half-day itinerary",
    mode: "codex",
  };

  // 1) Default (enableSnapshots: false): ZERO named PA auto-snapshots, ZERO lastPaAutoSnapshot,
  //    but regular historical checkpoints ARE recorded for BOTH Turn 1 and Turn 2!
  const committedOff = commitRun(live, baseForMorph, resultForMorph, morphJob, {
    mode: "morph",
    proactiveSnapshotTitle: "Discovery Stage",
  });
  const taskOff = committedOff.tasks.find((t) => t.id === targetId) as Mini & Task;
  assert.ok(taskOff);
  assert.equal(taskOff.title, "Half-Day Itinerary");
  assert.equal(getTaskSnapshots(taskOff).length, 0, "PA auto-snapshot must be suppressed when enableSnapshots is false");
  assert.equal(taskOff.lastPaAutoSnapshot, undefined, "Auto-snapshot banner metadata must be omitted");

  const checkpointsOff = getTaskCheckpoints(taskOff);
  assert.ok(checkpointsOff.length >= 2, "Per-turn regular checkpoints must remain recorded for history preview");
  const railNodesOff = buildTimelineRailNodes(taskOff, { includeSnapshots: false });
  assert.equal(railNodesOff.length, 2);
  assert.equal(railNodesOff[0].snapshot, undefined);
  assert.ok(railNodesOff[0].checkpoint, "Turn 1 rail node must expose checkpoint for lossless historical preview");
  const previewTurn1 = materializeCheckpointTask(taskOff, railNodesOff[0].checkpoint!) as Mini & Task;
  assert.equal(previewTurn1.title, "Discovery Picks");
  assert.equal(previewTurn1.rows.length, 2, "Pre-morph user edits must be preserved in Turn 1 historical preview");
  assert.equal(previewTurn1.rows[1].values.place, "Kerry Center");

  // 2) Enabled (enableSnapshots: true): PA proactive auto-snapshot is created cleanly
  const committedOn = commitRun(
    live,
    baseForMorph,
    resultForMorph,
    morphJob,
    {
      mode: "morph",
      proactiveSnapshotTitle: "Discovery Stage",
    },
    { enableSnapshots: true },
  );
  const taskOn = committedOn.tasks.find((t) => t.id === targetId) as Mini & Task;
  const paSnaps = getTaskSnapshots(taskOn);
  assert.equal(paSnaps.length, 1);
  assert.equal(getCheckpointSnapshotName(paSnaps[0]), "Discovery Stage");
  assert.equal(getCheckpointSnapshotSource(paSnaps[0]), "pa");
  assert.equal(taskOn.lastPaAutoSnapshot?.checkpointId, paSnaps[0].id);
});
