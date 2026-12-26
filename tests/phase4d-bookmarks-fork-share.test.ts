import test from "node:test";
import assert from "node:assert/strict";
import { active, blankWorkspace, createList, type List, type Task } from "../src/model.ts";
import { install, tree, type Mini, type Spec } from "../src/studio.ts";
import { commitRun, type Job } from "../src/queue.ts";
import {
  MAX_AUTO_CHECKPOINTS,
  bookmarkTaskState,
  getTaskBookmarks,
  getTaskCheckpoints,
  materializeCheckpointTask,
  recordTaskCheckpoint,
  removeTaskBookmark,
  renameTaskBookmark,
} from "../src/checkpoints.ts";
import { forkTaskFromWorkspace } from "../src/checkpointsFork.ts";
import {
  buildShareFileName,
  buildShareSnapshotPayload,
  generateShareSnapshotHtml,
} from "../src/shareSnapshot.ts";

function makeSampleSpec(title = "Budget Tracker"): Spec {
  return {
    title,
    layout: "cards",
    fields: [
      { id: "item", label: "Item", type: "text", required: true, options: [] },
      {
        id: "category",
        label: "Category",
        type: "choice",
        required: true,
        options: ["Tech", "Office"],
      },
      { id: "amount", label: "Amount", type: "money", required: true, options: [] },
      { id: "link", label: "Link", type: "text", required: false, options: [] },
    ],
    month: null,
    filters: ["category"],
    metrics: [
      {
        id: "count",
        label: "Count",
        op: "count",
        field: null,
        where: null,
        equals: null,
        minus: null,
      },
      {
        id: "total",
        label: "Total",
        op: "sum",
        field: "amount",
        where: null,
        equals: null,
        minus: null,
      },
    ],
    chart: { metric: "total", group: "category", style: "bars" },
    limit: null,
    progress: null,
  };
}

test("R19: Auto-checkpoints roll at 12 max while named bookmarks are permanently preserved", () => {
  const s = blankWorkspace();
  const list = createList(s, "Launch Checklist", ["Task 0"]);

  // Bookmark step 1
  const bm1 = bookmarkTaskState(list, "Initial Plan", undefined, 1000);
  assert.ok(bm1);
  assert.equal(bm1.bookmarkName, "Initial Plan");

  // Record 5 automatic checkpoints with mutations, bookmark #5
  for (let i = 1; i <= 5; i++) {
    list.items.push({ id: `item-${i}`, label: `Item ${i}`, done: false, important: false });
    recordTaskCheckpoint(list, { summary: `Step ${i}`, force: true, now: 1000 + i * 10 });
  }
  const fifth = getTaskCheckpoints(list).at(-1)!;
  const bm2 = bookmarkTaskState(list, "1500 Budget Final", fifth.id, 2000);
  assert.ok(bm2);

  // Record 20 more automatic unbookmarked checkpoints (well beyond 12)
  for (let i = 6; i <= 25; i++) {
    list.items.push({ id: `item-${i}`, label: `Item ${i}`, done: false, important: false });
    recordTaskCheckpoint(list, { summary: `Step ${i}`, force: true, now: 2000 + i * 10 });
  }

  const all = getTaskCheckpoints(list);
  const bookmarks = getTaskBookmarks(list);
  const unbookmarked = all.filter((cp) => !cp.bookmarkName?.trim());

  assert.equal(unbookmarked.length, MAX_AUTO_CHECKPOINTS);
  assert.equal(bookmarks.length, 2);
  assert.deepEqual(
    bookmarks.map((b) => b.bookmarkName),
    ["Initial Plan", "1500 Budget Final"],
  );

  // Rename bookmark and verify lossless materialization of old state
  assert.equal(renameTaskBookmark(list, bm1.id, "v1 Baseline"), true);
  assert.equal(getTaskBookmarks(list)[0].bookmarkName, "v1 Baseline");

  const preview = materializeCheckpointTask(list, getTaskBookmarks(list)[0]) as List;
  assert.equal(preview.id, list.id);
  assert.equal(preview.items.length, 1);
  assert.equal(list.items.length, 26, "Materializing old bookmark must never mutate live task");

  // Removing bookmark tag allows rolling eviction to keep unbookmarked count <= 12
  assert.equal(removeTaskBookmark(list, bm1.id), true);
  const afterRemoveUnbookmarked = getTaskCheckpoints(list).filter((cp) => !cp.bookmarkName?.trim());
  assert.equal(afterRemoveUnbookmarked.length, MAX_AUTO_CHECKPOINTS);
  assert.equal(getTaskBookmarks(list).length, 1);
});

