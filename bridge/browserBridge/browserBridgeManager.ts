import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ExtensionRelayServer } from "./extensionRelay.ts";
import {
  assertNotPaymentAction,
  defaultLoginUrlForPlatform,
  detectHumanHandoff,
} from "./safetyGuards.ts";
import type {
  BrowserAppPlatform,
  BrowserBridgeCommand,
  BrowserBridgeCommandResponse,
  BrowserBridgeConfig,
  BrowserBridgeExecutor,
  BrowserBridgeMode,
  BrowserExecutableInfo,
  BrowserOpenLoginResult,
  PlaywrightMcpServerConfig,
} from "./types.ts";

export type BrowserSpawnFn = (
  command: string,
  args: readonly string[],
  opts: { detached?: boolean; stdio?: "ignore" },
) => Pick<ChildProcess, "pid" | "unref">;

export type BrowserBridgeManagerOptions = {
  config?: Partial<BrowserBridgeConfig>;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  cwd?: string;
  existsSyncImpl?: (path: string) => boolean;
  mkdirSyncImpl?: (path: string, opts?: { recursive?: boolean; mode?: number }) => void;
  fetchImpl?: typeof fetch;
  spawnImpl?: BrowserSpawnFn;
  executor?: BrowserBridgeExecutor;
  extensionRelay?: ExtensionRelayServer;
};

const DEFAULT_CDP_ENDPOINT = "http://127.0.0.1:9222";
const PLAYWRIGHT_MCP_PACKAGE = "@playwright/mcp@latest";

function isPathInside(parent: string, child: string): boolean {
  const normParent = resolve(parent);
  const normChild = resolve(child);
  if (normParent === normChild) return true;
  const prefix = normParent.endsWith("/") || normParent.endsWith("\\")
    ? normParent
    : `${normParent}${process.platform === "win32" ? "\\" : "/"}`;
  return normChild.startsWith(prefix);
}

/**
 * Checks whether a candidate directory sits inside a git repository working tree
 * (so persistent browser cookies/profiles are NEVER accidentally stored inside
 * the UnApp git repository!). Temp directories used by tests are exempted.
 */
