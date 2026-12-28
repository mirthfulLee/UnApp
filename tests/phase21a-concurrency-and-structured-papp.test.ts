import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { smartTruncate } from "../src/smartTruncate.ts";
import { deriveProvisionalPAppTitle } from "../src/optimisticPApp.ts";
import { selectNextRunnableJobs, type Job } from "../src/queue.ts";
import type { Command } from "../src/protocol.ts";
import type { PublicServicePlugin } from "../src/servicePluginTypes.ts";
import {
  BridgeConcurrencyScheduler,
  getMaxConcurrentPerAgent,
  runWithSessionMutex,
} from "../bridge/concurrencyScheduler.ts";
import {
  disposeAllCodexSessions,
  getCodexSessionPoolSize,
  streamCodexAppServer,
} from "../bridge/codexAppServer.ts";
import {
  disposeAllAcpSessions,
  executeAcp,
  streamAcp,
} from "../bridge/acp.ts";
import type { ResolvedAcpTarget } from "../bridge/acpRegistry.ts";
import {
  buildCrossAppRecommendationSpec,
  createEmptyCurationContext,
  curatePAppWithProvider,
  extractAnchorLocation,
  isSubstantiveAppWorthyIntent,
  planCrossAppResearch,
} from "../bridge/crossAppResearch.ts";
import { extractJsonObjectFromModelText } from "../bridge/providers/streamOps.ts";
import { validateSubstantivePApp } from "../bridge/substantiveGate.ts";
import { privateBridge } from "../bridge/preview.ts";
import { buildSandboxedEnv } from "../bridge/sandboxRunner.ts";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function makeCommand(text: string, overrides: Partial<Command> = {}): Command {
  return {
    provider: "codex",
    lang: "en",
    today: "2026-12-28",
    text,
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
    ...overrides,
  };
}

function makeMockPlugins(): PublicServicePlugin[] {
  const mk = (id: string, category: PublicServicePlugin["category"]): PublicServicePlugin => ({
    id,
    name: id,
    nameZh: id,
    category,
    description: id,
    descriptionZh: id,
    enabled: true,
    configured: true,
    platformSupported: true,
    builtIn: true,
    keywords: [],
    methods: [],
  } as unknown as PublicServicePlugin);
  return [
    mk("weather", "travel-lifestyle"),
    mk("maps-routing", "travel-lifestyle"),
    mk("web-search", "search-info"),
    mk("social-guides", "search-info"),
    mk("shopping-compare", "shopping"),
  ];
}

// ============================================================================
// 1. R72: Two-Tier Concurrency Scheduler (Unit + Burst + Serialization + Abort)
// ============================================================================

test("R72.1: BridgeConcurrencyScheduler runs distinct PApps on the same backend in parallel, queues overflow gracefully, serializes same-surface turns, and isolates aborts", async () => {
  assert.equal(getMaxConcurrentPerAgent({}), 4);
  assert.equal(getMaxConcurrentPerAgent({ UNAPP_MAX_CONCURRENT_PER_AGENT: "6" }), 6);
  assert.equal(getMaxConcurrentPerAgent({ UNAPP_MAX_CONCURRENT_PER_AGENT: "99" }), 16);

  const scheduler = new BridgeConcurrencyScheduler({ maxConcurrentPerAgent: 3 });
  let inFlight = 0;
  let maxInFlight = 0;

  // 1a. 3 distinct PApps on the SAME backend ("codex") run in true parallel (~1x delay)
  const t0 = Date.now();
  const results = await Promise.all(
    ["papp-a", "papp-b", "papp-c"].map(async (surfaceId) => {
      const lease = await scheduler.acquireSlot({
        agentKey: "codex",
        sessionKeys: [`surface:${surfaceId}`],
      });
      try {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await sleep(110);
        return { surfaceId, waited: lease.waited };
      } finally {
        inFlight -= 1;
        lease.release();
      }
    }),
  );
  const elapsed = Date.now() - t0;
  assert.equal(maxInFlight, 3, "All 3 distinct PApps should execute concurrently on codex");
  assert.ok(
    elapsed < 260,
    `Expected ~1x parallel duration (<260ms), got ${elapsed}ms`,
  );
  assert.ok(results.every((r) => r.waited === false));

  // 1b. Overflow burst (5 PApps with maxConcurrent=2): excess PApps wait gracefully in FIFO queue, NEVER fail with busy
  const smallScheduler = new BridgeConcurrencyScheduler({ maxConcurrentPerAgent: 2 });
  const waitReasons: string[] = [];
  const startOrder: string[] = [];
  const burstResults = await Promise.all(
    ["s1", "s2", "s3", "s4", "s5"].map(async (id) => {
      const lease = await smallScheduler.acquireSlot({
        agentKey: "codex",
        sessionKeys: [`surface:${id}`],
        onWait: (info) => waitReasons.push(`${id}:${info.reason}`),
      });
      startOrder.push(id);
      try {
        await sleep(50);
        return id;
      } finally {
        lease.release();
      }
    }),
  );
  assert.deepEqual(burstResults, ["s1", "s2", "s3", "s4", "s5"]);
  assert.deepEqual(startOrder, ["s1", "s2", "s3", "s4", "s5"]);
  assert.ok(
    waitReasons.includes("s3:capacity") &&
      waitReasons.includes("s4:capacity") &&
      waitReasons.includes("s5:capacity"),
    `Expected overflow waiters s3..s5, got ${waitReasons.join(",")}`,
  );

  // 1c. Tier-1 per-surface / per-session serialization: same PApp never overlaps
  let sameSurfaceActive = 0;
  let sameSurfaceOverlap = false;
  const sameOrder: number[] = [];
  await Promise.all(
    [1, 2, 3].map(async (turn) => {
      const lease = await scheduler.acquireSlot({
        agentKey: "codex",
        sessionKeys: ["papp:same-papp", "session:codex:thread-1"],
      });
      try {
        sameSurfaceActive += 1;
        if (sameSurfaceActive > 1) sameSurfaceOverlap = true;
        sameOrder.push(turn);
        await sleep(30);
      } finally {
        sameSurfaceActive -= 1;
        lease.release();
      }
    }),
  );
  assert.equal(sameSurfaceOverlap, false, "Same surface/session must serialize strictly");
  assert.deepEqual(sameOrder, [1, 2, 3]);

  // 1d. Isolated abort: aborting a queued waiter removes ONLY that waiter without harming others
  const cap1 = new BridgeConcurrencyScheduler({ maxConcurrentPerAgent: 1 });
  const lease1 = await cap1.acquireSlot({
    agentKey: "codex",
    sessionKeys: ["surface:p1"],
  });
  const abortP2 = new AbortController();
  const p2Promise = cap1.acquireSlot({
    agentKey: "codex",
    sessionKeys: ["surface:p2"],
    signal: abortP2.signal,
  });
  const p3Promise = cap1.acquireSlot({
    agentKey: "codex",
    sessionKeys: ["surface:p3"],
  });
  abortP2.abort();
  await assert.rejects(p2Promise, /timeout/);
  lease1.release();
  const lease3 = await p3Promise;
  lease3.release();
  assert.deepEqual(cap1.getStats().activeByAgent, {});
  assert.deepEqual(cap1.getStats().queuedByAgent, {});
});

