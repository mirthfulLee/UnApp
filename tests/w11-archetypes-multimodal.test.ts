import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, test } from "node:test";
import { lastValueFrom, toArray } from "rxjs";
import { z } from "zod/v4";
import { LocalAgent } from "../src/agent.ts";
import {
  clearEphemeralMiniRows,
  getEphemeralMiniRows,
  MAX_IMAGE_BYTES,
  MAX_TEXT_READ_BYTES,
  toWireAttachment,
  type DraftAttachment,
} from "../src/attachments.ts";
import {
  classifyAttachmentFile,
  readDraftAttachment,
} from "../src/attachmentReader.ts";
import {
  parseCsvToChartRows,
  parseMarkdownToDocRows,
  parseSafeMarkdownBlocks,
} from "../src/attachmentParsers.ts";
import {
  archetypeCatalog,
  archetypeIds,
  classicArchetypeIds,
  compileArchetype,
  makeArchetypeSelection,
  measureArchetypeSavings,
  parseClassicArchetype,
} from "../src/blueprints.ts";
import { readMiniBinding } from "../src/data/store.ts";
import { context, preview } from "../src/intents.ts";
import { active, blankWorkspace, type Task, type Workspace } from "../src/model.ts";
import { command, creationResult, streamCommand } from "../src/protocol.ts";
import { saveRow, tree, type Mini } from "../src/studio.ts";
import {
  assertSafeSurfaceContext,
  buildActiveSurfaceContext,
  MAX_SURFACE_CONTEXT_BYTES,
  MAX_SURFACE_RECENT_TURNS,
} from "../src/surfaceContext.ts";
import { clearTemplates, route } from "../src/templates.ts";
import { saveChoices } from "../src/uiChoices.ts";
import { assertPureViewSpec } from "../src/ui/datasets.ts";
import { defaultNavigationForArchetype } from "../src/ui/navigation.ts";
import { resolveAdaptivePresentation } from "../src/ui/responsive.ts";
import { buildPromptForData } from "../bridge/codex.ts";
import { validateIntentPayloadGuards } from "../bridge/http.ts";
import { demoStreamProvider } from "../bridge/providers/demoStream.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";

const memStorage = new Map<string, string>();
beforeEach(() => {
  memStorage.clear();
  clearEphemeralMiniRows();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => memStorage.get(k) ?? null,
      setItem: (k: string, v: string) => memStorage.set(k, String(v)),
      removeItem: (k: string) => memStorage.delete(k),
      clear: () => memStorage.clear(),
    },
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => memStorage.get(`sess:${k}`) ?? null,
      setItem: (k: string, v: string) => memStorage.set(`sess:${k}`, String(v)),
      removeItem: (k: string) => memStorage.delete(`sess:${k}`),
      clear: () => {},
    },
  });
  clearTemplates();
});

