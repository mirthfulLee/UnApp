#!/usr/bin/env node
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_DIR = resolve(SCRIPT_DIR, "..");
export const TEMPLATE_PATH = join(
  DEFAULT_REPO_DIR,
  "deploy",
  "com.unapp.local.plist.template",
);

const LABEL_RE = /^[a-zA-Z0-9._-]{3,80}$/;
const SCOPE_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const HOST_RE = /^[a-zA-Z0-9.:\[\]-]{1,128}$/;
const BAD_PATH_RE = /[\0\r\n<>&"'`$]/;
const EPHEMERAL_PATH_RE =
  /(?:^|\/)(?:tmp|var\/folders|var\/run|agy-sessions|chat-scratch|\.venv|node_modules\/\.bin|node-gyp-bin)(?:\/|$)/i;

export function buildLaunchAgentPath(
  nodeBinDir,
  home,
  rawEnvPath = process.env.PATH,
  exists = existsSync,
) {
  const entries = [];
  const pushUnique = (dir) => {
    const clean = String(dir ?? "").trim();
    if (!clean || !isAbsolute(clean) || BAD_PATH_RE.test(clean)) return;
    const normalized = resolve(clean);
    if (!entries.includes(normalized)) {
      entries.push(normalized);
    }
  };

  pushUnique(nodeBinDir);
  pushUnique(join(home, ".local", "bin"));

  for (const rawDir of String(rawEnvPath ?? "").split(delimiter)) {
    const trimmed = rawDir.trim();
    if (!trimmed || !isAbsolute(trimmed) || BAD_PATH_RE.test(trimmed)) continue;
    const normalized = resolve(trimmed);
    if (EPHEMERAL_PATH_RE.test(normalized)) continue;
    if (!exists(normalized)) continue;
    if (!entries.includes(normalized)) {
      entries.push(normalized);
    }
  }

  for (const sysDir of [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ]) {
    pushUnique(sysDir);
  }

  return entries.join(":");
}

export function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function assertSafePath(raw, fieldName) {
  const value = String(raw ?? "").trim();
  if (!value || !isAbsolute(value) || BAD_PATH_RE.test(value)) {
    throw new Error(
      `Invalid ${fieldName}: must be a clean absolute path without control or XML/shell injection characters.`,
    );
  }
  return resolve(value);
}

function isLoopbackHost(host) {
  const clean = String(host).trim().toLowerCase().replace(/^\[|\]$/g, "");
  return (
    clean === "127.0.0.1" ||
    clean === "::1" ||
    clean === "localhost" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)
  );
}

export function validateServiceOptions(raw = {}) {
  const label = String(raw.label ?? "com.unapp.local").trim();
  if (!LABEL_RE.test(label)) {
    throw new Error(`Invalid LaunchAgent label: ${label}`);
  }

  const tailscale = Boolean(raw.tailscale);
  const host = String(raw.host ?? (tailscale ? "0.0.0.0" : "127.0.0.1")).trim();
  if (!HOST_RE.test(host)) {
    throw new Error(`Invalid host: ${host}`);
  }

  const port = Number(raw.port ?? 4217);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`Invalid port (expected 1024-65535): ${raw.port}`);
  }

  const repoDir = assertSafePath(raw.repoDir ?? DEFAULT_REPO_DIR, "repoDir");
  const nodeBin = assertSafePath(raw.nodeBin ?? process.execPath, "nodeBin");
  const viteBin = assertSafePath(
    raw.viteBin ?? join(repoDir, "node_modules", "vite", "bin", "vite.js"),
    "viteBin",
  );
  const home = assertSafePath(raw.home ?? homedir(), "home");
  const logDir = assertSafePath(
    raw.logDir ?? join(home, "Library", "Logs", "unapp"),
    "logDir",
  );

  const extraEnv = {};
  if (raw.vaultDir) {
    extraEnv.UNAPP_VAULT_DIR = assertSafePath(raw.vaultDir, "vaultDir");
  }
  extraEnv.UNAPP_WORKSPACE_DB = assertSafePath(
    raw.workspaceDb ?? join(home, ".config", "unapp", "workspace.sqlite"),
    "workspaceDb",
  );
  if (raw.runtimeConfig) {
    extraEnv.UNAPP_RUNTIME_CONFIG = assertSafePath(
      raw.runtimeConfig,
      "runtimeConfig",
    );
  }
  if (raw.workspaceScope) {
    const scope = String(raw.workspaceScope).trim();
    if (!SCOPE_RE.test(scope)) {
      throw new Error(`Invalid workspaceScope: ${scope}`);
    }
    extraEnv.UNAPP_WORKSPACE_SCOPE = scope;
  } else if (tailscale) {
    extraEnv.UNAPP_WORKSPACE_SCOPE = "owner";
  }
  if (raw.allowedOrigins) {
    const origins = String(raw.allowedOrigins).trim();
    if (BAD_PATH_RE.test(origins)) {
      throw new Error("Invalid allowedOrigins value.");
    }
    extraEnv.UNAPP_ALLOWED_ORIGINS = origins;
  }
  if (raw.accessToken) {
    const tok = String(raw.accessToken).trim();
    if (/[\0\r\n]/.test(tok) || tok.length > 512) {
      throw new Error("Invalid accessToken value.");
    }
    extraEnv.UNAPP_ACCESS_TOKEN = tok;
  }

  const nodeBinDir = dirname(nodeBin);
  const pathEnv = buildLaunchAgentPath(
    nodeBinDir,
    home,
    raw.envPath !== undefined ? raw.envPath : process.env.PATH,
  );

  return {
    label,
    host,
    port,
    repoDir,
    nodeBin,
    viteBin,
    home,
    logDir,
    stdoutLog: join(logDir, `${label}.out.log`),
    stderrLog: join(logDir, `${label}.err.log`),
    pathEnv,
    tailscale,
    extraEnv,
    needsAccessTokenWarning:
      (tailscale || !isLoopbackHost(host)) && !extraEnv.UNAPP_ACCESS_TOKEN,
  };
}

