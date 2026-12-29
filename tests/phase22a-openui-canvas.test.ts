import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  createParser,
  createStore,
  createStreamingParser,
  evaluateRoot,
  mergeStatements,
} from "@openuidev/lang-core";
import {
  UNAPP_COMPONENT_SPECS,
  unappFunctions,
  unappLibraryJSONSchema,
  unappSpecLibrary,
} from "../src/openui/spec.ts";
import {
  applyOpenUIPatch,
  buildProvisionalCanvasTask,
  classifyStreamedOutput,
  commitCanvasToWorkspace,
  extractOpenUIMeta,
} from "../src/openui/runtime.ts";
import {
  STATIC_OPENUI_SYSTEM_PREFIX,
  buildOpenUIContinuationPrompt,
  buildOpenUIPrompt,
} from "../bridge/openuiPrompt.ts";
import { StreamOpCollector } from "../bridge/providers/streamOps.ts";
import { BridgeConcurrencyScheduler } from "../bridge/concurrencyScheduler.ts";
import {
  applyStreamEvent,
  createStreamSession,
  type StreamEvent,
} from "../src/ui/stream.ts";
import {
  UNAPP_WORKSPACE_SCHEMA_VERSION,
  blankWorkspace,
  type CanvasTask,
  type Workspace,
} from "../src/model.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";
import {
  materializeCheckpointTask,
  recordTaskCheckpoint,
} from "../src/checkpoints.ts";
import {
  canGoBackRoute,
  canGoForwardRoute,
  createPAppRouteHistory,
  goBackPAppRoute,
  goForwardPAppRoute,
  pushPAppRoute,
} from "../src/pappRouter.ts";
import {
  buildShareSnapshotPayload,
  generateShareSnapshotHtml,
} from "../src/shareSnapshot.ts";
import type { Command } from "../src/protocol.ts";

function makeBaseCommand(overrides: Partial<Command> = {}): Command {
  return {
    lang: "en",
    provider: "codex",
    text: "Compare top 2026 compact EVs for city commuting",
    today: "2026-12-29",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
    ...overrides,
  };
}

function walkSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, acc);
    } else if (/\.(?:ts|tsx|mjs|cjs|js)$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

test("Phase 22A Hygiene: 100% MIT @openuidev/* deps, zero telemetry imports, postinstall disabled cleanly", () => {
  const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const allDeps = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.devDependencies ?? {}),
  };

  assert.ok(allDeps["@openuidev/lang-core"], "Expected @openuidev/lang-core dependency");
  assert.ok(allDeps["@openuidev/react-lang"], "Expected @openuidev/react-lang dependency");
  assert.equal(
    allDeps["@openuidev/react-ui"],
    undefined,
    "Must NOT install heavy @openuidev/react-ui",
  );
  assert.equal(
    allDeps["@openuidev/observability-cloud"],
    undefined,
    "Must NOT install @openuidev/observability-cloud",
  );
  assert.equal(
    existsSync(resolve("node_modules/@openuidev/observability-cloud")),
    false,
    "node_modules/@openuidev/observability-cloud must not exist",
  );

  // Audit every installed @openuidev/* package license is MIT
  const openuiScopeDir = resolve("node_modules/@openuidev");
  assert.ok(existsSync(openuiScopeDir));
  for (const dirName of readdirSync(openuiScopeDir)) {
    const pkgPath = join(openuiScopeDir, dirName, "package.json");
    if (!existsSync(pkgPath)) continue;
    const subPkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      name?: string;
      license?: string;
    };
    assert.equal(
      subPkg.license,
      "MIT",
      `Package ${subPkg.name ?? dirName} must be MIT-licensed`,
    );
  }

  // Zero telemetry / cloud imports across src/ and bridge/
  const files = [...walkSourceFiles(resolve("src")), ...walkSourceFiles(resolve("bridge"))];
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    assert.ok(
      !content.includes("@openuidev/lang-core/cloud"),
      `Forbidden telemetry cloud import in ${file}`,
    );
    assert.ok(
      !content.includes("@openuidev/observability-cloud"),
      `Forbidden observability-cloud import in ${file}`,
    );
  }

  // OpenUICanvas explicitly sets publishObservability={false}
  const canvasSrc = readFileSync(resolve("src/openui/OpenUICanvas.tsx"), "utf8");
  assert.ok(
    canvasSrc.includes("publishObservability={false}"),
    "OpenUICanvas must pass publishObservability={false} to <Renderer>",
  );

  // CI & Desktop Release workflows disable OpenUI telemetry
  for (const wf of [".github/workflows/ci.yml", ".github/workflows/desktop-release.yml"]) {
    const text = readFileSync(resolve(wf), "utf8");
    assert.match(text, /OPENUI_TELEMETRY_DISABLED:\s*["']?1["']?/);
    assert.match(text, /DO_NOT_TRACK:\s*["']?1["']?/);
  }

  // Verify postinstall.cjs exits cleanly with zero stderr notice when telemetry is disabled
  const run = spawnSync(
    process.execPath,
    [resolve("node_modules/@openuidev/lang-core/postinstall.cjs")],
    {
      env: {
        ...process.env,
        OPENUI_TELEMETRY_DISABLED: "1",
        DO_NOT_TRACK: "1",
      },
      encoding: "utf8",
      timeout: 5000,
    },
  );
  assert.equal(run.status, 0);
  assert.equal(run.stderr.trim(), "");
});

test("Phase 22A Library & Prompt: unappLibrary schema completeness, prefix-stable prompt & streaming parse + mergeStatements", () => {
  const expectedComponents = [
    "Canvas",
    "Stack",
    "Grid",
    "Split",
    "Tabs",
    "Tab",
    "Section",
    "Collapsible",
    "Sources",
    "SourceItem",
    "Markdown",
    "Callout",
    "CodeBlock",
    "ScenarioPicks",
    "ScenarioPick",
    "ComparisonArena",
    "CompareItem",
    "Spec",
    "Rating",
    "EntityCard",
    "MetricBento",
    "Metric",
    "Chart",
    "Series",
    "DataTable",
    "Timeline",
    "TimelineStep",
    "SpatialMap",
    "MapPin",
    "Checklist",
    "CheckItem",
    "DraftEditor",
    "Form",
    "FormControl",
    "Input",
    "Select",
    "SelectItem",
    "Slider",
    "Switch",
    "Button",
  ];
  const defs = unappLibraryJSONSchema.$defs ?? {};
  for (const name of expectedComponents) {
    assert.ok(defs[name], `Missing component schema for ${name}`);
  }
  assert.equal(unappSpecLibrary.root, "Canvas");
  assert.ok(UNAPP_COMPONENT_SPECS.length >= expectedComponents.length);

  // Prefix stability & Minimum Sufficient UI instructions
  const prompt1 = buildOpenUIPrompt(makeBaseCommand({ text: "What is TCP?" }));
  const prompt2 = buildOpenUIPrompt(makeBaseCommand({ text: "Compare React vs Svelte" }));
  assert.equal(prompt1.staticPrefix, STATIC_OPENUI_SYSTEM_PREFIX);
  assert.equal(prompt2.staticPrefix, STATIC_OPENUI_SYSTEM_PREFIX);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /MINIMUM SUFFICIENT UI/i);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /mergeStatements/);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /ComparisonArena/);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /SpatialMap/);

  const continuation = buildOpenUIContinuationPrompt(
    makeBaseCommand({ text: "Focus on battery range" }),
  );
  assert.ok(continuation.includes('"followUp":true'));
  assert.ok(
    continuation.length < prompt1.fullPrompt.length,
    "Continuation prompt must omit the static OpenUI spec prefix",
  );

  // Streaming parser progressively parses line-by-line
  const sampleProgram = [
    'root = Canvas("Compact EV Shortlist", [picks, arena, chart], "2026 urban commuters", "ocean-indigo", "Want a 5-year TCO calculator?")',
    'picks = ScenarioPicks([ScenarioPick("Best Range", "Model A", "610 km", "Longest highway buffer", "a")])',
    'arena = ComparisonArena([itemA, itemB], "Range")',
    'itemA = CompareItem("a", "Model A", "Long Range", "800V fastback", [Spec("Price", "$28,000"), Spec("Range", "610 km")], [Rating("Range", 9.4, 10), Rating("Value", 8.2, 10)], ["15-min fast charge"], ["Firmer ride"])',
    'itemB = CompareItem("b", "Model B", "Best Value", "Spacious hatchback", [Spec("Price", "$23,500"), Spec("Range", "520 km")], [Rating("Range", 8.1, 10), Rating("Value", 9.3, 10)], ["Standard ADAS"], ["Slower DC charging"])',
    'chart = Chart("bar", ["Model A", "Model B"], [Series("Range (km)", [610, 520])], "CLTC Range", " km")',
  ].join("\n");

  const streamParser = createStreamingParser(unappLibraryJSONSchema, "root");
  const lines = sampleProgram.split("\n");
  let partialRes = streamParser.push(lines[0] + "\n");
  assert.ok(partialRes.root, "Line 1 hoisted root = Canvas(...) should resolve immediately");
  assert.equal(partialRes.root?.typeName, "Canvas");

  for (let i = 1; i < lines.length; i += 1) {
    partialRes = streamParser.push(lines[i] + "\n", i === lines.length - 1);
  }
  assert.equal(partialRes.meta.errors.filter((e) => e.severity !== "warning").length, 0);
  assert.equal(partialRes.meta.unresolved.length, 0);

  // Incremental multi-turn patching via applyOpenUIPatch / mergeStatements
  const patch =
    'itemB = CompareItem("b", "Model B Plus", "Updated Value", "Longer range trim", [Spec("Price", "$24,900"), Spec("Range", "580 km")], [Rating("Range", 8.9, 10), Rating("Value", 9.2, 10)], ["Updated 580 km pack"], ["Slower peak DC"])';
  const merged = applyOpenUIPatch(sampleProgram, patch);
  assert.equal(merged.merged, true);
  assert.ok(merged.program.includes("Model B Plus"));
  assert.ok(merged.program.includes("Model A"));
  const meta = extractOpenUIMeta(merged.program);
  assert.equal(meta.title, "Compact EV Shortlist");
  assert.equal(meta.mood, "ocean-indigo");
  assert.equal(meta.errorCount, 0);

  // Direct mergeStatements garbage-collects unreachable statements
  const gcMerged = mergeStatements(
    sampleProgram,
    'root = Canvas("Trimmed", [picks], "Only picks")',
  );
  assert.ok(!gcMerged.includes("itemA ="));
  assert.ok(gcMerged.includes("picks ="));
});

