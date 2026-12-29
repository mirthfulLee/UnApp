import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
} from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path, { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { Failure } from "../src/protocol.ts";
import {
  buildDesktopChildEnv,
  isWindowsBatchExecutable,
  prepareWindowsBatchSpawn,
  resolveCliExecutable,
} from "./crossPlatformEnv.ts";

export type SandboxedEnvironment = {
  HOME: string;
  PATH: string;
  LANG: string;
  [key: string]: string | undefined;
};

export type SandboxProbeOptions = {
  execPath?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  exists?: (path: string) => boolean;
};

export type IsolatedCwd = {
  cwd: string;
  cleanup: () => Promise<void>;
};

export type SandboxedProcessHandle = {
  child: ChildProcessByStdio<Writable, Readable, Readable>;
  kill: () => void;
  closed: Promise<number | null>;
  spawnError: Promise<never>;
  getStderr: () => string;
  dispose: () => Promise<void>;
};

const DEFAULT_MAX_STDERR_CHARS = 4096;
const SECRET_REDACTION_PATTERNS: readonly RegExp[] = [
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(sk-[A-Za-z0-9_-]{8,})\b/g,
  /\b(gh[pou]_[A-Za-z0-9_]{8,})\b/g,
  /\b(AIza[0-9A-Za-z_-]{16,})\b/g,
];

/**
 * Strip control characters, redact obvious secret tokens, and bound stderr length.
 */
export function sanitizeStderr(
  raw: string,
  maxChars = DEFAULT_MAX_STDERR_CHARS,
): string {
  if (!raw) return "";
  let cleaned = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  for (const pattern of SECRET_REDACTION_PATTERNS) {
    cleaned = cleaned.replace(pattern, (match, prefix?: string) => {
      if (prefix && /^Bearer\s+/i.test(prefix)) return `${prefix}[REDACTED]`;
      return "[REDACTED]";
    });
  }
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(0, Math.max(0, maxChars - 3)) + "...";
}

export function classifyCliFailure(text: string): Failure {
  if (/quota|usage[\s._-]?limit|rate[\s._-]?limit|\b429\b|exceeded your.*quota/i.test(text)) {
    return "limit";
  }
  if (
    /unauthorized|authentication|not logged in|login required|verification required|\b401\b|\b403\b|-32000/i.test(
      text,
    )
  ) {
    return "login";
  }
  return "failed";
}

/**
 * Minimal read-only subprocess environment allowlist.
 * Never forwards UnApp API keys, OAuth tokens, GITHUB_TOKEN, or UNAPP_ACCESS_TOKEN.
 */
export function buildSandboxedEnv(
  executable: string,
  opts: SandboxProbeOptions = {},
): SandboxedEnvironment {
  const execPath = opts.execPath ?? process.execPath;
  const platform = opts.platform ?? process.platform;
  const p = platform === "win32" ? path.win32 : path.posix;
  const home = opts.home ?? homedir();
  const baseEnv = opts.env ?? {};

  const enriched = buildDesktopChildEnv(
    {
      PATH: baseEnv.PATH ?? baseEnv.Path ?? "",
      ...(platform === "win32"
        ? {
            USERPROFILE: baseEnv.USERPROFILE ?? home,
            ...(baseEnv.APPDATA ? { APPDATA: baseEnv.APPDATA } : {}),
            ...(baseEnv.LOCALAPPDATA ? { LOCALAPPDATA: baseEnv.LOCALAPPDATA } : {}),
            ...(baseEnv.ProgramFiles ? { ProgramFiles: baseEnv.ProgramFiles } : {}),
            ...(baseEnv.PATHEXT ? { PATHEXT: baseEnv.PATHEXT } : {}),
          }
        : { HOME: home }),
    },
    {
      platform,
      home,
      execPath,
      exists: opts.exists,
      probeLoginShell: false,
    },
  );

  const exeDir = p.dirname(executable);
  const pathList = (enriched.PATH ?? "").split(p.delimiter).filter(Boolean);
  if (
    exeDir &&
    exeDir !== "." &&
    !pathList.some((d) =>
      platform === "win32" ? d.toLowerCase() === exeDir.toLowerCase() : d === exeDir,
    )
  ) {
    pathList.unshift(exeDir);
  }
  const finalPath = pathList.join(p.delimiter);

  if (platform === "win32") {
    return {
      HOME: home,
      USERPROFILE: enriched.USERPROFILE ?? home,
      APPDATA: enriched.APPDATA ?? p.join(home, "AppData", "Roaming"),
      LOCALAPPDATA: enriched.LOCALAPPDATA ?? p.join(home, "AppData", "Local"),
      PATH: finalPath,
      PATHEXT: enriched.PATHEXT ?? ".COM;.EXE;.BAT;.CMD",
      SystemRoot: baseEnv.SystemRoot ?? process.env.SystemRoot ?? "C:\\Windows",
      ComSpec: baseEnv.ComSpec ?? process.env.ComSpec ?? "C:\\Windows\\System32\\cmd.exe",
      TEMP: baseEnv.TEMP ?? tmpdir(),
      TMP: baseEnv.TMP ?? tmpdir(),
      LANG: "en_US.UTF-8",
    };
  }

  return {
    HOME: home,
    PATH: finalPath,
    LANG: "en_US.UTF-8",
  };
}

/**
 * Optionally attaches loopback-only internal bridge context for UnApp's built-in
 * Computer Use stdio MCP server so tool calls stream live telemetry and screenshots
 * directly into the active browser canvas. Never attaches external credentials.
 */
export function attachInternalBridgeEnv(
  env: SandboxedEnvironment,
  bridge?: {
    url: string;
    token: string;
    taskId?: string;
    runId?: string;
  },
): SandboxedEnvironment {
  if (!bridge?.url || !bridge?.token) return env;
  return {
    ...env,
    UNAPP_INTERNAL_BRIDGE_URL: bridge.url,
    UNAPP_INTERNAL_BRIDGE_TOKEN: bridge.token,
    ...(bridge.taskId ? { UNAPP_ACTIVE_TASK_ID: bridge.taskId } : {}),
    ...(bridge.runId ? { UNAPP_ACTIVE_RUN_ID: bridge.runId } : {}),
  };
}

/**
 * Purely local binary lookup across standard user/system directories and PATH.
 * Never performs network access or implicit package manager downloads.
 */
export function locateLocalBinary(
  binary: string,
  opts: SandboxProbeOptions = {},
): string | null {
  return resolveCliExecutable(binary, opts.env ?? process.env, {
    execPath: opts.execPath,
    platform: opts.platform,
    home: opts.home,
    exists: opts.exists,
    probeLoginShell: false,
  });
}

export function killProcessGroup(
  child: ChildProcess | null | undefined,
  platform: NodeJS.Platform = process.platform,
): void {
  if (!child) return;
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    if (platform === "win32") {
      try {
        const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
          shell: false,
        });
        killer.unref();
      } catch {
        /* fallback to direct kill */
      }
      try {
        child.kill();
      } catch {
        /* already exited */
      }
      return;
    }
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch {
      /* fallback to direct kill */
    }
    try {
      child.kill("SIGKILL");
    } catch {
      /* already exited */
    }
  }
}

