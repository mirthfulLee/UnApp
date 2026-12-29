import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { active, blankWorkspace, createList, openTask, type Task } from "../src/model.ts";
import {
  clearUnpinnedRecentTasks,
  deleteTasks,
  listUnpinnedRecentTasks,
  restoreDeletedTasks,
} from "../src/workspace.ts";
import { getTaskSnapshots, saveTaskSnapshot } from "../src/checkpoints.ts";
import {
  createStorageController,
  hasMeaningfulWorkspaceData,
  shouldPersistWorkspaceToServer,
} from "../src/storage/index.ts";
import { generateShareSnapshotHtml } from "../src/shareSnapshot.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";

test("deleteTasks removes active PApp, switches cleanly to adjacent PApp, and restores losslessly on Undo", () => {
  const ws = blankWorkspace();
  const a = createList(ws, "Trip A", ["Passport"]) as Task;
  const b = createList(ws, "Trip B", ["Tickets"]) as Task;
  const c = createList(ws, "Trip C", ["Hotel"]) as Task;
  a.position = 1;
  b.position = 2;
  c.position = 3;
  saveTaskSnapshot(b, "Before flight", { now: 1000 });
  openTask(ws, b.id);

  // Delete middle active PApp B
  const batch = deleteTasks(ws, [b.id], 2000);
  assert.ok(batch);
  assert.equal(batch.entries.length, 1);
  assert.equal(batch.label, "Trip B");
  assert.equal(ws.tasks.length, 2);
  assert.equal(ws.tasks.some((t) => t.id === b.id), false);
  // Adjacent remaining PApp C (next in visual order) becomes active
  assert.equal(ws.active, c.id);

  // Undo restores B with its bookmark, position, and active state
  restoreDeletedTasks(ws, batch);
  assert.equal(ws.tasks.length, 3);
  const restoredB = ws.tasks.find((t) => t.id === b.id);
  assert.ok(restoredB);
  assert.equal(restoredB.position, 2);
  assert.equal(getTaskSnapshots(restoredB).length, 1);
  assert.equal(getTaskSnapshots(restoredB)[0].snapshotName, "Before flight");
  assert.equal(ws.active, b.id);
});

test("deleteTasks on the very last PApp returns cleanly to empty welcome state", () => {
  const ws = blankWorkspace();
  const solo = createList(ws, "Only PApp", ["Item 1"]);
  assert.equal(ws.active, solo.id);

  const batch = deleteTasks(ws, [solo.id]);
  assert.ok(batch);
  assert.equal(ws.tasks.length, 0);
  assert.equal(ws.active, "");
  assert.equal(active(ws), undefined);
  assert.equal(hasMeaningfulWorkspaceData(ws), false);

  // Restoring via Undo brings it right back
  restoreDeletedTasks(ws, batch);
  assert.equal(ws.tasks.length, 1);
  assert.equal(ws.active, solo.id);
});

test("clearUnpinnedRecentTasks removes ONLY unpinned Recent PApps while preserving Pinned & archived PApps", () => {
  const ws = blankWorkspace();
  const pinnedApp = createList(ws, "Pinned Daily", ["Keep me"]) as Task;
  pinnedApp.pin = { kind: "app" };
  const recent1 = createList(ws, "Failed Attempt 1", ["Draft"]) as Task;
  const recent2 = createList(ws, "Failed Attempt 2", ["Draft"]) as Task;
  const archivedApp = createList(ws, "Archived Note", ["Old"]) as Task;
  archivedApp.archived = 12345;
  openTask(ws, recent2.id);

  const targets = listUnpinnedRecentTasks(ws);
  assert.deepEqual(
    targets.map((t) => t.id).sort(),
    [recent1.id, recent2.id].sort(),
  );

  const batch = clearUnpinnedRecentTasks(ws);
  assert.ok(batch);
  assert.equal(batch.entries.length, 2);

  // Pinned and archived survive 100% untouched
  assert.equal(ws.tasks.some((t) => t.id === pinnedApp.id), true);
  assert.equal(ws.tasks.some((t) => t.id === archivedApp.id), true);
  assert.equal(ws.tasks.some((t) => t.id === recent1.id), false);
  assert.equal(ws.tasks.some((t) => t.id === recent2.id), false);
  assert.equal(ws.active, pinnedApp.id);

  // Undo restores both cleared Recent PApps and restores previousActive
  restoreDeletedTasks(ws, batch);
  assert.equal(ws.tasks.length, 4);
  assert.equal(ws.active, recent2.id);
});

test("shouldPersistWorkspaceToServer blocks empty startup saves before hydration, but allows empty saves after deleting last PApp", () => {
  const emptyWs = blankWorkspace();
  const nonEmptyWs = blankWorkspace();
  createList(nonEmptyWs, "Active PApp", ["One"]);

  // Before hydration completes: NEVER overwrite server DB with empty initial state
  assert.equal(
    shouldPersistWorkspaceToServer(emptyWs, {
      hydrated: false,
      userMutated: false,
    }),
    false,
  );
  assert.equal(
    shouldPersistWorkspaceToServer(emptyWs, {
      hydrated: false,
      userMutated: true,
      forceEmpty: true,
    }),
    false,
  );

  // After hydration completes without user mutation: empty initial workspace does not need to overwrite
  assert.equal(
    shouldPersistWorkspaceToServer(emptyWs, {
      hydrated: true,
      userMutated: false,
    }),
    false,
  );
  assert.equal(
    shouldPersistWorkspaceToServer(nonEmptyWs, {
      hydrated: true,
      userMutated: false,
    }),
    true,
  );

  // After hydration completes AND user intentionally deleted the very last PApp: MUST persist empty state!
  assert.equal(
    shouldPersistWorkspaceToServer(emptyWs, {
      hydrated: true,
      userMutated: true,
    }),
    true,
  );
  assert.equal(
    shouldPersistWorkspaceToServer(emptyWs, {
      hydrated: true,
      userMutated: false,
      forceEmpty: true,
    }),
    true,
  );
});

