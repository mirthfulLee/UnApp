import test from "node:test";
import assert from "node:assert/strict";
import {
  PA_OTHER_OPTION_ID,
  createInitialPaQuestionDrafts,
  formatPaQuestionAnswersMessage,
  getPendingPaQuestions,
  hasMissingOtherText,
  isPaQuestionDraftValid,
  markPaQuestionsAnswered,
  markPaQuestionsDismissed,
  normalizePaQuestions,
  resolvePaQuestionAnswerSummary,
  togglePaQuestionOption,
  type PAQuestion,
} from "../src/paQuestions.ts";
import { command } from "../src/protocol.ts";
import {
  blankWorkspace,
  createList,
  type Task,
  type Workspace,
} from "../src/model.ts";
import { commitRun, forRun, type Job } from "../src/queue.ts";
import {
  assertSafeSurfaceContext,
  buildActiveSurfaceContext,
} from "../src/surfaceContext.ts";
import { summarizeSurfaceOutline } from "../bridge/promptOptimizer.ts";

const SAMPLE_QUESTIONS_ZH: PAQuestion[] = normalizePaQuestions(
  [
    {
      id: "budget",
      prompt: "这次聚餐的人均预算大概是多少？",
      options: [
        { id: "low", label: "20–50元", description: "校内食堂或高性价比简餐" },
        { id: "mid", label: "50–100元", description: "周边热门川湘菜或烤肉" },
        { id: "high", label: "100元以上", description: "包厢聚会或特色餐厅" },
      ],
      recommendedOptionId: "mid",
    },
    {
      id: "seating",
      prompt: "8个人对座位和环境有什么偏好？",
      multiSelect: true,
      options: [
        { id: "room", label: "独立包厢" },
        { id: "quiet", label: "安静好聊天" },
        { id: "walk", label: "步行10分钟内" },
      ],
      recommendedOptionId: "room",
    },
  ],
  "zh",
);

const SAMPLE_QUESTIONS_EN: PAQuestion[] = normalizePaQuestions(
  [
    {
      id: "pace",
      prompt: "What pace do you prefer for this weekend itinerary?",
      options: [
        { id: "relaxed", label: "Relaxed (2–3 stops/day)" },
        { id: "balanced", label: "Balanced (4 stops/day)" },
        { id: "packed", label: "Packed highlights" },
      ],
      recommendedOptionId: "balanced",
    },
  ],
  "en",
);

test("Phase 16B: initial drafts pre-select recommendedOptionId and preserve drafts across reopen", () => {
  assert.equal(SAMPLE_QUESTIONS_ZH[0].options[0].id, "mid");
  assert.equal(SAMPLE_QUESTIONS_ZH[0].recommendedOptionId, "mid");

  const initial = createInitialPaQuestionDrafts(SAMPLE_QUESTIONS_ZH);
  assert.deepEqual(initial.budget.selectedIds, ["mid"]);
  assert.deepEqual(initial.seating.selectedIds, ["room"]);
  assert.equal(isPaQuestionDraftValid(SAMPLE_QUESTIONS_ZH, initial), true);

  // Modify draft and simulate popover close -> reopen with existing draft map
  const modified = {
    ...initial,
    budget: togglePaQuestionOption(
      SAMPLE_QUESTIONS_ZH[0],
      initial.budget,
      PA_OTHER_OPTION_ID,
    ),
  };
  modified.budget.otherText = "人均60元左右";
  const reopened = createInitialPaQuestionDrafts(SAMPLE_QUESTIONS_ZH, modified);
  assert.deepEqual(reopened.budget.selectedIds, [PA_OTHER_OPTION_ID]);
  assert.equal(reopened.budget.otherText, "人均60元左右");
});

test("Phase 16B: single-select switches, multi-select toggles, and empty Other blocks submit", () => {
  const drafts = createInitialPaQuestionDrafts(SAMPLE_QUESTIONS_ZH);

  // Single-select switches cleanly
  drafts.budget = togglePaQuestionOption(
    SAMPLE_QUESTIONS_ZH[0],
    drafts.budget,
    "low",
  );
  assert.deepEqual(drafts.budget.selectedIds, ["low"]);

  // Multi-select allows stacking built-in option + Other...
  drafts.seating = togglePaQuestionOption(
    SAMPLE_QUESTIONS_ZH[1],
    drafts.seating,
    "quiet",
  );
  drafts.seating = togglePaQuestionOption(
    SAMPLE_QUESTIONS_ZH[1],
    drafts.seating,
    PA_OTHER_OPTION_ID,
  );
  assert.deepEqual(drafts.seating.selectedIds, [
    "room",
    "quiet",
    PA_OTHER_OPTION_ID,
  ]);

  // Empty Other text fails validation
  assert.equal(hasMissingOtherText(SAMPLE_QUESTIONS_ZH, drafts), true);
  assert.equal(isPaQuestionDraftValid(SAMPLE_QUESTIONS_ZH, drafts), false);

  // Filling Other text passes validation
  drafts.seating.otherText = "支持校外人员微信支付";
  assert.equal(hasMissingOtherText(SAMPLE_QUESTIONS_ZH, drafts), false);
  assert.equal(isPaQuestionDraftValid(SAMPLE_QUESTIONS_ZH, drafts), true);

  // Toggling off an option in multi-select removes it cleanly
  drafts.seating = togglePaQuestionOption(
    SAMPLE_QUESTIONS_ZH[1],
    drafts.seating,
    "quiet",
  );
  assert.deepEqual(drafts.seating.selectedIds, ["room", PA_OTHER_OPTION_ID]);
});

