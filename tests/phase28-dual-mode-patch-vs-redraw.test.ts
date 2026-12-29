import assert from "node:assert/strict";
import { test } from "node:test";
import {
  STATIC_OPENUI_SYSTEM_PREFIX,
  buildOpenUIContinuationPrompt,
  buildOpenUIPrompt,
} from "../bridge/openuiPrompt.ts";
import { StreamOpCollector } from "../bridge/providers/streamOps.ts";
import { isSafeFollowupProsePreview } from "../src/liveExecutionHelpers.ts";
import { blankWorkspace, type CanvasTask } from "../src/model.ts";
import {
  applyOpenUIPatch,
  buildProvisionalCanvasTask,
  classifyStreamedOutput,
  commitCanvasToWorkspace,
  detectOpenUIEvolutionMode,
  extractOpenUIMeta,
  mergeLiveOpenUIStream,
  stripOpenUIModeDirective,
} from "../src/openui/runtime.ts";
import { getTaskSnapshots } from "../src/checkpoints.ts";
import type { Command } from "../src/protocol.ts";
import { commitRun, type Job } from "../src/queue.ts";
import {
  buildShareSnapshotPayload,
  generateShareSnapshotHtml,
} from "../src/shareSnapshot.ts";
import {
  applyStreamEvent,
  createStreamSession,
  type StreamEvent,
} from "../src/ui/stream.ts";

const HEADPHONE_CANVAS = [
  'root = Canvas("降噪耳机选购对比", [hero, metrics, checklist], "2000 元内通勤降噪横评", "ocean-cobalt")',
  'hero = Callout("优先比较佩戴舒适度、地铁低频降噪与多设备切换体验。", "对比总览", "info")',
  'metrics = MetricBento([Metric("预算上限", "¥2,000"), Metric("候选机型", "3 款"), Metric("重点场景", "通勤降噪")])',
  'checklist = Checklist("hp-checks", [CheckItem("c1", "Sony WH-1000XM5", "降噪最强"), CheckItem("c2", "Bose QC Ultra", "佩戴最轻")], "试听清单")',
].join("\n");

const KYOTO_REDRAW_PROGRAM = [
  'root = Canvas("京都秋季 3 日赏枫行程", [k_hero, k_days], "错峰古寺与红叶路线", "forest-sage")',
  'k_hero = Callout("建议按岚山 → 东山 → 哲学之道三天分区游览，避开上午十点后的团队高峰。", "行程总览", "info")',
  'k_days = Checklist("kyoto-days", [CheckItem("d1", "Day 1 岚山竹林与天龙寺", "07:30 错峰入园"), CheckItem("d2", "Day 2 永观堂与南禅寺", "午后光影最佳")], "每日核心节点")',
].join("\n");

// --- 1. Follow-up Prompt Contract (R87.1) ---

test("R87: bridge/openuiPrompt.ts defines explicit Line 1 # mode: patch vs # mode: redraw contract on follow-up turns", () => {
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /# mode: patch/);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /# mode: redraw/);

  const cmd: Command = {
    text: "算了，改帮我规划京都 3 日红叶行程吧",
    lang: "zh",
    provider: "codex",
    today: "2026-12-30",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
    openuiContext: { program: HEADPHONE_CANVAS },
  };

  const full = buildOpenUIPrompt(cmd);
  assert.ok(full.dynamicSuffix.includes('"evolutionModeContract"'));
  assert.ok(full.dynamicSuffix.includes("# mode: patch"));
  assert.ok(full.dynamicSuffix.includes("# mode: redraw"));
  assert.ok(full.dynamicSuffix.includes('"partialPatchMode"'));

  const cont = buildOpenUIContinuationPrompt(cmd);
  assert.ok(cont.includes("# mode: patch"));
  assert.ok(cont.includes("# mode: redraw"));
  assert.ok(cont.includes("Existing canvas statement identifiers: root, hero, metrics, checklist"));
});

// --- 2. Isomorphic Mode Detection & Zero-Leak Directive Stripping (R87.2) ---

