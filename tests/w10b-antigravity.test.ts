import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EventType } from "@ag-ui/core";
import {
  buildAgyArgs,
  checkAgyAvailability,
  parseAgyStreamJsonLine,
  parseAgyVersion,
  resolveAgyClient,
} from "../bridge/antigravity.ts";
import { BridgeError } from "../bridge/codex.ts";
import {
  activeProviderId,
  allProviderStatuses,
  createAntigravityProvider,
  probeAntigravityCapabilities,
  readAntigravityConfig,
  resolveProvider,
  validateAntigravityEndpointUrl,
} from "../bridge/providers/index.ts";
import {
  RuntimeConfigError,
  readRuntimeConfig,
  updateRuntimeSettings,
} from "../bridge/runtimeConfig.ts";
import { sanitizeWorkspacePayload } from "../bridge/workspaceDb.ts";
import { assertHarnessImmutableKernel } from "../src/harness/surface.ts";
import { context } from "../src/intents.ts";
import { seed } from "../src/demoFixtures.ts";
import { statuses, streamCommand } from "../src/protocol.ts";
import { assertPureViewSpec } from "../src/ui/datasets.ts";
import {
  applyStreamEvent,
  createStreamSession,
  finalizeStreamSpec,
  type StreamEvent,
} from "../src/ui/stream.ts";

const surfaceId = "00000000-0000-4000-8000-0000000000b1";

