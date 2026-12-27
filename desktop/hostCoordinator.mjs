import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Strict protocol whitelist for external links opened from the desktop window.
 * Only allows http:// and https:// URLs that point outside the local UnApp origin.
 * Blocks file:, javascript:, data:, vbscript:, custom OS URI schemes, etc.
 */
export function isAllowedExternalUrl(rawUrl, localOrigin) {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return false;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  if (!parsed.hostname) return false;
  if (localOrigin) {
    try {
      const localParsed = new URL(localOrigin);
      if (parsed.origin === localParsed.origin) return false;
    } catch {
      /* ignore invalid localOrigin */
    }
  }
  return true;
}

/**
 * Resolves standard cross-platform data paths for UnApp desktop runtime.
 * - Preserves explicit UNAPP_* env overrides (essential for isolated tests/custom configs).
 * - On macOS/Linux: defaults to ~/.config/unapp (shared seamlessly with com.unapp.local).
 * - On Windows: reuses ~/.config/unapp if it already exists, otherwise %APPDATA%\UnApp.
 */
export function resolveDesktopDataPaths(env = process.env, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const exists = opts.exists ?? existsSync;
  const home =
    opts.home ??
    (platform === "win32"
      ? env.USERPROFILE?.trim() || homedir()
      : env.HOME?.trim() || homedir());

  const unixConfigDir = pathApi.join(home, ".config", "unapp");
  let defaultDir = unixConfigDir;

  if (platform === "win32") {
    if (exists(unixConfigDir)) {
      defaultDir = unixConfigDir;
    } else {
      const appData =
        env.APPDATA?.trim() || pathApi.join(home, "AppData", "Roaming");
      defaultDir = pathApi.join(appData, "UnApp");
    }
  }

  return {
    dataDir: defaultDir,
    workspaceDb:
      env.UNAPP_WORKSPACE_DB?.trim() ||
      pathApi.join(defaultDir, "workspace.sqlite"),
    runtimeConfig:
      env.UNAPP_RUNTIME_CONFIG?.trim() ||
      pathApi.join(defaultDir, "runtime.json"),
    vaultDir: env.UNAPP_VAULT_DIR?.trim() || defaultDir,
    companionDevicesFile:
      env.UNAPP_COMPANION_DEVICES_FILE?.trim() ||
      pathApi.join(defaultDir, "companion-devices.json"),
  };
}

/**
 * Probes whether a healthy UnApp server is already listening on `baseUrl`.
 */
export async function probeUnappServer(baseUrl, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 1200;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const normalizedBase = baseUrl.replace(/\/+$/, "");

  for (const endpoint of ["/api/companion/info", "/api/workspace/status"]) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const res = await fetchImpl(`${normalizedBase}${endpoint}`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const body = await res.json();
      if (
        body &&
        body.ok === true &&
        (body.appName === "UnApp" ||
          body.mode === "desktop" ||
          body.driver === "node:sqlite")
      ) {
        return {
          healthy: true,
          endpoint,
          desktopName:
            typeof body.desktopName === "string" ? body.desktopName : undefined,
        };
      }
    } catch {
      /* ignore unreachable or non-JSON */
    } finally {
      clearTimeout(timer);
    }
  }
  return { healthy: false };
}

/**
 * Gracefully terminates a managed child process (and its process tree on Windows/POSIX).
 */
export async function terminateProcessTree(child, opts = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const platform = opts.platform ?? process.platform;
  const graceMs = opts.graceMs ?? 2500;
  const pid = child.pid;

  await new Promise((resolveDone) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearTimeout(hardTimer);
      resolveDone();
    };

    child.once("exit", finish);
    child.once("close", finish);

    if (platform === "win32" && pid) {
      execFile(
        "taskkill",
        ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true },
        () => {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
        },
      );
    } else {
      try {
        child.kill("SIGTERM");
      } catch {
        finish();
        return;
      }
    }

    const killTimer = setTimeout(() => {
      if (settled) return;
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }, graceMs);
    killTimer.unref?.();

    const hardTimer = setTimeout(finish, graceMs + 1500);
    hardTimer.unref?.();
  });
}

function sleep(ms) {
  return new Promise((resolveSleep) => {
    const t = setTimeout(resolveSleep, ms);
    t.unref?.();
  });
}

/**
 * Attach-or-Spawn local service coordinator for the UnApp desktop host.
 * - If a healthy UnApp service is already listening on the target port (e.g. LaunchAgent),
 *   attaches cleanly without port conflict and never terminates that external service on quit.
 * - If the target port is free, spawns the bundled UnApp server via Electron's embedded
 *   Node runtime (`ELECTRON_RUN_AS_NODE=1`) and cleanly tears it down on quit.
 */
