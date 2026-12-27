import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import type { NetworkInterfaceInfo } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildDesktopChildEnv,
  checkLocalFilesPathPolicy,
  discoverCompanionAddresses,
  escapeWindowsCmdArg,
  isSameOrInsideCrossPlatform,
  isWindowsBatchExecutable,
  prepareWindowsBatchSpawn,
  resolveCliExecutable,
} from "../bridge/crossPlatformEnv.ts";
import { encodeQrMatrix, renderQrSvg } from "../bridge/qrSvg.ts";
import {
  COMPANION_COOKIE_NAME,
  DynamicCompanionServer,
  MobileCompanionManager,
  isValidCompanionPort,
} from "../bridge/mobileCompanion.ts";
import {
  readMobileCompanionConfig,
  writeMobileCompanionConfig,
} from "../bridge/runtimeConfig.ts";
import {
  buildSandboxedEnv,
  locateLocalBinary,
} from "../bridge/sandboxRunner.ts";

function fakeIface(
  address: string,
  internal = false,
  family: "IPv4" | "IPv6" = "IPv4",
): NetworkInterfaceInfo {
  return {
    address,
    netmask: family === "IPv4" ? "255.255.255.0" : "ffff:ffff:ffff:ffff::",
    family,
    mac: "00:11:22:33:44:55",
    internal,
    cidr: family === "IPv4" ? `${address}/24` : `${address}/64`,
  } as NetworkInterfaceInfo;
}

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status === 401 || res.status === 403) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

test("Phase 13A crossPlatformEnv: macOS & Windows LAN/Tailscale discovery filters virtual bridges and sorts cleanly", () => {
  const macIfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = {
    lo0: [fakeIface("127.0.0.1", true)],
    en0: [fakeIface("192.168.1.42")],
    en1: [fakeIface("10.0.0.18")],
    utun4: [fakeIface("100.88.14.9")],
    utun5: [fakeIface("169.254.10.2")],
    bridge100: [fakeIface("192.168.64.1")],
    anpi0: [fakeIface("169.254.99.1")],
    docker0: [fakeIface("172.17.0.1")],
    vboxnet0: [fakeIface("192.168.56.1")],
  };

  const macFound = discoverCompanionAddresses(4218, {
    interfaces: macIfaces,
    platform: "darwin",
  });
  assert.deepEqual(
    macFound.map((a) => ({ kind: a.kind, iface: a.interfaceName, ip: a.ip })),
    [
      { kind: "lan", iface: "en0", ip: "192.168.1.42" },
      { kind: "lan", iface: "en1", ip: "10.0.0.18" },
      { kind: "tailscale", iface: "utun4", ip: "100.88.14.9" },
    ],
  );
  assert.equal(macFound[0].url, "http://192.168.1.42:4218");

  const winIfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = {
    "Loopback Pseudo-Interface 1": [fakeIface("127.0.0.1", true)],
    "vEthernet (WSL (Hyper-V firewall))": [fakeIface("172.24.160.1")],
    "vEthernet (Default Switch)": [fakeIface("172.28.112.1")],
    "VMware Network Adapter VMnet8": [fakeIface("192.168.211.1")],
    "Bluetooth Network Connection": [fakeIface("169.254.12.34")],
    "以太网": [fakeIface("192.168.31.100")],
    "Wi-Fi": [fakeIface("192.168.31.88")],
    Tailscale: [fakeIface("100.101.202.5")],
  };

  const winFound = discoverCompanionAddresses(4329, {
    interfaces: winIfaces,
    platform: "win32",
  });
  assert.deepEqual(
    winFound.map((a) => ({ kind: a.kind, iface: a.interfaceName, ip: a.ip })),
    [
      { kind: "lan", iface: "Wi-Fi", ip: "192.168.31.88" },
      { kind: "lan", iface: "以太网", ip: "192.168.31.100" },
      { kind: "tailscale", iface: "Tailscale", ip: "100.101.202.5" },
    ],
  );
  assert.equal(winFound[2].url, "http://100.101.202.5:4329");
});

