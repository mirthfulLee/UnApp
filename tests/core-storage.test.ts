import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AbstractAgent } from "@ag-ui/client";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/core";
import { Observable } from "rxjs";
import { boot, key as workspaceStorageKey, LocalAgent } from "../src/agent.ts";
import {
  active,
  blankWorkspace,
  createList,
  uid,
  UNAPP_WORKSPACE_SCHEMA_VERSION,
  type Workspace,
} from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";
import { context, preview } from "../src/intents.ts";
import { command } from "../src/protocol.ts";
import {
  createExtensionRegistry,
  parseExtensionList,
  soulExtension,
  multiPaExtension,
} from "../src/extensions/index.ts";
import { createAgentSubscription } from "../src/runtime/agentSubscription.ts";
import {
  WorkspaceDatabase,
  isForbiddenStorageKey,
} from "../bridge/workspaceDb.ts";
import { allowedWorkspace } from "../bridge/http.ts";
import {
  BrowserStorageAdapter,
  ServerStorageAdapter,
  createStorageController,
} from "../src/storage/index.ts";
import { applyChoices, saveChoices, choicesKey, type ChoiceApp } from "../src/uiChoices.ts";
import type { Mini } from "../src/studio.ts";
import { createDataset } from "../src/ui/datasets.ts";
import { makeArchetypeSelection } from "../src/blueprints.ts";
import { bookmark } from "../src/scenes.ts";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
}

async function withMockStorage<T>(fn: (ls: MemoryStorage, ss: MemoryStorage) => T | Promise<T>): Promise<T> {
  const prevL = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const prevS = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const ls = new MemoryStorage();
  const ss = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: ls,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: ss,
    configurable: true,
    writable: true,
  });
  try {
    return await fn(ls, ss);
  } finally {
    if (prevL) Object.defineProperty(globalThis, "localStorage", prevL);
    else delete (globalThis as Record<string, unknown>).localStorage;
    if (prevS) Object.defineProperty(globalThis, "sessionStorage", prevS);
    else delete (globalThis as Record<string, unknown>).sessionStorage;
  }
}

test("Pure Core boots with zero extensions ([]) and runs classic archetypes, edits, and uiChoices without Soul/Multi-PA", async () => {
  await withMockStorage(async () => {
    const emptyRegistry = createExtensionRegistry([]);
    assert.deepEqual(emptyRegistry.ids(), []);
    assert.equal(emptyRegistry.has("soul"), false);
    assert.equal(emptyRegistry.has("multi-pa"), false);
    assert.equal(emptyRegistry.getRoutingAdvisor(), undefined);
    assert.equal(emptyRegistry.projectContext(seed(), "全局"), undefined);

    // Outbound command context omits personal Soul projection in pure Core mode
    const cmd = context(seed(), "codex", "Create a reading tracker", true, emptyRegistry);
    assert.equal(cmd.personal, undefined);
    assert.equal(command.safeParse(cmd).success, true);

    // Core uiChoices global defaults still apply without Soul memory
    saveChoices((c) => {
      c.defaults.layout = "table";
      c.defaults.density = "compact";
    });
    const ws = blankWorkspace();
    const agent = new LocalAgent(ws, emptyRegistry);

    // 1. Feedback utterance is NOT hijacked into Soul when Soul is disabled
    agent.setMessages([
      { role: "user", id: uid(), content: "soul feedback: always use cards" },
    ]);
    await agent.runAgent({ forwardedProps: { newGoal: true, mode: "demo" } });
    const afterFeedback = agent.state as Workspace;
    assert.equal(afterFeedback.personal.demo.evolution.current.length, 0);
    assert.equal(afterFeedback.personal.personal.evolution.current.length, 0);

    // 2. Classic archetype (board) works in pure Core mode and inherits Core uiChoices defaults
    const agent2 = new LocalAgent(blankWorkspace(), emptyRegistry);
    agent2.setMessages([
      { role: "user", id: uid(), content: "Create a GitHub notifications inbox" },
    ]);
    await agent2.runAgent({ forwardedProps: { newGoal: true, mode: "demo" } });
    const afterBoard = agent2.state as Workspace;
    const task = active(afterBoard) as Mini & ChoiceApp;
    assert.equal(task.kind, "mini");
    assert.equal(task.archetype?.id, "inbox");
    assert.equal(task.layout, "table");
    assert.equal(task.density, "compact");

    // 3. Local incremental edit works in pure Core mode
    agent2.setMessages([
      { role: "user", id: uid(), content: "Add field: Reviewer" },
    ]);
    await agent2.runAgent({ forwardedProps: { newGoal: false, mode: "demo" } });
    const afterEdit = agent2.state as Workspace;
    const edited = active(afterEdit) as Mini;
    assert.equal(edited.kind, "mini");
    const spec = edited.surface[1].updateComponents.components[0].spec;
    assert.ok(spec.fields.some((f) => f.label === "Reviewer"));

    // Verify applyChoices works cleanly with undefined memory
    const copy = structuredClone(edited) as ChoiceApp;
    delete copy.layout;
    delete copy.density;
    applyChoices(copy, "Create an issue board", undefined);
    assert.equal(copy.layout, "table");
    assert.equal(copy.density, "compact");
  });
});

