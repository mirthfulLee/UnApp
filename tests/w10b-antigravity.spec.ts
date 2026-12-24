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

test("W10b Runtime Settings Panel: Antigravity provider switch, CLI/AG-UI mode toggle, write-only authToken redaction, URL validation, and bilingual hot switch", async ({
  page: p,
}) => {
  const { errors } = await isolateOffline(p);

  await p.goto("/");
  await expect(p.locator("[data-pa]")).toBeVisible();

  // Prove zero page reload during bilingual hot switch
  await p.evaluate(() => {
    (window as unknown as Record<string, unknown>).__W10B_HOT_MARKER__ = "alive";
  });

  // Open Runtime & Connectors Settings Panel
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator('[data-open-runtime-settings="true"]').click();
  const panel = p.locator("[data-runtime-settings-panel]");
  await expect(panel).toBeVisible();

  // Antigravity provider button is present and selectable
  const agBtn = panel.locator('[data-runtime-provider="antigravity"]');
  await expect(agBtn).toBeVisible();
  await agBtn.click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("antigravity");
  await expect(agBtn).toHaveAttribute("aria-pressed", "true");

  // Local agy CLI mode: configure model & effort and save
  const agSection = panel.locator("[data-runtime-antigravity-section]");
  await expect(agSection.locator('[data-runtime-ag-mode="cli"]')).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await agSection.locator("[data-runtime-ag-model]").fill("gemini-4-neon-high");
  await agSection.locator("[data-runtime-ag-effort]").selectOption("high");
  await agSection.locator("[data-runtime-save-antigravity]").click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("Antigravity");

  // Switch to AG-UI Endpoint mode (@ag-ui/antigravity)
  await agSection.locator('[data-runtime-ag-mode="ag-ui"]').click();
  await expect(agSection.locator('[data-runtime-ag-mode="ag-ui"]')).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // Illegal file:// scheme MUST be rejected by backend
  await agSection.locator("[data-runtime-ag-url]").fill("file:///etc/passwd");
  await agSection.locator("[data-runtime-save-antigravity]").click();
  await expect(panel.locator("[data-runtime-error]")).toContainText(/http:\/\/ or https:\/\//i);

  // Save valid AG-UI URL + write-only Bearer authToken and verify ZERO plaintext echo/leak
  const secretToken = "ag-e2e-never-echo-token-778899";
  const postPromise = p.waitForResponse(
    (r) => r.url().endsWith("/api/runtime/settings") && r.request().method() === "POST",
  );
  await agSection.locator("[data-runtime-ag-url]").fill("http://127.0.0.1:18009/agentic_chat");
  await agSection.locator("[data-runtime-ag-token]").fill(secretToken);
  await agSection.locator("[data-runtime-save-antigravity]").click();
  const postRes = await postPromise;
  const postText = await postRes.text();
  expect(postRes.status()).toBe(200);
  expect(postText).not.toContain(secretToken);

  await expect(agSection.locator('[data-runtime-has-ag-token="true"]')).toBeVisible();
  await expect(agSection.locator("[data-runtime-ag-token]")).toHaveValue("");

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
  await panel.locator('[data-runtime-lang="zh"]').click();
  await expect(p.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(agSection).toContainText("Antigravity 适配配置");
  await expect(agSection).toContainText("AG-UI 端点");
  expect(
    await p.evaluate(() => (window as unknown as Record<string, unknown>).__W10B_HOT_MARKER__),
  ).toBe("alive");

  await panel.locator('[data-runtime-lang="en"]').click();
  await expect(p.locator("html")).toHaveAttribute("lang", "en-US");
  await expect(agSection).toContainText("Antigravity Configuration");

  // Clear saved authToken and verify status returns to false
  await agSection.locator("[data-runtime-clear-ag-token]").click();
  await expect(agSection.locator('[data-runtime-has-ag-token="false"]')).toBeVisible();

  // Restore CLI mode & codex activeProvider cleanly
  await agSection.locator('[data-runtime-ag-mode="cli"]').click();
  await agSection.locator("[data-runtime-ag-model]").fill("");
  await agSection.locator("[data-runtime-ag-effort]").selectOption("");
  await agSection.locator("[data-runtime-save-antigravity]").click();
  await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

  await panel.locator('[data-runtime-provider="codex"]').click();
  await expect(panel.locator("[data-runtime-notice]")).toContainText("codex");

  // Only the intentional 400 from testing file:///etc/passwd URL rejection is allowed
  const unexpectedErrors = errors.filter((e) => !/status of 400 \(Bad Request\)/.test(e));
  expect(unexpectedErrors).toEqual([]);
});
