import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  shell,
  Tray,
} from "electron";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DesktopHostCoordinator,
  isAllowedExternalUrl,
  probeUnappServer,
} from "./hostCoordinator.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const isSmokeMode = process.env.UNAPP_DESKTOP_SMOKE_EXIT === "1";

function resolveBundleDir() {
  if (app.isPackaged) {
    return join(process.resourcesPath, "app-bundle");
  }
  return join(__dirname, "app-bundle");
}

function resolveIconsDir() {
  if (app.isPackaged) {
    return join(process.resourcesPath, "icons");
  }
  return join(__dirname, "build");
}

async function loadBuildDesktopChildEnv(bundleDir) {
  const modPath = join(bundleDir, "crossPlatformEnv.mjs");
  if (!existsSync(modPath)) return undefined;
  try {
    const mod = await import(pathToFileURL(modPath).href);
    return typeof mod.buildDesktopChildEnv === "function"
      ? mod.buildDesktopChildEnv
      : undefined;
  } catch {
    return undefined;
  }
}

let mainWindow = null;
let tray = null;
let coordinator = null;
let isQuitting = false;
let localOrigin = "http://127.0.0.1:4217";

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function dispatchRendererAction(action) {
  showMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const serialized = JSON.stringify({ action });
  void mainWindow.webContents
    .executeJavaScript(
      `window.dispatchEvent(new CustomEvent("unapp:desktop-action", { detail: ${serialized} }));`,
      true,
    )
    .catch(() => {});
}

function buildApplicationMenu() {
  const isMac = process.platform === "darwin";
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about", label: "About UnApp" },
              { type: "separator" },
              {
                label: "Mobile Companion… / 移动端连接设置",
                accelerator: "CmdOrCtrl+Shift+M",
                click: () => dispatchRendererAction("open-mobile-companion"),
              },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              {
                label: "Quit UnApp / 彻底退出",
                accelerator: "Command+Q",
                click: () => {
                  isQuitting = true;
                  app.quit();
                },
              },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "New PApp / 新建轻应用",
          accelerator: "CmdOrCtrl+N",
          click: () => dispatchRendererAction("new-papp"),
        },
        ...(!isMac
          ? [
              {
                label: "Mobile Companion… / 移动端连接设置",
                accelerator: "CmdOrCtrl+Shift+M",
                click: () => dispatchRendererAction("open-mobile-companion"),
              },
              { type: "separator" },
              {
                label: "Quit UnApp / 彻底退出",
                accelerator: "Ctrl+Q",
                click: () => {
                  isQuitting = true;
                  app.quit();
                },
              },
            ]
          : [{ type: "separator" }, { role: "close" }]),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        ...(isMac
          ? [{ role: "pasteAndMatchStyle" }, { role: "delete" }, { role: "selectAll" }]
          : [{ role: "delete" }, { type: "separator" }, { role: "selectAll" }]),
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Previous Screen / 上一个界面",
          accelerator: "CmdOrCtrl+[",
          click: () => dispatchRendererAction("go-back"),
        },
        {
          label: "Next Screen / 下一个界面",
          accelerator: "CmdOrCtrl+]",
          click: () => dispatchRendererAction("go-forward"),
        },
        { type: "separator" },
        { role: "reload" },
        { role: "forceReload" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(isMac
          ? [{ type: "separator" }, { role: "front" }]
          : [{ role: "close" }]),
      ],
    },
    {
      label: "Help",
      submenu: [
        {
          label: "UnApp Documentation",
          click: () => {
            const docsUrl = "https://github.com/mirthfulLee/UnApp#readme";
            if (isAllowedExternalUrl(docsUrl, localOrigin)) {
              void shell.openExternal(docsUrl);
            }
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createSystemTray(iconsDir, status) {
  if (isSmokeMode) return;
  const isMac = process.platform === "darwin";
  const iconPath = isMac
    ? join(iconsDir, "trayTemplate.png")
    : join(iconsDir, "tray.png");
  if (!existsSync(iconPath)) return;

  const image = nativeImage.createFromPath(iconPath);
  if (isMac) {
    image.setTemplateImage(true);
  }

  tray = new Tray(image);
  tray.setToolTip(`UnApp (${status.baseUrl})`);

  const modeBadge =
    status.mode === "attached"
      ? `Attached · ${status.host}:${status.port}`
      : `Local Host · ${status.host}:${status.port}`;

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "打开主窗口 / Open UnApp",
      click: () => showMainWindow(),
    },
    {
      label: "新建轻应用 / New PApp",
      click: () => dispatchRendererAction("new-papp"),
    },
    {
      label: "移动端连接设置 / Mobile Companion…",
      click: () => dispatchRendererAction("open-mobile-companion"),
    },
    { type: "separator" },
    {
      label: modeBadge,
      enabled: false,
    },
    { type: "separator" },
    {
      label: "彻底退出 / Quit UnApp",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on("double-click", () => showMainWindow());
}

function createMainWindow(baseUrl, iconsDir) {
  const iconPath = join(iconsDir, "icon.png");
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: "UnApp",
    show: false,
    backgroundColor: "#f7f8f7",
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    },
  });

  // Strict http:/https: external link handler
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url, localOrigin)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    let sameOrigin = false;
    try {
      sameOrigin = new URL(url).origin === localOrigin;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin) {
      event.preventDefault();
      if (isAllowedExternalUrl(url, localOrigin)) {
        void shell.openExternal(url);
      }
    }
  });

  // Native save dialog for standalone .html PApp share snapshots & downloads
  win.webContents.session.on("will-download", (_event, item) => {
    const filename = item.getFilename() || "unapp-export.html";
    if (filename.toLowerCase().endsWith(".html")) {
      item.setSaveDialogOptions({
        title: "Save Standalone PApp Snapshot / 保存独立轻应用快照",
        defaultPath: filename,
        filters: [{ name: "HTML Snapshot", extensions: ["html"] }],
      });
    }
  });

  win.on("close", (event) => {
    if (!isQuitting && !isSmokeMode) {
      // Keep desktop host alive in background tray/Dock so paired mobile devices stay connected
      event.preventDefault();
      win.hide();
    }
  });

  win.once("ready-to-show", () => {
    if (!isSmokeMode) {
      win.show();
    }
  });

  void win.loadURL(baseUrl);
  return win;
}