export async function createIsolatedCwd(prefix: string): Promise<IsolatedCwd> {
  const cwd = await mkdtemp(join(tmpdir(), prefix));
  let cleaned = false;
  return {
    cwd,
    async cleanup() {
      if (cleaned) return;
      cleaned = true;
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    },
  };
}

/**
 * Resolve a working directory for a Coding Agent turn:
 * - If `authorizedDir` is provided (already verified against allowedLocalDirs),
 *   mounts that directory directly in read-only mode and NEVER deletes it on cleanup.
 * - Otherwise creates an isolated temporary directory that is cleaned up after the turn.
 */
export async function resolveReadOnlyWorkspaceCwd(
  authorizedDir: string | undefined,
  fallbackPrefix: string,
): Promise<IsolatedCwd & { isAuthorizedDir: boolean }> {
  const trimmed = authorizedDir?.trim();
  if (trimmed) {
    const realPath = realpathSync(trimmed);
    if (!statSync(realPath).isDirectory()) {
      throw new Error("authorized_dir_not_directory");
    }
    return {
      cwd: realPath,
      isAuthorizedDir: true,
      async cleanup() {
        /* Never modify or delete user's authorized directory */
      },
    };
  }
  const isolated = await createIsolatedCwd(fallbackPrefix);
  return { ...isolated, isAuthorizedDir: false };
}