test("Soul and Multi-PA extensions register independently with clean slot and hook isolation", () => {
  assert.deepEqual(parseExtensionList("none"), []);
  assert.deepEqual(parseExtensionList(""), []);
  assert.deepEqual(parseExtensionList("soul"), ["soul"]);
  assert.deepEqual(parseExtensionList("soul,multi-pa"), ["soul", "multi-pa"]);
  assert.deepEqual(parseExtensionList("all"), ["soul", "multi-pa", "harness-evolution"]);

  const soulOnly = createExtensionRegistry([soulExtension]);
  assert.equal(soulOnly.has("soul"), true);
  assert.equal(soulOnly.has("multi-pa"), false);
  assert.equal(soulOnly.hasSlot("personalCenter"), true);
  assert.equal(soulOnly.hasSlot("paSwitch"), false);
  assert.ok(soulOnly.projectContext(seed(), "全局"));
  assert.equal(soulOnly.getRoutingAdvisor(), undefined);

  const feedbackState = soulOnly.handleFeedback(
    blankWorkspace(),
    "soul feedback: prefer compact tables",
    "demo",
    true,
  );
  assert.ok(feedbackState !== null);

  const multiOnly = createExtensionRegistry([multiPaExtension]);
  assert.equal(multiOnly.has("multi-pa"), true);
  assert.equal(multiOnly.has("soul"), false);
  assert.equal(multiOnly.hasSlot("paSwitch"), true);
  assert.equal(multiOnly.hasSlot("personalCenter"), false);
  assert.equal(multiOnly.projectContext(seed(), "全局"), undefined);
  const advisor = multiOnly.getRoutingAdvisor();
  assert.ok(advisor);
  assert.equal(advisor.isSoloOnly("just do it solo"), true);
  assert.equal(
    multiOnly.handleFeedback(blankWorkspace(), "soul feedback: compact", "demo", true),
    null,
  );
});

