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

  // Open Runtime & Connectors Settings Panel
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator('[data-open-runtime-settings="true"]').click();
  const panel = p.locator("[data-runtime-settings-panel]");
  await expect(panel).toBeVisible();

  // Verify the 3 unified groups exist cleanly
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

  // Switch active backend to Claude Code and save an optional model override
  const claudeBtn = panel.locator('[data-runtime-agent="claude"]');
  await claudeBtn.click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("claude");
  await expect(claudeBtn).toHaveAttribute("aria-pressed", "true");
  const modelInput = subGroup.locator("[data-runtime-acp-model]");
  await expect(modelInput).toBeVisible();
  await modelInput.fill("sonnet");
  await subGroup.locator("[data-runtime-save-acp-model]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

  // Custom ACP Command section inside Protocol Endpoints: reject shell injection & npx
  const customSection = protoGroup.locator("[data-runtime-custom-acp-section]");
  await expect(customSection).toBeVisible();
  const cmdInput = customSection.locator("[data-runtime-acp-custom-cmd]");
  const argsInput = customSection.locator("[data-runtime-acp-custom-args]");

  await cmdInput.fill("sh; rm -rf /");
  await customSection.locator("[data-runtime-save-custom-acp]").click();
  await expect(panel.locator("[data-runtime-error]")).toBeVisible();

  await cmdInput.fill("npx");
  await customSection.locator("[data-runtime-save-custom-acp]").click();
  await expect(panel.locator("[data-runtime-error]")).toContainText(/npx|runner/i);

  // Save a valid safe custom ACP command & arguments
  await cmdInput.fill("/usr/local/bin/custom-acp-agent");
  await argsInput.fill("--acp --stdio");
  await customSection.locator("[data-runtime-save-custom-acp]").click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("ACP");
  await expect(cmdInput).toHaveValue("/usr/local/bin/custom-acp-agent");
  await expect(argsInput).toHaveValue("--acp --stdio");

  // Bilingual hot switch EN -> ZH -> EN without reload
  await panel.locator('[data-runtime-lang="zh"]').click();
  await expect(p.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(subGroup).toContainText("本地订阅 Agent");
  await expect(protoGroup).toContainText("协议端点");
  await expect(demoGroup).toContainText("离线演示");
  await expect(customSection).toContainText("自定义 ACP 可执行文件");
  expect(
    await p.evaluate(() => (window as unknown as Record<string, unknown>).__ACP_HOT_MARKER__),
  ).toBe("alive");

  await panel.locator('[data-runtime-lang="en"]').click();
  await expect(p.locator("html")).toHaveAttribute("lang", "en-US");
  await expect(subGroup).toContainText("Local Subscription Agents");

  // Restore clean state & codex activeAgentId for subsequent suites
  await modelInput.fill("");
  await subGroup.locator("[data-runtime-save-acp-model]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

  await cmdInput.fill("");
  await argsInput.fill("");
  await customSection.locator("[data-runtime-save-custom-acp]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

  await panel.locator('[data-runtime-agent="codex"]').click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("codex");

  // Only the two intentional 400 responses from bad custom command validation are expected
  const unexpectedErrors = errors.filter((e) => !/status of 400 \(Bad Request\)/.test(e));
  expect(unexpectedErrors).toEqual([]);
});