if (!isSmokeMode) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on("second-instance", () => {
      showMainWindow();
    });
  }
}

app.on("before-quit", (event) => {
  if (!coordinator || coordinator.getStatus().mode !== "managed") {
    isQuitting = true;
    return;
  }
  if (!isQuitting) {
    isQuitting = true;
  }
  event.preventDefault();
  const active = coordinator;
  coordinator = null;
  void active
    .stop()
    .catch(() => {})
    .finally(() => {
      app.exit(0);
    });
});

app.on("activate", () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    showMainWindow();
  }
});

app.on("window-all-closed", () => {
  if (isQuitting || isSmokeMode) {
    app.quit();
  }
});

app
  .whenReady()
  .then(async () => {
    app.setName("UnApp");
    const bundleDir = resolveBundleDir();
    const iconsDir = resolveIconsDir();
    const serverScriptPath = join(bundleDir, "server.mjs");
    const staticDir = join(bundleDir, "dist");
    const buildChildEnv = await loadBuildDesktopChildEnv(bundleDir);

    const port = Number(process.env.UNAPP_PORT || 4217);
    const host = process.env.UNAPP_BIND_HOST?.trim() || "127.0.0.1";

    coordinator = new DesktopHostCoordinator({
      host,
      port,
      serverScriptPath,
      bundleDir,
      staticDir,
      execPath: process.execPath,
      env: process.env,
      buildChildEnv,
      onLog: (msg) => {
        if (isSmokeMode) {
          process.stderr.write(`[unapp:desktop] ${msg}\n`);
        }
      },
    });

    const status = await coordinator.start();
    localOrigin = new URL(status.baseUrl).origin;

    buildApplicationMenu();
    createSystemTray(iconsDir, status);
    mainWindow = createMainWindow(status.baseUrl, iconsDir);

    if (isSmokeMode) {
      await new Promise((resolveLoad, rejectLoad) => {
        const timeout = setTimeout(
          () => rejectLoad(new Error("Timed out waiting for BrowserWindow load")),
          15000,
        );
        mainWindow.webContents.once("did-finish-load", () => {
          clearTimeout(timeout);
          resolveLoad();
        });
        mainWindow.webContents.once("did-fail-load", (_ev, code, desc) => {
          clearTimeout(timeout);
          rejectLoad(new Error(`BrowserWindow load failed: ${code} ${desc}`));
        });
      });

      const title = mainWindow.getTitle();
      const probe = await probeUnappServer(status.baseUrl);
      const summary = {
        ok: true,
        mode: status.mode,
        baseUrl: status.baseUrl,
        title,
        healthy: probe.healthy,
        appVersion: app.getVersion(),
      };
      process.stdout.write(`[unapp:desktop-smoke] ${JSON.stringify(summary)}\n`);
      isQuitting = true;
      const active = coordinator;
      coordinator = null;
      await active.stop();
      app.exit(0);
    }
  })
  .catch(async (err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[unapp:desktop] fatal startup error: ${message}\n`);
    if (coordinator) {
      const active = coordinator;
      coordinator = null;
      await active.stop().catch(() => {});
    }
    if (!isSmokeMode) {
      dialog.showErrorBox("UnApp Failed to Start", message);
    }
    app.exit(1);
  });