test("Lightweight AG-UI runtime subscription tracks state snapshots, isRunning, abort, and clean unsubscribe", async () => {
  class ControlledAgent extends AbstractAgent {
    private controller?: AbortController;
    override abortRun() {
      this.controller?.abort();
    }
    override clone() {
      return new ControlledAgent({ initialState: structuredClone(this.state) });
    }
    run(input: RunAgentInput): Observable<BaseEvent> {
      return new Observable<BaseEvent>((observer) => {
        const ac = new AbortController();
        this.controller = ac;
        const ids = { threadId: input.threadId, runId: input.runId };
        observer.next({ type: EventType.RUN_STARTED, ...ids });
        const timer = setTimeout(() => {
          if (ac.signal.aborted) {
            observer.next({
              type: EventType.RUN_FINISHED,
              ...ids,
              result: { cancelled: true },
            });
            observer.complete();
            return;
          }
          observer.next({
            type: EventType.STATE_SNAPSHOT,
            snapshot: { count: Number((input.state as { count: number }).count) + 1 },
          });
          observer.next({
            type: EventType.RUN_FINISHED,
            ...ids,
            result: { ok: true },
          });
          observer.complete();
        }, 25);
        ac.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          observer.next({
            type: EventType.RUN_FINISHED,
            ...ids,
            result: { cancelled: true },
          });
          observer.complete();
        });
        return () => clearTimeout(timer);
      });
    }
  }

  const agent = new ControlledAgent({ agentId: "test", initialState: { count: 0 } });
  const snapshots: Array<{ count: number; isRunning: boolean; version: number }> = [];
  const unsubscribe = createAgentSubscription<{ count: number }>(agent, (snap) => {
    snapshots.push({
      count: snap.state.count,
      isRunning: snap.isRunning,
      version: snap.version,
    });
  });

  // 1. Direct setState emits snapshot
  agent.setState({ count: 1 });
  assert.equal(snapshots.at(-1)?.count, 1);
  assert.equal(snapshots.at(-1)?.isRunning, false);

  // 2. runAgent toggles isRunning true -> false and applies STATE_SNAPSHOT
  await agent.runAgent();
  assert.ok(snapshots.some((s) => s.isRunning === true));
  assert.equal(snapshots.at(-1)?.isRunning, false);
  assert.equal(snapshots.at(-1)?.count, 2);

  // 3. abortRun cancels cleanly and resets isRunning to false
  const runningPromise = agent.runAgent();
  await new Promise((r) => setTimeout(r, 5));
  agent.abortRun();
  const abortRes = await runningPromise;
  assert.deepEqual(abortRes.result, { cancelled: true });
  assert.equal(snapshots.at(-1)?.isRunning, false);
  assert.equal(snapshots.at(-1)?.count, 2);

  // 4. Unsubscribe stops further updates
  const countBeforeUnsub = snapshots.length;
  unsubscribe();
  agent.setState({ count: 99 });
  assert.equal(snapshots.length, countBeforeUnsub);
});

test("SQLite WorkspaceDatabase supports partitioned reads/writes, 409 optimistic locking, and cross-PA isolation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "unapp-ws-db-"));
  const dbPath = join(dir, "workspace.sqlite");
  const db = new WorkspaceDatabase(dbPath);
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  // Initial status & empty read
  const st0 = db.status("scope-a");
  assert.equal(st0.ok, true);
  assert.equal(st0.driver, "node:sqlite");
  assert.equal(st0.enabled, false);
  assert.equal(st0.rowCount, 0);

  const r0 = db.readState({ scopeId: "scope-a", paId: "default" });
  assert.equal(r0.exists, false);
  assert.equal(r0.version, 0);

  // First write succeeds with expectedVersion: 0 -> version 1
  const wsA = blankWorkspace();
  wsA.goal = "PA Default Goal";
  const w1 = db.writeState({
    scopeId: "scope-a",
    paId: "default",
    workspace: wsA,
    uiChoices: { defaults: { layout: "table", density: "compact" }, paused: false, samples: [] },
    expectedVersion: 0,
  });
  assert.equal(w1.ok, true);
  if (w1.ok) assert.equal(w1.version, 1);

  // Second write succeeds with expectedVersion: 1 -> version 2
  wsA.goal = "PA Default Goal v2";
  const w2 = db.writeState({
    scopeId: "scope-a",
    paId: "default",
    workspace: wsA,
    expectedVersion: 1,
  });
  assert.equal(w2.ok, true);
  if (w2.ok) assert.equal(w2.version, 2);

  // Stale expectedVersion: 1 triggers conflict (409) without overwriting version 2
  wsA.goal = "STALE OVERWRITE ATTEMPT";
  const conflict = db.writeState({
    scopeId: "scope-a",
    paId: "default",
    workspace: wsA,
    expectedVersion: 1,
  });
  assert.equal(conflict.ok, false);
  if (!conflict.ok) {
    assert.equal(conflict.conflict, true);
    assert.equal(conflict.currentVersion, 2);
    assert.equal((conflict.state.workspace as { goal: string }).goal, "PA Default Goal v2");
  }

  // Cross-PA isolation: PA "pa-beta" has completely separate partition & version counter
  const wsB = blankWorkspace();
  wsB.goal = "PA Beta Goal";
  const wBeta = db.writeState({
    scopeId: "scope-a",
    paId: "pa-beta",
    workspace: wsB,
    uiChoices: { defaults: { layout: "cards", density: "comfortable" }, paused: false, samples: [] },
    expectedVersion: 0,
  });
  assert.equal(wBeta.ok, true);
  if (wBeta.ok) assert.equal(wBeta.version, 1);

  const readDefault = db.readState({ scopeId: "scope-a", paId: "default" });
  const readBeta = db.readState({ scopeId: "scope-a", paId: "pa-beta" });
  assert.equal((readDefault.workspace as { goal: string }).goal, "PA Default Goal v2");
  assert.equal((readBeta.workspace as { goal: string }).goal, "PA Beta Goal");
  assert.equal(
    (readDefault.uiChoices as { defaults: { layout: string } }).defaults.layout,
    "table",
  );
  assert.equal(
    (readBeta.uiChoices as { defaults: { layout: string } }).defaults.layout,
    "cards",
  );
});

