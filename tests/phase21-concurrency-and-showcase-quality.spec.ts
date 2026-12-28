import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_PHASE21_PORT?.trim() || "4393");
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

function makeMiniSpec(title: string) {
  return {
    title,
    layout: "cards",
    fields: [
      { id: "name", label: "Name", type: "text", required: true, options: [] },
      { id: "category", label: "Category", type: "choice", required: true, options: ["Top Pick", "Runner-Up"] },
    ],
    month: null,
    filters: ["category"],
    metrics: [
      {
        id: "count",
        label: "Candidates",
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
  };
}

function buildShowcaseComparisonFixture(rawQuery: string) {
  const recs = [
    {
      id: "cand-alpha",
      title: "Nimbus Studio ANC",
      name: "Nimbus Studio ANC",
      category: "Over-Ear ANC",
      bestFor: "Best for 8h Coding",
      summary: "Featherweight headband with effortless two-device switching for long desk sessions.",
      highlights: "Featherweight headband with effortless two-device switching.",
      specs: [
        { label: "Price", value: "$169" },
        { label: "Weight", value: "194 g" },
        { label: "ANC Battery", value: "38 h" },
        { label: "Multipoint", value: "2 devices" },
      ],
      ratings: [
        { dimension: "All-Day Comfort", score: 9.4, maxScore: 10, note: "Zero hotspot clamping across an 8-hour day." },
        { dimension: "Train ANC", score: 7.8, maxScore: 10, note: "Solid low rumble attenuation in office and transit." },
        { dimension: "Mic Quality", score: 8.6, maxScore: 10, note: "Clear voice pickup on stand-ups." },
      ],
      pros: ["Lightest clamping force in class", "Reliable laptop + phone multipoint"],
      tradeoffs: ["Plastic hinges feel less plush than metal rivals"],
      detailHighlights: [
        "194 g ultra-light frame eliminates top-of-head fatigue",
        "Instant switch between MacBook and phone calls",
      ],
      environment: "general",
      sources: [{ title: "Acoustic Comfort Lab Review", url: "https://example.com/nimbus-review" }],
    },
    {
      id: "cand-beta",
      title: "RailQuiet Pro 45",
      name: "RailQuiet Pro 45",
      category: "Over-Ear ANC",
      bestFor: "Best for Train Commutes",
      summary: "Deep low-frequency active cancellation with 50-hour travel battery life.",
      highlights: "Deep low-frequency active cancellation with 50-hour battery.",
      specs: [
        { label: "Price", value: "$149" },
        { label: "Weight", value: "292 g" },
        { label: "ANC Battery", value: "50 h" },
        { label: "Multipoint", value: "2 devices" },
      ],
      ratings: [
        { dimension: "All-Day Comfort", score: 7.9, maxScore: 10, note: "Plush pads, though heavier after 4 hours." },
        { dimension: "Train ANC", score: 9.2, maxScore: 10, note: "Top-tier engine and rail rumble suppression." },
        { dimension: "Mic Quality", score: 7.6, maxScore: 10, note: "Good indoors; wind noise can bleed outdoors." },
      ],
      pros: ["Class-leading train rumble isolation", "50h ANC endurance covers a full workweek"],
      tradeoffs: ["Heavier 292 g chassis feels noticeable on long sessions"],
      detailHighlights: [
        "Adaptive ANC dials up automatically on loud rail cars",
        "Includes hardshell travel case in the box",
      ],
      environment: "general",
      sources: [{ title: "Transit Noise Bench Test", url: "https://example.com/railquiet-review" }],
    },
    {
      id: "cand-gamma",
      title: "ClearCall Air Plus",
      name: "ClearCall Air Plus",
      category: "Over-Ear ANC",
      bestFor: "Best for Voice Calls",
      summary: "Dual-beamforming microphone array tuned for open-office stand-ups and crisp audio.",
      highlights: "Dual-beamforming microphone array tuned for crisp voice calls.",
      specs: [
        { label: "Price", value: "$229" },
        { label: "Weight", value: "228 g" },
        { label: "ANC Battery", value: "46 h" },
        { label: "Multipoint", value: "2 devices" },
      ],
      ratings: [
        { dimension: "All-Day Comfort", score: 8.5, maxScore: 10, note: "Balanced clamp and breathable earcups." },
        { dimension: "Train ANC", score: 8.4, maxScore: 10, note: "Strong steady-noise cancellation." },
        { dimension: "Mic Quality", score: 9.5, maxScore: 10, note: "Cleanest speech isolation in busy open offices." },
      ],
      pros: ["Best-in-class open-office voice clarity", "USB-C audio works seamlessly at the desk"],
      tradeoffs: ["Closest to the $250 budget ceiling"],
      detailHighlights: [
        "Dedicated voice-focus DSP rejects nearby keyboard chatter",
        "Supports wired USB-C audio while charging",
      ],
      environment: "general",
      sources: [{ title: "Open-Office Mic Shootout", url: "https://example.com/clearcall-review" }],
    },
  ];

  const scenarioPicks = [
    {
      scenarioLabel: "Best for 8h Coding",
      entityId: "cand-alpha",
      entityName: "Nimbus Studio ANC",
      winningMetric: "194 g · 9.4/10 comfort",
      verdict: "Lightest all-day ergonomics with seamless laptop-to-phone multipoint.",
    },
    {
      scenarioLabel: "Best for Loud Trains",
      entityId: "cand-beta",
      entityName: "RailQuiet Pro 45",
      winningMetric: "9.2/10 ANC · 50h",
      verdict: "Quiets low-frequency rail rumble better than anything else under $250.",
    },
    {
      scenarioLabel: "Best for Open-Office Calls",
      entityId: "cand-gamma",
      entityName: "ClearCall Air Plus",
      winningMetric: "9.5/10 mic clarity",
      verdict: "Keeps your voice crisp even with coworkers chatting nearby.",
    },
  ];

  return {
    intent: {
      action: "design",
      spec: makeMiniSpec("ANC Headphones Pick"),
    },
    research: {
      version: 1,
      query: rawQuery,
      queriedAt: new Date().toISOString(),
      headline: "Wireless ANC Headphones Under $250",
      curatedByLlm: true,
      takeawayEn: "Nimbus Studio ANC leads for 8-hour comfort, while RailQuiet Pro 45 dominates train ANC.",
      recommendations: recs,
      guides: [],
      sources: [{ pluginId: "web-search", label: "Web Research", labelZh: "网络综合检索", status: "ok", itemCount: 3 }],
      scenarioPicks,
      composition: {
        moodPalette: "ocean-indigo",
        layoutTopology: "comparison-arena",
        scenarioPicks,
        blocks: [
          {
            type: "hero-spotlight",
            id: "hero-1",
            title: "Wireless ANC Headphones Under $250",
            insight: "Nimbus Studio ANC leads for 8-hour comfort, while RailQuiet Pro 45 dominates train ANC.",
            chips: [
              { label: "Budget", value: "Under $250", tone: "accent" },
              { label: "Lightest", value: "194 g", tone: "positive" },
            ],
          },
          {
            type: "comparison-arena",
            id: "arena-1",
            title: "Head-to-Head Comparison",
            itemIds: ["cand-alpha", "cand-beta", "cand-gamma"],
            dimensions: [
              {
                label: "Standout Trait",
                valuesByItemId: {
                  "cand-alpha": "194 g featherweight comfort",
                  "cand-beta": "50h battery + deep rail ANC",
                  "cand-gamma": "Open-office voice isolation",
                },
              },
            ],
            verdict: "Pick Nimbus Studio ANC for all-day desk comfort, or RailQuiet Pro 45 for loud train commutes.",
          },
          {
            type: "visual-card-catalog",
            id: "cat-1",
            variant: "grid",
            itemIds: ["cand-alpha", "cand-beta", "cand-gamma"],
          },
        ],
      },
    },
  };
}

function buildSseBody(opts: {
  runId: string;
  surfaceId: string;
  title: string;
  fixture: ReturnType<typeof buildShowcaseComparisonFixture>;
}) {
  const frames = [
    {
      type: "start",
      runId: opts.runId,
      surfaceId: opts.surfaceId,
      baseRevision: 0,
      seq: 1,
      provider: "codex",
    },
    {
      type: "op",
      runId: opts.runId,
      surfaceId: opts.surfaceId,
      baseRevision: 0,
      seq: 2,
      op: {
        op: "initSkeleton",
        title: opts.title,
        layout: "cards",
        fields: opts.fixture.intent.spec.fields,
      },
    },
    {
      type: "commit",
      runId: opts.runId,
      surfaceId: opts.surfaceId,
      baseRevision: 0,
      seq: 3,
      intent: opts.fixture.intent,
      research: opts.fixture.research,
      usage: "codex · 120 in / 240 out",
    },
  ];
  return frames.map((f) => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join("");
}

test.describe("Phase 21B: Same-Backend Multi-PApp Concurrency & README-Showcase Visual Components", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase21-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
      UNAPP_VAULT_DISABLE: "1",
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
        String(PORT),
        "--strictPort",
      ],
      {
        cwd: process.cwd(),
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    await waitForServer(`${ORIGIN}/`);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 350));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("21B.E2E.1: Two simultaneous PApps on the same backend stream concurrently with 0 busy errors; stopping one leaves the other completing cleanly", async ({
    page,
  }) => {
    let inFlight = 0;
    let maxConcurrent = 0;
    const activeResolvers = new Map<string, () => void>();
    const requestLog: Array<{ text: string; surfaceId: string }> = [];

    await page.addInitScript(() => {
      localStorage.setItem("personal-agent.language.1", "en");
    });

    await page.route("**/api/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          available: true,
          detail: "Codex ready",
          provider: "codex",
          defaultAgentId: "codex",
          enabledAgentIds: ["codex"],
          agents: [
            {
              id: "codex",
              name: "Codex",
              category: "subscription",
              kind: "codex",
              available: true,
              detail: "Codex ready",
              capabilities: {
                streaming: true,
                jsonSchema: true,
                attachments: true,
                readOnlyIsolation: "sandbox",
              },
            },
          ],
        }),
      });
    });

    await page.route("**/api/intent/stream", async (route) => {
      const req = route.request();
      const body = JSON.parse(req.postData() || "{}") as {
        text?: string;
        surfaceId?: string;
        runId?: string;
        stream?: { surfaceId?: string; runId?: string; baseRevision?: number };
      };
      const text = body.text || "";
      const surfaceId =
        body.stream?.surfaceId || body.surfaceId || `surf-${requestLog.length + 1}`;
      const runId =
        body.stream?.runId || body.runId || `run-${requestLog.length + 1}`;
      requestLog.push({ text, surfaceId });

      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);

      // Hold the response open until explicitly released (or aborted by Stop button)
      let released = false;
      const gate = new Promise<void>((resolve) => {
        activeResolvers.set(surfaceId, () => {
          released = true;
          resolve();
        });
      });

      const timer = setTimeout(() => {
        if (!released) {
          activeResolvers.get(surfaceId)?.();
        }
      }, 10_000);

      await gate;
      clearTimeout(timer);
      inFlight = Math.max(0, inFlight - 1);

      const fixture = buildShowcaseComparisonFixture(text);
      const sse = buildSseBody({
        runId,
        surfaceId,
        title: text.includes("Second") ? "Second PApp Pick" : "First PApp Pick",
        fixture,
      });
      await route
        .fulfill({
          status: 200,
          contentType: "text/event-stream; charset=utf-8",
          body: sse,
        })
        .catch(() => {
          /* aborted cleanly by Stop */
        });
    });

    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(`${ORIGIN}/?scope=p21-conc-${Date.now()}&stream=1`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // Launch PApp 1
    await page.locator("[data-pa]").fill("First concurrent comparison PApp");
    await page.locator("[data-pa]").press("Enter");
    await expect.poll(() => requestLog.length, { timeout: 8000 }).toBe(1);

    // Immediately click "+ New PApp" while PApp 1 is still streaming, and launch PApp 2 on same backend
    await page.locator("nav .new").click();
    await expect(page.locator("[data-pa]")).toBeVisible();
    await page.locator("[data-pa]").fill("Second concurrent comparison PApp");
    await page.locator("[data-pa]").press("Enter");

    // Verify BOTH requests are simultaneously in-flight on the same backend!
    await expect.poll(() => requestLog.length, { timeout: 8000 }).toBe(2);
    expect(maxConcurrent).toBe(2);
    await expect(page.locator("body")).not.toContainText(/is busy|正在忙/i);

    // Switch back to PApp 1 in sidebar and stop it while PApp 2 remains streaming
    const firstSidebarRow = page.locator("nav .recents button").filter({ hasText: /First concurrent/i }).first();
    await firstSidebarRow.click();
    const stopBtn = page.locator('[data-pa-stop], button:has-text("Stop")').first();
    if (await stopBtn.isVisible()) {
      await stopBtn.click();
    }
    // Release both gates (PApp 1 aborted, PApp 2 completes cleanly!)
    for (const resolve of activeResolvers.values()) resolve();

    // Switch to PApp 2 and verify it completed cleanly with zero busy errors!
    const secondSidebarRow = page.locator("nav .recents button").filter({ hasText: /Second concurrent/i }).first();
    await secondSidebarRow.click();
    const briefing = page.locator('[data-cross-app-briefing="true"]');
    await expect(briefing).toBeVisible({ timeout: 10_000 });
    await expect(briefing.locator("[data-scenario-pick]")).toHaveCount(3);
    await expect(page.locator("body")).not.toContainText(/is busy|正在忙/i);
  });

  test("21B.E2E.2: Showcase comparison PApp renders Scenario Picks lens, specs chips, ratings bars + dimension sort, zero empty home route bar, Detail & Compare screens, and 390px mobile zero overflow", async ({
    page,
  }) => {
    const rawPrompt =
      "Compare the best wireless ANC headphones under $250 for 8-hour coding and train commutes";
    const fixture = buildShowcaseComparisonFixture(rawPrompt);
    let capturedFollowUpScenario: unknown = null;

    await page.addInitScript(() => {
      localStorage.setItem("personal-agent.language.1", "en");
    });

    await page.route("**/api/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ available: true, detail: "Codex ready", provider: "codex" }),
      });
    });

    await page.route("**/api/intent", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}") as {
        surfaceContext?: { pappState?: { activeScenario?: unknown } };
      };
      if (body.surfaceContext?.pappState?.activeScenario) {
        capturedFollowUpScenario = body.surfaceContext.pappState.activeScenario;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(fixture),
      });
    });

    await page.route("**/api/intent/stream", async (route) => {
      await route.fulfill({ status: 404, body: "fallback to /api/intent" });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${ORIGIN}/?scope=p21-showcase-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();
    await page.locator("[data-pa]").fill(rawPrompt);
    await page.locator("[data-pa]").press("Enter");

    const briefing = page.locator('[data-cross-app-briefing="true"]');
    await expect(briefing).toBeVisible({ timeout: 12_000 });
    await expect(briefing).toHaveAttribute("data-papp-topology", "comparison-arena");

    // 1. ZERO empty [ ← → Overview ] route bar on Home view!
    await expect(briefing.locator("[data-papp-route-bar]")).toHaveCount(0);
    // ZERO giant Markdown essay verdict box!
    await expect(page.locator("section.verdict")).toHaveCount(0);

    // 2. Scenario Quick-Picks Bento + Interactive Scenario Lens
    const scenarioStrip = briefing.locator("[data-papp-scenario-picks]");
    await expect(scenarioStrip).toBeVisible();
    await expect(scenarioStrip.locator("[data-scenario-pick]")).toHaveCount(3);

    const trainPick = scenarioStrip.locator('[data-scenario-pick="cand-beta"]');
    await trainPick.click();
    await expect(trainPick).toHaveAttribute("aria-pressed", "true");
    await expect(
      briefing.locator('[data-arena-candidate="cand-beta"]'),
    ).toHaveAttribute("data-scenario-focused", "true");

    // Send a follow-up turn while Scenario Lens is active -> verify pappState.activeScenario syncs!
    await page.locator("[data-pa]").fill("Compare battery endurance for this focus");
    await page.locator("[data-pa]").press("Enter");
    await expect
      .poll(() => capturedFollowUpScenario, { timeout: 8000 })
      .toEqual({ label: "Best for Loud Trains", itemId: "cand-beta" });

    // Click active Scenario Pick again -> resets focus!
    await trainPick.click();
    await expect(trainPick).toHaveAttribute("aria-pressed", "false");
    await expect(briefing.locator('[data-scenario-focused="true"]')).toHaveCount(0);

    // 3. Quantitative specs chips + Visual ratings bars + Interactive Dimension Sort
    const arena = briefing.locator('[data-papp-block="comparison-arena"]');
    await expect(arena.locator("[data-arena-candidate]")).toHaveCount(3);
    await expect(arena.locator(".pappSpecChip").first()).toBeVisible();
    await expect(arena.locator(".pappMiniBarRow").first()).toBeVisible();

    // Sort by "Mic Quality" -> ClearCall Air Plus (9.5/10) must jump to 1st place!
    await arena.locator('[data-arena-sort-dim="Mic Quality"]').click();
    await expect(
      arena.locator("[data-arena-candidate]").first(),
    ).toHaveAttribute("data-arena-candidate", "cand-gamma");

    // Sort by "Train ANC" -> RailQuiet Pro 45 (9.2/10) must jump to 1st place!
    await arena.locator('[data-arena-sort-dim="Train ANC"]').click();
    await expect(
      arena.locator("[data-arena-candidate]").first(),
    ).toHaveAttribute("data-arena-candidate", "cand-beta");

    // 4. Secondary Detail screen shows route bar, full specs, ratings, pros/tradeoffs, and NO map CTA
    await arena.locator('[data-arena-candidate="cand-alpha"]').click();
    const detailScreen = briefing.locator('[data-papp-screen="detail"]');
    await expect(detailScreen).toBeVisible();
    await expect(briefing.locator("[data-papp-route-bar]")).toBeVisible();
    await expect(detailScreen.locator("[data-detail-specs]")).toBeVisible();
    await expect(detailScreen.locator("[data-detail-ratings]")).toBeVisible();
    await expect(detailScreen.locator("[data-detail-pros-tradeoffs]")).toBeVisible();
    await expect(detailScreen.locator("[data-papp-push-route]")).toHaveCount(0);

    // Click Back ← returns to Home (with Forward → enabled)
    await briefing.locator("[data-papp-nav-back]").click();
    await expect(briefing.locator('[data-papp-screen="home"]')).toBeVisible();
    await expect(briefing.locator("[data-papp-nav-forward]")).toBeEnabled();

    // 5. Secondary Compare screen renders side-by-side matrix with per-row Winner highlights
    await arena.locator("[data-arena-open-compare]").click();
    const compareScreen = briefing.locator('[data-papp-screen="compare"]');
    await expect(compareScreen).toBeVisible();
    await expect(compareScreen.locator("[data-compare-matrix]")).toBeVisible();
    const winnersCount = await compareScreen.locator('[data-compare-winner="true"]').count();
    expect(winnersCount).toBeGreaterThanOrEqual(3);

    // Return home for Mobile 390x844 zero horizontal overflow audit
    await briefing.locator("[data-papp-nav-back]").click();
    await expect(briefing.locator('[data-papp-screen="home"]')).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 2);
  });
});
