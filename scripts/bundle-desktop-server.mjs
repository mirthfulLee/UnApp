#!/usr/bin/env node
process.env.OPENUI_TELEMETRY_DISABLED ||= "1";
process.env.DO_NOT_TRACK ||= "1";
import { builtinModules } from "node:module";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const BUNDLE_DIR = join(REPO_ROOT, "desktop", "app-bundle");

const NODE_BUILTINS = Array.from(
  new Set([
    ...builtinModules,
    ...builtinModules.map((m) => (m.startsWith("node:") ? m : `node:${m}`)),
    "node:sqlite",
    "sqlite",
  ]),
);

const ESM_REQUIRE_BANNER =
  'import { createRequire as __unappCreateRequire } from "node:module"; const require = __unappCreateRequire(import.meta.url);';

async function bundleEntry(opts) {
  await esbuild.build({
    entryPoints: [opts.entry],
    outfile: opts.outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    sourcemap: false,
    minify: false,
    legalComments: "none",
    external: [...NODE_BUILTINS, "vite", "electron"],
    banner: {
      js: ESM_REQUIRE_BANNER,
    },
    define: {
      "process.env.NODE_ENV": '"production"',
    },
  });
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const requireDist = args.has("--require-dist");

  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  const distDir = join(REPO_ROOT, "dist");
  const hasDist = existsSync(join(distDir, "index.html"));
  if (requireDist && !hasDist) {
    throw new Error(
      "Missing dist/index.html. Run `npm run build` before bundling desktop assets.",
    );
  }

  rmSync(BUNDLE_DIR, { recursive: true, force: true });
  mkdirSync(BUNDLE_DIR, { recursive: true });

  await Promise.all([
    bundleEntry({
      entry: join(REPO_ROOT, "bridge", "desktopServer.ts"),
      outfile: join(BUNDLE_DIR, "server.mjs"),
    }),
    bundleEntry({
      entry: join(REPO_ROOT, "bridge", "server.ts"),
      outfile: join(BUNDLE_DIR, "mcp-server.mjs"),
    }),
    bundleEntry({
      entry: join(REPO_ROOT, "bridge", "crossPlatformEnv.ts"),
      outfile: join(BUNDLE_DIR, "crossPlatformEnv.mjs"),
    }),
  ]);

  const assetsDir = join(BUNDLE_DIR, "assets");
  mkdirSync(assetsDir, { recursive: true });
  const meetingCsv = join(REPO_ROOT, "bridge", "meeting.csv");
  if (existsSync(meetingCsv)) {
    cpSync(meetingCsv, join(assetsDir, "meeting.csv"));
  }
  const sampleWorkspace = join(REPO_ROOT, "bridge", "sample-workspace");
  if (existsSync(sampleWorkspace)) {
    cpSync(sampleWorkspace, join(assetsDir, "sample-workspace"), {
      recursive: true,
    });
  }
  const appSkillsDir = join(REPO_ROOT, "skills", "apps");
  if (existsSync(appSkillsDir)) {
    cpSync(appSkillsDir, join(assetsDir, "skills", "apps"), {
      recursive: true,
    });
  }
  const browserExtensionDir = join(REPO_ROOT, "extensions", "unapp-browser-bridge");
  if (existsSync(browserExtensionDir)) {
    cpSync(browserExtensionDir, join(assetsDir, "extensions", "unapp-browser-bridge"), {
      recursive: true,
    });
  }

  if (hasDist) {
    cpSync(distDir, join(BUNDLE_DIR, "dist"), { recursive: true });
  }

  const serverBytes = statSync(join(BUNDLE_DIR, "server.mjs")).size;
  const mcpBytes = statSync(join(BUNDLE_DIR, "mcp-server.mjs")).size;
  const envBytes = statSync(join(BUNDLE_DIR, "crossPlatformEnv.mjs")).size;

  const manifest = {
    name: "UnApp",
    version: pkg.version,
    builtAt: new Date().toISOString(),
    hasDist,
    files: {
      "server.mjs": serverBytes,
      "mcp-server.mjs": mcpBytes,
      "crossPlatformEnv.mjs": envBytes,
    },
  };
  writeFileSync(
    join(BUNDLE_DIR, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8",
  );

  console.log(
    `[unapp:desktop-bundle] OK — server.mjs (${(serverBytes / 1024).toFixed(1)} kB), mcp-server.mjs (${(mcpBytes / 1024).toFixed(1)} kB), dist=${hasDist ? "copied" : "skipped"}`,
  );
}

main().catch((err) => {
  console.error(
    `[unapp:desktop-bundle] failed: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
