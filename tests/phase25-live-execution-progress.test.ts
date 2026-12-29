import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  buildBoundedExecutionTrace,
  computeHighlightOverlayBox,
  countMeaningfulActivitySteps,
  deriveSidebarTaskMicroStatus,
  sanitizeActivityText,
  shouldPersistExecutionTrace,
  upsertActivityStep,
  type ActivityStep,
  type ComputerUseLiveSnapshot,
} from "../src/liveActivity.ts";
import {
  applyStreamEvent,
  createStreamSession,
} from "../src/ui/stream.ts";
import {
  humanizeToolName,
  progressUpdateToActivityStep,
  translateAcpUpdateToActivityStep,
  translateCodexNotificationToActivityStep,
} from "../bridge/activityTranslator.ts";
import {
  ComputerUseController,
  MockComputerUseDriver,
  registerComputerUseMcpTools,
  classifyComputerUseAction,
} from "../bridge/computerUse/index.ts";
import {
  registerExecutionPolicyClassifier,
  type ActionClassificationRequest,
} from "../bridge/executionPolicy.ts";
import {
  registerHostActionDriver,
  TaskExecutionRegistry,
} from "../bridge/taskRunner.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";
import {
  blankWorkspace,
  UNAPP_WORKSPACE_SCHEMA_VERSION,
  type CanvasTask,
  type Task,
} from "../src/model.ts";
import { generateShareSnapshotHtml } from "../src/shareSnapshot.ts";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

test("Phase 25: Activity translator & sanitizer cleanly translate Codex, ACP, and research progress with zero raw JSON or internal marker leaks", () => {
  // 1. Codex reasoning summary delta strips internal markers & secrets
  const codexReason = translateCodexNotificationToActivityStep(
    "item/reasoning/summaryTextDelta",
    {
      itemId: "rs_1",
      delta:
        "Comparing hotel proximity <!--unapp-meta {\"secret\":1} --> Bearer sk-live-secret1234567890 and transit times root = Canvas(\"x\", [])",
    },
    "en",
    1000,
  );
  assert.ok(codexReason);
  assert.equal(codexReason.kind, "reasoning");
  assert.equal(codexReason.status, "running");
  assert.ok(codexReason.detail?.includes("Comparing hotel proximity"));
  assert.ok(!codexReason.detail?.includes("unapp-meta"));
  assert.ok(!codexReason.detail?.includes("sk-live-secret"));
  assert.ok(!codexReason.detail?.includes("root = Canvas"));

  // 2. Codex MCP tool call -> humanized Computer Use step
  const codexMcp = translateCodexNotificationToActivityStep(
    "item/completed",
    {
      item: {
        id: "mcp_42",
        type: "mcpToolCall",
        server: "unapp-computer-use",
        tool: "computer_inspect_window",
        status: "completed",
        arguments: { app: "Notes" },
      },
    },
    "zh",
    2000,
  );
  assert.ok(codexMcp);
  assert.equal(codexMcp.kind, "computer_use");
  assert.equal(codexMcp.status, "done");
  assert.equal(codexMcp.title, "检查窗口控件结构");
  assert.equal(codexMcp.detail, "Notes");
  assert.ok(codexMcp.chips?.includes("unapp-computer-use"));

  // 3. Codex webSearch, fileChange, commandExecution
  const codexWeb = translateCodexNotificationToActivityStep(
    "item/started",
    { item: { id: "ws_1", type: "webSearch", query: "Kyoto autumn weather" } },
    "en",
    2500,
  );
  assert.equal(codexWeb?.kind, "research");
  assert.equal(codexWeb?.detail, "Kyoto autumn weather");

  const codexFile = translateCodexNotificationToActivityStep(
    "item/completed",
    { item: { id: "fc_1", type: "fileChange", changes: [{ path: "a.md" }, { path: "b.md" }] } },
    "en",
    2600,
  );
  assert.equal(codexFile?.kind, "file");
  assert.ok(codexFile?.chips?.includes("2 files"));

  // 4. Raw JSON blob sanitizer returns empty string instead of leaking JSON
  assert.equal(
    sanitizeActivityText('{"intent":{"action":"design","spec":{}}}'),
    "",
  );
  assert.equal(
    sanitizeActivityText(
      "Frame /api/computer-use/screenshots/cu_frame_abc12345 ready",
    ),
    "Frame ready",
  );

  // 5. ACP agent_thought_chunk, tool_call, tool_call_update, plan
  const acpThought = translateAcpUpdateToActivityStep(
    {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Checking local CSV columns before plotting" },
    },
    "en",
    3000,
  );
  assert.equal(acpThought?.kind, "reasoning");
  assert.equal(acpThought?.detail, "Checking local CSV columns before plotting");

  const acpTool = translateAcpUpdateToActivityStep(
    {
      sessionUpdate: "tool_call_update",
      toolCallId: "tc_9",
      title: "read_excerpt",
      status: "completed",
      locations: [{ path: "q2.csv" }],
    },
    "en",
    3500,
  );
  assert.equal(acpTool?.kind, "file");
  assert.equal(acpTool?.title, "Reading local files");
  assert.equal(acpTool?.status, "done");
  assert.ok(acpTool?.chips?.includes("1 location"));

  const acpPlan = translateAcpUpdateToActivityStep(
    {
      sessionUpdate: "plan",
      entries: [
        { content: "Gather weather", status: "completed" },
        { content: "Compare top cafes", status: "in_progress" },
      ],
    },
    "zh",
    3600,
  );
  assert.equal(acpPlan?.kind, "plan");
  assert.equal(acpPlan?.detail, "Compare top cafes");
  assert.ok(acpPlan?.chips?.includes("共 2 步"));

  // 6. Research progress update preserves concrete chips & findings
  const resStep = progressUpdateToActivityStep(
    {
      id: "research:sources",
      stage: "guides",
      kind: "research",
      status: "done",
      label: "Collected 6 reference sources",
      labelZh: "已检索 6 篇参考来源",
      detail: "Top cafes near Jing'an Temple",
      detailZh: "静安寺周边高分咖啡馆合集",
      chips: ["6 sources", "xiaohongshu.com"],
      chipsZh: ["6 个来源", "xiaohongshu.com"],
      startedAt: 1000,
      finishedAt: 2200,
    },
    "zh",
    2200,
  );
  assert.equal(resStep.title, "已检索 6 篇参考来源");
  assert.equal(resStep.durationMs, 1200);
  assert.deepEqual(resStep.chips, ["6 个来源", "xiaohongshu.com"]);
  assert.equal(humanizeToolName("computer_act", "en").kind, "computer_use");
});