export function spawnSandboxedProcess(opts: {
  executable: string;
  args: readonly string[];
  cwd: string;
  env: SandboxedEnvironment;
  signal: AbortSignal;
  maxStderrChars?: number;
  stdinMode?: "pipe" | "close";
  onAbort?: () => void | Promise<void>;
}): SandboxedProcessHandle {
  opts.signal.throwIfAborted();
  const isWin32 = process.platform === "win32";
  const spawnSpec =
    isWin32 && isWindowsBatchExecutable(opts.executable)
      ? prepareWindowsBatchSpawn(opts.executable, opts.args, opts.env)
      : {
          command: opts.executable,
          args: [...opts.args],
          windowsVerbatimArguments: false,
        };
  const child = spawn(spawnSpec.command, spawnSpec.args, {
    cwd: opts.cwd,
    env: opts.env,
    detached: !isWin32,
    shell: false,
    windowsHide: true,
    windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const maxStderr = opts.maxStderrChars ?? DEFAULT_MAX_STDERR_CHARS;
  let stderrBuf = "";
  let settled = false;

  child.stdin.on("error", () => {});
  if (opts.stdinMode === "close") {
    child.stdin.end();
  }

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    if (stderrBuf.length < maxStderr * 2) {
      stderrBuf += chunk;
    }
  });

  const kill = () => killProcessGroup(child);

  const closed = new Promise<number | null>((resolve) => {
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      resolve(code);
    };
    if (child.exitCode !== null || child.signalCode !== null) {
      finish(child.exitCode);
      return;
    }
    child.once("error", () => finish(null));
    child.once("close", (code) => finish(code));
  });

  const spawnError = new Promise<never>((_, reject) => {
    child.once("error", (err) => reject(err));
  });
  spawnError.catch(() => {});

  let abortPromise: Promise<void> | null = null;
  const onAbortListener = () => {
    if (opts.onAbort) {
      abortPromise = Promise.resolve()
        .then(() => opts.onAbort?.())
        .catch(() => {})
        .finally(() => kill());
    } else {
      kill();
    }
  };
  opts.signal.addEventListener("abort", onAbortListener, { once: true });
  void closed.then(() => {
    opts.signal.removeEventListener("abort", onAbortListener);
  });

  return {
    child,
    kill,
    closed,
    spawnError,
    getStderr: () => sanitizeStderr(stderrBuf, maxStderr),
    async dispose() {
      opts.signal.removeEventListener("abort", onAbortListener);
      if (abortPromise) {
        await abortPromise;
      }
      if (!child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.end();
      }
      kill();
      await Promise.race([closed, new Promise<void>((r) => setTimeout(r, 500))]);
    },
  };
}

export async function runSandboxedProbe(opts: {
  executable: string;
  args: readonly string[];
  env: SandboxedEnvironment;
  signal: AbortSignal;
  cwdPrefix?: string;
  cwd?: string;
  timeoutMs?: number;
  maxStdoutBytes?: number;
  earlyAbort?: (stdout: string) => boolean;
}): Promise<
  | { ok: true; code: number | null; stdout: string; stderr: string; exceeded: boolean }
  | { ok: false; reason: "error" | "timeout" }
> {
  const timeout = AbortSignal.any([
    opts.signal,
    AbortSignal.timeout(opts.timeoutMs ?? 5000),
  ]);
  const ownedCwd = opts.cwd
    ? null
    : await createIsolatedCwd(opts.cwdPrefix ?? "unapp-probe-");
  const cwd = opts.cwd ?? ownedCwd!.cwd;
  const maxStdout = opts.maxStdoutBytes ?? 16 * 1024;

  try {
    if (timeout.aborted) return { ok: false, reason: "timeout" };
    const handle = spawnSandboxedProcess({
      executable: opts.executable,
      args: opts.args,
      cwd,
      env: opts.env,
      signal: timeout,
      stdinMode: "close",
    });

    let stdout = "";
    let stdoutBytes = 0;
    let exceeded = false;
    let errored = false;

    handle.child.once("error", () => {
      errored = true;
    });

    handle.child.stdout.setEncoding("utf8");
    handle.child.stdout.on("data", (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk, "utf8");
      if (stdoutBytes > maxStdout) {
        exceeded = true;
        handle.kill();
        return;
      }
      stdout += chunk;
      if (opts.earlyAbort?.(stdout)) {
        handle.kill();
      }
    });

    const code = await handle.closed;
    if (timeout.aborted) return { ok: false, reason: "timeout" };
    if (errored) return { ok: false, reason: "error" };
    return {
      ok: true,
      code,
      stdout,
      stderr: handle.getStderr(),
      exceeded,
    };
  } catch {
    return { ok: false, reason: timeout.aborted ? "timeout" : "error" };
  } finally {
    await ownedCwd?.cleanup();
  }
}
