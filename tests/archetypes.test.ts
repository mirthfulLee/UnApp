import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { z } from "zod/v4";
import {
  archetypeBlueprint,
  archetypeCatalog,
  archetypeIds,
  archetypeIntent,
  archetypeManifest,
  bind,
  blueprint,
  classicArchetypeIds,
  compileArchetype,
  makeArchetypeSelection,
  measureArchetypeSavings,
  parseClassicArchetype,
  parseTemplate,
  resolveArchetypeWithFallback,
  tryCompileArchetype,
} from "../src/blueprints.ts";
import * as pureProtocol from "../src/ui/protocol.ts";
import * as compatRegistry from "../src/componentRegistry.ts";
import * as serviceContracts from "../src/services/contracts.ts";
import * as servicesModule from "../src/services.ts";
import { creationResult, result } from "../src/protocol.ts";
import { parseEvents } from "../bridge/codex.ts";
import { active, blankWorkspace } from "../src/model.ts";
import { preview } from "../src/intents.ts";
import { route, remember, clearTemplates } from "../src/templates.ts";
import { localPatch, applyPatch, undoPatch, isHidden } from "../src/studioPatch.ts";
import { saveRow, tree, type Mini } from "../src/studio.ts";
import { saveChoices, type ChoiceApp } from "../src/uiChoices.ts";
import { namedApp, defaultPin } from "../src/workspace.ts";
import { localDiscovery } from "../src/discover.ts";
import { LocalAgent } from "../src/agent.ts";
import { lastValueFrom, toArray } from "rxjs";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });
  clearTemplates();
});

test("Pure UI protocol and service contracts preserve backwards-compatible re-exports", () => {
  assert.equal(pureProtocol.registry, compatRegistry.registry);
  assert.equal(pureProtocol.manifest, compatRegistry.manifest);
  assert.equal(Object.keys(pureProtocol.registry).length, 11);
  assert.equal(serviceContracts.tools, servicesModule.tools);
  assert.equal(serviceContracts.catalogId, servicesModule.catalogId);
  assert.equal(serviceContracts.version, servicesModule.version);
  assert.equal(serviceContracts.composeIntent, servicesModule.composeIntent);
  assert.equal(pureProtocol.catalogId, serviceContracts.catalogId);
  assert.equal(pureProtocol.catalogVersion, serviceContracts.version);
});

test("Archetype + Delta schema and creationResult emit strict OpenAI-compatible JSON Schema", () => {
  for (const schema of [z.toJSONSchema(archetypeIntent), z.toJSONSchema(creationResult)]) {
    function visit(node: any) {
      if (!node || typeof node !== "object") return;
      if (node.type === "object") {
        assert.equal(node.additionalProperties, false);
        const props = Object.keys(node.properties ?? {});
        const req = new Set(node.required ?? []);
        for (const p of props) assert.ok(req.has(p), `missing required prop ${p}`);
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(visit);
        else visit(value);
      }
    }
    visit(schema);
  }
});

test("Versioned v1 archetypes (progress, budget, inbox, board, explore, schedule, doc, chart) compile in EN and ZH", () => {
  assert.deepEqual([...archetypeIds], [
    "progress",
    "budget",
    "inbox",
    "board",
    "explore",
    "schedule",
    "doc",
    "chart",
  ]);
  assert.deepEqual([...classicArchetypeIds], [
    "inbox",
    "board",
    "explore",
    "schedule",
    "doc",
    "chart",
  ]);
  assert.equal(archetypeManifest.length, 8);

  for (const id of archetypeIds) {
    const meta = archetypeCatalog[id];
    assert.equal(meta.version, 1);
    const recipe = archetypeBlueprint(id);
    assert.equal(recipe.family, id);
    assert.equal(recipe.revision, 1);
    assert.equal(recipe.actions, "studio");
    for (const preset of meta.presets) {
      for (const locale of ["en", "zh"] as const) {
        const sel = makeArchetypeSelection({ id, params: { preset } });
        const compiled = compileArchetype(sel, locale, recipe);
        assert.equal(compiled.id, id);
        assert.equal(compiled.version, 1);
        assert.ok(compiled.spec.fields.length >= 5);
        assert.ok(compiled.spec.metrics.length >= 3);
        assert.deepEqual(compiled.nodes, [...meta.slots]);
      }
    }
  }

  // Legacy progress & budget blueprints remain 100% compatible
  const prog = bind({ subject: "course", layout: "table" }, blueprint("progress"));
  assert.equal(prog.title, "Course progress");
  assert.equal(prog.layout, "table");
  const bud = bind({ subject: "travel", ceiling: 4200, chart: false }, blueprint("budget"));
  assert.equal(bud.title, "Travel budget");
  assert.equal(bud.limit?.initial, 4200);
  assert.equal(bud.chart, null);
  assert.equal(parseTemplate("做一个旅行预算表上限500元")?.params.ceiling, 500);
});

