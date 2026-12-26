import test from "node:test";
import assert from "node:assert/strict";
import {
  applyNavigationPatchOp,
  applyUiAction,
  assertSafeNavigationPayload,
  createNavigationState,
  currentNavEntry,
  defaultNavigationForArchetype,
  extractReadOnlyParams,
  navigateToBreadcrumb,
  parseNavigationConfig,
  parseOverlayPreset,
  parseUiAction,
  parseViewDefinition,
  popCrossAppReturn,
  pushCrossAppReturn,
  resolveWorkspaceTarget,
  type CrossAppEntry,
} from "../src/ui/navigation.ts";
import {
  applyStreamEvent,
  createStreamSession,
  createSubSurfaceStream,
  finalizeStreamSpec,
  projectDraftSpec,
  validateStreamOp,
} from "../src/ui/stream.ts";
import { applyPatch, undoPatch } from "../src/studioPatch.ts";
import { compileArchetype } from "../src/ui/archetypes.ts";
import { install, type Mini } from "../src/studio.ts";
import { active } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";

test("Whitelisted UiAction, ViewDefinition, OverlayPreset, and classic archetype navigation configs validate strictly", () => {
  const nav = parseUiAction({
    type: "navigate",
    viewId: "detail",
    label: "Item Detail",
    params: { rowId: "r-1", page: 2, compact: true },
  });
  assert.equal(nav.type, "navigate");
  assert.equal(nav.viewId, "detail");

  const back = parseUiAction({ type: "back" });
  assert.equal(back.type, "back");

  const drawer = parseUiAction({
    type: "openOverlay",
    kind: "drawer",
    title: "Task Detail",
    viewId: "detail",
    params: { rowId: "r-2" },
  });
  assert.equal(drawer.type, "openOverlay");
  assert.equal(drawer.kind, "drawer");

  const confirm = parseUiAction({
    type: "openOverlay",
    kind: "confirm",
    title: "Confirm delete",
    body: "Delete selected record?",
    confirmHostAction: "removeRow",
    params: { rowId: "r-2" },
  });
  assert.equal(confirm.type, "openOverlay");
  assert.equal(confirm.confirmHostAction, "removeRow");

  const close = parseUiAction({ type: "closeOverlay" });
  assert.equal(close.type, "closeOverlay");

  const jump = parseUiAction({
    type: "openWorkspaceTask",
    targetPinName: "Hotel Compare",
    params: { search: "Harbor", filter_status: "Picked" },
  });
  assert.equal(jump.type, "openWorkspaceTask");

  for (const id of ["inbox", "board", "explore"] as const) {
    const cfgEn = defaultNavigationForArchetype(
      id,
      { title: "Demo App", layout: "cards" },
      "en",
    );
    const cfgZh = defaultNavigationForArchetype(
      id,
      { title: "示例应用", layout: "table" },
      "zh",
    );
    assert.equal(cfgEn.initialViewId, "main");
    assert.equal(cfgZh.initialViewId, "main");
    assert.ok(cfgEn.views.length >= 2);
    assert.ok((cfgEn.overlays?.length ?? 0) >= 2);
    if (id === "explore") {
      assert.ok(cfgEn.views.some((v) => v.id === "compare" && v.dynamicPrompt));
      assert.ok(cfgEn.overlays?.some((o) => o.id === "compareModal" && o.dynamicPrompt));
    }
  }
});

