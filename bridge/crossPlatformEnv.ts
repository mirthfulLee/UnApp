import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir, networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import path from "node:path";

export type CompanionAddressKind = "lan" | "tailscale";

export type CompanionAddress = {
  id: string;
  kind: CompanionAddressKind;
  interfaceName: string;
  ip: string;
  port: number;
  url: string;
};

export type DiscoverAddressesOptions = {
  interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>;
  platform?: NodeJS.Platform;
  scheme?: "http" | "https";
};

const VIRTUAL_INTERFACE_PATTERNS: readonly RegExp[] = [
  /vethernet/i,
  /hyper-?v/i,
  /\bwsl\b/i,
  /^docker\d*$/i,
  /^br-[a-z0-9]+$/i,
  /^veth[a-z0-9_-]*$/i,
  /^vboxnet\d*$/i,
  /^vmnet\d*$/i,
  /^virbr\d*$/i,
  /^cni\d*$/i,
  /^flannel/i,
  /^podman/i,
  /^bridge\d*$/i,
  /^anpi\d*$/i,
  /^awdl\d*$/i,
  /^llw\d*$/i,
  /^lo\d*$/i,
  /loopback/i,
  /pseudo/i,
  /teredo/i,
  /isatap/i,
  /bluetooth/i,
  /蓝牙/,
  /virtualbox/i,
  /vmware/i,
  /parallels/i,
  /zerotier/i,
];

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) {
    return null;
  }
  const nums = parts.map(Number) as [number, number, number, number];
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return nums;
}

export function isLinkLocalIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  return octets[0] === 169 && octets[1] === 254;
}

export function isLoopbackIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  return octets[0] === 127 || (octets[0] === 0 && octets[1] === 0 && octets[2] === 0 && octets[3] === 0);
}

export function isTailscaleIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  // 100.64.0.0/10
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

export function isPrivateLanIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  const [a, b] = octets;
  if (a === 192 && b === 168) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function isVirtualBridgeInterfaceName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  return VIRTUAL_INTERFACE_PATTERNS.some((re) => re.test(trimmed));
}

function scoreInterface(kind: CompanionAddressKind, ifaceName: string): number {
  const lower = ifaceName.trim().toLowerCase();
  if (kind === "tailscale") {
    if (lower.includes("tailscale")) return 100;
    if (/^utun\d+$/.test(lower)) return 110;
    return 120;
  }
  // Prefer primary Wi-Fi / LAN adapters first
  if (lower === "en0" || lower === "wi-fi" || lower === "wifi" || lower === "wlan" || /^wlan\d*$/.test(lower) || /^wlp/.test(lower)) {
    return 10;
  }
  if (lower === "en1" || lower === "ethernet" || lower === "以太网" || /^eth\d*$/.test(lower) || /^enp/.test(lower)) {
    return 20;
  }
  if (/wi-?fi|wireless|wlan|无线/i.test(lower)) return 25;
  if (/ethernet|以太网|^en\d+$/i.test(lower)) return 30;
  return 50;
}

/**
 * Discovers phone-reachable LAN and Tailscale IPv4 addresses across macOS, Windows, and Linux.
 * Automatically filters loopback, link-local (169.254.x.x), and local virtual bridge adapters
 * (WSL, Hyper-V, Docker, VirtualBox, VMware, etc.).
 */
export function discoverCompanionAddresses(
  port: number,
  opts: DiscoverAddressesOptions = {},
): CompanionAddress[] {
  const ifaces = opts.interfaces ?? networkInterfaces();
  const scheme = opts.scheme ?? "http";
  const seenIps = new Set<string>();
  const results: CompanionAddress[] = [];

  for (const [ifaceName, entries] of Object.entries(ifaces)) {
    if (!entries || entries.length === 0) continue;
    const isNamedTailscale = /tailscale/i.test(ifaceName);
    const isUtun = /^utun\d*$/i.test(ifaceName.trim());
    const isVirtual = !isNamedTailscale && isVirtualBridgeInterfaceName(ifaceName);

    for (const entry of entries) {
      if (!entry || entry.internal) continue;
      const family = String(entry.family);
      if (family !== "IPv4" && family !== "4") continue;
      const ip = entry.address?.trim();
      if (!ip || seenIps.has(ip)) continue;
      if (isLoopbackIpv4(ip) || isLinkLocalIpv4(ip)) continue;

      let kind: CompanionAddressKind | null = null;
      if (isTailscaleIpv4(ip) || (isNamedTailscale && parseIpv4Octets(ip) !== null)) {
        kind = "tailscale";
      } else if (!isVirtual && !isUtun && isPrivateLanIpv4(ip)) {
        kind = "lan";
      }
      if (!kind) continue;

      seenIps.add(ip);
      results.push({
        id: `${kind}:${ip}`,
        kind,
        interfaceName: ifaceName,
        ip,
        port,
        url: `${scheme}://${ip}:${port}`,
      });
    }
  }

  results.sort((a, b) => {
    const scoreDiff =
      scoreInterface(a.kind, a.interfaceName) -
      scoreInterface(b.kind, b.interfaceName);
    if (scoreDiff !== 0) return scoreDiff;
    return a.ip.localeCompare(b.ip);
  });

  return results;
}

