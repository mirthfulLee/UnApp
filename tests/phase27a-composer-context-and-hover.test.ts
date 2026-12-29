import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { test } from "node:test";
import {
  DEFAULT_SHOW_CONTEXT_USAGE,
  SHOW_CONTEXT_USAGE_KEY,
  readShowContextUsage,
  writeShowContextUsage,
} from "../src/powerPrefs.ts";
import {
  formatCompactTokens,
  resolveContextRingState,
  resolveDefaultContextWindow,
  ringTone,
} from "../src/contextUsageRingModel.ts";
import {
  isElementHorizontallyTruncated,
  shouldShowComposerRequestPreview,
} from "../src/composerRequestPreview.ts";
import {
  ensureStreamCommitContext,
  estimateTextTokens,
  estimateTurnContextTokens,
} from "../bridge/contextMeter.ts";
import { privateBridge } from "../bridge/preview.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";
import {
  SseLineParser,
  applyStreamEvent,
  createStreamSession,
  streamEventSchema,
} from "../src/ui/stream.ts";
import { blankWorkspace, type Task } from "../src/model.ts";
import type { Command } from "../src/protocol.ts";
import { commitCanvasToWorkspace } from "../src/openui/runtime.ts";

function makeMemoryStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function makeSampleCommand(overrides: Partial<Command> = {}): Command {
  return {
    lang: "zh",
    provider: "codex",
    text: "帮我规划一个周末寿喜烧火锅备菜与预算清单",
    today: "2026-12-29",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
    ...overrides,
  };
}

// --- R83: showContextUsage default ON & storage hydration ---

test("R83: showContextUsage defaults to true on fresh workspaces and respects explicit opt-out", () => {
  assert.equal(DEFAULT_SHOW_CONTEXT_USAGE, true);

  const storage = makeMemoryStorage();
  // Unset fresh workspace -> default ON
  assert.equal(readShowContextUsage(storage), true);
  assert.equal(readShowContextUsage(null), true);

  // User explicitly toggles OFF -> persisted as "0", reads false
  writeShowContextUsage(false, storage);
  assert.equal(storage.getItem(SHOW_CONTEXT_USAGE_KEY), "0");
  assert.equal(readShowContextUsage(storage), false);

  // User toggles back ON -> persisted as "1", reads true
  writeShowContextUsage(true, storage);
  assert.equal(storage.getItem(SHOW_CONTEXT_USAGE_KEY), "1");
  assert.equal(readShowContextUsage(storage), true);
});

// --- R83: ContextUsageRing all-state thresholds (0%, 1-74%, 75-89%, >=90%) ---

test("R83: ContextUsageRing renders 0% fresh state and accurate tone thresholds across 1-74%, 75-89%, >=90%", () => {
  assert.equal(formatCompactTokens(0), "0");
  assert.equal(formatCompactTokens(850), "850");
  assert.equal(formatCompactTokens(24_000), "24k");
  assert.equal(formatCompactTokens(24_500), "24.5k");
  assert.equal(formatCompactTokens(200_000), "200k");
  assert.equal(formatCompactTokens(1_000_000), "1M");

  assert.equal(resolveDefaultContextWindow("claude", "claude-sonnet-4-5"), 200_000);
  assert.equal(resolveDefaultContextWindow("codex", "gpt-5.4"), 272_000);
  assert.equal(resolveDefaultContextWindow("antigravity", "gemini-4-neon"), 1_000_000);

  // 0% fresh task state
  const fresh = resolveContextRingState({ agentId: "claude" });
  assert.equal(fresh.hasSession, false);
  assert.equal(fresh.hasUsage, false);
  assert.equal(fresh.pct, 0);
  assert.equal(fresh.visualRatio, 0);
  assert.equal(fresh.maxTokens, 200_000);
  assert.equal(fresh.tone, "normal");

  // 1% - 74% normal
  assert.equal(ringTone(0.01), "normal");
  assert.equal(ringTone(0.74), "normal");
  const normal = resolveContextRingState({
    backendSession: {
      agentId: "codex",
      sessionId: "sess-1",
      turnCount: 2,
      contextUsage: { usedTokens: 24_000, maxTokens: 200_000, ratio: 0.12, estimated: true },
    },
  });
  assert.equal(normal.hasSession, true);
  assert.equal(normal.hasUsage, true);
  assert.equal(normal.pct, 12);
  assert.equal(normal.tone, "normal");
  assert.equal(normal.estimated, true);
  assert.equal(normal.turnCount, 2);

  // 75% - 89% amber warning
  assert.equal(ringTone(0.75), "warn");
  assert.equal(ringTone(0.89), "warn");
  const warn = resolveContextRingState({
    contextUsage: { usedTokens: 160_000, maxTokens: 200_000, ratio: 0.8 },
  });
  assert.equal(warn.pct, 80);
  assert.equal(warn.tone, "warn");
  assert.equal(warn.hasSession, true);

  // >= 90% coral high warning
  assert.equal(ringTone(0.9), "high");
  assert.equal(ringTone(0.96), "high");
  const high = resolveContextRingState({
    contextUsage: { usedTokens: 186_000, maxTokens: 200_000, ratio: 0.93 },
  });
  assert.equal(high.pct, 93);
  assert.equal(high.tone, "high");
});