test("Phase 13A crossPlatformEnv: macOS GUI PATH, Windows PATHEXT CLI lookup, batch arg escaping, and dual-platform directory boundary policy", () => {
  // 1. macOS Finder/GUI PATH augmentation (Homebrew + nvm + .local/bin)
  const macFs = new Set([
    "/Users/alice/.nvm/versions/node",
    "/Users/alice/.nvm/versions/node/v24.1.0/bin",
    "/opt/homebrew/bin/codex",
  ]);
  const macEnv = buildDesktopChildEnv(
    { PATH: "/usr/bin:/bin", HOME: "/Users/alice" },
    {
      platform: "darwin",
      home: "/Users/alice",
      execPath: "/Users/alice/.nvm/versions/node/v24.1.0/bin/node",
      exists: (p) => macFs.has(p),
      readdir: (d) => (d.endsWith("versions/node") ? ["v20.11.0", "v24.1.0"] : []),
      probeLoginShell: false,
    },
  );
  assert.ok(macEnv.PATH?.includes("/opt/homebrew/bin"));
  assert.ok(macEnv.PATH?.includes("/Users/alice/.local/bin"));
  assert.ok(macEnv.PATH?.includes("/Users/alice/.nvm/versions/node/v24.1.0/bin"));

  const resolvedMacCodex = resolveCliExecutable(
    "codex",
    { PATH: "/usr/bin:/bin" },
    {
      platform: "darwin",
      home: "/Users/alice",
      execPath: "/usr/local/bin/node",
      exists: (p) => p === "/opt/homebrew/bin/codex",
      probeLoginShell: false,
    },
  );
  assert.equal(resolvedMacCodex, "/opt/homebrew/bin/codex");

  // 2. Windows %APPDATA%\npm + PATHEXT (.exe / .cmd / .bat) resolution
  const winFs = new Set([
    "C:\\Users\\Alice\\AppData\\Roaming\\npm\\codex.cmd",
    "C:\\Users\\Alice\\AppData\\Local\\Programs\\claude.exe",
    "C:\\Users\\Alice\\.local\\bin\\agy.bat",
  ]);
  const winBaseEnv: NodeJS.ProcessEnv = {
    USERPROFILE: "C:\\Users\\Alice",
    APPDATA: "C:\\Users\\Alice\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local",
    PATH: "C:\\Windows\\System32",
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
  };
  const winCodex = resolveCliExecutable("codex", winBaseEnv, {
    platform: "win32",
    home: "C:\\Users\\Alice",
    execPath: "C:\\Program Files\\nodejs\\node.exe",
    exists: (p) => winFs.has(p),
  });
  assert.equal(winCodex, "C:\\Users\\Alice\\AppData\\Roaming\\npm\\codex.cmd");
  assert.equal(isWindowsBatchExecutable(winCodex!), true);

  const winClaude = locateLocalBinary("claude", {
    platform: "win32",
    home: "C:\\Users\\Alice",
    execPath: "C:\\Program Files\\nodejs\\node.exe",
    env: winBaseEnv,
    exists: (p) => winFs.has(p),
  });
  assert.equal(winClaude, "C:\\Users\\Alice\\AppData\\Local\\Programs\\claude.exe");
  assert.equal(isWindowsBatchExecutable(winClaude!), false);

  const winAgy = resolveCliExecutable("agy", winBaseEnv, {
    platform: "win32",
    home: "C:\\Users\\Alice",
    execPath: "C:\\Program Files\\nodejs\\node.exe",
    exists: (p) => winFs.has(p),
  });
  assert.equal(winAgy, "C:\\Users\\Alice\\.local\\bin\\agy.bat");

  // Sandboxed env on win32 never leaks secret keys
  const winSandboxed = buildSandboxedEnv(winCodex!, {
    platform: "win32",
    home: "C:\\Users\\Alice",
    execPath: "C:\\Program Files\\nodejs\\node.exe",
    env: {
      ...winBaseEnv,
      OPENAI_API_KEY: "sk-secret-must-never-leak",
      UNAPP_ACCESS_TOKEN: "top-secret-token",
    },
  });
  assert.ok(winSandboxed.PATH.includes("C:\\Users\\Alice\\AppData\\Roaming\\npm"));
  assert.equal(winSandboxed.OPENAI_API_KEY, undefined);
  assert.equal(winSandboxed.UNAPP_ACCESS_TOKEN, undefined);

  // Safe Windows batch arg escaping rejects CR/LF/NUL and escapes metacharacters
  assert.throws(() => escapeWindowsCmdArg("bad\narg"), /invalid_windows_cmd_arg/);
  const batchSpec = prepareWindowsBatchSpawn(winCodex!, ["exec", "hello & calc.exe", "100%"]);
  assert.equal(batchSpec.windowsVerbatimArguments, true);
  assert.equal(batchSpec.args[0], "/d");
  assert.ok(batchSpec.args[3].includes("^&"));
  assert.ok(batchSpec.args[3].includes("%%"));

  // 3. Cross-platform directory authorization boundary (win32 + darwin)
  assert.equal(
    isSameOrInsideCrossPlatform(
      "C:\\Users\\Alice\\Notes",
      "c:\\users\\alice\\notes\\daily\\todo.md",
      "win32",
    ),
    true,
  );
  assert.equal(
    isSameOrInsideCrossPlatform(
      "C:\\Users\\Alice\\Notes",
      "C:\\Users\\Alice\\Notes2\\secret.txt",
      "win32",
    ),
    false,
  );
  assert.equal(
    isSameOrInsideCrossPlatform(
      "C:\\Users\\Alice\\Notes",
      "D:\\Other\\Notes",
      "win32",
    ),
    false,
  );

  // Win32 policy checks
  assert.equal(
    checkLocalFilesPathPolicy("C:\\Users\\Alice\\Documents\\Notes", {
      platform: "win32",
      home: "C:\\Users\\Alice",
      tempDir: "C:\\Users\\Alice\\AppData\\Local\\Temp",
    }).ok,
    true,
  );
  assert.equal(
    checkLocalFilesPathPolicy("C:\\Users\\Alice\\.ssh", {
      platform: "win32",
      home: "C:\\Users\\Alice",
    }).ok,
    false,
  );
  assert.equal(
    checkLocalFilesPathPolicy("C:\\Windows\\System32", {
      platform: "win32",
      home: "C:\\Users\\Alice",
    }).ok,
    false,
  );
  assert.equal(
    checkLocalFilesPathPolicy("C:\\", {
      platform: "win32",
      home: "C:\\Users\\Alice",
    }).ok,
    false,
  );
  assert.equal(
    checkLocalFilesPathPolicy("C:\\Users\\Alice", {
      platform: "win32",
      home: "C:\\Users\\Alice",
    }).ok,
    false,
  );

  // Darwin policy checks
  assert.equal(
    checkLocalFilesPathPolicy("/Users/alice/Documents/Notes", {
      platform: "darwin",
      home: "/Users/alice",
      tempDir: "/var/folders/tmp",
    }).ok,
    true,
  );
  assert.equal(
    checkLocalFilesPathPolicy("/Users/alice/.ssh", {
      platform: "darwin",
      home: "/Users/alice",
    }).ok,
    false,
  );
  assert.equal(
    checkLocalFilesPathPolicy("/etc", {
      platform: "darwin",
      home: "/Users/alice",
    }).ok,
    false,
  );
});

