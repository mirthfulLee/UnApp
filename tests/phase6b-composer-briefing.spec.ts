import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_PORT = Number(process.env.UNAPP_PHASE6B_PORT?.trim() || "4312");
const TEST_ORIGIN = `http://127.0.0.1:${TEST_PORT}`;

// 1x1 transparent PNG so offline Leaflet map tile requests succeed silently
const TRANSPARENT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const FORBIDDEN_PATTERNS = [
  /\bLocal\s*Demo\b/i,
  /\bOffline\s*Demo\b/i,
  /\bDemo\s*Stream\b/i,
  /\bdemo-stream\b/i,
  /本地演示/,
  /离线演示/,
  /\bWorkspace\b/i,
  /工作区/,
  /read-only isolation/i,
  /read-only stream/i,
  /\bACP\b/,
  /\bapp-server\b/i,
  /\bNative\s*CLI\b/i,
  /\bclaude-cli\b/i,
  /\bHTTP\s*SSE\b/i,
  /\bOp\s*Patch\b/i,
  /\bSQLite\b/i,
  /\bMCP\b/,
  /\bOAuth\b/,
  /\bPKCE\b/,
  /\bVault\b/,
];

const TWELVE_AGENTS = [
  { id: "codex", name: "Codex", vendor: "OpenAI", kind: "codex" },
  { id: "antigravity", name: "Google Antigravity", vendor: "Google", kind: "acp" },
  { id: "claude", name: "Claude Code", vendor: "Anthropic", kind: "claude" },
  { id: "cursor", name: "Cursor", vendor: "Cursor", kind: "acp" },
  { id: "grok", name: "Grok Build", vendor: "xAI", kind: "acp" },
  { id: "muse", name: "Muse Code", vendor: "Muse", kind: "acp" },
  { id: "opencode", name: "OpenCode", vendor: "OpenCode", kind: "acp" },
  { id: "minimax", name: "MiniMax Code", vendor: "MiniMax", kind: "acp" },
  { id: "mimo", name: "MiMo Code", vendor: "Xiaomi", kind: "acp" },
  { id: "amp", name: "Amp", vendor: "Sourcegraph", kind: "acp" },
  { id: "qwen", name: "Qwen Code", vendor: "Alibaba", kind: "acp" },
  { id: "gemini", name: "Gemini CLI", vendor: "Google", kind: "acp" },
].map((a) => ({
  ...a,
  category: "subscription",
  available: true,
  detectedTransport: "acp",
  transports: ["acp"],
  capabilities: {
    streaming: true,
    jsonSchema: true,
    attachments: true,
    readOnlyIsolation: "protocol",
  },
  detail: `${a.name} ready`,
}));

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
  throw new Error(`Timed out waiting for isolated preview server at ${url}`);
}

async function assertStrictlyInsideViewport(
  page: Page,
  selector: string,
  label: string,
) {
  const box = await page.locator(selector).boundingBox();
  expect(box, `${label}: expected visible bounding box for ${selector}`).not.toBeNull();
  const vp = page.viewportSize()!;
  const rect = box!;
  expect(rect.y, `${label}: rect.top (${rect.y}) must be >= 8`).toBeGreaterThanOrEqual(8);
  expect(
    rect.y + rect.height,
    `${label}: rect.bottom (${rect.y + rect.height}) must be <= ${vp.height - 8}`,
  ).toBeLessThanOrEqual(vp.height - 8 + 0.5);
  expect(rect.x, `${label}: rect.left (${rect.x}) must be >= 8`).toBeGreaterThanOrEqual(8);
  expect(
    rect.x + rect.width,
    `${label}: rect.right (${rect.x + rect.width}) must be <= ${vp.width - 8}`,
  ).toBeLessThanOrEqual(vp.width - 8 + 0.5);
  return rect;
}