// ============================================================================
// 2. R72: Real Concurrent Multi-PApp Execution on Codex App-Server, ACP & Claude
// ============================================================================

test("R72.2: Codex app-server pool runs 3 distinct PApps concurrently in ~1x time, isolates abort of PApp 1, and serializes same-threadId turns", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "unapp-r72-codex-"));
  const mockBin = join(tempDir, "mock-codex.mjs");
  writeFileSync(
    mockBin,
    `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
const argv = process.argv.slice(2);
if (argv.includes("mcp") && argv.includes("list")) {
  console.log("No MCP servers configured yet.");
  process.exit(0);
}
if (argv[0] === "app-server" && argv.includes("--help")) {
  console.log("Usage: codex app-server --stdio");
  process.exit(0);
}
const delayMs = Number(process.env.MOCK_TURN_DELAY_MS || "180");
let threadId = "";
let turnTimer = null;
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "mock-codex/1.0" } });
  } else if (msg.method === "thread/start") {
    threadId = "thr-" + randomUUID().slice(0, 8);
    send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: threadId } } });
  } else if (msg.method === "thread/resume") {
    threadId = msg.params.threadId;
    send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: threadId } } });
  } else if (msg.method === "turn/start") {
    const turnId = "turn-" + randomUUID().slice(0, 6);
    const promptText = msg.params?.input?.[0]?.text || "";
    const tagMatch = promptText.match(/TAG:([a-z0-9-]+)/i);
    const tag = tagMatch ? tagMatch[1] : "ok";
    send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: turnId } } });
    turnTimer = setTimeout(() => {
      const answerJson = JSON.stringify({
        intent: {
          action: "answer",
          title: "Result " + tag,
          answer: "Completed " + tag + " on pid " + process.pid,
          basis: "solo",
          evidence: "",
          reason: "",
          skills: [],
        },
      });
      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: answerJson } });
      send({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: turnId, status: "completed", items: [{ type: "agentMessage", text: answerJson }] } } });
    }, delayMs);
  } else if (msg.method === "turn/interrupt") {
    if (turnTimer) clearTimeout(turnTimer);
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    send({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: msg.params.turnId, status: "interrupted", items: [] } } });
  }
});
`,
    "utf8",
  );
  chmodSync(mockBin, 0o755);

  const env = buildSandboxedEnv(mockBin, {
    env: { ...process.env, MOCK_TURN_DELAY_MS: "500" },
  });
  env.MOCK_TURN_DELAY_MS = "500";

  try {
    await disposeAllCodexSessions();

    const runOne = async (tag: string, pappId: string, signal: AbortSignal, resumeSessionId?: string) => {
      const events: unknown[] = [];
      let capturedSessionId = "";
      const startedAt = Date.now();
      await streamCodexAppServer(
        makeCommand(`Compare TAG:${tag}`, { pappId }),
        {
          runId: `run-${tag}`,
          surfaceId: pappId,
          baseRevision: 0,
          lang: "en",
          onBackendSession: (s) => {
            capturedSessionId = s.sessionId;
          },
        },
        (ev) => events.push(ev),
        signal,
        undefined,
        {
          executable: mockBin,
          environment: env,
          skipMcpAccessCheck: true,
          reuseSession: true,
          pappId,
          ...(resumeSessionId ? { resumeSessionId } : {}),
        },
      );
      return { events, capturedSessionId, startedAt, finishedAt: Date.now() };
    };

    // Fire 3 concurrent Codex PApps simultaneously!
    const [r1, r2, r3] = await Promise.all([
      runOne("alpha", "papp-alpha", new AbortController().signal),
      runOne("beta", "papp-beta", new AbortController().signal),
      runOne("gamma", "papp-gamma", new AbortController().signal),
    ]);

    // Verify true parallel execution overlap: all 3 started before the first finished!
    const earliestFinish = Math.min(r1.finishedAt, r2.finishedAt, r3.finishedAt);
    const latestStart = Math.max(r1.startedAt, r2.startedAt, r3.startedAt);
    assert.ok(
      latestStart < earliestFinish,
      `Expected true parallel overlap across 3 Codex PApps (latestStart=${latestStart}, earliestFinish=${earliestFinish})`,
    );
    assert.equal(new Set([r1.capturedSessionId, r2.capturedSessionId, r3.capturedSessionId]).size, 3);
    assert.ok(JSON.stringify(r1.events).includes("Completed alpha"));
    assert.ok(JSON.stringify(r2.events).includes("Completed beta"));
    assert.ok(JSON.stringify(r3.events).includes("Completed gamma"));
    assert.equal(getCodexSessionPoolSize(), 3);

    // Abort isolation: abort PApp 1 mid-flight while PApps 2 & 3 finish cleanly!
    const ac1 = new AbortController();
    setTimeout(() => ac1.abort(), 120);
    const [abortedRes, ok2, ok3] = await Promise.all([
      runOne("abort-me", "papp-abort", ac1.signal),
      runOne("survivor-2", "papp-s2", new AbortController().signal),
      runOne("survivor-3", "papp-s3", new AbortController().signal),
    ]);
    assert.equal(
      abortedRes.events.some((e) => (e as { type?: string }).type === "commit"),
      false,
      "Aborted PApp must not commit",
    );
    assert.ok(JSON.stringify(ok2.events).includes("Completed survivor-2"));
    assert.ok(JSON.stringify(ok3.events).includes("Completed survivor-3"));

    // Same-threadId warm turns serialize cleanly without racing
    const [same1, same2] = await Promise.all([
      runOne("same-turn-1", "papp-alpha", new AbortController().signal, r1.capturedSessionId),
      runOne("same-turn-2", "papp-alpha", new AbortController().signal, r1.capturedSessionId),
    ]);
    assert.equal(same1.capturedSessionId, r1.capturedSessionId);
    assert.equal(same2.capturedSessionId, r1.capturedSessionId);
    assert.ok(JSON.stringify(same1.events).includes("Completed same-turn-1"));
    assert.ok(JSON.stringify(same2.events).includes("Completed same-turn-2"));
  } finally {
    await disposeAllCodexSessions();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("R72.3: ACP pool & Claude CLI transport run distinct PApps concurrently with isolated cancellation", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "unapp-r72-acp-claude-"));
  const mockAcpBin = join(tempDir, "mock-acp-parallel.mjs");
  const mockClaudeBin = join(tempDir, "mock-claude-parallel.mjs");

  writeFileSync(
    mockAcpBin,
    `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
const delayMs = Number(process.env.MOCK_ACP_DELAY_MS || "300");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let cancelled = false;
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: false },
        agentInfo: { name: "mock-acp-parallel", version: "1.0.0" },
      },
    });
  } else if (msg.method === "session/new") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId: "acp-" + randomUUID().slice(0, 8) },
    });
  } else if (msg.method === "session/cancel") {
    cancelled = true;
  } else if (msg.method === "session/prompt") {
    cancelled = false;
    const text = msg.params?.prompt?.[0]?.text || "";
    const m = text.match(/TAG:([a-z0-9-]+)/i);
    const tag = m ? m[1] : "ok";
    setTimeout(() => {
      if (cancelled) {
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "cancelled" } });
        return;
      }
      const payload = JSON.stringify({
        intent: {
          action: "answer",
          title: "ACP " + tag,
          answer: "ACP done " + tag,
          basis: "solo",
          evidence: "",
          reason: "",
          skills: [],
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: msg.params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: payload },
          },
        },
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }, delayMs);
  }
});
`,
    "utf8",
  );
  chmodSync(mockAcpBin, 0o755);

  writeFileSync(
    mockClaudeBin,
    `#!/usr/bin/env node
const argv = process.argv.slice(2);
const pIdx = argv.indexOf("-p");
const prompt = pIdx >= 0 ? argv[pIdx + 1] : "";
const m = prompt.match(/TAG:([a-z0-9-]+)/i);
const tag = m ? m[1] : "ok";
setTimeout(() => {
  const payload = {
    intent: {
      action: "answer",
      title: "Claude " + tag,
      answer: "Claude done " + tag,
      basis: "solo",
      evidence: "",
      reason: "",
      skills: [],
    },
  };
  console.log(JSON.stringify({ type: "result", structured_output: payload }));
}, 300);
`,
    "utf8",
  );
  chmodSync(mockClaudeBin, 0o755);

  const acpEnv = buildSandboxedEnv(mockAcpBin);
  acpEnv.MOCK_ACP_DELAY_MS = "350";
  const acpTarget: Extract<ResolvedAcpTarget, { found: true }> = {
    found: true,
    agentId: "antigravity-acp",
    name: "Mock ACP",
    vendor: "Test",
    registryId: "antigravity-acp",
    transport: "acp",
    dialectId: "antigravity",
    executable: mockAcpBin,
    args: [],
    resolvedCommand: mockAcpBin,
    installHint: "",
    environment: acpEnv,
    launchSpec: {
      id: "antigravity-acp",
      name: "Mock ACP",
      vendor: "Test",
      registryId: "antigravity-acp",
      binary: mockAcpBin,
      args: [],
      transport: "acp",
      dialectId: "antigravity",
      installHint: "",
    },
  };

  const claudeTarget: Extract<ResolvedAcpTarget, { found: true }> = {
    found: true,
    agentId: "claude-acp",
    name: "Mock Claude",
    vendor: "Anthropic",
    registryId: "claude-acp",
    transport: "claude-cli",
    dialectId: "claude",
    executable: mockClaudeBin,
    args: [],
    resolvedCommand: mockClaudeBin,
    installHint: "",
    environment: buildSandboxedEnv(mockClaudeBin),
    launchSpec: {
      id: "claude-acp",
      name: "Mock Claude",
      vendor: "Anthropic",
      registryId: "claude-acp",
      binary: mockClaudeBin,
      args: [],
      transport: "claude-cli",
      dialectId: "claude",
      installHint: "",
    },
  };

  try {
    await disposeAllAcpSessions();

    // 3 concurrent ACP PApps (Antigravity ACP) run in parallel
    const runAcpOne = async (tag: string, pappId: string, signal: AbortSignal) => {
      const evs: unknown[] = [];
      const startedAt = Date.now();
      await streamAcp(
        makeCommand(`Compare TAG:${tag}`, { pappId }),
        acpTarget,
        { agentId: "antigravity", reuseSession: true, pappId },
        { runId: `r-${tag}`, surfaceId: pappId, baseRevision: 0, lang: "en" },
        (ev) => evs.push(ev),
        signal,
      );
      return { evs, startedAt, finishedAt: Date.now() };
    };

    const [a1, a2, a3] = await Promise.all([
      runAcpOne("one", "acp-p1", new AbortController().signal),
      runAcpOne("two", "acp-p2", new AbortController().signal),
      runAcpOne("three", "acp-p3", new AbortController().signal),
    ]);
    assert.ok(
      Math.max(a1.startedAt, a2.startedAt, a3.startedAt) <
        Math.min(a1.finishedAt, a2.finishedAt, a3.finishedAt),
      "Expected 3 concurrent ACP runs to overlap in parallel",
    );
    assert.ok(JSON.stringify(a1.evs).includes("ACP done one"));
    assert.ok(JSON.stringify(a2.evs).includes("ACP done two"));
    assert.ok(JSON.stringify(a3.evs).includes("ACP done three"));

    // Abort PApp 1 on ACP while PApp 2 completes cleanly
    const abortAcp1 = new AbortController();
    setTimeout(() => abortAcp1.abort(), 80);
    const [abortedAcp, survivorAcp] = await Promise.all([
      runAcpOne("drop", "acp-drop", abortAcp1.signal),
      runAcpOne("keep", "acp-keep", new AbortController().signal),
    ]);
    assert.equal(abortedAcp.evs.some((e) => (e as { type?: string }).type === "commit"), false);
    assert.ok(JSON.stringify(survivorAcp.evs).includes("ACP done keep"));

    // 3 concurrent Claude CLI PApps run in parallel
    const runClaudeOne = async (tag: string, pappId: string) => {
      const startedAt = Date.now();
      const out = await executeAcp(
        makeCommand(`Compare TAG:${tag}`, { pappId }),
        claudeTarget,
        { agentId: "claude" },
        new AbortController().signal,
      );
      return { out, startedAt, finishedAt: Date.now() };
    };
    const [c1, c2, c3] = await Promise.all([
      runClaudeOne("c1", "cl-1"),
      runClaudeOne("c2", "cl-2"),
      runClaudeOne("c3", "cl-3"),
    ]);
    assert.ok(
      Math.max(c1.startedAt, c2.startedAt, c3.startedAt) <
        Math.min(c1.finishedAt, c2.finishedAt, c3.finishedAt),
      "Expected 3 concurrent Claude CLI runs to overlap in parallel",
    );
    assert.ok(JSON.stringify(c1.out).includes("Claude done c1"));
    assert.ok(JSON.stringify(c2.out).includes("Claude done c2"));
    assert.ok(JSON.stringify(c3.out).includes("Claude done c3"));

    // Direct runWithSessionMutex check for identical Claude sessionId serialization
    let activeSame = 0;
    let overlappedSame = false;
    await Promise.all([
      runWithSessionMutex("claude-session:shared-1", undefined, async () => {
        activeSame += 1;
        if (activeSame > 1) overlappedSame = true;
        await sleep(40);
        activeSame -= 1;
      }),
      runWithSessionMutex("claude-session:shared-1", undefined, async () => {
        activeSame += 1;
        if (activeSame > 1) overlappedSame = true;
        await sleep(40);
        activeSame -= 1;
      }),
    ]);
    assert.equal(overlappedSame, false);
  } finally {
    await disposeAllAcpSessions();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("R72.4: HTTP/SSE privateBridge serves 3 concurrent /api/intent/stream PApps on the same backend with ZERO 'busy' errors", async () => {
  const prevDemo = process.env.UNAPP_ENABLE_TEST_DEMO;
  process.env.UNAPP_ENABLE_TEST_DEMO = "1";

  const middlewares: Array<(req: IncomingMessage, res: ServerResponse, next: () => void) => void> = [];
  const httpServer = createServer((req, res) => {
    let idx = 0;
    const next = () => {
      const fn = middlewares[idx++];
      if (fn) fn(req, res, next);
      else {
        res.statusCode = 404;
        res.end("not found");
      }
    };
    next();
  });

  const fakePreviewServer = {
    config: {
      root: process.cwd(),
      build: { outDir: "dist" },
      preview: { host: "127.0.0.1", headers: {} },
    },
    httpServer,
    middlewares: {
      use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => {
        middlewares.push(fn);
      },
    },
  };

  (privateBridge.configurePreviewServer as (s: unknown) => void)(fakePreviewServer);

  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const addr = httpServer.address();
  assert.ok(addr && typeof addr === "object");

  try {
    const fireStream = (surfaceId: string, prompt: string) =>
      new Promise<{ status: number; contentType: string; text: string }>((resolve, reject) => {
        const body = JSON.stringify({
          provider: "demo-stream",
          lang: "en",
          today: "2026-12-28",
          text: prompt,
          activePlan: null,
          activeList: null,
          plans: [],
          lists: [],
          pappId: surfaceId,
          stream: {
            runId: `run-${surfaceId}`,
            surfaceId,
            baseRevision: 0,
            delayMs: 35,
          },
        });
        const req = httpRequest(
          {
            hostname: "127.0.0.1",
            port: addr.port,
            path: "/api/intent/stream?provider=demo-stream",
            method: "POST",
            headers: {
              Host: "127.0.0.1:4217",
              Origin: "http://127.0.0.1:4217",
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body, "utf8"),
              "Sec-Fetch-Site": "same-origin",
              "X-Personal-Agent": "1",
              Connection: "close",
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                contentType: String(res.headers["content-type"] || ""),
                text: Buffer.concat(chunks).toString("utf8"),
              }),
            );
          },
        );
        req.on("error", reject);
        req.end(body);
      });

    const [s1, s2, s3] = await Promise.all([
      fireStream("11111111-1111-4111-8111-111111111111", "Compare three laptops for coding"),
      fireStream("22222222-2222-4222-8222-222222222222", "Plan a Saturday afternoon reading schedule"),
      fireStream("33333333-3333-4333-8333-333333333333", "Track weekly workout metrics"),
    ]);

    for (const [idx, s] of [s1, s2, s3].entries()) {
      assert.equal(s.status, 200, `Stream ${idx + 1} must succeed with 200`);
      assert.ok(s.contentType.includes("text/event-stream"), `Stream ${idx + 1} must be SSE`);
      assert.equal(s.text.includes('"error":"busy"'), false, `Stream ${idx + 1} must NEVER return busy`);
      assert.ok(s.text.includes("event: commit"), `Stream ${idx + 1} must reach commit`);
    }

    // Frontend queue selector also verifies distinct PApps launch concurrently while same-PApp follow-ups serialize
    const jobs: Job[] = [
      { id: "11111111-1111-4111-8111-111111111111", source: "", shellTaskId: "papp-1", text: "PApp 1", mode: "codex", agentId: "codex" },
      { id: "22222222-2222-4222-8222-222222222222", source: "", shellTaskId: "papp-2", text: "PApp 2", mode: "codex", agentId: "codex" },
      { id: "33333333-3333-4333-8333-333333333333", source: "papp-1", text: "Follow-up on PApp 1", mode: "codex", agentId: "codex" },
    ];
    const runnable = selectNextRunnableJobs(jobs, new Set(), {
      ready: true,
      paused: false,
      hasReview: false,
      resolvingReview: false,
    });
    assert.deepEqual(
      runnable.map((j) => j.id),
      [jobs[0].id, jobs[1].id],
      "Distinct PApps start together; same-PApp follow-up waits",
    );
  } finally {
    httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (prevDemo === undefined) delete process.env.UNAPP_ENABLE_TEST_DEMO;
    else process.env.UNAPP_ENABLE_TEST_DEMO = prevDemo;
  }
});