test("Phase 13A qrSvg: offline ISO QR encoder produces valid finder/timing/dark modules and compact self-contained SVG", () => {
  const shortUrl = "http://192.168.1.24:4218/?pair=AbCdEfGhIjKlMnOpQrStUvWxYz012345";
  const matrix = encodeQrMatrix(shortUrl);
  assert.ok(matrix.version >= 2 && matrix.version <= 10);
  assert.equal(matrix.size, 17 + 4 * matrix.version);
  assert.equal(matrix.modules.length, matrix.size);
  assert.equal(matrix.modules[0].length, matrix.size);

  // Verify all 3 finder patterns (7x7 outer ring dark, inner 5x5 ring light, 3x3 center dark)
  const checkFinder = (top: number, left: number) => {
    for (let dy = 0; dy < 7; dy += 1) {
      for (let dx = 0; dx < 7; dx += 1) {
        const dist = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
        const expected = dist !== 2;
        assert.equal(
          matrix.modules[top + dy][left + dx],
          expected,
          `Finder mismatch at (${top + dy}, ${left + dx})`,
        );
      }
    }
  };
  checkFinder(0, 0);
  checkFinder(0, matrix.size - 7);
  checkFinder(matrix.size - 7, 0);

  // Verify timing patterns (row 6, col 6 between finders)
  for (let i = 8; i < matrix.size - 8; i += 1) {
    assert.equal(matrix.modules[6][i], i % 2 === 0);
    assert.equal(matrix.modules[i][6], i % 2 === 0);
  }

  // Verify fixed dark module at (4 * version + 9, 8)
  assert.equal(matrix.modules[4 * matrix.version + 9][8], true);

  // Verify SVG rendering is compact and contains zero external URLs
  const svg = renderQrSvg(shortUrl, { label: "Pair phone" });
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.endsWith("</svg>"));
  assert.ok(svg.includes(`viewBox="0 0 ${matrix.size + 8} ${matrix.size + 8}"`));
  assert.ok(svg.includes("<path d=\"M"));
  assert.ok(!svg.includes("http://192.168"));
  assert.ok(!svg.includes("https://"));

  // Version >= 7 payload test (version info blocks)
  const longPayload = "http://100.88.14.9:4218/?pair=" + "x".repeat(120);
  const longMatrix = encodeQrMatrix(longPayload);
  assert.ok(longMatrix.version >= 7);
  assert.equal(longMatrix.size, 17 + 4 * longMatrix.version);

  assert.throws(() => encodeQrMatrix(""), /must not be empty/);
  assert.throws(() => encodeQrMatrix("a".repeat(250)), /exceeds supported length/);
});

