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

test("W10b Runtime Settings Panel: unified Antigravity subscription, standalone AG-UI endpoint, write-only authToken redaction, URL validation, and bilingual hot switch", async ({
  page: p,
}) => {
  const { errors } = await isolateOffline(p);

  await p.goto("/");
  await expect(p.locator("[data-pa]")).toBeVisible();

  // Prove zero page reload during bilingual hot switch
  await p.evaluate(() => {
    (window as unknown as Record<string, unknown>).__W10B_HOT_MARKER__ = "alive";
  });

  // Open unified tabbed Settings Panel -> Agents tab
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  const panel = p.locator("[data-runtime-settings-panel]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-settings-tab-btn="agents"]').click();

  // Antigravity appears once and can be set as default
  const agRow = panel.locator('[data-runtime-agent="antigravity"]');
  await expect(agRow).toHaveCount(1);
  const agDefaultBtn = panel.locator('[data-set-default-agent="antigravity"]');
  if (await agDefaultBtn.isVisible()) {
    await agDefaultBtn.click();
    await expect(panel.locator("[data-runtime-notice]")).toContainText("Antigravity");
  }
  await expect(agRow).toHaveAttribute("data-agent-default", "true");

  // Expand custom endpoints & overrides group
  const customGroup = panel.locator("[data-runtime-custom-endpoints]");
  if ((await customGroup.getAttribute("open")) === null) {
    await customGroup.locator("> summary").click();
  }

  // Save Antigravity model & reasoning effort options
  const subCfg = panel.locator("[data-runtime-subscription-config]");
  await subCfg.locator("summary").click();
  await subCfg.locator("[data-runtime-ag-model]").fill("gemini-4-neon-high");
  await subCfg.locator("[data-runtime-ag-effort]").selectOption("high");
  await subCfg.locator("[data-runtime-save-antigravity]").click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("Antigravity");

  // Select standalone Remote Assistant Endpoint (ag-ui)
  const agUiRow = panel.locator('[data-runtime-agent="ag-ui"]');
  await expect(agUiRow).toHaveCount(1);
  await panel.locator('[data-set-default-agent="ag-ui"]').click();
  await expect(agUiRow).toHaveAttribute("data-agent-default", "true");

  const agUiSection = panel.locator("[data-runtime-agui-section]");
  await expect(agUiSection).toBeVisible();
  await agUiSection.locator("summary").click();

  // Illegal file:// scheme MUST be rejected by backend
  await agUiSection.locator("[data-runtime-ag-url]").fill("file:///etc/passwd");
  await agUiSection.locator("[data-runtime-save-agui]").click();
  await expect(panel.locator("[data-runtime-error]")).toContainText(/http:\/\/ or https:\/\//i);

  // Save valid AG-UI URL + write-only Bearer authToken and verify ZERO plaintext echo/leak
  const secretToken = "ag-e2e-never-echo-token-778899";
  const postPromise = p.waitForResponse(
    (r) => r.url().endsWith("/api/runtime/settings") && r.request().method() === "POST",
  );
  await agUiSection.locator("[data-runtime-ag-url]").fill("http://127.0.0.1:18009/agentic_chat");
  await agUiSection.locator("[data-runtime-ag-token]").fill(secretToken);
  await agUiSection.locator("[data-runtime-save-agui]").click();
  const postRes = await postPromise;
  const postText = await postRes.text();
  expect(postRes.status()).toBe(200);
  expect(postText).not.toContain(secretToken);

  await expect(agUiSection.locator('[data-runtime-has-ag-token="true"]')).toBeVisible();
  await expect(agUiSection.locator("[data-runtime-ag-token]")).toHaveValue("");

  // Verify DOM, localStorage, and sessionStorage contain ZERO plaintext authToken
  const leakAudit = await p.evaluate(() => ({
    html: document.body.innerHTML,
    local: JSON.stringify({ ...localStorage }),
    session: JSON.stringify({ ...sessionStorage }),
  }));
  expect(leakAudit.html).not.toContain(secretToken);
  expect(leakAudit.local).not.toContain(secretToken);
  expect(leakAudit.session).not.toContain(secretToken);

  // Hot-switch language EN -> ZH -> EN inside panel without reload
  await panel.locator('[data-settings-tab-btn="general"]').click();
  await panel.locator('[data-runtime-lang="zh"]').click();
  await expect(p.locator("html")).toHaveAttribute("lang", "zh-CN");
  await panel.locator('[data-settings-tab-btn="agents"]').click();
  await expect(agUiSection).toContainText("配置远程助手端点");
  expect(
    await p.evaluate(() => (window as unknown as Record<string, unknown>).__W10B_HOT_MARKER__),
  ).toBe("alive");

  await panel.locator('[data-settings-tab-btn="general"]').click();
  await panel.locator('[data-runtime-lang="en"]').click();
  await expect(p.locator("html")).toHaveAttribute("lang", "en-US");
  await panel.locator('[data-settings-tab-btn="agents"]').click();
  await expect(agUiSection).toContainText("Configure Remote Assistant Endpoint");

  // Clear saved authToken and verify status returns to false
  await agUiSection.locator("summary").click();
  await agUiSection.locator("[data-runtime-clear-ag-token]").click();
  await expect(agUiSection.locator('[data-runtime-has-ag-token="false"]')).toBeVisible();

  // Clear URL & restore Antigravity options + codex defaultAgentId cleanly
  await agUiSection.locator("[data-runtime-ag-url]").fill("");
  await agUiSection.locator("[data-runtime-save-agui]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

  await subCfg.locator("summary").click();
  await subCfg.locator("[data-runtime-ag-model]").fill("");
  await subCfg.locator("[data-runtime-ag-effort]").selectOption("");
  await subCfg.locator("[data-runtime-save-antigravity]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

  const codexDefaultBtn = panel.locator('[data-set-default-agent="codex"]');
  if (await codexDefaultBtn.isVisible()) {
    await codexDefaultBtn.click();
    await expect(panel.locator("[data-runtime-notice]")).toContainText("Codex");
  }

  // Only the intentional 400 from testing file:///etc/passwd URL rejection is allowed
  const unexpectedErrors = errors.filter((e) => !/status of 400 \(Bad Request\)/.test(e));
  expect(unexpectedErrors).toEqual([]);
});