test("Phase 16B: formatPaQuestionAnswersMessage formats natural ZH/EN copy and enforces <= 280 chars", () => {
  const zhDrafts = createInitialPaQuestionDrafts(SAMPLE_QUESTIONS_ZH);
  zhDrafts.budget = togglePaQuestionOption(
    SAMPLE_QUESTIONS_ZH[0],
    zhDrafts.budget,
    "low",
  );
  zhDrafts.seating = {
    selectedIds: [PA_OTHER_OPTION_ID],
    otherText: "希望有独立包厢且支持移动支付",
  };

  const zhMsg = formatPaQuestionAnswersMessage(
    SAMPLE_QUESTIONS_ZH,
    zhDrafts,
    "zh",
  );
  assert.match(zhMsg, /^补充确认：\n/);
  assert.ok(zhMsg.includes("20–50元"));
  assert.ok(zhMsg.includes("其他（希望有独立包厢且支持移动支付）"));
  assert.ok(zhMsg.length <= 280);
  assert.equal(command.shape.text.safeParse(zhMsg).success, true);

  const enDrafts = createInitialPaQuestionDrafts(SAMPLE_QUESTIONS_EN);
  enDrafts.pace = {
    selectedIds: [PA_OTHER_OPTION_ID],
    otherText: "Slow morning coffee and indoor museums only",
  };
  const enMsg = formatPaQuestionAnswersMessage(
    SAMPLE_QUESTIONS_EN,
    enDrafts,
    "en",
  );
  assert.match(enMsg, /^Confirmed preferences:\n/);
  assert.ok(enMsg.includes("Other (Slow morning coffee and indoor museums only)"));
  assert.ok(enMsg.length <= 280);
  assert.equal(command.shape.text.safeParse(enMsg).success, true);

  // Stress test: 3 long questions with long custom answers MUST still fit <= 280 chars
  const longQs: PAQuestion[] = normalizePaQuestions(
    [
      {
        id: "q1",
        prompt:
          "Which neighborhood and transit accessibility trade-offs matter most for your group dinner tonight?",
        options: [
          { id: "a", label: "Direct subway access within 5 minutes" },
          { id: "b", label: "Quiet riverside seating" },
        ],
        recommendedOptionId: "a",
      },
      {
        id: "q2",
        prompt:
          "Do you have any dietary restrictions, spice level preferences, or allergy requirements to prioritize?",
        options: [
          { id: "a", label: "Mild spice and vegetarian friendly" },
          { id: "b", label: "Authentic spicy Sichuan style" },
        ],
        recommendedOptionId: "a",
      },
      {
        id: "q3",
        prompt:
          "Would you like private room booking, outdoor patio seating, or split-bill mobile payment support?",
        options: [
          { id: "a", label: "Private room for 8 guests" },
          { id: "b", label: "Open dining hall" },
        ],
        recommendedOptionId: "a",
      },
    ],
    "en",
  );
  const longDrafts = {
    q1: {
      selectedIds: [PA_OTHER_OPTION_ID],
      otherText:
        "Near Zijingang East Gate with easy parking and short walking distance for visiting alumni",
    },
    q2: {
      selectedIds: [PA_OTHER_OPTION_ID],
      otherText:
        "Two vegetarians, no peanuts, mild spice overall with one spicy side dish",
    },
    q3: {
      selectedIds: [PA_OTHER_OPTION_ID],
      otherText:
        "Private room with round table, mobile payment accepted for off-campus guests",
    },
  };
  const stressMsg = formatPaQuestionAnswersMessage(longQs, longDrafts, "en");
  assert.ok(
    stressMsg.length <= 280,
    `Expected <= 280 chars, got ${stressMsg.length}`,
  );
  assert.equal(command.shape.text.safeParse(stressMsg).success, true);
});

