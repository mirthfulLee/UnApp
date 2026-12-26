import { test, expect, type Page } from "@playwright/test";
import { freshScope, TEST_ORIGIN } from "./testOrigin.ts";

const origin = TEST_ORIGIN;
test.use({ baseURL: origin, viewport: { width: 1420, height: 960 } });
test.describe.configure({ mode: "serial" });

const send = async (p: Page, text: string) => {
  await p.locator("[data-pa]").fill(text);
  await p.locator(".composer .send").click();
};

async function isolateOffline(p: Page) {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== origin) return r.abort();
    return r.continue();
  });
}

test("Progressive SSE stream grows frame-by-frame with stable DOM/nodeId identity and records uiMetrics", async ({
  page: p,
}) => {
  await isolateOffline(p);
  await p.goto(`/?stream=demo-stream&delayMs=160&scope=${freshScope("stream-grow")}`);
  await p.locator("[data-pa]").waitFor();
  await p.evaluate(() => {
    localStorage.removeItem("personal-agent.ui-metrics.1");
    localStorage.removeItem("personal-agent.templates.2");
    localStorage.removeItem("personal-agent.semantic.1");
  });

  await send(p, "Create an Orbit Log tracker app");

  // Early streaming frame: skeleton & title appear BEFORE chart/metrics complete
  const studio = p.locator('.studio[data-streaming="true"]');
  await expect(studio).toBeVisible({ timeout: 10000 });
  await expect(p.locator(".studio h1")).toHaveText("Orbit Log");
  await expect(p.locator(".stStreamBanner")).toBeVisible();
  await expect(p.locator('[data-node-id="filters"]')).toBeVisible();
  await expect(p.locator('[data-node-id="records"]')).toBeVisible();

  // Capture live DOM element identity mid-stream
  const surfaceId = await studio.getAttribute("data-surface-id");
  expect(surfaceId).toBeTruthy();
  await p.evaluate(() => {
    const w = window as unknown as Record<string, Element | null>;
    w.__studioEl = document.querySelector(".studio");
    w.__filtersEl = document.querySelector('[data-node-id="filters"]');
    w.__recordsEl = document.querySelector('[data-node-id="records"]');
  });

  // Wait for final commit
  await expect(p.locator('.studio[data-streaming="false"]')).toBeVisible({
    timeout: 15000,
  });
  await expect(p.locator(".stStreamBanner")).toHaveCount(0);
  await expect(p.locator('[data-node-id="metrics"]')).toBeVisible();
  await expect(p.locator('[data-node-id="chart"]')).toBeVisible();

  // Verify ZERO tree/block remount across streaming ops and final commit
  const identity = await p.evaluate(() => {
    const w = window as unknown as Record<string, Element | null>;
    return {
      sameStudio: w.__studioEl === document.querySelector(".studio"),
      sameFilters:
        w.__filtersEl === document.querySelector('[data-node-id="filters"]'),
      sameRecords:
        w.__recordsEl === document.querySelector('[data-node-id="records"]'),
      surfaceId: document.querySelector(".studio")?.getAttribute("data-surface-id"),
    };
  });
  expect(identity.sameStudio).toBe(true);
  expect(identity.sameFilters).toBe(true);
  expect(identity.sameRecords).toBe(true);
  expect(identity.surfaceId).toBe(surfaceId);

  // Verify uiMetrics captured firstOpMs, firstBindMs, commitMs, opCount
  const metrics = await p.evaluate(() =>
    JSON.parse(localStorage.getItem("personal-agent.ui-metrics.1") || "{}"),
  );
  expect(metrics.demo).toBeTruthy();
  expect(metrics.demo.firstOpMs).toBeGreaterThanOrEqual(0);
  expect(metrics.demo.firstBindMs).toBeGreaterThanOrEqual(0);
  expect(metrics.demo.commitMs).toBeGreaterThanOrEqual(metrics.demo.firstOpMs);
  expect(metrics.demo.opCount).toBeGreaterThanOrEqual(8);
  console.log("StreamMetricsSample", JSON.stringify({ firstOpMs: Math.round(metrics.demo.firstOpMs * 10) / 10, firstBindMs: Math.round(metrics.demo.firstBindMs * 10) / 10, commitMs: Math.round(metrics.demo.commitMs * 10) / 10, opCount: metrics.demo.opCount }));

  // Open Settings -> Personalization tab and verify progressive build metrics render
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.locator('[data-settings-tab-btn="personalization"]').click();
  await p.locator("[data-personalization-advanced] summary").click();
  await expect(p.locator('[data-stream-metrics="1"]').first()).toBeVisible();
  await expect(p.locator('[data-stream-metrics="1"]').first()).toContainText(
    /First frame|First Op/,
  );
  await expect(p.locator('[data-stream-metrics="1"]').first()).toContainText(
    /Finish|Commit/,
  );
});