test("Security red lines block JS callbacks, dangerous URIs, external URLs, prototype pollution, embedded data, and unauthorized writes", () => {
  const maliciousPayloads: unknown[] = [
    // Unknown action / external redirect
    { type: "redirect", url: "https://evil.example" },
    // JS callback keys & strings
    { type: "navigate", viewId: "detail", onClick: "alert(1)" },
    { type: "navigate", viewId: "detail", label: "eval(document.cookie)" },
    { type: "navigate", viewId: "detail", label: "() => { window.open() }" },
    // Dangerous schemes & external URLs
    { type: "navigate", viewId: "detail", label: "javascript:alert(1)" },
    { type: "openOverlay", kind: "modal", title: "Preview", body: "data:text/html,<script>alert(1)</script>" },
    { type: "openOverlay", kind: "modal", title: "Visit", body: "Go to https://evil.example/phish" },
    { type: "openOverlay", kind: "modal", title: "Link", body: "See //evil.example/x" },
    { type: "openOverlay", kind: "modal", title: "Link", href: "https://evil.example" },
    // Prototype pollution
    JSON.parse('{"type":"navigate","viewId":"detail","__proto__":{"polluted":true}}'),
    JSON.parse('{"type":"navigate","viewId":"detail","params":{"__proto__":"bad"}}'),
    { type: "navigate", viewId: "constructor" },
    { type: "navigate", viewId: "toString" },
    // Embedded business data
    { type: "navigate", viewId: "detail", rows: [{ id: "1" }] },
    { type: "openOverlay", kind: "drawer", title: "Detail", data: [{ secret: 1 }] },
    // Unauthorized writes / missing or unwhitelisted confirmHostAction
    { type: "openOverlay", kind: "confirm", title: "Delete", body: "Now" },
    {
      type: "openOverlay",
      kind: "confirm",
      title: "Delete",
      confirmHostAction: "execSql",
    },
    { type: "navigate", viewId: "detail", allowWrite: true },
    { type: "navigate", viewId: "detail", deleteRow: "r-1" },
    // openWorkspaceTask without target
    { type: "openWorkspaceTask" },
  ];

  for (const payload of maliciousPayloads) {
    assert.throws(() => parseUiAction(payload), `Expected rejection for ${JSON.stringify(payload)}`);
  }

  // ViewDefinition and OverlayPreset also reject prototype pollution & embedded data
  assert.throws(() =>
    parseViewDefinition({
      id: "detail",
      kind: "detail",
      title: "Detail",
      layout: "single",
      components: ["detailCard"],
      rows: [],
    }),
  );
  assert.throws(() =>
    parseOverlayPreset({
      id: "badConfirm",
      kind: "confirm",
      title: "Drop",
      body: "No host action",
    }),
  );
  assert.throws(() =>
    assertSafeNavigationPayload(
      JSON.parse('{"nested":{"prototype":{"admin":true}}}'),
      "Test",
    ),
  );
});

test("In-app navStack push/pop and breadcrumbs preserve ViewState snapshot and overlay never mutates stack", () => {
  const cfg = defaultNavigationForArchetype(
    "explore",
    { title: "Hotel Compare", layout: "cards" },
    "en",
  );
  let state = createNavigationState(cfg, "Hotel Compare");
  assert.equal(state.stack.length, 1);
  assert.equal(currentNavEntry(state).viewId, "main");

  // Open overlay (drawer/modal) MUST NOT alter navStack reference or length
  const stackBeforeOverlay = state.stack;
  const openedModal = applyUiAction(
    state,
    {
      type: "openOverlay",
      kind: "modal",
      title: "Side-by-side compare",
      viewId: "compare",
      params: { compareIds: "r1,r2" },
    },
    { config: cfg },
  );
  state = openedModal.state;
  assert.strictEqual(state.stack, stackBeforeOverlay);
  assert.equal(state.overlay?.kind, "modal");
  assert.equal(state.overlay?.viewId, "compare");

  // Close overlay preserves navStack untouched
  const closedModal = applyUiAction(state, { type: "closeOverlay" }, { config: cfg });
  state = closedModal.state;
  assert.strictEqual(state.stack, stackBeforeOverlay);
  assert.equal(state.overlay, null);

  // Navigate to compare sub-view saving full ViewState snapshot
  const nav1 = applyUiAction(
    state,
    {
      type: "navigate",
      viewId: "compare",
      label: "Compare Hotels",
      params: { compareIds: "r1,r2" },
    },
    {
      config: cfg,
      currentViewState: {
        search: "Harbor",
        filter: { status: "Shortlist" },
        month: "2026-12",
        order: "asc:price",
        layout: "table",
        scrollTop: 420,
        selectedId: "r1",
        selectedIds: ["r1", "r2"],
      },
    },
  );
  state = nav1.state;
  assert.equal(state.stack.length, 2);
  assert.equal(currentNavEntry(state).viewId, "compare");

  // Push deeper to detail sub-view
  const nav2 = applyUiAction(
    state,
    { type: "navigate", viewId: "detail", label: "Harbor Inn", params: { rowId: "r1" } },
    {
      config: cfg,
      currentViewState: {
        search: "Harbor",
        filter: { status: "Shortlist" },
        month: "2026-12",
        scrollTop: 120,
      },
    },
  );
  state = nav2.state;
  assert.equal(state.stack.length, 3);
  assert.equal(currentNavEntry(state).viewId, "detail");

  // Back pops to compare with scrollTop 120
  const back1 = applyUiAction(state, { type: "back" }, { config: cfg });
  state = back1.state;
  assert.equal(state.stack.length, 2);
  assert.equal(currentNavEntry(state).viewId, "compare");
  assert.equal(back1.restoredState?.scrollTop, 120);

  // Breadcrumb click to root index 0 restores main ViewState completely
  const crumbBack = navigateToBreadcrumb(state, 0);
  state = crumbBack.state;
  assert.equal(state.stack.length, 1);
  assert.equal(currentNavEntry(state).viewId, "main");
  assert.equal(crumbBack.restoredState?.search, "Harbor");
  assert.deepEqual(crumbBack.restoredState?.filter, { status: "Shortlist" });
  assert.equal(crumbBack.restoredState?.order, "asc:price");
  assert.equal(crumbBack.restoredState?.scrollTop, 420);
  assert.deepEqual(crumbBack.restoredState?.selectedIds, ["r1", "r2"]);

  // Navigating to undeclared viewId is rejected when config is supplied
  assert.throws(() =>
    applyUiAction(state, { type: "navigate", viewId: "nonexistent" }, { config: cfg }),
  );
});

