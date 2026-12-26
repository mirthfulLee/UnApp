import { test, expect, type Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshScope, TEST_ORIGIN } from "./testOrigin.ts";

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

test("W10 Runtime Settings Panel: provider switching, write-only API key redaction, sensitive root blocking, and hot language switch preserving draft", async ({
  page: p,
}) => {
  const { errors } = await isolateOffline(p);
  const tempRoot = mkdtempSync(join(tmpdir(), "unapp-w10-e2e-root-"));
  mkdirSync(join(tempRoot, "notes"), { recursive: true });
  writeFileSync(join(tempRoot, "notes", "e2e-note.md"), "# E2E Note\nInitial line\n");

  try {
    await p.goto(`/?scope=${freshScope("w10")}`);
    await expect(p.locator("[data-pa]")).toBeVisible();

    // Mark window instance so we can prove hot language switch NEVER triggers a page reload
    await p.evaluate(() => {
      (window as unknown as Record<string, unknown>).__W10_HOT_MARKER__ = "alive-no-reload";
    });

    // Type an uncommitted draft in the Composer
    const draftInput = p.getByLabel("New goal");
    await draftInput.fill("Keep this uncommitted W10 draft");

    // Open unified tabbed Settings Panel & hot-switch language en -> zh WITHOUT reload
    await p.locator("[data-settings-trigger]").click();
    const panel = p.locator("[data-runtime-settings-panel]");
    await expect(panel).toBeVisible();
    await panel.locator('[data-runtime-lang="zh"]').click();
    await expect(p.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(p.locator("[data-new-view]")).toHaveText("新建 PApp");
    expect(
      await p.evaluate(
        () => (window as unknown as Record<string, unknown>).__W10_HOT_MARKER__,
      ),
    ).toBe("alive-no-reload");

    // Hot-switch language zh -> en right inside Settings General tab (still zero reload!)
    await panel.locator('[data-runtime-lang="en"]').click();
    await expect(p.locator("html")).toHaveAttribute("lang", "en-US");
    await panel.locator('[data-settings-tab-btn="agents"]').click();
    await expect(panel).toContainText("AI Assistants");
    expect(
      await p.evaluate(
        () => (window as unknown as Record<string, unknown>).__W10_HOT_MARKER__,
      ),
    ).toBe("alive-no-reload");

    // Save OpenAI-compatible settings with a secret API key and verify ZERO plaintext leak
    const secretKey = "sk-w10-e2e-never-echo-99999";
    const customGroup = panel.locator("[data-runtime-custom-endpoints]");
    if ((await customGroup.getAttribute("open")) === null) {
      await customGroup.locator("> summary").click();
    }
    await panel.locator("[data-runtime-openai-section] summary").click();
    const postPromise = p.waitForResponse(
      (r) => r.url().endsWith("/api/runtime/settings") && r.request().method() === "POST",
    );
    await panel.locator("[data-runtime-openai-base]").fill("http://127.0.0.1:19999/v1");
    await panel.locator("[data-runtime-openai-model]").fill("gpt-4.1-mini");
    await panel.locator("[data-runtime-openai-key]").fill(secretKey);
    await panel.locator("[data-runtime-save-openai]").click();
    const postRes = await postPromise;
    const postBodyText = await postRes.text();
    expect(postRes.status()).toBe(200);
    expect(postBodyText).not.toContain(secretKey);
    await expect(panel.locator('[data-runtime-has-api-key="true"]')).toBeVisible();
    await expect(panel.locator("[data-runtime-openai-key]")).toHaveValue("");

    // Verify browser storage never contains the API key
    const storageDump = await p.evaluate(() =>
      JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
    );
    expect(storageDump).not.toContain(secretKey);

    // Switch default agent to demo-stream and back to codex
    const demoDefaultBtn = panel.locator('[data-set-default-agent="demo-stream"]');
    if (await demoDefaultBtn.isVisible()) {
      await demoDefaultBtn.click();
      await expect(panel.locator("[data-runtime-notice]")).toBeVisible();
    }
    const codexDefaultBtn = panel.locator('[data-set-default-agent="codex"]');
    if (await codexDefaultBtn.isVisible()) {
      await codexDefaultBtn.click();
      await expect(panel.locator("[data-runtime-notice]")).toContainText("Codex");
    }

    // Clear saved key
    await panel.locator("[data-runtime-clear-key]").click();
    await expect(panel.locator('[data-runtime-has-api-key="false"]')).toBeVisible();

    // Switch to General tab for Allowed local folders settings (R13)
    await panel.locator('[data-settings-tab-btn="general"]').click();
    // Sensitive root (/) MUST be rejected with friendly error banner
    await panel.locator("[data-runtime-local-files-root]").fill("/");
    await panel.locator("[data-runtime-save-root]").click();
    await expect(panel.locator("[data-runtime-error]")).toContainText(/Blocked|safety|安全/i);

    // Valid temporary directory succeeds and resets cleanly
    await panel.locator("[data-runtime-local-files-root]").fill(tempRoot);
    await panel.locator("[data-runtime-save-root]").click();
    await expect(panel.locator("[data-runtime-notice]")).toBeVisible();

    await panel.locator("[data-runtime-reset-root]").click();
    await expect(panel.locator("[data-runtime-notice]")).toContainText(/sample|清空/i);

    // Close modal and confirm our uncommitted composer draft survived the entire session!
    await p.keyboard.press("Escape");
    await expect(p.getByLabel("New goal")).toHaveValue("Keep this uncommitted W10 draft");
    // Only the intentional 400 Bad Request from testing "/" sensitive root rejection is allowed
    const unexpectedErrors = errors.filter((e) => !/status of 400 \(Bad Request\)/.test(e));
    expect(unexpectedErrors).toEqual([]);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("W10 local-files & github two-phase controlled write UI: append_note, create_draft, comment_issue, and revoke clears draft", async ({
  page: p,
}) => {
  const { errors } = await isolateOffline(p);

  // Determine the active writable root so we never pollute bridge/sample-workspace
  const envRoot = process.env.UNAPP_LOCAL_FILES_ROOT?.trim();
  const createdTempRoot = !envRoot ? mkdtempSync(join(tmpdir(), "unapp-w10-e2e-lf-")) : null;
  const activeRoot = envRoot || createdTempRoot!;
  const noteName = "w10-e2e-note.md";
  const draftName = "w10-e2e-draft.md";
  const noteFile = join(activeRoot, noteName);
  const draftFile = join(activeRoot, draftName);
  writeFileSync(noteFile, "# W10 E2E Note\nOriginal line\n");
  if (existsSync(draftFile)) rmSync(draftFile, { force: true });

  try {
    await p.goto(`/?scope=${freshScope("w10")}`);
    if (createdTempRoot) {
      // Configure runtime settings to point to isolated temp root when env override is absent
      await p.getByRole("button", { name: "Settings", exact: true }).click();
      const panel = p.locator("[data-runtime-settings-panel]");
      await panel.locator('[data-settings-tab-btn="general"]').click();
      await panel.locator("[data-runtime-local-files-root]").fill(createdTempRoot);
      await panel.locator("[data-runtime-save-root]").click();
      await expect(panel.locator("[data-runtime-notice]")).toBeVisible();
      await p.keyboard.press("Escape");
    }

    // 1. Launch local-files Inbox via Showcase
    await p.locator("[data-showcase-trigger]").click();
    await p.locator('[data-showcase-action="mcp-local-files"]').click();
    const lfStudio = p.locator('.studio[data-dataset-id="mcp:local-files:list_files"]');
    await expect(lfStudio).toBeVisible();
    await expect(lfStudio).toContainText(noteName);

    // 2. Two-phase append_note: preview modal -> confirm -> disk updated & receipt shown
    await lfStudio.locator('[data-mcp-open-append="true"]').click();
    const appendForm = lfStudio.locator('[data-mcp-write-composer="append_note"]');
    await expect(appendForm).toBeVisible();
    await appendForm.locator("[data-mcp-write-path]").fill(noteName);
    await appendForm.locator("[data-mcp-write-body]").fill("- Appended via W10 UI");
    await appendForm.locator('[data-mcp-write-preview-btn="true"]').click();

    const confirmModal = p.locator("[data-mcp-write-confirm-modal]");
    await expect(confirmModal).toBeVisible();
    await expect(confirmModal).toContainText(noteName);
    await expect(confirmModal).toContainText("- Appended via W10 UI");
    // Disk has NOT been modified yet before user clicks Confirm!
    expect(readFileSync(noteFile, "utf8")).not.toContain("Appended via W10 UI");

    await confirmModal.locator('[data-mcp-write-confirm="true"]').click();
    await expect(confirmModal).toBeHidden();
    await expect(lfStudio.locator("[data-mcp-write-receipt]")).toContainText(noteName);
    await expect(lfStudio.locator(`[data-mcp-excerpt="${noteName}"]`)).toContainText(
      "- Appended via W10 UI",
    );
    expect(readFileSync(noteFile, "utf8")).toContain("- Appended via W10 UI");

    // 3. Two-phase create_draft: preview -> confirm -> file created; duplicate rejected
    await lfStudio.locator('[data-mcp-open-draft="true"]').click();
    const draftForm = lfStudio.locator('[data-mcp-write-composer="create_draft"]');
    await draftForm.locator("[data-mcp-write-path]").fill(draftName);
    await draftForm.locator("[data-mcp-write-body]").fill("# New W10 Draft\nSafe content\n");
    await draftForm.locator('[data-mcp-write-preview-btn="true"]').click();
    await expect(confirmModal).toBeVisible();
    expect(existsSync(draftFile)).toBe(false);
    await confirmModal.locator('[data-mcp-write-confirm="true"]').click();
    await expect(confirmModal).toBeHidden();
    await expect(lfStudio.locator("[data-mcp-write-receipt]")).toContainText(draftName);
    expect(existsSync(draftFile)).toBe(true);

    // Duplicate draft attempt is blocked before confirm modal opens
    await lfStudio.locator('[data-mcp-open-draft="true"]').click();
    await draftForm.locator("[data-mcp-write-path]").fill(draftName);
    await draftForm.locator("[data-mcp-write-body]").fill("Overwrite attempt");
    await draftForm.locator('[data-mcp-write-preview-btn="true"]').click();
    await expect(lfStudio.locator("[data-mcp-error]")).toContainText(/already exists/i);
    await expect(confirmModal).toHaveCount(0);

    // Revoking local-files immediately hides write controls and clears composer draft
    await lfStudio.locator('[data-mcp-revoke="local-files"]').click();
    await expect(lfStudio.locator('[data-mcp-revoked="local-files"]')).toBeVisible();
    await expect(lfStudio.locator('[data-mcp-open-append="true"]')).toHaveCount(0);
    await expect(lfStudio.locator('[data-mcp-write-composer]')).toHaveCount(0);

    // 4. Launch GitHub Issues Inbox (Offline Mock) -> two-phase comment_issue -> readback -> revoke clears
    await p.locator("[data-new-view]").click();
    await p.locator("[data-showcase-trigger]").click();
    await p.locator('[data-showcase-action="mcp-github-issues"]').click();
    const ghStudio = p.locator('.studio[data-dataset-id="mcp:github:list_issues"]');
    await expect(ghStudio).toBeVisible();

    await ghStudio.locator('[data-mcp-open-comment="true"]').click();
    const commentForm = ghStudio.locator('[data-mcp-write-composer="comment_issue"]');
    await commentForm.locator("[data-mcp-write-issue]").fill("142");
    await commentForm.locator("[data-mcp-write-body]").fill("Looks great — verified via W10 two-phase confirm.");
    await commentForm.locator('[data-mcp-write-preview-btn="true"]').click();

    await expect(confirmModal).toBeVisible();
    await expect(confirmModal).toContainText("unapp-dev/unapp#142");
    await expect(confirmModal).toContainText("Looks great — verified via W10 two-phase confirm.");
    await confirmModal.locator('[data-mcp-write-confirm="true"]').click();

    await expect(confirmModal).toBeHidden();
    await expect(ghStudio.locator("[data-mcp-write-receipt]")).toContainText("#142");
    await expect(ghStudio.locator("[data-mcp-comments]")).toContainText(
      "Looks great — verified via W10 two-phase confirm.",
    );

    // Open a draft comment and then revoke github -> immediately clears composer & comments
    await ghStudio.locator('[data-mcp-open-comment="true"]').click();
    await commentForm.locator("[data-mcp-write-body]").fill("Draft to be cleared on revoke");
    await ghStudio.locator('[data-mcp-revoke="github"]').click();
    await expect(ghStudio.locator('[data-mcp-revoked="github"]')).toBeVisible();
    await expect(ghStudio.locator("[data-mcp-comments]")).toHaveCount(0);
    await expect(ghStudio.locator('[data-mcp-write-composer]')).toHaveCount(0);
    await expect(ghStudio.locator('[data-mcp-open-comment="true"]')).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally {
    if (existsSync(noteFile)) rmSync(noteFile, { force: true });
    if (existsSync(draftFile)) rmSync(draftFile, { force: true });
    if (createdTempRoot) {
      rmSync(createdTempRoot, { recursive: true, force: true });
    }
  }
});