// --- R83: Bilingual context token meter + fallback estimation ---

test("R83: contextMeter estimates CJK & ASCII tokens, preserves real usage, accumulates multi-turn, and resets cleanly", () => {
  assert.equal(estimateTextTokens(""), 0);
  assert.equal(estimateTextTokens("   "), 0);
  // 10 CJK chars -> ceil(10 * 0.7) = 7
  assert.equal(estimateTextTokens("寿喜烧火锅准备清单啊"), 7);
  // 40 ASCII chars -> ceil(40 / 4) = 10
  assert.equal(estimateTextTokens("a".repeat(40)), 10);

  // Preserves explicit real provider usage verbatim
  const realSession = {
    agentId: "codex",
    sessionId: "thr-real-1",
    turnCount: 1,
    updatedAt: Date.now(),
    contextUsage: { usedTokens: 18_500, maxTokens: 272_000, ratio: 0.068 },
  };
  const preserved = ensureStreamCommitContext({
    cmd: makeSampleCommand(),
    agentId: "codex",
    surfaceId: "surf-1",
    capturedBackendSession: realSession,
    commitEvent: { markdown: "ok" },
  });
  assert.equal(preserved.contextUsage.usedTokens, 18_500);
  assert.equal(preserved.contextUsage.estimated, undefined);
  assert.equal(preserved.backendSession.sessionId, "thr-real-1");

  // Fallback estimation includes openuiContext, attachments, and response
  const turn1 = ensureStreamCommitContext({
    cmd: makeSampleCommand({
      attachments: [
        {
          id: "att-1",
          kind: "document",
          name: "budget.csv",
          mime: "text/csv",
          size: 512,
          truncated: false,
          summaryLabel: "CSV · 20 rows",
          promptDigest: "beef,tofu,mushroom,soy_sauce\n120,25,30,18",
        },
      ],
      openuiContext: {
        program: 'root = Canvas("寿喜烧", [Text("备菜清单")])',
        state: { servings: 4 },
      },
    }),
    agentId: "claude",
    modelId: "claude-sonnet-4-5",
    surfaceId: "surf-canvas-1",
    commitEvent: {
      openuiProgram: 'root = Canvas("寿喜烧火锅", [Checklist("prep", ["肥牛", "豆腐", "金针菇"])])',
    },
  });
  assert.equal(turn1.contextUsage.estimated, true);
  assert.equal(turn1.contextUsage.maxTokens, 200_000);
  assert.ok(turn1.contextUsage.usedTokens > 100);
  assert.equal(turn1.backendSession.turnCount, 1);

  // Turn 2 reusing backendSession accumulates cleanly
  const turn2 = ensureStreamCommitContext({
    cmd: makeSampleCommand({
      text: "再加一份乌冬面和无菌鸡蛋，重新算一下总预算",
      backendSession: {
        agentId: turn1.backendSession.agentId,
        sessionId: turn1.backendSession.sessionId,
        turnCount: turn1.backendSession.turnCount,
        usedTokens: turn1.contextUsage.usedTokens,
      },
    }),
    agentId: "claude",
    modelId: "claude-sonnet-4-5",
    surfaceId: "surf-canvas-1",
    commitEvent: {
      openuiProgram: 'root = Canvas("寿喜烧火锅", [Checklist("prep", ["肥牛", "豆腐", "金针菇", "乌冬面", "无菌蛋"])])',
    },
  });
  assert.equal(turn2.backendSession.sessionId, turn1.backendSession.sessionId);
  assert.equal(turn2.backendSession.turnCount, 2);
  assert.ok(
    turn2.contextUsage.usedTokens > turn1.contextUsage.usedTokens,
    "Reused session turn 2 must grow usedTokens",
  );

  // Reset session (no backendSession) starts fresh from turn 1
  const resetTurn = ensureStreamCommitContext({
    cmd: makeSampleCommand({ text: "换个简单问题：今天适合吃什么？" }),
    agentId: "claude",
    modelId: "claude-sonnet-4-5",
    surfaceId: "surf-canvas-1",
    commitEvent: { markdown: "适合吃热汤面。" },
  });
  assert.notEqual(resetTurn.backendSession.sessionId, turn1.backendSession.sessionId);
  assert.equal(resetTurn.backendSession.turnCount, 1);
  assert.ok(
    estimateTurnContextTokens({
      cmd: makeSampleCommand({ text: "hi" }),
      responseText: "hello",
      reusedSession: false,
    }) > 0,
  );
});