test("Phase 25: computeHighlightOverlayBox handles window-relative, screen-absolute, normalized, Retina 2x scaling, and clamping", () => {
  // 1. Screen-absolute coordinates from MockComputerUseDriver / macOS AX
  // Window: { x: 80, y: 70, width: 920, height: 640 }, Draft Editor: { x: 360, y: 140, width: 580, height: 340 }
  const screenBox = computeHighlightOverlayBox({
    targetBounds: { x: 360, y: 140, width: 580, height: 340 },
    windowBounds: { x: 80, y: 70, width: 920, height: 640 },
    frameWidth: 640,
    frameHeight: 390,
  });
  assert.ok(screenBox);
  assert.equal(screenBox.leftPct, 30.43); // (360-80)/920 * 100
  assert.equal(screenBox.topPct, 10.94);  // (140-70)/640 * 100
  assert.equal(screenBox.widthPct, 63.04); // 580/920 * 100
  assert.equal(screenBox.heightPct, 53.13); // 340/640 * 100

  // 2. Retina 2x frame (1840x1280) with same logical windowBounds produces IDENTICAL percentages
  const retinaBox = computeHighlightOverlayBox({
    targetBounds: { x: 360, y: 140, width: 580, height: 340 },
    windowBounds: { x: 80, y: 70, width: 920, height: 640 },
    frameWidth: 1840,
    frameHeight: 1280,
  });
  assert.deepEqual(retinaBox, screenBox);

  // 3. Window-relative coordinates (x < windowBounds.x)
  const relBox = computeHighlightOverlayBox({
    targetBounds: { x: 20, y: 30, width: 200, height: 50 },
    windowBounds: { x: 100, y: 100, width: 1000, height: 500 },
  });
  assert.deepEqual(relBox, {
    leftPct: 2,
    topPct: 6,
    widthPct: 20,
    heightPct: 10,
  });

  // 4. Normalized 0..1 coordinates
  const normBox = computeHighlightOverlayBox({
    targetBounds: { x: 0.25, y: 0.5, width: 0.3, height: 0.1 },
  });
  assert.deepEqual(normBox, {
    leftPct: 25,
    topPct: 50,
    widthPct: 30,
    heightPct: 10,
  });

  // 5. Out-of-bounds clamping guarantees box stays strictly inside [0, 100]
  const clamped = computeHighlightOverlayBox({
    targetBounds: { x: 980, y: 630, width: 300, height: 200 },
    windowBounds: { x: 0, y: 0, width: 1000, height: 640 },
  });
  assert.ok(clamped);
  assert.ok(clamped.leftPct <= 96);
  assert.ok(clamped.topPct <= 96);
  assert.ok(clamped.leftPct + clamped.widthPct <= 100);
  assert.ok(clamped.topPct + clamped.heightPct <= 100);

  // 6. Zero/invalid dimensions return null
  assert.equal(
    computeHighlightOverlayBox({
      targetBounds: { x: 10, y: 10, width: 0, height: 20 },
      windowBounds: { x: 0, y: 0, width: 800, height: 600 },
    }),
    null,
  );
});

