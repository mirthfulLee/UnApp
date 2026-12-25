import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGENT_CATALOG,
  activeAgentId,
  allProviderStatuses,
  resolveAgentProvider,
  resolveEnabledAgentIds,
  resolveRequestAgentId,
  type UnifiedAgentStatus,
} from "../bridge/providers/index.ts";
import {
  RuntimeConfigError,
  migrateRuntimeConfig,
  readRuntimeConfig,
  updateRuntimeSettings,
} from "../bridge/runtimeConfig.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";
import {
  agentDisplayName,
  agentStatusLabel,
  agentSubtitle,
  resolveWindowAgentState,
} from "../src/agentCatalogUi.ts";
import { blankWorkspace, createList, openTask, type Workspace } from "../src/model.ts";
import { command, statuses, streamCommand } from "../src/protocol.ts";
import { commitRun, type Job } from "../src/queue.ts";
import { migrate } from "../src/scenes.ts";
import { openHome } from "../src/workspace.ts";

function makeIsolatedEnv(extra: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "unapp-win-agent-test-"));
  const cfgPath = join(dir, "runtime.json");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_RUNTIME_CONFIG: cfgPath,
    UNAPP_VAULT_DISABLE: "1",
    ...extra,
  };
  delete env.UNAPP_ENABLE_TEST_DEMO;
  delete env.UNAPP_AGENT;
  delete env.UNAPP_PROVIDER;
  if (extra.UNAPP_ENABLE_TEST_DEMO !== undefined) {
    env.UNAPP_ENABLE_TEST_DEMO = extra.UNAPP_ENABLE_TEST_DEMO;
  }
  return { dir, cfgPath, env };
}

function makeMockCatalog(readyIds: string[]): UnifiedAgentStatus[] {
  const readySet = new Set(readyIds);
  return AGENT_CATALOG.filter((e) => e.category !== "demo").map((e) => ({
    id: e.id,
    name: e.name,
    vendor: e.vendor,
    category: e.category,
    kind: e.kind,
    available: readySet.has(e.id),
    detectedTransport: readySet.has(e.id) ? e.transports[0] : null,
    transports: [...e.transports],
    capabilities: { ...e.capabilities },
    detail: readySet.has(e.id)
      ? `${e.name} 1.6.4 (read-only isolation) · app-server · ACP`
      : `${e.name} not installed`,
    installHint: e.installHint,
  }));
}

