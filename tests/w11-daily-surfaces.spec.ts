import { test, expect, type Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshScope, TEST_ORIGIN } from "./testOrigin.ts";

const origin = TEST_ORIGIN;
test.use({
  baseURL: origin,
  viewport: { width: 1280, height: 860 },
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

async function assertNoHorizontalOverflow(p: Page, label: string) {
  const { scrollWidth, innerWidth } = await p.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    scrollWidth,
    `${label}: scrollWidth (${scrollWidth}) > innerWidth (${innerWidth})`,
  ).toBeLessThanOrEqual(innerWidth + 1);
}

// 1×1 valid transparent PNG bytes
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test("W11 Schedule, Doc (zero XSS + controlled local-files export), and Chart (pure SVG + table) adapt cleanly across Desktop and Mobile", async ({
  page: p,
}) => {
  const { errors } = await isolateOffline(p);
  const envRoot = process.env.UNAPP_LOCAL_FILES_ROOT?.trim();
  const createdTempRoot = !envRoot ? mkdtempSync(join(tmpdir(), "unapp-w11-e2e-lf-")) : null;
  if (createdTempRoot) mkdirSync(join(createdTempRoot, "notes"), { recursive: true });
  else if (envRoot) mkdirSync(join(envRoot, "notes"), { recursive: true });

  try {
    await p.goto(`/?scope=${freshScope("w11")}`);
    await expect(p.locator("[data-pa]")).toBeVisible();

    if (createdTempRoot) {
      await p.getByRole("button", { name: "Settings", exact: true }).click();
      const panel = p.locator("[data-runtime-settings-panel]");
      await panel.locator('[data-settings-tab-btn="connections"]').click();
      await panel.locator("[data-runtime-local-files-root]").fill(createdTempRoot);
      await panel.locator("[data-runtime-save-root]").click();
      await expect(panel.locator("[data-runtime-notice]")).toBeVisible();
      await p.keyboard.press("Escape");
    }

  // 1. Schedule archetype from Showcase
  await p.locator("[data-showcase-trigger]").click();
  await p.locator('[data-showcase-action="archetype-schedule"]').click();
  const sched = p.locator('[data-daily-view="schedule"]');
  await expect(sched).toBeVisible();
  await expect(sched).toHaveAttribute("data-schedule-presentation", "multi-day");
  await expect(sched.locator('[data-conflict-badge="true"]').first()).toBeVisible();
  await assertNoHorizontalOverflow(p, "schedule-desktop");

  // Click event -> W5 detail drawer
  await sched.locator(".stSchedCard").first().click();
  await expect(p.locator('[data-overlay-kind="drawer"]')).toBeVisible();
  await p.keyboard.press("Escape");

  // Resize to Mobile -> day-stream + bottom-sheet + zero horizontal overflow
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(sched).toHaveAttribute("data-schedule-presentation", "day-stream");
  await assertNoHorizontalOverflow(p, "schedule-mobile");
  await sched.locator(".stSchedCard").first().click();
  await expect(p.locator(".stBottomSheet")).toBeVisible();
  await p.keyboard.press("Escape");
  await p.setViewportSize({ width: 1280, height: 860 });

  // 2. Doc archetype from Showcase: zero XSS, outline navigation, local annotation, controlled local-files export
  await p.locator("[data-new-view]").click();
  await p.locator("[data-showcase-trigger]").click();
  await p.locator('[data-showcase-action="archetype-doc"]').click();
  const docView = p.locator('[data-daily-view="doc"]');
  await expect(docView).toBeVisible();
  await expect(docView).toHaveAttribute("data-doc-presentation", "three-pane");
  await assertNoHorizontalOverflow(p, "doc-desktop");

  // Add a section containing an XSS payload and assert it NEVER executes
  await p.getByRole("button", { name: /Add record/i }).click();
  const form = p.locator(".stForm");
  await form.locator('input[name="heading"]').fill("XSS Safety Check");
  await form
    .locator('input[name="content"]')
    .fill('<img src=x onerror="window.__W11_XSS__=1"><script>window.__W11_XSS__=2</script>');
  await p.locator(".modal").getByRole("button", { name: /^Save$/i }).click();
  await expect(docView).toContainText("<script>window.__W11_XSS__=2</script>");
  expect(
    await p.evaluate(() => (window as unknown as Record<string, unknown>).__W11_XSS__),
  ).toBeUndefined();

  // Local annotation draft + save
  const noteBox = docView.locator("[data-doc-annotation-input]");
  await noteBox.fill("Verified declarative zero-XSS markdown rendering.");
  await docView.locator("[data-doc-annotation-save]").click();
  await expect(docView).toContainText("Verified declarative zero-XSS markdown rendering.");

  // Copy Markdown button feedback
  await docView.locator('[data-doc-copy="markdown"]').click();
  await expect(docView.locator("[data-doc-copy-status]")).toBeVisible();

  // Controlled W10 two-phase local-files export (create_draft)
  const draftName = `notes/w11-doc-${Date.now()}.md`;
  await docView.locator('[data-doc-export-open="create_draft"]').click();
  await docView.locator("[data-doc-export-path]").fill(draftName);
  await docView.locator("[data-doc-export-preview]").click();
  await expect(p.locator("[data-doc-export-confirm]")).toBeVisible();
  await p.locator("[data-doc-export-confirm-btn]").click();
  await expect(docView.locator("[data-doc-export-receipt]")).toContainText(draftName);

  // Mobile doc adaptation -> collapsible outline toggle + zero horizontal overflow
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(docView).toHaveAttribute("data-doc-presentation", "stacked-outline");
  await docView.locator("[data-doc-outline-toggle]").click();
  await expect(docView.locator("[data-doc-outline-drawer]")).toBeVisible();
  await assertNoHorizontalOverflow(p, "doc-mobile");
  await p.setViewportSize({ width: 1280, height: 860 });

  // 3. Chart archetype from Showcase: pure SVG bar, trend line, data table, W5 drawer, mobile stacked-toggle
  await p.locator("[data-new-view]").click();
  await p.locator("[data-showcase-trigger]").click();
  await p.locator('[data-showcase-action="archetype-chart"]').click();
  const chartView = p.locator('[data-daily-view="chart"]');
  await expect(chartView).toBeVisible();
  await expect(chartView).toHaveAttribute("data-chart-presentation", "split-kpi");
  await expect(chartView.locator('[data-chart-svg="bar"]')).toBeVisible();

  // Switch to line/trend SVG and table view
  await chartView.locator('[data-chart-toggle="line"]').click();
  await expect(chartView.locator('[data-chart-svg="line"]')).toBeVisible();
  await chartView.locator('[data-chart-toggle="table"]').click();
  await expect(chartView.locator("[data-chart-table]")).toBeVisible();
  await chartView.locator('[data-chart-toggle="bar"]').click();

  // Click an SVG bar point -> W5 detail drawer
  await chartView.locator("[data-chart-point]").first().click();
  await expect(p.locator('[data-overlay-kind="drawer"]')).toBeVisible();
  await p.keyboard.press("Escape");
  await assertNoHorizontalOverflow(p, "chart-desktop");

  // Mobile chart adaptation -> zero horizontal overflow
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(chartView).toHaveAttribute("data-chart-presentation", "stacked-toggle");
  await assertNoHorizontalOverflow(p, "chart-mobile");

  expect(errors).toEqual([]);
  } finally {
    if (createdTempRoot && existsSync(createdTempRoot)) {
      rmSync(createdTempRoot, { recursive: true, force: true });
    }
  }
});

test("W11 Composer attachments validate bounds, route .md->doc and .csv->chart locally, leak 0 bytes to storage/SQLite, and validate active surface context over bridge", async ({
  page: p,
}) => {
  const { errors } = await isolateOffline(p);
  await p.goto(`/?scope=${freshScope("w11")}`);
  await expect(p.locator("[data-pa]")).toBeVisible();

  const fileInput = p.locator("[data-composer-file-input]");

  // 1. Invalid .html file rejected with immediate alert
  await fileInput.setInputFiles({
    name: "blocked.html",
    mimeType: "text/html",
    buffer: Buffer.from("<script>alert(1)</script>"),
  });
  await expect(p.locator("[data-composer-attach-error]")).toBeVisible();
  await expect(p.locator("[data-composer-attachments]")).toHaveCount(0);

  // 2. Oversized image (> 2 MB) rejected
  await fileInput.setInputFiles({
    name: "huge.png",
    mimeType: "image/png",
    buffer: Buffer.alloc(2 * 1024 * 1024 + 64, 1),
  });
  await expect(p.locator("[data-composer-attach-error]")).toContainText(/2 MB/i);

  // 3. Valid PNG image renders thumbnail preview and can be removed cleanly
  await fileInput.setInputFiles({
    name: "preview.png",
    mimeType: "image/png",
    buffer: TINY_PNG,
  });
  await expect(p.locator('[data-attachment-item="preview.png"]')).toBeVisible();
  await expect(p.locator("[data-attachment-thumb]")).toHaveAttribute("src", /^blob:/);
  await p.locator('[data-attachment-item="preview.png"] .attRemove').click();
  await expect(p.locator("[data-composer-attachments]")).toHaveCount(0);

  // 4. Attach .md file -> submits and routes directly into Doc view (memory-only)
  const mdCanary = "W11_E2E_MD_CANARY_ZERO_PERSIST_4040";
  await fileInput.setInputFiles({
    name: "architecture-note.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(
      `# Architecture Overview\n\n${mdCanary}\n\n## Action Items\n\n- Keep zero persistence`,
    ),
  });
  await expect(p.locator('[data-attachment-item="architecture-note.md"]')).toBeVisible();
  await p.locator(".composer .send").click();

  const docView = p.locator('[data-daily-view="doc"]');
  await expect(docView).toBeVisible();
  await expect(docView).toContainText(mdCanary);
  await expect(docView.locator("[data-doc-ephemeral-badge]")).toContainText(
    "architecture-note.md",
  );

  // 5. Return home, attach .csv file -> routes directly into Chart view (pure SVG)
  const csvCanary = "W11_E2E_CSV_CANARY_ZERO_PERSIST_5050";
  await p.locator("[data-new-view]").click();
  await p.locator("[data-composer-file-input]").setInputFiles({
    name: "growth-metrics.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      `Metric,Category,Period,Value,Target\n${csvCanary},Growth,Q1,320,300\nAdoption,Retention,Q2,490,450`,
    ),
  });
  await p.locator(".composer .send").click();

  const chartView = p.locator('[data-daily-view="chart"]');
  await expect(chartView).toBeVisible();
  await expect(chartView.locator('[data-chart-svg="bar"]')).toBeVisible();
  await expect(chartView.locator("[data-chart-ephemeral-badge]")).toContainText(
    "growth-metrics.csv",
  );

  // 6. Assert ZERO bytes of attachment body or image base64 leaked to localStorage / sessionStorage / SQLite
  const storageDump = await p.evaluate(() =>
    JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
  );
  expect(storageDump).not.toContain(mdCanary);
  expect(storageDump).not.toContain(csvCanary);
  expect(storageDump).not.toContain("data:image/");

  const sqliteState = await p.evaluate(async () => {
    const res = await fetch("/api/workspace/state", {
      headers: { "X-Personal-Agent": "1" },
    });
    return await res.text();
  });
  expect(sqliteState).not.toContain(mdCanary);
  expect(sqliteState).not.toContain(csvCanary);
  expect(sqliteState).not.toContain("data:image/");

  // 7. Bridge validation of active surfaceContext + attachments on /api/intent/stream (demo-stream)
  const streamCheck = await p.evaluate(async () => {
    const basePayload = {
      lang: "en",
      viewport: "desktop",
      provider: "demo-stream",
      text: "Refine this KPI chart",
      today: "2026-12-24",
      activePlan: null,
      activeList: null,
      plans: [],
      lists: [],
      surfaceContext: {
        taskKind: "mini",
        archetypeId: "chart",
        title: "growth-metrics",
        activeView: { viewId: "main", overlayKind: "drawer", overlayViewId: "detail" },
        selected: { id: "chart-pt-1", title: "Adoption", fieldNames: ["label", "value"] },
        filters: { category: "Growth" },
        recentTurns: [{ user: "Show Q1-Q2 metrics", answer: "Opened chart view" }],
      },
      attachments: [
        {
          id: "att-e2e-1",
          name: "growth-metrics.csv",
          kind: "text",
          mime: "text/csv",
          size: 96,
          truncated: false,
          excerpt: "Metric,Value\nAdoption,490",
        },
      ],
    };
    const okRes = await fetch("/api/intent/stream?provider=demo-stream&delayMs=0", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Personal-Agent": "1",
      },
      body: JSON.stringify(basePayload),
    });
    const okBody = await okRes.text();

    // Forged payload with business data rows in surfaceContext must be rejected
    const badRes = await fetch("/api/intent/stream?provider=demo-stream&delayMs=0", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Personal-Agent": "1",
      },
      body: JSON.stringify({
        ...basePayload,
        surfaceContext: { ...basePayload.surfaceContext, rows: [{ id: "leak" }] },
      }),
    });
    const badBody = await badRes.json();
    return {
      okStatus: okRes.status,
      hasCommit: okBody.includes('"type":"commit"'),
      badError: badBody.error,
    };
  });
  expect(streamCheck.okStatus).toBe(200);
  expect(streamCheck.hasCommit).toBe(true);
  expect(streamCheck.badError).toBe("input");

  expect(errors).toEqual([]);
});