export type DesktopEnvOptions = {
  platform?: NodeJS.Platform;
  home?: string;
  execPath?: string;
  exists?: (p: string) => boolean;
  readdir?: (p: string) => string[];
  probeLoginShell?: boolean;
};

function pathApiFor(platform: NodeJS.Platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function getEnvInsensitive(
  env: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (env[key] !== undefined) return env[key];
  if (platform !== "win32") return undefined;
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function collectVersionedBinDirs(
  baseDir: string,
  suffixParts: readonly string[],
  p: typeof path.posix,
  exists: (target: string) => boolean,
  readdir: (target: string) => string[],
): string[] {
  if (!exists(baseDir)) return [];
  try {
    const entries = readdir(baseDir)
      .filter((name) => Boolean(name) && !name.startsWith("."))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const out: string[] = [];
    for (const ver of entries.slice(0, 6)) {
      const candidate = p.join(baseDir, ver, ...suffixParts);
      if (exists(candidate)) out.push(candidate);
    }
    return out;
  } catch {
    return [];
  }
}

let cachedDarwinLoginPath: string | null | undefined;

function probeDarwinLoginShellPath(): string | null {
  if (cachedDarwinLoginPath !== undefined) return cachedDarwinLoginPath;
  const shell = process.env.SHELL?.trim() || "/bin/zsh";
  try {
    const out = execFileSync(shell, ["-lc", 'printf "%s" "$PATH"'], {
      timeout: 700,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    cachedDarwinLoginPath = out || null;
  } catch {
    cachedDarwinLoginPath = null;
  }
  return cachedDarwinLoginPath;
}

function pushUniquePath(
  list: string[],
  seen: Set<string>,
  dir: string | undefined,
  platform: NodeJS.Platform,
): void {
  const trimmed = dir?.trim();
  if (!trimmed) return;
  const key = platform === "win32" ? trimmed.toLowerCase() : trimmed;
  if (seen.has(key)) return;
  seen.add(key);
  list.push(trimmed);
}

/**
 * Builds an enriched child-process environment suitable for GUI-launched desktop apps
 * on macOS (Finder/LaunchAgent minimal PATH) and Windows (%APPDATA%\npm, %LOCALAPPDATA%\Programs, etc.).
 */
export function buildDesktopChildEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  opts: DesktopEnvOptions = {},
): NodeJS.ProcessEnv {
  const platform = opts.platform ?? process.platform;
  const p = pathApiFor(platform);
  const exists = opts.exists ?? existsSync;
  const readdir = opts.readdir ?? ((d: string) => readdirSync(d));
  const envCopy: NodeJS.ProcessEnv = { ...baseEnv };
  const home =
    opts.home ??
    (platform === "win32"
      ? getEnvInsensitive(baseEnv, "USERPROFILE", platform) || homedir()
      : baseEnv.HOME?.trim() || homedir());
  const execPath = opts.execPath ?? process.execPath;

  const currentPath =
    getEnvInsensitive(baseEnv, "PATH", platform) ?? "";
  const parts: string[] = [];
  const seen = new Set<string>();
  const add = (dir?: string) => pushUniquePath(parts, seen, dir, platform);

  if (execPath) {
    const nodeDir = p.dirname(execPath);
    if (nodeDir && nodeDir !== ".") add(nodeDir);
  }

  if (platform === "darwin") {
    add("/opt/homebrew/bin");
    add("/opt/homebrew/sbin");
    add("/usr/local/bin");
    add(p.join(home, ".local", "bin"));
    add(p.join(home, ".npm-global", "bin"));
    add(p.join(home, ".cargo", "bin"));
    add(p.join(home, ".volta", "bin"));

    for (const dir of collectVersionedBinDirs(
      p.join(home, ".nvm", "versions", "node"),
      ["bin"],
      p,
      exists,
      readdir,
    )) {
      add(dir);
    }
    for (const dir of collectVersionedBinDirs(
      p.join(home, ".fnm", "node-versions"),
      ["installation", "bin"],
      p,
      exists,
      readdir,
    )) {
      add(dir);
    }

    for (const entry of currentPath.split(p.delimiter)) add(entry);

    // Optional short-timeout login-shell PATH probe when launched from macOS GUI with minimal PATH
    const looksMinimalGuiPath =
      currentPath.length === 0 ||
      currentPath.split(":").every((seg) => /^\/(?:usr\/)?s?bin$/.test(seg.trim()));
    if (
      opts.probeLoginShell === true ||
      (opts.probeLoginShell === undefined &&
        process.platform === "darwin" &&
        !opts.platform &&
        looksMinimalGuiPath)
    ) {
      const loginPath = probeDarwinLoginShellPath();
      if (loginPath) {
        for (const entry of loginPath.split(":")) add(entry);
      }
    }

    add("/usr/bin");
    add("/bin");
    add("/usr/sbin");
    add("/sbin");
    envCopy.HOME = home;
    envCopy.PATH = parts.join(":");
  } else if (platform === "win32") {
    const appData =
      getEnvInsensitive(baseEnv, "APPDATA", platform) ||
      p.join(home, "AppData", "Roaming");
    const localAppData =
      getEnvInsensitive(baseEnv, "LOCALAPPDATA", platform) ||
      p.join(home, "AppData", "Local");
    const programFiles =
      getEnvInsensitive(baseEnv, "ProgramFiles", platform) || "C:\\Program Files";

    add(p.join(appData, "npm"));
    add(p.join(localAppData, "Programs"));
    add(p.join(localAppData, "Volta", "bin"));
    add(p.join(home, ".local", "bin"));
    add(p.join(home, ".cargo", "bin"));
    add(p.join(programFiles, "nodejs"));

    for (const entry of currentPath.split(p.delimiter)) add(entry);

    const joined = parts.join(";");
    envCopy.PATH = joined;
    if ("Path" in envCopy) envCopy.Path = joined;
    envCopy.USERPROFILE = home;
    if (!getEnvInsensitive(envCopy, "APPDATA", platform)) {
      envCopy.APPDATA = appData;
    }
    if (!getEnvInsensitive(envCopy, "LOCALAPPDATA", platform)) {
      envCopy.LOCALAPPDATA = localAppData;
    }
    if (!getEnvInsensitive(envCopy, "PATHEXT", platform)) {
      envCopy.PATHEXT = ".COM;.EXE;.BAT;.CMD";
    }
  } else {
    add(p.join(home, ".local", "bin"));
    add(p.join(home, ".npm-global", "bin"));
    add(p.join(home, ".cargo", "bin"));
    add(p.join(home, ".volta", "bin"));
    add("/usr/local/bin");
    for (const entry of currentPath.split(p.delimiter)) add(entry);
    add("/usr/bin");
    add("/bin");
    envCopy.HOME = home;
    envCopy.PATH = parts.join(":");
  }

  return envCopy;
}

export type ResolveCliOptions = DesktopEnvOptions & {
  pathext?: string;
};

const WINDOWS_DEFAULT_PATHEXT = [".exe", ".cmd", ".bat", ".com"];

function resolveWindowsExtensions(
  env: NodeJS.ProcessEnv,
  explicitPathext?: string,
): string[] {
  const raw =
    explicitPathext ??
    getEnvInsensitive(env, "PATHEXT", "win32") ??
    ".EXE;.CMD;.BAT;.COM";
  const parsed = raw
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext.startsWith(".") && ext.length > 1);
  const out: string[] = [];
  for (const ext of parsed) {
    if (!out.includes(ext)) out.push(ext);
  }
  for (const fallback of WINDOWS_DEFAULT_PATHEXT) {
    if (!out.includes(fallback)) out.push(fallback);
  }
  return out;
}

function isAbsoluteForPlatform(target: string, platform: NodeJS.Platform): boolean {
  if (platform === "win32") {
    return /^[a-zA-Z]:[\\/]/.test(target) || target.startsWith("\\\\");
  }
  return target.startsWith("/");
}

/**
 * Resolves a local CLI command (e.g. `codex`, `claude`, `agy`) across macOS, Windows, and Linux.
 * On Windows, honors PATHEXT (`.exe`, `.cmd`, `.bat`, `.com`) automatically without hardcoded suffixes.
 */
export function resolveCliExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  opts: ResolveCliOptions = {},
): string | null {
  const trimmed = command.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return null;

  const platform = opts.platform ?? process.platform;
  const p = pathApiFor(platform);
  const exists = opts.exists ?? existsSync;
  const enrichedEnv = buildDesktopChildEnv(env, {
    ...opts,
    platform,
    exists,
    probeLoginShell: opts.probeLoginShell ?? false,
  });

  const winExts =
    platform === "win32"
      ? resolveWindowsExtensions(enrichedEnv, opts.pathext)
      : [];
  const lowerCmd = trimmed.toLowerCase();
  const hasKnownWinExt =
    platform === "win32" && winExts.some((ext) => lowerCmd.endsWith(ext));

  if (isAbsoluteForPlatform(trimmed, platform)) {
    if (exists(trimmed)) return trimmed;
    if (platform === "win32" && !hasKnownWinExt) {
      for (const ext of winExts) {
        const candidate = trimmed + ext;
        if (exists(candidate)) return candidate;
      }
    }
    return null;
  }

  const searchPath = getEnvInsensitive(enrichedEnv, "PATH", platform) ?? "";
  const dirs = searchPath
    .split(p.delimiter)
    .map((d) => d.trim())
    .filter(Boolean);

  for (const dir of dirs) {
    if (platform === "win32") {
      if (hasKnownWinExt) {
        const direct = p.join(dir, trimmed);
        if (exists(direct)) return direct;
      } else {
        for (const ext of winExts) {
          const withExt = p.join(dir, trimmed + ext);
          if (exists(withExt)) return withExt;
        }
        const bare = p.join(dir, trimmed);
        if (exists(bare)) return bare;
      }
    } else {
      const candidate = p.join(dir, trimmed);
      if (exists(candidate)) return candidate;
    }
  }

  return null;
}

export function isWindowsBatchExecutable(executable: string): boolean {
  return /\.(cmd|bat)$/i.test(executable.trim());
}

/**
 * Escapes a single argument for safe invocation through Windows `cmd.exe /d /s /c`.
 * Rejects embedded NUL/CR/LF to prevent command-line injection.
 */
export function escapeWindowsCmdArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error("invalid_windows_cmd_arg");
  }
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, "$1$1")
    .replace(/%/g, "%%")
    .replace(/!/g, "^!");
  const quoted = `"${escaped}"`;
  return quoted.replace(/[&|<>^()]/g, "^$&");
}

