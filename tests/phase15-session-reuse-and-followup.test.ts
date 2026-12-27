import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  disposeAllCodexSessions,
  evictCodexSession,
  getCodexSessionPoolSize,
  streamCodexAppServer,
} from "../bridge/codexAppServer.ts";
import {
  disposeAllAcpSessions,
  getAcpSessionPoolSize,
  streamAcp,
} from "../bridge/acp.ts";
import type { ResolvedAcpTarget } from "../bridge/acpRegistry.ts";
import { buildSandboxedEnv } from "../bridge/sandboxRunner.ts";
import { coerceModelTextToIntent } from "../bridge/providers/streamOps.ts";
import { BridgeError } from "../bridge/codex.ts";
import {
  planCrossAppResearch,
  resolveFollowUpSearchContext,
} from "../bridge/crossAppResearch.ts";
import {
  computeContextUsage,
  extractRawUsageContextTokens,
  resolveModelContextWindow,
} from "../bridge/sessionContext.ts";
import { listServicePlugins } from "../bridge/servicePlugins.ts";
import {
  blankWorkspace,
  setWindowAgent,
  setWindowLocalDir,
  type Workspace,
} from "../src/model.ts";
import type { BackendSessionRef, Command } from "../src/protocol.ts";
import type { StreamEvent } from "../src/ui/stream.ts";
import { forkTaskFromWorkspace } from "../src/checkpointsFork.ts";
import {
  buildTaskSnapshot,
  materializeCheckpointTask,
  recordTaskCheckpoint,
} from "../src/checkpoints.ts";
import { buildActiveSurfaceContext } from "../src/surfaceContext.ts";
import {
  parseRichMarkdownBlocks,
  tokenizeRichInlineMarkdown,
} from "../src/safeMarkdownParser.ts";

function makeBaseCommand(overrides: Partial<Command> = {}): Command {
  return {
    lang: "zh",
    provider: "codex",
    text: "给我介绍一下主动脉瘤，上海哪个医院在这个领域比较专业？",
    today: "2026-12-27",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
    ...overrides,
  };
}

function createStatefulMockCodexWrapper(
  dir: string,
  auditPath: string,
): string {
  const scriptPath = join(dir, "mock-codex-stateful.mjs");
  const wrapperPath = join(dir, "mock-codex-stateful");
  const script = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const auditPath = ${JSON.stringify(auditPath)};
const log = (entry) => appendFileSync(auditPath, JSON.stringify({ pid: process.pid, ...entry }) + "\\n");
log({ event: "spawn", cwd: process.cwd() });

let threadSeq = 0;
let turnSeq = 0;

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  if (!msg || typeof msg !== "object") return;

  if (msg.method === "initialize") {
    log({ event: "initialize" });
    send({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "mock-codex" } } });
    return;
  }
  if (msg.method === "initialized") {
    return;
  }
  if (msg.method === "thread/start") {
    threadSeq += 1;
    const threadId = "thr-" + process.pid + "-" + threadSeq;
    log({ event: "thread/start", threadId, ephemeral: msg.params?.ephemeral });
    send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: threadId } } });
    return;
  }
  if (msg.method === "thread/resume") {
    const reqId = msg.params?.threadId;
    log({ event: "thread/resume", threadId: reqId });
    if (typeof reqId === "string" && reqId.includes("expired")) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32004, message: "Thread not found" } });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: reqId } } });
    return;
  }
  if (msg.method === "turn/start") {
    turnSeq += 1;
    const threadId = msg.params?.threadId;
    const promptText = msg.params?.input?.[0]?.text ?? "";
    log({ event: "turn/start", threadId, turnSeq, promptLength: promptText.length, hasFollowUp: promptText.includes('"followUp":true') });
    send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn-" + turnSeq } } });

    const usedTokens = turnSeq === 1 ? 18500 : 34200;
    send({
      jsonrpc: "2.0",
      method: "thread/tokenUsage/updated",
      params: {
        tokenUsage: {
          last: {
            inputTokens: usedTokens - 1200,
            cachedInputTokens: 4000,
            outputTokens: 1200,
            totalTokens: usedTokens,
          },
          total: {
            inputTokens: usedTokens * 3,
            outputTokens: 3600,
            totalTokens: usedTokens * 3 + 3600,
          },
          modelContextWindow: 272000,
        },
      },
    });

    const answerMarkdown =
      "## 上海主动脉瘤专家参考\\n\\n**上海推荐医院**：复旦大学附属中山医院、长海医院。\\n\\n**如突发剧烈胸痛，立即拨打120。 **";
    send({
      jsonrpc: "2.0",
      method: "item/agentMessage/delta",
      params: { delta: answerMarkdown },
    });
    send({
      jsonrpc: "2.0",
      method: "item/completed",
      params: { item: { type: "agentMessage", text: answerMarkdown } },
    });
    send({
      jsonrpc: "2.0",
      method: "turn/completed",
      params: { turn: { id: "turn-" + turnSeq, status: "completed" } },
    });
  }
});
`;
  writeFileSync(scriptPath, script, "utf8");
  writeFileSync(
    wrapperPath,
    `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
    "utf8",
  );
  chmodSync(wrapperPath, 0o700);
  return wrapperPath;
}