test("W11 expands v1 archetypes to 8 (adding schedule, doc, chart) with strict schemas, navigation, responsive tiers, and payload savings", () => {
  assert.equal(archetypeIds.length, 8);
  assert.deepEqual([...classicArchetypeIds], [
    "inbox",
    "board",
    "explore",
    "schedule",
    "doc",
    "chart",
  ]);

  // Strict JSON schema check on creationResult
  const schema = z.toJSONSchema(creationResult);
  assert.ok(schema && typeof schema === "object");

  for (const id of ["schedule", "doc", "chart"] as const) {
    const meta = archetypeCatalog[id];
    assert.equal(meta.version, 1);
    for (const preset of meta.presets) {
      for (const locale of ["en", "zh"] as const) {
        const sel = makeArchetypeSelection({ id, params: { preset } });
        assertPureViewSpec(sel, `W11:${id}:${preset}`);
        const compiled = compileArchetype(sel, locale);
        assert.equal(compiled.id, id);
        assert.ok(compiled.spec.fields.length >= 5);
        assert.ok(compiled.spec.metrics.length >= 3);
        const nav = defaultNavigationForArchetype(id, compiled.spec, locale);
        assert.ok(nav.views.some((v) => v.id === "detail"));
        assert.ok(nav.overlays?.some((o) => o.kind === "drawer"));
      }
    }
    const savings = measureArchetypeSavings(
      makeArchetypeSelection({ id, params: { preset: meta.defaultPreset } }),
      "en",
    );
    assert.ok(
      savings.byteReductionPct >= 65,
      `Expected >=65% reduction for ${id}, got ${savings.byteReductionPct}%`,
    );
  }

  // Bilingual classic routing for new archetypes
  assert.equal(
    parseClassicArchetype("Create a weekly schedule timeline app", "en")?.selection.id,
    "schedule",
  );
  assert.equal(
    parseClassicArchetype("做一个每日日程时间线应用", "zh")?.selection.id,
    "schedule",
  );
  assert.equal(
    parseClassicArchetype("Create a markdown doc reader", "en")?.selection.id,
    "doc",
  );
  assert.equal(
    parseClassicArchetype("做一个长文档阅读与批注视图", "zh")?.selection.id,
    "doc",
  );
  assert.equal(
    parseClassicArchetype("Create a KPI chart dashboard with budget 5000", "en")?.selection
      .id,
    "chart",
  );
  assert.equal(
    parseClassicArchetype("做一个指标趋势图表视图", "zh")?.selection.id,
    "chart",
  );
  // Must NOT hijack normal single-event schedule commands
  assert.equal(parseClassicArchetype("明天上午十点半安排牙医复诊", "zh"), undefined);
  assert.equal(parseClassicArchetype("Schedule dentist tomorrow at 10:30", "en"), undefined);

  // W7 responsive presentation tiers for schedule / doc / chart
  const desk = resolveAdaptivePresentation("desktop", "doc", "cards", "drawer");
  assert.equal(desk.schedule, "multi-day");
  assert.equal(desk.doc, "three-pane");
  assert.equal(desk.chart, "split-kpi");

  const tab = resolveAdaptivePresentation("tablet", "doc", "cards", "drawer");
  assert.equal(tab.schedule, "single-day");
  assert.equal(tab.doc, "drawer-outline");
  assert.equal(tab.chart, "compact-grid");

  const mob = resolveAdaptivePresentation("mobile", "doc", "cards", "drawer");
  assert.equal(mob.schedule, "day-stream");
  assert.equal(mob.doc, "stacked-outline");
  assert.equal(mob.chart, "stacked-toggle");
  assert.equal(mob.overlay, "bottom-sheet");
});

test("Doc declarative Markdown parser and renderer enforce zero dangerouslySetInnerHTML and neutralize XSS payloads", () => {
  const dailyViewSource = readFileSync(resolve("src/StudioDailyViews.tsx"), "utf8");
  assert.doesNotMatch(dailyViewSource, /dangerouslySetInnerHTML|innerHTML/);

  const maliciousMd = [
    "# Security Test",
    '<script>window.__XSS__ = 1;</script>',
    '> <img src=x onerror="alert(1)">',
    "- normal item with **bold** and ==highlight==",
    "```html",
    "<iframe src='javascript:alert(1)'></iframe>",
    "```",
  ].join("\n");

  const blocks = parseSafeMarkdownBlocks(maliciousMd);
  assert.equal(blocks[0]?.type, "heading");
  assert.equal(blocks[1]?.type, "paragraph");
  assert.equal(blocks[2]?.type, "quote");
  assert.equal(blocks[3]?.type, "list");
  assert.equal(blocks[4]?.type, "code");

  const docSpec = archetypeCatalog.doc.build("markdown", "en");
  const rows = parseMarkdownToDocRows("security.md", maliciousMd, docSpec);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].values.heading, "Security Test");
  assert.ok(rows[0].values.content.includes("<script>"));
});

