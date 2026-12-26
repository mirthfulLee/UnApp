import test from "node:test";
import assert from "node:assert/strict";
import { canDeleteProfile, profile, type Profile } from "../src/identity.ts";
import { computePopoverPosition } from "../src/popoverPosition.ts";
import { shouldAutoRefreshPin, type MiniTask } from "../src/pinnedRefresh.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";
import { allowedWorkspace } from "../bridge/http.ts";
import { blankWorkspace, uid } from "../src/model.ts";

test("PA profile schema supports paused flag and canDeleteProfile enforces >= 2 PAs", () => {
  const p1: Profile = profile.parse({
    id: "default",
    name: "Personal",
    role: "Personal assistant",
    paused: true,
  });
  assert.equal(p1.paused, true);
  assert.equal(canDeleteProfile([p1]), false);

  const p2: Profile = profile.parse({
    id: uid(),
    name: "Travel",
    role: "Trip planner",
  });
  assert.equal(p2.paused, undefined);
  assert.equal(canDeleteProfile([p1, p2]), true);
});

test("shouldAutoRefreshPin skips refresh whenever PA is paused", () => {
  const miniTask: MiniTask = {
    id: uid(),
    kind: "mini",
    title: "GitHub Issues",
    source: "github",
    month: "",
    limit: "",
    input: "",
    note: "",
    search: "",
    filter: {},
    rows: [],
    surface: [] as unknown as MiniTask["surface"],
    mcpConnector: {
      service: "github",
      tool: "list_issues",
      datasetId: "ds:github",
      repo: "unapp-dev/unapp",
      mode: "mock",
    },
    pin: {
      kind: "app",
      refresh: {
        interval: "1m",
        lastRefreshedAt: new Date(Date.now() - 120_000).toISOString(),
      },
    },
  };

  assert.equal(
    shouldAutoRefreshPin(miniTask, Date.now(), "visible", undefined, false),
    true,
  );
  assert.equal(
    shouldAutoRefreshPin(miniTask, Date.now(), "visible", undefined, true),
    false,
  );
});

test("WorkspaceDatabase.deleteState removes target PA partition without touching sibling PAs", () => {
  const db = new WorkspaceDatabase(":memory:");
  try {
    const wsA = blankWorkspace();
    const wsB = blankWorkspace();
    const paB = uid();
    db.writeState({ scopeId: "test-scope", paId: "default", workspace: wsA });
    db.writeState({ scopeId: "test-scope", paId: paB, workspace: wsB });

    assert.equal(
      db.readState({ scopeId: "test-scope", paId: "default" }).exists,
      true,
    );
    assert.equal(db.readState({ scopeId: "test-scope", paId: paB }).exists, true);

    const del = db.deleteState({ scopeId: "test-scope", paId: paB });
    assert.equal(del.ok, true);
    assert.equal(del.deletedCount, 1);

    assert.equal(
      db.readState({ scopeId: "test-scope", paId: paB }).exists,
      false,
    );
    assert.equal(
      db.readState({ scopeId: "test-scope", paId: "default" }).exists,
      true,
    );
  } finally {
    db.close();
  }
});

test("allowedWorkspace permits same-origin DELETE /api/workspace/state and rejects cross-site", () => {
  const ok = allowedWorkspace({
    url: "/api/workspace/state?scope=local&paId=default",
    method: "DELETE",
    headers: {
      host: "127.0.0.1:4217",
      "sec-fetch-site": "same-origin",
      "x-personal-agent": "1",
    },
  });
  assert.equal(ok, true);

  const crossSite = allowedWorkspace({
    url: "/api/workspace/state?scope=local&paId=default",
    method: "DELETE",
    headers: {
      host: "127.0.0.1:4217",
      "sec-fetch-site": "cross-site",
      "x-personal-agent": "1",
    },
  });
  assert.equal(crossSite, false);

  const missingHeader = allowedWorkspace({
    url: "/api/workspace/state?scope=local&paId=default",
    method: "DELETE",
    headers: {
      host: "127.0.0.1:4217",
      "sec-fetch-site": "same-origin",
    },
  });
  assert.equal(missingHeader, false);
});

test("computePopoverPosition with preferredPlacement=bottom clamps right-click menus inside viewport", () => {
  // Normal downward placement
  const normal = computePopoverPosition({
    triggerRect: { top: 120, bottom: 120, left: 100, right: 100, width: 0 },
    viewportWidth: 1280,
    viewportHeight: 800,
    desiredHeight: 260,
    preferredWidth: 220,
    margin: 10,
    gap: 2,
    preferredPlacement: "bottom",
  });
  assert.equal(normal.placement, "bottom");
  assert.equal(normal.left, 100);
  assert.ok((normal.top ?? 0) >= 120);

  // Near bottom-right corner -> flips upward and clamps left inside viewport
  const corner = computePopoverPosition({
    triggerRect: { top: 760, bottom: 760, left: 1250, right: 1250, width: 0 },
    viewportWidth: 1280,
    viewportHeight: 800,
    desiredHeight: 260,
    preferredWidth: 220,
    margin: 10,
    gap: 2,
    preferredPlacement: "bottom",
  });
  assert.equal(corner.placement, "top");
  assert.ok(corner.left + corner.width <= 1280 - 10);
  assert.ok((corner.bottom ?? 0) >= 10);
});