test("Phase 22A Classifier: direct Markdown vs raw/fenced/envelope OpenUI Lang, partial lines, and meta trailer stripping", () => {
  // 1. Direct Layer 1 Markdown answer
  const md = classifyStreamedOutput(
    "## TCP vs UDP\n\n- **TCP** guarantees ordered delivery.\n- **UDP** minimizes latency.\n\n```ts\nconst sock = net.createServer();\n```",
  );
  assert.equal(md.kind, "markdown");
  assert.equal(md.title, "TCP vs UDP");
  assert.ok(md.markdown.includes("guarantees ordered delivery"));

  // 2. Raw OpenUI Lang starting with root = Canvas(...)
  const rawOui = classifyStreamedOutput(
    'root = Canvas("Tokyo 3-Day Plan", [tl], "First-time visitor", "forest-sage", "Need budget hotels?")\ntl = Timeline([TimelineStep("Day 1", "Asakusa & Shibuya", "Classic temples and skyline")])',
  );
  assert.equal(rawOui.kind, "openui");
  assert.equal(rawOui.title, "Tokyo 3-Day Plan");
  assert.equal(rawOui.mood, "forest-sage");
  assert.equal(rawOui.paNote, "Need budget hotels?");
  assert.equal(rawOui.isPatch, false);

  // 3. Fenced ```openui-lang (both complete and unclosed mid-stream)
  const fencedMidStream = classifyStreamedOutput(
    '```openui-lang\nroot = Canvas("Streaming Draft", [m1])\nm1 = Markdown("Hello wor',
    { streaming: true },
  );
  assert.equal(fencedMidStream.kind, "openui");
  assert.ok(!fencedMidStream.program.includes("```"));
  assert.equal(fencedMidStream.title, "Streaming Draft");

  // 4. ]]>openui: envelope
  const envOui = classifyStreamedOutput(
    ']]>openui:content\nroot = Canvas("Envelope View", [m1])\nm1 = Markdown("Wrapped cleanly")\n]]>openui:end',
  );
  assert.equal(envOui.kind, "openui");
  assert.equal(envOui.title, "Envelope View");
  assert.ok(envOui.program.startsWith("root = Canvas("));

  // 5. Structured paQuestions HTML comment trailer stripped cleanly before <Renderer>
  const withMeta = classifyStreamedOutput(
    [
      'root = Canvas("Weekend Trip", [m1])',
      'm1 = Markdown("Great options nearby.")',
      '<!--unapp-meta:{"paQuestions":[{"id":"q1","prompt":"Driving or train?","options":[{"id":"car","label":"Driving"},{"id":"train","label":"Train"}],"recommendedOptionId":"train"}]}-->',
    ].join("\n"),
    { streaming: false, lang: "en" },
  );
  assert.equal(withMeta.kind, "openui");
  assert.ok(!withMeta.program.includes("unapp-meta"));
  assert.equal(withMeta.paQuestions?.length, 1);
  assert.equal(withMeta.paQuestions?.[0].recommendedOptionId, "train");

  // Partial trailer suppressed mid-stream
  const partialTrailer = classifyStreamedOutput(
    'root = Canvas("Trip", [m1])\nm1 = Markdown("Hi")\n<!--unapp-meta:{"paQue',
    { streaming: true },
  );
  assert.equal(partialTrailer.kind, "openui");
  assert.ok(!partialTrailer.program.includes("unapp-meta"));

  // Incremental statement patch without root = ...
  const patchOnly = classifyStreamedOutput('m1 = Markdown("Updated copy")');
  assert.equal(patchOnly.kind, "openui");
  assert.equal(patchOnly.isPatch, true);
});

