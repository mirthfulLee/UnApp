import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { BUILTIN_SERVICE_PLUGINS } from "../bridge/servicePlugins.ts";
import {
  BUILTIN_PLUGIN_ICON_FILES,
  IMAP_PRESET_ICON_FILES,
  pluginIconSrc,
} from "../src/serviceStoreCopy.ts";

const ICON_DIR = resolve("public/plugin-icons");
const MAX_ICON_BYTES = 8 * 1024;
const MAX_TOTAL_BYTES = 150 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function assertValidIconFile(filename: string): number {
  const fullPath = join(ICON_DIR, filename);
  assert.ok(existsSync(fullPath), `Missing static icon file: public/plugin-icons/${filename}`);
  const stat = statSync(fullPath);
  assert.ok(stat.isFile() && stat.size > 0, `Icon file is empty: ${filename}`);
  assert.ok(
    stat.size <= MAX_ICON_BYTES,
    `Icon ${filename} exceeds 8 KB limit (${stat.size} bytes)`,
  );

  const buf = readFileSync(fullPath);
  if (filename.endsWith(".png")) {
    assert.ok(
      buf.subarray(0, 8).equals(PNG_MAGIC),
      `Icon ${filename} does not have a valid PNG header`,
    );
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    assert.ok(
      width >= 32 && height >= 32,
      `PNG icon ${filename} resolution too small: ${width}x${height}`,
    );
  } else if (filename.endsWith(".svg")) {
    const text = buf.toString("utf8").trim();
    assert.ok(
      text.startsWith("<svg") && text.endsWith("</svg>"),
      `SVG icon ${filename} is not valid standalone SVG markup`,
    );
    assert.match(text, /viewBox=/, `SVG icon ${filename} missing viewBox`);
  } else {
    assert.fail(`Unsupported icon extension for ${filename}; expected .png or .svg`);
  }
  return stat.size;
}

test("Batch #5 (R27): all built-in plugins (36) and 5 IMAP presets have valid, crisp static icons in public/plugin-icons/ within size budget", () => {
  assert.ok(existsSync(ICON_DIR), "public/plugin-icons directory must exist");
  assert.ok(
    BUILTIN_SERVICE_PLUGINS.length >= 36,
    `Expected >= 36 built-in plugins, got ${BUILTIN_SERVICE_PLUGINS.length}`,
  );

  for (const plugin of BUILTIN_SERVICE_PLUGINS) {
    const file = BUILTIN_PLUGIN_ICON_FILES[plugin.id];
    assert.ok(file, `Missing icon mapping for built-in plugin: ${plugin.id}`);
    assertValidIconFile(file);
    assert.equal(
      pluginIconSrc({ id: plugin.id, name: plugin.name, nameZh: plugin.nameZh }),
      `/plugin-icons/${file}`,
    );
  }

  // Verify all 5 named IMAP email provider presets have official static icons
  for (const presetId of ["qq", "163", "gmail", "outlook", "icloud"] as const) {
    const file = IMAP_PRESET_ICON_FILES[presetId];
    assert.ok(file, `Missing IMAP preset icon mapping: ${presetId}`);
    assertValidIconFile(file);
  }

  // Custom user plugins fall back cleanly to offline monogram SVG data URI
  const customSrc = pluginIconSrc({
    id: "custom:team-feed",
    name: "Team Feed",
    nameZh: "团队早报",
  });
  assert.ok(customSrc.startsWith("data:image/svg+xml;charset=utf-8,"));

  // Check total directory budget (< 150 KB)
  const allFiles = readdirSync(ICON_DIR).filter((f) => !f.startsWith("."));
  let totalBytes = 0;
  for (const f of allFiles) {
    totalBytes += statSync(join(ICON_DIR, f)).size;
  }
  assert.ok(
    totalBytes < MAX_TOTAL_BYTES,
    `public/plugin-icons/ total size ${totalBytes} bytes exceeds 150 KB budget`,
  );
});