export function renderLaunchAgentPlist(rawOptions = {}) {
  const opts = validateServiceOptions(rawOptions);
  const template = readFileSync(TEMPLATE_PATH, "utf8");
  const extraLines = Object.entries(opts.extraEnv)
    .map(
      ([k, v]) =>
        `\n    <key>${escapeXml(k)}</key>\n    <string>${escapeXml(v)}</string>`,
    )
    .join("");

  const xml = template
    .replace(/\{\{LABEL\}\}/g, escapeXml(opts.label))
    .replace(/\{\{NODE_BIN\}\}/g, escapeXml(opts.nodeBin))
    .replace(/\{\{VITE_BIN\}\}/g, escapeXml(opts.viteBin))
    .replace(/\{\{HOST\}\}/g, escapeXml(opts.host))
    .replace(/\{\{PORT\}\}/g, escapeXml(String(opts.port)))
    .replace(/\{\{REPO_DIR\}\}/g, escapeXml(opts.repoDir))
    .replace(/\{\{HOME\}\}/g, escapeXml(opts.home))
    .replace(/\{\{PATH_ENV\}\}/g, escapeXml(opts.pathEnv))
    .replace(/\{\{EXTRA_ENV_ENTRIES\}\}/g, extraLines)
    .replace(/\{\{STDOUT_LOG\}\}/g, escapeXml(opts.stdoutLog))
    .replace(/\{\{STDERR_LOG\}\}/g, escapeXml(opts.stderrLog));

  return { xml, options: opts };
}

export function parseServiceCliArgs(argv) {
  const args = [...argv];
  let action = "print";
  if (args[0] && !args[0].startsWith("-")) {
    action = args.shift();
  }
  const parsed = {
    action,
    dryRun: false,
    tailscale: false,
    out: undefined,
    host: undefined,
    port: undefined,
    label: undefined,
    repoDir: undefined,
    nodeBin: undefined,
    logDir: undefined,
    vaultDir: undefined,
    workspaceDb: undefined,
    runtimeConfig: undefined,
    workspaceScope: undefined,
    allowedOrigins: undefined,
    accessToken: undefined,
    help: false,
  };

  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--help" || flag === "-h") {
      parsed.help = true;
    } else if (flag === "--dry-run") {
      parsed.dryRun = true;
    } else if (flag === "--tailscale") {
      parsed.tailscale = true;
    } else if (flag === "--out") {
      parsed.out = args[++i];
    } else if (flag === "--host") {
      parsed.host = args[++i];
    } else if (flag === "--port") {
      parsed.port = args[++i];
    } else if (flag === "--label") {
      parsed.label = args[++i];
    } else if (flag === "--repo") {
      parsed.repoDir = args[++i];
    } else if (flag === "--node") {
      parsed.nodeBin = args[++i];
    } else if (flag === "--log-dir") {
      parsed.logDir = args[++i];
    } else if (flag === "--vault-dir") {
      parsed.vaultDir = args[++i];
    } else if (flag === "--workspace-db") {
      parsed.workspaceDb = args[++i];
    } else if (flag === "--runtime-config") {
      parsed.runtimeConfig = args[++i];
    } else if (flag === "--workspace-scope") {
      parsed.workspaceScope = args[++i];
    } else if (flag === "--allowed-origins") {
      parsed.allowedOrigins = args[++i];
    } else if (flag === "--use-env-token") {
      parsed.accessToken = process.env.UNAPP_ACCESS_TOKEN?.trim() || undefined;
    } else {
      throw new Error(`Unknown option: ${flag}`);
    }
  }
  return parsed;
}

