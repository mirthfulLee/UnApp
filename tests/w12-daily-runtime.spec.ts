import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TEST_ORIGIN } from "./testOrigin.ts";

const DEFAULT_ORIGIN = TEST_ORIGIN;
const PROTECTED_PORT = 4319;
const PROTECTED_ORIGIN = `http://127.0.0.1:${PROTECTED_PORT}`;

test.use({
  baseURL: DEFAULT_ORIGIN,
  viewport: { width: 1440, height: 920 },
});
test.describe.configure({ mode: "serial" });

async function waitForServer(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (res.status < 500) return;
    } catch {
      /* wait */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

function startIsolatedPreview(
  port: number,
  envOverrides: Record<string, string>,
): ChildProcess {
  const viteBin = resolve("node_modules/vite/bin/vite.js");
  const child = spawn(
    process.execPath,
    [viteBin, "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    {
      env: {
        ...process.env,
        ...envOverrides,
      },
      stdio: "ignore",
    },
  );
  return child;
}

async function stopChild(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((done) => {
    const t = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      done();
    }, 3000);
    child.once("exit", () => {
      clearTimeout(t);
      done();
    });
  });
}

async function isolateOrigin(p: Page, origin: string) {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== origin) return r.abort();
    return r.continue();
  });
}

test("W12 Protected multi-device auth, encrypted vault restart persistence, and live Pinned refresh unread badge", async ({
  page: p,
}) => {
  test.setTimeout(90_000);
  const tmpRoot = mkdtempSync(join(tmpdir(), "unapp-w12-e2e-"));
  const filesDir = join(tmpRoot, "files");
  const vaultDir = join(tmpRoot, "vault");
  const workspaceDb = join(tmpRoot, "workspace.sqlite");
  const runtimeCfg = join(tmpRoot, "runtime.json");
  mkdirSync(join(filesDir, "notes"), { recursive: true });
  writeFileSync(join(filesDir, "notes", "initial.md"), "# Initial Note\nHello W12\n");

  const accessToken = "w12-e2e-passphrase-2026";
  const serverEnv: Record<string, string> = {
    UNAPP_ACCESS_TOKEN: accessToken,
    UNAPP_PORT: String(PROTECTED_PORT),
    UNAPP_LOCAL_FILES_ROOT: filesDir,
    UNAPP_VAULT_DIR: vaultDir,
    UNAPP_WORKSPACE_DB: workspaceDb,
    UNAPP_RUNTIME_CONFIG: runtimeCfg,
  };

  let serverProc: ChildProcess | null = startIsolatedPreview(PROTECTED_PORT, serverEnv);

  try {
    await waitForServer(`${PROTECTED_ORIGIN}/api/auth/status`);

    // 1. Unauthenticated API calls MUST return 401
    const unauthWs = await fetch(`${PROTECTED_ORIGIN}/api/workspace/status`);
    expect(unauthWs.status).toBe(401);
    const unauthRt = await fetch(`${PROTECTED_ORIGIN}/api/runtime/settings`, {
      headers: { "sec-fetch-site": "same-origin", "x-personal-agent": "1" },
    });
    expect(unauthRt.status).toBe(401);

    // 2. Open protected UI -> unlock modal appears immediately
    await isolateOrigin(p, PROTECTED_ORIGIN);
    await p.goto(PROTECTED_ORIGIN + "/");
    const unlockModal = p.locator("[data-auth-unlock-modal]");
    await expect(unlockModal).toBeVisible();

    // 3. Wrong token shows error and keeps locked
    await unlockModal.locator("[data-auth-token-input]").fill("wrong-passphrase");
    await unlockModal.locator("[data-auth-submit]").click();
    await expect(unlockModal.locator("[data-auth-error]")).toBeVisible();
    await expect(unlockModal).toBeVisible();

    // 4. Correct token unlocks workspace via HttpOnly cookie (never in document.cookie / localStorage)
    await unlockModal.locator("[data-auth-token-input]").fill(accessToken);
    await unlockModal.locator("[data-auth-submit]").click();
    await expect(unlockModal).toHaveCount(0);

    const leakCheck = await p.evaluate(() => ({
      cookie: document.cookie,
      local: JSON.stringify({ ...localStorage }),
      session: JSON.stringify({ ...sessionStorage }),
    }));
    expect(leakCheck.cookie).not.toContain("unapp_session");
    expect(leakCheck.local).not.toContain(accessToken);
    expect(leakCheck.session).not.toContain(accessToken);

    // 5. Inspect Settings -> Connections tab -> multi-device token mode, unified owner scope, vault enabled
    await p.getByRole("button", { name: "Settings", exact: true }).click();
    const rtPanel = p.locator("[data-runtime-settings-panel]");
    await expect(rtPanel).toBeVisible();
    await rtPanel.locator('[data-settings-tab-btn="connections"]').click();
    await expect(rtPanel.locator('[data-runtime-access-mode="token"]')).toBeVisible();
    await expect(rtPanel.locator("[data-runtime-workspace-scope]")).toContainText("owner");
    await expect(rtPanel.locator('[data-runtime-vault-enabled="true"]')).toBeVisible();
    await p.getByRole("button", { name: "Close", exact: true }).click();

    // 6. Launch local-files MCP connector via Showcase and Pin it
    await p.locator("[data-showcase-trigger]").click();
    await p.locator('[data-showcase-action="mcp-local-files"]').click();
    await expect(p.locator('[data-mcp-connector="local-files"]')).toBeVisible();
    await expect(p.locator("main")).toContainText("notes/initial.md");

    // Pin the local-files view with 1m auto-refresh interval via top-right ⋯ SurfaceActionMenu
    await p.locator("[data-surface-menu-trigger]").click();
    await p.locator("[data-surface-pin]").click();
    await p.locator("[data-pin-modal-interval]").selectOption("1m");
    await p.getByRole("button", { name: /App with records/i }).click();
    await expect(p.locator("[data-pinned-refresh-all]")).toBeVisible();
    await expect(p.locator("[data-pin-refresh-interval]")).toHaveValue("1m");

    // Verify encrypted vault persisted 1 MCP grant
    await p.getByRole("button", { name: "Settings", exact: true }).click();
    await p.locator('[data-settings-tab-btn="connections"]').click();
    await expect(
      p.locator('[data-runtime-vault-mcp="1"]'),
    ).toBeVisible();
    await p.getByRole("button", { name: "Close", exact: true }).click();

    // 7. Switch away from pinned view (making it inactive), add 2 files on disk, click Refresh All
    await p.locator("[data-new-view]").click();
    await expect(p.locator("[data-pa]")).toBeVisible();

    writeFileSync(join(filesDir, "notes", "added-one.md"), "# New One\nFresh update\n");
    writeFileSync(join(filesDir, "notes", "added-two.md"), "# New Two\nFresh update 2\n");

    await p.locator("[data-pinned-refresh-all]").click();
    const unreadBadge = p.locator("[data-pin-unread]").first();
    await expect(unreadBadge).toBeVisible();
    await expect(unreadBadge).toHaveText("+2");

    // Click pinned item -> unread badge clears automatically and new files are visible
    await p.locator("[data-pinned-item]").first().click();
    await expect(p.locator("[data-pin-unread]")).toHaveCount(0);
    await expect(p.locator("main")).toContainText("notes/added-one.md");
    await expect(p.locator("main")).toContainText("notes/added-two.md");

    // 8. Real server restart! Stop and restart preview with same vault & SQLite DB
    await stopChild(serverProc);
    serverProc = startIsolatedPreview(PROTECTED_PORT, serverEnv);
    await waitForServer(`${PROTECTED_ORIGIN}/api/auth/status`);

    // Reload page -> new server signing key requires re-unlock, then MCP grant restores automatically!
    await p.reload();
    await expect(p.locator("[data-auth-unlock-modal]")).toBeVisible();
    await p.locator("[data-auth-token-input]").fill(accessToken);
    await p.locator("[data-auth-submit]").click();
    await expect(p.locator("[data-auth-unlock-modal]")).toHaveCount(0);

    // Query /api/mcp status directly without re-connecting or re-granting -> local-files is already connected + read!
    const mcpStatusAfterRestart = await p.evaluate(async () => {
      const ws = localStorage.getItem("unapp.mcp.browser.1") || crypto.randomUUID();
      const res = await fetch("/api/mcp", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Personal-Agent": "1",
        },
        body: JSON.stringify({ workspace: ws, action: { op: "status" } }),
      });
      return res.json();
    });
    const lfStatus = (
      mcpStatusAfterRestart.value as Array<{ id: string; connected: boolean; grant: string }>
    ).find((x) => x.id === "local-files");
    expect(lfStatus?.connected).toBe(true);
    expect(lfStatus?.grant).toBe("read");

    // 9. Sign out from Settings -> Connections tab -> lock modal returns and API returns 401
    await p.getByRole("button", { name: "Settings", exact: true }).click();
    await p.locator('[data-settings-tab-btn="connections"]').click();
    await p.locator("[data-runtime-logout]").click();
    await expect(p.locator("[data-auth-unlock-modal]")).toBeVisible();

    const statusAfterLogout = await p.evaluate(async () => {
      const res = await fetch("/api/workspace/status", { credentials: "same-origin" });
      return res.status;
    });
    expect(statusAfterLogout).toBe(401);
  } finally {
    await stopChild(serverProc);
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("W12 Default loopback preview: zero login prompt, RuntimeSettingsPanel shows loopback & vault clear", async ({
  page: p,
}) => {
  await isolateOrigin(p, DEFAULT_ORIGIN);
  await p.goto("/");
  await expect(p.locator("[data-pa]")).toBeVisible();
  await expect(p.locator("[data-auth-unlock-modal]")).toHaveCount(0);

  await p.getByRole("button", { name: "Settings", exact: true }).click();
  const rtPanel = p.locator("[data-runtime-settings-panel]");
  await expect(rtPanel).toBeVisible();
  await rtPanel.locator('[data-settings-tab-btn="connections"]').click();
  await expect(rtPanel.locator('[data-runtime-access-mode="loopback"]')).toBeVisible();
  await expect(rtPanel.locator("[data-runtime-logout]")).toHaveCount(0);

  await rtPanel.locator("[data-runtime-clear-vault]").click();
  await expect(rtPanel.locator("[data-runtime-notice]")).toContainText(/Cleared|清空/i);
});
