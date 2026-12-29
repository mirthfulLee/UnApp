import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DESKTOP_PORT = Number(process.env.UNAPP_13A_DESKTOP_PORT?.trim() || "4328");
const COMPANION_PORT = Number(
  process.env.UNAPP_13A_COMPANION_PORT?.trim() || "4329",
);
const DESKTOP_ORIGIN = `http://127.0.0.1:${DESKTOP_PORT}`;
const COMPANION_ORIGIN = `http://127.0.0.1:${COMPANION_PORT}`;

const FORBIDDEN_JARGON = [
  /\b0\.0\.0\.0\b/,
  /\bHMAC\b/i,
  /\bBearer\b/,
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

test.describe("Phase 13A Mobile Companion: Dynamic Port Exposure, QR/6-Digit Pairing, Real-Time Sync, and Revocation", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-13a-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(DESKTOP_PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
      UNAPP_VAULT_DISABLE: "1",
    };
    delete childEnv.UNAPP_ENABLE_TEST_DEMO;
    delete childEnv.UNAPP_ACCESS_TOKEN;

    serverProc = spawn(
      process.execPath,
      [
        join(process.cwd(), "node_modules", "vite", "bin", "vite.js"),
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        String(DESKTOP_PORT),
        "--strictPort",
      ],
      {
        cwd: process.cwd(),
        env: childEnv,
        stdio: "ignore",
      },
    );
    await waitForServer(DESKTOP_ORIGIN);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("Desktop enables mobile port, renders offline SVG QR & 6-digit code cleanly; 390px mobile pairs via code & ?pair= ticket, syncs desktop PApp, and locks out upon disconnect", async ({
    browser,
  }) => {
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
              title: "Weekend Packing List",
              items: ["Passport", "USB-C Charger", "Sunglasses"],
            },
          },
        });
      }
      return route.continue();
    });

    await desktopPage.goto(DESKTOP_ORIGIN + "/?stream=off");
    await expect(desktopPage.locator("[data-pa]")).toBeVisible();

    // 1. Create a PApp on Desktop so we can verify real-time sync to mobile
    await desktopPage.locator("[data-pa]").fill("Make a weekend packing list");
    await desktopPage.locator(".composer .send").click();
    await desktopPage
      .getByRole("button", { name: "Apply changes", exact: true })
      .click();
    await expect(desktopPage.locator(".checklist")).toContainText("Passport");
    await expect(desktopPage.locator("body")).toContainText("Weekend Packing List");

    // Wait briefly for server SQLite auto-save
    await desktopPage.waitForTimeout(500);

    // 2. Open Settings -> Mobile tab on Desktop
    await desktopPage.locator("[data-settings-trigger]").click();
    const settingsPanel = desktopPage.locator("[data-settings-panel]");
    await expect(settingsPanel).toBeVisible();
    await settingsPanel.locator('[data-settings-tab-btn="mobile"]').click();
    await expect(settingsPanel).toHaveAttribute("data-settings-tab", "mobile");

    // Initially off
    await expect(
      settingsPanel.locator("[data-companion-listening]"),
    ).toHaveAttribute("data-companion-listening", "false");

    // Configure isolated companion port and toggle ON
    const portInput = settingsPanel.locator("[data-companion-port-input]");
    await portInput.fill(String(COMPANION_PORT));
    await settingsPanel.locator("[data-companion-toggle]").click();

    await expect(
      settingsPanel.locator("[data-companion-listening]"),
    ).toHaveAttribute("data-companion-listening", "true", { timeout: 10_000 });

    // Verify local offline SVG QR code and 6-digit pairing code render cleanly
    const qrImg = settingsPanel.locator("[data-companion-qr]");
    await expect(qrImg).toBeVisible();
    const qrSrc = await qrImg.getAttribute("src");
    expect(qrSrc).toMatch(/^data:image\/svg\+xml/);
    await expect
      .poll(() =>
        qrImg.evaluate(
          (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
        ),
      )
      .toBe(true);

    const codeEl = settingsPanel.locator("[data-companion-code]");
    const pairingCode = (await codeEl.getAttribute("data-companion-code")) ?? "";
    expect(pairingCode).toMatch(/^\d{6}$/);

    // Verify zero forbidden jargon in EN
    const enSettingsText = await settingsPanel.innerText();
    for (const re of FORBIDDEN_JARGON) {
      expect(enSettingsText, `Forbidden jargon ${re} in EN Mobile settings`).not.toMatch(re);
    }

    // Verify manifest & icons are served cleanly on desktop
    const manifestRes = await desktopPage.evaluate(async () => {
      const r = await fetch("/manifest.webmanifest");
      return { status: r.status, json: await r.json() };
    });
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.json.name).toBe("UnApp");

    // 3. Open Mobile Context #1 (390x844) on the dynamic companion port -> Pairing Gate
    const mobileCtx1 = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    });
    const mobilePage1 = await mobileCtx1.newPage();
    const mobileErrors: string[] = [];
    mobilePage1.on("pageerror", (e) => mobileErrors.push(e.message));

    await mobilePage1.goto(COMPANION_ORIGIN + "/");
    const pairingGate = mobilePage1.locator("[data-mobile-pairing-gate]");
    await expect(pairingGate).toBeVisible({ timeout: 10_000 });

    // Check zero horizontal overflow on 390px pairing gate
    const gateOverflow = await mobilePage1.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(gateOverflow).toBe(false);

    // Check zero forbidden jargon on pairing gate
    const gateText = await pairingGate.innerText();
    for (const re of FORBIDDEN_JARGON) {
      expect(gateText, `Forbidden jargon ${re} on MobilePairingGate`).not.toMatch(re);
    }

    // Unauthenticated API access from mobile context must return 401
    const unauthStatus = await mobilePage1.evaluate(async () => {
      const r = await fetch("/api/workspace/state?scope=default&paId=default", {
        headers: { "X-Personal-Agent": "1" },
      });
      return r.status;
    });
    expect(unauthStatus).toBe(401);

    // Wrong 6-digit code shows clear error
    const wrongCode = pairingCode === "000000" ? "999999" : "000000";
    await mobilePage1.locator("[data-pairing-code-input]").fill(wrongCode);
    await mobilePage1.locator("[data-pairing-submit]").click();
    await expect(mobilePage1.locator("[data-pairing-error]")).toBeVisible();

    // Enter valid 6-digit pairing code + custom device name -> unlocks & syncs Desktop PApp
    await mobilePage1.locator("[data-pairing-code-input]").fill(pairingCode);
    await mobilePage1
      .locator("[data-pairing-device-input]")
      .fill("My Test iPhone");
    await mobilePage1.locator("[data-pairing-submit]").click();

    await expect(pairingGate).toBeHidden({ timeout: 10_000 });
    await expect(mobilePage1.locator("body")).toContainText(
      "Weekend Packing List",
      { timeout: 10_000 },
    );
    await expect(mobilePage1.locator("body")).toContainText("Passport");

    // Zero horizontal overflow on 390px synced mobile main screen
    const mobileMainOverflow = await mobilePage1.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(mobileMainOverflow).toBe(false);

    // Verify mobile Settings -> Mobile tab shows remote connected card (NOT desktop host toggle)
    await mobilePage1.locator("[data-sidebar-expand]").click();
    await mobilePage1.locator("[data-settings-trigger-mobile]").click();
    const mobileSettings = mobilePage1.locator("[data-settings-panel]");
    await expect(mobileSettings).toBeVisible();
    await mobileSettings.locator('[data-settings-tab-btn="mobile"]').click();
    await expect(
      mobileSettings.locator('[data-companion-settings="remote"]'),
    ).toBeVisible();
    await expect(
      mobileSettings.locator("[data-companion-self-disconnect]"),
    ).toBeVisible();
    await expect(
      mobileSettings.locator("[data-companion-toggle]"),
    ).toHaveCount(0);
    const mobileSettingsOverflow = await mobilePage1.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(mobileSettingsOverflow).toBe(false);
    await mobilePage1.keyboard.press("Escape");

    // Verify remote mobile cannot mutate desktop allowedLocalDirs (403)
    const remoteDirStatus = await mobilePage1.evaluate(async () => {
      const r = await fetch("/api/runtime/settings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Personal-Agent": "1",
        },
        body: JSON.stringify({ allowedLocalDirs: [] }),
      });
      return r.status;
    });
    expect(remoteDirStatus).toBe(403);

    // 4. Test QR ?pair=<ticket> one-tap auto-pairing in Mobile Context #2 (390x844)
    const freshPairing = await desktopPage.evaluate(async () => {
      const r = await fetch("/api/companion/pairing", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Personal-Agent": "1",
        },
        body: "{}",
      });
      return r.json();
    });
    expect(freshPairing.ok).toBe(true);
    const ticket = new URL(freshPairing.pairing.pairUrl).searchParams.get("pair");
    expect(ticket).toBeTruthy();

    const mobileCtx2 = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const mobilePage2 = await mobileCtx2.newPage();
    await mobilePage2.goto(
      `${COMPANION_ORIGIN}/?pair=${encodeURIComponent(ticket!)}`,
    );
    await expect(mobilePage2.locator("body")).toContainText(
      "Weekend Packing List",
      { timeout: 10_000 },
    );
    await expect(mobilePage2.locator("[data-mobile-pairing-gate]")).toHaveCount(0);
    // URL must have stripped one-time ?pair= parameter via history.replaceState
    expect(new URL(mobilePage2.url()).searchParams.has("pair")).toBe(false);
    await mobileCtx2.close();

    // 5. Desktop refreshes Mobile settings, sees "My Test iPhone", and clicks Disconnect
    await settingsPanel.locator('[data-settings-tab-btn="general"]').click();
    await settingsPanel.locator('[data-settings-tab-btn="mobile"]').click();
    await expect(
      settingsPanel.locator("[data-companion-devices-section]"),
    ).toContainText("My Test iPhone");

    const iphoneRow = settingsPanel
      .locator(".rtCompanionDeviceRow")
      .filter({ hasText: "My Test iPhone" });
    await iphoneRow.locator("[data-companion-disconnect]").click();
    await expect(
      settingsPanel.locator("[data-companion-devices-section]"),
    ).not.toContainText("My Test iPhone");

    // Mobile Context #1 immediately falls back to pairing gate on next interaction/reload
    await mobilePage1.reload();
    await expect(
      mobilePage1.locator("[data-mobile-pairing-gate]"),
    ).toBeVisible({ timeout: 10_000 });

    // Switch Desktop to Chinese and verify Mobile settings tab stays 100% pure (zero jargon, zero PApp/轻应用)
    await settingsPanel.locator('[data-settings-tab-btn="general"]').click();
    await settingsPanel.locator('[data-runtime-lang="zh"]').click();
    await settingsPanel.locator('[data-settings-tab-btn="mobile"]').click();
    await expect(
      settingsPanel.locator('[data-companion-settings="desktop"]'),
    ).toBeVisible();
    await expect(settingsPanel).toContainText("个人助手与任务");
    const zhSettingsText = await settingsPanel.innerText();
    expect(zhSettingsText).toContain("个人助手与任务");
    expect(zhSettingsText).not.toContain("PApp");
    expect(zhSettingsText).not.toContain("轻应用");
    for (const re of FORBIDDEN_JARGON) {
      expect(zhSettingsText, `Forbidden jargon ${re} in ZH Mobile settings`).not.toMatch(re);
    }

    // 6. Desktop turns Mobile Connection OFF -> companion port stops immediately
    await settingsPanel.locator("[data-companion-toggle]").click();
    await expect(
      settingsPanel.locator("[data-companion-listening]"),
    ).toHaveAttribute("data-companion-listening", "false");

    await mobileCtx1.close();
    await desktopCtx.close();

    expect(desktopErrors).toEqual([]);
    expect(mobileErrors).toEqual([]);
  });
});