export function prepareWindowsBatchSpawn(
  executable: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): {
  command: string;
  args: string[];
  windowsVerbatimArguments: boolean;
} {
  const comspec =
    getEnvInsensitive(env, "ComSpec", "win32")?.trim() || "cmd.exe";
  const line = [executable, ...args].map(escapeWindowsCmdArg).join(" ");
  return {
    command: comspec,
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

// ==================== Cross-Platform Path Authorization Boundary ====================

const CROSS_PLATFORM_SENSITIVE_SEGMENTS = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  ".config",
  ".kube",
  ".docker",
  ".codex",
  ".git",
]);

const POSIX_BLOCKED_SYSTEM_DIRS = [
  "/etc",
  "/private/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/System",
  "/Library",
  "/proc",
  "/sys",
  "/dev",
  "/root",
  "/var/db",
  "/private/var/db",
  "/var/root",
  "/private/var/root",
];

const WIN32_BLOCKED_SYSTEM_SUFFIXES = [
  "\\windows",
  "\\program files",
  "\\program files (x86)",
  "\\programdata",
  "\\system volume information",
  "\\$recycle.bin",
];

const POSIX_HOME_SENSITIVE_SUBDIRS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".config",
  ".kube",
  ".docker",
  ".npm",
  ".codex",
  "Library/Keychains",
  "Library/Application Support",
];

