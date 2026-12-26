import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  classifyViewport,
  readWindowViewport,
  resolveAdaptivePresentation,
} from "../src/ui/responsive.ts";
import {
  applyChoices,
  choicesKey,
  choiceScope,
  hydrateChoices,
  readChoices,
  resetChoices,
  resetViewportDefaults,
  resolveDefaults,
  saveChoices,
  setViewportDefault,
  type ChoiceApp,
} from "../src/uiChoices.ts";
import { bind } from "../src/blueprints.ts";
import { active } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";
import { install, tree } from "../src/studio.ts";
import { applyPatch } from "../src/studioPatch.ts";
import { command, result, streamCommand } from "../src/protocol.ts";
import { context } from "../src/intents.ts";
import { parseViewportHint } from "../bridge/http.ts";
import { demoStreamProvider } from "../bridge/providers/demoStream.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";

function installMemoryStorage() {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
    },
  });
  return store;
}

function makeFreshApp(subject: "reading" | "home" = "reading"): ChoiceApp {
  const ws = seed();
  install(ws, bind({ subject }), "Local");
  return active(ws) as ChoiceApp;
}

test("Viewport breakpoints classify Desktop, Tablet, and Mobile deterministically", () => {
  assert.equal(classifyViewport(320), "mobile");
  assert.equal(classifyViewport(390), "mobile");
  assert.equal(classifyViewport(639), "mobile");
  assert.equal(classifyViewport(640), "tablet");
  assert.equal(classifyViewport(820), "tablet");
  assert.equal(classifyViewport(1023), "tablet");
  assert.equal(classifyViewport(1024), "desktop");
  assert.equal(classifyViewport(1280), "desktop");
  assert.equal(classifyViewport(Number.NaN), "desktop");
  assert.equal(readWindowViewport("desktop"), "desktop");
  assert.equal(readWindowViewport("mobile"), "mobile");
});

test("resolveAdaptivePresentation maps all five components across Desktop, Tablet, and Mobile", () => {
  const desktop = resolveAdaptivePresentation("desktop", "inbox", "table", "drawer");
  assert.equal(desktop.inbox, "split");
  assert.equal(desktop.table, "table");
  assert.equal(desktop.board, "columns");
  assert.equal(desktop.overlay, "drawer");
  assert.equal(desktop.filters, "inline");
  assert.equal(desktop.effectiveLayout, "table");

  const tablet = resolveAdaptivePresentation("tablet", "board", "table", "modal");
  assert.equal(tablet.inbox, "drawer");
  assert.equal(tablet.table, "compact-table");
  assert.equal(tablet.board, "compact-columns");
  assert.equal(tablet.overlay, "modal");
  assert.equal(tablet.filters, "compact-wrap");
  assert.equal(tablet.effectiveLayout, "table");

  const mobile = resolveAdaptivePresentation("mobile", "inbox", "table", "drawer");
  assert.equal(mobile.inbox, "subview");
  assert.equal(mobile.table, "stacked-cards");
  assert.equal(mobile.board, "status-tabs");
  assert.equal(mobile.overlay, "bottom-sheet");
  assert.equal(mobile.filters, "drawer-trigger");
  assert.equal(mobile.effectiveLayout, "cards");

  const mobileConfirm = resolveAdaptivePresentation("mobile", "explore", "cards", "confirm");
  assert.equal(mobileConfirm.overlay, "bottom-sheet");
  const desktopConfirm = resolveAdaptivePresentation("desktop", "explore", "cards", "confirm");
  assert.equal(desktopConfirm.overlay, "confirm");
});