test("R87: detectOpenUIEvolutionMode & stripOpenUIModeDirective handle partial prefixes, fences, case-insensitivity, and zero leaks", () => {
  // Partial streaming prefixes -> "pending" and stripped to empty string
  const pendingSamples = [
    "",
    "   ",
    "#",
    "# ",
    "# m",
    "# mo",
    "# mode",
    "# mode:",
    "# mode: ",
    "# mode: p",
    "# mode: pat",
    "# mode: r",
    "# mode: red",
    "# mode: redra",
    "// mode: red",
    "```",
    "```openui",
    "```openui\n",
    "```openui\n# mode: red",
    "]]>openui:canvas\n# mode: pat",
  ];
  for (const sample of pendingSamples) {
    assert.equal(
      detectOpenUIEvolutionMode(sample),
      "pending",
      `Expected pending for partial prefix: ${JSON.stringify(sample)}`,
    );
    assert.equal(
      isSafeFollowupProsePreview(sample),
      false,
      `Partial directive prefix must never show as prose preview: ${JSON.stringify(sample)}`,
    );
  }
  assert.equal(stripOpenUIModeDirective("# mode: red"), "");
  assert.equal(stripOpenUIModeDirective("# mode: patch"), "");
  assert.equal(stripOpenUIModeDirective("# mode: redraw"), "");
  assert.equal(stripOpenUIModeDirective("```openui\n# mode: red"), "");

  // Complete directives (case-insensitive, # or //, optional whitespace, fenced or unwrapped)
  assert.equal(detectOpenUIEvolutionMode("# mode: patch\nmetrics = MetricBento([])"), "patch");
  assert.equal(detectOpenUIEvolutionMode("# mode: redraw\nroot = Canvas(\"X\", [a])"), "redraw");
  assert.equal(detectOpenUIEvolutionMode("#mode: REDRAW\nroot = Canvas(\"X\", [a])"), "redraw");
  assert.equal(detectOpenUIEvolutionMode("// mode: redraw\nroot = Canvas(\"X\", [a])"), "redraw");
  assert.equal(
    detectOpenUIEvolutionMode("```openui\n# mode: redraw\nroot = Canvas(\"X\", [a])\n```"),
    "redraw",
  );
  assert.equal(
    detectOpenUIEvolutionMode("# mode: redraw\n```openui-lang\nroot = Canvas(\"X\", [a])\n```"),
    "redraw",
  );
  assert.equal(
    detectOpenUIEvolutionMode("]]>openui:canvas\n# mode: redraw\nroot = Canvas(\"X\", [a])"),
    "redraw",
  );

  // Directive stripping leaves clean OpenUI Lang with zero `# mode:` text
  const strippedDirect = stripOpenUIModeDirective(`# mode: redraw\n${KYOTO_REDRAW_PROGRAM}`);
  assert.ok(!strippedDirect.includes("# mode:"));
  assert.ok(strippedDirect.startsWith('root = Canvas("京都秋季 3 日赏枫行程"'));

  const strippedFenced = stripOpenUIModeDirective(
    `\`\`\`openui\n# mode: patch\nmetrics = MetricBento([Metric("预算", "¥1,500")])\n\`\`\``,
  );
  assert.ok(!strippedFenced.includes("# mode:"));
  assert.ok(strippedFenced.includes('metrics = MetricBento([Metric("预算", "¥1,500")])'));

  // Implicit fallback without directive defaults to "patch" and leaves Markdown headings intact
  assert.equal(detectOpenUIEvolutionMode('metrics = MetricBento([Metric("A", "1")])'), "patch");
  assert.equal(detectOpenUIEvolutionMode("# Weekly Travel Summary\n\nBody text"), "patch");
  assert.equal(
    stripOpenUIModeDirective("# Weekly Travel Summary\n\nBody text"),
    "# Weekly Travel Summary\n\nBody text",
  );
  assert.equal(
    stripOpenUIModeDirective("## Subheading\n\nBody text"),
    "## Subheading\n\nBody text",
  );

  // Offline HTML share export never leaks directive even if dirty input is passed
  const dirtyTask: CanvasTask = {
    kind: "canvas",
    id: "t-export",
    title: "京都秋季 3 日赏枫行程",
    input: "",
    note: "",
    mode: "openui",
    openuiProgram: `# mode: redraw\n${KYOTO_REDRAW_PROGRAM}`,
  };
  const payload = buildShareSnapshotPayload(dirtyTask);
  assert.equal(payload.title, "京都秋季 3 日赏枫行程");
  const html = generateShareSnapshotHtml(dirtyTask);
  assert.ok(!html.includes("# mode: redraw"));
  assert.ok(!html.includes("# mode: patch"));
  assert.ok(html.includes("京都秋季 3 日赏枫行程"));
});

// --- 3. Dual-Mode Streaming & Commit Engine (R87.2 + R87.4) ---