test("Phase 25: StreamSession accepts activity_step & computer_use_live events and ComputerUseController broadcasts live snapshots to TaskExecutionRegistry", async () => {
  const registry = new TaskExecutionRegistry();
  const driver = new MockComputerUseDriver();
  const cuConfig = {
    enabled: true,
    scopeMode: "allowlist" as const,
    allowedApps: ["Notes", "WeChat", "Safari"],
    approvalMode: "terminal_only" as const,
  };
  const controller = new ComputerUseController({
    driver,
    getConfig: () => cuConfig,
    taskRegistry: registry,
  });

  const liveSnapshots: ComputerUseLiveSnapshot[] = [];
  const unsubCu = controller.subscribe((snap) => liveSnapshots.push(snap));

  const inspected = await controller.inspectWindow({
    app: "Notes",
    taskId: "task_notes_live",
  });
  assert.ok(inspected.frame?.url.startsWith("/api/computer-use/screenshots/"));
  assert.ok(liveSnapshots.length >= 1);
  assert.equal(liveSnapshots.at(-1)?.appName, "Notes");
  assert.ok(liveSnapshots.at(-1)?.windowBounds?.width === 920);
  assert.ok(liveSnapshots.at(-1)?.targetElement?.bounds);

  const act = await controller.performAction({
    action: "set_value",
    app: "Notes",
    windowId: "win_notes_1",
    elementIndex: 1,
    elementLabel: "Draft Editor",
    value: "Updated Q2 agenda from Phase 25 test",
    sessionId: inspected.session.sessionId,
    taskId: "task_notes_live",
  });
  assert.equal(act.ok, true);
  assert.equal(act.verification, "verified");

  const latestSnap = liveSnapshots.at(-1)!;
  assert.equal(latestSnap.targetElement?.label, "Draft Editor");
  assert.equal(latestSnap.targetElement?.actionLabel, "Type");
  assert.ok(latestSnap.targetElement?.bounds);
  assert.ok(latestSnap.recentActions.length >= 2);

  // Verify TaskExecutionRegistry mirrors activitySteps & computerUseSnapshot for reload hydration
  const runs = registry.listRuns({ taskId: "task_notes_live" });
  assert.equal(runs.length, 1);
  assert.ok(runs[0].activitySteps.length >= 2);
  assert.equal(runs[0].computerUseSnapshot?.sessionId, inspected.session.sessionId);

  // Verify StreamSession applies activity_step & computer_use_live cleanly
  const session = createStreamSession({
    runId: "run-p25",
    surfaceId: "task_notes_live",
    baseRevision: 0,
    lang: "en",
  });
  const r1 = applyStreamEvent(session, {
    type: "activity_step",
    runId: "run-p25",
    surfaceId: "task_notes_live",
    baseRevision: 0,
    seq: 1,
    step: runs[0].activitySteps[0],
  });
  assert.equal(r1.accepted, true);
  const r2 = applyStreamEvent(session, {
    type: "computer_use_live",
    runId: "run-p25",
    surfaceId: "task_notes_live",
    baseRevision: 0,
    seq: 2,
    snapshot: latestSnap,
  });
  assert.equal(r2.accepted, true);
  assert.equal(session.activitySteps.length, 1);
  assert.equal(session.computerUseSnapshot?.appName, "Notes");

  unsubCu();
  controller.dispose();
  registry.dispose();
});

