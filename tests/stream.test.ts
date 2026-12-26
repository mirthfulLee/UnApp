import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { beforeEach, test } from "node:test";
import {
  applyStreamEvent,
  createStreamSession,
  DirtyStateTracker,
  finalizeStreamSpec,
  projectDraftSpec,
  SseLineParser,
  validateStreamOp,
  type StreamEvent,
} from "../src/ui/stream.ts";
import { buildProvisionalMini } from "../src/studio.ts";
import {
  MINI_RECORDS_DATASET_ID,
  readMiniBinding,
} from "../src/data/store.ts";
import { allowed } from "../bridge/http.ts";
import {
  activeProviderId,
  codexProvider,
  createOpenAICompatibleProvider,
  demoStreamProvider,
  intentToStreamEvents,
  resolveProvider,
} from "../bridge/providers/index.ts";
import {
  beginUi,
  clearUi,
  countOpUi,
  finishUi,
  markCommitUi,
  markFirstBindUi,
  markFirstOpUi,
  readUi,
  sumUi,
} from "../src/uiMetrics.ts";
import { LocalAgent } from "../src/agent.ts";
import { active, blankWorkspace, type Workspace } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";
import { context } from "../src/intents.ts";
import { maxBytes, streamCommand, type Command } from "../src/protocol.ts";

const store = new Map<string, string>();
beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });
  store.clear();
  clearUi();
});

const surfaceId = "11111111-1111-4111-8111-111111111111";

test("Stream protocol enforces envelope, monotonic seq, stale revision, and red-line op purity", () => {
  const session = createStreamSession({
    runId: "run-1",
    surfaceId,
    baseRevision: 2,
    lang: "en",
  });

  // Op before start is rejected
  const beforeStart = applyStreamEvent(session, {
    type: "op",
    runId: "run-1",
    surfaceId,
    baseRevision: 2,
    seq: 1,
    op: { op: "setTitle", value: "Too Early" },
  });
  assert.equal(beforeStart.accepted, false);
  assert.equal(beforeStart.reason, "not_started");

  // Valid start
  const started = applyStreamEvent(session, {
    type: "start",
    runId: "run-1",
    surfaceId,
    baseRevision: 2,
    seq: 1,
    mode: "create",
    provider: "demo-stream",
  });
  assert.equal(started.accepted, true);
  assert.equal(session.status, "streaming");

  // Stale runId, mismatched surfaceId, stale baseRevision, duplicate/out-of-order seq are all dropped
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      runId: "run-old",
      surfaceId,
      baseRevision: 2,
      seq: 2,
      op: { op: "setTitle", value: "Stale Run" },
    }).reason,
    "stale_run",
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      runId: "run-1",
      surfaceId: "22222222-2222-4222-8222-222222222222",
      baseRevision: 2,
      seq: 2,
      op: { op: "setTitle", value: "Wrong Surface" },
    }).reason,
    "surface_mismatch",
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      runId: "run-1",
      surfaceId,
      baseRevision: 1,
      seq: 2,
      op: { op: "setTitle", value: "Stale Rev" },
    }).reason,
    "stale_revision",
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      runId: "run-1",
      surfaceId,
      baseRevision: 2,
      seq: 1,
      op: { op: "setTitle", value: "Dup Seq" },
    }).reason,
    "out_of_order_seq",
  );

  // Valid skeleton op
  const op1 = applyStreamEvent(session, {
    type: "op",
    runId: "run-1",
    surfaceId,
    baseRevision: 2,
    seq: 2,
    op: {
      op: "initSkeleton",
      title: "Orbit Log",
      layout: "cards",
      fields: [
        { id: "name", label: "Object", type: "text", required: true, options: [] },
      ],
    },
  });
  assert.equal(op1.accepted, true);
  assert.equal(op1.firstOp, true);

  // Provisional projection renders immediately even before final metrics arrive,
  // while strict finalizeStreamSpec rejects an incomplete draft!
  const proj1 = projectDraftSpec(session);
  assert.equal(proj1.ready, true);
  assert.equal(proj1.complete, false);
  assert.equal(proj1.spec?.title, "Orbit Log");
  assert.throws(() => finalizeStreamSpec(session));

  // Commit with incomplete draft (no metrics yet) is rejected
  const earlyCommit = applyStreamEvent(session, {
    type: "commit",
    runId: "run-1",
    surfaceId,
    baseRevision: 2,
    seq: 3,
  });
  assert.equal(earlyCommit.accepted, false);
  assert.equal(earlyCommit.reason, "invalid_commit");
  assert.equal(session.status, "streaming");

  // Malicious ops with embedded data, grants, or write directives are rejected atomically
  for (const badOp of [
    { op: "setTitle", value: "Evil", rows: [{ id: "1" }] },
    { op: "setTitle", value: "Evil", data: [1, 2, 3] },
    { op: "setTitle", value: "Evil", grant: "write" },
    { op: "setTitle", value: "Evil", allowWrite: true },
    { op: "setTitle", value: "Evil", deleteRow: "1" },
    {
      op: "bindDataset",
      binding: {
        bindingId: "bad",
        nodeId: "records",
        slot: "rows",
        datasetId: MINI_RECORDS_DATASET_ID,
        bypassReadKey: true,
      },
    },
  ]) {
    assert.throws(() => validateStreamOp(badOp));
    const res = applyStreamEvent(session, {
      type: "op",
      runId: "run-1",
      surfaceId,
      baseRevision: 2,
      seq: 3,
      op: badOp,
    });
    assert.equal(res.accepted, false);
    assert.equal(res.reason, "invalid_op");
  }
  // Draft title remained unpolluted
  assert.equal(session.draft.title, "Orbit Log");

  // Add metric + pure dataset binding + commit
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      runId: "run-1",
      surfaceId,
      baseRevision: 2,
      seq: 3,
      op: {
        op: "bindDataset",
        binding: {
          bindingId: "mini:records",
          nodeId: "records",
          slot: "rows",
          datasetId: MINI_RECORDS_DATASET_ID,
          requiredCapability: "local",
        },
      },
    }).accepted,
    true,
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      runId: "run-1",
      surfaceId,
      baseRevision: 2,
      seq: 4,
      op: {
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
    }).accepted,
    true,
  );
  const committed = applyStreamEvent(session, {
    type: "commit",
    runId: "run-1",
    surfaceId,
    baseRevision: 2,
    seq: 5,
  });
  assert.equal(committed.accepted, true);
  assert.equal(session.status, "committed");

  // Further events after terminal state are ignored
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      runId: "run-1",
      surfaceId,
      baseRevision: 2,
      seq: 6,
      op: { op: "setTitle", value: "Late" },
    }).reason,
    "terminal_session",
  );
});

