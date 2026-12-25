import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
} from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { Failure } from "../src/protocol.ts";

export type SandboxedEnvironment = {
  HOME: string;
  PATH: string;
  LANG: string;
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
  const home = opts.home ?? homedir();
  const nodeBin = dirname(execPath);

  const pathParts: string[] = [nodeBin];
  const exeDir = dirname(executable);
  if (exeDir && exeDir !== "." && !pathParts.includes(exeDir)) {
    pathParts.push(exeDir);
  }
  const localBin = join(home, ".local", "bin");
  if (!pathParts.includes(localBin)) pathParts.push(localBin);

  if (platform === "darwin") {
    for (const extra of ["/opt/homebrew/bin", "/usr/local/bin"]) {
      if (!pathParts.includes(extra)) pathParts.push(extra);
    }
  } else {
    for (const extra of ["/usr/local/bin"]) {
      if (!pathParts.includes(extra)) pathParts.push(extra);
    }
  }
  for (const sys of ["/usr/bin", "/bin"]) {
    if (!pathParts.includes(sys)) pathParts.push(sys);
  }

  return {
    HOME: home,
    PATH: pathParts.join(":"),
    LANG: "en_US.UTF-8",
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
  const execPath = opts.execPath ?? process.execPath;
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const exists = opts.exists ?? existsSync;

  const trimmed = binary.trim();
  if (!trimmed) return null;

  if (isAbsolute(trimmed)) {
    return exists(trimmed) ? trimmed : null;
  }

  const dirs: string[] = [join(home, ".local", "bin"), dirname(execPath)];
  if (platform === "darwin") {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  } else {
    dirs.push("/usr/local/bin", "/usr/bin");
  }
  for (const part of (env.PATH ?? "").split(delimiter)) {
    const dir = part.trim();
    if (dir && !dirs.includes(dir)) dirs.push(dir);
  }

  for (const dir of dirs) {
    const candidate = join(dir, trimmed);
    if (exists(candidate)) return candidate;
  }
  return null;
}

export function killProcessGroup(child: ChildProcess | null | undefined): void {
  if (!child) return;
  if (child.pid && child.exitCode === null && child.signalCode === null) {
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
  const child = spawn(opts.executable, [...opts.args], {
    cwd: opts.cwd,
    env: opts.env,
    detached: true,
    shell: false,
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