test("R87: patch mode keeps untouched blocks continuously and patches modified statements cleanly", () => {
  const streamedPatch = [
    "# mode: patch",
    'metrics = MetricBento([Metric("预算上限", "¥1,500"), Metric("候选机型", "3 款"), Metric("重点场景", "通勤降噪")])',
  ].join("\n");

  const merged = mergeLiveOpenUIStream(HEADPHONE_CANVAS, streamedPatch);
  assert.equal(merged.evolutionMode, "patch");
  assert.equal(merged.merged, true);
  assert.equal(merged.heldBase, false);
  assert.equal(merged.isRedesign, false);
  assert.ok(!merged.program.includes("# mode:"));
  assert.ok(merged.program.includes("¥1,500"));
  assert.ok(merged.program.includes("Sony WH-1000XM5"), "Untouched checklist must stay intact");
  assert.ok(merged.program.includes("优先比较佩戴舒适度"), "Untouched hero must stay intact");

  const applied = applyOpenUIPatch(HEADPHONE_CANVAS, streamedPatch, "patch");
  assert.equal(applied.merged, true);
  assert.ok(!applied.program.includes("# mode:"));
  assert.ok(applied.program.includes("¥1,500"));
  assert.ok(applied.program.includes("Sony WH-1000XM5"));
});

test("R87: redraw mode immediately clears old canvas, streams only new blocks once fresh root arrives, and commits zero orphan statements or stale state", () => {
  // Step A: Only `# mode: redraw\n` received -> old headphone canvas is cleared immediately (program === "")
  const stepCleared = mergeLiveOpenUIStream(HEADPHONE_CANVAS, "# mode: redraw\n");
  assert.equal(stepCleared.evolutionMode, "redraw");
  assert.equal(stepCleared.heldBase, false);
  assert.equal(stepCleared.isRedesign, true);
  assert.equal(stepCleared.program, "", "Redraw must clear old canvas immediately rather than holding base");

  const provCleared = buildProvisionalCanvasTask({
    rawStream: "# mode: redraw\n",
    surfaceId: "task-1",
    lang: "zh",
    fallbackTitle: "京都 3 日红叶行程",
    sourceLabel: "Codex",
    existingProgram: HEADPHONE_CANVAS,
    existingState: {
      $oldBudget: 2000,
      "hp-checks": { c1: true },
    },
  });
  assert.equal(provCleared.mode, "openui");
  assert.equal(provCleared.openuiProgram, "");
  assert.equal(provCleared.openuiState, undefined, "Old interactive state must not bleed into fresh redraw");

  // Step B: Incomplete `root = Canvas(` line still stays cleared (never leaks old headphone blocks!)
  const stepHalfRoot = mergeLiveOpenUIStream(
    HEADPHONE_CANVAS,
    '# mode: redraw\nroot = Canvas("京都秋季 3 日赏枫行程", [',
  );
  assert.equal(stepHalfRoot.evolutionMode, "redraw");
  assert.equal(stepHalfRoot.program, "");

  // Step C: Fresh `root = Canvas(...)` + first child arrives -> streams ONLY brand-new blocks!
  const partialFresh = [
    "# mode: redraw",
    'root = Canvas("京都秋季 3 日赏枫行程", [k_hero, k_days], "错峰古寺与红叶路线", "forest-sage")',
    'k_hero = Callout("建议按岚山 → 东山 → 哲学之道三天分区游览。", "行程总览", "info")',
  ].join("\n");
  const stepStreaming = mergeLiveOpenUIStream(HEADPHONE_CANVAS, partialFresh);
  assert.equal(stepStreaming.evolutionMode, "redraw");
  assert.equal(stepStreaming.program.includes("京都秋季 3 日赏枫行程"), true);
  assert.equal(stepStreaming.program.includes("岚山"), true);
  assert.equal(stepStreaming.program.includes("Sony WH-1000XM5"), false, "Zero old headphone statements may appear");
  assert.equal(stepStreaming.program.includes("# mode:"), false);

  // Step D: Full commit drops all old orphan statements and prunes stale $var & old widget state keys
  const appliedRedraw = applyOpenUIPatch(
    HEADPHONE_CANVAS,
    `# mode: redraw\n${KYOTO_REDRAW_PROGRAM}`,
    "redraw",
  );
  assert.equal(appliedRedraw.merged, false);
  assert.ok(!appliedRedraw.program.includes("# mode:"));
  assert.ok(!appliedRedraw.program.includes("Sony WH-1000XM5"));
  assert.ok(!appliedRedraw.program.includes("¥2,000"));
  assert.equal(extractOpenUIMeta(appliedRedraw.program).title, "京都秋季 3 日赏枫行程");

  const ws = blankWorkspace();
  const prevTask: CanvasTask = {
    kind: "canvas",
    id: "task-1",
    title: "降噪耳机选购对比",
    input: "",
    note: "",
    mode: "openui",
    openuiProgram: HEADPHONE_CANVAS,
    openuiState: {
      $oldBudget: 2000,
      "hp-checks": { c1: true },
      "kyoto-days": { d1: false },
    },
  };
  ws.tasks = [prevTask];
  ws.active = prevTask.id;

  const nextWs = commitCanvasToWorkspace({
    state: ws,
    fresh: false,
    text: "帮我改成京都秋季 3 日赏枫行程",
    canvasCommit: {
      mode: "openui",
      openuiProgram: `# mode: redraw\n${KYOTO_REDRAW_PROGRAM}`,
      title: "京都秋季 3 日赏枫行程",
      canvasMode: "redraw",
    },
    createdId: prevTask.id,
    fallbackTitle: "京都秋季 3 日赏枫行程",
  });
  const committed = nextWs.tasks[0] as CanvasTask;
  assert.equal(committed.mode, "openui");
  assert.equal(committed.title, "京都秋季 3 日赏枫行程");
  assert.ok(!committed.openuiProgram?.includes("# mode:"));
  assert.ok(!committed.openuiProgram?.includes("Sony WH-1000XM5"));
  assert.equal(committed.openuiState?.$oldBudget, undefined, "Stale $var must be pruned on redraw");
  assert.equal(committed.openuiState?.["hp-checks"], undefined, "Unused old widget state must be pruned on redraw");
});