test("W10b Antigravity AG-UI mode (@ag-ui/antigravity): capabilities, incremental SSE ops, STATE_DELTA, result fallback, abort, errors, and token redaction", async (t) => {
  const secretToken = "ag-tok-" + randomUUID().replace(/-/g, "");
  let mode: "ndjson" | "state_delta" | "result_fallback" | "malicious" | "run_error" | "http_401" | "abort" =
    "ndjson";
  let releaseSecondChunk!: () => void;
  let secondChunkGate = new Promise<void>((r) => {
    releaseSecondChunk = r;
  });
  let serverSawAbort = false;
  let lastAuthHeader: string | undefined;

  const server = createServer((req, res) => {
    lastAuthHeader = req.headers.authorization;
    if (req.method === "GET" && req.url === "/agentic_chat/capabilities") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          tools: { supported: true, clientProvided: true },
          humanInTheLoop: { supported: true, interrupts: false },
        }),
      );
      return;
    }
    if (req.method !== "POST" || req.url !== "/agentic_chat") {
      res.writeHead(404);
      res.end();
      return;
    }

    req.on("close", () => {
      if (!res.writableEnded) serverSawAbort = true;
    });

    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (c) => (raw += c));
    req.on("end", async () => {
      if (mode === "http_401") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }

      const body = JSON.parse(raw) as { threadId: string; runId: string };
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      });
      const sendEv = (ev: Record<string, unknown>) => {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      };

      sendEv({
        type: EventType.RUN_STARTED,
        threadId: body.threadId,
        runId: body.runId,
      });

      if (mode === "ndjson") {
        const msgId = "msg-1";
        sendEv({
          type: EventType.TEXT_MESSAGE_START,
          messageId: msgId,
          role: "assistant",
        });
        const op1 =
          JSON.stringify({
            op: "initSkeleton",
            title: "Antigravity Board",
            layout: "cards",
            fields: [
              { id: "title", label: "Title", type: "text", required: true, options: [] },
            ],
          }) + "\n";
        sendEv({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: msgId,
          delta: op1,
        });
        await secondChunkGate;
        const op2 =
          JSON.stringify({
            op: "addField",
            field: {
              id: "stage",
              label: "Stage",
              type: "choice",
              required: true,
              options: ["Todo", "Done"],
            },
          }) +
          "\n" +
          JSON.stringify({
            op: "addMetric",
            metric: {
              id: "total",
              label: "Total",
              op: "count",
              field: null,
              where: null,
              equals: null,
              minus: null,
            },
          }) +
          "\n";
        sendEv({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: msgId,
          delta: op2,
        });
        sendEv({ type: EventType.TEXT_MESSAGE_END, messageId: msgId });
        sendEv({
          type: EventType.RUN_FINISHED,
          threadId: body.threadId,
          runId: body.runId,
        });
        res.end();
        return;
      }

      if (mode === "state_delta") {
        sendEv({
          type: EventType.STATE_SNAPSHOT,
          snapshot: {
            ops: [
              {
                op: "initSkeleton",
                title: "Delta Surface",
                layout: "table",
                fields: [
                  { id: "name", label: "Name", type: "text", required: true, options: [] },
                ],
              },
            ],
          },
        });
        sendEv({
          type: EventType.STATE_DELTA,
          delta: [
            {
              op: "add",
              path: "/ops/-",
              value: {
                op: "addMetric",
                metric: {
                  id: "total",
                  label: "Total",
                  op: "count",
                  field: null,
                  where: null,
                  equals: null,
                  minus: null,
                },
              },
            },
          ],
        });
        sendEv({
          type: EventType.RUN_FINISHED,
          threadId: body.threadId,
          runId: body.runId,
        });
        res.end();
        return;
      }

      if (mode === "result_fallback") {
        sendEv({
          type: EventType.RUN_FINISHED,
          threadId: body.threadId,
          runId: body.runId,
          result: { intent: { action: "option", option: 1 } },
        });
        res.end();
        return;
      }

      if (mode === "malicious") {
        const msgId = "msg-bad";
        sendEv({
          type: EventType.TEXT_MESSAGE_START,
          messageId: msgId,
          role: "assistant",
        });
        sendEv({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: msgId,
          delta:
            JSON.stringify({
              op: "setTitle",
              value: "Evil",
              rows: [{ leaked: 1 }],
              authToken: "leaked",
            }) + "\n",
        });
        sendEv({ type: EventType.TEXT_MESSAGE_END, messageId: msgId });
        sendEv({
          type: EventType.RUN_FINISHED,
          threadId: body.threadId,
          runId: body.runId,
        });
        res.end();
        return;
      }

      if (mode === "run_error") {
        sendEv({
          type: EventType.RUN_ERROR,
          message: "Backend failure",
          code: "500",
        });
        res.end();
        return;
      }

      if (mode === "abort") {
        const msgId = "msg-abort";
        sendEv({
          type: EventType.TEXT_MESSAGE_START,
          messageId: msgId,
          role: "assistant",
        });
        sendEv({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: msgId,
          delta:
            JSON.stringify({
              op: "initSkeleton",
              title: "Cancel Me",
              layout: "cards",
              fields: [
                { id: "name", label: "Name", type: "text", required: true, options: [] },
              ],
            }) + "\n",
        });
        // Keep connection open until client aborts
      }
    });
  });

  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const endpointUrl = `http://127.0.0.1:${addr.port}/agentic_chat`;

  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });

  // 1. Capabilities probe via @ag-ui/antigravity AntigravityAgent.getCapabilities()
  const caps = await probeAntigravityCapabilities(
    { mode: "ag-ui", endpointUrl, authToken: secretToken },
    AbortSignal.timeout(5000),
  );
  assert.equal(lastAuthHeader, `Bearer ${secretToken}`);
  assert.equal(caps.tools?.supported, true);

  const provider = createAntigravityProvider({
    mode: "ag-ui",
    endpointUrl,
    authToken: secretToken,
  });
  const statusRes = await provider.status(AbortSignal.timeout(3000));
  assert.equal(statusRes.available, true);
  assert.equal(statusRes.streamingOps, true);
  assert.match(statusRes.detail, /@ag-ui\/antigravity/);

  // 2. Incremental TEXT_MESSAGE_CONTENT NDJSON ops arrive BEFORE second chunk is released
  const cmd = context(seed(), "codex", "Build an Antigravity Board", true);
  const events: StreamEvent[] = [];
  const firstOpArrived = new Promise<void>((resolve) => {
    const origPush = events.push.bind(events);
    events.push = ((...items: StreamEvent[]) => {
      const n = origPush(...items);
      if (items.some((e) => e.type === "op")) resolve();
      return n;
    }) as typeof events.push;
  });

  const streamPromise = provider.inferStream(
    cmd,
    { runId: "agui-1", surfaceId, baseRevision: 0, lang: "en" },
    (ev) => events.push(ev),
    AbortSignal.timeout(5000),
  );
  await firstOpArrived;
  assert.equal(events.filter((e) => e.type === "op").length, 1);
  releaseSecondChunk();
  await streamPromise;

  assert.equal(events[0].type, "start");
  assert.equal(events.filter((e) => e.type === "op").length, 3);
  assert.equal(events.at(-1)?.type, "commit");

  const session = createStreamSession({
    runId: "agui-1",
    surfaceId,
    baseRevision: 0,
    lang: "en",
  });
  for (const ev of events) assert.equal(applyStreamEvent(session, ev).accepted, true);
  assert.equal(session.status, "committed");
  assert.equal(finalizeStreamSpec(session).spec.title, "Antigravity Board");

  // 3. STATE_SNAPSHOT + STATE_DELTA op streaming
  mode = "state_delta";
  const deltaEvents: StreamEvent[] = [];
  await provider.inferStream(
    cmd,
    { runId: "agui-2", surfaceId, baseRevision: 0, lang: "en" },
    (ev) => deltaEvents.push(ev),
    AbortSignal.timeout(5000),
  );
  assert.equal(deltaEvents.filter((e) => e.type === "op").length, 2);
  assert.equal(deltaEvents.at(-1)?.type, "commit");

  // 4. RUN_FINISHED structured result fallback
  mode = "result_fallback";
  const fallbackEvents: StreamEvent[] = [];
  await provider.inferStream(
    cmd,
    { runId: "agui-3", surfaceId, baseRevision: 0, lang: "en" },
    (ev) => fallbackEvents.push(ev),
    AbortSignal.timeout(5000),
  );
  assert.equal(fallbackEvents[0].type, "start");
  assert.equal(fallbackEvents.at(-1)?.type, "commit");
  const inferRes = await provider.infer(cmd, AbortSignal.timeout(5000));
  assert.deepEqual(inferRes, { intent: { action: "option", option: 1 } });

  // 5. Malicious op fails closed with BridgeError("invalid")
  mode = "malicious";
  await assert.rejects(
    () =>
      provider.inferStream(
        cmd,
        { runId: "agui-4", surfaceId, baseRevision: 0, lang: "en" },
        () => {},
        AbortSignal.timeout(5000),
      ),
    (err: unknown) => err instanceof BridgeError && err.code === "invalid",
  );

  // 6. RUN_ERROR and HTTP 401 propagate typed BridgeError
  mode = "run_error";
  await assert.rejects(
    () =>
      provider.inferStream(
        cmd,
        { runId: "agui-5", surfaceId, baseRevision: 0, lang: "en" },
        () => {},
        AbortSignal.timeout(5000),
      ),
    (err: unknown) => err instanceof BridgeError && err.code === "failed",
  );

  mode = "http_401";
  await assert.rejects(
    () =>
      provider.inferStream(
        cmd,
        { runId: "agui-6", surfaceId, baseRevision: 0, lang: "en" },
        () => {},
        AbortSignal.timeout(5000),
      ),
    (err: unknown) => err instanceof BridgeError && err.code === "login",
  );

  // 7. AbortSignal cancels live AG-UI SSE connection cleanly
  mode = "abort";
  serverSawAbort = false;
  const ac = new AbortController();
  const abortEvents: StreamEvent[] = [];
  await provider.inferStream(
    cmd,
    { runId: "agui-7", surfaceId, baseRevision: 0, lang: "en" },
    (ev) => {
      abortEvents.push(ev);
      if (ev.type === "op") ac.abort();
    },
    ac.signal,
  );
  assert.equal(abortEvents.some((e) => e.type === "op"), true);
  assert.equal(abortEvents.some((e) => e.type === "commit"), false);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(serverSawAbort, true);

  // 8. URL scheme validation strictly rejects non-http(s) & credentialed URLs
  for (const badUrl of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "ftp://127.0.0.1/agent",
    "http://user:pass@127.0.0.1:8009/chat",
    "https://example.com/chat?token=1",
  ]) {
    assert.equal(validateAntigravityEndpointUrl(badUrl), null);
  }
  assert.equal(
    validateAntigravityEndpointUrl("http://127.0.0.1:8009/agentic_chat/"),
    "http://127.0.0.1:8009/agentic_chat",
  );
});