test("Archetype + Delta merges filters, fields, layout, density, sort and view overrides", () => {
  const ghInbox = makeArchetypeSelection({
    id: "inbox",
    title: "GH Triage",
    params: { preset: "github", layout: "table", density: "compact" },
    delta: [
      { op: "addFilter", field: "priority" },
      { op: "addField", field: { id: "pr", label: "PR #", type: "integer", options: [] } },
      { op: "show", block: "chart", visible: false },
    ],
  });
  const compiledInbox = compileArchetype(ghInbox, "en");
  assert.equal(compiledInbox.spec.title, "GH Triage");
  assert.equal(compiledInbox.spec.layout, "table");
  assert.equal(compiledInbox.explicitLayout, "table");
  assert.equal(compiledInbox.explicitDensity, "compact");
  assert.ok(compiledInbox.spec.filters.includes("priority"));
  assert.ok(compiledInbox.spec.fields.some((f) => f.id === "pr" && f.type === "integer"));
  assert.deepEqual(compiledInbox.view.hidden, ["chart"]);

  const issueBoard = makeArchetypeSelection({
    id: "board",
    params: { preset: "issues", fieldLabels: [{ field: "points", label: "Effort" }] },
    delta: [
      { op: "addOption", field: "status", value: "Blocked" },
      { op: "sort", field: "points", direction: "desc" },
    ],
  });
  const compiledBoard = compileArchetype(issueBoard, "en");
  assert.equal(compiledBoard.spec.fields.find((f) => f.id === "points")?.label, "Effort");
  assert.ok(
    compiledBoard.spec.fields.find((f) => f.id === "status")?.options.includes("Blocked"),
  );
  assert.equal(compiledBoard.view.order, "desc:points");

  const hotelCompare = makeArchetypeSelection({
    id: "explore",
    params: { preset: "hotels", ceiling: 1800, layout: "table" },
    delta: [
      { op: "addField", field: { id: "area", label: "District", type: "text", options: [] } },
      { op: "sort", field: "price", direction: "asc" },
    ],
  });
  const compiledExplore = compileArchetype(hotelCompare, "en");
  assert.equal(compiledExplore.spec.limit?.initial, 1800);
  assert.equal(compiledExplore.spec.layout, "table");
  assert.equal(compiledExplore.view.order, "asc:price");
  assert.ok(compiledExplore.spec.fields.some((f) => f.id === "area"));
});