test("Phase 16B: answered/dismissed transitions, commitRun non-resurrection, and new follow-up questions", () => {
  const ws: Workspace = blankWorkspace();
  const task: Task = createList(ws, "紫金港聚餐方案", ["确定餐厅"]);
  task.paQuestions = structuredClone(SAMPLE_QUESTIONS_ZH);

  assert.equal(getPendingPaQuestions(task.paQuestions).length, 2);

  // 1. Answer pending questions
  const drafts = createInitialPaQuestionDrafts(task.paQuestions);
  drafts.budget = { selectedIds: ["low"], otherText: "" };
  drafts.seating = {
    selectedIds: [PA_OTHER_OPTION_ID],
    otherText: "独立包厢",
  };
  assert.equal(
    resolvePaQuestionAnswerSummary(task.paQuestions[1], drafts.seating, "zh"),
    "其他（独立包厢）",
  );

  task.paQuestions = markPaQuestionsAnswered(
    task.paQuestions,
    getPendingPaQuestions(task.paQuestions),
    drafts,
    "zh",
  );
  assert.equal(getPendingPaQuestions(task.paQuestions).length, 0);
  assert.equal(task.paQuestions[0].status, "answered");
  assert.equal(task.paQuestions[0].answerSummary, "20–50元");
  assert.equal(task.paQuestions[1].answerSummary, "其他（独立包厢）");

  // 2. surfaceContext carries confirmedPreferences and passes security + outline projection
  const ctx = buildActiveSurfaceContext(ws, { viewport: "desktop" });
  assert.ok(ctx);
  assertSafeSurfaceContext(ctx);
  assert.equal(ctx.confirmedPreferences?.length, 2);
  assert.ok(ctx.confirmedPreferences?.[0].includes("20–50元"));
  assert.ok(ctx.confirmedPreferences?.[1].includes("其他（独立包厢）"));
  const outline = summarizeSurfaceOutline(ctx);
  assert.equal(outline?.confirmedPreferences?.length, 2);

  // 3. commitRun after follow-up without new questions NEVER resurrects answered questions
  const job: Job = {
    id: crypto.randomUUID(),
    source: task.id,
    text: "补充确认：按20–50元和独立包厢调整",
    mode: "codex",
  };
  const base = forRun(ws, job);
  const result = structuredClone(base);
  result.tasks[0].note = "已按预算和包厢要求更新推荐。";
  const committed = commitRun(ws, base, result, job);
  assert.equal(getPendingPaQuestions(committed.tasks[0].paQuestions).length, 0);
  assert.equal(committed.tasks[0].paQuestions?.[0].status, "answered");

  // 4. Dismissing while a run is in flight NEVER gets overwritten by stale base pending questions
  const liveWithPending = blankWorkspace();
  const t2: Task = createList(liveWithPending, "测试轻应用", ["事项1"]);
  t2.paQuestions = structuredClone(SAMPLE_QUESTIONS_EN);
  const job2: Job = {
    id: crypto.randomUUID(),
    source: t2.id,
    text: "Refine layout",
    mode: "codex",
  };
  const base2 = forRun(liveWithPending, job2);
  // User dismisses while job2 is in flight
  liveWithPending.tasks[0].paQuestions = markPaQuestionsDismissed(
    liveWithPending.tasks[0].paQuestions!,
  );
  const result2 = structuredClone(base2);
  result2.tasks[0].title = "测试轻应用 · 已优化";
  const committed2 = commitRun(liveWithPending, base2, result2, job2);
  assert.equal(
    getPendingPaQuestions(committed2.tasks[0].paQuestions).length,
    0,
  );
  assert.equal(committed2.tasks[0].paQuestions?.[0].status, "dismissed");

  // Dismissed questions are NOT exported in confirmedPreferences
  const dismissedCtx = buildActiveSurfaceContext(committed2);
  assert.equal(dismissedCtx?.confirmedPreferences, undefined);

  // 5. When PA explicitly emits brand-new questions on a note-only update, commitRun installs them
  const result3 = structuredClone(base2);
  result3.tasks[0].note = "Updated note with new follow-up question";
  result3.tasks[0].paQuestions = normalizePaQuestions(
    [
      {
        id: "dessert",
        prompt: "饭后需要安排附近咖啡或甜品店吗？",
        options: [
          { id: "yes", label: "需要，找步行5分钟内" },
          { id: "no", label: "不需要，吃完直接结束" },
        ],
        recommendedOptionId: "yes",
      },
    ],
    "zh",
  );
  const committed3 = commitRun(liveWithPending, base2, result3, job2);
  const pendingAfterNew = getPendingPaQuestions(committed3.tasks[0].paQuestions);
  assert.equal(pendingAfterNew.length, 1);
  assert.equal(pendingAfterNew[0].id, "dessert");
});