test("Deleting the last PApp persists empty state to SQLite and never resurrects on fresh hydration", async () => {
  const db = new WorkspaceDatabase(":memory:");
  try {
    const scopeId = "test-last-delete";
    const paId = "default";

    // In-memory loopback fetch adapter backed directly by WorkspaceDatabase
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input), "http://127.0.0.1:4299");
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname === "/api/workspace/status" && method === "GET") {
        return new Response(
          JSON.stringify(db.status(url.searchParams.get("scope") ?? scopeId)),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.pathname === "/api/workspace/state" && method === "GET") {
        return new Response(
          JSON.stringify({
            ok: true,
            ...db.readState({
              scopeId: url.searchParams.get("scope") ?? scopeId,
              paId: url.searchParams.get("paId") ?? paId,
              workspaceKey: url.searchParams.get("workspaceKey") ?? undefined,
            }),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.pathname === "/api/workspace/state" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const w = db.writeState({
          scopeId: body.scopeId ?? scopeId,
          paId: body.paId ?? paId,
          workspaceKey: body.workspaceKey,
          workspace: body.workspace,
          uiChoices: body.uiChoices,
          datasets: body.datasets,
          harness: body.harness,
          expectedVersion: body.expectedVersion,
          activate: body.activate === true,
        });
        return new Response(JSON.stringify(w), {
          status: w.ok ? 200 : 409,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    // 1. Seed 1 PApp in SQLite
    const ws = blankWorkspace();
    const solo = createList(ws, "Last PApp", ["Clean up"]);
    const ctrl1 = createStorageController({
      scopeId,
      paId,
      preference: "sqlite",
      fetchImpl: mockFetch,
    });
    await ctrl1.init();
    const save1 = await ctrl1.persistWorkspace(ws);
    assert.ok(save1?.ok);
    const savedTasks1 = db.readState({ scopeId, paId }).workspace?.tasks as unknown[] | undefined;
    assert.equal(savedTasks1?.length, 1);

    // 2. Delete that very last PApp and persist empty workspace
    const batch = deleteTasks(ws, [solo.id]);
    assert.ok(batch);
    assert.equal(ws.tasks.length, 0);
    assert.equal(
      shouldPersistWorkspaceToServer(ws, {
        hydrated: true,
        userMutated: true,
        forceEmpty: true,
      }),
      true,
    );
    const save2 = await ctrl1.persistWorkspace(ws);
    assert.ok(save2?.ok);
    assert.equal(save2.version, 2);

    // 3. Simulate full browser reload with a brand new StorageController
    const ctrl2 = createStorageController({
      scopeId,
      paId,
      preference: "sqlite",
      fetchImpl: mockFetch,
    });
    const hydratedEnv = await ctrl2.init();
    // Server has empty workspace (0 tasks) -> zero resurrection!
    const stored = db.readState({ scopeId, paId });
    assert.equal(stored.version, 2);
    assert.deepEqual(stored.workspace?.tasks, []);
    assert.equal(
      hydratedEnv?.workspace ? hydratedEnv.workspace.tasks.length : 0,
      0,
    );
  } finally {
    db.close();
  }
});

test("shareSnapshot standalone HTML footer carries clean UnApp attribution with zero PApp/轻应用 jargon", () => {
  const ws = blankWorkspace();
  const list = createList(ws, "Weekend Plan", ["Museum"]);
  const enHtml = generateShareSnapshotHtml(list, { language: "en" });
  const zhHtml = generateShareSnapshotHtml(list, { language: "zh" });
  assert.match(enHtml, /Generated with UnApp/);
  assert.match(zhHtml, /由 UnApp 生成/);
  assert.doesNotMatch(enHtml, /\bPApps?\b/);
  assert.doesNotMatch(zhHtml, /轻应用|\bPApps?\b/);
});

test("User-visible UI & bridge copy contains zero PApp / 轻应用 terminology in EN and ZH", () => {
  const filesToAudit = [
    "src/App.tsx",
    "src/AppSecondaryDialogs.tsx",
    "src/BookmarkHistoryModal.tsx",
    "src/CommandsPalette.tsx",
    "src/Composer.tsx",
    "src/DeleteConfirmModal.tsx",
    "src/MobileCompanionSettings.tsx",
    "src/MobilePairingGate.tsx",
    "src/PAppBuildingStage.tsx",
    "src/PaQuestionPopover.tsx",
    "src/PreparePanelView.tsx",
    "src/RuntimeSettingsPanel.tsx",
    "src/SidebarContextMenus.tsx",
    "src/SurfaceActionMenu.tsx",
    "src/TranscriptModal.tsx",
    "src/UiChoices.tsx",
    "src/optimisticPApp.ts",
    "src/pappContract.ts",
    "src/powerPrefs.ts",
    "src/shareSnapshot.ts",
    "bridge/preview.ts",
    "bridge/crossAppResearch.ts",
  ];
  const forbiddenZh = /轻应用/;
  const forbiddenUiString = /local\(\s*["'`][^"'`]*\bPApps?\b[^"'`]*["'`]/;

  for (const rel of filesToAudit) {
    const content = readFileSync(rel, "utf8");
    assert.doesNotMatch(
      content,
      forbiddenZh,
      `Found retired term「轻应用」in ${rel}; use plain verb-first copy instead`,
    );
    assert.doesNotMatch(
      content,
      forbiddenUiString,
      `Found retired term "PApp" in user-visible local() call in ${rel}`,
    );
  }
});