test.describe("Composer Viewport-Safe Popovers, Compact 12-Assistant Dropdown & Cross-App Briefing E2E", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase6b-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(TEST_PORT),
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

  test("Welcome screen (1280x640 & 390x844), bottom-docked surface & split view: viewport-clamped popovers and 12-assistant scrollable dropdown", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== TEST_ORIGIN) return route.abort();
      if (u.pathname === "/api/status") {
        return route.fulfill({
          json: {
            activeAgentId: "codex",
            defaultAgentId: "codex",
            enabledAgentIds: TWELVE_AGENTS.map((a) => a.id),
            codex: { available: true, detail: "Ready" },
            agents: TWELVE_AGENTS,
          },
        });
      }
      if (u.pathname === "/api/agents/models") {
        const agentId = u.searchParams.get("agentId") ?? "codex";
        if (agentId === "qwen") {
          return route.fulfill({
            json: {
              agentId: "qwen",
              defaultModelId: "qwen3-coder-plus",
              supportsEffort: true,
              defaultEffort: "medium",
              source: "cache",
              models: [
                {
                  id: "qwen3-coder-plus",
                  label: "Qwen3 Coder Plus",
                  isDefault: true,
                  efforts: ["low", "medium", "high", "xhigh", "max"],
                  defaultEffort: "medium",
                },
                {
                  id: "qwen3-max",
                  label: "Qwen3 Max",
                  efforts: ["low", "medium", "high"],
                  defaultEffort: "high",
                },
              ],
            },
          });
        }
        return route.fulfill({
          json: {
            agentId,
            defaultModelId: `${agentId}-pro`,
            supportsEffort: true,
            defaultEffort: "medium",
            source: "cache",
            models: [
              {
                id: `${agentId}-pro`,
                label: `${agentId.toUpperCase()} Pro`,
                isDefault: true,
                efforts: ["low", "medium", "high", "xhigh", "max"],
                defaultEffort: "medium",
              },
              {
                id: `${agentId}-fast`,
                label: `${agentId.toUpperCase()} Fast`,
                efforts: ["low", "medium", "high"],
                defaultEffort: "low",
              },
              {
                id: `${agentId}-ultra`,
                label: `${agentId.toUpperCase()} Ultra`,
                efforts: ["low", "medium", "high", "xhigh", "max"],
                defaultEffort: "high",
              },
            ],
          },
        });
      }
      if (u.pathname === "/api/intent") {
        const body = req.postDataJSON() as { text: string };
        return route.fulfill({
          json: {
            intent: {
              action: "createList",
              title: body.text.includes("Second") ? "Second Plan" : "First Plan",
              items: ["Item A", "Item B"],
            },
          },
        });
      }
      return route.continue();
    });

    // 1. Short laptop viewport 1280x640 on centered initial welcome screen
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.goto(`${TEST_ORIGIN}/?scope=phase6b-picker-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    const trigger = page.locator("[data-agent-model-trigger]");
    const popover = page.locator("[data-agent-model-popover]");
    await trigger.click();
    await expect(popover).toBeVisible();
    await assertStrictlyInsideViewport(page, "[data-agent-model-popover]", "1280x640 welcome closed dropdown");

    // Compact single-row Assistant dropdown (closed height <= 40px)
    const dropdownTrigger = popover.locator("[data-agent-dropdown-trigger]");
    await expect(dropdownTrigger).toBeVisible();
    const ddBox = await dropdownTrigger.boundingBox();
    expect(ddBox!.height).toBeLessThanOrEqual(40);
    await expect(popover.locator("[data-agent-dropdown-list]")).toHaveCount(0);

    // 6-option Thinking Effort grid (Default + 5 efforts) uses balanced 3-col layout
    await expect(popover.locator("[data-agent-effort-section] .ampEffortSeg")).toHaveAttribute(
      "data-effort-count",
      "6",
    );

    // Expand 12-assistant dropdown -> scrollable & popover STILL strictly inside viewport
    await dropdownTrigger.click();
    const ddList = popover.locator("[data-agent-dropdown-list]");
    await expect(ddList).toBeVisible();
    await expect(ddList.locator("[data-agent-option]")).toHaveCount(12);
    const isScrollable = await ddList.evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(isScrollable).toBe(true);
    await assertStrictlyInsideViewport(page, "[data-agent-model-popover]", "1280x640 welcome expanded 12-agent dropdown");

    // Keyboard navigation: ArrowDown + Escape closes ONLY inner dropdown, keeping popover open
    await dropdownTrigger.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(ddList).toHaveCount(0);
    await expect(popover).toBeVisible();

    // Reopen dropdown, scroll to 11th assistant (Qwen Code) and select -> updates agent & models
    await dropdownTrigger.click();
    const qwenOption = ddList.locator('[data-agent-option="qwen"]');
    await qwenOption.scrollIntoViewIfNeeded();
    await qwenOption.click();
    await expect(ddList).toHaveCount(0);
    await expect(popover).toBeVisible();
    await expect(trigger).toHaveAttribute("data-selected-agent", "qwen");
    await expect(popover.locator('[data-window-model-option="qwen3-coder-plus"]')).toBeVisible();
    await assertStrictlyInsideViewport(page, "[data-agent-model-popover]", "1280x640 welcome after selecting qwen");

    // Second Escape closes the outer popover cleanly
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();

    // Sibling folder popover also stays strictly inside viewport on welcome screen
    await page.locator("[data-composer-folder-trigger]").click();
    await expect(page.locator("[data-composer-folder-menu]")).toBeVisible();
    await assertStrictlyInsideViewport(page, "[data-composer-folder-menu]", "1280x640 welcome folder menu");
    await page.keyboard.press("Escape");

    // 2. Mobile 390x844 initial welcome screen: clamped within [8, viewport - 8] & zero overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await trigger.click();
    await expect(popover).toBeVisible();
    await assertStrictlyInsideViewport(page, "[data-agent-model-popover]", "390x844 mobile welcome closed");
    await popover.locator("[data-agent-dropdown-trigger]").click();
    await expect(popover.locator("[data-agent-dropdown-list]")).toBeVisible();
    await assertStrictlyInsideViewport(page, "[data-agent-model-popover]", "390x844 mobile welcome expanded");
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(mobileOverflow).toBe(false);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();

    // 3. Bottom-docked surface Composer on 1280x640 -> opens UPWARD cleanly within [8, viewport - 8]
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.locator("[data-pa]").fill("First plan");
    await page.locator(".composer .send").click();
    await page.getByRole("button", { name: "Apply changes", exact: true }).click();
    await expect(page.locator(".checklist h1")).toHaveText("First Plan");

    await trigger.click();
    await expect(popover).toBeVisible();
    await expect(popover).toHaveAttribute("data-placement", "top");
    await assertStrictlyInsideViewport(page, "[data-agent-model-popover]", "1280x640 bottom-docked closed");
    await popover.locator("[data-agent-dropdown-trigger]").click();
    await assertStrictlyInsideViewport(page, "[data-agent-model-popover]", "1280x640 bottom-docked expanded");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    // 4. Split View pane Composer -> stays strictly within [8, viewport - 8]
    await page.locator("[data-new-view]").click();
    await page.locator("[data-pa]").fill("Second plan");
    await page.locator(".composer .send").click();
    await page.getByRole("button", { name: "Apply changes", exact: true }).click();
    await expect(page.locator(".checklist h1")).toHaveText("Second Plan");

    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-split]").click();
    await page.locator("[data-surface-menu] button", { hasText: "First Plan" }).click();
    await expect(page.locator("[data-split-view]")).toBeVisible();

    await trigger.click();
    await expect(popover).toBeVisible();
    await assertStrictlyInsideViewport(page, "[data-agent-model-popover]", "1280x640 split-view composer");
    await page.keyboard.press("Escape");

    expect(errors).toEqual([]);
  });

  test("Cross-App Unified Briefing Surface: renders weather, fused recommendations, map, 0-token guide reader & route drill-down with zero console errors, zero jargon & 390px zero-overflow", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const sampleResearch = {
      version: 1,
      query: "Plan tomorrow afternoon near West Lake",
      queriedAt: "2026-12-26T09:00:00.000Z",
      targetDateLabelEn: "Tomorrow",
      targetDateLabelZh: "明天",
      anchor: {
        label: "West Lake",
        displayName: "West Lake Scenic Area, Hangzhou",
        lat: 30.259,
        lng: 120.148,
        city: "Hangzhou",
        geocoder: "nominatim",
      },
      weather: {
        city: "Hangzhou",
        unit: "C",
        current: { temperature: 16, condition: "Clear" },
        today: {
          date: "2026-12-26",
          tempMin: 9,
          tempMax: 17,
          condition: "Partly Cloudy",
          conditionEn: "Partly Cloudy",
          conditionZh: "多云",
          precipitationProb: 10,
          windSpeedMax: 12,
        },
        tomorrow: {
          date: "2026-12-27",
          weekdayEn: "Sun",
          weekdayZh: "周日",
          tempMin: 10,
          tempMax: 18,
          condition: "Sunny",
          conditionEn: "Sunny & Mild",
          conditionZh: "晴朗温和",
          precipitationProb: 5,
          windSpeedMax: 11,
          comfortHintEn: "Ideal sunny afternoon for lakeside walking and tea.",
          comfortHintZh: "阳光温和，非常适合湖畔漫步与品茶。",
        },
        daily: [
          {
            date: "2026-12-26",
            tempMin: 9,
            tempMax: 17,
            condition: "Partly Cloudy",
          },
          {
            date: "2026-12-27",
            weekdayEn: "Sun",
            weekdayZh: "周日",
            tempMin: 10,
            tempMax: 18,
            condition: "Sunny",
            conditionEn: "Sunny & Mild",
            conditionZh: "晴朗温和",
            precipitationProb: 5,
            windSpeedMax: 11,
            comfortHintEn: "Ideal sunny afternoon for lakeside walking and tea.",
            comfortHintZh: "阳光温和，非常适合湖畔漫步与品茶。",
          },
        ],
      },
      takeawayEn:
        "Tomorrow stays sunny (10–18°C, 5% rain). Start with a lakeside stroll along Su Causeway, stop for Longjing tea at Maojiabu, and finish near China National Tea Museum.",
      takeawayZh:
        "明天晴朗温和（10–18°C，降水概率 5%），适合先漫步苏堤，再去茅家埠喝茶，最后顺路逛中国茶叶博物馆。",
      recommendations: [
        {
          id: "rec-1",
          name: "Su Causeway",
          category: "Lakeside Walk",
          highlights: "Quiet shaded willow trail with classic stone bridges and open water views.",
          lat: 30.242,
          lng: 120.136,
          distanceKm: 2.1,
          proximityLabelEn: "2.1 km southwest",
          proximityLabelZh: "西南 2.1 km",
          weatherFitEn: "Great in sunny weather",
          weatherFitZh: "晴天极佳",
          indoorOutdoor: "outdoor",
          sourceTitle: "West Lake Slow Walk Guide",
          sourceUrl: "https://example.com/guides/west-lake-walk",
        },
        {
          id: "rec-2",
          name: "Maojiabu Tea Terrace",
          category: "Tea & Rest",
          highlights: "Calm wetlands and hillside tea gardens away from main tour crowds.",
          lat: 30.236,
          lng: 120.125,
          distanceKm: 3.4,
          proximityLabelEn: "3.4 km southwest",
          proximityLabelZh: "西南 3.4 km",
          weatherFitEn: "Indoor & courtyard seating",
          weatherFitZh: "室内外皆宜",
          indoorOutdoor: "mixed",
          sourceTitle: "Hidden Tea Houses Around Hangzhou",
          sourceUrl: "https://example.com/guides/maojiabu-tea",
        },
        {
          id: "rec-3",
          name: "China National Tea Museum",
          category: "Museum",
          highlights: "Garden pavilions and exhibitions detailing tea culture and leaf craftsmanship.",
          lat: 30.233,
          lng: 120.119,
          distanceKm: 4.0,
          proximityLabelEn: "4.0 km southwest",
          proximityLabelZh: "西南 4.0 km",
          weatherFitEn: "All-weather indoor",
          weatherFitZh: "全天候室内",
          indoorOutdoor: "indoor",
        },
      ],
      guides: [
        {
          title: "West Lake Slow Walk Guide",
          url: "https://example.com/guides/west-lake-walk",
          snippet: "Peaceful lakeside route linking Su Causeway and Maojiabu.",
          source: "Travel Notes",
        },
        {
          title: "Hidden Tea Houses Around Hangzhou",
          url: "https://example.com/guides/maojiabu-tea",
          snippet: "Quiet afternoon tea terraces overlooking reed marshes.",
          source: "Local Guide",
        },
      ],
      sources: [
        { pluginId: "weather", label: "Weather", labelZh: "天气", status: "ok", itemCount: 2 },
        { pluginId: "web-search", label: "Web Guides", labelZh: "网页攻略", status: "ok", itemCount: 2 },
        { pluginId: "amap", label: "Maps & Places", labelZh: "地图地点", status: "ok", itemCount: 3 },
      ],
    };

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.hostname.includes("openstreetmap")) {
        return route.fulfill({
          status: 200,
          contentType: "image/png",
          body: TRANSPARENT_PNG,
        });
      }
      if (u.origin !== TEST_ORIGIN) return route.abort();

      if (u.pathname === "/api/intent") {
        return route.fulfill({
          json: {
            intent: {
              action: "design",
              spec: {
                title: "West Lake Tomorrow Plan",
                layout: "cards",
                fields: [
                  { id: "name", label: "Place", type: "text", required: true, options: [] },
                  {
                    id: "category",
                    label: "Category",
                    type: "choice",
                    required: true,
                    options: ["Lakeside Walk", "Tea & Rest", "Museum"],
                  },
                  { id: "distance", label: "Location", type: "text", required: false, options: [] },
                  { id: "notes", label: "Highlights", type: "text", required: false, options: [] },
                ],
                month: null,
                filters: ["category"],
                metrics: [
                  {
                    id: "count",
                    label: "Places",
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
            research: sampleResearch,
          },
        });
      }

      if (u.pathname === "/api/plugins/invoke") {
        const payload = req.postDataJSON() as { method?: string; args?: { mode?: string } };
        if (payload.method === "read_article") {
          return route.fulfill({
            json: {
              ok: true,
              data: {
                title: "West Lake Slow Walk Guide",
                url: "https://example.com/guides/west-lake-walk",
                paragraphs: [
                  "Enter from the north bridge of Su Causeway for morning light over the lake.",
                  "Walk south toward Maojiabu to enjoy quiet tea courtyards away from tour buses.",
                ],
              },
            },
          });
        }
        if (payload.method === "plan_route") {
          return route.fulfill({
            json: {
              ok: true,
              data: {
                mode: payload.args?.mode || "driving",
                distanceMeters: 2400,
                durationSeconds: 480,
                geometry: [
                  [30.259, 120.148],
                  [30.251, 120.142],
                  [30.242, 120.136],
                ],
              },
            },
          });
        }
      }
      return route.continue();
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${TEST_ORIGIN}/?scope=phase6b-briefing-${Date.now()}`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    await page.locator("[data-pa]").fill("Plan tomorrow afternoon near West Lake");
    await page.locator(".composer .send").click();

    // Unified CrossAppBriefing renders weather, 3 recommendation cards & provenance (clean multi-page home!)
    const briefing = page.locator('[data-cross-app-briefing="true"]');
    await expect(briefing).toBeVisible();
    await expect(briefing.locator("[data-cross-app-weather]")).toContainText("10°–18°C");
    await expect(briefing.locator("[data-cross-app-weather]")).toContainText("Sunny & Mild");
    await expect(briefing.locator("[data-cross-app-recommendations] [data-rec-id]")).toHaveCount(3);
    await expect(briefing.locator("[data-cross-app-provenance]")).toContainText("Weather");

    // Direct card click -> Detail Screen -> 0-token Guide Reader screen routing + Back
    await briefing.locator('[data-rec-id="rec-1"]').click();
    await expect(briefing.locator('[data-papp-screen="detail"]')).toBeVisible();
    await briefing.locator("[data-papp-push-reader]").first().click();
    const reader = briefing.locator("[data-cross-app-reader]");
    await expect(reader).toBeVisible();
    await expect(reader).toContainText("Enter from the north bridge of Su Causeway");
    await briefing.locator("[data-papp-nav-back]").click();
    await expect(briefing.locator('[data-papp-screen="detail"]')).toBeVisible();

    // 0-token Route planning screen routing from Detail (full-stage Leaflet map + travel modes + route summary)
    await briefing.locator('[data-papp-push-route="rec-1"]').click();
    await expect(briefing.locator('[data-papp-screen="route"]')).toBeVisible();
    await expect(briefing.locator("[data-cross-app-map]")).toBeVisible();
    await expect(briefing.locator(".cabRouteBar")).toContainText("West Lake → Su Causeway");
    await expect(briefing.locator(".cabRouteBar")).toContainText(/2\.4\s*km/);

    // Zero forbidden engineering jargon in rendered UI
    const visibleText = await page.locator("body").innerText();
    for (const re of FORBIDDEN_PATTERNS) {
      expect(visibleText, `Forbidden jargon ${re} leaked in CrossAppBriefing UI`).not.toMatch(re);
    }

    // 390px mobile zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(mobileOverflow).toBe(false);

    expect(errors).toEqual([]);
  });
});
