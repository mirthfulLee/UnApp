import assert from "node:assert/strict";
import { test } from "node:test";
import { blankWorkspace, createList, type Task } from "../src/model.ts";
import {
  recordTaskCheckpoint,
  saveTaskSnapshot,
} from "../src/checkpoints.ts";
import { buildTimelineRailNodes } from "../src/timelineRailData.ts";

test("buildTimelineRailNodes correlates ordinary turns, user snapshots, and PA auto-snapshots cleanly", () => {
  const ws = blankWorkspace();
  const list: Task = createList(ws, "Trip Packing", ["Passport"]);

  // Turn 1: ordinary turn + PA auto-snapshot
  list.turns = [
    {
      id: "t1",
      user: "Create trip packing list",
      answer: "Created Trip Packing with Passport",
      at: 1_700_000_001_000,
      author: "Personal",
    },
  ];
  recordTaskCheckpoint(list, {
    summary: "Initial list",
    snapshotName: "Initial Picks",
    snapshotSource: "pa",
    snapshotNote: "Auto-saved before morph",
    now: 1_700_000_001_500,
  });

  // Turn 2: ordinary turn with unnamed checkpoint
  list.turns.push({
    id: "t2",
    user: "Add charger and umbrella",
    answer: "Added 2 items",
    at: 1_700_000_002_000,
    author: "Personal",
  });
  recordTaskCheckpoint(list, {
    summary: "Added charger",
    force: true,
    now: 1_700_000_002_500,
  });

  // Turn 3: user-named snapshot
  list.turns.push({
    id: "t3",
    user: "Finalize budget items",
    answer: "Marked key items",
    at: 1_700_000_003_000,
    author: "Personal",
  });
  saveTaskSnapshot(list, "Final Checklist", {
    source: "user",
    now: 1_700_000_003_500,
  });

  const nodes = buildTimelineRailNodes(list);
  assert.equal(nodes.length, 3);

  assert.equal(nodes[0].turnNumber, 1);
  assert.equal(nodes[0].prompt, "Create trip packing list");
  assert.equal(nodes[0].snapshotName, "Initial Picks");
  assert.equal(nodes[0].snapshotSource, "pa");
  assert.equal(nodes[0].isLatest, false);

  assert.equal(nodes[1].turnNumber, 2);
  assert.equal(nodes[1].prompt, "Add charger and umbrella");
  assert.equal(nodes[1].snapshot, undefined);
  assert.ok(nodes[1].checkpoint);
  assert.equal(nodes[1].isLatest, false);

  assert.equal(nodes[2].turnNumber, 3);
  assert.equal(nodes[2].prompt, "Finalize budget items");
  assert.equal(nodes[2].snapshotName, "Final Checklist");
  assert.equal(nodes[2].snapshotSource, "user");
  assert.equal(nodes[2].isLatest, true);
});

test("buildTimelineRailNodes supports checkpoint-only tasks without recorded turns", () => {
  const ws = blankWorkspace();
  const list = createList(ws, "Seeded List", ["One"]);
  saveTaskSnapshot(list, "Baseline", { source: "user", now: 1_700_000_010_000 });

  const nodes = buildTimelineRailNodes(list);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].prompt, "Baseline");
  assert.equal(nodes[0].snapshotName, "Baseline");
  assert.equal(nodes[0].snapshotSource, "user");
  assert.equal(nodes[0].isLatest, true);
});