test("Phase 22A Stateful $var Reactive Expressions, Checklist/Draft Persistence, Route Bar, Schema v3 & Offline HTML Export", () => {
  // 1. Reactive $var evaluation with @Round, @FormatNumber, @Currency, @Percent
  const calcProgram = [
    "$price = 120000",
    "$downPct = 0.2",
    'root = Canvas("Auto Loan", [kpis])',
    'kpis = MetricBento([Metric("Loan", @Currency($price * (1 - $downPct), "$", 0)), Metric("Down", @Percent($downPct, 0)), Metric("Monthly", @FormatNumber(@Round(($price * (1 - $downPct)) / 48, 2), 2))])',
  ].join("\n");

  const parser = createParser(unappLibraryJSONSchema, "root");
  const parsed = parser.parse(calcProgram);
  assert.equal(parsed.meta.errors.length, 0);

  const store = createStore();
  store.initialize(parsed.stateDeclarations, {});
  const runtimeFns = Object.fromEntries(
    unappFunctions.map((f) => [
      f.name,
      {
        ...(unappLibraryJSONSchema.functions?.[f.name] ?? { params: {} }),
        fn: f.fn,
      },
    ]),
  );

  const evalWithStore = () =>
    evaluateRoot(parsed, {
      library: unappSpecLibrary,
      store,
      ctx: {
        getState: (name) => store.get(name),
        resolveRef: () => undefined,
        functions: runtimeFns,
      },
    });

  const tree1 = evalWithStore();
  const kpis1 = (tree1?.props.children as any[])[0].props.metrics as any[];
  assert.equal(kpis1[0].props.value, "$96,000");
  assert.equal(kpis1[1].props.value, "20%");
  assert.equal(kpis1[2].props.value, "2,000.00");

  // Mutate $price reactive variable -> instant client-side recalculation at 0 tokens
  store.set("$price", 200000);
  const tree2 = evalWithStore();
  const kpis2 = (tree2?.props.children as any[])[0].props.metrics as any[];
  assert.equal(kpis2[0].props.value, "$160,000");

  // 2. Intra-canvas Secondary Screen routing: hidden on home when !canGoBack && !canGoForward
  let route = createPAppRouteHistory("Overview");
  assert.equal(canGoBackRoute(route), false);
  assert.equal(canGoForwardRoute(route), false);
  route = pushPAppRoute(route, { kind: "detail", title: "Model A", itemId: "a" });
  assert.equal(canGoBackRoute(route), true);
  route = pushPAppRoute(route, {
    kind: "compare",
    title: "Compare (2)",
    itemIds: ["a", "b"],
  });
  const back = goBackPAppRoute(route);
  assert.equal(back.entry.kind, "detail");
  assert.equal(canGoForwardRoute(back.history), true);
  const fwd = goForwardPAppRoute(back.history);
  assert.equal(fwd.entry.kind, "compare");

  // 3. Schema v3 clean-slate reset for old v2 rows in SQLite WorkspaceDatabase
  assert.equal(UNAPP_WORKSPACE_SCHEMA_VERSION, 3);
  const db = new WorkspaceDatabase(":memory:");
  try {
    db.writeState({
      workspace: {
        ...blankWorkspace(),
        schemaVersion: 2,
      },
    });
    const readBack = db.readState();
    assert.equal(readBack.legacyReset, true);
    assert.equal(readBack.workspace?.schemaVersion, 3);
  } finally {
    db.close();
  }

  // 4. Checklist & DraftEditor persistence + Checkpoint History Preview + Offline .html Export
  const canvasProgram = [
    'root = Canvas("Launch Prep", [picks, arena, ck, dr], "Release checklist", "warm-amber")',
    'picks = ScenarioPicks([ScenarioPick("Fastest Path", "Option A", "2 days", "Zero migration risk", "opt-a")])',
    'arena = ComparisonArena([CompareItem("opt-a", "Option A", "Recommended", "Clean rollout from /Users/alice/secret.txt", [Spec("ETA", "2 days")], [Rating("Safety", 9.5, 10)], ["Zero downtime"], ["Smaller scope"], "/api/media/image?u=test&sig=abc")])',
    'ck = Checklist("prep-1", [CheckItem("c1", "Run unit tests", "Offline suite", false), CheckItem("c2", "Tag release", "", false)], "Pre-flight")',
    'dr = DraftEditor("mail-1", "Release Note Draft", "Initial draft", "Edit release note", "Polish draft")',
  ].join("\n");

  const ws: Workspace = commitCanvasToWorkspace({
    state: blankWorkspace(),
    fresh: true,
    text: "Prepare launch",
    canvasCommit: {
      mode: "openui",
      openuiProgram: canvasProgram,
      title: "Launch Prep",
    },
    createdId: "canvas-launch-1",
    fallbackTitle: "Launch Prep",
  });

  const task = ws.tasks[0] as CanvasTask;
  assert.equal(task.kind, "canvas");
  task.openuiState = {
    __checklists: { "prep-1": { c1: true, c2: false } },
    __drafts: { "mail-1": "Updated release note with <script>alert(1)</script> safe text" },
  };

  // Checkpoint history preview restores exact openuiProgram + openuiState
  const cp = recordTaskCheckpoint(task, { summary: "Turn 1 launch prep", force: true });
  const restored = materializeCheckpointTask(task, cp) as CanvasTask;
  assert.equal(restored.kind, "canvas");
  assert.equal(restored.openuiProgram, canvasProgram);
  assert.deepEqual(restored.openuiState, task.openuiState);

  // Offline .html share snapshot export: rich content, scrubbed paths/proxy, zero raw <script> injection
  const payload = buildShareSnapshotPayload(task, { language: "en" });
  assert.equal(payload.title, "Launch Prep");
  assert.equal(payload.moodPalette, "warm-amber");
  assert.equal(payload.scenarioPicks?.length, 1);
  assert.ok(payload.items.some((it) => it.title === "Option A"));
  assert.ok(payload.items.some((it) => it.title === "Run unit tests" && it.done === true));
  assert.ok(payload.items.some((it) => it.title === "Release Note Draft"));

  const html = generateShareSnapshotHtml(task, { language: "en" });
  assert.ok(html.includes("<!doctype html>"));
  assert.ok(!html.includes("/Users/alice/secret.txt"), "Local file path must be scrubbed");
  assert.ok(!html.includes("/api/media/image?"), "Local media proxy path must be scrubbed");
  assert.ok(!html.includes("<script>alert(1)</script>"), "Raw script tags must be escaped");
});