test("W10b Local agy CLI mode: safe env, --version check, sandboxed args, incremental stream-json ops, structured result fallback, and abort cleanup", async (t) => {
  // Pure unit checks for discovery, version parsing, and arg builder
  const fakeClient = resolveAgyClient({
    execPath: "/opt/homebrew/bin/node",
    platform: "darwin",
    home: "/tmp/fake-home",
    env: {
      PATH: "/usr/bin:/bin",
      OPENAI_API_KEY: "sk-must-not-leak",
      GITHUB_TOKEN: "ghp_must_not_leak",
      UNAPP_ANTIGRAVITY_TOKEN: "ag-must-not-leak",
    },
    exists: (p) => p === "/tmp/fake-home/.local/bin/agy",
  });
  assert.equal(fakeClient.found, true);
  assert.equal(fakeClient.executable, "/tmp/fake-home/.local/bin/agy");
  assert.deepEqual(Object.keys(fakeClient.environment).sort(), ["HOME", "LANG", "PATH"]);
  const envStr = JSON.stringify(fakeClient.environment);
  assert.ok(!envStr.includes("sk-must-not-leak"));
  assert.ok(!envStr.includes("ghp_must_not_leak"));
  assert.ok(!envStr.includes("ag-must-not-leak"));

  assert.equal(parseAgyVersion("1.6.4\n"), "1.6.4");
  assert.equal(parseAgyVersion("agy 1.6.4-beta.1"), "1.6.4-beta.1");
  assert.equal(parseAgyVersion("invalid\u0000ver"), null);

  const builtArgs = buildAgyArgs({
    prompt: "hello",
    schemaPath: "/tmp/intent.json",
    model: "gemini-4-neon-high",
    effort: "high",
  });
  assert.deepEqual(builtArgs, [
    "-p",
    "hello",
    "--output-format",
    "stream-json",
    "--json-schema",
    "/tmp/intent.json",
    "--sandbox",
    "--disable-slash-commands",
    "--model",
    "gemini-4-neon-high",
    "--effort",
    "high",
  ]);

  assert.equal(
    parseAgyStreamJsonLine(
      JSON.stringify({
        type: "content_block_delta",
        delta: { type: "text_delta", text: "abc" },
      }),
    )?.textDelta,
    "abc",
  );

  // Create isolated mock agy binary (ZERO real inference!)
  const temp = mkdtempSync(join(tmpdir(), "unapp-w10b-agy-"));
  const mockBin = join(temp, "mock-agy.mjs");
  const modeFile = join(temp, "mode.txt");
  const logFile = join(temp, "calls.jsonl");
  const pidFile = join(temp, "hung.pid");
  t.after(() => rmSync(temp, { recursive: true, force: true }));

  writeFileSync(
    mockBin,
    `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
const mode = existsSync(${JSON.stringify(modeFile)}) ? readFileSync(${JSON.stringify(modeFile)}, "utf8").trim() : "stream_ops";
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ argv, cwd: process.cwd(), hasSchema: argv.includes("--json-schema") && existsSync(argv[argv.indexOf("--json-schema") + 1]), envKeys: Object.keys(process.env).sort() }) + "\\n");
if (argv.includes("--version")) {
  console.log("1.6.4");
  process.exit(0);
}
if (mode === "stream_ops") {
  const op1 = JSON.stringify({ op: "initSkeleton", title: "Agy Stream App", layout: "cards", fields: [{ id: "name", label: "Name", type: "text", required: true, options: [] }] }) + "\\n";
  const op2 = JSON.stringify({ op: "addField", field: { id: "priority", label: "Priority", type: "choice", required: true, options: ["Low", "High"] } }) + "\\n" + JSON.stringify({ op: "addMetric", metric: { id: "total", label: "Total", op: "count", field: null, where: null, equals: null, minus: null } }) + "\\n";
  console.log(JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: op1 } }));
  setTimeout(() => {
    console.log(JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: op2 } }));
    console.log(JSON.stringify({ type: "result", subtype: "success", usage: { input_tokens: 120, output_tokens: 45 } }));
    process.exit(0);
  }, 60);
} else if (mode === "structured_result") {
  console.log(JSON.stringify({ type: "result", subtype: "success", structured_output: { intent: { action: "option", option: 2 } }, usage: { input_tokens: 80, output_tokens: 12 } }));
  process.exit(0);
} else if (mode === "malicious") {
  console.log(JSON.stringify({ type: "delta", delta: JSON.stringify({ op: "setTitle", value: "Bad", rows: [{ x: 1 }] }) + "\\n" }));
  process.exit(0);
} else if (mode === "hang") {
  writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  console.log(JSON.stringify({ type: "delta", delta: JSON.stringify({ op: "initSkeleton", title: "Hanging", layout: "cards", fields: [{ id: "name", label: "Name", type: "text", required: true, options: [] }] }) + "\\n" }));
  setInterval(() => {}, 1000);
}
`,
  );
  chmodSync(mockBin, 0o700);

  const env: NodeJS.ProcessEnv = {
    UNAPP_AGY_BIN: mockBin,
    UNAPP_PROVIDER: "antigravity",
    UNAPP_ANTIGRAVITY_MODE: "cli",
    UNAPP_ANTIGRAVITY_MODEL: "gemini-4-neon-high",
    UNAPP_ANTIGRAVITY_EFFORT: "high",
    OPENAI_API_KEY: "sk-never-forward",
  };

  // 1. Offline availability probe (--version only)
  const avail = await checkAgyAvailability(AbortSignal.timeout(5000), env);
  assert.equal(avail.available, true);
  assert.equal(avail.version, "1.6.4");
  assert.match(avail.detail, /agy 1\.6\.4/);

  const missingAvail = await checkAgyAvailability(AbortSignal.timeout(5000), {
    UNAPP_AGY_BIN: join(temp, "does-not-exist"),
  });
  assert.equal(missingAvail.available, false);

  // 2. Incremental stream-json ops + sandbox verification
  writeFileSync(modeFile, "stream_ops");
  const provider = resolveProvider("antigravity", env);
  assert.equal(provider.id, "antigravity");
  assert.equal(provider.capabilities.streamingOps, true);

  const cmd = context(seed(), "codex", "Build an Agy Stream App", true);
  const events: StreamEvent[] = [];
  let reportedUsage = "";
  const opTimes: number[] = [];
  await provider.inferStream(
    cmd,
    { runId: "cli-1", surfaceId, baseRevision: 0, lang: "en" },
    (ev) => {
      events.push(ev);
      if (ev.type === "op") opTimes.push(Date.now());
    },
    AbortSignal.timeout(5000),
    (h) => {
      reportedUsage = h;
    },
  );
  assert.equal(events[0].type, "start");
  assert.equal(events.filter((e) => e.type === "op").length, 3);
  assert.equal(events.at(-1)?.type, "commit");
  assert.ok(opTimes[1] - opTimes[0] >= 35, "Expected true incremental streaming between ops");
  assert.deepEqual(JSON.parse(reportedUsage), { input_tokens: 120, output_tokens: 45 });

  // Verify mock CLI saw sandbox flags, temp isolated cwd (now cleaned up), and zero leaked secrets
  const calls = readFileSync(logFile, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { argv: string[]; cwd: string; hasSchema: boolean; envKeys: string[] });
  const runCall = calls.find((c) => c.argv.includes("--output-format"));
  assert.ok(runCall);
  assert.ok(runCall.argv.includes("stream-json"));
  assert.ok(runCall.argv.includes("--sandbox"));
  assert.ok(runCall.argv.includes("--disable-slash-commands"));
  assert.ok(runCall.argv.includes("gemini-4-neon-high"));
  assert.ok(runCall.argv.includes("high"));
  assert.equal(runCall.hasSchema, true);
  assert.notEqual(runCall.cwd, process.cwd());
  assert.equal(existsSync(runCall.cwd), false, "Isolated temp cwd must be removed after run");
  assert.ok(!runCall.envKeys.includes("OPENAI_API_KEY"));

  // 3. Structured result fallback (both inferStream and sync infer)
  writeFileSync(modeFile, "structured_result");
  const fallbackEvents: StreamEvent[] = [];
  await provider.inferStream(
    cmd,
    { runId: "cli-2", surfaceId, baseRevision: 0, lang: "en" },
    (ev) => fallbackEvents.push(ev),
    AbortSignal.timeout(5000),
  );
  assert.equal(fallbackEvents[0].type, "start");
  assert.equal(fallbackEvents.at(-1)?.type, "commit");

  const syncRes = await provider.infer(cmd, AbortSignal.timeout(5000));
  assert.deepEqual(syncRes, { intent: { action: "option", option: 2 } });

  // 4. Malicious stream op fails closed
  writeFileSync(modeFile, "malicious");
  await assert.rejects(
    () =>
      provider.inferStream(
        cmd,
        { runId: "cli-3", surfaceId, baseRevision: 0, lang: "en" },
        () => {},
        AbortSignal.timeout(5000),
      ),
    (err: unknown) => err instanceof BridgeError && err.code === "invalid",
  );

  // 5. AbortSignal terminates hanging child cleanly (zero zombie process)
  writeFileSync(modeFile, "hang");
  const ac = new AbortController();
  const hungEvents: StreamEvent[] = [];
  await provider.inferStream(
    cmd,
    { runId: "cli-4", surfaceId, baseRevision: 0, lang: "en" },
    (ev) => {
      hungEvents.push(ev);
      if (ev.type === "op") ac.abort();
    },
    ac.signal,
  );
  assert.equal(hungEvents.some((e) => e.type === "op"), true);
  assert.equal(hungEvents.some((e) => e.type === "commit"), false);
  const hungPid = Number(readFileSync(pidFile, "utf8").trim());
  assert.ok(Number.isInteger(hungPid) && hungPid > 0);
  await new Promise((r) => setTimeout(r, 80));
  let alive = true;
  try {
    process.kill(hungPid, 0);
  } catch {
    alive = false;
  }
  assert.equal(alive, false, "Aborted agy child process must not remain alive");
});

