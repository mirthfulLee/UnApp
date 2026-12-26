import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  assertPureBinding,
  assertPureBindings,
  assertPureViewSpec,
  beginDatasetLoad,
  canRefreshBinding,
  createDataset,
  datasetRecordSchema,
  failDataset,
  projectRecord,
  projectRecords,
  resetDataset,
  resolveBinding,
  resolveDataset,
  revokeDataset,
  type DataBinding,
  type DatasetMap,
} from "../src/ui/datasets.ts";
import {
  MINI_RECORDS_DATASET_ID,
  beginFlowDataset,
  extractViewState,
  failDiscoverDataset,
  failFlowDataset,
  flowReadKey,
  migrateWorkspaceDatasets,
  readDiscoverBinding,
  readFlowBinding,
  readMiniBinding,
  resolveDiscoverDataset,
  resolveFlowDataset,
  revokeCapabilityInWorkspace,
} from "../src/data/store.ts";
import { dataChannel, type DataChannelEvent } from "../src/data/channel.ts";
import { active, blankWorkspace, uid, type Task, type Workspace } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";
import { boot, key as workspaceKey, saveWorkspace } from "../src/agent.ts";
import { migrate, bookmark } from "../src/scenes.ts";
import { install, removeRow, report, saveRow, tree, type Mini } from "../src/studio.ts";
import { compose, meeting, type Flow } from "../src/services.ts";
import { startDiscovery, type Discover } from "../src/discover.ts";
import { defaultPin, readKey } from "../src/workspace.ts";
import { examples } from "../src/demoDesign.ts";
import { parsePureIntent } from "../src/protocol.ts";
import { parseEvents } from "../bridge/codex.ts";
import { clearTemplates, remember, route } from "../src/templates.ts";

const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  dataChannel.reset();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    },
  });
  clearTemplates();
  boot();
});

test("Dataset state machine maintains monotonic revision, readKey fault tolerance, and immediate revocation clearing", () => {
  const rk1 = '["live",{"tool":"repositories","args":{"topic":"ai-agents"}}]';
  const rk2 = '["live",{"tool":"repositories","args":{"topic":"rust"}}]';

  const d0 = createDataset<{ items: string[] }>({
    datasetId: "discover:live:repos",
    source: "discover:repositories",
    schema: { kind: "repositories", itemKeys: ["name"] },
  });
  assert.equal(d0.status, "idle");
  assert.equal(d0.revision, 0);
  assert.equal(d0.data, undefined);

  const d1 = beginDatasetLoad(d0, rk1);
  assert.equal(d1.status, "loading");
  assert.equal(d1.revision, 1);
  assert.equal(d1.readKey, rk1);

  const d2 = resolveDataset(d1, { items: ["acme/agent"] }, {
    readKey: rk1,
    updatedAt: "2026-12-20T10:00:00.000Z",
  });
  assert.equal(d2.status, "ready");
  assert.equal(d2.revision, 2);
  assert.deepEqual(d2.data, { items: ["acme/agent"] });

  // Refreshing same readKey preserves data during loading and on error (local fault tolerance).
  const d3 = beginDatasetLoad(d2, rk1);
  assert.equal(d3.status, "loading");
  assert.equal(d3.revision, 3);
  assert.deepEqual(d3.data, { items: ["acme/agent"] });

  const d4 = failDataset(d3, "Network timeout", rk1);
  assert.equal(d4.status, "error");
  assert.equal(d4.revision, 4);
  assert.deepEqual(d4.data, { items: ["acme/agent"] });
  assert.equal(d4.error, "Network timeout");

  // Failure under a DIFFERENT readKey must never display stale data from another query.
  const d5 = failDataset(d4, "Failed for rust", rk2);
  assert.equal(d5.status, "error");
  assert.equal(d5.revision, 5);
  assert.equal(d5.data, undefined);
  assert.equal(d5.readKey, rk2);

  // Revocation immediately clears data & readKey and increments revision.
  const d6 = resolveDataset(d5, { items: ["acme/rust"] }, { readKey: rk2 });
  const d7 = revokeDataset(d6, "Access revoked");
  assert.equal(d7.status, "revoked");
  assert.equal(d7.revision, d6.revision + 1);
  assert.equal(d7.data, undefined);
  assert.equal(d7.readKey, undefined);
  assert.ok(datasetRecordSchema.safeParse(d7).success);

  // Schema rejects any revoked dataset that attempts to retain data or readKey.
  assert.equal(
    datasetRecordSchema.safeParse({ ...d7, data: { items: ["leak"] } }).success,
    false,
  );
  assert.equal(
    datasetRecordSchema.safeParse({ ...d7, readKey: rk2 }).success,
    false,
  );

  // Reset returns to idle with monotonic revision.
  const d8 = resetDataset(d7);
  assert.equal(d8.status, "idle");
  assert.equal(d8.revision, d7.revision + 1);
});