function writeAtomicPrivate(filePath, content) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, filePath);
  chmodSync(filePath, 0o600);
}

function printHelp() {
  console.log(`UnApp macOS LaunchAgent helper

Usage:
  node scripts/macos-service.mjs [print|install|uninstall] [options]

Options:
  --dry-run                   Render plist without writing to ~/Library/LaunchAgents
  --out <file>                Write rendered plist to a specific file path (mode 0600)
  --host <host>               Bind host (default: 127.0.0.1; with --tailscale: 0.0.0.0)
  --port <port>               Port number (default: 4217)
  --label <label>             LaunchAgent label (default: com.unapp.local)
  --repo <path>               Absolute path to UnApp repository
  --node <path>               Absolute path to Node.js binary
  --log-dir <path>            Absolute path for stdout/stderr logs
  --vault-dir <path>          Optional UNAPP_VAULT_DIR override
  --workspace-db <path>       Optional UNAPP_WORKSPACE_DB override
  --runtime-config <path>     Optional UNAPP_RUNTIME_CONFIG override
  --workspace-scope <scope>   Optional UNAPP_WORKSPACE_SCOPE (default 'owner' with --tailscale)
  --allowed-origins <csv>     Optional UNAPP_ALLOWED_ORIGINS CSV
  --tailscale                 Enable multi-device LAN/Tailscale mode with security reminders
  --use-env-token             Embed current process UNAPP_ACCESS_TOKEN into 0600 plist
  -h, --help                  Show this help message
`);
}

function main() {
  const cli = parseServiceCliArgs(process.argv.slice(2));
  if (cli.help) {
    printHelp();
    return;
  }
  if (!["print", "install", "uninstall"].includes(cli.action)) {
    throw new Error(`Unsupported action: ${cli.action}`);
  }

  const { xml, options } = renderLaunchAgentPlist(cli);
  const defaultPlistPath = join(
    options.home,
    "Library",
    "LaunchAgents",
    `${options.label}.plist`,
  );

  if (options.needsAccessTokenWarning) {
    console.error(
      [
        `[unapp:service] Security reminder: host "${options.host}" is non-loopback / Tailscale-facing.`,
        "  UnApp fails closed unless UNAPP_ACCESS_TOKEN is configured.",
        "  Set UNAPP_ACCESS_TOKEN in your shell and pass --use-env-token (plist is written 0600),",
        "  or add <key>UNAPP_ACCESS_TOKEN</key> to the private LaunchAgent plist before loading.",
      ].join("\n"),
    );
  }

  if (cli.action === "print" || cli.dryRun) {
    if (cli.out) {
      const outPath = assertSafePath(resolve(cli.out), "out");
      writeAtomicPrivate(outPath, xml);
      console.error(`[unapp:service] Rendered LaunchAgent plist to ${outPath} (0600).`);
    } else {
      process.stdout.write(xml);
    }
    return;
  }

  if (cli.action === "install") {
    if (process.platform !== "darwin") {
      throw new Error("service:install is only supported on macOS (use --dry-run or --out elsewhere).");
    }
    if (options.needsAccessTokenWarning) {
      throw new Error(
        "Refusing to install non-loopback LaunchAgent without UNAPP_ACCESS_TOKEN (pass UNAPP_ACCESS_TOKEN=... with --use-env-token).",
      );
    }
    mkdirSync(options.logDir, { recursive: true, mode: 0o700 });
    const dataDir = dirname(options.extraEnv.UNAPP_WORKSPACE_DB);
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    chmodSync(dataDir, 0o700);
    writeAtomicPrivate(defaultPlistPath, xml);
    const uid = typeof process.getuid === "function" ? process.getuid() : "";
    try {
      execFileSync("launchctl", ["bootout", `gui/${uid}`, defaultPlistPath], {
        stdio: "ignore",
      });
    } catch {
      /* ignore if not previously loaded */
    }
    execFileSync("launchctl", ["bootstrap", `gui/${uid}`, defaultPlistPath], {
      stdio: "inherit",
    });
    console.log(`[unapp:service] Installed and loaded ${defaultPlistPath}`);
    return;
  }

  if (cli.action === "uninstall") {
    if (process.platform !== "darwin") {
      throw new Error("service:uninstall is only supported on macOS.");
    }
    const uid = typeof process.getuid === "function" ? process.getuid() : "";
    try {
      execFileSync("launchctl", ["bootout", `gui/${uid}`, defaultPlistPath], {
        stdio: "ignore",
      });
    } catch {
      /* ignore if not loaded */
    }
    if (existsSync(defaultPlistPath)) {
      unlinkSync(defaultPlistPath);
      console.log(`[unapp:service] Unloaded and removed ${defaultPlistPath}`);
    } else {
      console.log(`[unapp:service] No plist found at ${defaultPlistPath}`);
    }
  }
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error(`[unapp:service] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
