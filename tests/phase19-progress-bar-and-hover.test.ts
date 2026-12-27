import assert from "node:assert/strict";
import { test } from "node:test";
import { formatComposerRequestPreview } from "../src/composerRequestPreview.ts";
import {
  getTaskCheckpoints,
  getTaskSnapshots,
  recordTaskCheckpoint,
  removeTaskSnapshot,
  saveTaskSnapshot,
} from "../src/checkpoints.ts";
import { blankWorkspace, createList, type Task } from "../src/model.ts";
import {
  buildTimelineRailNodes,
  shouldHoldTimelineSwitch,
  stripMarkdownForPreview,
} from "../src/timelineRailData.ts";

// --- R68: Clean composer progress & queue preview formatting ---

test("R68: formatComposerRequestPreview collapses multi-line prompt inline while preserving raw breaks for hover popover", () => {
  const prompt =
    "补充确认：\r\n- 你最希望这个统一工作台具备哪些核心能力？\n- 偏好轻量终端还是图形化界面？\n  - 是否需要支持 Git Worktree 隔离？";
  const preview = formatComposerRequestPreview({ text: prompt, lang: "zh" });

  assert.equal(
    preview.inlineText,
    "补充确认： - 你最希望这个统一工作台具备哪些核心能力？ - 偏好轻量终端还是图形化界面？ - 是否需要支持 Git Worktree 隔离？",
  );
  assert.equal(
    preview.fullText,
    "补充确认：\n- 你最希望这个统一工作台具备哪些核心能力？\n- 偏好轻量终端还是图形化界面？\n  - 是否需要支持 Git Worktree 隔离？",
  );
  // Zero redundant agent/title/processing prefixes
  assert.ok(!preview.inlineText.includes("Codex"));
  assert.ok(!preview.inlineText.includes("正在处理"));
  assert.ok(!preview.inlineText.includes("Processing"));
});

test("R68: formatComposerRequestPreview falls back cleanly to attachment filenames when text is empty", () => {
  const singleZh = formatComposerRequestPreview({
    text: "   \n ",
    attachments: [{ name: "q4-budget.csv" }],
    lang: "zh",
  });
  assert.equal(singleZh.inlineText, "附件：q4-budget.csv");
  assert.equal(singleZh.fullText, "附件：q4-budget.csv");

  const multiEn = formatComposerRequestPreview({
    text: "",
    attachments: [{ name: "design.png" }, { name: "notes.md" }],
    lang: "en",
  });
  assert.equal(multiEn.inlineText, "Attachments: design.png, notes.md");
  assert.equal(multiEn.fullText, "Attachments: \n- design.png\n- notes.md");

  const summaryFallback = formatComposerRequestPreview({
    text: "",
    attachmentSummary: "查看附件：budget.csv (text/csv, 1.2 KB)",
    lang: "zh",
  });
  assert.equal(
    summaryFallback.inlineText,
    "查看附件：budget.csv (text/csv, 1.2 KB)",
  );
  assert.equal(
    summaryFallback.fullText,
    "查看附件：budget.csv (text/csv, 1.2 KB)",
  );

  const empty = formatComposerRequestPreview({ text: "   ", lang: "en" });
  assert.equal(empty.inlineText, "");
  assert.equal(empty.fullText, "");
});

// --- R69: Timeline scrubber single-turn pairing, in-flight turn, Markdown stripping, diagonal aim lock ---

test("R69: stripMarkdownForPreview removes bold, headings, table pipes, links, and code markers cleanly", () => {
  const raw = [
    "根据你的偏好，我会把 **Superset 放在第一位**。你需要的是一个能够集中管理 `Agent`、终端和 Git 分支的桌面应用。",
    "",
    "### 最值得尝试的 3 个项目",
    "| 项目 | 交互方式 | 核心优势 |",
    "| --- | :---: | ---: |",
    "| [Agent Deck](https://example.com/ad) | 终端 TUI | 多 *Agent* 会话管理 |",
    "| Superset | 桌面 GUI | Git Worktree 隔离 |",
  ].join("\n");

  const plain = stripMarkdownForPreview(raw);
  assert.ok(plain.includes("Superset 放在第一位"));
  assert.ok(plain.includes("最值得尝试的 3 个项目"));
  assert.ok(plain.includes("Agent Deck · 终端 TUI · 多 Agent 会话管理"));
  assert.ok(!plain.includes("**"), `Unexpected ** in: ${plain}`);
  assert.ok(!plain.includes("###"), `Unexpected ### in: ${plain}`);
  assert.ok(!plain.includes("|"), `Unexpected | in: ${plain}`);
  assert.ok(!plain.includes("---"), `Unexpected --- in: ${plain}`);
  assert.ok(!plain.includes("`"), `Unexpected backtick in: ${plain}`);
  assert.ok(!plain.includes("https://example.com/ad"), `Unexpected URL in: ${plain}`);

  // Also handles pre-flattened inline heading / pipe leakage
  const flat = stripMarkdownForPreview(
    "建议优先看 **Superset**。 ### 对比清单 | A | B |",
  );
  assert.equal(flat, "建议优先看 Superset。 对比清单 · A · B");
});