test("R18: Multi-granularity Fork (latest, history step, named bookmark) deep-clones with full isolation", () => {
  const s = blankWorkspace();
  install(s, makeSampleSpec("Gadget Shortlist"), "Codex");
  const mini = active(s) as Mini & Task;
  mini.agentId = "antigravity";
  mini.modelId = "gemini-4-neon";
  mini.effort = "high";
  mini.localDir = "/tmp/sample-notes";
  mini.rows = [
    { id: "r1", values: { item: "Laptop", category: "Tech", amount: "1500" } },
  ];
  mini.filter = { category: "Tech" };
  mini.turns = [
    { id: "t1", user: "Add laptop", answer: "Added laptop", at: 1000, author: "PA" },
  ];
  const bm1 = bookmarkTaskState(mini, "Top Pick v1", undefined, 1000)!;

  // Turn 2: add second row
  mini.rows.push({ id: "r2", values: { item: "Desk", category: "Office", amount: "400" } });
  mini.turns.push({ id: "t2", user: "Add desk", answer: "Added desk", at: 2000, author: "PA" });
  const step2 = recordTaskCheckpoint(mini, { summary: "Added desk", force: true, now: 2000 });

  // Turn 3: add third row & clear filter
  mini.rows.push({ id: "r3", values: { item: "Lamp", category: "Office", amount: "80" } });
  mini.filter = {};
  mini.turns.push({ id: "t3", user: "Add lamp", answer: "Added lamp", at: 3000, author: "PA" });

  // 1) Fork from latest state
  const forkLatest = forkTaskFromWorkspace(s, mini.id) as Mini & Task;
  assert.ok(forkLatest);
  assert.notEqual(forkLatest.id, mini.id);
  assert.equal(forkLatest.rows.length, 3);
  assert.equal(forkLatest.turns?.length, 3);
  assert.equal(forkLatest.agentId, "antigravity");
  assert.equal(forkLatest.modelId, "gemini-4-neon");
  assert.equal(forkLatest.effort, "high");
  assert.equal(forkLatest.localDir, "/tmp/sample-notes");
  assert.equal(forkLatest.forkedFrom?.taskId, mini.id);
  assert.doesNotThrow(() => tree(forkLatest), "Forked Mini surface must compile with new surfaceId");

  // 2) Fork again from same parent -> anti-collision branch title
  const forkSecond = forkTaskFromWorkspace(s, mini.id) as Mini & Task;
  assert.ok(forkSecond);
  assert.notEqual(forkSecond.title, forkLatest.title);
  assert.match(forkSecond.title, /2$/);

  // 3) Fork from named bookmark (turn 1)
  const forkFromBookmark = forkTaskFromWorkspace(s, mini.id, {
    checkpointId: bm1.id,
  }) as Mini & Task;
  assert.ok(forkFromBookmark);
  assert.equal(forkFromBookmark.rows.length, 1);
  assert.equal(forkFromBookmark.rows[0].values.item, "Laptop");
  assert.equal(forkFromBookmark.filter.category, "Tech");
  assert.equal(forkFromBookmark.turns?.length, 1);
  assert.equal(forkFromBookmark.forkedFrom?.label, "Top Pick v1");
  assert.doesNotThrow(() => tree(forkFromBookmark));

  // 4) Fork from history step (turn 2)
  const forkFromStep2 = forkTaskFromWorkspace(s, mini.id, {
    checkpointId: step2.id,
    open: false,
  }) as Mini & Task;
  assert.ok(forkFromStep2);
  assert.equal(forkFromStep2.rows.length, 2);
  assert.equal(forkFromStep2.turns?.length, 2);

  // 5) Deep-clone isolation: mutating forked tasks NEVER mutates parent task
  forkLatest.rows.push({ id: "r-new", values: { item: "Chair", category: "Office", amount: "300" } });
  forkLatest.rows[0].values.item = "Mutated Laptop";
  forkLatest.modelId = "gpt-5.4";
  forkFromBookmark.filter.category = "Office";

  assert.equal(mini.rows.length, 3);
  assert.equal(mini.rows[0].values.item, "Laptop");
  assert.equal(mini.modelId, "gemini-4-neon");
  const bm1Snapshot = getTaskBookmarks(mini)[0].snapshot as Mini;
  assert.equal(bm1Snapshot.filter.category, "Tech");
});

test("commitRun records automatic checkpoints and preserves concurrent bookmarks without conflict", () => {
  const base = blankWorkspace();
  const list = createList(base, "Sprint Plan", ["Draft spec"]);
  const live = structuredClone(base);
  // User bookmarks the task while a background run is in flight
  bookmarkTaskState(live.tasks[0], "Before Run", undefined, 1000);

  const result = structuredClone(base);
  (result.tasks[0] as List).items.push({
    id: "i2",
    label: "Ship Phase 4D",
    done: false,
    important: true,
  });

  const job: Job = {
    id: crypto.randomUUID(),
    source: list.id,
    text: "Add Ship Phase 4D",
    mode: "demo",
  };
  const committed = commitRun(live, base, result, job);
  const updated = committed.tasks.find((t) => t.id === list.id) as List & Task;
  assert.equal(updated.items.length, 2);
  assert.equal(getTaskBookmarks(updated).length, 1);
  assert.equal(getTaskBookmarks(updated)[0].bookmarkName, "Before Run");
  assert.ok(getTaskCheckpoints(updated).length >= 2);
});