test("Composer attachment validation enforces image size/count/type caps, 64KB text truncation, and wire security guards", async () => {
  // Valid image & text
  assert.equal(
    classifyAttachmentFile({ name: "shot.png", type: "image/png", size: 500_000 }).ok,
    true,
  );
  assert.equal(
    classifyAttachmentFile({ name: "notes.md", type: "text/markdown", size: 2048 }).ok,
    true,
  );
  assert.equal(
    classifyAttachmentFile({ name: "metrics.csv", type: "text/csv", size: 1024 }).ok,
    true,
  );
  assert.equal(
    classifyAttachmentFile({ name: "main.rs", type: "", size: 1024 }).ok,
    true,
  );

  // Oversized image (> 2 MB) rejected
  const tooBig = classifyAttachmentFile({
    name: "huge.png",
    type: "image/png",
    size: MAX_IMAGE_BYTES + 1,
  });
  assert.equal(tooBig.ok, false);

  // Supported rich Office & PDF documents (R81)
  for (const doc of [
    { name: "report.pdf", type: "application/pdf", size: 2048 },
    { name: "brief.docx", type: "", size: 4096 },
    { name: "budget.xlsx", type: "", size: 8192 },
    { name: "slides.pptx", type: "", size: 16384 },
  ]) {
    const res = classifyAttachmentFile(doc);
    assert.equal(res.ok, true, `Should accept ${doc.name}`);
    if (res.ok) assert.equal(res.kind, "document");
  }

  // Blocked HTML, SVG, EXE, shell scripts rejected
  for (const bad of [
    { name: "evil.html", type: "text/html", size: 100 },
    { name: "vector.svg", type: "image/svg+xml", size: 100 },
    { name: "payload.exe", type: "application/octet-stream", size: 100 },
    { name: "run.sh", type: "application/x-sh", size: 100 },
  ]) {
    assert.equal(classifyAttachmentFile(bad).ok, false, `Should reject ${bad.name}`);
  }

  // Max 4 attachments enforced
  const overCount = await readDraftAttachment(
    Object.assign(new Blob(["hello"], { type: "text/plain" }), { name: "5th.txt" }),
    4,
  );
  assert.equal(overCount.ok, false);

  // Large text (> 64 KB) is truncated and marked truncated: true
  const hugeText = "A".repeat(MAX_TEXT_READ_BYTES + 4096);
  const readLarge = await readDraftAttachment(
    Object.assign(new Blob([hugeText], { type: "text/markdown" }), { name: "big.md" }),
    0,
  );
  assert.equal(readLarge.ok, true);
  if (readLarge.ok) {
    assert.equal(readLarge.attachment.truncated, true);
    assert.equal(readLarge.attachment.textContent?.length, MAX_TEXT_READ_BYTES);
    const wire = toWireAttachment(readLarge.attachment);
    assert.equal(wire.truncated, true);
    assert.ok((wire.excerpt?.length ?? 0) <= 1200);
    assert.equal(validateIntentPayloadGuards({ attachments: [wire] }), true);
  }

  // Bridge guard rejects forged base64 dataURL smuggling in wire attachments
  assert.equal(
    validateIntentPayloadGuards({
      attachments: [
        {
          id: "att-forged1",
          name: "leak.txt",
          kind: "text",
          mime: "text/plain",
          size: 50,
          truncated: false,
          excerpt: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
        },
      ],
    }),
    false,
  );
  assert.equal(
    validateIntentPayloadGuards({
      attachments: [
        {
          id: "att-forged2",
          name: "shot.png",
          kind: "image",
          mime: "image/png",
          size: 50,
          truncated: false,
          excerpt: "illegal image excerpt",
        },
      ],
    }),
    false,
  );
});