test("Cross-app workspace jump stack resolves pinned/active targets, extracts read-only params, and restores return stack", () => {
  const tasks = [
    { id: "t-inbox", title: "GitHub Notifications", pin: { kind: "app" } },
    { id: "t-explore", title: "Hotel Compare", alias: "Hotels", pin: { kind: "app" } },
    { id: "t-archived", title: "Hotels", archived: 1700000000 },
  ];

  const byId = resolveWorkspaceTarget(tasks, {
    type: "openWorkspaceTask",
    targetTaskId: "t-inbox",
  });
  assert.equal(byId?.id, "t-inbox");

  const byPinAlias = resolveWorkspaceTarget(tasks, {
    type: "openWorkspaceTask",
    targetPinName: "Hotels",
    params: { search: "Garden", filter_status: "Picked" },
  });
  assert.equal(byPinAlias?.id, "t-explore");

  const ro = extractReadOnlyParams({
    search: "Garden",
    filter_status: "Picked",
    rowId: "r-9",
    compareIds: "r-1, r-2",
  });
  assert.equal(ro.search, "Garden");
  assert.deepEqual(ro.filter, { status: "Picked" });
  assert.equal(ro.rowId, "r-9");
  assert.deepEqual(ro.compareIds, ["r-1", "r-2"]);

  let stack: CrossAppEntry[] = [];
  stack = pushCrossAppReturn(stack, {
    fromTaskId: "t-inbox",
    fromTitle: "GitHub Notifications",
    fromViewState: {
      search: "PR #101",
      filter: { priority: "High" },
      month: "",
      scrollTop: 260,
    },
    toTaskId: "t-explore",
    toTitle: "Hotels",
    params: { search: "Garden" },
  });
  assert.equal(stack.length, 1);

  // Self-jump is ignored
  stack = pushCrossAppReturn(stack, {
    fromTaskId: "t-explore",
    fromTitle: "Hotels",
    toTaskId: "t-explore",
    toTitle: "Hotels",
  });
  assert.equal(stack.length, 1);

  const popped = popCrossAppReturn(stack);
  assert.equal(popped.entry?.fromTaskId, "t-inbox");
  assert.equal(popped.entry?.fromViewState?.scrollTop, 260);
  assert.equal(popped.entry?.fromViewState?.search, "PR #101");
  assert.equal(popped.stack.length, 0);
});