test("uiChoices isolates Desktop and Mobile preferences, migrates legacy defaults losslessly, and persists in SQLite", () => {
  const store = installMemoryStorage();

  // 1. Unconfigured profile keeps original null choiceScope
  assert.equal(choiceScope("desktop"), null);
  assert.equal(choiceScope("mobile"), null);

  // 2. Legacy global payload without byViewport hydrates and applies cleanly
  const legacyRaw = {
    defaults: { layout: "table", density: "compact" },
    paused: false,
    samples: [],
  };
  assert.equal(hydrateChoices(legacyRaw), true);
  assert.deepEqual(resolveDefaults(readChoices(), "desktop"), {
    layout: "table",
    density: "compact",
  });
  assert.deepEqual(resolveDefaults(readChoices(), "mobile"), {
    layout: "table",
    density: "compact",
  });

  // 3. Updating Mobile tier never overwrites Desktop tier
  saveChoices((s) => {
    setViewportDefault(s, "mobile", "layout", "cards");
    setViewportDefault(s, "mobile", "density", "comfortable");
  });
  assert.deepEqual(resolveDefaults(readChoices(), "desktop"), {
    layout: "table",
    density: "compact",
  });
  assert.deepEqual(resolveDefaults(readChoices(), "mobile"), {
    layout: "cards",
    density: "comfortable",
  });

  // 4. Updating Desktop tier never overwrites Mobile tier
  saveChoices((s) => {
    setViewportDefault(s, "desktop", "layout", "table");
    setViewportDefault(s, "desktop", "density", "compact");
  });
  assert.deepEqual(resolveDefaults(readChoices(), "mobile"), {
    layout: "cards",
    density: "comfortable",
  });

  // 5. applyChoices & resetChoices honor the active viewport tier
  const desktopApp = makeFreshApp("reading");
  applyChoices(desktopApp, "", undefined, "desktop");
  assert.equal(desktopApp.layout, "table");
  assert.equal(desktopApp.density, "compact");

  const mobileApp = makeFreshApp("reading");
  applyChoices(mobileApp, "", undefined, "mobile");
  assert.equal(mobileApp.layout, "cards");
  assert.equal(mobileApp.density, "comfortable");

  mobileApp.layout = "table";
  assert.equal(resetChoices(mobileApp, "mobile"), true);
  assert.equal(mobileApp.layout, "cards");
  assert.equal(mobileApp.density, "comfortable");

  // 6. choiceScope distinguishes Desktop vs Mobile effective defaults
  assert.notDeepEqual(choiceScope("desktop"), choiceScope("mobile"));

  // 7. Resetting Mobile tier back to auto preserves Desktop defaults
  saveChoices((s) => {
    resetViewportDefaults(s, "mobile");
  });
  assert.deepEqual(resolveDefaults(readChoices(), "mobile"), {});
  assert.deepEqual(resolveDefaults(readChoices(), "desktop"), {
    layout: "table",
    density: "compact",
  });

  // Restore Mobile override and verify SQLite round-trip
  saveChoices((s) => {
    setViewportDefault(s, "mobile", "layout", "cards");
    setViewportDefault(s, "mobile", "density", "comfortable");
  });
  const dir = mkdtempSync(join(tmpdir(), "unapp-w7-db-"));
  try {
    const db = new WorkspaceDatabase(join(dir, "workspace.sqlite"));
    const write = db.writeState({
      scopeId: "w7-test",
      paId: "default",
      uiChoices: readChoices(),
      activate: true,
    });
    assert.equal(write.ok, true);
    store.clear();
    assert.deepEqual(resolveDefaults(readChoices(), "desktop"), {});
    assert.deepEqual(resolveDefaults(readChoices(), "mobile"), {});

    const loaded = db.readState({
      scopeId: "w7-test",
      paId: "default",
    });
    assert.equal(hydrateChoices(loaded.uiChoices), true);
    assert.deepEqual(resolveDefaults(readChoices(), "desktop"), {
      layout: "table",
      density: "compact",
    });
    assert.deepEqual(resolveDefaults(readChoices(), "mobile"), {
      layout: "cards",
      density: "comfortable",
    });
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Protocol viewport hint is optional, strictly validated, and adapts demo-stream without breaking standard ViewSpec", async () => {
  const ws = seed();
  // Legacy request omitting viewport remains valid
  const legacyCmd = context(ws, "codex", "Build a sprint notes app", true);
  assert.equal(legacyCmd.viewport, undefined);
  assert.equal(command.safeParse(legacyCmd).success, true);

  // Explicit viewport hint passes validation
  const mobileCmd = context(
    ws,
    "codex",
    "Build a mobile field notes app",
    true,
    undefined,
    "mobile",
  );
  assert.equal(mobileCmd.viewport, "mobile");
  assert.equal(command.safeParse(mobileCmd).success, true);
  assert.equal(
    streamCommand.safeParse({ ...mobileCmd, provider: "demo-stream" }).success,
    true,
  );

  // Malformed viewport values are rejected
  assert.equal(
    command.safeParse({ ...legacyCmd, viewport: "smartwatch" }).success,
    false,
  );
  assert.equal(
    streamCommand.safeParse({
      ...legacyCmd,
      provider: "demo-stream",
      viewport: "<script>",
    }).success,
    false,
  );
  assert.equal(parseViewportHint("tablet"), "tablet");
  assert.equal(parseViewportHint("invalid"), undefined);

  // demo-stream creates a leaner first-screen standard ViewSpec on mobile vs desktop
  const desktopRes = result.parse(
    await demoStreamProvider.infer(
      context(ws, "codex", "Build a field notes app", true, undefined, "desktop"),
      new AbortController().signal,
    ),
  );
  const mobileRes = result.parse(
    await demoStreamProvider.infer(mobileCmd, new AbortController().signal),
  );
  assert.equal(desktopRes.intent.action, "design");
  assert.equal(mobileRes.intent.action, "design");
  assert.equal(mobileRes.intent.spec.layout, "cards");
  assert.ok(
    mobileRes.intent.spec.fields.length < desktopRes.intent.spec.fields.length,
    "Mobile open-ended creation should use fewer initial fields than desktop",
  );
  assert.ok(
    mobileRes.intent.spec.metrics.length < desktopRes.intent.spec.metrics.length,
    "Mobile open-ended creation should use fewer initial metrics than desktop",
  );

  // Mobile-generated ViewSpec is a standard cross-device spec that installs and patches cleanly
  const hostWs = seed();
  install(hostWs, mobileRes.intent.spec, "Local");
  const installed = active(hostWs);
  assert.equal(installed.kind, "mini");
  assert.ok(tree(installed).nodes.length > 0);
  applyPatch(installed, {
    action: "patch",
    ops: [
      {
        op: "addField",
        field: {
          id: "notes",
          label: "Notes",
          type: "text",
          options: [],
        },
      },
    ],
  });
  assert.ok(tree(installed).spec.fields.some((f) => f.id === "notes"));
});

test("W7 bilingual responsive docs exist with zero dead links and zero personal absolute paths", () => {
  for (const doc of ["docs/RESPONSIVE.md", "docs/RESPONSIVE.zh-CN.md"]) {
    const abs = resolve(doc);
    assert.ok(existsSync(abs), `Missing ${doc}`);
    const content = readFileSync(abs, "utf8");
    assert.doesNotMatch(content, /\/Users\/|\/home\/[a-z]/i);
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