test("DataBinding resolution, fieldMap projection, capability mismatch, and readKey consent guards", () => {
  const ds = createDataset({
    datasetId: "local:records",
    source: "local",
    schema: { kind: "records" },
    data: [
      { id: "r1", values: { raw_title: "Design Doc", raw_amt: "120" } },
      { id: "r2", values: { raw_title: "Review", raw_amt: "45" } },
    ],
  });
  const datasets: DatasetMap = { "local:records": ds };
  const binding: DataBinding = assertPureBinding({
    bindingId: "bind:records",
    nodeId: "records",
    slot: "records",
    datasetId: "local:records",
    fieldMap: { title: "raw_title", amount: "raw_amt" },
    refreshable: false,
    requiredCapability: "local",
  });

  const resolved = resolveBinding<Array<{ id: string; values: Record<string, string> }>>(
    binding,
    datasets,
  );
  assert.equal(resolved.status, "ready");
  assert.equal(resolved.stale, false);
  assert.equal(resolved.revoked, false);
  const projected = projectRecords(resolved.data ?? [], binding.fieldMap);
  assert.deepEqual(projected[0].values, { title: "Design Doc", amount: "120" });
  assert.deepEqual(
    projectRecord({ a: "1", b: "2" }),
    { a: "1", b: "2" },
  );

  // Capability mismatch between binding and dataset is blocked.
  const mcpDs = createDataset({
    datasetId: "mcp:mail:invites",
    source: "mcp:mail:invites",
    schema: { kind: "invites" },
    requiredCapability: "mail",
    data: [{ id: "inv-1" }],
  });
  const badCapBinding = assertPureBinding({
    bindingId: "bind:inbox",
    nodeId: "inbox",
    slot: "invites",
    datasetId: "mcp:mail:invites",
    requiredCapability: "calendar",
  });
  const mismatch = resolveBinding(badCapBinding, { "mcp:mail:invites": mcpDs });
  assert.equal(mismatch.status, "error");
  assert.equal(mismatch.data, undefined);

  // Refresh consent requires matching capability and exact readKey.
  const repoBinding = assertPureBinding({
    bindingId: "bind:live:repos",
    nodeId: "repositories",
    slot: "repos",
    datasetId: "discover:live:repos",
    readKey: '["live",{"tool":"repositories","args":{"topic":"ai-agents"}}]',
    refreshable: true,
    requiredCapability: "local",
  });
  assert.deepEqual(
    canRefreshBinding({
      binding: repoBinding,
      expectedReadKey:
        '["live",{"tool":"repositories","args":{"topic":"ai-agents"}}]',
    }),
    { allowed: true },
  );
  assert.deepEqual(
    canRefreshBinding({
      binding: repoBinding,
      expectedReadKey:
        '["live",{"tool":"repositories","args":{"topic":"rust"}}]',
    }),
    { allowed: false, reason: "read_key_mismatch" },
  );

  const mailBinding = assertPureBinding({
    bindingId: "bind:mail",
    nodeId: "inbox",
    slot: "invites",
    datasetId: "mcp:mail:invites",
    refreshable: true,
    requiredCapability: "mail",
  });
  assert.deepEqual(
    canRefreshBinding({
      binding: mailBinding,
      dataset: mcpDs,
      grantedCapabilities: new Set(["calendar"]),
    }),
    { allowed: false, reason: "capability_denied" },
  );
  assert.deepEqual(
    canRefreshBinding({
      binding: mailBinding,
      dataset: mcpDs,
      grantedCapabilities: new Set(["mail"]),
    }),
    { allowed: true },
  );
  assert.deepEqual(
    canRefreshBinding({
      binding: mailBinding,
      dataset: revokeDataset(mcpDs),
      grantedCapabilities: new Set(["mail"]),
    }),
    { allowed: false, reason: "revoked" },
  );
});