test("R69: buildTimelineRailNodes pairs 3 turns + in-flight Turn #3 accurately and deduplicates on commit", () => {
  const ws = blankWorkspace();
  const task: Task = createList(ws, "Coding Agent Workbench", ["Superset"]);
  task.turns = [
    {
      id: "turn-1",
      user: "我现在有很多不同的 coding agent，有没有统一管理工作台？",
      answer: "推荐先看 **Agent Deck** 和 **Superset**。",
      at: 1_700_000_001_000,
      author: "Personal",
    },
    {
      id: "turn-2",
      user: "补充确认：\n- 图形化开发工作台",
      answer: "我会把 **Superset 放在第一位**。\n### 最值得尝试的 3 个项目\n| 项目 | 类型 |\n| --- | --- |\n| Superset | GUI |",
      at: 1_700_000_002_000,
      author: "Personal",
    },
  ];
  recordTaskCheckpoint(task, { summary: "Turn 2", force: true, now: 1_700_000_002_500 });

  // While Turn #3 is in-flight: rail exposes 3 distinct nodes (#1, #2, in-flight #3)
  const withInFlight = buildTimelineRailNodes(task, {
    inFlightTurn: {
      id: "turn-3",
      prompt: "对比一下这些项目的 star 数和 commit 数量",
    },
  });
  assert.equal(withInFlight.length, 3);
  assert.equal(withInFlight[0].turnNumber, 1);
  assert.equal(withInFlight[1].turnNumber, 2);
  assert.equal(withInFlight[1].isLatest, false);
  assert.ok(!withInFlight[1].answer.includes("**"));
  assert.ok(!withInFlight[1].answer.includes("###"));
  assert.ok(!withInFlight[1].answer.includes("|"));

  assert.equal(withInFlight[2].turnNumber, 3);
  assert.equal(withInFlight[2].inFlight, true);
  assert.equal(withInFlight[2].isLatest, true);
  assert.equal(withInFlight[2].prompt, "对比一下这些项目的 star 数和 commit 数量");
  assert.equal(withInFlight[2].answer, "");

  // Once Turn #3 commits into task.turns, even if the same inFlightTurn id is passed momentarily, it deduplicates cleanly
  task.turns.push({
    id: "turn-3",
    user: "对比一下这些项目的 star 数和 commit 数量",
    answer: "已按 Star 与近期提交活跃度整理对比表。",
    at: 1_700_000_003_000,
    author: "Personal",
  });
  const committed = buildTimelineRailNodes(task, {
    inFlightTurn: {
      id: "turn-3",
      prompt: "对比一下这些项目的 star 数和 commit 数量",
    },
  });
  assert.equal(committed.length, 3);
  assert.equal(committed[2].inFlight, undefined);
  assert.equal(committed[2].answer, "已按 Star 与近期提交活跃度整理对比表。");
});

test("R69: shouldHoldTimelineSwitch locks active tick during diagonal move toward card, but switches immediately on vertical scrub", () => {
  const cardBox = { left: 964, right: 1300, top: 340, bottom: 520 };

  // Diagonal move up-left from Tick #3 toward Card #3 grazing Tick #2 -> HOLD!
  assert.equal(
    shouldHoldTimelineSwitch({ x: 1325, y: 455 }, { x: 1318, y: 443 }, cardBox),
    true,
  );

  // Straight vertical scrub upward from Tick #3 to Tick #2 -> SWITCH IMMEDIATELY!
  assert.equal(
    shouldHoldTimelineSwitch({ x: 1325, y: 455 }, { x: 1325, y: 439 }, cardBox),
    false,
  );

  // Steep upward scrub with tiny horizontal wobble aiming far above the card -> SWITCH IMMEDIATELY!
  assert.equal(
    shouldHoldTimelineSwitch({ x: 1325, y: 455 }, { x: 1323, y: 439 }, cardBox),
    false,
  );

  // Rightward movement away from card -> SWITCH IMMEDIATELY!
  assert.equal(
    shouldHoldTimelineSwitch({ x: 1318, y: 455 }, { x: 1326, y: 440 }, cardBox),
    false,
  );
});

