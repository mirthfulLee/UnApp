import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DesktopHostCoordinator,
  isAllowedExternalUrl,
  probeUnappServer,
  resolveDesktopDataPaths,
} from "../desktop/hostCoordinator.mjs";
import { buildIcoBuffer, renderTrayTemplatePng } from "../scripts/generate-desktop-icons.mjs";

async function allocateFreePort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as AddressInfo;
      const port = addr.port;
      srv.close(() => resolvePort(port));
    });
  });
}

test("isAllowedExternalUrl strictly allows only external http:/https: URLs", () => {
  const localOrigin = "http://127.0.0.1:4217";

  assert.equal(isAllowedExternalUrl("https://github.com/mirthfulLee/UnApp", localOrigin), true);
  assert.equal(isAllowedExternalUrl("http://example.com/guide?a=1", localOrigin), true);

  // Same-origin local URLs are internal navigation, not external links
  assert.equal(isAllowedExternalUrl("http://127.0.0.1:4217/", localOrigin), false);
  assert.equal(isAllowedExternalUrl("http://127.0.0.1:4217/settings", localOrigin), false);

  // Dangerous or non-web protocols MUST be rejected
  for (const bad of [
    "file:///etc/passwd",
    "file:///C:/Windows/win.ini",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "ssh://example.com",
    "smb://server/share",
    "ms-msdt:/id",
    "mailto:user@example.com",
    "https://example.com/\r\ninjected",
    "",
    "not-a-url",
  ]) {
    assert.equal(isAllowedExternalUrl(bad, localOrigin), false, `Expected blocked: ${bad}`);
  }
});

test("resolveDesktopDataPaths handles macOS, Linux, Windows compatibility, and explicit env overrides", () => {
  const macPaths = resolveDesktopDataPaths(
    { HOME: "/Users/alice" },
    { platform: "darwin", exists: () => false },
  );
  assert.equal(macPaths.dataDir, "/Users/alice/.config/unapp");
  assert.equal(macPaths.workspaceDb, "/Users/alice/.config/unapp/workspace.sqlite");
  assert.equal(macPaths.runtimeConfig, "/Users/alice/.config/unapp/runtime.json");
  assert.equal(macPaths.vaultDir, "/Users/alice/.config/unapp");

  // Windows fresh install defaults to %APPDATA%\UnApp
  const winFresh = resolveDesktopDataPaths(
    { USERPROFILE: "C:\\Users\\Alice", APPDATA: "C:\\Users\\Alice\\AppData\\Roaming" },
    { platform: "win32", exists: () => false },
  );
  assert.equal(winFresh.dataDir, "C:\\Users\\Alice\\AppData\\Roaming\\UnApp");
  assert.equal(winFresh.workspaceDb, "C:\\Users\\Alice\\AppData\\Roaming\\UnApp\\workspace.sqlite");
  assert.equal(winFresh.runtimeConfig, "C:\\Users\\Alice\\AppData\\Roaming\\UnApp\\runtime.json");

  // Windows existing ~/.config/unapp is preserved for seamless compatibility
  const winCompat = resolveDesktopDataPaths(
    { USERPROFILE: "C:\\Users\\Alice", APPDATA: "C:\\Users\\Alice\\AppData\\Roaming" },
    {
      platform: "win32",
      exists: (p: string) => p === "C:\\Users\\Alice\\.config\\unapp",
    },
  );
  assert.equal(winCompat.dataDir, "C:\\Users\\Alice\\.config\\unapp");
  assert.equal(winCompat.workspaceDb, "C:\\Users\\Alice\\.config\\unapp\\workspace.sqlite");

  // Explicit env overrides always win (isolated test safety)
  const overridden = resolveDesktopDataPaths(
    {
      HOME: "/Users/alice",
      UNAPP_WORKSPACE_DB: "/tmp/iso/ws.sqlite",
      UNAPP_RUNTIME_CONFIG: "/tmp/iso/runtime.json",
      UNAPP_VAULT_DIR: "/tmp/iso/vault",
      UNAPP_COMPANION_DEVICES_FILE: "/tmp/iso/devices.json",
    },
    { platform: "darwin", exists: () => true },
  );
  assert.equal(overridden.workspaceDb, "/tmp/iso/ws.sqlite");
  assert.equal(overridden.runtimeConfig, "/tmp/iso/runtime.json");
  assert.equal(overridden.vaultDir, "/tmp/iso/vault");
  assert.equal(overridden.companionDevicesFile, "/tmp/iso/devices.json");
});

