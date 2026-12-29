import { test, expect, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_PHASE22_PORT?.trim() || "4396");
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
  throw new Error(`Timed out waiting for isolated server at ${url}`);
}

function formatSseEvents(events: Array<Record<string, unknown>>): string {
  return events
    .map((ev) => `event: ${String(ev.type)}\ndata: ${JSON.stringify(ev)}\n\n`)
    .join("");
}

const RUST_MARKDOWN_RESPONSE = `Rust's **Send** and **Sync** are auto-traits governing thread safety:

- \`Send\`: ownership of a value can be moved to another thread.
- \`Sync\`: shared references (\`&T\`) can be safely accessed from multiple threads concurrently.

\`\`\`rust
use std::sync::Mutex;

fn assert_send<T: Send>() {}
fn assert_sync<T: Sync>() {}

fn main() {
    assert_send::<Mutex<i32>>();
    assert_sync::<Mutex<i32>>();
}
\`\`\``;

const HEADPHONES_OPENUI_PROGRAM = `root = Canvas("Best ANC Headphones Under $250", [picks, arena, chart], "Curated for 8-hour coding sessions & train commutes", "ocean-indigo")
picks = ScenarioPicks([pick1, pick2])
pick1 = ScenarioPick("8h Coding", "Nimbus Studio ANC", "194 g · 9.4/10", "Featherweight clamp with effortless dual-device switching.", "hp-nimbus")
pick2 = ScenarioPick("Train Commute", "RailQuiet Pro 45", "50 h · 9.2/10", "Deep low-frequency rumble cancellation across rail trips.", "hp-rail")
arena = ComparisonArena([item1, item2, item3])
item1 = CompareItem("hp-nimbus", "Nimbus Studio ANC", "Best for Coding", "Ultra-lightweight over-ear ANC with stable Mac + phone multipoint.", [Spec("Price", "$169"), Spec("Weight", "194 g"), Spec("Battery", "38 h")], [Rating("All-Day Comfort", 9.4, 10, "Zero headband hotspots."), Rating("Train ANC", 7.9, 10, "Solid commuter isolation."), Rating("Mic Quality", 8.6, 10, "Crisp stand-up voice pickup.")], ["Lightest clamp in class", "Instant multipoint switching"], ["Plastic hinges feel modest"], "", "Full acoustic review for Nimbus Studio ANC.", "https://example.com/nimbus")
item2 = CompareItem("hp-rail", "RailQuiet Pro 45", "Best for Trains", "Deep commuter ANC paired with 50-hour battery endurance.", [Spec("Price", "$149"), Spec("Weight", "292 g"), Spec("Battery", "50 h")], [Rating("All-Day Comfort", 7.8, 10, "Plush pads but heavier frame."), Rating("Train ANC", 9.3, 10, "Top-tier rail rumble suppression."), Rating("Mic Quality", 7.7, 10, "Clear indoors.")], ["Best low-frequency isolation", "50h workweek endurance"], ["Heavier 292 g build"], "", "Full transit ANC breakdown for RailQuiet Pro 45.", "https://example.com/railquiet")
item3 = CompareItem("hp-clear", "ClearCall Air Plus", "Best Mic", "Dual-beamforming voice array tuned for noisy open offices.", [Spec("Price", "$229"), Spec("Weight", "228 g"), Spec("Battery", "46 h")], [Rating("All-Day Comfort", 8.6, 10, "Breathable earcups."), Rating("Train ANC", 8.4, 10, "Strong steady attenuation."), Rating("Mic Quality", 9.6, 10, "Cleanest voice isolation.")], ["Best open-office mic clarity", "USB-C desktop audio"], ["Near the $250 budget cap"], "", "Voice clarity lab tests for ClearCall Air Plus.", "https://example.com/clearcall")
chart = Chart("bar", ["Nimbus", "RailQuiet", "ClearCall"], [Series("ANC On", [38, 50, 46])], "Battery Life (Hours)", "h")`;

