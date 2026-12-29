import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActivityStep } from "../src/liveActivity.ts";
import {
  computeSentRequestDisclosure,
  isSafeFollowupProsePreview,
  normalizeLiveActivitySteps,
  reduceSequentialActivityStep,
} from "../src/liveExecutionHelpers.ts";
import {
  buildProvisionalCanvasTask,
  commitCanvasToWorkspace,
  extractOpenUIMeta,
  extractOpenUIStatementIds,
  mergeLiveOpenUIStream,
} from "../src/openui/runtime.ts";
import { blankWorkspace, type CanvasTask } from "../src/model.ts";
import {
  STATIC_OPENUI_SYSTEM_PREFIX,
  buildOpenUIContinuationPrompt,
  buildOpenUIPrompt,
} from "../bridge/openuiPrompt.ts";
import type { Command } from "../src/protocol.ts";

const SAMPLE_HOTPOT_CANVAS = [
  'root = Canvas("周日在家火锅采购与备菜计划", [hero, metrics, checklist], "2 人份居家微辣火锅方案", "warm-amber")',
  'hero = Callout("info", "总览", "建议准备牛油+菌菇鸳鸯锅底，搭配 6 道核心涮菜。")',
  'metrics = MetricBento([Metric("预计预算", "¥220"), Metric("用餐人数", "2 人"), Metric("备菜耗时", "35 分钟")])',
  'checklist = Checklist("hotpot-shop", [CheckItem("i1", "肥牛卷 300g", "冰鲜或原切"), CheckItem("i2", "千层毛肚 150g", "脆嫩口感")], "核心采购清单")',
].join("\n");

// --- R82.2: Sequential activity_step reduction auto-completes prior phase spinners ---

test("R82: reduceSequentialActivityStep auto-completes prior running phase/synthesis/reasoning steps and freezes durations", () => {
  let steps: ActivityStep[] = [];

  steps = reduceSequentialActivityStep(steps, {
    id: "phase:understand",
    kind: "plan",
    title: "正在理解需求并规划服务…",
    status: "running",
    startedAt: 1000,
  });
  assert.equal(steps.filter((s) => s.status === "running").length, 1);

  steps = reduceSequentialActivityStep(steps, {
    id: "phase:reply",
    kind: "synthesis",
    title: "正在生成回复…",
    status: "running",
    startedAt: 2500,
  });
  assert.equal(steps.length, 2);
  assert.equal(steps[0].status, "done");
  assert.equal(steps[0].finishedAt, 2500);
  assert.equal(steps[0].durationMs, 1500);
  assert.equal(steps[1].status, "running");

  steps = reduceSequentialActivityStep(steps, {
    id: "phase:view",
    kind: "synthesis",
    title: "正在生成专属互动视图…",
    status: "running",
    startedAt: 6100,
  });
  assert.equal(steps[0].status, "done");
  assert.equal(steps[1].status, "done");
  assert.equal(steps[1].durationMs, 3600);
  assert.equal(steps[2].status, "running");

  steps = reduceSequentialActivityStep(steps, {
    id: "phase:reasoning",
    kind: "reasoning",
    title: "分析思路与方案规划",
    status: "running",
    startedAt: 10700,
  });
  const running = steps.filter((s) => s.status === "running");
  assert.equal(running.length, 1, "Only the single active sequential step may spin");
  assert.equal(running[0].id, "phase:reasoning");
  assert.equal(steps[0].status, "done");
  assert.equal(steps[0].durationMs, 1500);
  assert.equal(steps[1].status, "done");
  assert.equal(steps[1].durationMs, 3600);
  assert.equal(steps[2].status, "done");
  assert.equal(steps[2].durationMs, 4600);
});

