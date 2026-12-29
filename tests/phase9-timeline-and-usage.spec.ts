import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_PORT = Number(process.env.UNAPP_PHASE9_PORT?.trim() || "4315");
const TEST_ORIGIN = `http://127.0.0.1:${TEST_PORT}`;

const FORBIDDEN_JARGON = [
  /\bACP\b/,
  /\bapp-server\b/i,
  /\bJSONL\b/i,
  /\bOAuth\b/i,
  /\bSQLite\b/i,
  /\bPKCE\b/,
  /\bVault\b/,
  /\bWorkspace\b/i,
  /\/Users\//,
  /\/home\/[a-zA-Z0-9._-]+\//,
];

function buildUsageFixtureJson(): string {
  const now = Date.now();
  return JSON.stringify({
    agents: {
      codex: {
        quotaStatus: "ok",
        planLabel: "prolite",
        windows: [
          {
            id: "5h",
            label: "5h",
            usedPercent: 28,
            windowMinutes: 300,
            resetsAt: now + 2 * 3_600_000 + 15 * 60_000,
          },
          {
            id: "7d",
            label: "7d",
            usedPercent: 64,
            windowMinutes: 10080,
            resetsAt: now + 3 * 86_400_000 + 4 * 3_600_000,
          },
        ],
        hostCliUsage: {
          sessions: 12,
          inputTokens: 120_400,
          cachedInputTokens: 64_000,
          outputTokens: 18_600,
          totalTokens: 139_000,
          lastUsedAt: now - 300_000,
        },
      },
      antigravity: {
        quotaStatus: "ok",
        windows: [
          {
            id: "gemini-5h",
            label: "Gemini Models · 5h",
            group: "Gemini Models",
            usedPercent: 88,
            windowMinutes: 300,
            resetsAt: now + 90 * 60_000,
          },
        ],
      },
      claude: {
        quotaStatus: "not-reported",
        windows: [],
        hostCliUsage: {
          sessions: 5,
          inputTokens: 42_000,
          cachedInputTokens: 12_000,
          outputTokens: 6_500,
          totalTokens: 48_500,
          lastUsedAt: now - 900_000,
        },
      },
    },
  });
}

function buildDiscoverySpec() {
  return {
    title: "West Lake Indoor Picks",
    layout: "cards" as const,
    fields: [
      { id: "name", label: "Place", type: "text" as const, required: true, options: [] },
      { id: "category", label: "Category", type: "choice" as const, required: true, options: ["Mall", "Museum"] },
    ],
    month: null,
    filters: ["category"],
    metrics: [
      {
        id: "count",
        label: "Picks",
        op: "count" as const,
        field: null,
        where: null,
        equals: null,
        minus: null,
      },
    ],
    chart: null,
    limit: null,
    progress: null,
  };
}

function buildScheduleSpec() {
  return {
    title: "Kerry Half-Day Plan",
    layout: "cards" as const,
    fields: [
      { id: "title", label: "Step", type: "text" as const, required: true, options: [] },
      { id: "time", label: "Time", type: "text" as const, required: true, options: [] },
      { id: "status", label: "Status", type: "choice" as const, required: true, options: ["Planned", "Done"] },
    ],
    month: null,
    filters: ["status"],
    metrics: [
      {
        id: "stops",
        label: "Steps",
        op: "count" as const,
        field: null,
        where: null,
        equals: null,
        minus: null,
      },
    ],
    chart: null,
    limit: null,
    progress: null,
  };
}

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
  throw new Error(`Timed out waiting for isolated Phase 9 server at ${url}`);
}

let scopeSeq = 0;
async function openIsolatedHome(page: Page, prefix: string) {
  scopeSeq += 1;
  const scope = `${prefix}-${Date.now()}-${scopeSeq}`;
  await page.goto(`${TEST_ORIGIN}/?storage=sqlite&scope=${scope}&stream=off`);
  await expect(page.locator("[data-pa]")).toBeVisible({ timeout: 10_000 });
  return scope;
}