// ============================================================================
// 3. R73: Structured Interactive PApp Synthesis, Zero Travel Leakage, No Double-Render
// ============================================================================

test("R73.1: Non-spatial comparison prompt never triggers weather/maps, never emits travel copy or SERP-title cards, and synthesizes rich scenarioPicks/specs/ratings/pros/tradeoffs", async () => {
  const headphonesPrompt =
    "Compare the best wireless noise-cancelling headphones under $250 for coding in an open office and train commutes — focus on all-day comfort, multipoint pairing, and mic quality.";

  // 1. Domain-agnostic substantive intent detection
  assert.equal(isSubstantiveAppWorthyIntent(headphonesPrompt), true);
  assert.equal(isSubstantiveAppWorthyIntent("Compare PostgreSQL vs SQLite vs DuckDB for local analytics"), true);
  assert.equal(isSubstantiveAppWorthyIntent("Plan a relaxed Saturday afternoon itinerary with coffee and bookshops"), true);
  assert.equal(isSubstantiveAppWorthyIntent("Why is the sky blue?"), false);
  assert.equal(isSubstantiveAppWorthyIntent("Create a blank expense tracker for me to fill manually"), false);

  // 2. Zero false geographic anchor & zero weather/maps calls on non-spatial prompts
  assert.deepEqual(extractAnchorLocation(headphonesPrompt), {});
  assert.deepEqual(extractAnchorLocation("Compare local RAG tools for macOS"), {});
  const plan = planCrossAppResearch(makeCommand(headphonesPrompt), makeMockPlugins());
  assert.equal(plan.isRecommendationOrSynthesis, true);
  assert.equal(
    plan.calls.some((c) => c.pluginId === "weather" || c.pluginId === "maps-routing"),
    false,
    "Non-spatial headphone comparison must NEVER schedule weather or maps calls",
  );

  // 3. validateSubstantivePApp must NEVER convert raw SERP review headlines into fake candidate cards
  const serpGuides = [
    {
      title: "The Best Noise-Cancelling Headphones for 2026 - RTINGS",
      url: "https://example.com/rtings-anc-2026",
      snippet: "We tested 80+ wireless ANC headphones for office comfort and train noise.",
      source: "web-search",
    },
    {
      title: "Best noise cancelling headphones of 2026 - TechRadar",
      url: "https://example.com/techradar-anc-2026",
      snippet: "Top picks under $250 including Sony WH-CH720N and Soundcore Space Q45.",
      source: "web-search",
    },
  ];
  const gatedEmpty = validateSubstantivePApp({
    text: headphonesPrompt,
    lang: "en",
    intent: {
      action: "design",
      spec: {
        title: "Headphones",
        layout: "cards",
        fields: [{ id: "name", label: "Option", type: "text", required: true, options: [] }],
        month: null,
        filters: [],
        metrics: [{ id: "total", label: "Total", op: "count", field: null, where: null, equals: null, minus: null }],
        chart: null,
        limit: null,
        progress: null,
      },
    },
    research: {
      version: 1,
      query: headphonesPrompt,
      queriedAt: new Date().toISOString(),
      recommendations: [],
      guides: serpGuides,
      sources: [],
    },
  });
  assert.equal(gatedEmpty.repairedEmptyShell, true);
  assert.equal(
    gatedEmpty.research,
    undefined,
    "Must NOT attach empty/SERP-only research onto answer fallback (zero double-render)",
  );

  // 4. Structured PApp curation populates scenarioPicks, specs, ratings, bestFor, pros, tradeoffs & strips any accidental spatial/travel fields
  const mockCurateResponse = {
    headline: "Best ANC Headphones Under $250",
    takeaway: "Pick Sony WH-CH720N for 8h featherweight comfort, Bose QuietComfort (sale) for strongest train ANC, or Soundcore Space Q45 for value.",
    suggestedViewMode: "cards",
    suggestedSortBy: "recommended",
    composition: {
      moodPalette: "ocean-indigo",
      layoutTopology: "comparison-arena",
      scenarioPicks: [
        {
          scenarioLabel: "Best for 8h Coding",
          entityId: "sony-wh-ch720n",
          entityName: "Sony WH-CH720N",
          winningMetric: "192 g featherweight · 35h ANC",
          verdict: "Lightest clamping force for full-day open-office sessions.",
        },
        {
          scenarioLabel: "Best Train Commute ANC",
          entityId: "bose-qc",
          entityName: "Bose QuietComfort",
          winningMetric: "Class-leading low-freq ANC",
          verdict: "Quiets train rumble best when found on sale around $229–$249.",
        },
      ],
      blocks: [
        {
          type: "hero-spotlight",
          id: "hero-1",
          title: "Top Picks Under $250",
          insight: "Three standout wireless ANC headphones balanced for all-day coding comfort, multipoint switching, and train noise.",
          chips: [
            { label: "Budget", value: "Under $250", tone: "positive" },
            { label: "Multipoint", value: "All 3 support", tone: "accent" },
          ],
          visualMotif: "commerce",
        },
        {
          type: "comparison-arena",
          id: "compare-1",
          title: "Head-to-Head Breakdown",
          itemIds: ["sony-wh-ch720n", "bose-qc", "soundcore-q45"],
          dimensions: [
            {
              label: "Street Price",
              cells: [
                { itemId: "sony-wh-ch720n", value: "$100–$149" },
                { itemId: "bose-qc", value: "$229–$249 (sale)" },
                { itemId: "soundcore-q45", value: "$100–$149" },
              ],
            },
            {
              label: "Weight",
              cells: [
                { itemId: "sony-wh-ch720n", value: "192 g" },
                { itemId: "bose-qc", value: "240 g" },
                { itemId: "soundcore-q45", value: "292 g" },
              ],
            },
          ],
          verdict: "Sony WH-CH720N wins all-day weight; Bose QuietComfort wins train ANC.",
        },
        {
          type: "visual-card-catalog",
          id: "catalog-1",
          title: "Candidates",
          variant: "grid",
          itemIds: ["sony-wh-ch720n", "bose-qc", "soundcore-q45"],
        },
      ],
    },
    items: [
      {
        id: "sony-wh-ch720n",
        title: "Sony WH-CH720N",
        placeQuery: "",
        addressHint: "",
        category: "Featherweight Value",
        environment: "general",
        visualMotif: "commerce",
        bestFor: "Best for 8h Coding",
        specs: [
          { label: "Price", value: "$100–$149" },
          { label: "Weight", value: "192 g" },
          { label: "Battery", value: "35h ANC" },
        ],
        ratings: [
          { dimension: "All-day Comfort", score: 9.2, maxScore: 10, note: "Ultra-light 192 g frame" },
          { dimension: "Train ANC", score: 7.8, maxScore: 10, note: "Good mid/low reduction" },
          { dimension: "Mic Clarity", score: 8.1, maxScore: 10, note: "Clear voice pickup indoors" },
        ],
        pros: ["Featherweight 192 g build", "Reliable laptop+phone multipoint", "35h ANC battery"],
        tradeoffs: ["Does not fold flat", "No hard carrying case"],
        summary: "Ultra-light 192 g over-ear ANC headphones with smooth multipoint pairing.",
        tags: ["192g", "Multipoint"],
        contextFit: "All-day comfort",
        highlights: ["Supports dual-device Bluetooth switching", "USB-C fast charge gives 1h in 3 min"],
        bestTime: "",
        tips: "Disable speak-to-chat for uninterrupted coding.",
        scoreMetrics: [],
        sourceIndices: [0, 1],
      },
      {
        id: "bose-qc",
        title: "Bose QuietComfort",
        placeQuery: "",
        addressHint: "",
        category: "Commute ANC",
        environment: "general",
        visualMotif: "commerce",
        bestFor: "Best Train ANC",
        specs: [
          { label: "Price", value: "$229–$249" },
          { label: "Weight", value: "240 g" },
          { label: "Battery", value: "24h ANC" },
        ],
        ratings: [
          { dimension: "All-day Comfort", score: 9.0, maxScore: 10, note: "Plush earcups" },
          { dimension: "Train ANC", score: 9.4, maxScore: 10, note: "Top-tier rumble blocking" },
          { dimension: "Mic Clarity", score: 8.3, maxScore: 10, note: "Solid call isolation" },
        ],
        pros: ["Best-in-class train ANC", "Plush ear cushions", "Includes hard case"],
        tradeoffs: ["Needs sale price to stay under $250", "24h battery shorter than rivals"],
        summary: "Reference-grade train noise cancellation with plush pads when on sale under $250.",
        tags: ["Top ANC", "Hard Case"],
        contextFit: "Train commutes",
        highlights: ["Physical buttons work reliably with gloves", "Foldable hinges for backpack carry"],
        bestTime: "",
        tips: "Watch seasonal sales to snag under $250.",
        scoreMetrics: [],
        sourceIndices: [0],
      },
      {
        id: "soundcore-q45",
        title: "Soundcore Space Q45",
        placeQuery: "",
        addressHint: "",
        category: "Battery & Value",
        environment: "general",
        visualMotif: "commerce",
        bestFor: "Best Long Battery",
        specs: [
          { label: "Price", value: "$100–$149" },
          { label: "Weight", value: "292 g" },
          { label: "Battery", value: "50h ANC" },
        ],
        ratings: [
          { dimension: "All-day Comfort", score: 7.9, maxScore: 10, note: "Heavier on crown" },
          { dimension: "Train ANC", score: 8.4, maxScore: 10, note: "Adaptive 5-level ANC" },
          { dimension: "Mic Clarity", score: 7.7, maxScore: 10, note: "Decent in quiet offices" },
        ],
        pros: ["50h ANC battery life", "LDAC + multipoint support", "Hard travel case included"],
        tradeoffs: ["Heavier 292 g chassis", "Default EQ is V-shaped"],
        summary: "50-hour ANC marathoner with LDAC and hard case well below $150.",
        tags: ["50h ANC", "LDAC"],
        contextFit: "Long battery",
        highlights: ["App EQ easily tames treble spike", "Dual-device switching via app toggle"],
        bestTime: "",
        tips: "Enable Acoustic EQ preset for balanced vocals.",
        scoreMetrics: [],
        sourceIndices: [1],
      },
    ],
    paQuestions: [],
    paNote: "Want me to narrow this to foldable models or check mic samples for noisy cafes?",
  };

  const researchSeed = createEmptyCurationContext(makeCommand(headphonesPrompt));
  researchSeed.prefetched.guides = serpGuides;

  const curated = await curatePAppWithProvider(
    {
      id: "codex",
      infer: async () => mockCurateResponse,
    },
    makeCommand(headphonesPrompt),
    researchSeed,
    { signal: new AbortController().signal, allowEvidenceFree: true },
  );

  assert.ok(curated, "Structured curation must succeed");
  assert.equal(curated.curatedByLlm, true);
  assert.equal(curated.recommendations.length, 3);
  assert.equal(curated.scenarioPicks?.length, 2);
  assert.equal(curated.composition?.scenarioPicks?.length, 2);
  assert.equal(curated.recommendations[0].title, "Sony WH-CH720N");
  assert.equal(curated.recommendations[0].bestFor, "Best for 8h Coding");
  assert.equal(curated.recommendations[0].specs?.length, 3);
  assert.equal(curated.recommendations[0].ratings?.length, 3);
  assert.equal(curated.recommendations[0].scoreMetrics?.length, 3, "ratings auto-mirror to scoreMetrics");
  assert.equal(curated.recommendations[0].pros?.length, 3);
  assert.equal(curated.recommendations[0].tradeoffs?.length, 2);
  assert.ok((curated.takeawayEn?.length ?? 0) <= 160);

  // Zero travel / weather / indoor-outdoor / SERP-card leakage
  const serialized = JSON.stringify(curated);
  assert.equal(serialized.includes("Indoor & outdoor"), false);
  assert.equal(serialized.includes("Curated Guide"), false);
  assert.equal(serialized.includes("top spots"), false);
  assert.equal(curated.recommendations.every((r) => r.environment === "general"), true);
  assert.equal(curated.recommendations.every((r) => r.lat === undefined && r.lng === undefined), true);
  assert.equal(curated.recommendations.every((r) => r.weatherFitEn === undefined), true);

  // Spec uses domain-agnostic non-spatial field labels (NOT "Recommended Spot" or "Curated Local Guide")
  const spec = buildCrossAppRecommendationSpec(curated, "en");
  assert.equal(spec.fields[0].label, "Option");
  assert.equal(spec.fields.some((f) => f.label === "Location" || f.label === "Recommended Spot"), false);
  assert.equal(spec.title.includes("Local Guide"), false);

  // Preamble prose + fenced JSON extraction works cleanly across providers
  const messyModelText = `Sure, here is the structured PApp:\n\`\`\`json\n${JSON.stringify(mockCurateResponse)}\n\`\`\`\nHope this helps!`;
  const extracted = extractJsonObjectFromModelText(messyModelText);
  assert.ok(extracted && typeof extracted === "object");
  assert.equal((extracted as { headline?: string }).headline, "Best ANC Headphones Under $250");
});

