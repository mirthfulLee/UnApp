import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SHELL_PORT = Number(process.env.UNAPP_14_SHELL_PORT?.trim() || "4361");
const DESKTOP_PORT = Number(process.env.UNAPP_14_DESKTOP_PORT?.trim() || "4362");
const COMPANION_PORT = Number(
  process.env.UNAPP_14_COMPANION_PORT?.trim() || "4363",
);

const SHELL_ORIGIN = `http://127.0.0.1:${SHELL_PORT}`;
const DESKTOP_ORIGIN = `http://127.0.0.1:${DESKTOP_PORT}`;
const COMPANION_ORIGIN = `http://127.0.0.1:${COMPANION_PORT}`;

const FORBIDDEN_JARGON = [
  /\b0\.0\.0\.0\b/,
  /\bHMAC\b/i,
  /\bnonce\b/i,
  /\bPBKDF2\b/i,
  /\bCORS\b/,
  /\bBearer\b/,
  /\bSHA-256\b/i,
  /\bCGNAT\b/i,
  /\bACP\b/,
  /read-only isolation/i,
  /\bloopback\b/i,
  /\bSQLite\b/i,
  /\bVault\b/,
  /\b0600\b/,
  /\bWorkspace\b/i,
  /工作区/,
];

async function waitForServer(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for isolated server at ${url}`);
}

function spawnIsolatedPreview(port: number, dataDir: string): ChildProcess {
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_PORT: String(port),
    UNAPP_WORKSPACE_DB: join(dataDir, "workspace.sqlite"),
    UNAPP_RUNTIME_CONFIG: join(dataDir, "runtime.json"),
    UNAPP_VAULT_DISABLE: "1",
  };
  delete childEnv.UNAPP_ENABLE_TEST_DEMO;
  delete childEnv.UNAPP_ACCESS_TOKEN;
  delete childEnv.UNAPP_BIND_HOST;

  return spawn(
    process.execPath,
    [
      join(process.cwd(), "node_modules", "vite", "bin", "vite.js"),
      "preview",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    {
      cwd: process.cwd(),
      env: childEnv,
      stdio: "ignore",
    },
  );
}

async function stopChild(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.killed) return;
  proc.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 300));
  if (!proc.killed) proc.kill("SIGKILL");
}

test.describe("Phase 14 Cross-Origin Mobile Link & 3-Layer Connection Matching Verification", () => {
  let shellProc: ChildProcess | null = null;
  let desktopProc: ChildProcess | null = null;
  let shellDir = "";
  let desktopDir = "";

  test.beforeAll(async () => {
    shellDir = mkdtempSync(join(tmpdir(), "unapp-14-shell-pw-"));
    desktopDir = mkdtempSync(join(tmpdir(), "unapp-14-desktop-pw-"));
    shellProc = spawnIsolatedPreview(SHELL_PORT, shellDir);
    desktopProc = spawnIsolatedPreview(DESKTOP_PORT, desktopDir);
    await Promise.all([
      waitForServer(SHELL_ORIGIN),
      waitForServer(DESKTOP_ORIGIN),
    ]);
  });

  test.afterAll(async () => {
    await Promise.all([stopChild(shellProc), stopChild(desktopProc)]);
    if (shellDir) rmSync(shellDir, { recursive: true, force: true });
    if (desktopDir) rmSync(desktopDir, { recursive: true, force: true });
  });

  test("Cross-origin 390px mobile shell enters desktop IP:port, verifies 4-char Host ID, connects via 4-digit desktop match approval & remote connection key, syncs live PApp, and revokes cleanly", async ({
    browser,
  }) => {
    // 1. Desktop Host (port 4362 -> companion port 4363)
    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 920 },
    });
    const desktopPage = await desktopCtx.newPage();
    const desktopErrors: string[] = [];
    desktopPage.on("pageerror", (e) => desktopErrors.push(e.message));

    await desktopPage.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== DESKTOP_ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        return route.fulfill({
          json: {
            intent: {
              action: "createList",
              title: "Remote Sync Packing List",
              items: ["Passport", "Power Bank", "Headphones"],
            },
          },
        });
      }
      return route.continue();
    });

    await desktopPage.goto(DESKTOP_ORIGIN + "/?stream=off");
    await expect(desktopPage.locator("[data-pa]")).toBeVisible();

    // Create a real PApp on the Remote Desktop host
    await desktopPage.locator("[data-pa]").fill("Create a remote packing list");
    await desktopPage.locator(".composer .send").click();
    await desktopPage
      .getByRole("button", { name: "Apply changes", exact: true })
      .click();
    await expect(desktopPage.locator(".checklist")).toContainText("Passport");
    await desktopPage.waitForTimeout(500);

    // Open Desktop Settings -> Mobile
    await desktopPage.locator("[data-settings-trigger]").click();
    const settingsPanel = desktopPage.locator("[data-settings-panel]");
    await expect(settingsPanel).toBeVisible();
    await settingsPanel.locator('[data-settings-tab-btn="mobile"]').click();

    // Capture Desktop 4-char Host ID tag
    const hostTagEl = settingsPanel.locator("[data-companion-host-tag]");
    await expect(hostTagEl).toBeVisible();
    const desktopHostTag =
      (await hostTagEl.getAttribute("data-companion-host-tag")) ?? "";
    expect(desktopHostTag).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);

    // Configure companion port 4363 and enable Mobile Connection
    await settingsPanel
      .locator("[data-companion-port-input]")
      .fill(String(COMPANION_PORT));
    await settingsPanel.locator("[data-companion-toggle]").click();
    await expect(
      settingsPanel.locator("[data-companion-listening]"),
    ).toHaveAttribute("data-companion-listening", "true", { timeout: 10_000 });

    // Configure optional external domain and verify custom link capsule appears
    await settingsPanel
      .locator("[data-companion-external-url-input]")
      .fill("https://unapp.example.com");
    await settingsPanel.locator("[data-companion-save-external-url]").click();
    await expect(
      settingsPanel.locator('[data-companion-addr="custom:external"]'),
    ).toBeVisible();

    // Configure Remote Connection Key
    await settingsPanel
      .locator("[data-companion-access-key-input]")
      .fill("RemotePass#2026");
    await settingsPanel.locator("[data-companion-save-access-key]").click();
    await expect(
      settingsPanel.locator("[data-companion-has-key]"),
    ).toHaveAttribute("data-companion-has-key", "true");

    // Verify zero forbidden jargon on Desktop Mobile settings (EN)
    const desktopEnText = await settingsPanel.innerText();
    for (const re of FORBIDDEN_JARGON) {
      expect(desktopEnText, `Forbidden jargon ${re} in EN settings`).not.toMatch(
        re,
      );
    }

    // 2. Mobile Context #1 (390x844) on SEPARATE Shell Origin (4361) -> Cross-origin 4-digit Match Approval
    const mobileCtx1 = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    });
    const mobilePage1 = await mobileCtx1.newPage();
    const mobileErrors1: string[] = [];
    mobilePage1.on("pageerror", (e) => mobileErrors1.push(e.message));

    await mobilePage1.goto(`${SHELL_ORIGIN}/?companion=1`);
    const pairingGate1 = mobilePage1.locator("[data-mobile-pairing-gate]");
    await expect(pairingGate1).toBeVisible({ timeout: 10_000 });

    // Check zero horizontal overflow and zero jargon on 390px gate
    const gate1Overflow = await mobilePage1.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(gate1Overflow).toBe(false);
    const gate1Text = await pairingGate1.innerText();
    for (const re of FORBIDDEN_JARGON) {
      expect(gate1Text, `Forbidden jargon ${re} on gate`).not.toMatch(re);
    }

    // Enter remote desktop IP:port (127.0.0.1:4363) and click Check
    await mobilePage1
      .locator("[data-pairing-link-input]")
      .fill(`127.0.0.1:${COMPANION_PORT}`);
    await mobilePage1.locator("[data-pairing-probe-btn]").click();

    // Host identity card must show exact 4-char Host ID matching Desktop
    const probedTag = mobilePage1.locator("[data-pairing-host-tag]");
    await expect(probedTag).toBeVisible({ timeout: 10_000 });
    expect(await probedTag.getAttribute("data-pairing-host-tag")).toBe(
      desktopHostTag,
    );

    // Choose "Desktop confirm" (4-digit bidirectional match code)
    await mobilePage1.locator('[data-pairing-method="approval_match"]').click();
    await mobilePage1
      .locator("[data-pairing-device-input]")
      .fill("CrossOrigin Match Phone");
    await mobilePage1.locator("[data-pairing-match-request]").click();

    const mobileMatchEl = mobilePage1.locator("[data-pairing-match-code]");
    await expect(mobileMatchEl).toBeVisible({ timeout: 10_000 });
    const mobileMatchCode =
      (await mobileMatchEl.getAttribute("data-pairing-match-code")) ?? "";
    expect(mobileMatchCode).toMatch(/^\d{4}$/);

    // Desktop live-polls pending request and shows the EXACT SAME 4-digit match code!
    const desktopPendingBox = settingsPanel.locator(
      "[data-companion-pending-matches]",
    );
    await expect(desktopPendingBox).toBeVisible({ timeout: 10_000 });
    await expect(desktopPendingBox).toContainText("CrossOrigin Match Phone");
    const desktopMatchCodeEl = desktopPendingBox.locator(
      "[data-companion-match-code]",
    );
    expect(
      await desktopMatchCodeEl.getAttribute("data-companion-match-code"),
    ).toBe(mobileMatchCode);

    // Desktop clicks Allow -> Mobile #1 auto-connects cross-origin and renders Desktop's PApp!
    await desktopPendingBox
      .locator("[data-companion-match-approve]")
      .first()
      .click();

    await expect(pairingGate1).toBeHidden({ timeout: 10_000 });
    await expect(mobilePage1.locator("body")).toContainText(
      "Remote Sync Packing List",
      { timeout: 10_000 },
    );
    await expect(mobilePage1.locator("body")).toContainText("Passport");

    // Mobile #1 interacts with the synced checklist cross-origin and saves back to 4363
    const firstCheckbox = mobilePage1
      .locator('.checklist input[type="checkbox"]')
      .first();
    await expect(firstCheckbox).toBeVisible();
    await firstCheckbox.check();
    await mobilePage1.waitForTimeout(500);

    // Verify 0 horizontal overflow on synced 390px mobile screen
    const syncedOverflow = await mobilePage1.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(syncedOverflow).toBe(false);

    // Open Mobile #1 Settings -> Mobile: shows remote origin, 4-char Host ID, saved computers list
    await mobilePage1.locator("[data-sidebar-expand]").click();
    await mobilePage1.locator("[data-settings-trigger-mobile]").click();
    const mobileSettings1 = mobilePage1.locator("[data-settings-panel]");
    await expect(mobileSettings1).toBeVisible();
    await mobileSettings1.locator('[data-settings-tab-btn="mobile"]').click();
    await expect(
      mobileSettings1.locator('[data-companion-settings="remote"]'),
    ).toBeVisible();
    await expect(
      mobileSettings1.locator("[data-companion-remote-origin]"),
    ).toContainText(COMPANION_ORIGIN);
    await expect(
      mobileSettings1.locator("[data-companion-remote-desktop]"),
    ).toContainText(desktopHostTag);
    await expect(
      mobileSettings1.locator("[data-companion-saved-links]"),
    ).toBeVisible();
    await mobilePage1.keyboard.press("Escape");

    // 3. Mobile Context #2 (390x844) on Shell Origin (4361) -> Cross-origin Remote Connection Key verification
    const mobileCtx2 = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const mobilePage2 = await mobileCtx2.newPage();
    const mobileErrors2: string[] = [];
    mobilePage2.on("pageerror", (e) => mobileErrors2.push(e.message));

    await mobilePage2.goto(`${SHELL_ORIGIN}/?companion=1`);
    const pairingGate2 = mobilePage2.locator("[data-mobile-pairing-gate]");
    await expect(pairingGate2).toBeVisible({ timeout: 10_000 });

    await mobilePage2
      .locator("[data-pairing-link-input]")
      .fill(`127.0.0.1:${COMPANION_PORT}`);
    await mobilePage2.locator("[data-pairing-probe-btn]").click();
    await expect(mobilePage2.locator("[data-pairing-host-tag]")).toBeVisible({
      timeout: 10_000,
    });

    await mobilePage2.locator('[data-pairing-method="access_key"]').click();
    // Wrong key shows clear error
    await mobilePage2
      .locator("[data-pairing-access-key-input]")
      .fill("WrongKey12345");
    await mobilePage2.locator("[data-pairing-key-submit]").click();
    await expect(mobilePage2.locator("[data-pairing-error]")).toBeVisible({
      timeout: 10_000,
    });

    // Correct remote connection key succeeds cross-origin via pure-TS challenge proof
    await mobilePage2
      .locator("[data-pairing-access-key-input]")
      .fill("RemotePass#2026");
    await mobilePage2
      .locator("[data-pairing-device-input]")
      .fill("Traveler iPhone");
    await mobilePage2.locator("[data-pairing-key-submit]").click();

    await expect(pairingGate2).toBeHidden({ timeout: 10_000 });
    await expect(mobilePage2.locator("body")).toContainText(
      "Remote Sync Packing List",
      { timeout: 10_000 },
    );
    await expect(mobilePage2.locator("body")).toContainText("Passport");

    // Verify checklist item checked on Mobile #1 was synced through Desktop SQLite to Mobile #2!
    await expect(
      mobilePage2.locator('.checklist input[type="checkbox"]').first(),
    ).toBeChecked();

    await mobileCtx2.close();

    // 4. Desktop disconnects "CrossOrigin Match Phone" -> Mobile #1 immediately falls back to verification gate!
    const deviceRow = settingsPanel
      .locator(".rtCompanionDeviceRow")
      .filter({ hasText: "CrossOrigin Match Phone" });
    await expect(deviceRow).toBeVisible({ timeout: 10_000 });
    await deviceRow.locator("[data-companion-disconnect]").click();
    await expect(
      settingsPanel.locator("[data-companion-devices-section]"),
    ).not.toContainText("CrossOrigin Match Phone");

    await mobilePage1.reload();
    await expect(
      mobilePage1.locator("[data-mobile-pairing-gate]"),
    ).toBeVisible({ timeout: 10_000 });

    // Switch Desktop to Chinese and confirm verb-first task terminology + zero PApp/轻应用/technical jargon
    await settingsPanel.locator('[data-settings-tab-btn="general"]').click();
    await settingsPanel.locator('[data-runtime-lang="zh"]').click();
    await settingsPanel.locator('[data-settings-tab-btn="mobile"]').click();
    await expect(
      settingsPanel.locator('[data-companion-settings="desktop"]'),
    ).toBeVisible();
    await expect(settingsPanel).toContainText("个人助手与任务");
    const desktopZhText = await settingsPanel.innerText();
    expect(desktopZhText).toContain("个人助手与任务");
    expect(desktopZhText).not.toContain("PApp");
    expect(desktopZhText).not.toContain("轻应用");
    for (const re of FORBIDDEN_JARGON) {
      expect(desktopZhText, `Forbidden jargon ${re} in ZH settings`).not.toMatch(
        re,
      );
    }

    // Turn companion OFF cleanly
    await settingsPanel.locator("[data-companion-toggle]").click();
    await expect(
      settingsPanel.locator("[data-companion-listening]"),
    ).toHaveAttribute("data-companion-listening", "false");

    await mobileCtx1.close();
    await desktopCtx.close();

    expect(desktopErrors).toEqual([]);
    expect(mobileErrors1).toEqual([]);
    expect(mobileErrors2).toEqual([]);
  });
});