test("SQLite writeState enforces security redlines against tokens, grants, and session queues", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "unapp-security-db-"));
  const dbPath = join(dir, "workspace.sqlite");
  const db = new WorkspaceDatabase(dbPath);
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  for (const forbidden of [
    "personal-agent.outbox.1",
    "personal-agent.preparing.1",
    "personal-agent.templates.2",
    "personal-agent.semantic.1",
    "personal-agent.google.oauth.token",
    "google.cookie",
    "mcp.grants.1",
    "preview.one-time.token",
  ]) {
    assert.equal(isForbiddenStorageKey(forbidden), true, `Expected forbidden: ${forbidden}`);
  }
  assert.equal(isForbiddenStorageKey("personal-agent.workspace.1"), false);
  assert.equal(isForbiddenStorageKey("personal-agent.ui-choices.1"), false);

  const ws = preview(
    blankWorkspace(),
    { action: "archetype", archetype: makeArchetypeSelection({ id: "budget" }) },
    true,
    "本地演示",
  ).next;
  active(ws).pin = { kind: "app" };
  bookmark(ws, "Pinned Scene");
  ws.personal.scenes[0]!.pinned = true;

  const poisonedWs = {
    ...ws,
    oauthToken: "SECRET-OAUTH-TOKEN-123",
    googleToken: "SECRET-GOOGLE-TOKEN-456",
    mcpGrants: ["mail", "calendar"],
    previewToken: "ONE-TIME-PREVIEW-789",
    outbox: [{ text: "transient queued item" }],
    preparing: [{ text: "transient draft item" }],
  };
  const choices = {
    defaults: { layout: "table", density: "compact" },
    paused: false,
    samples: [],
  };

  const w = db.writeState({
    scopeId: "sec-scope",
    paId: "default",
    workspace: poisonedWs,
    uiChoices: choices,
    activate: true,
  });
  assert.equal(w.ok, true);
  assert.equal(db.isEnabled("sec-scope"), true);

  const rawDump = JSON.stringify(db.rawDumpAll());
  assert.match(rawDump, /Pinned Scene/);
  assert.match(rawDump, /compact/);
  for (const secret of [
    "SECRET-OAUTH-TOKEN-123",
    "SECRET-GOOGLE-TOKEN-456",
    "ONE-TIME-PREVIEW-789",
    "transient queued item",
    "transient draft item",
  ]) {
    assert.doesNotMatch(rawDump, new RegExp(secret), `Forbidden secret leaked into SQLite: ${secret}`);
  }
});