test("DirtyStateTracker protects user edits and preserves W2 Dataset data across ops and commit", () => {
  const dirty = new DirtyStateTracker();
  const session = createStreamSession({
    runId: "run-dirty",
    surfaceId,
    baseRevision: 0,
    lang: "en",
    dirty,
  });

  applyStreamEvent(session, {
    type: "start",
    runId: "run-dirty",
    surfaceId,
    baseRevision: 0,
    seq: 1,
  });
  applyStreamEvent(session, {
    type: "op",
    runId: "run-dirty",
    surfaceId,
    baseRevision: 0,
    seq: 2,
    op: {
      op: "initSkeleton",
      title: "Mission Log",
      layout: "cards",
      fields: [
        { id: "name", label: "Name", type: "text", required: true, options: [] },
        {
          id: "status",
          label: "Status",
          type: "choice",
          required: true,
          options: ["Open", "Done"],
        },
      ],
    },
  });
  applyStreamEvent(session, {
    type: "op",
    runId: "run-dirty",
    surfaceId,
    baseRevision: 0,
    seq: 3,
    op: { op: "setFilters", filters: ["status"], month: null },
  });

  const proj1 = projectDraftSpec(session);
  const mini1 = buildProvisionalMini(surfaceId, proj1.spec!, {
    source: "Stream demo",
    dirty,
  });
  // Simulate already-hydrated W2 dataset row on the Mini
  mini1.rows = [{ id: "r1", values: { name: "Voyager", status: "Open" } }];
  mini1.datasets![MINI_RECORDS_DATASET_ID].data = mini1.rows;
  mini1.datasets![MINI_RECORDS_DATASET_ID].revision = 7;

  // User interacts mid-stream: types search, selects filter, switches to table, types form draft
  dirty.markSearch("Voyager");
  dirty.markFilter("status", "Open");
  dirty.markLayout("table");
  dirty.markOrder("首列升序");
  dirty.markDraftField("name", "Cassini");
  dirty.markSelected("r1");

  // Later streaming ops attempt to reset layout/search/filter
  applyStreamEvent(session, {
    type: "op",
    runId: "run-dirty",
    surfaceId,
    baseRevision: 0,
    seq: 4,
    op: { op: "setLayout", value: "cards" },
  });
  applyStreamEvent(session, {
    type: "op",
    runId: "run-dirty",
    surfaceId,
    baseRevision: 0,
    seq: 5,
    op: {
      op: "setViewState",
      search: "",
      filter: { status: "Done" },
      order: "最新录入",
    },
  });
  applyStreamEvent(session, {
    type: "op",
    runId: "run-dirty",
    surfaceId,
    baseRevision: 0,
    seq: 6,
    op: {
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
  });
  applyStreamEvent(session, {
    type: "commit",
    runId: "run-dirty",
    surfaceId,
    baseRevision: 0,
    seq: 7,
  });

  const final = finalizeStreamSpec(session);
  const mini2 = buildProvisionalMini(surfaceId, final.spec, {
    existing: mini1,
    viewOverrides: final.viewOverrides,
    dirty,
  });

  assert.equal(mini2.id, surfaceId);
  assert.equal(mini2.search, "Voyager");
  assert.equal(mini2.filter.status, "Open");
  assert.equal(mini2.layout, "table");
  assert.equal(mini2.order, "首列升序");
  assert.deepEqual(dirty.getDraft(), { name: "Cassini" });
  assert.equal(dirty.getSelected(), "r1");
  // W2 Dataset data & rows were preserved untouched!
  const binding = readMiniBinding(mini2, "records");
  assert.equal(binding.status, "ready");
  assert.equal(binding.data?.length, 1);
  assert.equal(binding.data?.[0].values.name, "Voyager");
});

test("ModelProvider routing, capabilities, and Codex app-server / single-shot wrapper", async () => {
  assert.equal(codexProvider.capabilities.streamingOps, true);
  assert.equal(demoStreamProvider.capabilities.streamingOps, true);
  assert.equal(activeProviderId({}), "codex");
  // demo-stream requires explicit UNAPP_ENABLE_TEST_DEMO=1; product mode falls back to codex
  assert.equal(activeProviderId({ UNAPP_PROVIDER: "demo-stream" }), "codex");
  assert.equal(
    activeProviderId({
      UNAPP_PROVIDER: "demo-stream",
      UNAPP_ENABLE_TEST_DEMO: "1",
    }),
    "demo-stream",
  );
  // openai-compatible does NOT activate unless apiBase and model are explicitly configured
  assert.equal(activeProviderId({ UNAPP_PROVIDER: "openai-compatible" }), "codex");
  assert.equal(
    activeProviderId({
      UNAPP_PROVIDER: "openai-compatible",
      UNAPP_API_BASE: "http://127.0.0.1:9999/v1",
      UNAPP_MODEL: "test-model",
    }),
    "openai-compatible",
  );
  assert.equal(
    resolveProvider("demo-stream", { UNAPP_ENABLE_TEST_DEMO: "1" }).id,
    "demo-stream",
  );

  // intentToStreamEvents wraps a validated design intent into monotonic start -> op... -> commit
  const events = intentToStreamEvents(
    {
      action: "design",
      spec: {
        title: "Codex Wrapped",
        layout: "table",
        fields: [
          { id: "title", label: "Title", type: "text", required: true, options: [] },
          {
            id: "state",
            label: "State",
            type: "choice",
            required: true,
            options: ["Todo", "Done"],
          },
        ],
        month: null,
        filters: ["state"],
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
        ],
        chart: { metric: "count", group: "state", style: "bars" },
        limit: null,
        progress: null,
      },
    },
    { runId: "wrap-1", surfaceId, baseRevision: 0, lang: "en" },
    "codex",
    JSON.stringify({ input_tokens: 100, output_tokens: 50 }),
  );
  assert.equal(events[0].type, "start");
  assert.equal(events.at(-1)?.type, "commit");
  const session = createStreamSession({
    runId: "wrap-1",
    surfaceId,
    baseRevision: 0,
    lang: "en",
  });
  for (const ev of events) {
    assert.equal(applyStreamEvent(session, ev).accepted, true);
  }
  assert.equal(session.status, "committed");
  assert.equal(finalizeStreamSpec(session).spec.title, "Codex Wrapped");

  // demo-stream runs 100% offline and streams valid multi-frame ops
  const demoEvents: StreamEvent[] = [];
  const cmd = context(seed(), "codex", "Build an Orbit Log tracker", true);
  await demoStreamProvider.inferStream(
    cmd,
    { runId: "demo-1", surfaceId, baseRevision: 0, lang: "en", delayMs: 0 },
    (ev) => demoEvents.push(ev),
    AbortSignal.timeout(5000),
  );
  assert.equal(demoEvents[0].type, "start");
  assert.ok(demoEvents.filter((e) => e.type === "op").length >= 6);
  assert.equal(demoEvents.at(-1)?.type, "commit");
});