// --- 4. Cross-Mode Transitions: OpenUI <-> Markdown Redraws ---

test("R87: OpenUI <-> Markdown cross-mode redraws clear old surface cleanly while patch Markdown preserves OpenUI canvas", () => {
  const ws = blankWorkspace();
  const existingOpenUI: CanvasTask = {
    kind: "canvas",
    id: "task-cross",
    title: "降噪耳机选购对比",
    input: "",
    note: "",
    mode: "openui",
    openuiProgram: HEADPHONE_CANVAS,
    openuiState: { "hp-checks": { c1: true } },
  };
  ws.tasks = [existingOpenUI];
  ws.active = existingOpenUI.id;

  // OpenUI -> Markdown with `# mode: redraw` clears openuiProgram & openuiState cleanly
  const mdRedrawRaw = "# mode: redraw\n# 一页式备忘录\n\n这里是全新纯文本 Markdown 总结。";
  const classified = classifyStreamedOutput(mdRedrawRaw);
  assert.equal(classified.kind, "markdown");
  assert.equal(classified.evolutionMode, "redraw");
  assert.ok(!classified.markdown?.includes("# mode:"));

  const provMdRedraw = buildProvisionalCanvasTask({
    rawStream: mdRedrawRaw,
    surfaceId: existingOpenUI.id,
    lang: "zh",
    fallbackTitle: "一页式备忘录",
    sourceLabel: "Codex",
    existingProgram: HEADPHONE_CANVAS,
    existingState: existingOpenUI.openuiState,
  });
  assert.equal(provMdRedraw.mode, "markdown");
  assert.equal(provMdRedraw.openuiProgram, undefined);
  assert.ok(provMdRedraw.markdown?.includes("全新纯文本 Markdown 总结"));
  assert.ok(!provMdRedraw.markdown?.includes("# mode:"));

  const afterMdRedraw = commitCanvasToWorkspace({
    state: ws,
    fresh: false,
    text: "帮我彻底改写成一页纯文本备忘录",
    canvasCommit: {
      mode: "markdown",
      markdown: mdRedrawRaw,
      title: "一页式备忘录",
      canvasMode: "redraw",
    },
    createdId: existingOpenUI.id,
    fallbackTitle: "一页式备忘录",
  });
  const committedMd = afterMdRedraw.tasks[0] as CanvasTask;
  assert.equal(committedMd.mode, "markdown");
  assert.equal(committedMd.openuiProgram, undefined);
  assert.equal(committedMd.openuiState, undefined);
  assert.ok(!committedMd.markdown?.includes("# mode:"));

  // Markdown -> OpenUI redraw transitions back cleanly to interactive OpenUI canvas
  const afterBackToOpenUI = commitCanvasToWorkspace({
    state: afterMdRedraw,
    fresh: false,
    text: "再改回京都赏枫交互画布",
    canvasCommit: {
      mode: "openui",
      openuiProgram: `# mode: redraw\n${KYOTO_REDRAW_PROGRAM}`,
      title: "京都秋季 3 日赏枫行程",
      canvasMode: "redraw",
    },
    createdId: existingOpenUI.id,
    fallbackTitle: "京都秋季 3 日赏枫行程",
  });
  const committedOpenUI = afterBackToOpenUI.tasks[0] as CanvasTask;
  assert.equal(committedOpenUI.mode, "openui");
  assert.ok(committedOpenUI.openuiProgram?.includes("京都秋季 3 日赏枫行程"));
  assert.equal(committedOpenUI.markdown, undefined);
});