test("Stream ops (defineView/defineOverlay/setViewAction) and studioPatch (upsertView/upsertOverlay/undoPatch) enforce purity", () => {
  // 1. Stream ops declare sub-views & overlays and finalize cleanly
  const session = createStreamSession({
    runId: "run-nav-1",
    surfaceId: "00000000-0000-4000-8000-000000000010",
    baseRevision: 0,
    lang: "en",
  });
  const env = (seq: number) => ({
    runId: session.runId,
    surfaceId: session.surfaceId,
    baseRevision: 0,
    seq,
  });

  assert.equal(
    applyStreamEvent(session, { type: "start", ...env(1), mode: "create" }).accepted,
    true,
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      ...env(2),
      op: {
        op: "initSkeleton",
        title: "Release Tracker",
        layout: "cards",
        fields: [{ id: "name", label: "Item", type: "text", required: true, options: [] }],
      },
    }).accepted,
    true,
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      ...env(3),
      op: {
        op: "addMetric",
        metric: {
          id: "cnt",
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
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      ...env(4),
      op: {
        op: "defineView",
        view: {
          id: "compare",
          kind: "compare",
          title: "Compare Releases",
          layout: "columns",
          components: ["compareGrid", "dynamicSlot"],
          dynamicPrompt: "Dynamic comparison analysis of selected releases",
        },
      },
    }).accepted,
    true,
  );
  assert.equal(
    applyStreamEvent(session, {
      type: "op",
      ...env(5),
      op: {
        op: "defineOverlay",
        overlay: {
          id: "confirmArchive",
          kind: "confirm",
          title: "Confirm remove",
          body: "Remove this release?",
          confirmHostAction: "removeRow",
        },
      },
    }).accepted,
    true,
  );

  // Malicious defineView with javascript: URI or embedded rows is rejected
  const bad1 = applyStreamEvent(session, {
    type: "op",
    ...env(6),
    op: {
      op: "defineView",
      view: {
        id: "evil",
        kind: "custom",
        title: "javascript:alert(1)",
        layout: "single",
        components: ["detailCard"],
      },
    },
  });
  assert.equal(bad1.accepted, false);
  assert.equal(bad1.reason, "invalid_op");

  assert.throws(() =>
    validateStreamOp({
      op: "defineOverlay",
      overlay: {
        id: "evil",
        kind: "modal",
        title: "Hack",
        rows: [{ id: "r1" }],
      },
    }),
  );

  assert.equal(applyStreamEvent(session, { type: "commit", ...env(6) }).accepted, true);
  const finalized = finalizeStreamSpec(session);
  assert.ok(finalized.navigation?.views.some((v) => v.id === "compare"));
  assert.ok(finalized.navigation?.overlays?.some((o) => o.id === "confirmArchive"));

  // 2. studioPatch adds view/overlay/action and undoPatch rolls it back cleanly
  const ws = seed();
  const compiled = compileArchetype(
    {
      id: "explore",
      version: 1,
      title: null,
      params: { preset: "hotels", layout: null, chart: null, ceiling: null, density: null, fieldLabels: [] },
      delta: [],
    },
    "en",
  );
  install(ws, compiled.spec, "Demo");
  const mini = active(ws) as Mini;
  mini.archetype = { id: "explore", version: 1 };

  applyPatch(
    mini,
    {
      action: "patch",
      ops: [
        {
          op: "upsertView",
          view: {
            id: "notes",
            kind: "custom",
            title: "Trip Notes",
            layout: "single",
            components: ["detailCard", "dynamicSlot"],
            dynamicPrompt: "Deep detail analysis of trip notes",
          },
        },
        {
          op: "upsertOverlay",
          overlay: {
            id: "quickConfirm",
            kind: "confirm",
            title: "Confirm choice",
            body: "Save shortlisted pick?",
            viewId: null,
            confirmHostAction: "saveRow",
            dynamicPrompt: null,
          },
        },
      ],
    },
    "Patch",
  );
  assert.ok(mini.navigation?.views.some((v) => v.id === "notes"));
  assert.ok(mini.navigation?.overlays?.some((o) => o.id === "quickConfirm"));

  undoPatch(mini);
  assert.equal(mini.navigation, undefined);

  // applyNavigationPatchOp direct check
  const baseCfg = parseNavigationConfig(
    defaultNavigationForArchetype("inbox", { title: "Inbox", layout: "table" }, "en"),
  );
  const patchedCfg = applyNavigationPatchOp(baseCfg, {
    op: "setViewAction",
    viewId: "main",
    trigger: {
      id: "jumpHotels",
      label: "Open Hotels",
      placement: "header",
      variant: "secondary",
      action: { type: "openWorkspaceTask", targetPinName: "Hotels", params: { search: "Harbor" } },
    },
  });
  assert.ok(patchedCfg.views[0].actions?.some((a) => a.id === "jumpHotels"));
});

test("Local on-demand dynamic sub-surface stream aborts cleanly mid-stream and never pollutes global caches", () => {
  const sub = createSubSurfaceStream({
    parentSurfaceId: "00000000-0000-4000-8000-000000000099",
    slotId: "modal-compare",
    runId: "sub-run-1",
    lang: "en",
  });

  assert.equal(sub.touchesGlobalCache, false);
  assert.ok(sub.surfaceId.endsWith(":sub:modal-compare"));

  const env = (seq: number) => ({
    runId: sub.runId,
    surfaceId: sub.surfaceId,
    baseRevision: 0,
    seq,
  });

  assert.equal(sub.apply({ type: "start", ...env(1), mode: "create" }).accepted, true);
  assert.equal(
    sub.apply({
      type: "op",
      ...env(2),
      op: {
        op: "initSkeleton",
        title: "Comparison Insights",
        layout: "cards",
        fields: [{ id: "name", label: "Candidate", type: "text", required: true, options: [] }],
      },
    }).accepted,
    true,
  );
  const mid = sub.project();
  assert.equal(mid.ready, true);
  assert.equal(mid.spec?.title, "Comparison Insights");
  assert.equal(sub.session.status, "streaming");

  // User closes overlay mid-stream -> immediate AbortController abort & terminal state
  sub.abort("overlay_closed");
  assert.equal(sub.controller.signal.aborted, true);
  assert.equal(sub.session.status, "aborted");

  // Late frames after abort are strictly rejected
  const late = sub.apply({
    type: "op",
    ...env(3),
    op: { op: "setTitle", value: "Late Title" },
  });
  assert.equal(late.accepted, false);
  assert.equal(late.reason, "terminal_session");

  const lateCommit = sub.apply({ type: "commit", ...env(4) });
  assert.equal(lateCommit.accepted, false);
  assert.equal(sub.session.status, "aborted");
});