test("R21: Share Snapshot generates valid offline interactive HTML with zero XSS and 100% privacy scrubbing", () => {
  const s = blankWorkspace();
  install(s, makeSampleSpec("Travel Budget"), "Codex");
  const mini = active(s) as Mini & Task;
  mini.agentId = "antigravity";
  mini.modelId = "gemini-4-neon";
  mini.effort = "xhigh";
  mini.localDir = "/Users/alice/notes/private-vault";
  mini.input = "SECRET_DRAFT_PROMPT_777";
  mini.note = "INTERNAL_HOST_NOTE_666";
  mini.mcpConnector = {
    service: "local-files",
    tool: "list_files",
    datasetId: "ds-1",
    dir: "/Users/alice/tax-returns-2026",
    rootLabel: "tax-returns",
    authenticated: true,
  };
  mini.turns = [
    {
      id: "turn-secret",
      user: "MY_PRIVATE_CONVERSATION_PROMPT_999",
      answer: "PRIVATE_ASSISTANT_REPLY_888",
      at: Date.now(),
      author: "PA",
    },
  ];
  mini.rows = [
    {
      id: "r1",
      values: {
        item: "Noise Canceling Headphones </script><script>window.__XSS=1</script>",
        category: "Tech",
        amount: "299",
        link: "https://example.com/products/headphones",
      },
    },
    {
      id: "r2",
      values: {
        item: "<img src=x onerror=alert(1)> Notes from /Users/alice/notes/secret.md and C:\\Users\\Bob\\tax.xlsx",
        category: "Office",
        amount: "45",
        link: "javascript:alert(1)",
      },
    },
    {
      id: "r3",
      values: {
        item: "Token test Bearer sk-supersecret1234567890abcd",
        category: "Office",
        amount: "12",
        link: "file:///Users/alice/id_rsa",
      },
    },
  ];

  const html = generateShareSnapshotHtml(mini, {
    bookmarkName: "Final Cut",
    language: "en",
  });
  const filename = buildShareFileName(mini.title, "Final Cut");
  assert.match(filename, /\.html$/);
  assert.ok(html.startsWith("<!doctype html>"));

  // Extract inline JSON script payload and verify it parses cleanly
  const match = /<script id="unapp-snapshot-data" type="application\/json">([\s\S]*?)<\/script>/.exec(
    html,
  );
  assert.ok(match, "Embedded snapshot JSON block must exist");
  assert.ok(
    !match[1].includes("</script>"),
    "Raw </script> breakout must be escaped",
  );
  assert.ok(
    !match[1].includes("<script>"),
    "Raw <script> tag must be escaped as \\u003c",
  );

  const parsed = JSON.parse(match[1]) as ReturnType<typeof buildShareSnapshotPayload>;
  assert.equal(parsed.title, "Travel Budget");
  assert.equal(parsed.bookmarkName, "Final Cut");
  assert.equal(parsed.items.length, 3);
  assert.equal(parsed.items[0].href, "https://example.com/products/headphones");
  assert.equal(parsed.items[1].href, undefined, "javascript: link must be stripped");
  assert.equal(parsed.items[2].href, undefined, "file:// link must be stripped");

  // Strict privacy leak audit across the ENTIRE generated HTML document
  const forbiddenLeaks = [
    "/Users/alice",
    "private-vault",
    "tax-returns-2026",
    "C:\\Users\\Bob",
    "MY_PRIVATE_CONVERSATION_PROMPT_999",
    "PRIVATE_ASSISTANT_REPLY_888",
    "SECRET_DRAFT_PROMPT_777",
    "INTERNAL_HOST_NOTE_666",
    "sk-supersecret1234567890abcd",
    "antigravity",
    "gemini-4-neon",
    "localDir",
    "mcpConnector",
    "javascript:alert",
    "file:///Users",
  ];
  for (const secret of forbiddenLeaks) {
    assert.ok(
      !html.includes(secret),
      `Sensitive string leaked into exported HTML: ${secret}`,
    );
  }

  // Also ensure Checklist export works cleanly
  const list = createList(s, "Packing List", ["Passport", "Charger"]);
  list.items[0].important = true;
  list.items[1].done = true;
  const listHtml = generateShareSnapshotHtml(list, { language: "zh" });
  assert.ok(listHtml.includes("Packing List"));
  assert.ok(listHtml.includes("Passport"));
});