// ============================================================================
// 4. R73: Smart Word-Boundary & CJK-Safe Truncation (`smartTruncate`)
// ============================================================================

test("R73.2: smartTruncate never chops mid-word or mid-year and handles CJK cleanly", () => {
  const headline = "Compare the best wireless noise-cancelling headphones for 2026";
  const cut24 = smartTruncate(headline, 24);
  assert.ok(cut24.length <= 24);
  assert.equal(cut24.includes("wireles"), false, `Must never chop 'wireless' to 'wireles': ${cut24}`);
  assert.equal(cut24, "Compare the best…");

  const provTitle = deriveProvisionalPAppTitle(headline);
  assert.equal(/\bwireles\b/.test(provTitle), false, `Provisional title must not chop 'wireless': ${provTitle}`);
  assert.equal(provTitle, "Compare the best wireless…");

  const card1 = smartTruncate("The Best Noise-Cancelling Headphones for 2026", 44);
  assert.equal(card1.includes("202"), false, `Must never chop '2026' to '202': ${card1}`);
  assert.equal(card1, "The Best Noise-Cancelling Headphones…");

  const card2 = smartTruncate("Best noise cancelling headphones of 2026", 39);
  assert.equal(card2.includes("of 20"), false, `Must never chop '2026' to '20': ${card2}`);
  assert.equal(card2, "Best noise cancelling headphones…");

  const card3 = smartTruncate("Best noise cancelling headphones we tested", 32);
  assert.equal(card3.includes("headp"), false, `Must never chop 'headphones' to 'headp': ${card3}`);
  assert.equal(card3, "Best noise cancelling…");

  const card4 = smartTruncate("Best headphones we use every day", 21);
  assert.equal(card4.includes("we us"), false, `Must never chop 'use' to 'us': ${card4}`);
  assert.equal(card4, "Best headphones…");

  const card5 = smartTruncate("Top headphones 2026 - 5 awesome picks", 25);
  assert.equal(card5.includes("5 aw"), false, `Must never chop 'awesome' to 'aw': ${card5}`);
  assert.equal(card5, "Top headphones 2026…");

  // Short strings stay untouched without ellipsis
  assert.equal(smartTruncate("Sony WH-CH720N", 24), "Sony WH-CH720N");

  // CJK clean boundary without dangling punctuation or connectors
  const zh = smartTruncate("对比三款适合长时间写代码与地铁通勤的降噪耳机，重点看舒适度与多设备切换", 24);
  assert.ok(zh.length <= 24);
  assert.ok(zh.endsWith("…"));
  assert.equal(/[，、的与和]$/.test(zh.slice(0, -1)), false, `Must not leave dangling CJK connector: ${zh}`);
});