test("Security red lines: ViewSpec, Archetype, Patch, DataBinding, and Codex output reject embedded data, grants, or writes", () => {
  // Embedded business rows/data keys rejected.
  for (const bad of [
    { title: "Budget", rows: [{ id: "1", values: { amount: "99" } }] },
    { title: "Budget", data: [{ amount: 100 }] },
    { title: "Flow", invites: [{ title: "Leaked" }] },
    { title: "Discover", repos: { items: [] } },
    { title: "App", datasets: { "local:records": {} } },
  ]) {
    assert.throws(() => assertPureViewSpec(bad), /forbidden/);
  }

  // Permission grants & readKey bypasses rejected.
  for (const bad of [
    { title: "Flow", grant: "write" },
    { title: "Flow", permissions: ["mail"] },
    { title: "Flow", token: "secret-token" },
    { title: "View", bypassReadKey: true },
    { title: "View", autoApprove: true },
  ]) {
    assert.throws(() => assertPureViewSpec(bad), /forbidden/);
  }

  // Direct write mutations rejected.
  for (const bad of [
    { op: "layout", value: "table", saveRow: { amount: "10" } },
    { op: "filter", write: true },
    { deleteRow: "r1" },
  ]) {
    assert.throws(() => assertPureViewSpec(bad), /forbidden/);
  }

  // Duplicate bindingIds and prototype-pollution keys rejected.
  assert.throws(() =>
    assertPureBindings([
      {
        bindingId: "bind:a",
        nodeId: "records",
        slot: "records",
        datasetId: "local:records",
      },
      {
        bindingId: "bind:a",
        nodeId: "metrics",
        slot: "records",
        datasetId: "local:records",
      },
    ]),
  );
  assert.throws(() =>
    assertPureBinding({
      bindingId: "bind:evil",
      nodeId: "records",
      slot: "records",
      datasetId: "local:records",
      fieldMap: JSON.parse('{"__proto__":"title"}'),
    }),
  );

  // Model protocol parser + Codex event parser reject injected business data or grants.
  const validSpec = examples[0];
  assert.ok(parsePureIntent({ intent: { action: "design", spec: validSpec } }));
  assert.throws(() =>
    parsePureIntent({
      intent: { action: "design", spec: { ...validSpec, rows: [{ id: "x" }] } },
    }),
  );
  const pollutedEvent = [
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "agent_message",
        text: JSON.stringify({
          intent: {
            action: "compose",
            title: "Meeting",
            steps: ["inbox"],
            buffer: 10,
            grant: "write",
          },
        }),
      },
    }),
    JSON.stringify({ type: "turn.completed" }),
  ].join("\n");
  assert.throws(() => parseEvents(pollutedEvent));
});