// --- R83 End-to-End: Live HTTP /api/intent/stream commit contextUsage + multi-turn + SQLite reload ---

test("R83: /api/intent/stream commit emits non-zero contextUsage, grows across reused turns, resets cleanly, and persists on CanvasTask in SQLite", async () => {
  const prevDemo = process.env.UNAPP_ENABLE_TEST_DEMO;
  process.env.UNAPP_ENABLE_TEST_DEMO = "1";

  const middlewares: Array<
    (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void
  > = [];
  const hook = privateBridge.configurePreviewServer;
  if (typeof hook === "function") {
    hook.call(
      {} as never,
      {
        config: {
          root: process.cwd(),
          build: { outDir: "dist" },
          preview: { host: "127.0.0.1", headers: {} },
        },
        middlewares: {
          use: (
            fn: (
              req: http.IncomingMessage,
              res: http.ServerResponse,
              next: () => void,
            ) => void,
          ) => middlewares.push(fn),
        },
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

  async function postStreamTurn(payload: Record<string, unknown>) {
    const body = JSON.stringify(payload);
    const buf = Buffer.from(body, "utf8");
    return new Promise<{
      statusCode: number;
      events: Array<Record<string, unknown>>;
    }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/api/intent/stream?provider=demo-stream&delayMs=5",
          method: "POST",
          headers: {
            Host: `127.0.0.1:${port}`,
            Origin: `http://127.0.0.1:${port}`,
            "Sec-Fetch-Site": "same-origin",
            "X-Personal-Agent": "1",
            "X-UnApp-Language": "zh",
            "Content-Type": "application/json",
            "Content-Length": String(buf.byteLength),
            Accept: "text/event-stream",
          },
        },
        (res) => {
          const parser = new SseLineParser();
          const collected: Array<Record<string, unknown>> = [];
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            for (const msg of parser.push(chunk)) {
              try {
                collected.push(JSON.parse(msg.data) as Record<string, unknown>);
              } catch {
                /* ignore */
              }
            }
          });
          res.on("end", () => {
            resolve({ statusCode: res.statusCode ?? 0, events: collected });
          });
        },
      );
      req.on("error", reject);
      req.write(buf);
      req.end();
    });
  }

  const db = new WorkspaceDatabase(":memory:");

  try {
    const surfaceId = crypto.randomUUID();
    const run1 = crypto.randomUUID();
    const t1 = await postStreamTurn({
      lang: "zh",
      provider: "demo-stream",
      pappId: surfaceId,
      text: "我好久没吃寿喜烧火锅了，准备自己做一下试试。",
      today: "2026-12-29",
      activePlan: null,
      activeList: null,
      plans: [],
      lists: [],
      stream: { runId: run1, surfaceId, baseRevision: 0, delayMs: 5 },
    });
    assert.equal(t1.statusCode, 200);
    const commit1 = t1.events.find((e) => e.type === "commit");
    assert.ok(commit1, "Turn 1 must emit a commit event");

    // Validate with strict streamEventSchema & applyStreamEvent
    const parsedCommit1 = streamEventSchema.parse(commit1);
    assert.equal(parsedCommit1.type, "commit");
    assert.ok(parsedCommit1.contextUsage, "commit must carry top-level contextUsage");
    assert.ok(parsedCommit1.contextUsage.usedTokens > 0);
    assert.ok(parsedCommit1.contextUsage.maxTokens > 0);
    assert.ok(parsedCommit1.contextUsage.ratio > 0);

    const session1 = createStreamSession({
      runId: run1,
      surfaceId,
      baseRevision: 0,
      lang: "zh",
    });
    for (const ev of t1.events) {
      applyStreamEvent(session1, ev);
    }
    assert.equal(session1.status, "committed");
    assert.deepEqual(session1.committedContextUsage, parsedCommit1.contextUsage);
    const backendSess1 = parsedCommit1.backendSession as {
      agentId: string;
      sessionId: string;
      turnCount: number;
      contextUsage: { usedTokens: number; maxTokens: number; ratio: number; estimated?: boolean };
    };
    assert.ok(backendSess1?.sessionId);
    assert.equal(backendSess1.turnCount, 1);
    assert.deepEqual(backendSess1.contextUsage, parsedCommit1.contextUsage);

    // Turn 2: reuse backendSession -> strictly higher usedTokens & turnCount === 2
    const run2 = crypto.randomUUID();
    const t2 = await postStreamTurn({
      lang: "zh",
      provider: "demo-stream",
      pappId: surfaceId,
      text: "帮我再补充一下关西风味和关东风味寿喜烧的区别，以及4人份具体克重。",
      today: "2026-12-29",
      activePlan: null,
      activeList: null,
      plans: [],
      lists: [],
      backendSession: {
        agentId: backendSess1.agentId,
        sessionId: backendSess1.sessionId,
        turnCount: backendSess1.turnCount,
        usedTokens: backendSess1.contextUsage.usedTokens,
      },
      stream: { runId: run2, surfaceId, baseRevision: 1, delayMs: 5 },
    });
    assert.equal(t2.statusCode, 200);
    const commit2 = streamEventSchema.parse(
      t2.events.find((e) => e.type === "commit"),
    );
    assert.equal(commit2.type, "commit");
    assert.ok(commit2.contextUsage);
    const backendSess2 = commit2.backendSession as typeof backendSess1;
    assert.equal(backendSess2.sessionId, backendSess1.sessionId);
    assert.equal(backendSess2.turnCount, 2);
    assert.ok(
      commit2.contextUsage.usedTokens > parsedCommit1.contextUsage.usedTokens,
      "Turn 2 must accumulate contextUsage on reused backendSession",
    );

    // Turn 3: reset session (no backendSession) -> brand-new sessionId & turnCount === 1
    const run3 = crypto.randomUUID();
    const t3 = await postStreamTurn({
      lang: "zh",
      provider: "demo-stream",
      pappId: surfaceId,
      text: "预算表",
      today: "2026-12-29",
      activePlan: null,
      activeList: null,
      plans: [],
      lists: [],
      stream: { runId: run3, surfaceId, baseRevision: 2, delayMs: 5 },
    });
    const commit3 = streamEventSchema.parse(
      t3.events.find((e) => e.type === "commit"),
    );
    assert.equal(commit3.type, "commit");
    const backendSess3 = commit3.backendSession as typeof backendSess1;
    assert.notEqual(backendSess3.sessionId, backendSess1.sessionId);
    assert.equal(backendSess3.turnCount, 1);

    // SQLite Schema v3 CanvasTask persistence & reload round-trip
    const ws0 = blankWorkspace();
    const ws1 = commitCanvasToWorkspace({
      state: ws0,
      fresh: true,
      text: "寿喜烧火锅准备指南",
      canvasCommit: {
        mode: "openui",
        openuiProgram: 'root = Canvas("寿喜烧火锅指南", [Text("4人份备菜与预算")])',
        title: "寿喜烧火锅指南",
      },
      createdId: surfaceId,
      fallbackTitle: "寿喜烧火锅指南",
      backendSession: backendSess2,
    });
    const createdCanvas = ws1.tasks.find((t) => t.id === surfaceId) as Task;
    createdCanvas.contextUsage = commit2.contextUsage;

    const writeRes = db.writeState({
      scopeId: "phase27a-scope",
      workspace: ws1,
      activate: true,
    });
    assert.equal(writeRes.ok, true);

    const reloaded = db.readState({ scopeId: "phase27a-scope" });
    assert.equal(reloaded.exists, true);
    const reloadedTasks = (reloaded.workspace as { tasks: Task[] }).tasks;
    const reloadedTask = reloadedTasks.find((t) => t.id === surfaceId);
    assert.ok(reloadedTask);
    assert.deepEqual(reloadedTask.backendSession?.contextUsage, commit2.contextUsage);
    assert.deepEqual(reloadedTask.contextUsage, commit2.contextUsage);

    const ringAfterReload = resolveContextRingState({
      backendSession: reloadedTask.backendSession,
      contextUsage: reloadedTask.contextUsage,
    });
    assert.equal(ringAfterReload.usedTokens, commit2.contextUsage.usedTokens);
    assert.equal(ringAfterReload.turnCount, 2);
  } finally {
    db.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevDemo === undefined) delete process.env.UNAPP_ENABLE_TEST_DEMO;
    else process.env.UNAPP_ENABLE_TEST_DEMO = prevDemo;
    if (prevPort === undefined) delete process.env.UNAPP_PORT;
    else process.env.UNAPP_PORT = prevPort;
  }
});