test("runtimeConfig enabledAgentIds + defaultAgentId: zero-config auto-discovery, lossless legacy migration, and validation", async () => {
  const { dir, cfgPath, env } = makeIsolatedEnv();
  try {
    const mockAgents = makeMockCatalog(["antigravity", "codex", "claude"]);

    // 1. Fresh install (no runtime.json): auto-enables all ready real backends
    const statusFresh = await allProviderStatuses(AbortSignal.timeout(8000), env, {
      probeAgents: () => Promise.resolve(mockAgents),
    });
    assert.deepEqual(statusFresh.enabledAgentIds, [
      "antigravity",
      "codex",
      "claude",
    ]);
    assert.equal(statusFresh.defaultAgentId, "codex");
    assert.equal(statusFresh.activeAgentId, "codex");
    assert.equal(statuses.safeParse(statusFresh).success, true);

    // 2. Legacy single-activeAgentId runtime.json migrates losslessly & includes legacy selected agent
    writeFileSync(
      cfgPath,
      JSON.stringify({
        activeAgentId: "cursor",
        activeProvider: "acp",
        acp: { agentId: "cursor" },
      }),
      { mode: 0o600 },
    );
    const migrated = migrateRuntimeConfig(readRuntimeConfig(env));
    assert.equal(migrated.defaultAgentId, "cursor");
    assert.equal(migrated.activeAgentId, "cursor");
    const migratedPool = resolveEnabledAgentIds(mockAgents, migrated, env);
    assert.deepEqual(migratedPool, ["antigravity", "codex", "claude", "cursor"]);

    // 3. Updating enabledAgentIds aligns defaultAgentId when previous default is removed
    updateRuntimeSettings(
      { enabledAgentIds: ["antigravity", "claude", "antigravity"] },
      env,
    );
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
    const afterPool = readRuntimeConfig(env);
    assert.deepEqual(afterPool.enabledAgentIds, ["antigravity", "claude"]);
    assert.equal(afterPool.defaultAgentId, "antigravity");
    assert.equal(afterPool.activeAgentId, "antigravity");
    assert.equal(activeAgentId(env), "antigravity");

    // 4. Setting defaultAgentId to an agent outside enabledAgentIds automatically includes it
    updateRuntimeSettings({ defaultAgentId: "codex" }, env);
    const afterDefault = readRuntimeConfig(env);
    assert.equal(afterDefault.defaultAgentId, "codex");
    assert.equal(afterDefault.activeAgentId, "codex");
    assert.deepEqual(afterDefault.enabledAgentIds, [
      "antigravity",
      "claude",
      "codex",
    ]);

    // 5. Rejects unknown agent IDs and rejects demo-stream in product mode
    assert.throws(
      () => updateRuntimeSettings({ enabledAgentIds: ["not-a-real-agent"] }, env),
      (err: unknown) => err instanceof RuntimeConfigError,
    );
    assert.throws(
      () => updateRuntimeSettings({ enabledAgentIds: ["codex", "demo-stream"] }, env),
      (err: unknown) => err instanceof RuntimeConfigError,
    );
    assert.throws(
      () => updateRuntimeSettings({ defaultAgentId: "demo-stream" }, env),
      (err: unknown) => err instanceof RuntimeConfigError,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Per-window agentId routing resolves independent providers and falls back gracefully when disabled or unconfigured", () => {
  const { dir, env } = makeIsolatedEnv();
  try {
    updateRuntimeSettings(
      {
        enabledAgentIds: ["codex", "antigravity", "claude"],
        defaultAgentId: "codex",
      },
      env,
    );

    // Three windows route independently to three different providers
    assert.equal(resolveRequestAgentId("codex", env), "codex");
    assert.equal(resolveRequestAgentId("antigravity", env), "antigravity");
    assert.equal(resolveRequestAgentId("claude", env), "claude");
    assert.equal(resolveAgentProvider("codex", env).id, "codex");
    assert.equal(resolveAgentProvider("antigravity", env).id, "antigravity");
    assert.equal(resolveAgentProvider("claude", env).id, "acp");

    // Disabled candidate smoothly falls back to defaultAgentId ("codex")
    assert.equal(resolveRequestAgentId("cursor", env), "codex");

    // Unconfigured remote endpoint smoothly falls back to defaultAgentId
    updateRuntimeSettings(
      { enabledAgentIds: ["codex", "openai-compatible", "ag-ui"] },
      env,
    );
    assert.equal(resolveRequestAgentId("openai-compatible", env), "codex");
    assert.equal(resolveRequestAgentId("ag-ui", env), "codex");

    // demo-stream is blocked in product mode
    assert.equal(resolveRequestAgentId("demo-stream", env), null);

    // Protocol command & streamCommand accept per-window agentId
    const basePayload = {
      lang: "en",
      provider: "codex",
      agentId: "claude",
      text: "Create a reading tracker",
      today: "2026-12-25",
      activePlan: null,
      activeList: null,
      plans: [],
      lists: [],
    };
    assert.equal(command.safeParse(basePayload).success, true);
    assert.equal(streamCommand.safeParse(basePayload).success, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Workspace multi-window agentId persistence, SQLite roundtrip, legacy snapshot compatibility, and UI fallback", () => {
  const dir = mkdtempSync(join(tmpdir(), "unapp-ws-agent-"));
  const dbPath = join(dir, "workspace.sqlite");
  try {
    const db = new WorkspaceDatabase(dbPath);

    // 1. Legacy snapshot with zero agentId fields migrates & restores cleanly
    const legacy = blankWorkspace();
    const oldList = createList(legacy, "Legacy Checklist", ["Item 1"]);
    delete oldList.agentId;
    const migrated = migrate(structuredClone(legacy));
    assert.equal(migrated.tasks[0].agentId, undefined);

    // 2. Two independent windows store separate agentIds and survive commitRun + SQLite persistence
    const ws = blankWorkspace();
    const winA = createList(ws, "Window A", ["Task A"]);
    winA.agentId = "antigravity";
    const winB = createList(ws, "Window B", ["Task B"]);
    winB.agentId = "claude";
    ws.draftAgentId = "codex";

    // Simulate editing winB while winA retains its own agentId during commitRun
    const base = structuredClone(ws);
    const result = structuredClone(ws);
    result.tasks.find((t) => t.id === winB.id)!.note = "Updated";
    const job: Job = {
      id: "00000000-0000-4000-8000-000000000001",
      source: winB.id,
      text: "Update",
      mode: "codex",
      agentId: "claude",
    };
    const merged = commitRun(ws, base, result, job);
    assert.equal(
      merged.tasks.find((t) => t.id === winA.id)?.agentId,
      "antigravity",
    );
    assert.equal(
      merged.tasks.find((t) => t.id === winB.id)?.agentId,
      "claude",
    );

    // Save to SQLite and read back
    const writeRes = db.writeState({
      scopeId: "test-scope",
      paId: "default",
      workspace: merged,
    });
    assert.equal(writeRes.ok, true);
    const readRes = db.readState({ scopeId: "test-scope", paId: "default" });
    const restored = migrate(readRes.workspace as unknown as Workspace);
    assert.equal(
      restored.tasks.find((t) => t.id === winA.id)?.agentId,
      "antigravity",
    );
    assert.equal(
      restored.tasks.find((t) => t.id === winB.id)?.agentId,
      "claude",
    );

    // Opening a fresh new window clears draftAgentId so it inherits defaultAgentId
    openTask(restored, winA.id);
    openHome(restored);
    assert.equal(restored.active, "");
    assert.equal(restored.draftAgentId, undefined);

    // 3. Frontend resolveWindowAgentState handles valid binding, legacy undefined, and disabled fallback
    const mockCatalog = makeMockCatalog(["antigravity", "codex", "claude"]);
    const pool = {
      agents: mockCatalog,
      enabledAgentIds: ["antigravity", "codex", "claude"],
      defaultAgentId: "codex",
    };
    assert.equal(
      resolveWindowAgentState("antigravity", pool).effectiveAgentId,
      "antigravity",
    );
    assert.equal(
      resolveWindowAgentState(undefined, pool).effectiveAgentId,
      "codex",
    );
    // Disabled agent ("cursor") or removed candidate falls back smoothly to defaultAgentId
    const removedState = resolveWindowAgentState("claude", {
      ...pool,
      enabledAgentIds: ["codex", "antigravity"],
    });
    assert.equal(removedState.effectiveAgentId, "codex");
    assert.equal(removedState.fellBack, true);

    // 4. R2 purity check on frontend Agent display helpers
    const forbidden =
      /read-only isolation|read-only stream|\bACP\b|app-server|App Server|Native CLI|claude-cli|HTTP SSE|JSON Schema|Streaming/i;
    for (const agent of mockCatalog) {
      const rendered = [
        agentDisplayName(agent),
        agentStatusLabel(agent),
        agentSubtitle(agent),
      ].join(" | ");
      assert.doesNotMatch(
        rendered,
        forbidden,
        `Agent UI text leaked technical jargon for ${agent.id}: ${rendered}`,
      );
    }

    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