test("Lossless idempotent migration for legacy P0/P1/W1 workspaces (default and non-default PA partitions)", () => {
  // Build a legacy workspace snapshot WITHOUT datasets or bindings fields.
  const s = seed();
  install(s, examples[0], "本地演示");
  const mini = active(s) as Mini & Task;
  const miniSpec = tree(mini).spec;
  saveRow(mini, {
    date: "2026-12-20",
    type: miniSpec.fields.find((f) => f.id === "type")!.options[0],
    category: miniSpec.fields.find((f) => f.id === "category")!.options[0],
    amount: "88.50",
    memo: "Team Lunch",
  });
  mini.search = "Lunch";
  mini.pin = defaultPin(mini);

  compose(s, meeting, "本地规则");
  const flow = active(s) as Flow;
  flow.invites = [
    {
      id: uid(),
      title: "Design Sync",
      date: flow.date,
      start: "14:00",
      end: "15:00",
      from: "alice@example.com",
      place: "陆家嘴",
    },
  ];
  flow.events = [
    { title: "Morning Standup", date: flow.date, start: "10:00", end: "10:30" },
  ];

  startDiscovery(s, "repos", undefined, false);
  const disc = active(s) as Discover & Task;
  disc.live.query = "ai-agents";
  disc.live.repos = {
    at: "2026-12-20T09:30:00.000Z",
    items: [
      {
        name: "acme/unapp-agent",
        description: "Agent runtime",
        language: "TypeScript",
        stars: 1200,
        forks: 88,
        pushed: "2026-12-19T12:00:00.000Z",
      },
    ],
  };
  disc.live.display = {
    layout: "list",
    filter: "unapp",
    language: "TypeScript",
    sort: "stars",
  };
  disc.pin = { kind: "view", read: readKey(disc) };
  bookmark(s, "Saved Repos");

  // Strip datasets & bindings to simulate a pre-W2 P0/P1/W1 localStorage payload.
  const legacy: Workspace = structuredClone(s);
  for (const t of legacy.tasks) {
    delete t.datasets;
    delete t.bindings;
  }

  // Persist into default workspace key and boot().
  storage.set(workspaceKey, JSON.stringify(legacy));
  const booted = boot();

  const bMini = booted.tasks.find((t): t is Mini & Task => t.kind === "mini")!;
  assert.ok(bMini.datasets?.[MINI_RECORDS_DATASET_ID]);
  assert.equal(bMini.datasets![MINI_RECORDS_DATASET_ID].status, "ready");
  assert.equal(bMini.rows.length, 1);
  assert.equal(bMini.rows[0].values.memo, "Team Lunch");
  assert.equal(bMini.search, "Lunch");
  assert.deepEqual(bMini.pin, { kind: "app" });
  assert.ok((bMini.bindings?.length ?? 0) >= 3);
  // Single canonical array reference in memory.
  assert.equal(bMini.rows, bMini.datasets![MINI_RECORDS_DATASET_ID].data);
  assert.equal(report(bMini, tree(bMini).spec).rows.length, 1);

  const bFlow = booted.tasks.find((t): t is Flow => t.kind === "flow")!;
  assert.equal(readFlowBinding(bFlow, "inbox").status, "ready");
  assert.equal(readFlowBinding(bFlow, "inbox").data?.length, 1);
  assert.equal(readFlowBinding(bFlow, "agenda").status, "ready");
  assert.equal(readFlowBinding(bFlow, "agenda").data?.length, 1);
  assert.equal(readFlowBinding(bFlow, "routes").status, "idle");

  const bDisc = booted.tasks.find((t): t is Discover & Task => t.kind === "discover")!;
  const repoBind = readDiscoverBinding(bDisc, "live", "repos");
  assert.equal(repoBind.status, "ready");
  assert.equal(repoBind.data?.items[0].name, "acme/unapp-agent");
  assert.equal(repoBind.updatedAt, "2026-12-20T09:30:00.000Z");
  assert.equal(bDisc.live.display?.filter, "unapp");
  assert.equal(bDisc.pin?.kind, "view");
  assert.equal(booted.personal.scenes.length, 1);

  // Migration is strictly idempotent.
  const second = migrate(structuredClone(booted));
  assert.deepEqual(second, booted);

  // Non-default PA partition migrates independently with zero cross-contamination.
  const paBKey = "personal-agent.pa.pa-beta.workspace.1";
  const paBLegacy = structuredClone(legacy);
  (paBLegacy.tasks.find((t) => t.kind === "mini") as Mini).rows[0].values.memo =
    "Beta PA Private";
  storage.set(paBKey, JSON.stringify(paBLegacy));
  const paBMigrated = migrateWorkspaceDatasets(
    JSON.parse(storage.get(paBKey)!) as Workspace,
  );
  assert.equal(
    (paBMigrated.tasks.find((t) => t.kind === "mini") as Mini).rows[0].values
      .memo,
    "Beta PA Private",
  );
  assert.equal(bMini.rows[0].values.memo, "Team Lunch");

  // ViewState extractor never contains business rows.
  for (const t of [bMini, bFlow, bDisc]) {
    const vs = extractViewState(t);
    assert.ok(vs);
    assert.doesNotMatch(
      JSON.stringify(vs),
      /Team Lunch|Design Sync|acme\/unapp-agent/,
    );
  }
});