// --- R84: Suppress redundant hover popover when running/queued request is already fully visible ---

test("R84: shouldShowComposerRequestPreview suppresses redundant popover for fully visible single-line prompts", () => {
  const shortChinesePrompt = "我好久没吃寿喜烧火锅了，准备自己做一下试试。";

  // Single-line, fits completely without horizontal truncation -> MUST return false
  assert.equal(
    shouldShowComposerRequestPreview({
      rawText: shortChinesePrompt,
      isHorizontallyTruncated: false,
    }),
    false,
  );

  // Leading/trailing whitespace/newlines around a single line that fits -> still false
  assert.equal(
    shouldShowComposerRequestPreview({
      rawText: `\n  ${shortChinesePrompt}  \r\n`,
      isHorizontallyTruncated: false,
    }),
    false,
  );

  // Empty / whitespace-only -> false even if truncated flag is somehow true
  assert.equal(
    shouldShowComposerRequestPreview({
      rawText: "   \n  ",
      isHorizontallyTruncated: true,
    }),
    false,
  );

  // Horizontally truncated single-line prompt -> MUST return true
  assert.equal(
    shouldShowComposerRequestPreview({
      rawText: shortChinesePrompt,
      isHorizontallyTruncated: true,
    }),
    true,
  );

  // Multi-line prompt with LF or CRLF -> MUST return true even if inline row fits width
  assert.equal(
    shouldShowComposerRequestPreview({
      rawText: "第一行需求\n- 第二行补充",
      isHorizontallyTruncated: false,
    }),
    true,
  );
  assert.equal(
    shouldShowComposerRequestPreview({
      rawText: "Line 1\r\nLine 2",
      isHorizontallyTruncated: false,
    }),
    true,
  );

  // DOM overflow helper tolerance (+1px subpixel guard)
  assert.equal(isElementHorizontallyTruncated(null), false);
  assert.equal(isElementHorizontallyTruncated({ scrollWidth: 320, clientWidth: 320 }), false);
  assert.equal(isElementHorizontallyTruncated({ scrollWidth: 321, clientWidth: 320 }), false);
  assert.equal(isElementHorizontallyTruncated({ scrollWidth: 322, clientWidth: 320 }), true);
  assert.equal(isElementHorizontallyTruncated({ scrollWidth: 680, clientWidth: 420 }), true);
});