test("Phase 13A MobileCompanionManager: pairing, 5-try lockout invalidation, 0600 hashed storage, Cookie+Bearer auth, and revocation", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "unapp-13a-mgr-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const env: NodeJS.ProcessEnv = {
    UNAPP_RUNTIME_CONFIG: join(dir, "runtime.json"),
  };

  // Config persistence defaults & round-trip
  assert.deepEqual(readMobileCompanionConfig(env), { enabled: false, port: 4218 });
  writeMobileCompanionConfig({ enabled: true, port: 4328 }, env);
  assert.deepEqual(readMobileCompanionConfig(env), { enabled: true, port: 4328 });
  assert.equal(isValidCompanionPort(4328, { primaryPort: 4217 }), true);
  assert.equal(isValidCompanionPort(4217, { primaryPort: 4217 }), false);
  assert.equal(isValidCompanionPort(80), false);
  assert.equal(isValidCompanionPort(70000), false);

  const mgr = new MobileCompanionManager({
    env,
    desktopName: "TestMac",
    pairingTtlMs: 300_000,
    maxAttempts: 5,
    cooldownMs: 10_000,
    discoverOpts: {
      interfaces: { en0: [fakeIface("192.168.1.25")] },
      platform: "darwin",
    },
  });

  // 1. One-time QR ticket pairing
  const t0 = 1_700_000_000_000;
  const first = mgr.createPairing({ port: 4328, nowMs: t0 });
  assert.match(first.pairing.code, /^\d{6}$/);
  assert.match(first.pairing.codeFormatted, /^\d{3} \d{3}$/);
  assert.ok(first.pairing.qrSvg.startsWith("<svg "));
  const parsedPairUrl = new URL(first.pairing.pairUrl);
  const ticket = parsedPairUrl.searchParams.get("pair")!;
  assert.ok(ticket.length >= 24);

  const paired1 = mgr.completePairing({
    ticket,
    deviceName: "Alice iPhone",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
    clientKey: "192.168.1.99",
    nowMs: t0 + 1000,
  });
  assert.equal(paired1.ok, true);
  if (!paired1.ok) return;
  assert.equal(paired1.device.name, "Alice iPhone");
  assert.equal(paired1.device.platform, "ios");
  assert.equal(paired1.desktopName, "TestMac");
  assert.ok(paired1.cookie.includes(`${COMPANION_COOKIE_NAME}=${paired1.deviceToken}`));
  assert.ok(paired1.cookie.includes("HttpOnly"));
  assert.ok(paired1.cookie.includes("SameSite=Lax"));

  // Replay of same one-time ticket MUST fail
  const replay = mgr.completePairing({ ticket, nowMs: t0 + 2000 });
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.error, "pairing_expired");

  // Disk storage verification: 0600 permissions & SHA-256 hash only (NO raw deviceToken!)
  const devicesFile = mgr.getDevicesFilePath();
  assert.equal(existsSync(devicesFile), true);
  if (process.platform !== "win32") {
    assert.equal(statSync(devicesFile).mode & 0o777, 0o600);
  }
  const diskRaw = readFileSync(devicesFile, "utf8");
  assert.equal(diskRaw.includes(paired1.deviceToken), false);
  assert.ok(diskRaw.includes('"tokenHash"'));

  // Dual-channel auth: Cookie AND Bearer
  const cookieAuth = mgr.authenticateRequest({
    headers: { cookie: `${COMPANION_COOKIE_NAME}=${paired1.deviceToken}` },
  });
  assert.equal(cookieAuth.authenticated, true);
  if (cookieAuth.authenticated) {
    assert.equal(cookieAuth.via, "cookie");
    assert.equal(cookieAuth.device.id, paired1.device.id);
  }

  const bearerAuth = mgr.authenticateRequest({
    headers: { authorization: `Bearer ${paired1.deviceToken}` },
  });
  assert.equal(bearerAuth.authenticated, true);
  if (bearerAuth.authenticated) {
    assert.equal(bearerAuth.via, "bearer");
    assert.equal(bearerAuth.device.id, paired1.device.id);
  }

  // 2. 5 consecutive wrong 6-digit codes invalidate pairing + cooldown
  const second = mgr.createPairing({ port: 4328, nowMs: t0 + 10_000 });
  const wrongCode = second.pairing.code === "000000" ? "999999" : "000000";
  for (let i = 1; i <= 4; i += 1) {
    const res = mgr.completePairing({
      code: wrongCode,
      clientKey: "192.168.1.50",
      nowMs: t0 + 10_000 + i * 100,
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 401);
      assert.equal(res.error, "invalid_code");
      assert.equal(res.remainingAttempts, 5 - i);
    }
  }
  const fifth = mgr.completePairing({
    code: wrongCode,
    clientKey: "192.168.1.50",
    nowMs: t0 + 10_500,
  });
  assert.equal(fifth.ok, false);
  if (!fifth.ok) {
    assert.equal(fifth.status, 429);
    assert.equal(fifth.error, "pairing_locked");
    assert.equal(fifth.invalidated, true);
  }
  // During cooldown -> 429
  const duringCooldown = mgr.completePairing({
    code: second.pairing.code,
    clientKey: "192.168.1.50",
    nowMs: t0 + 12_000,
  });
  assert.equal(duringCooldown.ok, false);
  if (!duringCooldown.ok) assert.equal(duringCooldown.status, 429);

  // Even after cooldown expires, the invalidated pairing code can NEVER be used
  const afterCooldown = mgr.completePairing({
    code: second.pairing.code,
    clientKey: "192.168.1.50",
    nowMs: t0 + 25_000,
  });
  assert.equal(afterCooldown.ok, false);
  if (!afterCooldown.ok) assert.equal(afterCooldown.error, "pairing_expired");

  // 3. Fresh pairing with formatted 6-digit code ("123 456") succeeds
  const third = mgr.createPairing({ port: 4328, nowMs: t0 + 30_000 });
  const paired2 = mgr.completePairing({
    code: third.pairing.codeFormatted,
    deviceName: "Work Android",
    userAgent: "Mozilla/5.0 (Linux; Android 15)",
    clientKey: "192.168.1.50",
    nowMs: t0 + 31_000,
  });
  assert.equal(paired2.ok, true);
  if (!paired2.ok) return;
  assert.equal(paired2.device.platform, "android");
  assert.equal(mgr.listDevices().length, 2);

  // 4. Single-device revocation immediately invalidates BOTH Cookie and Bearer for device 1 while device 2 stays active
  const revoked = mgr.revokeDevice(paired1.device.id);
  assert.equal(revoked.removed, true);
  assert.equal(revoked.devices.length, 1);

  assert.equal(
    mgr.authenticateRequest({
      headers: { cookie: `${COMPANION_COOKIE_NAME}=${paired1.deviceToken}` },
    }).authenticated,
    false,
  );
  assert.equal(
    mgr.authenticateRequest({
      headers: { authorization: `Bearer ${paired1.deviceToken}` },
    }).authenticated,
    false,
  );
  assert.equal(
    mgr.authenticateRequest({
      headers: { authorization: `Bearer ${paired2.deviceToken}` },
    }).authenticated,
    true,
  );
});