test("Mid-stream user edits (dirty search, layout, and open form draft) survive subsequent ops and commit", async ({
  page: p,
}) => {
  await isolateOffline(p);
  await p.goto(`/?stream=demo-stream&delayMs=240&scope=${freshScope("stream-dirty")}`);
  await p.locator("[data-pa]").waitFor();

  await send(p, "Create a Coffee Tasting tracker");

  // Wait for early streaming frame
  const studio = p.locator('.studio[data-streaming="true"]');
  await expect(studio).toBeVisible({ timeout: 10000 });
  await expect(p.locator(".studio h1")).toHaveText("Coffee Tasting");

  await p.evaluate(() => {
    const w = window as unknown as Record<string, Element | null>;
    w.__studioEl = document.querySelector(".studio");
  });

  // User edits search filter mid-stream (demo-stream later sends setViewState({ search: "" }))
  const searchInput = p.locator('.stSearch input[type="search"]');
  await searchInput.fill("Ethiopia");
  await expect(searchInput).toHaveValue("Ethiopia");

  // User toggles layout to table mid-stream (demo-stream later sends setLayout("cards"))
  await p.getByLabel("Record layout").selectOption("table");
  await expect(p.locator(".studio.table")).toBeVisible();

  // User opens Add record modal and types a form draft mid-stream
  await p.locator(".stTop .primary").click();
  const nameInput = p.locator('.stForm input[name="name"]');
  await expect(nameInput).toBeVisible();
  await nameInput.fill("Geisha Lot 7");

  // Wait for stream commit
  await expect(p.locator('.studio[data-streaming="false"]')).toBeVisible({
    timeout: 15000,
  });

  // Verify ALL dirty user state survived ops + final commit without remount
  await expect(searchInput).toHaveValue("Ethiopia");
  await expect(p.locator(".studio.table")).toBeVisible();
  await expect(nameInput).toBeVisible();
  await expect(nameInput).toHaveValue("Geisha Lot 7");
  const sameRoot = await p.evaluate(
    () =>
      (window as unknown as Record<string, Element | null>).__studioEl ===
      document.querySelector(".studio"),
  );
  expect(sameRoot).toBe(true);
});

test("Stopping a stream mid-flight aborts cleanly and writes zero cache to templates.2 or semantic.1", async ({
  page: p,
}) => {
  await isolateOffline(p);
  await p.goto(`/?stream=demo-stream&delayMs=320&scope=${freshScope("stream-abort")}`);
  await p.locator("[data-pa]").waitFor();
  await p.evaluate(() => {
    localStorage.removeItem("personal-agent.templates.2");
    localStorage.removeItem("personal-agent.semantic.1");
  });

  await send(p, "Create a Habit Tracker app");
  await expect(p.locator('.studio[data-streaming="true"]')).toBeVisible({
    timeout: 10000,
  });

  // Click Stop in the streaming banner
  await p.locator('.stStreamBanner button', { hasText: "Stop" }).click();

  await expect(p.locator(".studio")).toHaveCount(0);
  const storage = await p.evaluate(() => ({
    templates: localStorage.getItem("personal-agent.templates.2"),
    semantic: localStorage.getItem("personal-agent.semantic.1"),
    workspace: JSON.parse(
      localStorage.getItem("personal-agent.workspace.1") || '{"tasks":[]}',
    ),
  }));
  expect(storage.templates).toBeNull();
  expect(storage.semantic).toBeNull();
  expect(
    storage.workspace.tasks.some(
      (t: { title?: string }) => t.title === "Habit Tracker",
    ),
  ).toBe(false);
});