test("Stage 11A: Server-authoritative SQLite hydration, dirty-check auto-save deduplication, and clean v2 schema reset", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "unapp-stage11a-db-"));
  const dbPath = join(dir, "workspace.sqlite");
  const db = new WorkspaceDatabase(dbPath);
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  let putCount = 0;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "http://127.0.0.1:4217");
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/workspace/status" && method === "GET") {
      return new Response(
        JSON.stringify(db.status(url.searchParams.get("scope") ?? undefined)),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.pathname === "/api/workspace/state" && method === "GET") {
      const st = db.readState({
        scopeId: url.searchParams.get("scope") ?? undefined,
        paId: url.searchParams.get("paId") ?? undefined,
        workspaceKey: url.searchParams.get("workspaceKey") ?? undefined,
      });
      return new Response(JSON.stringify({ ok: true, ...st }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.pathname === "/api/workspace/state" && method === "PUT") {
      putCount += 1;
      const body = JSON.parse(String(init?.body ?? "{}"));
      const res = db.writeState(body);
      if (!res.ok) {
        return new Response(
          JSON.stringify({
            error: "conflict",
            currentVersion: res.currentVersion,
            updatedAt: res.updatedAt,
            state: res.state,
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(res), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("Not Found", { status: 404 });
  };

  // (a) Server has populated v2 workspace; fresh browser context with empty OR stale localStorage
  //     MUST hydrate from SQLite instead of overwriting server data!
  const serverWs = blankWorkspace();
  createList(serverWs, "Server Authoritative PApp", ["Item A", "Item B"]);
  const seedWrite = db.writeState({
    scopeId: "sync-scope",
    paId: "default",
    workspace: serverWs,
    activate: true,
  });
  assert.equal(seedWrite.ok, true);

  await withMockStorage(async (ls) => {
    // Even if localStorage holds some unhydrated local tasks, server SQLite wins on fresh init
    const staleLocal = blankWorkspace();
    createList(staleLocal, "Unhydrated Local Draft", ["Do not overwrite server"]);
    ls.setItem(workspaceStorageKey, JSON.stringify(staleLocal));

    putCount = 0;
    const ctrl = createStorageController({
      scopeId: "sync-scope",
      paId: "default",
      fetchImpl: mockFetch,
    });
    const hydrated = await ctrl.init();
    assert.ok(hydrated, "Fresh client must hydrate from existing server SQLite row");
    assert.equal(hydrated.source, "server");
    assert.equal(hydrated.workspace?.tasks.length, 1);
    assert.equal(hydrated.workspace?.tasks[0]?.title, "Server Authoritative PApp");
    assert.equal(putCount, 0, "Hydrating an existing server row must NOT issue any PUT");
    const serverTasks = db.readState({ scopeId: "sync-scope", paId: "default" })
      .workspace?.tasks as Array<{ title: string }> | undefined;
    assert.equal(serverTasks?.[0]?.title, "Server Authoritative PApp");

    // (b) Dirty-check auto-save deduplication: saving identical cloned workspace triggers 0 PUTs!
    const cloneIdentical = structuredClone(hydrated.workspace!);
    const dupRes = await ctrl.persistWorkspace(cloneIdentical);
    assert.equal(dupRes?.ok, true);
    assert.equal(putCount, 0, "Identical workspace content must skip redundant PUT");
    assert.equal(ctrl.snapshot.version, 1);

    // Mutating content triggers exactly 1 PUT and bumps version to 2
    const mutated = structuredClone(hydrated.workspace!);
    createList(mutated, "Second Real PApp", ["New Item"]);
    const saveRes = await ctrl.persistWorkspace(mutated);
    assert.equal(saveRes?.ok, true);
    assert.equal(putCount, 1);
    assert.equal(ctrl.snapshot.version, 2);

    // Saving the same mutated state again triggers 0 additional PUTs
    const dupRes2 = await ctrl.persistWorkspace(structuredClone(mutated));
    assert.equal(dupRes2?.ok, true);
    assert.equal(putCount, 1);
  });

  // (c) Incompatible pre-v2 legacy SQLite row & pre-v2 localStorage reset cleanly to empty v2 workspace
  const legacyPreV2 = {
    personal: blankWorkspace().personal,
    active: "old-1",
    tasks: [
      {
        id: "old-1",
        kind: "list",
        title: "项目评审会",
        items: [],
        filter: "全部",
        entry: "",
        input: "",
        note: "",
      },
    ],
    events: [],
    goal: "",
    question: "",
  };
  db.writeState({
    scopeId: "legacy-scope",
    paId: "default",
    workspace: legacyPreV2,
    activate: true,
  });

  // Direct readState flags legacyReset and returns clean empty v2 workspace
  const legacyRead = db.readState({ scopeId: "legacy-scope", paId: "default" });
  assert.equal(legacyRead.legacyReset, true);
  assert.equal(
    (legacyRead.workspace as Workspace).schemaVersion,
    UNAPP_WORKSPACE_SCHEMA_VERSION,
  );
  assert.deepEqual((legacyRead.workspace as Workspace).tasks, []);

  // StorageController.init persists the clean v2 reset once and returns clean empty v2 workspace
  await withMockStorage(async (ls) => {
    ls.setItem(workspaceStorageKey, JSON.stringify(legacyPreV2));
    const booted = boot();
    assert.equal(booted.schemaVersion, UNAPP_WORKSPACE_SCHEMA_VERSION);
    assert.deepEqual(booted.tasks, []);
    assert.equal(booted.active, "");

    putCount = 0;
    const ctrlLegacy = createStorageController({
      scopeId: "legacy-scope",
      paId: "default",
      fetchImpl: mockFetch,
    });
    const env = await ctrlLegacy.init();
    assert.ok(env);
    assert.equal(env.legacyReset, true);
    assert.equal(env.workspace?.schemaVersion, UNAPP_WORKSPACE_SCHEMA_VERSION);
    assert.deepEqual(env.workspace?.tasks, []);
    assert.equal(putCount, 1, "Legacy SQLite row should be cleanly overwritten once with v2");

    // Subsequent read is clean v2 with no legacyReset flag
    const cleanAfter = db.readState({ scopeId: "legacy-scope", paId: "default" });
    assert.equal(cleanAfter.legacyReset, undefined);
    assert.equal(
      (cleanAfter.workspace as Workspace).schemaVersion,
      UNAPP_WORKSPACE_SCHEMA_VERSION,
    );
    assert.deepEqual((cleanAfter.workspace as Workspace).tasks, []);
  });
});

test("ServerStorageAdapter handles DatasetPersistencePort, 409 conflict, and graceful 404/offline fallback", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "unapp-adapter-db-"));
  const dbPath = join(dir, "workspace.sqlite");
  const db = new WorkspaceDatabase(dbPath);
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  await withMockStorage(async () => {
    // 1. Mock fetch backed by real WorkspaceDatabase
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input), "http://127.0.0.1:4217");
      const method = init?.method ?? "GET";
      if (url.pathname === "/api/workspace/status" && method === "GET") {
        return new Response(JSON.stringify(db.status(url.searchParams.get("scope") ?? undefined)), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.pathname === "/api/workspace/state" && method === "GET") {
        const st = db.readState({
          scopeId: url.searchParams.get("scope") ?? undefined,
          paId: url.searchParams.get("paId") ?? undefined,
          workspaceKey: url.searchParams.get("workspaceKey") ?? undefined,
        });
        return new Response(JSON.stringify({ ok: true, ...st }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.pathname === "/api/workspace/state" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const res = db.writeState(body);
        if (!res.ok) {
          return new Response(
            JSON.stringify({
              error: "conflict",
              currentVersion: res.currentVersion,
              updatedAt: res.updatedAt,
              state: res.state,
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify(res), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const adapter = new ServerStorageAdapter({
      scopeId: "adapter-test",
      paId: "default",
      fetchImpl: mockFetch,
    });
    const ws = blankWorkspace();
    ws.tasks.push({
      id: "task-ds-1",
      kind: "list",
      title: "Dataset Task",
      items: [],
      filter: "全部",
      entry: "",
      input: "",
      note: "",
    });
    const save1 = await adapter.saveWorkspace(ws);
    assert.equal(save1.ok, true);
    if (save1.ok) assert.equal(save1.version, 1);

    // DatasetPersistencePort save, load, and revokeCapability
    const mailDs = createDataset({
      datasetId: "mcp:mail:invites",
      source: "mcp:mail:invites",
      schema: { kind: "invites" },
      status: "ready",
      data: [{ id: "inv-1", title: "Review" }],
      requiredCapability: "mail",
    });
    await adapter.saveDatasets("task-ds-1", { "mcp:mail:invites": mailDs });
    const loadedDs = await adapter.loadDatasets("task-ds-1");
    assert.equal(loadedDs?.["mcp:mail:invites"]?.status, "ready");

    await adapter.revokeCapability("mail");
    const revokedDs = await adapter.loadDatasets("task-ds-1");
    assert.equal(revokedDs?.["mcp:mail:invites"]?.status, "revoked");
    assert.equal(revokedDs?.["mcp:mail:invites"]?.data, undefined);

    // Optimistic conflict via stale expectedVersion
    const staleRes = await adapter.saveWorkspace(ws, { expectedVersion: 1 });
    assert.equal(staleRes.ok, false);
    if (!staleRes.ok && staleRes.conflict) {
      assert.ok(staleRes.currentVersion >= 3);
    }

    // Graceful fallback when /api/workspace returns 404
    const fallbackBrowser = new BrowserStorageAdapter({ scopeId: "fb", paId: "default" });
    const offlineAdapter = new ServerStorageAdapter({
      scopeId: "fb",
      paId: "default",
      fallback: fallbackBrowser,
      fetchImpl: async () => new Response("Not Found", { status: 404 }),
    });
    const fbSave = await offlineAdapter.saveWorkspace(ws);
    assert.equal(fbSave.ok, true);
    if (fbSave.ok) assert.equal(fbSave.source, "browser");
    assert.equal(offlineAdapter.isFallbackActive, true);
    const fbLoad = await offlineAdapter.loadWorkspace();
    assert.equal(fbLoad.source, "browser");
    assert.equal(fbLoad.workspace?.tasks[0]?.id, "task-ds-1");
  });
});

test("Workspace HTTP policy allows loopback health/state/write and blocks cross-origin or malformed requests", () => {
  const baseHeaders = {
    host: "127.0.0.1:4217",
    origin: "http://127.0.0.1:4217",
    "sec-fetch-site": "same-origin",
    "x-personal-agent": "1",
    "content-type": "application/json",
    "content-length": "32",
  };
  assert.equal(
    allowedWorkspace({
      url: "/api/workspace/status",
      method: "GET",
      headers: { host: "127.0.0.1:4217" },
    }),
    true,
  );
  assert.equal(
    allowedWorkspace({
      url: "/api/workspace/state?scope=default&paId=default",
      method: "GET",
      headers: {
        host: "127.0.0.1:4217",
        "sec-fetch-site": "same-origin",
        "x-personal-agent": "1",
      },
    }),
    true,
  );
  assert.equal(
    allowedWorkspace({
      url: "/api/workspace/state",
      method: "PUT",
      headers: baseHeaders,
    }),
    true,
  );
  assert.equal(
    allowedWorkspace({
      url: "/api/workspace/mode",
      method: "POST",
      headers: baseHeaders,
    }),
    true,
  );
  // Reject cross-origin, wrong host, chunked transfer, missing header
  assert.equal(
    allowedWorkspace({
      url: "/api/workspace/state",
      method: "PUT",
      headers: { ...baseHeaders, origin: "https://evil.example" },
    }),
    false,
  );
  assert.equal(
    allowedWorkspace({
      url: "/api/workspace/state",
      method: "PUT",
      headers: { ...baseHeaders, host: "localhost:4217" },
    }),
    false,
  );
  assert.equal(
    allowedWorkspace({
      url: "/api/workspace/state",
      method: "PUT",
      headers: { ...baseHeaders, "transfer-encoding": "chunked" },
    }),
    false,
  );
  assert.equal(
    allowedWorkspace({
      url: "/api/workspace/state",
      method: "GET",
      headers: { host: "127.0.0.1:4217" },
    }),
    false,
  );
});