test.describe("Phase 9B: Right-Edge Turn & Colored Snapshot Scrubber Rail, Role-Free History, and Agent Usage & Quota UI", () => {
  test.setTimeout(90_000);

  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase9-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(TEST_PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
      UNAPP_USAGE_LEDGER: join(tmpDir, "usage-ledger.json"),
      UNAPP_USAGE_FIXTURE_JSON: buildUsageFixtureJson(),
      UNAPP_VAULT_DISABLE: "1",
      UNAPP_OFFLINE_PLUGINS: "1",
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
        String(TEST_PORT),
        "--strictPort",
      ],
      {
        cwd: process.cwd(),
        env: childEnv,
        stdio: "ignore",
      },
    );
    await waitForServer(TEST_ORIGIN);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("1. Desktop right-edge scrubber rail shows grey ordinary turns & colored Snapshot ticks, role-free hover preview, instant snapshot preview/exit, and role-free Transcript", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.localStorage.setItem("personal-agent.enable-snapshots.1", "1");
    });
    await page.setViewportSize({ width: 1360, height: 860 });

    let intentTurn = 0;
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== TEST_ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        intentTurn += 1;
        if (intentTurn === 1) {
          return route.fulfill({
            json: {
              intent: {
                action: "design",
                spec: buildDiscoverySpec(),
              },
            },
          });
        }
        if (intentTurn === 2) {
          // Morph into a half-day schedule -> triggers PA auto-snapshot on Turn 1!
          return route.fulfill({
            json: {
              intent: {
                action: "design",
                spec: buildScheduleSpec(),
              },
            },
          });
        }
        return route.fulfill({
          json: {
            intent: {
              action: "patch",
              ops: [{ op: "layout", value: "table" }],
            },
          },
        });
      }
      return route.continue();
    });

    await openIsolatedHome(page, "p9-rail");

    const input = page.locator("[data-pa]");

    // Turn 1: initial discovery PApp
    await input.fill("Find indoor spots near West Lake");
    await input.press("Enter");
    await expect(page.locator("body")).toContainText("West Lake Indoor Picks", { timeout: 10_000 });

    // Turn 2: morph into schedule -> PA auto-snapshots Turn 1
    await input.fill("Turn Kerry Center into a half-day itinerary");
    await input.press("Enter");
    await expect(page.locator("body")).toContainText("Kerry Half-Day Plan", { timeout: 10_000 });
    await expect(page.locator("[data-pa-auto-snapshot-pill]")).toBeVisible({ timeout: 5_000 });

    // Turn 3: ordinary refine turn (no snapshot yet)
    await input.fill("Switch layout to table");
    await input.press("Enter");
    await expect(page.locator("[data-papp-timeline-rail] [data-timeline-tick]")).toHaveCount(3, { timeout: 10_000 });

    const rail = page.locator("[data-papp-timeline-rail]");
    await expect(rail).toBeVisible();

    // Verify colored PA auto-snapshot tick on index 0 and ordinary grey ticks on index 1 & 2
    const tick0 = rail.locator('[data-timeline-tick="0"]');
    const tick1 = rail.locator('[data-timeline-tick="1"]');
    const tick2 = rail.locator('[data-timeline-tick="2"]');
    await expect(tick0).toHaveAttribute("data-has-snapshot", "true");
    await expect(tick0).toHaveAttribute("data-snapshot-source", "pa");
    await expect(tick1).toHaveAttribute("data-has-snapshot", "false");
    await expect(tick2).toHaveAttribute("data-has-snapshot", "false");

    // Hover ordinary turn tick (index 1) -> floating preview card opens with ONLY the focused turn & ZERO speaker role headers (R69)
    await tick1.hover();
    const previewCard = page.locator("[data-timeline-preview-card]");
    await expect(previewCard).toBeVisible();
    await expect(previewCard.locator("[data-timeline-adjacent]")).toHaveCount(0);
    await expect(previewCard).toContainText("Turn Kerry Center into a half-day itinerary");
    await expect(previewCard).not.toContainText("Find indoor spots near West Lake");
    await expect(previewCard).not.toContainText("Switch layout to table");
    const ordinaryCardText = await previewCard.innerText();
    expect(ordinaryCardText).not.toMatch(/^(?:You|你|PA|Assistant)\b/m);
    expect(ordinaryCardText).not.toMatch(/\b(?:You|Assistant)\b/);

    // Verify preview card is strictly within viewport
    const cardBox = await previewCard.boundingBox();
    expect(cardBox).not.toBeNull();
    expect(cardBox!.x).toBeGreaterThanOrEqual(8);
    expect(cardBox!.y).toBeGreaterThanOrEqual(8);
    expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(1360 - 8);

    // Save snapshot directly from ordinary turn's floating card (1-click Save snapshot -> toggles to Remove snapshot, R70)
    await previewCard.locator("[data-timeline-save-snapshot-btn]").click();
    await expect(tick1).toHaveAttribute("data-has-snapshot", "true");
    await expect(tick1).toHaveAttribute("data-snapshot-source", "user");
    await expect(previewCard.locator("[data-timeline-remove-snapshot-btn]")).toBeVisible();

    // Hover PA auto-snapshot tick (index 0) -> shows colored [data-timeline-snapshot-badge]
    await tick0.hover();
    await expect(previewCard.locator("[data-timeline-snapshot-badge]")).toBeVisible();
    await expect(
      previewCard.locator("[data-timeline-snapshot-badge]"),
    ).toHaveAttribute("data-snapshot-source", "pa");

    // Click PA auto-snapshot tick -> enters Snapshot preview immediately!
    await tick0.click();
    await expect(page.locator("[data-snapshot-preview-banner]")).toBeVisible();
    await expect(page.locator("body")).toContainText("West Lake Indoor Picks");

    // Click latest tick (index 2) while in Snapshot preview -> exits preview back to live latest state!
    await tick2.click();
    await expect(page.locator("[data-snapshot-preview-banner]")).toHaveCount(0);
    await expect(page.locator("body")).toContainText("Kerry Half-Day Plan");

    // Open Conversation / Transcript modal via top-right ⋯ SurfaceActionMenu -> verify ZERO speaker header labels
    await expect(page.locator("footer .conversationLink")).toHaveCount(0);
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-transcript]").click();
    const transcript = page.locator(".transcript");
    await expect(transcript).toBeVisible();
    await expect(transcript.locator("section")).toHaveCount(3);
    await expect(transcript.locator("section b")).toHaveCount(0);
    const transcriptText = await transcript.innerText();
    expect(transcriptText).not.toMatch(/^(?:You|你|PA|PA\s*·|Assistant)\b/m);
    expect(transcriptText).toContain("Find indoor spots near West Lake");
    expect(transcriptText).toContain("Switch layout to table");
    await page.keyboard.press("Escape");

    // Mobile 390px: rail hides cleanly with zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(rail).toBeHidden();
    const mobileOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(mobileOverflow).toBe(false);
    expect(errors).toEqual([]);
  });

  test("2. Orca-style Agent Usage & Quota dashboard via PA rail, Settings, and Composer picker with range switching and zero jargon", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1360, height: 860 });

    const usageRequests: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/api/agents/usage")) {
        usageRequests.push(req.url());
      }
    });

    await openIsolatedHome(page, "p9-usage");

    // 1. Click bottom-left PA rail Usage button ([data-pa-rail-usage])
    const railUsageBtn = page.locator("[data-pa-rail-usage]");
    await expect(railUsageBtn).toBeVisible();
    await railUsageBtn.click();

    const settingsPanel = page.locator("[data-settings-panel]");
    await expect(settingsPanel).toBeVisible();
    await expect(settingsPanel).toHaveAttribute("data-settings-tab", "usage");

    const usagePanel = settingsPanel.locator("[data-agent-usage-panel]");
    await expect(usagePanel).toBeVisible();

    // Verify Codex card with live 5h & 7d quota windows, progress bars, reset countdown, and plan pill
    const codexCard = usagePanel.locator('[data-usage-agent-card="codex"]');
    await expect(codexCard).toBeVisible({ timeout: 10_000 });
    await expect(codexCard).toContainText("Pro Lite");
    await expect(codexCard.locator('[data-usage-window="5h"]')).toContainText("28% used");
    await expect(codexCard.locator('[data-usage-window="5h"]')).toContainText(/Resets in/);
    await expect(codexCard.locator('[data-usage-window="7d"]')).toContainText("64% used");
    await expect(codexCard.locator('[data-usage-host-total="codex"]')).toContainText("139.0K");

    // Verify Antigravity card with live Gemini Models window (88% warning tone)
    const agCard = usagePanel.locator('[data-usage-agent-card="antigravity"]');
    await expect(agCard).toBeVisible();
    await expect(agCard.locator('[data-usage-window="gemini-5h"]')).toContainText("88% used");

    // Verify Claude card shows honest consumer copy when remote quota not reported
    const claudeCard = usagePanel.locator('[data-usage-agent-card="claude"]');
    await expect(claudeCard).toBeVisible();
    await expect(claudeCard).toContainText("Tracked locally in UnApp");

    // Switch Today / 30d / 7d ranges and Refresh
    await usagePanel.locator('[data-usage-range="today"]').click();
    await expect(usagePanel.locator('[data-usage-range="today"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await usagePanel.locator('[data-usage-range="30d"]').click();
    await expect(usagePanel.locator('[data-usage-range="30d"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await usagePanel.locator("[data-usage-refresh]").click();
    await expect
      .poll(() => usageRequests.some((u) => u.includes("range=today")))
      .toBe(true);
    await expect
      .poll(() => usageRequests.some((u) => u.includes("range=30d")))
      .toBe(true);
    await expect
      .poll(() => usageRequests.some((u) => u.includes("refresh=1")))
      .toBe(true);

    // Zero engineering jargon or leaked credentials/paths in EN
    const enUsageText = await usagePanel.innerText();
    for (const re of FORBIDDEN_JARGON) {
      expect(enUsageText, `Forbidden text ${re} found in EN Usage panel`).not.toMatch(re);
    }

    // Switch to Simplified Chinese & re-verify Usage panel cleanly
    await settingsPanel.locator('[data-settings-tab-btn="general"]').click();
    await settingsPanel.locator('[data-runtime-lang="zh"]').click();
    await settingsPanel.locator('[data-settings-tab-btn="usage"]').click();
    await expect(usagePanel).toContainText("用量与额度");
    await expect(usagePanel).toContainText("已用 28%");
    await expect(usagePanel).toContainText("统计 UnApp 内调用用量");
    const zhUsageText = await usagePanel.innerText();
    for (const re of FORBIDDEN_JARGON) {
      expect(zhUsageText, `Forbidden text ${re} found in ZH Usage panel`).not.toMatch(re);
    }

    // Close Settings and test Composer WindowAgentPicker compact quota pill + [data-open-usage-panel]
    await page.keyboard.press("Escape");
    await expect(settingsPanel).toHaveCount(0);

    const pickerTrigger = page.locator("[data-agent-model-trigger]");
    await expect(pickerTrigger).toBeVisible();
    await pickerTrigger.click();

    const popover = page.locator("[data-agent-model-popover]");
    await expect(popover).toBeVisible();

    // Open assistant dropdown and check compact quota pill on Codex/Antigravity options
    await popover.locator("[data-agent-dropdown-trigger]").click();
    await expect(popover.locator("[data-agent-dropdown-list]")).toBeVisible();
    await expect(
      popover.locator("[data-agent-quota-pill]").first(),
    ).toBeVisible({ timeout: 5_000 });

    // Click "查看用量…" ([data-open-usage-panel]) -> opens Settings directly on Usage tab
    await popover.locator("[data-open-usage-panel]").click();
    await expect(page.locator("[data-settings-panel]")).toHaveAttribute(
      "data-settings-tab",
      "usage",
    );
    await expect(page.locator("[data-agent-usage-panel]")).toBeVisible();
    expect(errors).toEqual([]);
  });
});
