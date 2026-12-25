import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PROD_PURITY_PORT = Number(
  process.env.UNAPP_PROD_PURITY_PORT?.trim() || "4311",
);
const PROD_PURITY_ORIGIN = `http://127.0.0.1:${PROD_PURITY_PORT}`;

const FORBIDDEN_PATTERNS = [
  /\bLocal\s*Demo\b/i,
  /\bOffline\s*Demo\b/i,
  /\bDemo\s*Stream\b/i,
  /\bdemo-stream\b/i,
  /本地演示/,
  /离线演示/,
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
  throw new Error(`Timed out waiting for isolated product server at ${url}`);
}

test.describe("Product mode UI purity (UNAPP_ENABLE_TEST_DEMO unset)", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-prod-purity-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PROD_PURITY_PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
      UNAPP_VAULT_DISABLE: "1",
    };
    delete childEnv.UNAPP_ENABLE_TEST_DEMO;
    delete childEnv.UNAPP_AGENT;
    delete childEnv.UNAPP_PROVIDER;

    serverProc = spawn(
      process.execPath,
      [
        join(process.cwd(), "node_modules", "vite", "bin", "vite.js"),
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        String(PROD_PURITY_PORT),
        "--strictPort",
      ],
      {
        cwd: process.cwd(),
        env: childEnv,
        stdio: "ignore",
      },
    );
    await waitForServer(PROD_PURITY_ORIGIN);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("Main UI, Header, Settings, RuntimeSettingsPanel, Showcase, and PersonalCenter contain zero Local Demo / Offline Demo / Demo Stream elements in both EN and ZH", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== PROD_PURITY_ORIGIN) return route.abort();
      return route.continue();
    });

    await page.goto(PROD_PURITY_ORIGIN + "/");
    await expect(page.locator("[data-pa]")).toBeVisible();

    // Ensure test-demo meta tag is NOT injected in production mode
    await expect(
      page.locator('meta[name="unapp-test-demo"]'),
    ).toHaveCount(0);

    // Header backend button opens Runtime Settings (not legacy Local demo ModePicker)
    await expect(page.locator("[data-runtime-header-btn]")).toBeVisible();

    const assertNoForbiddenText = async (scopeLabel: string) => {
      const bodyText = await page.locator("body").innerText();
      for (const re of FORBIDDEN_PATTERNS) {
        expect(
          bodyText,
          `Forbidden test-demo text ${re} found in ${scopeLabel}`,
        ).not.toMatch(re);
      }
    };

    // 1. Check main English screen
    await assertNoForbiddenText("EN main screen");

    // 2. Open RuntimeSettingsPanel via header backend button and verify only 2 real groups
    await page.locator("[data-runtime-header-btn]").click();
    const panel = page.locator("[data-runtime-settings-panel]");
    await expect(panel).toBeVisible();
    await expect(panel.locator('[data-runtime-group="subscription"]')).toBeVisible();
    await expect(panel.locator('[data-runtime-group="protocol"]')).toBeVisible();
    await expect(panel.locator('[data-runtime-group="demo"]')).toHaveCount(0);
    await expect(panel.locator('[data-runtime-agent="demo-stream"]')).toHaveCount(0);
    await assertNoForbiddenText("EN RuntimeSettingsPanel");

    // 3. Switch to Simplified Chinese live and verify RuntimeSettingsPanel + main UI
    await panel.locator('[data-runtime-lang="zh"]').click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(panel.locator('[data-runtime-group="demo"]')).toHaveCount(0);
    await assertNoForbiddenText("ZH RuntimeSettingsPanel");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await assertNoForbiddenText("ZH main screen");

    // 4. Open Settings modal (ZH) -> no Local Demo / ModePicker entry, then check PersonalCenter
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await assertNoForbiddenText("ZH Settings modal");
    const personalBtn = page.getByRole("button", { name: "个人智能", exact: true });
    if (await personalBtn.isVisible()) {
      await personalBtn.click();
      await assertNoForbiddenText("ZH PersonalCenter modal");
    }
    await page.keyboard.press("Escape");

    // 5. Open Showcase modal (ZH) -> no demo-stream text
    await page.locator("[data-showcase-trigger]").click();
    await expect(page.locator("[data-showcase-panel]")).toBeVisible();
    await assertNoForbiddenText("ZH ShowcasePanel");
    await page.keyboard.press("Escape");

    // 6. Verify /api/status payload from browser context excludes demo-stream
    const statusJson = await page.evaluate(async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const r = await fetch("/api/status", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Personal-Agent": "1",
          },
          body: "{}",
        });
        const body = await r.json();
        if (body && Array.isArray(body.agents)) return body;
        await new Promise((res) => setTimeout(res, 250));
      }
      throw new Error("Failed to obtain /api/status with agents[]");
    });
    expect(statusJson.agents.length).toBe(18);
    expect(
      statusJson.agents.some(
        (a: { id: string; category: string }) =>
          a.id === "demo-stream" || a.category === "demo",
      ),
    ).toBe(false);
    expect(statusJson.providers["demo-stream"]).toBeUndefined();

    expect(errors).toEqual([]);
  });
});