test("Phase 25: Built-in Computer Use MCP server forwards live inspect/act & Tier 2 proposals to internal loopback bridge", async () => {
  const registry = new TaskExecutionRegistry();
  const driver = new MockComputerUseDriver();
  const cuConfig = {
    enabled: true,
    scopeMode: "allowlist" as const,
    allowedApps: ["WeChat", "Notes"],
    approvalMode: "terminal_only" as const,
  };
  const controller = new ComputerUseController({
    driver,
    getConfig: () => cuConfig,
    taskRegistry: registry,
  });
  const unregPolicy = registerExecutionPolicyClassifier((req: ActionClassificationRequest) =>
    classifyComputerUseAction(req, cuConfig),
  );
  const unregDriver = registerHostActionDriver(
    "computer_use.",
    controller.createHostActionDriver(),
  );

  const internalToken = "tok_internal_phase25_test_123456";
  const observedSnapshots: ComputerUseLiveSnapshot[] = [];
  const unsub = controller.subscribe((s) => observedSnapshots.push(s));

  // Minimal loopback HTTP server mimicking bridge/preview.ts Computer Use routes
  const server = createServer(async (req, res) => {
    if (req.headers["x-unapp-internal-token"] !== internalToken) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "forbidden" }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const body = chunks.length
      ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>)
      : {};

    const url = req.url || "/";
    if (url.startsWith("/api/computer-use/inspect")) {
      const inspected = await controller.inspectWindow({
        app: String(body.app || ""),
        taskId: String(body.taskId || "default"),
        runId: typeof body.runId === "string" ? body.runId : undefined,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, ...inspected }));
      return;
    }
    if (url.startsWith("/api/computer-use/act")) {
      const action = String(body.action || "");
      const taskId = String(body.taskId || "default");
      const mut = await registry.submitMutation({
        taskId,
        runId: typeof body.runId === "string" ? body.runId : undefined,
        toolName: `computer_use.${action}`,
        args: body,
      });
      if (mut.status === "requires_approval") {
        const sess = controller.ensureSession({
          sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
          taskId,
          runId: mut.run.runId,
          appName: String(body.app || "Desktop"),
          status: "waiting_approval",
          pendingProposalId: mut.proposal.proposalId,
          note: mut.proposal.summary,
          emitUpdate: true,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            status: "requires_approval",
            tier: 2,
            proposal: mut.proposal,
            session: sess,
          }),
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, ...mut }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  try {
    const mcpServer = new McpServer({ name: "unapp-cu-test", version: "1.0.0" });
    registerComputerUseMcpTools(mcpServer, {
      env: {
        ...process.env,
        UNAPP_INTERNAL_BRIDGE_URL: `http://127.0.0.1:${port}`,
        UNAPP_INTERNAL_BRIDGE_TOKEN: internalToken,
        UNAPP_ACTIVE_TASK_ID: "task_mcp_live",
        UNAPP_ACTIVE_RUN_ID: "run_mcp_live",
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(serverTransport);
    const mcpClient = new Client({ name: "test-agent", version: "1.0.0" });
    await mcpClient.connect(clientTransport);

    // 1. Inspect WeChat via MCP -> live bridge emits computer_use_live with frameUrl & bounds
    const inspectRes = await mcpClient.callTool({
      name: "computer_inspect_window",
      arguments: { app: "WeChat" },
    });
    assert.ok(!inspectRes.isError);
    const inspectData = inspectRes.structuredContent as Record<string, unknown>;
    const sessionObj = inspectData.session as { sessionId: string };
    assert.ok(sessionObj?.sessionId);
    assert.ok(observedSnapshots.some((s) => s.taskId === "task_mcp_live" && s.frameUrl));

    // 2. Tier 1 draft fill via MCP -> executes live & updates targetElement
    const draftRes = await mcpClient.callTool({
      name: "computer_act",
      arguments: {
        action: "set_value",
        app: "WeChat",
        elementIndex: 1,
        elementLabel: "Message input",
        value: "Live MCP bridge draft",
        sessionId: sessionObj.sessionId,
      },
    });
    assert.ok(!draftRes.isError);
    const draftData = draftRes.structuredContent as Record<string, unknown>;
    assert.equal(draftData.verification, "verified");
    assert.equal(observedSnapshots.at(-1)?.targetElement?.label, "Message input");

    // 3. Tier 2 Send Message via MCP -> returns real server proposalId & broadcasts waiting_approval!
    const sendRes = await mcpClient.callTool({
      name: "computer_act",
      arguments: {
        action: "click_element",
        app: "WeChat",
        elementIndex: 3,
        elementLabel: "Send Message",
        sessionId: sessionObj.sessionId,
      },
    });
    assert.ok(!sendRes.isError);
    const sendData = sendRes.structuredContent as {
      status?: string;
      proposal?: { proposalId: string };
    };
    assert.equal(sendData.status, "requires_approval");
    assert.ok(sendData.proposal?.proposalId.startsWith("prop_"));
    assert.equal(observedSnapshots.at(-1)?.status, "waiting_approval");
    assert.equal(
      observedSnapshots.at(-1)?.pendingProposalId,
      sendData.proposal?.proposalId,
    );

    await mcpClient.close();
  } finally {
    unsub();
    unregPolicy();
    unregDriver();
    controller.dispose();
    registry.dispose();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Phase 25: Minimum-Sufficient executionTrace persistence in Schema v3 SQLite, sidebar micro-status & HTML share privacy scrubbing", () => {
  // 1. Minimum-Sufficient rule: single-step pure Q&A does NOT persist executionTrace
  const trivialSteps: ActivityStep[] = [
    {
      id: "understand",
      kind: "plan",
      title: "Understanding request…",
      status: "done",
      startedAt: 1000,
      finishedAt: 1100,
    },
    {
      id: "synthesize",
      kind: "synthesis",
      title: "Generating response…",
      status: "done",
      startedAt: 1100,
      finishedAt: 1600,
    },
  ];
  assert.equal(countMeaningfulActivitySteps(trivialSteps), 0);
  assert.equal(shouldPersistExecutionTrace(trivialSteps, null), false);

  // 2. Multi-step research + synthesis DOES persist executionTrace
  let richSteps: ActivityStep[] = [];
  richSteps = upsertActivityStep(richSteps, {
    id: "research:weather",
    kind: "research",
    title: "Weather checked for Shanghai",
    status: "done",
    detail: "16°C–22°C · Cloudy",
    chips: ["16°C–22°C", "Cloudy"],
    startedAt: 1000,
    finishedAt: 1800,
  });
  richSteps = upsertActivityStep(richSteps, {
    id: "research:sources",
    kind: "research",
    title: "Collected 6 reference sources",
    status: "done",
    detail: "Top spots /api/computer-use/screenshots/cu_frame_leak9999 Bearer sk-secret12345678",
    chips: ["6 sources", "xiaohongshu.com"],
    startedAt: 1000,
    finishedAt: 2400,
  });
  assert.equal(shouldPersistExecutionTrace(richSteps, null), true);

  const trace = buildBoundedExecutionTrace({
    steps: richSteps,
    computerUse: {
      sessionId: "cu_sess_99",
      taskId: "task_trace_1",
      appName: "Notes",
      windowTitle: "Notes — Weekly Sync",
      status: "completed",
      frameUrl: "/api/computer-use/screenshots/cu_frame_private001",
      recentActions: [
        {
          id: "a1",
          label: "Type Draft Editor",
          detail: "Verified read-back",
          verification: "verified",
          status: "done",
          at: 2000,
        },
      ],
    },
    startedAt: 1000,
    completedAt: 3200,
  });
  assert.equal(trace.totalDurationMs, 2200);
  assert.equal(trace.steps.length, 2);
  assert.ok(!JSON.stringify(trace).includes("cu_frame_private001"));
  assert.ok(!JSON.stringify(trace).includes("cu_frame_leak9999"));
  assert.ok(!JSON.stringify(trace).includes("sk-secret12345678"));
  assert.equal(trace.computerUseSummary?.verifiedCount, 1);

  // 3. Persist CanvasTask with executionTrace through Schema v3 SQLite roundtrip
  const tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase25-db-"));
  const dbPath = join(tmpDir, "workspace.sqlite");
  try {
    const db = new WorkspaceDatabase(dbPath);
    const ws = blankWorkspace();
    const canvasTask: CanvasTask & Task = {
      kind: "canvas",
      id: "task_trace_1",
      title: "Shanghai Weekend Plan",
      input: "",
      note: "",
      mode: "markdown",
      markdown: "# Shanghai Weekend Plan\n\nAll set.",
      executionTrace: trace,
    };
    ws.schemaVersion = UNAPP_WORKSPACE_SCHEMA_VERSION;
    ws.tasks = [canvasTask];
    ws.active = canvasTask.id;
    const written = db.writeState({ workspace: ws });
    assert.equal(written.ok, true);

    const reloaded = db.readState();
    const savedTasks = (reloaded.workspace?.tasks ?? []) as Array<CanvasTask & Task>;
    assert.equal(savedTasks.length, 1);
    assert.equal(savedTasks[0].executionTrace?.steps.length, 2);
    assert.equal(savedTasks[0].executionTrace?.computerUseSummary?.appName, "Notes");
    db.close();

    // 4. HTML share export strips private screenshots & secrets even if injected
    const poisonedTask: CanvasTask & Task = {
      ...canvasTask,
      executionTrace: {
        ...trace,
        steps: [
          ...trace.steps,
          {
            id: "injected",
            kind: "computer_use",
            title: "Captured /api/computer-use/screenshots/cu_frame_poison123",
            status: "done",
            detail: "Token Bearer sk-poisonedtoken999999",
            startedAt: 2000,
            finishedAt: 2100,
          },
        ],
      },
    };
    const html = generateShareSnapshotHtml(poisonedTask, { language: "en" });
    assert.ok(!html.includes("/api/computer-use/screenshots/"));
    assert.ok(!html.includes("cu_frame_poison123"));
    assert.ok(!html.includes("sk-poisonedtoken999999"));
    assert.ok(html.includes("Execution trace"));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. Sidebar micro-status derivation
  const cuRunning = deriveSidebarTaskMicroStatus({
    lang: "zh",
    isRunning: true,
    computerUse: {
      sessionId: "cu_1",
      appName: "Notes",
      status: "active",
      targetElement: { label: "草稿", actionLabel: "填入" },
      recentActions: [],
    },
    startedAt: 1000,
    now: 13_000,
  });
  assert.equal(cuRunning?.tone, "running");
  assert.equal(cuRunning?.text, "正在操作 Notes · 填入 草稿 (00:12)");

  const approvalMicro = deriveSidebarTaskMicroStatus({
    lang: "zh",
    isRunning: false,
    pendingApprovalCount: 1,
  });
  assert.equal(approvalMicro?.tone, "approval");
  assert.equal(approvalMicro?.text, "等待你确认关键动作");

  const takeoverMicro = deriveSidebarTaskMicroStatus({
    lang: "en",
    isRunning: false,
    computerUse: {
      sessionId: "cu_2",
      appName: "Safari",
      status: "takeover",
      recentActions: [],
    },
  });
  assert.equal(takeoverMicro?.tone, "takeover");
  assert.equal(takeoverMicro?.text, "Taken over · Ready to resume");

  const idleMicro = deriveSidebarTaskMicroStatus({
    lang: "en",
    isRunning: false,
    runStatus: "completed",
  });
  assert.equal(idleMicro, null);
});