export class DesktopHostCoordinator {
  constructor(opts = {}) {
    this.host = opts.host ?? "127.0.0.1";
    const parsedPort = Number(opts.port ?? opts.env?.UNAPP_PORT ?? 4217);
    this.port =
      Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535
        ? parsedPort
        : 4217;
    this.baseUrl = `http://${this.host}:${this.port}`;
    this.serverScriptPath = opts.serverScriptPath;
    this.bundleDir = opts.bundleDir;
    this.staticDir = opts.staticDir;
    this.execPath = opts.execPath ?? process.execPath;
    this.env = opts.env ?? process.env;
    this.platform = opts.platform ?? process.platform;
    this.buildChildEnv = opts.buildChildEnv;
    this.probeFn = opts.probeFn ?? probeUnappServer;
    this.spawnFn = opts.spawnFn ?? spawn;
    this.startupTimeoutMs = opts.startupTimeoutMs ?? 20000;
    this.pollIntervalMs = opts.pollIntervalMs ?? 150;
    this.onLog = opts.onLog ?? (() => {});

    this.mode = "idle";
    this.child = null;
    this.lastStderr = "";
  }

  getStatus() {
    return {
      mode: this.mode,
      baseUrl: this.baseUrl,
      host: this.host,
      port: this.port,
      pid: this.child?.pid ?? null,
    };
  }

  async start() {
    if (this.mode === "attached" || this.mode === "managed") {
      return this.getStatus();
    }

    // 1. Probe existing UnApp instance on target port (Attach mode)
    const initialProbe = await this.probeFn(this.baseUrl, { timeoutMs: 1200 });
    if (initialProbe.healthy) {
      this.mode = "attached";
      this.child = null;
      this.onLog(`Attached to existing UnApp server at ${this.baseUrl}`);
      return this.getStatus();
    }

    // 2. Spawn bundled UnApp server with embedded Node runtime (Managed mode)
    if (!this.serverScriptPath) {
      throw new Error("Missing serverScriptPath for managed UnApp server.");
    }

    const dataPaths = resolveDesktopDataPaths(this.env, {
      platform: this.platform,
    });
    const baseChildEnv = this.buildChildEnv
      ? this.buildChildEnv(this.env)
      : { ...this.env };

    const childEnv = {
      ...baseChildEnv,
      ELECTRON_RUN_AS_NODE: "1",
      UNAPP_BIND_HOST: this.host,
      UNAPP_PORT: String(this.port),
      UNAPP_WORKSPACE_DB: dataPaths.workspaceDb,
      UNAPP_RUNTIME_CONFIG: dataPaths.runtimeConfig,
      UNAPP_VAULT_DIR: dataPaths.vaultDir,
      UNAPP_COMPANION_DEVICES_FILE: dataPaths.companionDevicesFile,
      ...(this.bundleDir ? { UNAPP_BUNDLE_DIR: this.bundleDir } : {}),
      ...(this.staticDir ? { UNAPP_STATIC_DIR: this.staticDir } : {}),
    };

    this.lastStderr = "";
    const child = this.spawnFn(this.execPath, [this.serverScriptPath], {
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    this.child = child;
    this.mode = "managed";

    let exitedEarly = false;
    let exitInfo = "";

    child.stdout?.on("data", (chunk) => {
      const text = String(chunk).trim();
      if (text) this.onLog(text);
    });
    child.stderr?.on("data", (chunk) => {
      const text = String(chunk);
      this.lastStderr = (this.lastStderr + text).slice(-4000);
    });
    child.once("exit", (code, signal) => {
      exitedEarly = true;
      exitInfo = `code=${code ?? "null"} signal=${signal ?? "null"}`;
      if (this.child === child) {
        this.child = null;
      }
    });
    child.once("error", (err) => {
      exitedEarly = true;
      exitInfo = err instanceof Error ? err.message : String(err);
    });

    const deadline = Date.now() + this.startupTimeoutMs;
    while (Date.now() < deadline) {
      if (exitedEarly) {
        this.mode = "idle";
        this.child = null;
        throw new Error(
          `Managed UnApp server exited before becoming ready (${exitInfo}). ${this.lastStderr.trim()}`,
        );
      }
      const check = await this.probeFn(this.baseUrl, { timeoutMs: 800 });
      if (check.healthy) {
        this.onLog(`Managed UnApp server ready at ${this.baseUrl} (pid=${child.pid ?? "?"})`);
        return this.getStatus();
      }
      await sleep(this.pollIntervalMs);
    }

    await this.stop();
    throw new Error(
      `Timed out waiting for managed UnApp server at ${this.baseUrl}. ${this.lastStderr.trim()}`,
    );
  }

  async stop() {
    if (this.mode !== "managed") {
      const prevMode = this.mode;
      this.mode = "idle";
      return { stopped: false, mode: prevMode };
    }
    const child = this.child;
    this.child = null;
    this.mode = "idle";
    if (!child) {
      return { stopped: false, mode: "managed" };
    }
    await terminateProcessTree(child, { platform: this.platform });
    return { stopped: true, mode: "managed" };
  }
}
