import { test, expect, type Page } from "@playwright/test";

const origin = "http://127.0.0.1:4217";
test.use({
  baseURL: origin,
  viewport: { width: 1440, height: 920 },
});
test.describe.configure({ mode: "serial" });

async function isolateOffline(p: Page) {
  const errors: string[] = [];
  p.on("pageerror", (e) => {
    errors.push(e.message);
    throw e;
  });
  p.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== origin) return r.abort();
    return r.continue();
  });
  return { errors };
}

test("Runtime Settings Panel: Universal ACP provider selection, preset switcher, custom command validation, and bilingual hot switch", async ({
  page: p,
}) => {
  const { errors } = await isolateOffline(p);

  await p.goto("/");
  await expect(p.locator("[data-pa]")).toBeVisible();

  // Prove zero page reload during bilingual hot switch
  await p.evaluate(() => {
    (window as unknown as Record<string, unknown>).__ACP_HOT_MARKER__ = "alive";
  });

  // Open Runtime & Connectors Settings Panel
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator('[data-open-runtime-settings="true"]').click();
  const panel = p.locator("[data-runtime-settings-panel]");
  await expect(panel).toBeVisible();

  // Switch active provider to ACP (Universal)
  const acpBtn = panel.locator('[data-runtime-provider="acp"]');
  await expect(acpBtn).toBeVisible();
  await expect(acpBtn).toContainText("ACP (Universal)");
  await acpBtn.click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("acp");
  await expect(acpBtn).toHaveAttribute("aria-pressed", "true");

  // Inspect Universal ACP configuration section
  const acpSection = panel.locator("[data-runtime-acp-section]");
  await expect(acpSection).toBeVisible();
  await expect(acpSection.locator("[data-runtime-acp-detected-count]")).toBeVisible();

  // Switch between official presets and verify install hint for uninstalled preset
  const agentSelect = acpSection.locator("[data-runtime-acp-agent]");
  await agentSelect.selectOption("opencode");
  await expect(
    acpSection.locator('[data-runtime-acp-preset-hint="opencode"]'),
  ).toContainText("opencode");

  await agentSelect.selectOption("antigravity-acp");
  await acpSection.locator("[data-runtime-acp-model]").fill("gemini-4-neon");
  await acpSection.locator("[data-runtime-save-acp]").click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("ACP");

  // Switch to Custom ACP Command and verify shell injection & npx are rejected
  await agentSelect.selectOption("custom");
  const cmdInput = acpSection.locator("[data-runtime-acp-custom-cmd]");
  const argsInput = acpSection.locator("[data-runtime-acp-custom-args]");
  await expect(cmdInput).toBeVisible();

  await cmdInput.fill("sh; rm -rf /");
  await acpSection.locator("[data-runtime-save-acp]").click();
  await expect(panel.locator("[data-runtime-error]")).toBeVisible();

  await cmdInput.fill("npx");
  await acpSection.locator("[data-runtime-save-acp]").click();
  await expect(panel.locator("[data-runtime-error]")).toContainText(/npx|runner/i);

  // Save a valid safe custom ACP command & arguments
  await cmdInput.fill("/usr/local/bin/custom-acp-agent");
  await argsInput.fill("--acp --stdio");
  await acpSection.locator("[data-runtime-save-acp]").click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("ACP");
  await expect(cmdInput).toHaveValue("/usr/local/bin/custom-acp-agent");
  await expect(argsInput).toHaveValue("--acp --stdio");

  // Bilingual hot switch EN -> ZH -> EN without reload
  await panel.locator('[data-runtime-lang="zh"]').click();
  await expect(p.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(acpSection).toContainText("通用 ACP 订阅通道");
  await expect(acpSection).toContainText("自定义 ACP 可执行文件");
  expect(
    await p.evaluate(() => (window as unknown as Record<string, unknown>).__ACP_HOT_MARKER__),
  ).toBe("alive");

  await panel.locator('[data-runtime-lang="en"]').click();
  await expect(p.locator("html")).toHaveAttribute("lang", "en-US");
  await expect(acpSection).toContainText("ACP (Universal) Subscriptions");

  // Restore clean preset & codex activeProvider for subsequent suites
  await agentSelect.selectOption("claude-acp");
  await acpSection.locator("[data-runtime-acp-model]").fill("");
  await acpSection.locator("[data-runtime-save-acp]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

  await panel.locator('[data-runtime-provider="codex"]').click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("codex");

  // Only the two intentional 400 responses from bad custom command validation are expected
  const unexpectedErrors = errors.filter((e) => !/status of 400 \(Bad Request\)/.test(e));
  expect(unexpectedErrors).toEqual([]);
});
