#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const DESKTOP_DIR = join(REPO_ROOT, "desktop");

const target = process.argv[2];
if (target !== "mac" && target !== "win") {
  console.error("Usage: node scripts/run-desktop-dist.mjs <mac|win>");
  process.exit(1);
}

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const env = {
  ...process.env,
  CSC_IDENTITY_AUTO_DISCOVERY:
    process.env.CSC_IDENTITY_AUTO_DISCOVERY ?? "false",
};

function run(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

// Ensure desktop dependencies are installed before invoking electron-builder
if (!existsSync(join(DESKTOP_DIR, "node_modules", "electron-builder"))) {
  const installArgs = existsSync(join(DESKTOP_DIR, "package-lock.json"))
    ? ["ci"]
    : ["install"];
  run(npmCmd, installArgs, DESKTOP_DIR);
}

run(npmCmd, ["run", target === "mac" ? "dist:mac" : "dist:win"], DESKTOP_DIR);