test("R82: parallel research steps can run together while superseding earlier plan step, and normalizeLiveActivitySteps fixes rehydrated snapshots", () => {
  let steps: ActivityStep[] = [];
  steps = reduceSequentialActivityStep(steps, {
    id: "understand",
    kind: "plan",
    title: "Planning research",
    status: "running",
    startedAt: 1000,
  });
  steps = reduceSequentialActivityStep(steps, {
    id: "research:weather",
    kind: "research",
    title: "Checking weather",
    status: "running",
    startedAt: 1400,
  });
  steps = reduceSequentialActivityStep(steps, {
    id: "research:guides",
    kind: "research",
    title: "Reading local guides",
    status: "running",
    startedAt: 1500,
  });

  assert.equal(steps[0].status, "done");
  assert.equal(steps[0].durationMs, 400);
  assert.equal(steps[1].status, "running");
  assert.equal(steps[2].status, "running");

  // Rehydrated snapshot with 3 stuck running sequential phases gets normalized cleanly
  const stuckSnapshot: ActivityStep[] = [
    { id: "p1", kind: "plan", title: "Step 1", status: "running", startedAt: 1000 },
    { id: "p2", kind: "synthesis", title: "Step 2", status: "running", startedAt: 3000 },
    { id: "p3", kind: "reasoning", title: "Step 3", status: "running", startedAt: 5500 },
  ];
  const normalized = normalizeLiveActivitySteps(stuckSnapshot);
  assert.equal(normalized[0].status, "done");
  assert.equal(normalized[0].durationMs, 2000);
  assert.equal(normalized[1].status, "done");
  assert.equal(normalized[1].durationMs, 2500);
  assert.equal(normalized[2].status, "running");
});

// --- R82.3: On-demand sent request disclosure helper ---

test("R82: computeSentRequestDisclosure suppresses exact short title duplicates and exposes expand toggle for long/multi-line prompts", () => {
  // 1. Short single-line Turn 1 prompt identical to visible h1 title -> suppressed
  const exactDup = computeSentRequestDisclosure({
    prompt: "上海周末吃什么",
    displayedTitle: "上海周末吃什么",
    isFollowUp: false,
  });
  assert.equal(exactDup.visible, false);
  assert.equal(exactDup.expandable, false);

  // 2. Short single-line follow-up prompt -> visible in 1 line, no unnecessary expand button
  const shortFollowUp = computeSentRequestDisclosure({
    prompt: "改成 4 人份预算并加上毛肚",
    displayedTitle: "周日在家火锅采购与备菜计划",
    isFollowUp: true,
  });
  assert.equal(shortFollowUp.visible, true);
  assert.equal(shortFollowUp.expandable, false);
  assert.equal(shortFollowUp.singleLineText, "改成 4 人份预算并加上毛肚");

  // 3. Long single-line prompt (> 48 chars) with truncated title -> visible & expandable
  const longPrompt =
    "我周日准备自己在家吃一顿火锅，请帮我规划一份详细的 2 人份采购清单、锅底推荐、蘸料配方以及大概的超市预算明细";
  const longDisclosure = computeSentRequestDisclosure({
    prompt: longPrompt,
    displayedTitle: "我周日准备自己在家吃一顿火锅，请帮我规划一份…",
    isFollowUp: false,
  });
  assert.equal(longDisclosure.visible, true);
  assert.equal(longDisclosure.expandable, true);
  assert.equal(longDisclosure.fullText, longPrompt);

  // 4. Multi-line prompt (even if <= 48 chars) -> visible & expandable with preserved newlines
  const multiLinePrompt = "预算 300 元\r\n- 不要太辣\n- 加一份手打虾滑";
  const multiDisclosure = computeSentRequestDisclosure({
    prompt: multiLinePrompt,
    displayedTitle: "火锅备菜清单",
    isFollowUp: true,
  });
  assert.equal(multiDisclosure.visible, true);
  assert.equal(multiDisclosure.expandable, true);
  assert.equal(multiDisclosure.fullText, "预算 300 元\n- 不要太辣\n- 加一份手打虾滑");
  assert.equal(multiDisclosure.singleLineText, "预算 300 元 - 不要太辣 - 加一份手打虾滑");
});

// --- R85.B: Zero-blanking live incremental OpenUI streaming & merging ---

test("R85: mergeLiveOpenUIStream merges partial statement patches in place while preserving untouched root/hero/metrics", () => {
  const partialPatch =
    'checklist = Checklist("hotpot-shop", [CheckItem("i1", "肥牛卷 300g", "冰鲜原切"), CheckItem("i2", "千层毛肚 150g", "脆嫩口感"), CheckItem("i3", "手打虾滑 200g", "新增必点")], "核心采购清单")';

  const res = mergeLiveOpenUIStream(SAMPLE_HOTPOT_CANVAS, partialPatch);
  assert.equal(res.merged, true);
  assert.equal(res.heldBase, false);
  assert.equal(res.isRedesign, false);
  assert.deepEqual(res.updatedIds, ["checklist"]);

  assert.ok(res.program.includes('root = Canvas("周日在家火锅采购与备菜计划"'));
  assert.ok(res.program.includes('hero = Callout("info", "总览"'));
  assert.ok(res.program.includes('metrics = MetricBento('));
  assert.ok(res.program.includes("手打虾滑 200g"));

  const meta = extractOpenUIMeta(res.program);
  assert.equal(meta.hasRoot, true);
  assert.equal(meta.incomplete, false);
  assert.equal(meta.title, "周日在家火锅采购与备菜计划");
});

