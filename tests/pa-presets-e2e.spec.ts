import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FORBIDDEN_JARGON_PATTERNS } from "../src/components/paPresets/paPresetCatalogView.ts";

const PORT = Number(process.env.UNAPP_PA_PRESETS_E2E_PORT?.trim() || "4439");
const ORIGIN = `http://127.0.0.1:${PORT}`;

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
  throw new Error(`Timed out waiting for isolated PA Presets E2E server at ${url}`);
}

function apiHeaders(json = false): Record<string, string> {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    Origin: ORIGIN,
    "Sec-Fetch-Site": "same-origin",
    "X-Personal-Agent": "1",
    "X-UnApp-Language": "zh",
  };
}

test.describe("Stage U1: Categorized PA Preset Picker, Harness^2 Seeding & Edit-Mode One-Click Reset", () => {
  let serverProc: ChildProcess | null = null;
  let tempDir = "";

  test.beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "unapp-pa-presets-e2e-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tempDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tempDir, "runtime.json"),
      UNAPP_RUNTIME_CONFIG_PATH: join(tempDir, "runtime.json"),
      UNAPP_VAULT_DIR: join(tempDir, "vault"),
      UNAPP_VAULT_DISABLE: "1",
      OPENUI_TELEMETRY_DISABLED: "1",
      DO_NOT_TRACK: "1",
    };
    delete childEnv.UNAPP_ENABLE_TEST_DEMO;

    serverProc = spawn(
      process.execPath,
      [
        join(process.cwd(), "node_modules", "vite", "bin", "vite.js"),
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        String(PORT),
        "--strictPort",
      ],
      {
        cwd: process.cwd(),
        env: childEnv,
        stdio: "ignore",
      },
    );

    await waitForServer(ORIGIN);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("Create Full-Stack Builder PA from categorized picker with zero jargon, verify Harness^2 L1/L2 seed & one-click reset in edit mode", async ({
    page,
  }) => {
    // Set Chinese UI language before first load so category/role copy renders in zh-CN
    await page.addInitScript(() => {
      try {
        localStorage.setItem("personal-agent.language.1", "zh");
      } catch {
        /* ignore */
      }
    });

    await page.goto(ORIGIN, { waitUntil: "networkidle" });

    // 1. Open Create Assistant modal from PA rail
    const addBtn = page.locator("[data-pa-rail-add]");
    await expect(addBtn).toBeVisible({ timeout: 10_000 });
    await addBtn.click();

    const picker = page.locator('[data-pa-preset-picker="1"]');
    await expect(picker).toBeVisible({ timeout: 10_000 });

    // Wait for /api/pa-presets server hydration (fullstack-builder card appears)
    const fullstackCard = picker.locator('[data-pa-preset-card="fullstack-builder"]');
    await expect(fullstackCard).toBeVisible({ timeout: 10_000 });

    // 2. Switch across categories: 研发工程 -> 高效办公 -> 行程与生活 -> 研发工程
    await picker.locator('[data-pa-category="development"]').click();
    await expect(fullstackCard).toBeVisible();
    await expect(
      picker.locator('[data-pa-preset-card="reviewer-debugger"]'),
    ).toBeVisible();

    await picker.locator('[data-pa-category="office"]').click();
    await expect(
      picker.locator('[data-pa-preset-card="executive-comms"]'),
    ).toBeVisible();
    await expect(fullstackCard).toHaveCount(0);

    await picker.locator('[data-pa-category="travel-life"]').click();
    await expect(
      picker.locator('[data-pa-preset-card="trip-route-planner"]'),
    ).toBeVisible();

    await picker.locator('[data-pa-category="development"]').click();
    await expect(fullstackCard).toBeVisible();

    // Verify zero technical jargon anywhere inside the visible modal
    const modalText = (await picker.innerText()).trim();
    for (const pattern of FORBIDDEN_JARGON_PATTERNS) {
      expect(
        pattern.test(modalText),
        `Forbidden technical jargon matched ${pattern} in modal text`,
      ).toBe(false);
    }

    // 3. Select 「全栈开发搭档」, tweak name & avatar before creating
    await fullstackCard.click();
    const nameInput = picker.locator("[data-pa-name-input]");
    await expect(nameInput).toHaveValue("全栈开发搭档");

    await nameInput.fill("全栈架构搭档");
    await picker.locator("[data-pa-toggle-avatars]").click();
    await picker.locator('[data-pa-avatar-option="pa-scholar-owl"]').click();

    // Submit and wait for reload into newly created PA workspace
    await Promise.all([
      page.waitForLoadState("networkidle"),
      picker.locator("[data-pa-submit]").click(),
    ]);

    // Verify active PA header shows tweaked name & avatar
    const editTrigger = page.locator("[data-pa-edit-trigger]");
    await expect(editTrigger).toBeVisible({ timeout: 10_000 });
    await expect(editTrigger).toContainText("全栈架构搭档");

    // 4. Inspect created PA ID & verify Harness^2 L1/L2 seed on BOTH localStorage and server SQLite API
    const browserState = await page.evaluate(() => {
      const selectedId =
        sessionStorage.getItem("personal-agent.selected.1") ||
        localStorage.getItem("personal-agent.selected.1") ||
        "default";
      const dirRaw = localStorage.getItem("personal-agent.directory.1");
      const dir = dirRaw ? JSON.parse(dirRaw) : null;
      const harnessRaw = localStorage.getItem(
        `personal-agent.harness.1.${selectedId}`,
      );
      const harness = harnessRaw ? JSON.parse(harnessRaw) : null;
      return { selectedId, dir, harness };
    });

    expect(browserState.selectedId).not.toBe("default");
    const createdProfile = browserState.dir?.profiles?.find(
      (p: { id: string }) => p.id === browserState.selectedId,
    );
    expect(createdProfile?.name).toBe("全栈架构搭档");
    expect(createdProfile?.avatar).toBe("pa-scholar-owl");

    // Verify local Harness^2 ledger contains seed:fullstack-builder entries
    const localLedger = (browserState.harness?.ledger ?? []) as Array<{
      entryId: string;
    }>;
    expect(
      localLedger.some((e) => e.entryId.startsWith("seed:fullstack-builder:")),
    ).toBe(true);

    // Verify server /api/pas/:id persisted the full PaSeedRecord + compiled fragment
    const serverDetailRes = await fetch(
      `${ORIGIN}/api/pas/${encodeURIComponent(browserState.selectedId)}?lang=zh`,
      { method: "GET", headers: apiHeaders(false) },
    );
    expect(serverDetailRes.status).toBe(200);
    const serverDetail = (await serverDetailRes.json()) as {
      ok: boolean;
      seeded: boolean;
      record: {
        presetId: string;
        profile: { name: string; avatar: string };
        l1Policy: {
          codingSessionPolicy?: {
            enabled: boolean;
            preferredWorktreeMode: string;
          };
        };
        l2Policy: { preferredComponents: string[] };
        ledger: Array<{ entryId: string; provenance: string }>;
      };
      compiled: { cacheKey: string; staticRoleFragment: string };
    };
    expect(serverDetail.ok).toBe(true);
    expect(serverDetail.seeded).toBe(true);
    expect(serverDetail.record.presetId).toBe("fullstack-builder");
    expect(
      serverDetail.record.l1Policy.codingSessionPolicy?.preferredWorktreeMode,
    ).toBe("git-worktree");
    expect(serverDetail.record.l2Policy.preferredComponents.length).toBeGreaterThan(
      2,
    );
    expect(
      serverDetail.record.ledger.some(
        (e) => e.provenance === "seed:fullstack-builder",
      ),
    ).toBe(true);
    expect(serverDetail.compiled.cacheKey.startsWith("pa_h2_")).toBe(true);

    // 5. Open Edit Assistant modal and test one-click "Reset to role defaults"
    await editTrigger.click();
    const editModal = page.locator('[data-pa-modal="edit"][data-pa-preset-picker="1"]');
    await expect(editModal).toBeVisible({ timeout: 10_000 });
    await expect(
      editModal.locator('[data-pa-origin-preset="fullstack-builder"]'),
    ).toBeVisible({ timeout: 10_000 });

    const resetBtn = editModal.locator("[data-pa-reset-preset-btn]");
    await expect(resetBtn).toBeVisible();
    await resetBtn.click();

    const confirmResetBtn = editModal.locator("[data-pa-reset-preset-confirm]");
    await expect(confirmResetBtn).toBeVisible();
    await confirmResetBtn.click();

    // Verify form fields restored to role defaults & notice displayed
    await expect(editModal.locator("[data-pa-reset-notice]")).toBeVisible({
      timeout: 10_000,
    });
    await expect(editModal.locator("[data-pa-name-input]")).toHaveValue(
      "全栈开发搭档",
    );

    // Save changes and confirm sidebar updates to restored default name & avatar
    await editModal.locator("[data-pa-submit]").click();
    await expect(editModal).toHaveCount(0);
    await expect(editTrigger).toContainText("全栈开发搭档");

    const afterResetRes = await fetch(
      `${ORIGIN}/api/pas/${encodeURIComponent(browserState.selectedId)}?lang=zh`,
      { method: "GET", headers: apiHeaders(false) },
    );
    expect(afterResetRes.status).toBe(200);
    const afterReset = (await afterResetRes.json()) as {
      record: { profile: { name: string; avatar: string } };
    };
    expect(afterReset.record.profile.name).toBe("全栈开发搭档");
    expect(afterReset.record.profile.avatar).toBe("pa-astro-beaver");
  });
});