test("Illegal archetype payloads and deltas are rejected and fall back safely without mutating state", () => {
  const validInbox = makeArchetypeSelection({ id: "inbox", params: { preset: "mail" } });

  const invalidCases: unknown[] = [
    // Unknown archetype / prototype pollution / bad version
    { ...validInbox, id: "calendar_hack" },
    { ...validInbox, id: "constructor" },
    { ...validInbox, version: 2 },
    // Incompatible preset & unsupported ceiling
    { ...validInbox, params: { ...validInbox.params, preset: "travel" } },
    { ...validInbox, params: { ...validInbox.params, ceiling: 500 } },
    // Attempt to inject records, grants, code, or unauthorized capabilities
    { ...validInbox, rows: [{ id: "1", values: { subject: "injected" } }] },
    { ...validInbox, capability: "mail", grant: "write" },
    {
      ...validInbox,
      delta: [{ op: "setRows", rows: [{ subject: "hacked" }] }],
    },
    {
      ...validInbox,
      delta: [{ op: "exec", command: "rm -rf /" }],
    },
    {
      ...validInbox,
      delta: [{ op: "inbox" }],
    },
    // Too many deltas (> 8)
    {
      ...validInbox,
      delta: Array.from({ length: 9 }, () => ({ op: "layout", value: "table" })),
    },
    // Unknown field / non-choice filter / invalid choice option / duplicate field
    { ...validInbox, delta: [{ op: "addFilter", field: "subject" }] },
    { ...validInbox, delta: [{ op: "addFilter", field: "nonexistent" }] },
    { ...validInbox, delta: [{ op: "filter", field: "status", value: "InjectedStatus" }] },
    {
      ...validInbox,
      delta: [
        { op: "addField", field: { id: "status", label: "Dup", type: "text", options: [] } },
      ],
    },
    // Hiding all fields
    {
      ...validInbox,
      delta: [
        { op: "showField", field: "subject", visible: false },
        { op: "showField", field: "sender", visible: false },
        { op: "showField", field: "status", visible: false },
        { op: "showField", field: "category", visible: false },
        { op: "showField", field: "priority", visible: false },
        { op: "showField", field: "received", visible: false },
        { op: "showField", field: "summary", visible: false },
      ],
    },
    // Budget op on archetype without limit
    { ...validInbox, delta: [{ op: "budget", value: 100 }] },
    // Unknown field in fieldLabels
    {
      ...validInbox,
      params: { ...validInbox.params, fieldLabels: [{ field: "missing", label: "X" }] },
    },
  ];

  for (const bad of invalidCases) {
    assert.equal(tryCompileArchetype(bad, "en").ok, false);
    assert.equal(result.safeParse({ intent: { action: "archetype", archetype: bad } }).success, false);
  }

  // Fallback resolves cleanly to a validated open spec without throwing
  const fallbackSpec = bind({ subject: "reading" });
  const resolved = resolveArchetypeWithFallback(invalidCases[7], fallbackSpec, "en");
  assert.equal(resolved.source, "fallback");
  if (resolved.source === "fallback") {
    assert.equal(resolved.spec.title, fallbackSpec.title);
    assert.ok(resolved.reason.length > 0);
  }

  // Codex parseEvents accepts valid archetype+delta and rejects invalid delta
  const goodIntent = {
    intent: {
      action: "archetype",
      archetype: makeArchetypeSelection({
        id: "board",
        params: { preset: "issues" },
        delta: [{ op: "layout", value: "table" }],
      }),
    },
  };
  const goodJsonl =
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", text: JSON.stringify(goodIntent) },
    }) +
    "\n" +
    JSON.stringify({ type: "turn.completed" });
  assert.deepEqual(parseEvents(goodJsonl), goodIntent);

  const badJsonl =
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "agent_message",
        text: JSON.stringify({ intent: { action: "archetype", archetype: invalidCases[11] } }),
      },
    }) +
    "\n" +
    JSON.stringify({ type: "turn.completed" });
  assert.throws(() => parseEvents(badJsonl));
});