test("R85: mergeLiveOpenUIStream guards mid-chunk incomplete trailing lines so edited blocks never flicker or blank", () => {
  // 1. Bare opening call `checklist = Checklist(` holds prior valid checklist intact
  const halfCall = mergeLiveOpenUIStream(
    SAMPLE_HOTPOT_CANVAS,
    "checklist = Checklist(",
  );
  assert.equal(halfCall.heldBase, true);
  assert.equal(halfCall.program, SAMPLE_HOTPOT_CANVAS);
  assert.ok(halfCall.program.includes("千层毛肚 150g"));

  // 2. Unterminated string inside nested component call holds prior valid checklist intact
  const halfString = mergeLiveOpenUIStream(
    SAMPLE_HOTPOT_CANVAS,
    'checklist = Checklist("hotpot-shop", [CheckItem("i1", "手打虾',
  );
  assert.equal(halfString.heldBase, true);
  assert.equal(halfString.program, SAMPLE_HOTPOT_CANVAS);

  // 3. Statement 1 completed + Statement 2 half-typed: applies Statement 1 immediately, keeps prior Statement 2!
  const mixedChunk = [
    'metrics = MetricBento([Metric("预计预算", "¥320"), Metric("用餐人数", "4 人"), Metric("备菜耗时", "45 分钟")])',
    'checklist = Checklist("hotpot-shop", [CheckItem("i1", "肥牛',
  ].join("\n");
  const mixedRes = mergeLiveOpenUIStream(SAMPLE_HOTPOT_CANVAS, mixedChunk);
  assert.equal(mixedRes.merged, true);
  assert.equal(mixedRes.heldBase, false);
  assert.deepEqual(mixedRes.updatedIds, ["metrics"]);
  assert.ok(mixedRes.program.includes("¥320"), "Completed metrics statement updates live");
  assert.ok(
    mixedRes.program.includes("千层毛肚 150g"),
    "Incomplete trailing checklist statement keeps prior valid checklist intact",
  );
});

test("R85: mergeLiveOpenUIStream holds previous canvas during full redesign until new root + first referenced child are renderable", () => {
  // Line 1 of a brand-new redesign references unresolved brand-new children [timeline, map]
  const redesignLine1 =
    'root = Canvas("京都 3 日红叶行程", [timeline, map], "秋季赏枫路线", "forest-sage")';
  const step1 = mergeLiveOpenUIStream(SAMPLE_HOTPOT_CANVAS, redesignLine1);
  assert.equal(step1.heldBase, true);
  assert.equal(step1.isRedesign, true);
  assert.equal(
    step1.program,
    SAMPLE_HOTPOT_CANVAS,
    "Must never yield an empty/childless frame before the first new child is ready",
  );

  // Line 2 still half-typed -> still holds previous canvas
  const redesignLine2Partial = `${redesignLine1}\ntimeline = Timeline([TimelineStep("Day 1", "岚山`;
  const step2 = mergeLiveOpenUIStream(SAMPLE_HOTPOT_CANVAS, redesignLine2Partial);
  assert.equal(step2.heldBase, true);
  assert.equal(step2.program, SAMPLE_HOTPOT_CANVAS);

  // Line 2 completes -> transitions smoothly with zero empty gap!
  const redesignLine2Ready = `${redesignLine1}\ntimeline = Timeline([TimelineStep("Day 1", "岚山竹林与天龙寺", "上午错峰入园")])`;
  const step3 = mergeLiveOpenUIStream(SAMPLE_HOTPOT_CANVAS, redesignLine2Ready);
  assert.equal(step3.heldBase, false);
  assert.equal(step3.isRedesign, true);
  assert.ok(step3.program.includes("京都 3 日红叶行程"));
  assert.ok(step3.program.includes("岚山竹林与天龙寺"));
});