test("DesktopHostCoordinator attaches to an already running UnApp server without killing it on stop", async () => {
  const externalServer = createServer((req, res) => {
    if (req.url === "/api/companion/info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          mode: "desktop",
          appName: "UnApp",
          desktopName: "ExternalHost",
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((r) => externalServer.listen(0, "127.0.0.1", () => r()));
  const { port } = externalServer.address() as AddressInfo;

  let spawnCalled = false;
  try {
    const coordinator = new DesktopHostCoordinator({
      host: "127.0.0.1",
      port,
      serverScriptPath: resolve("desktop/app-bundle/server.mjs"),
      spawnFn: () => {
        spawnCalled = true;
        throw new Error("spawn should not be called in attached mode");
      },
    });

    const started = await coordinator.start();
    assert.equal(started.mode, "attached");
    assert.equal(started.pid, null);
    assert.equal(spawnCalled, false);

    const stopRes = await coordinator.stop();
    assert.equal(stopRes.stopped, false);
    assert.equal(stopRes.mode, "attached");

    // External server MUST still be alive after desktop coordinator stops
    const stillAlive = await probeUnappServer(`http://127.0.0.1:${port}`);
    assert.equal(stillAlive.healthy, true);
    assert.equal(stillAlive.desktopName, "ExternalHost");
  } finally {
    await new Promise<void>((r) => externalServer.close(() => r()));
  }
});

test("DesktopHostCoordinator spawns bundled server on a free isolated port and cleans up on stop", async () => {
  const serverBundlePath = resolve("desktop/app-bundle/server.mjs");
  assert.ok(
    existsSync(serverBundlePath),
    "Missing desktop/app-bundle/server.mjs (run `npm run desktop:bundle` first)",
  );

  const isoPort = await allocateFreePort();
  const isoDir = mkdtempSync(join(tmpdir(), "unapp-desktop-coord-"));
  const coordinator = new DesktopHostCoordinator({
    host: "127.0.0.1",
    port: isoPort,
    serverScriptPath: serverBundlePath,
    bundleDir: resolve("desktop/app-bundle"),
    staticDir: resolve("desktop/app-bundle/dist"),
    execPath: process.execPath,
    env: {
      ...process.env,
      UNAPP_WORKSPACE_DB: join(isoDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(isoDir, "runtime.json"),
      UNAPP_VAULT_DIR: join(isoDir, "vault"),
      UNAPP_COMPANION_DEVICES_FILE: join(isoDir, "companion-devices.json"),
      UNAPP_VAULT_DISABLE: "1",
    },
    startupTimeoutMs: 15000,
  });

  try {
    const started = await coordinator.start();
    assert.equal(started.mode, "managed");
    assert.ok(typeof started.pid === "number" && started.pid > 0);

    const wsRes = await fetch(`${started.baseUrl}/api/workspace/status`);
    assert.equal(wsRes.status, 200);
    const wsJson = (await wsRes.json()) as { ok: boolean; driver: string };
    assert.equal(wsJson.ok, true);
    assert.equal(wsJson.driver, "node:sqlite");

    const compRes = await fetch(`${started.baseUrl}/api/companion/info`);
    assert.equal(compRes.status, 200);
    const compJson = (await compRes.json()) as { ok: boolean; appName: string; mode: string };
    assert.equal(compJson.ok, true);
    assert.equal(compJson.appName, "UnApp");
    assert.equal(compJson.mode, "desktop");

    if (existsSync(resolve("desktop/app-bundle/dist/index.html"))) {
      const homeRes = await fetch(`${started.baseUrl}/`);
      assert.equal(homeRes.status, 200);
      const html = await homeRes.text();
      assert.match(html, /<!doctype html>/i);
    }

    const stopped = await coordinator.stop();
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.mode, "managed");

    // Verify port is cleanly released with zero lingering server
    const afterStop = await probeUnappServer(started.baseUrl, { timeoutMs: 400 });
    assert.equal(afterStop.healthy, false);
  } finally {
    await coordinator.stop().catch(() => {});
    rmSync(isoDir, { recursive: true, force: true });
  }
});

test("Desktop packaging config, committed icons, workflows, and root isolation stay intact", () => {
  // 1. Root package.json must NOT bloat web installs with electron binaries
  const rootPkg = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
  assert.equal(rootPkg.dependencies?.electron, undefined);
  assert.equal(rootPkg.devDependencies?.electron, undefined);
  assert.equal(rootPkg.devDependencies?.["electron-builder"], undefined);
  assert.equal(typeof rootPkg.scripts?.["desktop:bundle"], "string");
  assert.equal(typeof rootPkg.scripts?.["desktop:mac"], "string");
  assert.equal(typeof rootPkg.scripts?.["desktop:win"], "string");

  // 2. Desktop package.json config
  const desktopPkg = JSON.parse(readFileSync(resolve("desktop/package.json"), "utf8"));
  assert.equal(desktopPkg.build?.appId, "ai.unapp.desktop");
  assert.equal(desktopPkg.build?.productName, "UnApp");
  assert.ok(desktopPkg.devDependencies?.electron, "desktop/package.json must declare electron");
  assert.ok(desktopPkg.devDependencies?.["electron-builder"], "desktop/package.json must declare electron-builder");
  const macTargets = desktopPkg.build?.mac?.target?.map((t: { target: string }) => t.target) ?? [];
  const winTargets = desktopPkg.build?.win?.target?.map((t: { target: string }) => t.target) ?? [];
  assert.ok(macTargets.includes("dmg"), "mac targets must include dmg");
  assert.ok(macTargets.includes("zip"), "mac targets must include zip");
  assert.ok(winTargets.includes("nsis"), "win targets must include nsis");
  assert.ok(winTargets.includes("portable"), "win targets must include portable");

  // 3. Committed cross-platform icon assets (usable on Windows/Linux CI without macOS iconutil)
  const icnsPath = resolve("desktop/build/icon.icns");
  const icoPath = resolve("desktop/build/icon.ico");
  const pngPath = resolve("desktop/build/icon.png");
  const trayPath = resolve("desktop/build/tray.png");
  const trayTplPath = resolve("desktop/build/trayTemplate.png");
  const trayTpl2xPath = resolve("desktop/build/trayTemplate@2x.png");

  for (const p of [icnsPath, icoPath, pngPath, trayPath, trayTplPath, trayTpl2xPath]) {
    assert.ok(existsSync(p), `Missing desktop icon asset: ${p}`);
    assert.ok(statSync(p).size > 100, `Icon asset unexpectedly small: ${p}`);
  }

  const icnsBuf = readFileSync(icnsPath);
  assert.equal(icnsBuf.subarray(0, 4).toString("ascii"), "icns");

  const icoBuf = readFileSync(icoPath);
  assert.equal(icoBuf.readUInt16LE(0), 0); // reserved
  assert.equal(icoBuf.readUInt16LE(2), 1); // type = icon
  assert.equal(icoBuf.readUInt16LE(4), 6); // 6 sizes (16/32/48/64/128/256)

  // Verify pure-Node ICO builder & tray template PNG encoder
  const samplePng = renderTrayTemplatePng(18);
  assert.deepEqual(Array.from(samplePng.subarray(0, 4)), [137, 80, 78, 71]);
  const builtIco = buildIcoBuffer([{ size: 18, png: samplePng }]);
  assert.equal(builtIco.readUInt16LE(2), 1);
  assert.equal(builtIco.readUInt16LE(4), 1);

  // 4. Desktop main shell security settings
  const mainSrc = readFileSync(resolve("desktop/main.mjs"), "utf8");
  assert.match(mainSrc, /contextIsolation:\s*true/);
  assert.match(mainSrc, /nodeIntegration:\s*false/);
  assert.match(mainSrc, /sandbox:\s*true/);
  assert.match(mainSrc, /setWindowOpenHandler/);
  assert.match(mainSrc, /will-navigate/);
  assert.match(mainSrc, /will-download/);
  assert.match(mainSrc, /new Tray\(/);
  assert.match(mainSrc, /UNAPP_DESKTOP_SMOKE_EXIT/);

  // 5. GitHub Actions desktop-release.yml workflow
  const releaseWf = readFileSync(resolve(".github/workflows/desktop-release.yml"), "utf8");
  assert.match(releaseWf, /workflow_dispatch/);
  assert.match(releaseWf, /"v\*"|'v\*'/);
  assert.match(releaseWf, /macos-latest/);
  assert.match(releaseWf, /windows-latest/);
  assert.match(releaseWf, /desktop:mac/);
  assert.match(releaseWf, /desktop:win/);
  assert.match(releaseWf, /CSC_IDENTITY_AUTO_DISCOVERY:\s*["']false["']/);
  assert.match(releaseWf, /actions\/upload-artifact@v4/);

  // 6. Bundled desktop server artifacts
  const manifestPath = resolve("desktop/app-bundle/manifest.json");
  assert.ok(existsSync(manifestPath), "Missing desktop/app-bundle/manifest.json");
  assert.ok(existsSync(resolve("desktop/app-bundle/server.mjs")));
  assert.ok(existsSync(resolve("desktop/app-bundle/mcp-server.mjs")));
  assert.ok(existsSync(resolve("desktop/app-bundle/crossPlatformEnv.mjs")));
  assert.ok(existsSync(resolve("desktop/app-bundle/assets/meeting.csv")));
  assert.ok(existsSync(resolve("desktop/app-bundle/assets/sample-workspace")));
});