const WESTLAKE_OPENUI_PROGRAM = `$coffeeBudget = 60
root = Canvas("西湖周六安静散步与咖啡", [mapBlock, listBlock, calcForm], "周六晴转多云 18°C · 微风宜人 · 适合湖畔慢走", "forest-sage")
mapBlock = SpatialMap([pin1, pin2, pin3, pin4], "西湖安静咖啡与散步点")
pin1 = MapPin("wl-1", "茅家埠茶歇小径", 30.2412, 120.1234, "湖畔木栈道", "远离主干道人流，树荫与水鸟相伴。")
pin2 = MapPin("wl-2", "浴鹄湾霁虹桥", 30.2335, 120.1301, "古桥漫步", "水岸长廊安静开阔，适合午后静坐。")
pin3 = MapPin("wl-3", "乌龟潭独立咖啡", 30.2368, 120.1255, "手冲咖啡", "湖边小院，手冲豆香与静谧湖景兼具。")
pin4 = MapPin("wl-4", "杨公堤隐秀桥", 30.2465, 120.1288, "林荫步道", "杉树林道清幽，适合两人慢走聊天。")
listBlock = Checklist("wl-pack", [CheckItem("c1", "轻薄防风外套", "傍晚湖风略凉", false), CheckItem("c2", "充电宝与数据线", "拍照与导航备用", false), CheckItem("c3", "晴雨两用折叠伞", "应对午后阵雨", false)], "随身出行小清单")
calcForm = Form("coffee-budget", [], [FormControl("人均咖啡甜点 (元)", Slider("budgetSlider", 30, 150, 10, "元", $coffeeBudget)), Callout(@Currency(@Sum([$coffeeBudget, $coffeeBudget]), "¥"), "预估双人总花费", "info")])`;

const WESTLAKE_FOLLOWUP_PATCH = `listBlock = Checklist("wl-pack", [CheckItem("c1", "轻薄防风外套", "傍晚湖风略凉", false), CheckItem("c2", "充电宝与数据线", "拍照与导航备用", false), CheckItem("c3", "晴雨两用折叠伞", "应对午后阵雨", false), CheckItem("c4", "便携防潮野餐垫", "草坪小憩备用", false)], "随身出行小清单（含野餐垫）")`;

async function installOpenUIMockRoutes(
  page: Page,
  opts: { delayMs?: number } = {},
) {
  const inFlightPrompts: string[] = [];
  let maxConcurrent = 0;
  let currentConcurrent = 0;

  await page.route("**/api/intent/stream*", async (route: Route) => {
    const req = route.request();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(req.postData() || "{}");
    } catch {}
    const text = String(body.text || "");
    const streamMeta = (body.stream as Record<string, unknown> | undefined) ?? {};
    const surfaceId = String(streamMeta.surfaceId || body.surfaceId || "surf-" + Date.now());
    const runId = String(streamMeta.runId || "run-" + Math.random().toString(36).slice(2, 8));
    const baseRevision = Number(streamMeta.baseRevision ?? 0);
    const surfaceCtx = body.surfaceContext as Record<string, unknown> | undefined;
    const isFollowUp = Boolean(surfaceCtx?.openuiProgram || surfaceCtx?.openuiContext);

    currentConcurrent += 1;
    if (currentConcurrent > maxConcurrent) maxConcurrent = currentConcurrent;
    inFlightPrompts.push(text);

    if (opts.delayMs) {
      await new Promise((r) => setTimeout(r, opts.delayMs));
    }

    let events: Array<Record<string, unknown>> = [];
    if (/rust|send.*sync/i.test(text)) {
      const half = Math.floor(RUST_MARKDOWN_RESPONSE.length / 2);
      events = [
        { type: "start", runId, surfaceId, baseRevision, seq: 1, mode: "create", provider: "codex" },
        { type: "text_delta", runId, surfaceId, baseRevision, seq: 2, delta: RUST_MARKDOWN_RESPONSE.slice(0, half) },
        { type: "text_delta", runId, surfaceId, baseRevision, seq: 3, delta: RUST_MARKDOWN_RESPONSE.slice(half) },
        {
          type: "commit",
          runId,
          surfaceId,
          baseRevision,
          seq: 4,
          markdown: RUST_MARKDOWN_RESPONSE,
          title: "Rust Send vs Sync",
        },
      ];
    } else if (/headphone|anc|commute|耳机/i.test(text)) {
      const mid = Math.floor(HEADPHONES_OPENUI_PROGRAM.length / 2);
      events = [
        { type: "start", runId, surfaceId, baseRevision, seq: 1, mode: "create", provider: "codex" },
        { type: "text_delta", runId, surfaceId, baseRevision, seq: 2, delta: HEADPHONES_OPENUI_PROGRAM.slice(0, mid) },
        { type: "text_delta", runId, surfaceId, baseRevision, seq: 3, delta: HEADPHONES_OPENUI_PROGRAM.slice(mid) },
        {
          type: "commit",
          runId,
          surfaceId,
          baseRevision,
          seq: 4,
          openuiProgram: HEADPHONES_OPENUI_PROGRAM,
          title: "Best ANC Headphones Under $250",
        },
      ];
    } else if (/野餐垫|picnic/i.test(text)) {
      events = [
        { type: "start", runId, surfaceId, baseRevision, seq: 1, mode: "patch", provider: "codex" },
        { type: "text_delta", runId, surfaceId, baseRevision, seq: 2, delta: WESTLAKE_FOLLOWUP_PATCH },
        {
          type: "commit",
          runId,
          surfaceId,
          baseRevision,
          seq: 3,
          openuiProgram: WESTLAKE_FOLLOWUP_PATCH,
          title: "西湖周六安静散步与咖啡",
        },
      ];
    } else {
      const mid = Math.floor(WESTLAKE_OPENUI_PROGRAM.length / 2);
      events = [
        { type: "start", runId, surfaceId, baseRevision, seq: 1, mode: "create", provider: "codex" },
        { type: "text_delta", runId, surfaceId, baseRevision, seq: 2, delta: WESTLAKE_OPENUI_PROGRAM.slice(0, mid) },
        { type: "text_delta", runId, surfaceId, baseRevision, seq: 3, delta: WESTLAKE_OPENUI_PROGRAM.slice(mid) },
        {
          type: "commit",
          runId,
          surfaceId,
          baseRevision,
          seq: 4,
          openuiProgram: WESTLAKE_OPENUI_PROGRAM,
          title: "西湖周六安静散步与咖啡",
        },
      ];
    }

    currentConcurrent -= 1;
    await route.fulfill({
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      },
      body: formatSseEvents(events),
    });
  });

  return {
    getMaxConcurrent: () => maxConcurrent,
    getPrompts: () => [...inFlightPrompts],
  };
}