test("Bilingual parser routes classic archetypes + delta and preserves compose/discover/open fallback", () => {
  const zhGh = parseClassicArchetype(
    "做个 GitHub 通知收件箱，加一个优先级筛选，按紧凑表格展示",
    "zh",
  );
  assert.ok(zhGh);
  assert.equal(zhGh.selection.id, "inbox");
  assert.equal(zhGh.selection.params.preset, "github");
  assert.equal(zhGh.selection.params.layout, "table");
  assert.equal(zhGh.selection.params.density, "compact");
  assert.deepEqual(zhGh.selection.delta, [{ op: "addFilter", field: "priority" }]);

  const enGh = parseClassicArchetype(
    "Create a GitHub notifications inbox, add a priority filter, show as compact table",
    "en",
  );
  assert.ok(enGh);
  assert.equal(enGh.selection.id, "inbox");
  assert.equal(enGh.selection.params.preset, "github");
  assert.equal(enGh.selection.params.layout, "table");
  assert.equal(enGh.selection.params.density, "compact");
  assert.deepEqual(enGh.selection.delta, [{ op: "addFilter", field: "priority" }]);

  const boardHit = parseClassicArchetype(
    "做一个 Issue 追踪看板，加一个模块字段，隐藏图表",
    "zh",
  );
  assert.ok(boardHit);
  assert.equal(boardHit.selection.id, "board");
  assert.equal(boardHit.selection.params.preset, "issues");
  assert.equal(boardHit.selection.params.chart, false);
  assert.equal(boardHit.selection.delta.length, 1);
  assert.equal(boardHit.selection.delta[0].op, "addField");

  const exploreHit = parseClassicArchetype(
    "Create a hotel comparison tool with budget 2000 and sort by price asc",
    "en",
  );
  assert.ok(exploreHit);
  assert.equal(exploreHit.selection.id, "explore");
  assert.equal(exploreHit.selection.params.preset, "hotels");
  assert.equal(exploreHit.selection.params.ceiling, 2000);
  assert.deepEqual(exploreHit.selection.delta, [
    { op: "sort", field: "price", direction: "asc" },
  ]);

  // Must NOT hijack external actions, edits, compose flows, or GitHub repos discovery
  for (const miss of [
    "Build an inbox app and send an email to Bob",
    "Change the issue board",
    "Plan meeting attendance from an invite",
    "Create a GitHub trending AI agents repository dashboard",
    "Buy keyboard under $150",
    "Create a tiny tracker app titled Orbit Log with exactly two fields",
  ]) {
    assert.equal(parseClassicArchetype(miss), undefined, `unexpected hit for: ${miss}`);
  }
  assert.equal(servicesModule.localGoal("Plan meeting attendance from an invite")?.action, "compose");
  assert.equal(localDiscovery("GitHub trending AI agents repos")?.view, "repos");
});