test("Local smart attachment routing turns .md into doc and .csv into chart with ZERO persistence leakage to storage or SQLite", async () => {
  const mdCanary = "CANARY_SECRET_MD_BODY_DO_NOT_PERSIST_777";
  const csvCanary = "CANARY_SECRET_CSV_ROW_DO_NOT_PERSIST_888";

  const mdAttachment: DraftAttachment = {
    id: "att-md1",
    name: "design-brief.md",
    ext: ".md",
    kind: "text",
    mime: "text/markdown",
    size: 256,
    truncated: false,
    textContent: `# Release Architecture\n\n${mdCanary}\n\n## Next Steps\n\n- Verify zero leak`,
    excerpt: `# Release Architecture\n\n${mdCanary}`,
  };

  const agent1 = new LocalAgent(blankWorkspace());
  agent1.attachments = [mdAttachment];
  const evs1 = await lastValueFrom(
    agent1
      .run({
        threadId: "t-md",
        runId: "r-md",
        messages: [{ id: "m1", role: "user", content: "Open attachment: design-brief.md" }],
        state: blankWorkspace(),
        forwardedProps: { newGoal: true, mode: "demo" },
        tools: [],
        context: [],
      })
      .pipe(toArray()),
  );
  const snap1 = (
    evs1.find((e) => e.type === "STATE_SNAPSHOT") as unknown as { snapshot: Workspace }
  ).snapshot;
  const docTask = active(snap1) as Mini;
  assert.equal(docTask.kind, "mini");
  assert.equal(docTask.archetype?.id, "doc");
  assert.equal(docTask.ephemeralSource?.name, "design-brief.md");
  // Serialized Workspace rows MUST be empty -> 0 bytes persisted
  assert.equal(docTask.rows.length, 0);
  assert.doesNotMatch(JSON.stringify(snap1), new RegExp(mdCanary));

  // In-memory Dataset binding serves parsed sections cleanly
  const docBinding = readMiniBinding(docTask, "records");
  assert.equal(docBinding.status, "ready");
  assert.ok((docBinding.data?.length ?? 0) >= 2);
  assert.ok(docBinding.data?.some((r) => r.values.content.includes(mdCanary)));

  // CSV -> chart
  const csvAttachment: DraftAttachment = {
    id: "att-csv1",
    name: "quarterly.csv",
    ext: ".csv",
    kind: "text",
    mime: "text/csv",
    size: 180,
    truncated: false,
    textContent: `Metric,Category,Period,Value,Target\n${csvCanary},Growth,Q1,420,400\nRetention,Retention,Q2,530,500`,
    excerpt: `Metric,Category,Period,Value,Target\n${csvCanary},Growth,Q1,420,400`,
  };
  const parsedChartRows = parseCsvToChartRows(
    csvAttachment.name,
    csvAttachment.textContent!,
    archetypeCatalog.chart.build("kpi", "en"),
  );
  assert.equal(parsedChartRows.length, 2);

  const agent2 = new LocalAgent(snap1);
  agent2.attachments = [csvAttachment];
  const evs2 = await lastValueFrom(
    agent2
      .run({
        threadId: "t-csv",
        runId: "r-csv",
        messages: [{ id: "m2", role: "user", content: "Open attachment: quarterly.csv" }],
        state: snap1,
        forwardedProps: { newGoal: true, mode: "demo" },
        tools: [],
        context: [],
      })
      .pipe(toArray()),
  );
  const snap2 = (
    evs2.find((e) => e.type === "STATE_SNAPSHOT") as unknown as { snapshot: Workspace }
  ).snapshot;
  const chartTask = active(snap2) as Mini;
  assert.equal(chartTask.archetype?.id, "chart");
  assert.equal(chartTask.rows.length, 0);
  assert.doesNotMatch(JSON.stringify(snap2), new RegExp(`${mdCanary}|${csvCanary}`));
  assert.equal(getEphemeralMiniRows(chartTask.id)?.length, 2);

  // SQLite round-trip stores ZERO bytes of attachment body
  const dir = mkdtempSync(join(tmpdir(), "unapp-w11-db-"));
  try {
    const db = new WorkspaceDatabase(join(dir, "workspace.sqlite"));
    const writeRes = db.writeState({
      scopeId: "w11-test",
      paId: "default",
      workspace: snap2,
      activate: true,
    });
    assert.equal(writeRes.ok, true);
    const loaded = db.readState({ scopeId: "w11-test", paId: "default" });
    const dumped = JSON.stringify(loaded);
    assert.doesNotMatch(dumped, new RegExp(`${mdCanary}|${csvCanary}|data:image/`));
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Active Surface Context builder is bounded, redacts secrets, omits business rows, passes protocol/bridge checks, and never pollutes semanticCache", async () => {
  saveChoices((c) => {
    c.defaults.layout = "table";
    c.defaults.density = "compact";
  });

  const ws0 = blankWorkspace();
  const sel = makeArchetypeSelection({
    id: "chart",
    title: "Revenue KPIs",
    params: { preset: "kpi" },
  });
  const { next: ws } = preview(ws0, { action: "archetype", archetype: sel }, true, "demo");
  const task = active(ws) as Mini;
  const secretRowPayload = "CONFIDENTIAL_CUSTOMER_ROW_999999";
  saveRow(task, {
    label: "Q4 Enterprise",
    category: "Growth",
    period: "Q4",
    value: "880",
    target: "800",
    status: "On Track",
    notes: secretRowPayload,
  });
  task.filter = { category: "Growth" };
  task.order = "desc:value";
  (task as Mini & Task).turns = Array.from({ length: 7 }, (_, i) => ({
    id: `turn-${i + 1}`,
    user:
      i === 6
        ? `Follow-up ${i + 1} with sk-secret1234567890abcd and ghp_token9876543210`
        : `Turn ${i + 1} `.repeat(25),
    answer: `Updated view turn ${i + 1}`,
    at: Date.now() + i,
    author: "PA",
  }));

  const ctx = buildActiveSurfaceContext(ws, {
    viewport: "desktop",
    live: {
      taskId: task.id,
      viewId: "main",
      overlayKind: "drawer",
      overlayViewId: "detail",
      selectedId: task.rows[0].id,
      selectedTitle: "Q4 Enterprise",
      selectedFieldNames: ["label", "category", "value", "apiKey", "token"],
    },
  });
  assert.ok(ctx);
  assert.equal(ctx.archetypeId, "chart");
  assert.equal(ctx.activeView?.overlayKind, "drawer");
  assert.equal(ctx.selected?.title, "Q4 Enterprise");
  assert.deepEqual(ctx.selected?.fieldNames, ["label", "category", "value"]);
  assert.deepEqual(ctx.filters, { category: "Growth" });
  assert.equal(ctx.uiChoices?.layout, "table");
  assert.equal(ctx.uiChoices?.density, "compact");
  assert.equal(ctx.recentTurns?.length, MAX_SURFACE_RECENT_TURNS);

  const serialized = JSON.stringify(ctx);
  assert.ok(Buffer.byteLength(serialized, "utf8") <= MAX_SURFACE_CONTEXT_BYTES);
  assert.doesNotMatch(serialized, new RegExp(secretRowPayload));
  assert.doesNotMatch(serialized, /sk-secret1234567890abcd|ghp_token9876543210/);
  assert.ok(serialized.includes("[REDACTED]"));

  // Forbidden keys in forged surfaceContext are rejected
  assert.throws(() =>
    assertSafeSurfaceContext({ ...ctx, rows: [{ id: "1", values: { a: "b" } }] }),
  );
  assert.throws(() => assertSafeSurfaceContext({ ...ctx, apiKey: "sk-123" }));
  assert.equal(
    validateIntentPayloadGuards({ surfaceContext: { ...ctx, rows: [] } }),
    false,
  );

  // Follow-up command carries surfaceContext and validates on both /api/intent & /api/intent/stream
  const cmd = context(ws, "codex", "Sort by value descending", false, undefined, "desktop", {
    liveSurface: { taskId: task.id, viewId: "main", selectedId: task.rows[0].id },
  });
  assert.ok(cmd.surfaceContext);
  assert.equal(command.safeParse(cmd).success, true);
  assert.equal(
    streamCommand.safeParse({ ...cmd, provider: "demo-stream" }).success,
    true,
  );
  assert.equal(validateIntentPayloadGuards(cmd), true);

  // Prompt builder includes surfaceContext and rules mention untrusted hint handling
  const prompt = buildPromptForData(cmd);
  assert.ok(prompt.includes("surfaceContext"));
  assert.ok(prompt.includes("Revenue KPIs"));
  assert.doesNotMatch(prompt, new RegExp(secretRowPayload));

  // demo-stream provider handles command with surfaceContext cleanly
  const streamRes = await demoStreamProvider.infer(cmd, new AbortController().signal);
  assert.ok(streamRes && typeof streamRes === "object");

  // Semantic cache / route is unaffected by active surface context on fresh queries
  const freshRoute = await route(ws, "demo", "Create a weekly schedule timeline app");
  assert.equal(freshRoute?.intent?.action, "archetype");
  assert.doesNotMatch(memStorage.get("personal-agent.semantic.1") ?? "", /Revenue KPIs/);
});

test("W11 bilingual docs have zero dead links and zero personal absolute paths", () => {
  const docs = [
    "README.md",
    "README.zh-CN.md",
    "docs/ARCHETYPES.md",
    "docs/ARCHETYPES.zh-CN.md",
    "docs/RESPONSIVE.md",
    "docs/RESPONSIVE.zh-CN.md",
  ];
  for (const doc of docs) {
    const abs = resolve(doc);
    assert.ok(existsSync(abs), `Missing ${doc}`);
    const content = readFileSync(abs, "utf8");
    assert.doesNotMatch(content, /\/Users\/|\/home\/[a-z]/i, `Personal path in ${doc}`);
    const linkRegex = /\[[^\]]*\]\(([^)]+)\)/g;
    let match: RegExpExecArray | null;
    while ((match = linkRegex.exec(content)) !== null) {
      const target = match[1].trim();
      if (/^(https?:|mailto:|#)/i.test(target)) continue;
      const clean = target.split("#")[0].split("?")[0];
      if (!clean) continue;
      assert.ok(
        existsSync(resolve(abs, "..", clean)),
        `Broken link in ${doc}: ${target}`,
      );
    }
  }
});