export function isInsideGitRepo(
  targetDir: string,
  existsFn: (path: string) => boolean = existsSync,
): boolean {
  const resolved = resolve(targetDir);
  const osTmp = resolve(tmpdir());
  if (isPathInside(osTmp, resolved)) {
    return false;
  }
  let cur = resolved;
  for (let i = 0; i < 25; i++) {
    if (existsFn(join(cur, ".git"))) {
      return true;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

/**
 * Resolves UnApp's managed persistent Chromium `user-data-dir` strictly inside
 * the OS user data directory (NEVER inside a git repository).
 */
export function resolveManagedProfileDir(opts: {
  profileName?: string;
  explicitProfileDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  existsSyncImpl?: (path: string) => boolean;
} = {}): string {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const existsFn = opts.existsSyncImpl ?? existsSync;
  const safeName = (opts.profileName ?? "default")
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 64) || "default";

  let candidate: string;
  if (opts.explicitProfileDir?.trim()) {
    candidate = resolve(opts.explicitProfileDir.trim());
  } else if (env.UNAPP_BROWSER_PROFILE_DIR?.trim()) {
    candidate = resolve(env.UNAPP_BROWSER_PROFILE_DIR.trim());
  } else {
    const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
    if (platform === "darwin") {
      candidate = join(
        home,
        "Library",
        "Application Support",
        "UnApp",
        "browser-profiles",
        safeName,
      );
    } else if (platform === "win32") {
      const localAppData =
        env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local");
      candidate = join(localAppData, "UnApp", "browser-profiles", safeName);
    } else {
      const xdgData =
        env.XDG_DATA_HOME?.trim() || join(home, ".local", "share");
      candidate = join(xdgData, "unapp", "browser-profiles", safeName);
    }
  }

  if (isInsideGitRepo(candidate, existsFn)) {
    throw new Error(
      `Refusing to place managed browser profile inside a git repository: "${candidate}". Use UnApp's user data directory instead.`,
    );
  }
  return candidate;
}

/**
 * Validates CDP attach endpoint URL (restricts to loopback `127.0.0.1`/`localhost`
 * by default to prevent accidental SSRF or exposing remote debugging ports).
 */
export function validateCdpEndpoint(
  rawEndpoint: string | undefined,
  opts?: { allowRemote?: boolean },
): string {
  const raw = (rawEndpoint ?? DEFAULT_CDP_ENDPOINT).trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid CDP endpoint URL: "${raw}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`CDP endpoint must use http: or https: (got "${parsed.protocol}").`);
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (!isLoopback && !opts?.allowRemote) {
    throw new Error(
      `CDP endpoint must target loopback 127.0.0.1/localhost for security (got "${host}").`,
    );
  }
  return parsed.origin;
}

/**
 * Auto-detects locally installed Chrome, Edge, Brave, or Chromium executables
 * across macOS, Windows, and Linux.
 */
export function detectSystemBrowsers(opts: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  existsSyncImpl?: (path: string) => boolean;
} = {}): BrowserExecutableInfo[] {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const existsFn = opts.existsSyncImpl ?? existsSync;
  const found: BrowserExecutableInfo[] = [];
  const seen = new Set<string>();

  const addIfExists = (
    browser: BrowserExecutableInfo["browser"],
    candidate: string,
    source: BrowserExecutableInfo["source"],
  ) => {
    if (!candidate || seen.has(candidate)) return;
    if (existsFn(candidate)) {
      seen.add(candidate);
      found.push({ browser, path: candidate, source });
    }
  };

  const envExec = env.UNAPP_BROWSER_EXECUTABLE?.trim();
  if (envExec) {
    const lower = envExec.toLowerCase();
    const browser: BrowserExecutableInfo["browser"] = lower.includes("edge")
      ? "edge"
      : lower.includes("brave")
        ? "brave"
        : lower.includes("chromium")
          ? "chromium"
          : "chrome";
    addIfExists(browser, envExec, "env");
  }

  if (platform === "darwin") {
    addIfExists(
      "chrome",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "standard-path",
    );
    addIfExists(
      "edge",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "standard-path",
    );
    addIfExists(
      "brave",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "standard-path",
    );
    addIfExists(
      "chromium",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "standard-path",
    );
  } else if (platform === "win32") {
    const programFiles = env.PROGRAMFILES || "C:\\Program Files";
    const programFilesX86 = env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA || "";
    const winCandidates: Array<[BrowserExecutableInfo["browser"], string]> = [
      ["chrome", join(programFiles, "Google", "Chrome", "Application", "chrome.exe")],
      ["chrome", join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe")],
      ...(localAppData
        ? ([
            ["chrome", join(localAppData, "Google", "Chrome", "Application", "chrome.exe")],
            ["edge", join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe")],
          ] as Array<[BrowserExecutableInfo["browser"], string]>)
        : []),
      ["edge", join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe")],
      ["edge", join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe")],
      ["brave", join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe")],
    ];
    for (const [b, p] of winCandidates) {
      addIfExists(b, p, "standard-path");
    }
  } else {
    const linuxCandidates: Array<[BrowserExecutableInfo["browser"], string]> = [
      ["chrome", "/usr/bin/google-chrome"],
      ["chrome", "/usr/bin/google-chrome-stable"],
      ["edge", "/usr/bin/microsoft-edge"],
      ["edge", "/usr/bin/microsoft-edge-stable"],
      ["chromium", "/usr/bin/chromium"],
      ["chromium", "/usr/bin/chromium-browser"],
      ["brave", "/usr/bin/brave-browser"],
    ];
    for (const [b, p] of linuxCandidates) {
      addIfExists(b, p, "standard-path");
    }
  }

  return found;
}

export class BrowserBridgeManager {
  private config: BrowserBridgeConfig;
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly cwd: string;
  private readonly existsFn: (path: string) => boolean;
  private readonly mkdirFn: (
    path: string,
    opts?: { recursive?: boolean; mode?: number },
  ) => void;
  private readonly fetchFn: typeof fetch;
  private readonly spawnFn: BrowserSpawnFn;
  private executor?: BrowserBridgeExecutor;
  private extensionRelay?: ExtensionRelayServer;

  constructor(opts: BrowserBridgeManagerOptions = {}) {
    this.env = opts.env ?? process.env;
    this.platform = opts.platform ?? process.platform;
    this.cwd = opts.cwd ?? process.cwd();
    this.existsFn = opts.existsSyncImpl ?? existsSync;
    this.mkdirFn = opts.mkdirSyncImpl ?? ((p, o) => { mkdirSync(p, o); });
    this.fetchFn = opts.fetchImpl ?? fetch;
    this.spawnFn =
      opts.spawnImpl ??
      ((command, args, spawnOpts) =>
        spawn(command, [...args], {
          detached: spawnOpts.detached ?? true,
          stdio: spawnOpts.stdio ?? "ignore",
        }));
    this.executor = opts.executor;
    this.extensionRelay = opts.extensionRelay;
    this.config = {
      mode: opts.config?.mode ?? "persistent-profile",
      profileName: opts.config?.profileName ?? "default",
      profileDir: opts.config?.profileDir,
      browserExecutable: opts.config?.browserExecutable,
      cdpEndpoint: opts.config?.cdpEndpoint,
      extensionHost: opts.config?.extensionHost ?? "127.0.0.1",
      extensionPort: opts.config?.extensionPort ?? 0,
      headless: opts.config?.headless ?? false,
    };
  }

  getMode(): BrowserBridgeMode {
    return this.config.mode;
  }

  setMode(mode: BrowserBridgeMode): void {
    this.config = { ...this.config, mode };
  }

  setCdpEndpoint(endpoint: string): void {
    const validated = validateCdpEndpoint(endpoint);
    this.config = { ...this.config, cdpEndpoint: validated };
  }

  getConfig(): Readonly<BrowserBridgeConfig> {
    return { ...this.config };
  }

  setExecutor(executor: BrowserBridgeExecutor): void {
    this.executor = executor;
  }

  getExtensionRelay(): ExtensionRelayServer | undefined {
    return this.extensionRelay;
  }

  getCompanionExtensionPath(): string {
    return resolve(this.cwd, "extensions", "unapp-browser-bridge");
  }

  resolveProfileDir(): string {
    return resolveManagedProfileDir({
      profileName: this.config.profileName,
      explicitProfileDir: this.config.profileDir,
      env: this.env,
      platform: this.platform,
      existsSyncImpl: this.existsFn,
    });
  }

  detectBrowsers(): BrowserExecutableInfo[] {
    return detectSystemBrowsers({
      env: this.env,
      platform: this.platform,
      existsSyncImpl: this.existsFn,
    });
  }

  resolveBrowserExecutable(): BrowserExecutableInfo | null {
    if (this.config.browserExecutable?.trim()) {
      return {
        browser: this.config.browserExecutable.toLowerCase().includes("edge")
          ? "edge"
          : "chrome",
        path: this.config.browserExecutable.trim(),
        source: "env",
      };
    }
    const detected = this.detectBrowsers();
    return detected[0] ?? null;
  }

  /**
   * Starts the local `127.0.0.1` Bearer-authenticated relay for Mode A
   * Chrome/Edge companion extension.
   */
  async ensureExtensionRelayStarted(): Promise<{
    url: string;
    port: number;
    pairingToken: string;
  }> {
    if (!this.extensionRelay) {
      this.extensionRelay = new ExtensionRelayServer({
        host: this.config.extensionHost ?? "127.0.0.1",
        port: this.config.extensionPort ?? 0,
      });
    }
    return this.extensionRelay.start();
  }

  async stopExtensionRelay(): Promise<void> {
    if (this.extensionRelay) {
      await this.extensionRelay.stop();
    }
  }

  /**
   * Generates a ready-to-mount Apache-2.0 `@playwright/mcp` stdio server
   * configuration for any of the 3 authenticated bridge modes:
   * - `extension`: `@playwright/mcp --extension` + UnApp companion relay metadata
   * - `persistent-profile`: `@playwright/mcp --user-data-dir <managedDir>` (never `--isolated`)
   * - `cdp-attach`: `@playwright/mcp --cdp-endpoint <loopbackEndpoint>`
   */
  buildPlaywrightMcpConfig(
    modeOverride?: BrowserBridgeMode,
  ): PlaywrightMcpServerConfig {
    const mode = modeOverride ?? this.config.mode;
    const npxCommand = this.platform === "win32" ? "npx.cmd" : "npx";
    const baseArgs = ["-y", PLAYWRIGHT_MCP_PACKAGE];

    if (mode === "extension") {
      const relayUrl = this.extensionRelay?.url ?? undefined;
      const pairingToken = this.extensionRelay?.token;
      return {
        id: "playwright-mcp-extension",
        name: "Playwright MCP (Daily Browser Extension)",
        license: "Apache-2.0",
        mode: "extension",
        transport: "stdio",
        command: npxCommand,
        args: [...baseArgs, "--extension"],
        env: {
          ...(pairingToken ? { PLAYWRIGHT_MCP_EXTENSION_TOKEN: pairingToken } : {}),
          ...(relayUrl ? { UNAPP_EXTENSION_RELAY_URL: relayUrl } : {}),
        },
        metadata: {
          extensionRelayUrl: relayUrl,
          extensionPath: this.getCompanionExtensionPath(),
          playwrightExtensionCompatible: true,
        },
      };
    }

    if (mode === "cdp-attach") {
      const cdpEndpoint = validateCdpEndpoint(this.config.cdpEndpoint);
      return {
        id: "playwright-mcp-cdp",
        name: "Playwright MCP (CDP Attach)",
        license: "Apache-2.0",
        mode: "cdp-attach",
        transport: "stdio",
        command: npxCommand,
        args: [...baseArgs, "--cdp-endpoint", cdpEndpoint],
        env: {},
        metadata: {
          cdpEndpoint,
        },
      };
    }

    // Mode B: persistent-profile (managed outside git repo)
    const profileDir = this.resolveProfileDir();
    const browserExec = this.resolveBrowserExecutable();
    const args = [...baseArgs, "--user-data-dir", profileDir];
    if (browserExec) {
      args.push("--executable-path", browserExec.path);
    }
    if (this.config.headless) {
      args.push("--headless");
    }

    return {
      id: "playwright-mcp-persistent-profile",
      name: "Playwright MCP (Managed Persistent Profile)",
      license: "Apache-2.0",
      mode: "persistent-profile",
      transport: "stdio",
      command: npxCommand,
      args,
      env: {},
      metadata: {
        profileDir,
        ...(browserExec ? { browserExecutable: browserExec.path } : {}),
      },
    };
  }

  /**
   * Probes whether a Mode C CDP remote-debugging browser is currently listening.
   */
  async probeCdpEndpoint(
    endpointOverride?: string,
    signal?: AbortSignal,
  ): Promise<{
    reachable: boolean;
    endpoint: string;
    browserVersion?: string;
    webSocketDebuggerUrl?: string;
    error?: string;
  }> {
    const endpoint = validateCdpEndpoint(endpointOverride ?? this.config.cdpEndpoint);
    try {
      const res = await this.fetchFn(`${endpoint}/json/version`, {
        method: "GET",
        redirect: "error",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(3000)])
          : AbortSignal.timeout(3000),
      });
      if (!res.ok) {
        return {
          reachable: false,
          endpoint,
          error: `CDP endpoint returned HTTP ${res.status}`,
        };
      }
      const data = (await res.json()) as Record<string, unknown>;
      return {
        reachable: true,
        endpoint,
        browserVersion:
          typeof data.Browser === "string" ? data.Browser : undefined,
        webSocketDebuggerUrl:
          typeof data.webSocketDebuggerUrl === "string"
            ? data.webSocketDebuggerUrl
            : undefined,
      };
    } catch (err) {
      return {
        reachable: false,
        endpoint,
        error: err instanceof Error ? err.message : "Failed to connect to CDP endpoint.",
      };
    }
  }

  /**
   * One-click visible browser login helper (`app_browser_open_login`).
   * - Mode B (`persistent-profile`): launches Chrome/Edge/Chromium with
   *   `--user-data-dir=<managedDir>` directly to the platform login page so the
   *   user scans QR / logs in once and persists cookies across all future runs.
   * - Mode A (`extension`): opens a foreground tab in the user's daily browser
   *   via the companion extension relay (or returns clear instructions).
   * - Mode C (`cdp-attach`): verifies the CDP endpoint and returns guidance.
   */
  async openLoginWindow(opts: {
    platform: BrowserAppPlatform;
    url?: string;
    mode?: BrowserBridgeMode;
    signal?: AbortSignal;
  }): Promise<BrowserOpenLoginResult> {
    const mode = opts.mode ?? this.config.mode;
    const loginUrl = opts.url?.trim() || defaultLoginUrlForPlatform(opts.platform);
    if (!/^https?:\/\//i.test(loginUrl)) {
      throw new Error(`Invalid login URL "${loginUrl}". Expected http(s) URL.`);
    }

    if (mode === "extension") {
      if (this.extensionRelay && this.extensionRelay.listSessions().length > 0) {
        await this.extensionRelay.executeCommand(
          {
            id: `open-login-${Date.now()}`,
            type: "open_tab",
            platform: opts.platform,
            url: loginUrl,
            payload: { active: true },
            createdAt: new Date().toISOString(),
          },
          opts.signal,
        );
        return {
          ok: true,
          mode: "extension",
          platform: opts.platform,
          loginUrl,
          instructions: `Opened ${loginUrl} in your daily browser via the UnApp companion extension. Please complete sign-in there.`,
          instructionsZh: `已通过 UnApp 伴侣扩展在您的日常浏览器中打开 ${loginUrl}，请在浏览器标签页中完成登录。`,
        };
      }
      return {
        ok: false,
        mode: "extension",
        platform: opts.platform,
        loginUrl,
        instructions: `Companion extension is not yet connected. Load "${this.getCompanionExtensionPath()}" in Chrome/Edge and pair it, then open ${loginUrl}.`,
        instructionsZh: `伴侣扩展尚未连接。请先在 Chrome/Edge 加载 "${this.getCompanionExtensionPath()}" 并完成配对，然后打开 ${loginUrl} 登录。`,
      };
    }

    if (mode === "cdp-attach") {
      const probe = await this.probeCdpEndpoint(undefined, opts.signal);
      return {
        ok: probe.reachable,
        mode: "cdp-attach",
        platform: opts.platform,
        loginUrl,
        cdpEndpoint: probe.endpoint,
        instructions: probe.reachable
          ? `Connected to browser at ${probe.endpoint} (${probe.browserVersion ?? "Chromium"}). Open ${loginUrl} in that window to sign in.`
          : `No debug browser listening at ${probe.endpoint}. Launch Chrome/Edge with "--remote-debugging-port=9222" and sign in at ${loginUrl}.`,
        instructionsZh: probe.reachable
          ? `已连接到调试浏览器 ${probe.endpoint}（${probe.browserVersion ?? "Chromium"}），请在该窗口打开 ${loginUrl} 完成登录。`
          : `未在 ${probe.endpoint} 检测到调试端口。请使用 "--remote-debugging-port=9222" 启动 Chrome/Edge 后打开 ${loginUrl} 登录。`,
      };
    }

    // Mode B: persistent-profile
    const profileDir = this.resolveProfileDir();
    this.mkdirFn(profileDir, { recursive: true, mode: 0o700 });
    const browserExec = this.resolveBrowserExecutable();
    if (!browserExec) {
      return {
        ok: false,
        mode: "persistent-profile",
        platform: opts.platform,
        loginUrl,
        profileDir,
        instructions:
          "No Chrome, Edge, Brave, or Chromium executable was detected. Set UNAPP_BROWSER_EXECUTABLE or install Chrome/Edge.",
        instructionsZh:
          "未检测到本机安装的 Chrome / Edge / Chromium。请安装浏览器或通过 UNAPP_BROWSER_EXECUTABLE 指定可执行路径。",
      };
    }

    const args = [
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--new-window",
      loginUrl,
    ];
    const child = this.spawnFn(browserExec.path, args, {
      detached: true,
      stdio: "ignore",
    });
    if (typeof child.unref === "function") {
      child.unref();
    }

    return {
      ok: true,
      mode: "persistent-profile",
      platform: opts.platform,
      loginUrl,
      profileDir,
      browserExecutable: browserExec.path,
      pid: child.pid,
      instructions: `Opened visible ${browserExec.browser} login window using managed profile "${profileDir}". Scan QR / log in once at ${loginUrl} and your session will persist automatically.`,
      instructionsZh: `已使用独立持久化 Profile（${profileDir}）打开可见 ${browserExec.browser} 登录窗口，请在 ${loginUrl} 扫码登录一次，后续即可长期免扫码复用登录态。`,
    };
  }

  /**
   * Executes a structured browser command through the active executor (custom
   * executor or live ExtensionRelayServer), enforcing BOTH the Hard Payment
   * Blocker (before execution) and Login/CAPTCHA Human Handoff detection (after
   * execution).
   */
  async execute(
    command: BrowserBridgeCommand,
    signal?: AbortSignal,
  ): Promise<BrowserBridgeCommandResponse> {
    assertNotPaymentAction({
      action: command.type,
      url: command.url,
      payload: command.payload,
      isMutating:
        command.type !== "ping" &&
        command.type !== "list_tabs" &&
        command.type !== "extract_page" &&
        command.type !== "search_platform" &&
        command.type !== "xhs_search_notes" &&
        command.type !== "ecommerce_extract_product",
    });

    const activeExecutor =
      this.executor ??
      (this.config.mode === "extension" ? this.extensionRelay : undefined);

    if (!activeExecutor) {
      throw new Error(
        `No active BrowserBridgeExecutor attached for mode "${this.config.mode}". Mount the generated @playwright/mcp config or connect the companion extension relay.`,
      );
    }

    const response = await activeExecutor.executeCommand(command, signal);

    if (!response.handoff && response.pageSnapshot) {
      const handoff = detectHumanHandoff(response.pageSnapshot, command.platform);
      if (handoff) {
        return {
          ...response,
          ok: false,
          handoff,
        };
      }
    }

    return response;
  }

  getStatusSummary() {
    const detectedBrowsers = this.detectBrowsers();
    let profileDir: string | undefined;
    try {
      profileDir = this.resolveProfileDir();
    } catch {
      profileDir = undefined;
    }
    return {
      mode: this.config.mode,
      profileDir,
      detectedBrowsers,
      companionExtensionPath: this.getCompanionExtensionPath(),
      extensionRelay: this.extensionRelay
        ? {
            running: this.extensionRelay.url !== null,
            url: this.extensionRelay.url,
            connectedSessions: this.extensionRelay.listSessions(),
          }
        : { running: false, url: null, connectedSessions: [] },
      mcpConfigs: {
        extension: this.buildPlaywrightMcpConfig("extension"),
        persistentProfile: profileDir
          ? this.buildPlaywrightMcpConfig("persistent-profile")
          : null,
        cdpAttach: this.buildPlaywrightMcpConfig("cdp-attach"),
      },
    };
  }
}
