import { test, expect, type Page } from "@playwright/test";
import { TEST_ORIGIN } from "./testOrigin.ts";

const origin = TEST_ORIGIN;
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

test("Runtime Settings Panel: unified grouped agent catalog (zero duplicates), custom ACP validation, and bilingual hot switch", async ({
  page: p,
}) => {
  const { errors } = await isolateOffline(p);

  await p.goto("/");
  await expect(p.locator("[data-pa]")).toBeVisible();

  // Prove zero page reload during bilingual hot switch
  await p.evaluate(() => {
    (window as unknown as Record<string, unknown>).__ACP_HOT_MARKER__ = "alive";
  });

  // Open unified tabbed Settings Panel -> Agents tab
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  const panel = p.locator("[data-runtime-settings-panel]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-settings-tab-btn="agents"]').click();

  // Verify the unified groups exist cleanly (custom endpoints collapsed by default)
  const subGroup = panel.locator('[data-runtime-group="subscription"]');
  const protoGroup = panel.locator('[data-runtime-group="protocol"]');
  const demoGroup = panel.locator('[data-runtime-group="demo"]');
  await expect(subGroup).toBeVisible();
  await expect(protoGroup).toBeVisible();
  await expect(demoGroup).toBeVisible();
  await expect(subGroup.locator("[data-runtime-subscription-count]")).toBeVisible();

  // Expand all subscriptions so we can verify zero duplicate Codex / Antigravity / Claude entries
  const toggleMore = subGroup.locator("[data-runtime-toggle-more-subs]");
  if (await toggleMore.isVisible()) {
    await toggleMore.click();
  }
  await expect(panel.locator('[data-runtime-agent="codex"]')).toHaveCount(1);
  await expect(panel.locator('[data-runtime-agent="antigravity"]')).toHaveCount(1);
  await expect(panel.locator('[data-runtime-agent="claude"]')).toHaveCount(1);

  // Set default agent to Claude Code and save an optional model override
  const claudeSetDefault = panel.locator('[data-set-default-agent="claude"]');
  if (await claudeSetDefault.isVisible()) {
    await claudeSetDefault.click();
    await expect(panel.locator("[data-runtime-notice]")).toContainText("Claude Code");
  }
  await expect(
    panel.locator('[data-runtime-agent="claude"]'),
  ).toHaveAttribute("data-agent-default", "true");

  // Open custom endpoints group
  if ((await protoGroup.getAttribute("open")) === null) {
    await protoGroup.locator("> summary").click();
  }
  const subCfg = protoGroup.locator("[data-runtime-subscription-config]");
  await subCfg.locator("summary").click();
  const modelInput = protoGroup.locator("[data-runtime-acp-model]");
  await expect(modelInput).toBeVisible();
  await modelInput.fill("sonnet");
  await protoGroup.locator("[data-runtime-save-acp-model]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

  // Custom Agent section inside Remote & Custom Endpoints: reject shell injection & npx
  const customSection = protoGroup.locator("[data-runtime-custom-acp-section]");
  await expect(customSection).toBeVisible();
  await customSection.locator("summary").click();
  const cmdInput = customSection.locator("[data-runtime-acp-custom-cmd]");
  const argsInput = customSection.locator("[data-runtime-acp-custom-args]");

  await cmdInput.fill("sh; rm -rf /");
  await customSection.locator("[data-runtime-save-custom-acp]").click();
  await expect(panel.locator("[data-runtime-error]")).toBeVisible();

  await cmdInput.fill("npx");
  await customSection.locator("[data-runtime-save-custom-acp]").click();
  await expect(panel.locator("[data-runtime-error]")).toContainText(/npx|runner/i);

  // Save a valid safe custom command & arguments
  await cmdInput.fill("/usr/local/bin/custom-acp-agent");
  await argsInput.fill("--acp --stdio");
  await customSection.locator("[data-runtime-save-custom-acp]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();
  await expect(cmdInput).toHaveValue("/usr/local/bin/custom-acp-agent");
  await expect(argsInput).toHaveValue("--acp --stdio");

  // Bilingual hot switch EN -> ZH -> EN without reload (via General tab)
  await panel.locator('[data-settings-tab-btn="general"]').click();
  await panel.locator('[data-runtime-lang="zh"]').click();
  await expect(p.locator("html")).toHaveAttribute("lang", "zh-CN");
  await panel.locator('[data-settings-tab-btn="agents"]').click();
  await expect(subGroup).toContainText("本机已就绪的助手");
  await expect(protoGroup).toContainText("连接自定义接口与端点");
  expect(
    await p.evaluate(() => (window as unknown as Record<string, unknown>).__ACP_HOT_MARKER__),
  ).toBe("alive");

  await panel.locator('[data-settings-tab-btn="general"]').click();
  await panel.locator('[data-runtime-lang="en"]').click();
  await expect(p.locator("html")).toHaveAttribute("lang", "en-US");
  await panel.locator('[data-settings-tab-btn="agents"]').click();
  await expect(subGroup).toContainText("Ready on this device");

  // Restore clean state & codex defaultAgentId for subsequent suites
  if ((await protoGroup.getAttribute("open")) === null) {
    await protoGroup.locator("> summary").click();
  }
  await subCfg.locator("summary").click();
  await modelInput.fill("");
  await protoGroup.locator("[data-runtime-save-acp-model]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

  await customSection.locator("summary").click();
  await cmdInput.fill("");
  await argsInput.fill("");
  await customSection.locator("[data-runtime-save-custom-acp]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

  const codexSetDefault = panel.locator('[data-set-default-agent="codex"]');
  if (await codexSetDefault.isVisible()) {
    await codexSetDefault.click();
    await expect(panel.locator("[data-runtime-notice]")).toContainText("Codex");
  }

  // Only the two intentional 400 responses from bad custom command validation are expected
  const unexpectedErrors = errors.filter((e) => !/status of 400 \(Bad Request\)/.test(e));
  expect(unexpectedErrors).toEqual([]);
});