test("openai-compatible adapter streams NDJSON ops incrementally from offline mock HTTP server and cleans up on abort", async (t) => {
  let releaseSecondChunk!: () => void;
  const secondChunkGate = new Promise<void>((r) => {
    releaseSecondChunk = r;
  });
  let serverSawAbort = false;
  let mode: "ndjson" | "whole" | "forbidden" | "abort" = "ndjson";

  const server = createServer((req, res) => {
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers.authorization, "Bearer test-local-token");
    req.on("close", () => {
      if (!res.writableEnded) serverSawAbort = true;
    });
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (c) => (raw += c));
    req.on("end", async () => {
      const body = JSON.parse(raw);
      assert.equal(body.model, "local-mock-model");
      assert.equal(body.stream, true);

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
      });
      const sendDelta = (content: string, usage?: object) => {
        if (res.destroyed || res.writableEnded) return;
        const payload: Record<string, unknown> = {
          choices: [{ delta: { content } }],
        };
        if (usage) payload.usage = usage;
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };

      if (mode === "ndjson") {
        // Send first NDJSON op line in 2 partial chunks to test incremental line buffering
        const line1 = JSON.stringify({
          op: "initSkeleton",
          title: "Mock Stream App",
          layout: "table",
          fields: [
            { id: "item", label: "Item", type: "text", required: true, options: [] },
          ],
        });
        sendDelta(line1.slice(0, 25));
        sendDelta(line1.slice(25) + "\n");

        // Wait until client proves it ALREADY received Op 1 before server even sends Op 2!
        await secondChunkGate;

        const line2 = JSON.stringify({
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
        });
        sendDelta(line2 + "\n", {
          prompt_tokens: 210,
          completion_tokens: 85,
          prompt_tokens_details: { cached_tokens: 40 },
        });
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (mode === "whole") {
        const wholeJson = JSON.stringify({
          intent: { action: "createList", title: "Fallback List", items: ["One"] },
        });
        sendDelta(wholeJson.slice(0, 20));
        sendDelta(wholeJson.slice(20));
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (mode === "forbidden") {
        sendDelta(
          JSON.stringify({
            op: "setTitle",
            value: "Injected",
            rows: [{ id: "bad" }],
            grant: "write",
          }) + "\n",
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (mode === "abort") {
        sendDelta(
          JSON.stringify({
            op: "initSkeleton",
            title: "Will Abort",
            layout: "cards",
            fields: [
              { id: "item", label: "Item", type: "text", required: true, options: [] },
            ],
          }) + "\n",
        );
        // Keep connection open until client aborts
        const keep = setInterval(() => {}, 5000);
        res.once("close", () => clearInterval(keep));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;

  const provider = createOpenAICompatibleProvider({
    apiBase: `http://127.0.0.1:${port}/v1`,
    apiKey: "test-local-token",
    model: "local-mock-model",
  });
  const cmd: Command = context(seed(), "codex", "Build a mock stream app", true);

  // 1. True incremental line-by-line NDJSON streaming
  const received: StreamEvent[] = [];
  let reportedUsage = "";
  await provider.inferStream(
    cmd,
    { runId: "oai-1", surfaceId, baseRevision: 0, lang: "en" },
    (ev) => {
      received.push(ev);
      // Release chunk 2 ONLY AFTER we have already received Op 1 incrementally!
      if (ev.type === "op" && ev.op.op === "initSkeleton") {
        releaseSecondChunk();
      }
    },
    AbortSignal.timeout(5000),
    (u) => {
      reportedUsage = u;
    },
  );
  assert.deepEqual(
    received.map((e) => e.type),
    ["start", "op", "op", "commit"],
  );
  assert.deepEqual(JSON.parse(reportedUsage), {
    input_tokens: 210,
    output_tokens: 85,
    cached_input_tokens: 40,
  });

  // 2. Whole-JSON fallback over SSE
  mode = "whole";
  const wholeEvents: StreamEvent[] = [];
  await provider.inferStream(
    cmd,
    { runId: "oai-2", surfaceId, baseRevision: 0, lang: "en" },
    (ev) => wholeEvents.push(ev),
    AbortSignal.timeout(5000),
  );
  assert.equal(wholeEvents[0].type, "start");
  assert.equal(wholeEvents.at(-1)?.type, "commit");
  const commitEv = wholeEvents.at(-1);
  assert.equal(commitEv?.type, "commit");
  assert.deepEqual(commitEv.intent, {
    action: "createList",
    title: "Fallback List",
    items: ["One"],
  });

  // 3. Forbidden red-line payload fails closed
  mode = "forbidden";
  await assert.rejects(
    provider.inferStream(
      cmd,
      { runId: "oai-3", surfaceId, baseRevision: 0, lang: "en" },
      () => {},
      AbortSignal.timeout(5000),
    ),
    { code: "invalid" },
  );

  // 4. Mid-stream abort cleanly terminates upstream stream
  mode = "abort";
  const ac = new AbortController();
  const abortedEvents: StreamEvent[] = [];
  await provider.inferStream(
    cmd,
    { runId: "oai-4", surfaceId, baseRevision: 0, lang: "en" },
    (ev) => {
      abortedEvents.push(ev);
      if (ev.type === "op") ac.abort();
    },
    ac.signal,
  );
  assert.ok(abortedEvents.some((e) => e.type === "op"));
  assert.equal(abortedEvents.some((e) => e.type === "commit"), false);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(serverSawAbort, true);
});

test("HTTP security checks for /api/intent/stream, SseLineParser, uiMetrics streaming fields, and 404 fallback", async (ctx) => {
  // 1. bridge/http.ts allowed() for /api/intent/stream
  const headers = {
    host: "127.0.0.1:4217",
    origin: "http://127.0.0.1:4217",
    "content-type": "application/json",
    "x-personal-agent": "1",
    "content-length": "42",
    "sec-fetch-site": "same-origin",
  };
  assert.equal(
    allowed({ url: "/api/intent/stream", method: "POST", headers }),
    true,
  );
  assert.equal(
    allowed({
      url: "/api/intent/stream?provider=demo-stream&delayMs=50",
      method: "POST",
      headers,
    }),
    true,
  );
  assert.equal(
    allowed({
      url: "/api/intent/stream?bad=<script>",
      method: "POST",
      headers,
    }),
    false,
  );
  assert.equal(
    allowed({
      url: "/api/intent/stream",
      method: "POST",
      headers: { ...headers, "content-length": String(maxBytes + 1) },
    }),
    false,
  );

  // 2. streamCommand rejects unknown providers
  const cmd = context(seed(), "codex", "Hello", true);
  assert.equal(
    streamCommand.safeParse({ ...cmd, provider: "demo-stream" }).success,
    true,
  );
  assert.equal(
    streamCommand.safeParse({ ...cmd, provider: "evil" }).success,
    false,
  );

  // 3. SseLineParser handles split UTF-8 chunks and CRLF
  const parser = new SseLineParser();
  const p1 = parser.push("event: op\r\nid: 2\r\ndata: {\"a\":");
  assert.equal(p1.length, 0);
  const p2 = parser.push("1}\r\n\r\n");
  assert.equal(p2.length, 1);
  assert.equal(p2[0].event, "op");
  assert.equal(p2[0].id, "2");
  assert.equal(p2[0].data, '{"a":1}');

  // 4. uiMetrics records firstOpMs, firstBindMs, commitMs, opCount while staying legacy-compatible
  let now = 100;
  ctx.mock.method(performance, "now", () => now);
  beginUi("stream-job");
  now = 145;
  markFirstOpUi("stream-job");
  countOpUi("stream-job", 1);
  now = 180;
  markFirstBindUi("stream-job");
  countOpUi("stream-job", 4);
  now = 320;
  markCommitUi("stream-job");
  finishUi("stream-job", "model");
  const metrics = readUi()!;
  assert.equal(metrics.model?.firstOpMs, 45);
  assert.equal(metrics.model?.firstBindMs, 80);
  assert.equal(metrics.model?.commitMs, 220);
  assert.equal(metrics.model?.opCount, 5);
  const total = sumUi(metrics);
  assert.equal(total.firstOpMs, 45);
  assert.equal(total.commitMs, 220);
  assert.equal(total.opCount, 5);

  // 5. LocalAgent falls back cleanly from /api/intent/stream 404 to /api/intent
  const calls: string[] = [];
  ctx.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    if (url.startsWith("/api/intent/stream")) {
      return new Response("Not Found", { status: 404 });
    }
    return Response.json({
      intent: { action: "createList", title: "Fallback", items: ["A"] },
    });
  });
  const agent = new LocalAgent(blankWorkspace());
  agent.streamMode = "stream";
  agent.setMessages([{ role: "user", id: "m1", content: "Create fallback list" }]);
  const run = await agent.runAgent({
    forwardedProps: { newGoal: true, mode: "codex", streamMode: "stream" },
  });
  assert.equal(run.result?.error, undefined);
  assert.deepEqual(calls, ["/api/intent/stream", "/api/intent"]);
  assert.equal(active(run.result?.pending?.next as Workspace).title, "Fallback");
  // No templates.2 written on createList or aborted stream
  assert.equal(store.get("personal-agent.templates.2"), undefined);
});