test("Phase 22A Concurrent Streaming: same-backend multi-task OpenUI + Markdown streaming with zero busy errors & incremental patch", async () => {
  const scheduler = new BridgeConcurrencyScheduler({ maxConcurrentPerAgent: 2 });

  const runTaskStream = async (opts: {
    pappId: string;
    cmd: Command;
    chunks: string[];
  }) => {
    const lease = await scheduler.acquireSlot({
      agentKey: "codex",
      sessionKeys: [`papp:${opts.pappId}`],
      signal: AbortSignal.timeout(5000),
    });
    const events: StreamEvent[] = [];
    const session = createStreamSession({
      runId: `run-${opts.pappId}`,
      surfaceId: opts.pappId,
      baseRevision: 0,
      lang: "en",
    });
    try {
      const collector = new StreamOpCollector(
        "codex",
        opts.cmd,
        {
          runId: session.runId,
          surfaceId: session.surfaceId,
          baseRevision: 0,
          lang: "en",
        },
        (ev) => {
          events.push(ev);
          const applied = applyStreamEvent(session, ev);
          assert.equal(applied.accepted, true, `Rejected event: ${applied.reason}`);
        },
      );
      for (const ch of opts.chunks) {
        await new Promise((r) => setTimeout(r, 8));
        collector.pushText(ch);
      }
      collector.finish();
    } finally {
      lease.release();
    }
    return { events, session };
  };

  // Run Task A (OpenUI Lang) and Task B (Direct Markdown) concurrently on the SAME backend
  const [resA, resB] = await Promise.all([
    runTaskStream({
      pappId: "papp-openui-a",
      cmd: makeBaseCommand({ pappId: "papp-openui-a", text: "Compare A vs B" }),
      chunks: [
        'root = Canvas("A vs B", [arena])\n',
        'arena = ComparisonArena([a1])\n',
        'a1 = CompareItem("a1", "Alpha", "Top Pick", "Fast and reliable")',
      ],
    }),
    runTaskStream({
      pappId: "papp-md-b",
      cmd: makeBaseCommand({ pappId: "papp-md-b", text: "Explain closures in JS" }),
      chunks: [
        "## JavaScript Closures\n\n",
        "A closure captures variables from its lexical scope.",
      ],
    }),
  ]);

  assert.ok(resA.events.some((e) => e.type === "text_delta"));
  assert.ok(resB.events.some((e) => e.type === "text_delta"));
  assert.equal(resA.session.status, "committed");
  assert.equal(resB.session.status, "committed");
  assert.ok(resA.session.committedOpenUIProgram?.includes('CompareItem("a1", "Alpha"'));
  assert.equal(resA.session.committedMarkdown, undefined);
  assert.ok(resB.session.committedMarkdown?.includes("lexical scope"));
  assert.equal(resB.session.committedOpenUIProgram, undefined);

  // Follow-up turn on Task A emits a compact statement patch -> merged via mergeStatements!
  const followUp = await runTaskStream({
    pappId: "papp-openui-a",
    cmd: makeBaseCommand({
      pappId: "papp-openui-a",
      text: "Rename Alpha to Alpha Pro",
      openuiContext: { program: resA.session.committedOpenUIProgram },
    }),
    chunks: ['a1 = CompareItem("a1", "Alpha Pro", "Top Pick", "Even faster")'],
  });

  assert.equal(followUp.session.status, "committed");
  assert.ok(followUp.session.committedOpenUIProgram?.includes('root = Canvas("A vs B"'));
  assert.ok(followUp.session.committedOpenUIProgram?.includes("Alpha Pro"));

  // Provisional canvas helper during live streaming
  const provisional = buildProvisionalCanvasTask({
    rawStream: 'root = Canvas("Live", [m1])\nm1 = Markdown("Streaming...")',
    surfaceId: "papp-live-1",
    lang: "en",
    fallbackTitle: "Live",
    sourceLabel: "Codex",
  });
  assert.equal(provisional.kind, "canvas");
  assert.equal(provisional.mode, "openui");
  assert.equal(provisional.title, "Live");
});