test("R85: buildProvisionalCanvasTask & commitCanvasToWorkspace preserve OpenUI canvas on early prefixes and pure Markdown side questions", () => {
  // 1. Early single-token OpenUI prefix never flashes existing OpenUI canvas to Markdown
  const earlyPrefix = buildProvisionalCanvasTask({
    rawStream: "check",
    surfaceId: "task-hotpot",
    lang: "zh",
    fallbackTitle: "周日在家火锅采购与备菜计划",
    sourceLabel: "Codex",
    existingProgram: SAMPLE_HOTPOT_CANVAS,
  });
  assert.equal(earlyPrefix.mode, "openui");
  assert.equal(earlyPrefix.openuiProgram, SAMPLE_HOTPOT_CANVAS);
  assert.equal(isSafeFollowupProsePreview("checklist = "), false);
  assert.equal(isSafeFollowupProsePreview("```openui"), false);
  assert.equal(isSafeFollowupProsePreview("毛肚一般涮 10–15 秒最脆嫩。"), true);

  // 2. Pure conversational Markdown follow-up on an existing OpenUI canvas preserves openuiProgram
  const sideQuestionStream = buildProvisionalCanvasTask({
    rawStream: "毛肚七上八下涮 **10–15 秒**口感最脆嫩，煮太久会变老。",
    surfaceId: "task-hotpot",
    lang: "zh",
    fallbackTitle: "周日在家火锅采购与备菜计划",
    sourceLabel: "Codex",
    existingProgram: SAMPLE_HOTPOT_CANVAS,
  });
  assert.equal(sideQuestionStream.mode, "openui");
  assert.equal(sideQuestionStream.openuiProgram, SAMPLE_HOTPOT_CANVAS);
  assert.ok(sideQuestionStream.markdown?.includes("10–15 秒"));

  // 3. Commit preserves OpenUI canvas when follow-up is pure Markdown side answer
  const ws = blankWorkspace();
  const existingTask: CanvasTask = {
    kind: "canvas",
    id: "task-hotpot",
    title: "周日在家火锅采购与备菜计划",
    input: "",
    note: "",
    mode: "openui",
    openuiProgram: SAMPLE_HOTPOT_CANVAS,
  };
  ws.tasks = [existingTask];
  ws.active = existingTask.id;

  const afterSideAnswer = commitCanvasToWorkspace({
    state: ws,
    fresh: false,
    text: "毛肚要涮几秒？",
    canvasCommit: {
      mode: "markdown",
      markdown: "毛肚七上八下涮 **10–15 秒**最脆嫩。",
    },
    createdId: existingTask.id,
    fallbackTitle: existingTask.title,
  });
  const committed = afterSideAnswer.tasks[0] as CanvasTask;
  assert.equal(committed.mode, "openui");
  assert.equal(committed.openuiProgram, SAMPLE_HOTPOT_CANVAS);
  assert.ok(committed.markdown?.includes("10–15 秒"));

  // 4. Markdown-only task never blanks on empty initial delta
  const mdExisting = buildProvisionalCanvasTask({
    rawStream: "",
    surfaceId: "task-md",
    lang: "en",
    fallbackTitle: "Notes",
    sourceLabel: "Codex",
    existingMarkdown: "# Existing Notes\n\nStill visible before first delta.",
  });
  assert.equal(mdExisting.mode, "markdown");
  assert.ok(mdExisting.markdown?.includes("Still visible before first delta."));
});

// --- R85.C: Prompt optimization for minimal statement-level partial patches ---

test("R85: bridge/openuiPrompt.ts includes existing statement identifiers and partial statement-patch instructions on follow-up turns", () => {
  const ids = extractOpenUIStatementIds(SAMPLE_HOTPOT_CANVAS);
  assert.deepEqual(ids, ["root", "hero", "metrics", "checklist"]);

  const followUpCmd: Command = {
    text: "在采购清单里加一份手打虾滑，把预算改成 260 元",
    lang: "zh",
    provider: "codex",
    today: "2026-12-29",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
    openuiContext: {
      program: SAMPLE_HOTPOT_CANVAS,
    },
  };

  const fullBuilt = buildOpenUIPrompt(followUpCmd);
  assert.equal(fullBuilt.staticPrefix, STATIC_OPENUI_SYSTEM_PREFIX);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /OMIT all unchanged sibling statements/i);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /Redefine `root = Canvas\(\.\.\.\)` ONLY/i);
  assert.ok(fullBuilt.dynamicSuffix.includes('"statementIds":["root","hero","metrics","checklist"]'));
  assert.ok(fullBuilt.dynamicSuffix.includes('"partialPatchMode"'));

  const contPrompt = buildOpenUIContinuationPrompt(followUpCmd);
  assert.ok(
    contPrompt.includes("Existing canvas statement identifiers: root, hero, metrics, checklist"),
  );
  assert.match(contPrompt, /omit unchanged siblings/i);
  assert.match(contPrompt, /redefine `root = \.\.\.` ONLY/i);
  assert.ok(contPrompt.length < fullBuilt.fullPrompt.length);
});