// --- 5. StreamOpCollector Early `canvas_mode` SSE + Commit `canvasMode` + Snapshot Gating ---

test("R87: StreamOpCollector emits early canvas_mode SSE, strips directive on commit, and gates proactiveSnapshotTitle on enableSnapshots", () => {
  const runStream = (chunks: string[], enableSnapshots?: boolean) => {
    const events: StreamEvent[] = [];
    const cmd: Command = {
      text: "帮我改成京都秋季 3 日赏枫行程",
      lang: "zh",
      provider: "codex",
      today: "2026-12-30",
      activePlan: null,
      activeList: null,
      plans: [],
      lists: [],
      openuiContext: { program: HEADPHONE_CANVAS },
      ...(enableSnapshots ? { enableSnapshots: true } : {}),
    };
    const ctx = {
      runId: "run-r87",
      surfaceId: "task-1",
      baseRevision: 1,
      lang: "zh" as const,
      signal: new AbortController().signal,
    };
    const session = createStreamSession({
      runId: ctx.runId,
      surfaceId: ctx.surfaceId,
      baseRevision: ctx.baseRevision,
      lang: "zh",
      mode: "create",
    });
    const collector = new StreamOpCollector("codex", cmd, ctx, (ev) => {
      events.push(ev);
      const res = applyStreamEvent(session, ev);
      assert.equal(res.accepted, true, `Stream event ${ev.type} must be accepted by StreamSession`);
    });
    for (const chunk of chunks) {
      collector.pushText(chunk);
    }
    collector.finish();
    return { events, session };
  };

  // Case A: Chunked `# mode: redraw` with enableSnapshots omitted (default false)
  const redrawDefault = runStream([
    "# mode: red",
    "raw\n",
    'root = Canvas("京都秋季 3 日赏枫行程", [k_hero, k_days], "错峰古寺与红叶路线", "forest-sage")\n',
    'k_hero = Callout("建议按岚山 → 东山 → 哲学之道三天分区游览。", "行程总览", "info")\n',
    'k_days = Checklist("kyoto-days", [CheckItem("d1", "Day 1 岚山竹林", "07:30")], "每日核心节点")',
  ]);
  const modeEvents = redrawDefault.events.filter((e) => e.type === "canvas_mode");
  assert.equal(modeEvents.length, 1);
  assert.equal(modeEvents[0].type === "canvas_mode" && modeEvents[0].mode, "redraw");
  assert.equal(redrawDefault.session.canvasMode, "redraw");
  assert.equal(redrawDefault.session.committedCanvasMode, "redraw");
  assert.ok(!redrawDefault.session.committedOpenUIProgram?.includes("# mode:"));
  assert.ok(!redrawDefault.session.committedOpenUIProgram?.includes("Sony WH-1000XM5"));
  assert.equal(redrawDefault.session.committedEvolutionMode, "morph");
  assert.equal(
    redrawDefault.session.committedProactiveSnapshotTitle,
    undefined,
    "enableSnapshots defaults to false so no proactive snapshot title is emitted",
  );

  // Case B: Redraw with enableSnapshots: true attaches proactiveSnapshotTitle
  const redrawWithSnap = runStream(
    [`# mode: redraw\n${KYOTO_REDRAW_PROGRAM}`],
    true,
  );
  assert.equal(redrawWithSnap.session.committedCanvasMode, "redraw");
  assert.equal(redrawWithSnap.session.committedEvolutionMode, "morph");
  assert.ok(redrawWithSnap.session.committedProactiveSnapshotTitle);

  // Case C: Patch mode emits canvas_mode: "patch" and merges with base program
  const patchRun = runStream([
    "# mode: pat",
    'ch\nmetrics = MetricBento([Metric("预算上限", "¥1,500")])',
  ]);
  const patchModeEvents = patchRun.events.filter((e) => e.type === "canvas_mode");
  assert.equal(patchModeEvents.length, 1);
  assert.equal(patchModeEvents[0].type === "canvas_mode" && patchModeEvents[0].mode, "patch");
  assert.equal(patchRun.session.committedCanvasMode, "patch");
  assert.ok(patchRun.session.committedOpenUIProgram?.includes("¥1,500"));
  assert.ok(patchRun.session.committedOpenUIProgram?.includes("Sony WH-1000XM5"));
  assert.ok(!patchRun.session.committedOpenUIProgram?.includes("# mode:"));
  assert.equal(patchRun.session.committedEvolutionMode, "refine");
});