function createStatefulMockAcpAgent(dir: string, auditPath: string): string {
  const scriptPath = join(dir, "mock-acp-stateful.mjs");
  const wrapperPath = join(dir, "mock-acp-stateful");
  const sdkEntry = import.meta.resolve("@agentclientprotocol/sdk");
  const script = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import { PROTOCOL_VERSION, agent, methods, ndJsonStream } from ${JSON.stringify(sdkEntry)};

const auditPath = ${JSON.stringify(auditPath)};
const log = (entry) => appendFileSync(auditPath, JSON.stringify({ pid: process.pid, cwd: process.cwd(), ...entry }) + "\\n");
log({ event: "spawn" });

let sessionCounter = 0;
let promptCounter = 0;

const writable = Writable.toWeb(process.stdout);
const readable = Readable.toWeb(process.stdin);
const stream = ndJsonStream(writable, readable);

const server = agent({ name: "mock-acp-stateful" })
  .onRequest(methods.agent.initialize, async () => {
    log({ event: "initialize" });
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: { loadSession: false },
    };
  })
  .onRequest(methods.agent.session.new, async ({ params }) => {
    sessionCounter += 1;
    const sessionId = "acp-" + process.pid + "-" + sessionCounter;
    log({ event: "session/new", sessionId, requestedCwd: params.cwd });
    return { sessionId };
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    promptCounter += 1;
    const text = params.prompt?.[0]?.text ?? "";
    log({ event: "session/prompt", sessionId: params.sessionId, promptCounter, promptLength: text.length });
    await client.notify(methods.client.session.update, {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "**中山医院血管外科**：符伟国教授团队经验丰富。\\n\\n**挂号建议**：通过医院官方公众号预约。",
        },
      },
    });
    return { stopReason: "end_turn" };
  });

server.connect(stream);
`;
  writeFileSync(scriptPath, script, "utf8");
  writeFileSync(
    wrapperPath,
    `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
    "utf8",
  );
  chmodSync(wrapperPath, 0o700);
  return wrapperPath;
}