const WIN32_HOME_SENSITIVE_SUBDIRS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".config",
  ".kube",
  ".docker",
  ".npm",
  ".codex",
  "AppData\\Roaming\\unapp",
  "AppData\\Local\\Microsoft\\Credentials",
  "AppData\\Roaming\\Microsoft\\Credentials",
  "AppData\\Roaming\\Microsoft\\Protect",
];

function normalizeForCompare(target: string, platform: NodeJS.Platform): string {
  const p = pathApiFor(platform);
  const normalized = p.normalize(target);
  const root = p.parse(normalized).root;
  const trimmed =
    normalized.length > root.length
      ? normalized.replace(/[\\/]+$/, "")
      : normalized;
  return platform === "win32" ? trimmed.toLowerCase() : trimmed;
}

export function isSameOrInsideCrossPlatform(
  parent: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const p = pathApiFor(platform);
  const normParent = normalizeForCompare(parent, platform);
  const normCandidate = normalizeForCompare(candidate, platform);
  if (normCandidate === normParent) return true;
  if (platform === "win32") {
    const parentRoot = p.parse(normParent).root;
    const candRoot = p.parse(normCandidate).root;
    if (parentRoot !== candRoot) return false;
  }
  const sepChar = platform === "win32" ? "\\" : "/";
  const prefix = normParent.endsWith(sepChar) ? normParent : normParent + sepChar;
  return normCandidate.startsWith(prefix);
}