// --- 6. Always-On Timeline Checkpoints vs. Opt-In Pre-Redraw Snapshot Gating ---

test("R87: commitRun always records lossless checkpoints on redraw, while pre-redraw named PA snapshot is strictly gated by enableSnapshots", () => {
  const makePair = () => {
    const base = blankWorkspace();
    const prevTask: CanvasTask = {
      kind: "canvas",
      id: "task-r87",
      title: "降噪耳机选购对比",
      input: "",
      note: "",
      mode: "openui",
      openuiProgram: HEADPHONE_CANVAS,
    };
    base.tasks = [prevTask];
    base.active = prevTask.id;

    const result = commitCanvasToWorkspace({
      state: structuredClone(base),
      fresh: false,
      text: "帮我彻底改画京都秋季 3 日赏枫行程",
      canvasCommit: {
        mode: "openui",
        openuiProgram: KYOTO_REDRAW_PROGRAM,
        title: "京都秋季 3 日赏枫行程",
        canvasMode: "redraw",
      },
      createdId: prevTask.id,
      fallbackTitle: "京都秋季 3 日赏枫行程",
    });

    const job: Job = {
      id: "job-redraw",
      text: "帮我彻底改画京都秋季 3 日赏枫行程",
      source: prevTask.id,
      mode: "codex",
    };

    const evolutionMeta = {
      mode: "morph" as const,
      proactiveSnapshotTitle: "降噪耳机选购对比",
      proactiveSnapshotNote: "彻底重绘画布前由 PA 自动保存",
    };

    return { base, result, job, evolutionMeta };
  };

  // Default: enableSnapshots = false -> 0 named snapshots, lossless checkpoints preserved!
  const pairDefault = makePair();
  const committedDefault = commitRun(
    structuredClone(pairDefault.base),
    pairDefault.base,
    pairDefault.result,
    pairDefault.job,
    pairDefault.evolutionMeta,
    { enableSnapshots: false },
  );
  const taskDefault = committedDefault.tasks[0];
  assert.equal(getTaskSnapshots(taskDefault).length, 0);
  assert.equal(taskDefault.lastPaAutoSnapshot, undefined);
  assert.ok(
    (taskDefault.checkpoints?.length ?? 0) >= 2,
    "Lossless checkpoints must still capture both Turn 1 headphone state and Turn 2 Kyoto redraw state",
  );
  const firstCp = taskDefault.checkpoints?.[0];
  assert.equal(firstCp?.snapshot.kind, "canvas");
  assert.ok(
    firstCp?.snapshot.kind === "canvas" &&
      String(firstCp.snapshot.openuiProgram ?? "").includes("Sony WH-1000XM5"),
  );

  // Opt-in: enableSnapshots = true -> auto-saves pre-redraw named PA snapshot + lossless checkpoints!
  const pairOptIn = makePair();
  const committedOptIn = commitRun(
    structuredClone(pairOptIn.base),
    pairOptIn.base,
    pairOptIn.result,
    pairOptIn.job,
    pairOptIn.evolutionMeta,
    { enableSnapshots: true },
  );
  const taskOptIn = committedOptIn.tasks[0];
  assert.equal(getTaskSnapshots(taskOptIn).length, 1);
  assert.equal(taskOptIn.lastPaAutoSnapshot?.title, "降噪耳机选购对比");
  assert.ok((taskOptIn.checkpoints?.length ?? 0) >= 2);
});