test("R55+R56 Codex app-server: warm thread reuse, cold thread/resume, graceful expired fallback, and real contextUsage", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "unapp-p15-codex-"));
  const auditPath = join(tmp, "codex-audit.ndjson");
  const mockBin = createStatefulMockCodexWrapper(tmp, auditPath);
  const env = buildSandboxedEnv(mockBin);

  try {
    await disposeAllCodexSessions();
    const pappId = "papp-aortic-1";

    // Turn 1: fresh persistent thread (ephemeral: false)
    let session1: BackendSessionRef | undefined;
    const events1: StreamEvent[] = [];
    await streamCodexAppServer(
      makeBaseCommand({ pappId }),
      {
        runId: "r55-codex-1",
        surfaceId: pappId,
        baseRevision: 0,
        lang: "zh",
        onBackendSession: (s) => {
          session1 = s;
        },
      },
      (ev) => events1.push(ev),
      AbortSignal.timeout(10000),
      undefined,
      {
        executable: mockBin,
        environment: env,
        skipMcpAccessCheck: true,
      },
    );

    assert.ok(session1?.sessionId.startsWith("thr-"));
    assert.equal(session1?.agentId, "codex");
    assert.equal(session1?.turnCount, 1);
    assert.equal(session1?.contextUsage?.usedTokens, 18500);
    assert.equal(session1?.contextUsage?.maxTokens, 272000);
    assert.ok(
      (session1?.contextUsage?.ratio ?? 0) > 0.06 &&
        (session1?.contextUsage?.ratio ?? 1) < 0.08,
    );
    assert.equal(events1.at(-1)?.type, "commit");
    assert.equal(getCodexSessionPoolSize(), 1);

    // Turn 2: warm pool hit -> SAME threadId, ZERO new process spawn, compact prompt, higher contextUsage
    let session2: BackendSessionRef | undefined;
    const events2: StreamEvent[] = [];
    await streamCodexAppServer(
      makeBaseCommand({
        pappId,
        text: "具体哪些医生比较有经验呢？",
        backendSession: {
          agentId: "codex",
          sessionId: session1!.sessionId,
          turnCount: session1!.turnCount,
          usedTokens: session1!.contextUsage?.usedTokens,
        },
      }),
      {
        runId: "r55-codex-2",
        surfaceId: pappId,
        baseRevision: 0,
        lang: "zh",
        onBackendSession: (s) => {
          session2 = s;
        },
      },
      (ev) => events2.push(ev),
      AbortSignal.timeout(10000),
      undefined,
      {
        executable: mockBin,
        environment: env,
        skipMcpAccessCheck: true,
      },
    );

    assert.equal(session2?.sessionId, session1?.sessionId);
    assert.equal(session2?.turnCount, 2);
    assert.equal(session2?.contextUsage?.usedTokens, 34200);
    assert.equal(events2.at(-1)?.type, "commit");

    const auditAfterTurn2 = readFileSync(auditPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const spawnsAfterTurn2 = auditAfterTurn2.filter((e) => e.event === "spawn");
    assert.equal(
      spawnsAfterTurn2.length,
      1,
      "Warm pool reuse must NOT spawn a second codex app-server process",
    );
    const turnStarts = auditAfterTurn2.filter((e) => e.event === "turn/start");
    assert.equal(turnStarts.length, 2);
    assert.equal(turnStarts[1].hasFollowUp, true);
    assert.ok(
      turnStarts[1].promptLength < turnStarts[0].promptLength,
      "Continuation prompt must omit the large static prefix",
    );
    const threadStarts = auditAfterTurn2.filter((e) => e.event === "thread/start");
    assert.equal(threadStarts[0].ephemeral, false);

    // Turn 3: simulate server restart (evict warm pool) -> cold `thread/resume` succeeds!
    await evictCodexSession({ sessionId: session1!.sessionId });
    assert.equal(getCodexSessionPoolSize(), 0);

    let session3: BackendSessionRef | undefined;
    await streamCodexAppServer(
      makeBaseCommand({
        pappId,
        text: "怎么挂号？",
        backendSession: {
          agentId: "codex",
          sessionId: session1!.sessionId,
          turnCount: session2!.turnCount,
        },
      }),
      {
        runId: "r55-codex-3",
        surfaceId: pappId,
        baseRevision: 0,
        lang: "zh",
        onBackendSession: (s) => {
          session3 = s;
        },
      },
      () => {},
      AbortSignal.timeout(10000),
      undefined,
      {
        executable: mockBin,
        environment: env,
        skipMcpAccessCheck: true,
      },
    );
    assert.equal(session3?.sessionId, session1?.sessionId);
    assert.equal(session3?.turnCount, 3);

    // Turn 4: expired threadId -> `thread/resume` fails -> graceful re-hydration fallback to fresh thread!
    let session4: BackendSessionRef | undefined;
    await streamCodexAppServer(
      makeBaseCommand({
        pappId,
        text: "术后注意什么？",
        backendSession: {
          agentId: "codex",
          sessionId: "thr-expired-999",
          turnCount: 3,
        },
      }),
      {
        runId: "r55-codex-4",
        surfaceId: pappId,
        baseRevision: 0,
        lang: "zh",
        onBackendSession: (s) => {
          session4 = s;
        },
      },
      () => {},
      AbortSignal.timeout(10000),
      undefined,
      {
        executable: mockBin,
        environment: env,
        skipMcpAccessCheck: true,
      },
    );
    assert.ok(session4?.sessionId.startsWith("thr-"));
    assert.notEqual(session4?.sessionId, "thr-expired-999");
    assert.equal(session4?.turnCount, 1);

    const finalAudit = readFileSync(auditPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.ok(
      finalAudit.some(
        (e) => e.event === "thread/resume" && e.threadId === "thr-expired-999",
      ),
    );
  } finally {
    await disposeAllCodexSessions();
    assert.equal(getCodexSessionPoolSize(), 0);
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("R55+R56 ACP AcpSessionPool: reuses warm sessionId without respawn, strictly isolates localDir/agentId changes, and estimates contextUsage", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "unapp-p15-acp-"));
  const dirA = mkdtempSync(join(tmpdir(), "unapp-p15-dirA-"));
  const dirB = mkdtempSync(join(tmpdir(), "unapp-p15-dirB-"));
  const auditPath = join(tmp, "acp-audit.ndjson");
  const mockBin = createStatefulMockAcpAgent(tmp, auditPath);
  const target: Extract<ResolvedAcpTarget, { found: true }> = {
    found: true,
    agentId: "antigravity-acp",
    name: "Antigravity Mock",
    vendor: "Google",
    registryId: "antigravity-acp",
    dialectId: "default",
    transport: "acp",
    executable: mockBin,
    args: [],
    resolvedCommand: mockBin,
    installHint: "",
    environment: buildSandboxedEnv(mockBin),
    launchSpec: {
      id: "antigravity-acp",
      name: "Antigravity Mock",
      vendor: "Google",
      registryId: "antigravity-acp",
      binary: mockBin,
      args: [],
      dialectId: "default",
      transport: "acp",
      installHint: "",
    },
  };

  try {
    await disposeAllAcpSessions();
    const pappId = "papp-acp-1";

    // Turn 1 in dirA
    let s1: BackendSessionRef | undefined;
    await streamAcp(
      makeBaseCommand({ pappId, localDir: dirA }),
      target,
      { agentId: "antigravity", authorizedDir: dirA },
      {
        runId: "r55-acp-1",
        surfaceId: pappId,
        baseRevision: 0,
        lang: "zh",
        onBackendSession: (s) => {
          s1 = s;
        },
      },
      () => {},
      AbortSignal.timeout(10000),
    );

    assert.ok(s1?.sessionId.startsWith("acp-"));
    assert.equal(s1?.agentId, "antigravity");
    assert.equal(s1?.turnCount, 1);
    assert.equal(s1?.contextUsage?.estimated, true);
    assert.equal(s1?.contextUsage?.maxTokens, 1_000_000);
    assert.ok((s1?.contextUsage?.usedTokens ?? 0) > 0);
    assert.equal(getAcpSessionPoolSize(), 1);

    // Turn 2 in same dirA & agentId -> hits warm pool (0 extra spawn, same sessionId, higher usedTokens)
    let s2: BackendSessionRef | undefined;
    await streamAcp(
      makeBaseCommand({
        pappId,
        localDir: dirA,
        text: "具体哪些医生比较有经验呢？",
        backendSession: {
          agentId: "antigravity",
          sessionId: s1!.sessionId,
          turnCount: s1!.turnCount,
          usedTokens: s1!.contextUsage?.usedTokens,
        },
      }),
      target,
      { agentId: "antigravity", authorizedDir: dirA },
      {
        runId: "r55-acp-2",
        surfaceId: pappId,
        baseRevision: 0,
        lang: "zh",
        onBackendSession: (s) => {
          s2 = s;
        },
      },
      () => {},
      AbortSignal.timeout(10000),
    );

    assert.equal(s2?.sessionId, s1?.sessionId);
    assert.equal(s2?.turnCount, 2);
    assert.ok(
      (s2?.contextUsage?.usedTokens ?? 0) > (s1?.contextUsage?.usedTokens ?? 0),
    );

    const auditBeforeDirSwitch = readFileSync(auditPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(
      auditBeforeDirSwitch.filter((e) => e.event === "spawn").length,
      1,
      "Warm ACP pool hit must reuse same child process",
    );

    // Turn 3 with CHANGED localDir (dirB) -> MUST evict old sandbox and spawn a brand-new session!
    let s3: BackendSessionRef | undefined;
    await streamAcp(
      makeBaseCommand({
        pappId,
        localDir: dirB,
        text: "查看新目录资料",
        backendSession: {
          agentId: "antigravity",
          sessionId: s2!.sessionId,
          turnCount: s2!.turnCount,
        },
      }),
      target,
      { agentId: "antigravity", authorizedDir: dirB },
      {
        runId: "r55-acp-3",
        surfaceId: pappId,
        baseRevision: 0,
        lang: "zh",
        onBackendSession: (s) => {
          s3 = s;
        },
      },
      () => {},
      AbortSignal.timeout(10000),
    );

    assert.ok(s3?.sessionId.startsWith("acp-"));
    assert.notEqual(
      s3?.sessionId,
      s1?.sessionId,
      "Changing authorizedDir must create a new isolated ACP session",
    );
    assert.equal(s3?.turnCount, 1);

    const auditAfterDirSwitch = readFileSync(auditPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(
      auditAfterDirSwitch.filter((e) => e.event === "spawn").length,
      2,
    );
  } finally {
    await disposeAllAcpSessions();
    assert.equal(getAcpSessionPoolSize(), 0);
    rmSync(tmp, { recursive: true, force: true });
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test("R55 Lifecycle boundaries: Fork, agent switch, localDir change, and snapshot restore strictly clear backendSession", () => {
  const ws: Workspace = blankWorkspace();
  ws.tasks.push({
    kind: "decision",
    id: "papp-med-1",
    title: "主动脉瘤科普与上海就医推荐",
    goal: "给我介绍一下主动脉瘤，上海哪个医院在这个领域比较专业？",
    lead: "Personal",
    note: "",
    input: "",
    plan: {
      route: "solo",
      title: "主动脉瘤科普与上海就医推荐",
      answer: "**上海推荐医院**：中山医院、长海医院。",
      steps: [],
      subjects: [],
    },
    reports: [],
    limits: [],
    calls: 1,
    agentId: "codex",
    localDir: "/tmp/folder-a",
    backendSession: {
      agentId: "codex",
      sessionId: "thr-orig-1",
      turnCount: 2,
      updatedAt: 1700000000000,
      contextUsage: { usedTokens: 24000, maxTokens: 272000, ratio: 0.0882 },
    },
  });
  ws.active = "papp-med-1";

  // 1. Surface context for decision PApp carries answerSummary & initial turn
  const sc = buildActiveSurfaceContext(ws);
  assert.equal(sc?.taskKind, "decision");
  assert.equal(sc?.title, "主动脉瘤科普与上海就医推荐");
  assert.ok(sc?.answerSummary?.includes("中山医院"));
  assert.equal(sc?.recentTurns?.length, 1);

  // 2. Snapshot & materialize strip backendSession
  const cp = recordTaskCheckpoint(ws.tasks[0], { summary: "初版" });
  assert.equal("backendSession" in cp.snapshot, false);
  assert.equal("backendSession" in buildTaskSnapshot(ws.tasks[0]), false);
  const materialized = materializeCheckpointTask(ws.tasks[0], cp);
  assert.equal(materialized.backendSession, undefined);

  // 3. Fork creates independent child PApp with backendSession = undefined
  const forked = forkTaskFromWorkspace(ws, "papp-med-1");
  assert.ok(forked);
  assert.notEqual(forked.id, "papp-med-1");
  assert.equal(forked.backendSession, undefined);
  const origTask = ws.tasks.find((t) => t.id === "papp-med-1")!;
  assert.equal(origTask.backendSession?.sessionId, "thr-orig-1");

  // 4. Switching agent clears backendSession
  setWindowAgent(ws, "papp-med-1", "antigravity");
  assert.equal(origTask.backendSession, undefined);

  // 5. Changing localDir clears backendSession
  origTask.backendSession = {
    agentId: "antigravity",
    sessionId: "acp-bound-2",
    turnCount: 1,
  };
  setWindowLocalDir(ws, "papp-med-1", "/tmp/folder-b");
  assert.equal(origTask.backendSession, undefined);
});

test("R53 Resilient parsing: plain natural-language Markdown converges losslessly to answer intent while malicious ViewSpec JSON stays blocked", () => {
  const rawMarkdown = [
    "### 上海主动脉瘤经验丰富的专家参考",
    "",
    "**上海推荐医院**：",
    "1. **复旦大学附属中山医院** — 符伟国、王玉琦团队",
    "2. **长海医院** — 景在平、陆清声团队",
    "",
    "**如突发剧烈胸痛，立即拨打120。 **",
  ].join("\n");

  const parsed = coerceModelTextToIntent(rawMarkdown, {
    lang: "zh",
    fallbackTitle: "主动脉瘤科普与上海就医推荐",
    fallbackQuery: "具体哪些医生比较有经验呢？",
  });
  assert.equal(parsed.intent.action, "answer");
  assert.equal(parsed.intent.title, "上海主动脉瘤经验丰富的专家参考");
  assert.ok(parsed.intent.answer.includes("**上海推荐医院**"));
  assert.ok(parsed.intent.answer.includes("立即拨打120"));

  // Embedded fenced JSON inside prose is extracted cleanly
  const mixed =
    'Here is the updated answer:\n```json\n{"intent":{"action":"answer","title":"专家名单","answer":"中山医院血管外科团队","basis":"solo","evidence":"","reason":"","skills":[]}}\n```';
  const fromMixed = coerceModelTextToIntent(mixed, { lang: "zh" });
  assert.equal(fromMixed.intent.action, "answer");
  assert.equal(fromMixed.intent.title, "专家名单");

  // Security redline preserved: malicious ViewSpec JSON with embedded rows MUST still throw BridgeError("invalid")
  assert.throws(
    () =>
      coerceModelTextToIntent(
        JSON.stringify({
          intent: {
            action: "design",
            spec: { title: "Bad", rows: [{ secret: "x" }] },
          },
        }),
        { lang: "en" },
      ),
    (err: unknown) => err instanceof BridgeError && err.code === "invalid",
  );
});

test("R53 Context-aware follow-up research combines active PApp title & entities into subject-complete search query", () => {
  const surfaceContext = {
    taskKind: "decision" as const,
    title: "主动脉瘤科普与上海就医推荐",
    answerSummary:
      "**上海推荐医院**：复旦大学附属中山医院（血管外科）、海军军医大学第一附属医院（长海医院）、上海瑞金医院。",
    recentTurns: [
      {
        user: "给我介绍一下主动脉瘤，上海哪个医院在这个领域比较专业？",
        answer: "上海推荐中山医院、长海医院和瑞金医院血管外科。",
      },
    ],
  };

  const resolved = resolveFollowUpSearchContext({
    text: "具体哪些医生比较有经验呢？",
    surfaceContext,
  });
  assert.equal(resolved.isFollowUp, true);
  assert.equal(resolved.city, "上海");
  assert.ok(resolved.query.includes("上海"));
  assert.ok(resolved.query.includes("主动脉瘤"));
  assert.ok(
    resolved.query.includes("中山医院") || resolved.query.includes("长海医院"),
  );
  assert.ok(resolved.query.includes("专家") || resolved.query.includes("医生"));

  const enabledPlugins = listServicePlugins().plugins.map((p) =>
    p.id === "web-search" ? { ...p, enabled: true, platformSupported: true } : p,
  );
  const plan = planCrossAppResearch(
    {
      text: "具体哪些医生比较有经验呢？",
      today: "2026-12-27",
      lang: "zh",
      surfaceContext,
    },
    enabledPlugins,
  );
  assert.equal(plan.shouldRun, true);
  assert.equal(
    plan.isRecommendationOrSynthesis,
    false,
    "Medical Q&A follow-up must attach dossier rather than hijacking into travel venue cards",
  );
  const webCall = plan.calls.find((c) => c.pluginId === "web-search");
  assert.ok(webCall);
  assert.ok(String(webCall.args.query).includes("主动脉瘤"));
  assert.ok(String(webCall.args.query).includes("上海"));
});

test("R54+R56 SafeMarkdown parser & contextUsage computation handle headings, bold edge cases, tables, and real/estimated token ratios", () => {
  const md = [
    "## 就医指南",
    "**上海推荐医院**：复旦大学附属中山医院",
    "1. **挂号建议**：提前预约",
    "| 医院 | 科室 |",
    "| --- | --- |",
    "| 中山医院 | 血管外科 |",
    "**如突发剧烈胸痛，立即拨打120。 **",
  ].join("\n");

  const blocks = parseRichMarkdownBlocks(md);
  assert.equal(blocks[0]?.type, "heading");
  assert.equal(blocks[1]?.type, "paragraph");
  assert.equal(blocks[2]?.type, "list");
  assert.equal(blocks[3]?.type, "table");
  assert.equal(blocks[4]?.type, "paragraph");

  const boldTokens = tokenizeRichInlineMarkdown(
    "**上海推荐医院**：[官网](https://example.com) [XSS](javascript:alert(1)) **如突发剧烈胸痛，立即拨打120。 **",
  );
  assert.ok(
    boldTokens.some((t) => t.type === "bold" && t.value === "上海推荐医院"),
  );
  assert.ok(
    boldTokens.some(
      (t) => t.type === "bold" && t.value === "如突发剧烈胸痛，立即拨打120。",
    ),
  );
  assert.ok(
    boldTokens.some(
      (t) => t.type === "link" && t.href === "https://example.com/",
    ),
  );
  assert.equal(
    boldTokens.some((t) => t.type === "link" && t.href.includes("javascript:")),
    false,
  );

  assert.equal(resolveModelContextWindow("antigravity", "gemini-4-neon"), 1_000_000);
  assert.equal(resolveModelContextWindow("codex", "gpt-5.4"), 272_000);
  assert.equal(resolveModelContextWindow("claude", "claude-sonnet-4-5"), 200_000);

  const claudeTokens = extractRawUsageContextTokens({
    input_tokens: 12000,
    cache_creation_input_tokens: 4000,
    cache_read_input_tokens: 20000,
    output_tokens: 1500,
  });
  assert.equal(claudeTokens.usedTokens, 37500);

  const realUsage = computeContextUsage({
    usedTokens: 54400,
    modelContextWindow: 272000,
    agentId: "codex",
  });
  assert.equal(realUsage.ratio, 0.2);
  assert.equal(realUsage.estimated, undefined);

  const estUsage = computeContextUsage({
    agentId: "antigravity",
    promptChars: 3500,
    responseChars: 700,
    prevUsedTokens: 10000,
  });
  assert.equal(estUsage.estimated, true);
  assert.equal(estUsage.usedTokens, 11200);
  assert.equal(estUsage.maxTokens, 1_000_000);
  assert.equal(estUsage.ratio, 0.0112);
});