test("Archetype apps integrate seamlessly with studioPatch, undoPatch, uiChoices, Pin, templates cache and Demo agent", async () => {
  // Set global default density & layout
  saveChoices((c) => {
    c.defaults.layout = "table";
    c.defaults.density = "compact";
  });

  // 1. Default board inherits global defaults when prompt has no explicit layout/density
  const ws = blankWorkspace();
  const plan1 = await route(ws, "demo", "Create an issue tracker board");
  assert.ok(plan1?.intent && plan1.intent.action === "archetype");
  const { next: ws1 } = preview(ws, plan1.intent, true, "本地演示");
  const board = active(ws1) as ChoiceApp;
  assert.equal(board.kind, "mini");
  assert.deepEqual(board.archetype, { id: "board", version: 1 });
  assert.equal(board.layout, "table");
  assert.equal(board.density, "compact");

  // 2. Explicit delta layout ("cards") overrides global default ("table")
  const plan2 = await route(ws1, "demo", "Create a GitHub notifications inbox in cards layout");
  assert.ok(plan2?.intent && plan2.intent.action === "archetype");
  const { next: ws2 } = preview(ws1, plan2.intent, true, "本地演示");
  const inbox = active(ws2) as ChoiceApp;
  assert.deepEqual(inbox.archetype, { id: "inbox", version: 1 });
  assert.equal(inbox.layout, "cards");
  assert.equal(inbox.density, "compact");

  // 3. Add a record, apply localPatch, then undoPatch preserving record & archetype
  saveRow(inbox, {
    subject: "Review PR #42",
    sender: "unapp/core",
    status: "Unread",
    category: "Review",
    priority: "High",
    received: "2026-12-20",
    summary: "Check archetype protocol",
  });
  const patch = localPatch(inbox, "Switch to table layout and hide chart");
  assert.ok(patch);
  applyPatch(inbox, patch);
  assert.equal(tree(inbox).spec.layout, "table");
  assert.equal(isHidden(inbox, "chart"), true);
  assert.equal(inbox.rows.length, 1);

  undoPatch(inbox);
  assert.equal(tree(inbox).spec.layout, "cards");
  assert.equal(isHidden(inbox, "chart"), false);
  assert.equal(inbox.rows.length, 1);
  assert.deepEqual(inbox.archetype, { id: "inbox", version: 1 });

  // 4. Pin + remember + cache privacy check (never leaks user text/records/delta)
  inbox.pin = defaultPin(inbox);
  inbox.intentKey = plan2.hash;
  inbox.intentSignature = await remember(plan2, plan2.intent, new AbortController().signal);
  assert.equal(namedApp(ws2, "open " + inbox.title)?.id, inbox.id);
  const rawCache = store.get("personal-agent.templates.2") ?? "";
  assert.doesNotMatch(rawCache, /Review PR #42|unapp\/core|priority|GitHub/i);

  // 5. End-to-end LocalAgent run in demo mode with zero network calls
  const agent = new LocalAgent(blankWorkspace());
  const events = await lastValueFrom(
    agent
      .run({
        threadId: "t1",
        runId: "r1",
        messages: [
          {
            id: "m1",
            role: "user",
            content: "做个 GitHub 通知收件箱，加一个优先级筛选，按紧凑表格展示",
          },
        ],
        state: blankWorkspace(),
        forwardedProps: { newGoal: true, mode: "demo" },
        tools: [],
        context: [],
      })
      .pipe(toArray()),
  );
  const snap = events.find((e) => e.type === "STATE_SNAPSHOT") as any;
  assert.ok(snap);
  const created = active(snap.snapshot) as ChoiceApp;
  assert.equal(created.kind, "mini");
  assert.deepEqual(created.archetype, { id: "inbox", version: 1 });
  assert.equal(created.layout, "table");
  assert.equal(created.density, "compact");
  assert.ok(tree(created).spec.filters.includes("priority"));
});

test("Quantitative comparison: Archetype + Delta shrinks payload bytes and estimated tokens vs full design JSON", () => {
  const cases = [
    {
      name: "inbox (base mail triage)",
      selection: makeArchetypeSelection({ id: "inbox", params: { preset: "mail" } }),
    },
    {
      name: "inbox (GitHub + priority filter + compact table)",
      selection: makeArchetypeSelection({
        id: "inbox",
        params: { preset: "github", layout: "table", density: "compact" },
        delta: [{ op: "addFilter", field: "priority" }],
      }),
    },
    {
      name: "board (base issue tracker)",
      selection: makeArchetypeSelection({ id: "board", params: { preset: "issues" } }),
    },
    {
      name: "board (project + sprint field + hide chart + sort)",
      selection: makeArchetypeSelection({
        id: "board",
        params: { preset: "project", chart: false },
        delta: [
          { op: "addField", field: { id: "sprint", label: "Sprint", type: "text", options: [] } },
          { op: "sort", field: "points", direction: "desc" },
        ],
      }),
    },
    {
      name: "explore (base product compare)",
      selection: makeArchetypeSelection({ id: "explore", params: { preset: "products" } }),
    },
    {
      name: "explore (hotels + budget 1800 + brand field + table)",
      selection: makeArchetypeSelection({
        id: "explore",
        params: { preset: "hotels", ceiling: 1800, layout: "table" },
        delta: [
          { op: "addField", field: { id: "brand", label: "Chain", type: "text", options: [] } },
        ],
      }),
    },
  ];

  let totalArchetypeBytes = 0;
  let totalDesignBytes = 0;
  for (const c of cases) {
    const m = measureArchetypeSavings(c.selection, "en");
    totalArchetypeBytes += m.archetypeBytes;
    totalDesignBytes += m.designBytes;
    assert.ok(
      m.byteReductionPct >= 65,
      `Expected >=65% byte reduction for ${c.name}, got ${m.byteReductionPct}%`,
    );
    assert.ok(
      m.tokenReductionPct >= 65,
      `Expected >=65% token reduction for ${c.name}, got ${m.tokenReductionPct}%`,
    );
  }
  const avgReduction = ((totalDesignBytes - totalArchetypeBytes) / totalDesignBytes) * 100;
  assert.ok(avgReduction >= 75, `Expected >=75% average reduction, got ${avgReduction.toFixed(1)}%`);
});