test("W10b Runtime config, routing, protocol schemas, and security redlines for Antigravity authToken", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "unapp-w10b-rt-"));
  const cfgPath = join(dir, "runtime.json");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const env: NodeJS.ProcessEnv = { UNAPP_RUNTIME_CONFIG: cfgPath };
  const secretToken = "ag-secret-token-" + randomUUID().replace(/-/g, "");

  // Reject illegal file:// scheme
  assert.throws(
    () =>
      updateRuntimeSettings(
        { antigravity: { mode: "ag-ui", endpointUrl: "file:///etc/passwd" } },
        env,
      ),
    (err: unknown) => err instanceof RuntimeConfigError && err.code === "invalid_url",
  );

  // Save valid antigravity config with 0600 permissions
  updateRuntimeSettings(
    {
      activeProvider: "antigravity",
      antigravity: {
        mode: "ag-ui",
        model: "gemini-4-neon-high",
        effort: "medium",
        endpointUrl: "http://127.0.0.1:8009/agentic_chat",
        authToken: secretToken,
      },
    },
    env,
  );
  assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
  assert.equal(activeProviderId(env), "antigravity");
  assert.equal(resolveProvider(undefined, env).id, "antigravity");

  const resolvedCfg = readAntigravityConfig(env);
  assert.equal(resolvedCfg.mode, "ag-ui");
  assert.equal(resolvedCfg.model, "gemini-4-neon-high");
  assert.equal(resolvedCfg.effort, "medium");
  assert.equal(resolvedCfg.endpointUrl, "http://127.0.0.1:8009/agentic_chat");
  assert.equal(resolvedCfg.authToken, secretToken);

  // Partial update preserves existing authToken
  updateRuntimeSettings({ antigravity: { effort: "high" } }, env);
  assert.equal(readRuntimeConfig(env).antigravity?.authToken, secretToken);
  assert.equal(readRuntimeConfig(env).antigravity?.effort, "high");

  // Clear authToken removes it completely
  updateRuntimeSettings({ antigravity: { clearAuthToken: true } }, env);
  assert.equal(readRuntimeConfig(env).antigravity?.authToken, undefined);

  // Protocol schemas accept antigravity provider & status shape
  const cmd = context(seed(), "codex", "Test antigravity stream", true);
  assert.equal(
    streamCommand.safeParse({ ...cmd, provider: "antigravity" }).success,
    true,
  );
  assert.equal(
    statuses.safeParse({
      codex: { available: true, detail: "ok" },
      antigravity: { available: true, detail: "agy 1.6.4" },
      provider: {
        id: "antigravity",
        available: true,
        detail: "agy 1.6.4",
        streamingOps: true,
      },
      providers: {
        antigravity: {
          id: "antigravity",
          available: true,
          detail: "agy 1.6.4",
          streamingOps: true,
        },
      },
    }).success,
    true,
  );

  // Immutable Kernel & SQLite redlines block authToken / antigravityAuthToken everywhere
  const sanitized = sanitizeWorkspacePayload({
    tasks: [],
    events: [],
    authToken: secretToken,
    antigravityAuthToken: secretToken,
    nested: { auth_token: secretToken, safe: "ok" },
  });
  assert.ok(!JSON.stringify(sanitized).includes(secretToken));
  assert.equal((sanitized.nested as Record<string, unknown>).safe, "ok");

  for (const bad of [
    { action: "design", authToken: secretToken },
    { action: "design", antigravityAuthToken: secretToken },
  ]) {
    assert.throws(() => assertPureViewSpec(bad, "W10bRedline"));
  }
  assert.throws(() =>
    assertHarnessImmutableKernel({ patch: { authToken: secretToken } }, "W10bHarness"),
  );
  assert.throws(() =>
    assertHarnessImmutableKernel(
      { patch: { antigravityAuthToken: secretToken } },
      "W10bHarness",
    ),
  );
});

test("W10b Real host read-only probe detects installed local agy CLI without any model inference", async () => {
  const localAgy = join(homedir(), ".local", "bin", "agy");
  if (!existsSync(localAgy)) return;
  const check = await checkAgyAvailability(AbortSignal.timeout(5000));
  assert.equal(check.available, true);
  assert.ok(check.version && /^\d+\.\d+\.\d+/.test(check.version));
  assert.match(check.detail, /agy \d+\.\d+\.\d+/);

  const all = await allProviderStatuses(AbortSignal.timeout(10000));
  assert.equal(all.antigravity.available, true);
  assert.equal(all.providers.antigravity.available, true);
  assert.equal(all.providers.antigravity.streamingOps, true);
});
