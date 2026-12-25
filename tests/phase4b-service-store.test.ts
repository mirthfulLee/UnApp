import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listServicePlugins } from "../bridge/servicePlugins.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";
import { context, preview } from "../src/intents.ts";
import {
  blankWorkspace,
  createList,
  openTask,
  setWindowAgent,
  setWindowLocalDir,
  type Workspace,
} from "../src/model.ts";
import { commitRun, type Job } from "../src/queue.ts";
import { migrate } from "../src/scenes.ts";
import { SERVICE_PLUGIN_CATEGORY_IDS } from "../src/servicePluginTypes.ts";
import {
  CATEGORY_DISPLAY_COPY,
  IMAP_PRESET_OPTIONS,
  PLUGIN_FIELD_LABELS,
  categoryDescription,
  categoryTitle,
  friendlyLocalFolderError,
  friendlyPluginTestResult,
  matchesPluginQuery,
  pluginBrandSvgDataUri,
  pluginDisplayDescription,
  pluginDisplayName,
  sanitizeUserCopy,
} from "../src/serviceStoreCopy.ts";
import { openHome } from "../src/workspace.ts";

const FORBIDDEN_JARGON: ReadonlyArray<RegExp> = [
  /\bMCP\b/,
  /\bOAuth\b/i,
  /\bPKCE\b/i,
  /\bAES-256-GCM\b/i,
  /\bVault\b/i,
  /\bSSRF\b/i,
  /\bEXAMINE\s+INBOX\b/i,
  /\bJXA\b/,
  /\bACP\b/,
  /read-only isolation/i,
  /\bWorkspace\b/i,
  /工作区/,
  /\bLocal\s*Demo\b/i,
  /\bDemo\s*Stream\b/i,
];