test("Immediate MCP revocation clears dependent datasets & mirrors while isolating healthy blocks, receipts, and other PAs", () => {
  const s = blankWorkspace();
  compose(
    s,
    {
      action: "compose",
      title: "Full Flow",
      steps: ["inbox", "agenda", "routes", "sheet", "save"],
      buffer: 10,
    },
    "本地规则",
  );
  const flow = active(s) as Flow;
  const invite = {
    id: uid(),
    title: "Architecture Review",
    date: flow.date,
    start: "14:00",
    end: "15:00",
    from: "lead@example.com",
    place: "陆家嘴" as const,
  };
  resolveFlowDataset(flow, "inbox", [invite], flowReadKey(flow, "inbox"));
  flow.selected = invite;
  resolveFlowDataset(
    flow,
    "agenda",
    [{ title: "Other", date: flow.date, start: "09:00", end: "10:00" }],
    flowReadKey(flow, "agenda"),
  );
  resolveFlowDataset(
    flow,
    "sheet",
    [
      ["Item", "Owner", "Cost"],
      ["Venue", "Xiao Zhou", "1200"],
    ],
    flowReadKey(flow, "sheet"),
  );
  flow.saved = { invite, origin: flow.origin, route: null, buffer: 10 };

  // Local failure on agenda preserves previous events when readKey matches.
  beginFlowDataset(flow, "agenda", flowReadKey(flow, "agenda"));
  failFlowDataset(flow, "agenda", "Temporary timeout", flowReadKey(flow, "agenda"));
  assert.equal(readFlowBinding(flow, "agenda").status, "error");
  assert.equal(readFlowBinding(flow, "agenda").stale, true);
  assert.equal(readFlowBinding(flow, "agenda").data?.length, 1);

  const events: DataChannelEvent[] = [];
  const off = dataChannel.subscribe((e) => events.push(e));
  const affected = revokeCapabilityInWorkspace(s, "mail", "User revoked mail");
  off();

  assert.equal(affected.length, 1);
  assert.equal(affected[0].datasetId, "mcp:mail:invites");
  assert.ok(events.some((e) => e.type === "capability:revoked" && e.capability === "mail"));

  // Mail dataset & legacy mirror immediately cleared.
  const inboxAfter = readFlowBinding(flow, "inbox");
  assert.equal(inboxAfter.status, "revoked");
  assert.equal(inboxAfter.revoked, true);
  assert.equal(inboxAfter.data, undefined);
  assert.equal(flow.invites, undefined);
  assert.equal(flow.selected, undefined);

  // Unrelated datasets (sheet, agenda) and confirmed receipt remain intact.
  assert.equal(readFlowBinding(flow, "sheet").status, "ready");
  assert.equal(readFlowBinding(flow, "sheet").data?.length, 2);
  assert.equal(readFlowBinding(flow, "agenda").data?.length, 1);
  assert.equal(flow.saved?.invite.title, "Architecture Review");

  // Reloading after saveWorkspace preserves revoked status with zero leaked payload.
  saveWorkspace(s);
  const reloaded = boot();
  const reloadedFlow = reloaded.tasks[0] as Flow;
  assert.equal(readFlowBinding(reloadedFlow, "inbox").status, "revoked");
  assert.equal(readFlowBinding(reloadedFlow, "inbox").data, undefined);
  assert.equal(reloadedFlow.invites, undefined);
});

test("Mini dataset mutations increment revision and templates.2 / semantic.1 remain zero-business-data", async () => {
  const s = blankWorkspace();
  const plan = await route(s, "demo", "Make a travel budget of 4500");
  assert.ok(plan?.intent && plan.intent.action === "design");
  install(s, plan.intent.spec, "本地模板");
  const app = active(s) as Mini;
  const rev0 = readMiniBinding(app, "records").revision;

  saveRow(app, {
    date: "2026-12-20",
    type: app.surface[1].updateComponents.components[0].spec.fields.find((f) => f.id === "type")!.options[0],
    category: app.surface[1].updateComponents.components[0].spec.fields.find((f) => f.id === "category")!.options[0],
    amount: "4321.50",
    memo: "TopSecretFlightBooking999",
  });
  const rev1 = readMiniBinding(app, "records").revision;
  assert.ok(rev1 > rev0);
  assert.equal(readMiniBinding(app, "records").data?.length, 1);

  removeRow(app, app.rows[0].id);
  const rev2 = readMiniBinding(app, "records").revision;
  assert.ok(rev2 > rev1);
  assert.equal(readMiniBinding(app, "records").data?.length, 0);

  // Also test Discover failure retention & cache isolation.
  startDiscovery(s, "repos", undefined, true);
  const d = active(s) as Discover;
  const rk = readKey(d)!;
  resolveDiscoverDataset(
    d,
    "mock",
    "repos",
    {
      at: "2026-12-20T10:00:00.000Z",
      items: [
        {
          name: "secret-org/private-repo",
          description: "SensitiveDesc888",
          language: "Rust",
          stars: 500,
          forks: 12,
          pushed: "2026-12-20T09:00:00.000Z",
        },
      ],
    },
    rk,
  );
  failDiscoverDataset(d, "mock", "repos", "Offline fault", rk);
  assert.equal(readDiscoverBinding(d, "mock", "repos").stale, true);
  assert.equal(
    readDiscoverBinding(d, "mock", "repos").data?.items[0].name,
    "secret-org/private-repo",
  );

  // Persist template/semantic cache and verify ZERO business data leakage.
  await remember(plan, plan.intent, new AbortController().signal);
  const tplRaw = storage.get("personal-agent.templates.2") ?? "";
  const semRaw = storage.get("personal-agent.semantic.1") ?? "";
  for (const raw of [tplRaw, semRaw]) {
    assert.doesNotMatch(
      raw,
      /TopSecretFlightBooking999|4321\.50|secret-org|SensitiveDesc888|datasets/i,
    );
  }
});