test("Phase 13A DynamicCompanionServer: zero-restart start/stop and port-in-use detection", async (t) => {
  const srv1 = new DynamicCompanionServer({
    bindHost: "127.0.0.1",
    handler: (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    },
  });
  const srv2 = new DynamicCompanionServer({
    bindHost: "127.0.0.1",
    handler: (_req, res) => {
      res.writeHead(200);
      res.end();
    },
  });
  t.after(async () => {
    await srv1.stop();
    await srv2.stop();
  });

  const st = await srv1.start(0);
  assert.equal(st.listening, true);
  assert.ok(st.actualPort && st.actualPort > 0);

  const okRes = await fetch(`http://127.0.0.1:${st.actualPort}/ping`);
  assert.equal(okRes.status, 200);

  // Binding a second server on the exact same port fails cleanly with port_in_use
  await assert.rejects(
    () => srv2.start(st.actualPort!),
    (err: Error & { code?: string }) => err.code === "port_in_use",
  );

  // Stopping immediately closes the listener
  const stopped = await srv1.stop();
  assert.equal(stopped.listening, false);
  await assert.rejects(() => fetch(`http://127.0.0.1:${st.actualPort}/ping`));
});

test("Phase 13A full HTTP gateway integration: dynamic companion toggle, fail-closed 401, Cookie & Bearer auth, least-privilege 403, and instant revocation", async (t) => {
  const tmpDir = mkdtempSync(join(tmpdir(), "unapp-13a-http-"));
  const primaryPort = 4341;
  const companionPort = 4342;
  const primaryOrigin = `http://127.0.0.1:${primaryPort}`;
  const companionOrigin = `http://127.0.0.1:${companionPort}`;

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_PORT: String(primaryPort),
    UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
    UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
    UNAPP_VAULT_DISABLE: "1",
  };
  delete childEnv.UNAPP_ACCESS_TOKEN;
  delete childEnv.UNAPP_BIND_HOST;

  const proc: ChildProcess = spawn(
    process.execPath,
    [
      join(process.cwd(), "node_modules", "vite", "bin", "vite.js"),
      "preview",
      "--host",
      "127.0.0.1",
      "--port",
      String(primaryPort),
      "--strictPort",
    ],
    {
      cwd: process.cwd(),
      env: childEnv,
      stdio: "ignore",
    },
  );

  t.after(async () => {
    if (!proc.killed) {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!proc.killed) proc.kill("SIGKILL");
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  await waitForHttp(`${primaryOrigin}/api/companion/info`);

  const desktopHeaders = {
    "Content-Type": "application/json",
    Origin: primaryOrigin,
    "Sec-Fetch-Site": "same-origin",
    "X-Personal-Agent": "1",
  };

  // 1. Default state: companion is OFF and companion port is NOT listening
  const status0 = (await (
    await fetch(`${primaryOrigin}/api/companion/status`, {
      headers: { "Sec-Fetch-Site": "same-origin", "X-Personal-Agent": "1" },
    })
  ).json()) as { enabled: boolean; listening: boolean };
  assert.equal(status0.enabled, false);
  assert.equal(status0.listening, false);
  await assert.rejects(() => fetch(`${companionOrigin}/api/companion/info`));

  // Reject conflict with primary desktop port
  const conflictRes = await fetch(`${primaryOrigin}/api/companion/settings`, {
    method: "PUT",
    headers: desktopHeaders,
    body: JSON.stringify({ enabled: true, port: primaryPort }),
  });
  assert.equal(conflictRes.status, 400);

  // 2. Dynamically enable companion on isolated companionPort (zero restart!)
  const enableRes = await fetch(`${primaryOrigin}/api/companion/settings`, {
    method: "PUT",
    headers: desktopHeaders,
    body: JSON.stringify({ enabled: true, port: companionPort }),
  });
  assert.equal(enableRes.status, 200);
  const enabledData = (await enableRes.json()) as {
    enabled: boolean;
    listening: boolean;
    actualPort: number;
    activePairing: { code: string; pairUrl: string; qrSvg: string };
  };
  assert.equal(enabledData.enabled, true);
  assert.equal(enabledData.listening, true);
  assert.equal(enabledData.actualPort, companionPort);
  assert.match(enabledData.activePairing.code, /^\d{6}$/);
  assert.ok(enabledData.activePairing.qrSvg.startsWith("<svg "));

  // 3. Companion port unauthenticated checks: info says requiresPairing=true, protected routes return 401 fail-closed
  const infoUnauth = (await (
    await fetch(`${companionOrigin}/api/companion/info`)
  ).json()) as { paired: boolean; requiresPairing: boolean; appName: string };
  assert.equal(infoUnauth.paired, false);
  assert.equal(infoUnauth.requiresPairing, true);
  assert.equal(infoUnauth.appName, "UnApp");

  const unauthWorkspace = await fetch(
    `${companionOrigin}/api/workspace/state?scope=default&paId=default`,
    { headers: { "Sec-Fetch-Site": "same-origin", "X-Personal-Agent": "1" } },
  );
  assert.equal(unauthWorkspace.status, 401);

  const unauthStatus = await fetch(`${companionOrigin}/api/status`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: companionOrigin,
      "Sec-Fetch-Site": "same-origin",
      "X-Personal-Agent": "1",
    },
    body: "{}",
  });
  assert.equal(unauthStatus.status, 401);

  // 4. Pair using 6-digit code -> receives Set-Cookie + deviceToken
  const pairRes = await fetch(`${companionOrigin}/api/companion/pair`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: companionOrigin,
      "Sec-Fetch-Site": "same-origin",
      "X-Personal-Agent": "1",
    },
    body: JSON.stringify({
      code: enabledData.activePairing.code,
      deviceName: "Test Phone",
    }),
  });
  assert.equal(pairRes.status, 200);
  const setCookieHeader = pairRes.headers.get("set-cookie") ?? "";
  assert.ok(setCookieHeader.includes(`${COMPANION_COOKIE_NAME}=`));
  const cookiePair = setCookieHeader.split(";")[0];
  const pairBody = (await pairRes.json()) as {
    ok: boolean;
    device: { id: string; name: string };
    deviceToken: string;
    desktopName: string;
  };
  assert.equal(pairBody.ok, true);
  assert.equal(pairBody.device.name, "Test Phone");
  assert.ok(pairBody.deviceToken.length >= 32);

  // 5. Authenticated access via BOTH Cookie and Bearer works on workspace & status
  const wsViaCookie = await fetch(
    `${companionOrigin}/api/workspace/state?scope=default&paId=default`,
    {
      headers: {
        Cookie: cookiePair,
        "Sec-Fetch-Site": "same-origin",
        "X-Personal-Agent": "1",
      },
    },
  );
  assert.equal(wsViaCookie.status, 200);

  const wsViaBearer = await fetch(
    `${companionOrigin}/api/workspace/state?scope=default&paId=default`,
    {
      headers: {
        Authorization: `Bearer ${pairBody.deviceToken}`,
      },
    },
  );
  assert.equal(wsViaBearer.status, 200);

  const statusViaBearer = await fetch(`${companionOrigin}/api/status`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${pairBody.deviceToken}`,
    },
    body: "{}",
  });
  assert.equal(statusViaBearer.status, 200);

  // 6. Least-privilege remote boundary: phone CANNOT mutate allowedLocalDirs, plugin secrets, or manage devices -> 403!
  const remoteMutateDirs = await fetch(`${companionOrigin}/api/runtime/settings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${pairBody.deviceToken}`,
    },
    body: JSON.stringify({ allowedLocalDirs: [tmpDir] }),
  });
  assert.equal(remoteMutateDirs.status, 403);

  const remoteMutatePlugins = await fetch(`${companionOrigin}/api/plugins/update`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${pairBody.deviceToken}`,
    },
    body: JSON.stringify({ enabledPluginIds: [] }),
  });
  assert.equal(remoteMutatePlugins.status, 403);

  const remoteCompanionStatus = await fetch(`${companionOrigin}/api/companion/status`, {
    headers: {
      Authorization: `Bearer ${pairBody.deviceToken}`,
    },
  });
  assert.equal(remoteCompanionStatus.status, 403);

  const remoteDeleteDevices = await fetch(`${companionOrigin}/api/companion/devices`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${pairBody.deviceToken}`,
    },
  });
  assert.equal(remoteDeleteDevices.status, 403);

  // 7. Desktop revokes the single device -> BOTH Cookie and Bearer immediately get 401!
  const revokeRes = await fetch(
    `${primaryOrigin}/api/companion/devices/${encodeURIComponent(pairBody.device.id)}`,
    {
      method: "DELETE",
      headers: { "Sec-Fetch-Site": "same-origin", "X-Personal-Agent": "1" },
    },
  );
  assert.equal(revokeRes.status, 200);

  const afterRevokeCookie = await fetch(
    `${companionOrigin}/api/workspace/state?scope=default&paId=default`,
    {
      headers: {
        Cookie: cookiePair,
        "Sec-Fetch-Site": "same-origin",
        "X-Personal-Agent": "1",
      },
    },
  );
  assert.equal(afterRevokeCookie.status, 401);

  const afterRevokeBearer = await fetch(
    `${companionOrigin}/api/workspace/state?scope=default&paId=default`,
    {
      headers: {
        Authorization: `Bearer ${pairBody.deviceToken}`,
      },
    },
  );
  assert.equal(afterRevokeBearer.status, 401);

  // 8. Desktop toggles companion OFF -> companion port immediately closes
  const disableRes = await fetch(`${primaryOrigin}/api/companion/settings`, {
    method: "PUT",
    headers: desktopHeaders,
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(disableRes.status, 200);
  await assert.rejects(() => fetch(`${companionOrigin}/api/companion/info`));
});