test("Failed stream does not pollute caches, while out-of-order and malicious frames are safely rejected", async ({
  page: p,
}) => {
  await isolateOffline(p);

  // 1. Error stream rolls back cleanly with zero cache pollution
  await p.goto(`/?stream=demo-stream&delayMs=60&fault=error&scope=${freshScope("stream-err")}`);
  await p.locator("[data-pa]").waitFor();
  await p.evaluate(() => {
    localStorage.removeItem("personal-agent.templates.2");
    localStorage.removeItem("personal-agent.semantic.1");
  });
  await send(p, "Build a Bug Triage board");
  await expect(p.locator(".composerWrap .response")).toContainText(/failed|失败/i, {
    timeout: 10000,
  });
  await expect(p.locator(".studio")).toHaveCount(0);
  const afterError = await p.evaluate(() => ({
    templates: localStorage.getItem("personal-agent.templates.2"),
    semantic: localStorage.getItem("personal-agent.semantic.1"),
  }));
  expect(afterError.templates).toBeNull();
  expect(afterError.semantic).toBeNull();

  // 2. Malicious frame (embedded rows + grant) is rejected without polluting the valid stream
  await p.goto(`/?stream=demo-stream&delayMs=30&fault=malicious&scope=${freshScope("stream-mal")}`);
  await p.locator("[data-new-view]").click();
  await p.locator("[data-pa]").waitFor();
  await send(p, "Build a Bug Triage board");
  await expect(p.locator('.studio[data-streaming="false"]')).toBeVisible({
    timeout: 10000,
  });
  await expect(p.locator(".studio h1")).toHaveText("Bug Triage");
  await expect(p.locator(".studio")).not.toContainText("Injected");

  // 3. Out-of-order & duplicate seq frames are ignored cleanly
  await p.goto(`/?stream=demo-stream&delayMs=30&fault=out_of_order&scope=${freshScope("stream-ooo")}`);
  await p.locator("[data-new-view]").click();
  await p.locator("[data-pa]").waitFor();
  await send(p, "Build a Sprint Board");
  await expect(p.locator('.studio[data-streaming="false"]')).toBeVisible({
    timeout: 10000,
  });
  await expect(p.locator(".studio h1")).toHaveText("Sprint Board");
});

test("Client gracefully falls back to /api/intent when /api/intent/stream returns 404", async ({
  page: p,
}) => {
  await isolateOffline(p);
  const hitPaths: string[] = [];
  await p.route("**/api/intent/stream*", (r) => {
    hitPaths.push(new URL(r.request().url()).pathname);
    return r.fulfill({ status: 404, body: "Not Found" });
  });
  await p.route("**/api/intent", (r) => {
    hitPaths.push(new URL(r.request().url()).pathname);
    return r.fulfill({
      json: {
        intent: {
          action: "design",
          spec: {
            title: "Fallback App",
            layout: "table",
            fields: [
              {
                id: "item",
                label: "Item",
                type: "text",
                required: true,
                options: [],
              },
            ],
            month: null,
            filters: [],
            metrics: [
              {
                id: "count",
                label: "Count",
                op: "count",
                field: null,
                where: null,
                equals: null,
                minus: null,
              },
            ],
            chart: null,
            limit: null,
            progress: null,
          },
        },
      },
    });
  });

  await p.goto(`/?scope=${freshScope("stream-fb")}`);
  await p.locator("[data-pa]").waitFor();
  await p.evaluate(() => {
    localStorage.setItem("personal-agent.model.2", "codex");
    localStorage.setItem("personal-agent.stream.1", "stream");
  });
  await p.reload();
  await p.locator("[data-pa]").waitFor();

  await send(p, "Build a Fallback App");
  await expect(p.locator(".studio h1")).toHaveText("Fallback App", {
    timeout: 10000,
  });
  expect(hitPaths).toEqual(["/api/intent/stream", "/api/intent"]);
});