export type PathPolicyResult =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * Pure cross-platform directory authorization policy validator.
 * Works identically on macOS/Linux POSIX paths and Windows drive-letter paths (e.g. C:\Users\Alice\Notes vs D:\Other).
 */
export function checkLocalFilesPathPolicy(
  realPath: string,
  opts: {
    platform?: NodeJS.Platform;
    home?: string;
    tempDir?: string;
  } = {},
): PathPolicyResult {
  const platform = opts.platform ?? process.platform;
  const p = pathApiFor(platform);
  const normalized = p.normalize(realPath);
  const parsed = p.parse(normalized);

  if (
    normalizeForCompare(normalized, platform) ===
    normalizeForCompare(parsed.root, platform)
  ) {
    return {
      ok: false,
      reason: "Blocked: filesystem root cannot be used as local-files root.",
    };
  }

  const insideTmp = Boolean(
    opts.tempDir && isSameOrInsideCrossPlatform(opts.tempDir, normalized, platform),
  );

  const segments = normalized.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    if (CROSS_PLATFORM_SENSITIVE_SEGMENTS.has(seg.toLowerCase())) {
      return {
        ok: false,
        reason: `Blocked: sensitive directory "${seg}" cannot be exposed as local-files root.`,
      };
    }
  }

  if (opts.home) {
    const normHome = normalizeForCompare(opts.home, platform);
    const normPath = normalizeForCompare(normalized, platform);
    if (normPath === normHome) {
      return {
        ok: false,
        reason:
          "Blocked: home directory root (~) is too broad; select a dedicated workspace subfolder.",
      };
    }
    const subdirs =
      platform === "win32"
        ? WIN32_HOME_SENSITIVE_SUBDIRS
        : POSIX_HOME_SENSITIVE_SUBDIRS;
    for (const relSub of subdirs) {
      const candidate = p.resolve(opts.home, relSub);
      if (isSameOrInsideCrossPlatform(candidate, normalized, platform)) {
        return {
          ok: false,
          reason:
            "Blocked: user credential or configuration directory cannot be exposed.",
        };
      }
    }
  }

  if (!insideTmp) {
    if (platform === "win32") {
      const normLower = normalizeForCompare(normalized, "win32");
      const drivePrefix = parsed.root.replace(/\\$/, "").toLowerCase();
      for (const suffix of WIN32_BLOCKED_SYSTEM_SUFFIXES) {
        const sysDir = drivePrefix + suffix;
        if (isSameOrInsideCrossPlatform(sysDir, normLower, "win32")) {
          return {
            ok: false,
            reason:
              "Blocked: system directory cannot be exposed as local-files root.",
          };
        }
      }
    } else {
      for (const sysDir of POSIX_BLOCKED_SYSTEM_DIRS) {
        if (isSameOrInsideCrossPlatform(sysDir, normalized, platform)) {
          return {
            ok: false,
            reason:
              "Blocked: system directory cannot be exposed as local-files root.",
          };
        }
      }
    }
  }

  return { ok: true };
}