test.describe("Phase 22 — OpenUI Lang 1.0 Personal Agent, Verb-First UI & Single-List Top-Pinning", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase22-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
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
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("1. Verb-first UI, zero PApp/轻应用 leakage, single-list Pin/Unpin persistence across reload, and Delete confirm + 5s Undo", async ({
    page,
  }) => {
    await installOpenUIMockRoutes(page);
    await page.goto(`${ORIGIN}/?scope=p22-t1-${Date.now()}`, { waitUntil: "networkidle" });

    const sidebar = page.locator("[data-pa-sidebar]");
    await expect(sidebar.locator("[data-new-view]")).toHaveText("New");
    await expect(sidebar).not.toContainText(/\bPinned\b|\bRecent\b|\bPApps?\b|轻应用/);
    await expect(sidebar.locator("[data-sidebar-empty]")).toHaveText("No tasks yet");

    // Create 3 tasks: Rust Markdown, Headphones Comparison, West Lake Outing
    await page.locator("[data-pa]").fill("Explain Rust Send and Sync traits");
    await page.locator("[data-pa]").press("Enter");
    await expect(page.locator('[data-openui-mode="markdown"]')).toBeVisible();

    await sidebar.locator("[data-new-view]").click();
    await page.locator("[data-pa]").fill("Compare ANC headphones under $250");
    await page.locator("[data-pa]").press("Enter");
    await expect(page.locator('[data-openui-comparison-arena="true"]')).toBeVisible();

    await sidebar.locator("[data-new-view]").click();
    await page.locator("[data-pa]").fill("这周六下午杭州西湖散步喝咖啡推荐与出行准备");
    await page.locator("[data-pa]").press("Enter");
    await expect(page.locator('[data-openui-spatial-map="true"]')).toBeVisible();

    // Verify single unified list has 3 rows in reverse-chronological order (newest first)
    const rows = sidebar.locator("[data-sidebar-row]");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("西湖");
    await expect(rows.nth(1)).toContainText("Headphones");
    await expect(rows.nth(2)).toContainText("Rust Send vs Sync");

    // Pin the oldest (bottom) item via ⋯ menu -> verify verb-first menu & immediate float to top
    const rustRowId = (await rows.nth(2).getAttribute("data-sidebar-row"))!;
    await rows.nth(2).hover();
    await page.locator(`[data-papp-menu-trigger="${rustRowId}"]`).click();
    const ctxMenu = page.locator(`[data-papp-context-menu="${rustRowId}"]`);
    await expect(ctxMenu).toBeVisible();
    await expect(ctxMenu).not.toContainText(/\bPApps?\b|轻应用/);
    await expect(ctxMenu.locator(`[data-papp-menu-pin="${rustRowId}"]`)).toHaveText("Pin");
    await expect(ctxMenu.locator(`[data-papp-menu-delete="${rustRowId}"]`)).toHaveText("Delete");
    await expect(ctxMenu.locator(`[data-papp-menu-share="${rustRowId}"]`)).toHaveText("Share");
    await ctxMenu.locator(`[data-papp-menu-pin="${rustRowId}"]`).click();

    await expect(rows.nth(0)).toHaveAttribute("data-sidebar-row", rustRowId);
    await expect(rows.nth(0)).toHaveAttribute("data-sidebar-pinned", "true");
    await expect(page.locator(`[data-pinned-badge="${rustRowId}"]`)).toBeVisible();

    // Persist pinned order across full reload
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: "networkidle" });
    await expect(sidebar.locator("[data-sidebar-row]").nth(0)).toHaveAttribute(
      "data-sidebar-row",
      rustRowId,
    );
    await expect(page.locator(`[data-pinned-badge="${rustRowId}"]`)).toBeVisible();

    // Unpin -> returns cleanly to reverse-chronological position (index 2)
    await sidebar.locator("[data-sidebar-row]").nth(0).hover();
    await page.locator(`[data-papp-menu-trigger="${rustRowId}"]`).click();
    await expect(page.locator(`[data-papp-menu-pin="${rustRowId}"]`)).toHaveText("Unpin");
    await page.locator(`[data-papp-menu-pin="${rustRowId}"]`).click();
    await expect(sidebar.locator("[data-sidebar-row]").nth(2)).toHaveAttribute(
      "data-sidebar-row",
      rustRowId,
    );

    // Delete with mandatory confirmation modal + 5-second Undo restoration
    await sidebar.locator("[data-sidebar-row]").nth(2).hover();
    await page.locator(`[data-papp-menu-trigger="${rustRowId}"]`).click();
    await page.locator(`[data-papp-menu-delete="${rustRowId}"]`).click();
    const delModal = page.locator("[data-delete-confirm-modal]");
    await expect(delModal).toBeVisible();
    await expect(delModal).toContainText('Delete "Rust Send vs Sync"?');
    await expect(delModal).toContainText("You can undo within 5 seconds after deleting.");
    await expect(delModal).not.toContainText(/\bPApps?\b|轻应用/);
    await delModal.locator("[data-delete-confirm-submit]").click();

    await expect(sidebar.locator("[data-sidebar-row]")).toHaveCount(2);
    const undoToast = page.locator("[data-undo-toast]");
    await expect(undoToast).toBeVisible();
    await undoToast.locator("[data-undo-delete-btn]").click();
    await expect(sidebar.locator("[data-sidebar-row]")).toHaveCount(3);

    // Switch to Simplified Chinese & verify verb-first ZH labels with zero 轻应用 / PApp
    await page.locator("[data-settings-trigger]").click();
    await page.locator('[data-runtime-lang="zh"]').click();
    await page.keyboard.press("Escape");
    await expect(sidebar.locator("[data-new-view]")).toHaveText("新建");
    await expect(page.locator("body")).not.toContainText(/\bPApps?\b|轻应用/);
    await sidebar.locator("[data-sidebar-row]").nth(0).hover();
    const topId = (await sidebar.locator("[data-sidebar-row]").nth(0).getAttribute("data-sidebar-row"))!;
    await page.locator(`[data-papp-menu-trigger="${topId}"]`).click();
    await expect(page.locator(`[data-papp-menu-pin="${topId}"]`)).toHaveText("置顶");
    await expect(page.locator(`[data-papp-menu-delete="${topId}"]`)).toHaveText("删除");
    await expect(page.locator(`[data-papp-menu-share="${topId}"]`)).toHaveText("分享");
    await page.keyboard.press("Escape");

    // Reset language back to EN for subsequent tests
    await page.locator("[data-settings-trigger]").click();
    await page.locator('[data-runtime-lang="en"]').click();
    await page.keyboard.press("Escape");
  });

  test("2. Layer 1 Markdown vs Layer 2/3 OpenUI Lang (ScenarioPicks, ComparisonArena, SpatialMap, Chart, persistent Checklist, reactive Slider & mergeStatements update)", async ({
    page,
  }) => {
    await installOpenUIMockRoutes(page);
    await page.goto(`${ORIGIN}/?scope=p22-t2-${Date.now()}`, { waitUntil: "networkidle" });

    // Layer 1: Direct Markdown with zero dashboard chrome
    await page.locator("[data-pa]").fill("Briefly explain Rust Send and Sync");
    await page.locator("[data-pa]").press("Enter");
    const mdCanvas = page.locator('[data-openui-mode="markdown"]');
    await expect(mdCanvas).toBeVisible();
    await expect(mdCanvas.locator("pre code")).toContainText("assert_send");
    await expect(page.locator('[data-openui-comparison-arena="true"]')).toHaveCount(0);

    // Layer 2: ComparisonArena + ScenarioPicks + Chart + Secondary Detail & Compare routing
    await page.locator("[data-new-view]").click();
    await page.locator("[data-pa]").fill("Compare wireless ANC headphones under $250");
    await page.locator("[data-pa]").press("Enter");

    await expect(page.locator('[data-openui-scenario-picks="true"]')).toBeVisible();
    await expect(page.locator('[data-openui-comparison-arena="true"]')).toBeVisible();
    await expect(page.locator('[data-openui-chart="bar"]')).toBeVisible();
    // Root home hides route bar
    await expect(page.locator("[data-openui-route-bar]")).toHaveCount(0);

    // Dimension sort pill reorders cards dynamically
    await page.getByRole("button", { name: "Mic Quality", exact: true }).click();
    await expect(page.locator(".ouiCompareCard").first()).toContainText("ClearCall Air Plus");

    // Click card -> Secondary Detail screen + Back/Forward navigation (Cmd-[ / Cmd-] + route bar buttons)
    await page.locator(".ouiCompareCard").first().click();
    await expect(page.locator('[data-openui-screen="detail"]')).toBeVisible();
    await expect(page.locator("[data-openui-route-bar]")).toBeVisible();
    await page.locator("main").click({ position: { x: 12, y: 12 } });
    await page.keyboard.press("Meta+[");
    await expect(page.locator('[data-openui-comparison-arena="true"]')).toBeVisible();
    await page.keyboard.press("Meta+]");
    await expect(page.locator('[data-openui-screen="detail"]')).toBeVisible();
    await page.locator('[data-openui-route-bar] button[aria-label="Back"]').click();
    await expect(page.locator('[data-openui-comparison-arena="true"]')).toBeVisible();

    // Select 2 items -> Side-by-side Compare screen
    const compareBtns = page.locator(".ouiCompareCheck");
    await compareBtns.nth(0).click();
    await compareBtns.nth(1).click();
    await page.locator(".ouiCompareLaunchBtn").click();
    await expect(page.locator('[data-openui-screen="compare"]')).toBeVisible();

    // Layer 3: SpatialMap + persistent Checklist + reactive Slider + multi-turn mergeStatements
    await page.locator("[data-new-view]").click();
    await page.locator("[data-pa]").fill("这周六杭州西湖安静咖啡地图与出行准备");
    await page.locator("[data-pa]").press("Enter");

    await expect(page.locator('[data-openui-spatial-map="true"]')).toBeVisible();
    await expect(page.locator('[data-openui-checklist="wl-pack"]')).toBeVisible();
    await expect(page.locator('[data-openui-form="coffee-budget"]')).toBeVisible();
    await expect(page.locator('[data-openui-callout="info"]')).toContainText("¥120");

    // Reactive $var Slider updates computed total immediately
    const slider = page.locator('[data-openui-form="coffee-budget"] input[type="range"]');
    await slider.fill("100");
    await slider.dispatchEvent("input");
    await expect(page.locator('[data-openui-callout="info"]')).toContainText("¥200");

    // Check first checklist item & verify persistence across reload
    const firstCheck = page.locator('[data-openui-checklist="wl-pack"] input[type="checkbox"]').first();
    await firstCheck.check();
    await expect(firstCheck).toBeChecked();
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      page.locator('[data-openui-checklist="wl-pack"] input[type="checkbox"]').first(),
    ).toBeChecked();

    // Multi-turn follow-up uses mergeStatements to update Checklist while keeping SpatialMap intact
    await page.locator("[data-pa]").fill("再加一项便携防潮野餐垫");
    await page.locator("[data-pa]").press("Enter");
    await expect(page.locator('[data-openui-checklist="wl-pack"]')).toContainText("便携防潮野餐垫");
    await expect(page.locator('[data-openui-spatial-map="true"]')).toBeVisible();
    // Previously checked item stays checked after mergeStatements update!
    await expect(
      page.locator('[data-openui-checklist="wl-pack"] input[type="checkbox"]').first(),
    ).toBeChecked();
  });

  test("3. Timeline scrubber Session History Preview, opt-in Snapshots & Fork toggles, concurrent tasks & 390x844 mobile zero overflow", async ({
    page,
  }) => {
    const tracker = await installOpenUIMockRoutes(page, { delayMs: 650 });
    await page.goto(`${ORIGIN}/?scope=p22-t3-${Date.now()}`, { waitUntil: "networkidle" });

    // Launch 2 concurrent tasks simultaneously on the same backend
    await page.locator("[data-pa]").fill("Compare wireless ANC headphones under $250");
    await page.locator("[data-pa]").press("Enter");
    await page.waitForTimeout(120);

    await page.locator("[data-new-view]").click();
    await page.locator("[data-pa]").fill("这周六杭州西湖安静咖啡地图与出行准备");
    await page.locator("[data-pa]").press("Enter");

    await expect(page.locator('[data-openui-spatial-map="true"]')).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => page.locator('[data-papp-running="true"]').count())
      .toBe(0);
    expect(tracker.getMaxConcurrent()).toBeGreaterThanOrEqual(2);

    // Follow-up turn creates a 2-turn timeline rail
    await page.locator("[data-pa]").fill("加一项便携防潮野餐垫");
    await page.locator("[data-pa]").press("Enter");
    await expect(page.locator('[data-openui-checklist="wl-pack"]')).toContainText("便携防潮野餐垫");

    // Default OFF: Snapshots & Fork hidden, Session history preview works via right-edge rail
    const rail = page.locator("[data-papp-timeline-rail]");
    await expect(rail).toBeVisible();
    await rail.locator('[data-timeline-tick="0"]').click();
    await expect(page.locator("[data-snapshot-preview-banner]")).toBeVisible();
    await expect(page.locator('[data-openui-checklist="wl-pack"]')).not.toContainText("便携防潮野餐垫");
    await page.locator("[data-snapshot-preview-banner] button").first().click();
    await expect(page.locator('[data-openui-checklist="wl-pack"]')).toContainText("便携防潮野餐垫");

    // Surface menu shows Session history (not Snapshots & history) and hides Fork when default OFF
    await page.locator("[data-surface-menu-trigger]").click();
    const sMenu = page.locator("[data-surface-menu]");
    await expect(sMenu.locator("[data-surface-snapshot]")).toContainText("Session history");
    await expect(sMenu.locator("[data-surface-fork]")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Enable Snapshots & Fork in Settings -> General & verify persistence across reload
    await page.locator("[data-settings-trigger]").click();
    await page.locator("[data-settings-enable-snapshots]").check();
    await page.locator("[data-settings-enable-fork]").check();
    await page.keyboard.press("Escape");

    await page.reload({ waitUntil: "networkidle" });
    await page.locator("[data-surface-menu-trigger]").click();
    await expect(page.locator("[data-surface-snapshot]")).toContainText("Snapshots & history");
    await expect(page.locator("[data-surface-fork]")).toHaveText("Fork");
    await page.keyboard.press("Escape");

    // Mobile 390x844 zero horizontal overflow across both West Lake & Headphones canvases
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const wlOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(wlOverflow, "Mobile horizontal overflow on West Lake OpenUI canvas").toBe(false);

    await page.locator("[data-sidebar-expand]").click();
    await page
      .locator('[role="dialog"] [data-sidebar-row]')
      .filter({ hasText: "Headphones" })
      .locator("button")
      .first()
      .click();
    await expect(page.locator('[data-openui-comparison-arena="true"]')).toBeVisible();
    const hpOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(hpOverflow, "Mobile horizontal overflow on Headphones OpenUI canvas").toBe(false);
  });
});