test("Phase 4B Service Store display layer: 7 categories, 26+ built-ins, zero local-files plugin, offline SVG icons, and zero jargon across EN & ZH", () => {
  const dir = mkdtempSync(join(tmpdir(), "unapp-4b-store-copy-"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_RUNTIME_CONFIG: join(dir, "runtime.json"),
    UNAPP_VAULT_DISABLE: "1",
  };
  try {
    const listing = listServicePlugins(env);
    assert.equal(listing.categories.length, 7);
    assert.ok(listing.plugins.length >= 26, `Expected >=26 built-in plugins, got ${listing.plugins.length}`);
    assert.equal(
      listing.plugins.some((p) => p.id === "local-files" || /local.?files/i.test(p.id)),
      false,
      "Local folder access must not be listed as a Service Market plugin",
    );

    // Every category has clean EN & ZH copy
    for (const catId of SERVICE_PLUGIN_CATEGORY_IDS) {
      assert.ok(CATEGORY_DISPLAY_COPY[catId]);
      for (const lang of ["en", "zh"] as const) {
        const text = `${categoryTitle(catId, lang)} | ${categoryDescription(catId, lang)}`;
        for (const re of FORBIDDEN_JARGON) {
          assert.doesNotMatch(text, re, `Category ${catId} (${lang}) leaked jargon: ${text}`);
        }
      }
    }

    // Every built-in plugin has clean EN/ZH copy, field labels, and valid SVG data URI icon
    for (const plugin of listing.plugins) {
      for (const lang of ["en", "zh"] as const) {
        const name = pluginDisplayName(plugin, lang);
        const desc = pluginDisplayDescription(plugin, lang);
        assert.ok(name.trim().length > 0);
        assert.ok(desc.trim().length > 0);
        const combined = `${name} | ${desc}`;
        for (const re of FORBIDDEN_JARGON) {
          assert.doesNotMatch(
            combined,
            re,
            `Plugin ${plugin.id} (${lang}) leaked jargon: ${combined}`,
          );
        }
      }

      // Check field labels for this plugin
      for (const field of plugin.configFields) {
        const override = PLUGIN_FIELD_LABELS[plugin.id]?.[field.key];
        const enLabel = override ? override.label.en : sanitizeUserCopy(field.label);
        const zhLabel = override ? override.label.zh : sanitizeUserCopy(field.labelZh);
        const combined = `${enLabel} | ${zhLabel}`;
        for (const re of FORBIDDEN_JARGON) {
          assert.doesNotMatch(
            combined,
            re,
            `Field ${plugin.id}.${field.key} leaked jargon: ${combined}`,
          );
        }
      }

      // Brand icon data URI is valid and self-contained (offline safe)
      const uri = pluginBrandSvgDataUri(plugin);
      assert.ok(uri.startsWith("data:image/svg+xml;charset=utf-8,"));
      const decoded = decodeURIComponent(uri.slice("data:image/svg+xml;charset=utf-8,".length));
      assert.ok(decoded.startsWith("<svg") && decoded.endsWith("</svg>"));
    }

    // Search matching works across EN, ZH, brand aliases, and categories
    const find = (q: string) => listing.plugins.filter((p) => matchesPluginQuery(p, q)).map((p) => p.id);
    assert.ok(find("高德").includes("amap"));
    assert.ok(find("小红书").includes("social-guides"));
    assert.ok(find("QQ邮箱").includes("imap-mail"));
    assert.ok(find("Bilibili").includes("bilibili"));
    assert.ok(find("飞书").includes("feishu"));
    assert.ok(find("天气").includes("weather"));

    // IMAP presets cover 5 providers + custom
    assert.deepEqual(
      IMAP_PRESET_OPTIONS.map((o) => o.id),
      ["qq", "163", "gmail", "outlook", "icloud", "custom"],
    );

    // Friendly error helpers never leak jargon
    const sampleErrors = [
      friendlyLocalFolderError("Blocked: system directory cannot be exposed as local-files root.", "en"),
      friendlyLocalFolderError("Blocked: user credential or configuration directory cannot be exposed.", "zh"),
      friendlyPluginTestResult("IMAP EXAMINE INBOX failed due to SSRF or OAuth Vault error", "en"),
      friendlyPluginTestResult("IMAP EXAMINE INBOX failed due to SSRF or OAuth Vault error", "zh"),
    ];
    for (const msg of sampleErrors) {
      for (const re of FORBIDDEN_JARGON) {
        assert.doesNotMatch(msg, re, `Friendly error leaked jargon: ${msg}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4B Window localDir state persistence: draftLocalDir, Task.localDir, commitRun preservation, context payload, and SQLite roundtrip", () => {
  const dir = mkdtempSync(join(tmpdir(), "unapp-4b-localdir-"));
  const dbPath = join(dir, "workspace.sqlite");
  try {
    const ws = blankWorkspace();
    const folderA = "/tmp/demo-notes-a";
    const folderB = "/tmp/demo-notes-b";

    // 1. Draft window localDir binds and carries into newly created task via preview()
    setWindowLocalDir(ws, undefined, folderA);
    assert.equal(ws.draftLocalDir, folderA);

    // Switching window agent does NOT wipe draftLocalDir
    setWindowAgent(ws, undefined, "antigravity");
    assert.equal(ws.draftLocalDir, folderA);

    // Command context carries localDir cleanly for /api/intent & /api/intent/stream
    const cmd = context(ws, "codex", "Summarize my notes", true, undefined, undefined, {
      agentId: "antigravity",
      localDir: ws.draftLocalDir,
    });
    assert.equal(cmd.localDir, folderA);

    // preview(fresh=true) transfers localDir onto the created task and clears draftLocalDir
    const drafted = preview(
      ws,
      { action: "createList", title: "Notes Summary", items: ["Check readme"] },
      true,
      "Codex",
      { agentId: "antigravity", localDir: folderA },
    );
    assert.equal(drafted.next.draftLocalDir, undefined);
    const taskA = drafted.next.tasks[0];
    assert.equal(taskA.localDir, folderA);

    // 2. Two windows maintain independent localDir bindings
    const taskB = createList(drafted.next, "Project B", ["Review budget"]);
    setWindowLocalDir(drafted.next, taskB.id, folderB);
    assert.equal(drafted.next.tasks.find((t) => t.id === taskA.id)?.localDir, folderA);
    assert.equal(drafted.next.tasks.find((t) => t.id === taskB.id)?.localDir, folderB);

    // Changing agent on taskB keeps taskB.localDir intact
    setWindowAgent(drafted.next, taskB.id, "claude");
    assert.equal(drafted.next.tasks.find((t) => t.id === taskB.id)?.localDir, folderB);

    // 3. commitRun preserves concurrent localDir updates without throwing conflict
    const base = structuredClone(drafted.next);
    const result = structuredClone(drafted.next);
    result.tasks.find((t) => t.id === taskB.id)!.note = "Refreshed";
    setWindowLocalDir(drafted.next, taskB.id, folderA); // user changed folder while request ran
    const job: Job = {
      id: "00000000-0000-4000-8000-00000000004b",
      source: taskB.id,
      text: "Refresh",
      mode: "codex",
      localDir: folderB,
    };
    const merged = commitRun(drafted.next, base, result, job);
    assert.equal(merged.tasks.find((t) => t.id === taskB.id)?.localDir, folderA);

    // 4. SQLite persistence roundtrip preserves per-window localDir
    const db = new WorkspaceDatabase(dbPath);
    const writeRes = db.writeState({
      scopeId: "phase4b-test",
      paId: "default",
      workspace: merged,
    });
    assert.equal(writeRes.ok, true);
    const readRes = db.readState({ scopeId: "phase4b-test", paId: "default" });
    const restored = migrate(readRes.workspace as unknown as Workspace);
    assert.equal(restored.tasks.find((t) => t.id === taskA.id)?.localDir, folderA);
    assert.equal(restored.tasks.find((t) => t.id === taskB.id)?.localDir, folderA);

    // Detaching localDir works cleanly
    setWindowLocalDir(restored, taskA.id, null);
    assert.equal(restored.tasks.find((t) => t.id === taskA.id)?.localDir, undefined);

    // openHome clears draftLocalDir
    setWindowLocalDir(restored, undefined, folderB);
    openTask(restored, taskB.id);
    openHome(restored);
    assert.equal(restored.active, "");
    assert.equal(restored.draftLocalDir, undefined);

    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