// --- R70: Canceling / removing snapshots (user & PA auto-snapshots) ---

test("R70: removeTaskSnapshot demotes active-turn user & PA auto-snapshots, prunes orphaned snapshots, and preserves PApp turns", () => {
  const ws = blankWorkspace();
  const task: Task = createList(ws, "Workbench Picks", ["Superset", "Agent Deck"]);
  task.turns = [
    {
      id: "t1",
      user: "推荐开源 Coding Agent 管理工作台",
      answer: "整理了 5 个候选项目",
      at: 1_700_000_001_000,
      author: "Personal",
    },
  ];
  const cp1 = recordTaskCheckpoint(task, {
    summary: "初始候选",
    snapshotName: "PA 阶段快照",
    snapshotSource: "pa",
    snapshotNote: "形态切换前自动保存",
    now: 1_700_000_001_500,
  });
  task.lastPaAutoSnapshot = {
    checkpointId: cp1.id,
    title: "PA 阶段快照",
    createdAt: 1_700_000_001_500,
  };

  task.turns.push({
    id: "t2",
    user: "重点看图形化工作台",
    answer: "Superset 排第一",
    at: 1_700_000_002_000,
    author: "Personal",
  });
  const cp2 = recordTaskCheckpoint(task, {
    summary: "图形化聚焦",
    force: true,
    now: 1_700_000_002_500,
  });
  saveTaskSnapshot(task, "我的定稿快照", {
    checkpointId: cp2.id,
    source: "user",
    now: 1_700_000_002_600,
  });

  // Also add an archived-only orphaned snapshot with turnCount = 0 outside active turns
  const orphan = recordTaskCheckpoint(task, {
    summary: "孤立快照",
    snapshotName: "旧版本归档",
    snapshotSource: "user",
    force: true,
    now: 1_700_000_000_500,
  });
  orphan.turnCount = 0;

  assert.equal(getTaskSnapshots(task).length, 3);

  // 1) Remove user-saved snapshot on Turn #2 -> demoted to ordinary checkpoint, turns untouched
  assert.equal(removeTaskSnapshot(task, cp2.id), true);
  assert.equal(getTaskSnapshots(task).some((s) => s.id === cp2.id), false);
  const demoted2 = getTaskCheckpoints(task).find((c) => c.id === cp2.id);
  assert.ok(demoted2, "Active-turn checkpoint should remain as an ordinary checkpoint");
  assert.equal(demoted2.snapshotName, undefined);
  assert.equal(demoted2.snapshotSource, undefined);
  assert.equal(task.turns.length, 2);

  // Re-saving snapshot on demoted checkpoint works cleanly
  const reSaved = saveTaskSnapshot(task, "重新保存的快照", {
    checkpointId: cp2.id,
    source: "user",
    now: 1_700_000_003_000,
  });
  assert.ok(reSaved);
  assert.equal(reSaved.snapshotName, "重新保存的快照");
  assert.equal(reSaved.snapshotSource, "user");

  // 2) Remove PA auto-snapshot on Turn #1 -> clears lastPaAutoSnapshot and demotes cleanly
  assert.equal(removeTaskSnapshot(task, cp1.id), true);
  assert.equal(task.lastPaAutoSnapshot, undefined);
  assert.equal(getTaskSnapshots(task).some((s) => s.id === cp1.id), false);
  const railAfterPaRemove = buildTimelineRailNodes(task);
  const turn1Node = railAfterPaRemove.find((n) => n.turnNumber === 1);
  assert.ok(turn1Node);
  assert.equal(turn1Node.snapshot, undefined);
  assert.ok(turn1Node.checkpoint);

  // 3) Remove orphaned snapshot outside active turns -> pruned cleanly from checkpoints
  assert.equal(removeTaskSnapshot(task, orphan.id), true);
  assert.equal(getTaskCheckpoints(task).some((c) => c.id === orphan.id), false);
  assert.equal(task.turns.length, 2);
  const railAfterOrphanRemove = buildTimelineRailNodes(task);
  assert.equal(railAfterOrphanRemove.length, 2);
  assert.equal(railAfterOrphanRemove[0].turnNumber, 1);
});
