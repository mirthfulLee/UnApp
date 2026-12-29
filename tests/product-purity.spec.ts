import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PROD_PURITY_PORT = Number(
  process.env.UNAPP_PROD_PURITY_PORT?.trim() || "4311",
);
const PROD_PURITY_ORIGIN = `http://127.0.0.1:${PROD_PURITY_PORT}`;

const FORBIDDEN_PATTERNS = [
  // Test-demo artifacts
  /\bLocal\s*Demo\b/i,
  /\bOffline\s*Demo\b/i,
  /\bDemo\s*Stream\b/i,
  /\bdemo-stream\b/i,
  /本地演示/,
  /离线演示/,
  // Technical implementation jargon (R2 + R9 + R11)
  /\bWorkspace\b/i,
  /工作区/,
  /read-only isolation/i,
  /read-only stream/i,
  /\bACP\b/,
  /\bapp-server\b/i,
  /\bApp\s*Server\b/,
  /\bNative\s*CLI\b/i,
  /\bclaude-cli\b/i,
  /\bHTTP\s*SSE\b/i,
  /\bOp\s*Patch\b/i,
  /Archetype\s*\+\s*Delta/i,
  /\bSQLite\b/i,
  /\bnode:sqlite\b/i,
  /\/api\/intent\/stream/i,
  /\bMCP\b/,
  /\bOAuth\b/,
  /\bPKCE\b/,
  /\bAES-256-GCM\b/i,
  /\bVault\b/,
  /\bSSRF\b/,
  /\bEXAMINE\s+INBOX\b/i,
  /\bJXA\b/,
  /\b0600\b/,
  // Retired PApp / 轻应用 terminology (R76)
  /\bPApps?\b/,
  /轻应用/,
];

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
  throw new Error(`Timed out waiting for isolated product server at ${url}`);
}

test.describe("Phase 3B Product Purity, Three-Tier Headerless Shell (R5-R12), 3-Second PA Isolation, and Triplet Model/Effort Picker", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-prod-purity-pw-"));
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PROD_PURITY_PORT),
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
        String(PROD_PURITY_PORT),
        "--strictPort",
      ],
      {
        cwd: process.cwd(),
        env: childEnv,
        stdio: "ignore",
      },
    );
    await waitForServer(PROD_PURITY_ORIGIN);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test("R5+R6+R8+R9+R11+R12: Three-tier headerless shell, single bottom-left Settings, cartoon PA avatars, zero jargon/Workspace across EN & ZH and 390px mobile zero-overflow", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== PROD_PURITY_ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        return route.fulfill({
          json: {
            intent: {
              action: "createList",
              title: "Travel List",
              items: ["PA1-SecretPassport", "BoardingPass"],
            },
          },
        });
      }
      return route.continue();
    });

    await page.goto(PROD_PURITY_ORIGIN + "/");
    await expect(page.locator("[data-pa]")).toBeVisible();

    // 1. Header completely removed, no duplicate settings/language/saved-locally in main canvas
    await expect(page.locator('meta[name="unapp-test-demo"]')).toHaveCount(0);
    await expect(page.locator("main > header")).toHaveCount(0);
    await expect(page.locator("[data-header-settings-btn]")).toHaveCount(0);
    await expect(page.locator("header .language")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(/Saved locally|已保存到本机/);

    // 2. Layer 1: Outer PA Rail with cartoon avatar <img>, + button, and single bottom-left Settings button
    const paRail = page.locator("[data-pa-rail]");
    await expect(paRail).toBeVisible();
    const avatarImg = paRail.locator("img.paRailAvatar").first();
    await expect(avatarImg).toBeVisible();
    await expect
      .poll(() =>
        avatarImg.evaluate(
          (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
        ),
      )
      .toBe(true);
    await expect(paRail.locator("[data-pa-rail-add]")).toBeVisible();
    await expect(page.locator("[data-settings-trigger]")).toHaveCount(1);
    await expect(paRail.locator("[data-settings-trigger]")).toBeVisible();

    // 3. Layer 2: Inner PA Sidebar shows current PA name, + New, and single unified list (zero Pinned/Recent split headers, zero Workspace)
    const sidebar = page.locator("[data-pa-sidebar]");
    await expect(sidebar).toBeVisible();
    await expect(sidebar.locator("[data-pa-edit-trigger]")).toContainText("Personal");
    await expect(sidebar.locator("[data-new-view]")).toHaveText("New");
    await expect(sidebar).not.toContainText(/\bPinned\b|\bRecent\b/);
    await expect(sidebar.locator("[data-sidebar-empty]")).toHaveText("No tasks yet");
    await expect(sidebar).not.toContainText(/Workspace|Personal Agent/);

    // Collapse & expand sidebar via floating frameless icon button
    await sidebar.locator("[data-sidebar-collapse]").click();
    await expect(sidebar).toBeHidden();
    const expandBtn = page.locator("[data-sidebar-expand]");
    await expect(expandBtn).toBeVisible();
    await expandBtn.click();
    await expect(sidebar).toBeVisible();

    const assertClean = async (scopeLabel: string) => {
      const bodyText = await page.locator("body").innerText();
      for (const re of FORBIDDEN_PATTERNS) {
        expect(
          bodyText,
          `Forbidden jargon/demo text ${re} found in ${scopeLabel}`,
        ).not.toMatch(re);
      }
    };

    // 4. Clean EN main screen & blank home Explore examples chip
    await assertClean("EN main screen");
    await expect(page.locator("[data-showcase-trigger]")).toBeVisible();

    // 5. Open Settings from bottom-left PA Rail button -> check all 4 tabs in EN
    await paRail.locator("[data-settings-trigger]").click();
    const settingsPanel = page.locator("[data-settings-panel]");
    await expect(settingsPanel).toBeVisible();
    await expect(settingsPanel).toHaveAttribute("data-settings-tab", "general");
    // Advanced storage controls hidden inside collapsed details by default
    await expect(
      settingsPanel.locator("[data-settings-advanced]"),
    ).not.toHaveAttribute("open", "");
    await assertClean("EN Settings -> general tab");

    for (const tab of ["agents", "connections", "personalization"] as const) {
      await settingsPanel.locator(`[data-settings-tab-btn="${tab}"]`).click();
      await expect(settingsPanel).toHaveAttribute("data-settings-tab", tab);
      await assertClean(`EN Settings -> ${tab} tab`);
    }

    // Personalization tab: shows current assistant profile + remembered habits (add & forget)
    await expect(
      settingsPanel.locator("[data-personalization-profile]"),
    ).toContainText("Personal");
    await settingsPanel
      .locator("[data-personalization-habit-input]")
      .fill("Keep notes concise");
    await settingsPanel.locator(".rtHabitForm button[type=submit]").click();
    await expect(settingsPanel.locator(".rtHabitChip")).toContainText(
      "Keep notes concise",
    );
    await settingsPanel.locator(".rtHabitForget").first().click();
    await expect(settingsPanel.locator(".rtHabitChip")).toHaveCount(0);
    await expect(
      settingsPanel.locator("[data-personalization-advanced]"),
    ).not.toHaveAttribute("open", "");

    // 6. Hot-switch to Simplified Chinese & verify sidebar + all 4 Settings tabs are clean
    await settingsPanel.locator('[data-settings-tab-btn="general"]').click();
    await settingsPanel.locator('[data-runtime-lang="zh"]').click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    for (const tab of [
      "general",
      "agents",
      "connections",
      "personalization",
    ] as const) {
      await settingsPanel.locator(`[data-settings-tab-btn="${tab}"]`).click();
      await expect(settingsPanel).toHaveAttribute("data-settings-tab", tab);
      await assertClean(`ZH Settings -> ${tab} tab`);
    }

    // 7. Mobile 390px viewport check: zero horizontal overflow on Settings & main screen & drawer
    await page.setViewportSize({ width: 390, height: 844 });
    for (const tab of [
      "general",
      "agents",
      "connections",
      "personalization",
    ] as const) {
      await settingsPanel.locator(`[data-settings-tab-btn="${tab}"]`).click();
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth + 1,
      );
      expect(overflow, `Mobile overflow on Settings tab ${tab}`).toBe(false);
    }
    await page.keyboard.press("Escape");
    const mainMobileOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(mainMobileOverflow).toBe(false);

    // Open mobile drawer -> verify horizontal PA avatar strip + Settings inside drawer
    await page.locator("[data-sidebar-expand]").click();
    await expect(page.locator("[data-pa-rail-mobile]")).toBeVisible();
    await expect(page.locator("[data-settings-trigger-mobile]")).toBeVisible();
    await page.keyboard.press("Escape");

    // Back to desktop -> verify ZH sidebar verb-first labels (+ 新建, single list with 暂无记录, zero 常用/最近 headers, zero 轻应用/PApp)
    await page.setViewportSize({ width: 1440, height: 920 });
    await expect(sidebar).not.toContainText(/常用|最近/);
    await expect(sidebar.locator("[data-new-view]")).toHaveText("新建");
    await expect(sidebar.locator("[data-sidebar-empty]")).toHaveText("暂无记录");
    await expect(sidebar).not.toContainText(/PApp|轻应用/);
    await assertClean("ZH main screen");

    // Open Explore examples (ShowcasePanel) in ZH -> verify clean
    await page.locator("[data-showcase-trigger]").click();
    await expect(page.locator("[data-showcase-panel]")).toBeVisible();
    await assertClean("ZH ShowcasePanel");
    await page.keyboard.press("Escape");

    // Verify /api/status excludes demo-stream
    const statusJson = await page.evaluate(async () => {
      for (let attempt = 0; attempt < 8; attempt++) {
        const r = await fetch("/api/status", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Personal-Agent": "1",
          },
          body: "{}",
        });
        const body = await r.json();
        if (body && Array.isArray(body.agents)) return body;
        await new Promise((res) => setTimeout(res, 250));
      }
      throw new Error("Failed to obtain /api/status with agents[]");
    });
    expect(statusJson.agents.length).toBe(18);
    expect(
      statusJson.agents.some(
        (a: { id: string; category: string }) =>
          a.id === "demo-stream" || a.category === "demo",
      ),
    ).toBe(false);

    expect(errors).toEqual([]);
  });

  test("R10: 3-second one-step PA creation with cartoon avatars & presets and strict cross-PA space isolation", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== PROD_PURITY_ORIGIN) return route.abort();
      if (u.pathname === "/api/intent") {
        return route.fulfill({
          json: {
            intent: {
              action: "createList",
              title: "Travel List",
              items: ["PA1-SecretPassport", "BoardingPass"],
            },
          },
        });
      }
      return route.continue();
    });

    await page.goto(`${PROD_PURITY_ORIGIN}/?scope=purity-r10-${Date.now()}&stream=off`);
    await page
      .locator("[data-pa]")
      .fill("Create a travel list: PA1-SecretPassport, BoardingPass");
    await page.locator(".composer .send").click();
    await page.getByRole("button", { name: "Apply changes", exact: true }).click();
    await expect(page.locator(".checklist")).toContainText("PA1-SecretPassport");

    // 2. Click + on Outer PA Rail -> 3-second modal with 5 presets & 8 cartoon avatars
    await page.locator("[data-pa-rail] [data-pa-rail-add]").click();
    const paModal = page.locator('[data-pa-modal="create"]');
    await expect(paModal).toBeVisible();
    await expect(paModal.locator("[data-pa-preset]")).toHaveCount(5);
    await expect(paModal.locator("[data-pa-avatar-option]")).toHaveCount(8);

    // Click Travel Planner preset -> fills avatar, name, role automatically
    await paModal.locator('[data-pa-preset="travel"]').click();
    await expect(paModal.locator("[data-pa-name-input]")).toHaveValue(
      "Travel Planner",
    );
    await paModal.locator("[data-pa-submit]").click();

    // 3. Immediately switched into PA 2's clean isolated space (zero leftover PA 1 content)
    await expect(page.locator("[data-pa-sidebar] [data-pa-edit-trigger]")).toContainText(
      "Travel Planner",
    );
    await expect(page.locator(".home")).toBeVisible();
    await expect(page.locator("body")).not.toContainText("PA1-SecretPassport");
    await expect(page.locator("[data-pa-rail] [data-pa-rail-item]")).toHaveCount(2);

    // Verify all PA Rail cartoon avatar images load cleanly
    await expect
      .poll(() =>
        page
          .locator("[data-pa-rail] img.paRailAvatar")
          .evaluateAll((imgs) =>
            imgs.every(
              (img) =>
                (img as HTMLImageElement).complete &&
                (img as HTMLImageElement).naturalWidth > 0,
            ),
          ),
      )
      .toBe(true);

    // 4. Switch back to PA 1 via PA Rail -> PA 1's view is intact!
    await page.locator('[data-pa-rail] [data-pa-rail-item="default"]').click();
    await expect(page.locator("[data-pa-sidebar] [data-pa-edit-trigger]")).toContainText(
      "Personal",
    );
    await expect(page.locator(".checklist")).toContainText("PA1-SecretPassport");

    // 5. Switch to PA 2, edit name & delete cleanly
    await page.locator("[data-pa-rail] [data-pa-rail-item]").nth(1).click();
    await expect(page.locator("[data-pa-sidebar] [data-pa-edit-trigger]")).toContainText(
      "Travel Planner",
    );
    await page.locator("[data-pa-sidebar] [data-pa-edit-trigger]").click();
    const editModal = page.locator('[data-pa-modal="edit"]');
    await expect(editModal).toBeVisible();
    await editModal.locator("[data-pa-name-input]").fill("Trip Buddy");
    await editModal.locator("[data-pa-submit]").click();
    await expect(page.locator("[data-pa-sidebar] [data-pa-edit-trigger]")).toContainText(
      "Trip Buddy",
    );

    // Delete PA 2 -> safely returns to PA 1
    await page.locator("[data-pa-sidebar] [data-pa-edit-trigger]").click();
    await page.locator("[data-pa-delete-btn]").click();
    await page.locator("[data-pa-delete-confirm]").click();
    await expect(page.locator("[data-pa-rail] [data-pa-rail-item]")).toHaveCount(1);
    await expect(page.locator(".checklist")).toContainText("PA1-SecretPassport");

    expect(errors).toEqual([]);
  });

  test("R7: Per-window Assistant · Model · Thinking Effort triplet picker isolates selections across windows, reload, and carries exact payload in /api/intent", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const enabledPool = ["codex", "antigravity", "claude"];
    const defaultAgent = "codex";
    const capturedIntents: Array<{
      text: string;
      agentId?: string;
      modelId?: string;
      effort?: string;
    }> = [];

    const buildAgents = () => [
      {
        id: "codex",
        name: "Codex",
        vendor: "OpenAI",
        category: "subscription",
        kind: "codex",
        available: true,
        detectedTransport: "app-server",
        transports: ["app-server"],
        capabilities: {
          streaming: true,
          jsonSchema: true,
          attachments: true,
          readOnlyIsolation: "sandbox",
        },
        detail: "Codex 0.25.0",
      },
      {
        id: "antigravity",
        name: "Google Antigravity",
        vendor: "Google",
        category: "subscription",
        kind: "acp",
        available: true,
        detectedTransport: "acp",
        transports: ["acp"],
        capabilities: {
          streaming: true,
          jsonSchema: true,
          attachments: true,
          readOnlyIsolation: "protocol",
        },
        detail: "Antigravity 1.6.4",
      },
      {
        id: "claude",
        name: "Claude Code",
        vendor: "Anthropic",
        category: "subscription",
        kind: "claude",
        available: true,
        detectedTransport: "claude-cli",
        transports: ["acp", "claude-cli"],
        capabilities: {
          streaming: true,
          jsonSchema: true,
          attachments: true,
          readOnlyIsolation: "protocol",
        },
        detail: "Claude 2.1.0",
      },
    ];

    const catalogs: Record<string, unknown> = {
      codex: {
        agentId: "codex",
        defaultModelId: "gpt-5.4",
        defaultEffort: "medium",
        supportsEffort: true,
        source: "cache",
        models: [
          {
            id: "gpt-5.4",
            label: "GPT-5.4",
            isDefault: true,
            efforts: ["low", "medium", "high", "xhigh"],
            defaultEffort: "medium",
          },
          {
            id: "gpt-5.3-codex",
            label: "GPT-5.3 Codex",
            efforts: ["low", "medium", "high", "xhigh"],
            defaultEffort: "high",
          },
        ],
      },
      antigravity: {
        agentId: "antigravity",
        defaultModelId: "gemini-4-neon",
        defaultEffort: "medium",
        supportsEffort: true,
        source: "cache",
        models: [
          {
            id: "gemini-4-neon",
            label: "Gemini 4 Neon",
            isDefault: true,
            efforts: ["low", "medium", "high", "xhigh"],
            defaultEffort: "medium",
          },
          {
            id: "gemini-4-carbon",
            label: "Gemini 4 Carbon",
            efforts: ["low", "medium", "high"],
            defaultEffort: "medium",
          },
        ],
      },
      claude: {
        agentId: "claude",
        defaultModelId: "claude-sonnet-4-5",
        supportsEffort: false,
        source: "fallback",
        models: [
          {
            id: "claude-sonnet-4-5",
            label: "Claude Sonnet 4.5",
            isDefault: true,
          },
          {
            id: "claude-opus-4-1",
            label: "Claude Opus 4.1",
          },
        ],
      },
    };

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== PROD_PURITY_ORIGIN) return route.abort();

      if (u.pathname === "/api/status") {
        return route.fulfill({
          json: {
            activeAgentId: defaultAgent,
            defaultAgentId: defaultAgent,
            enabledAgentIds: enabledPool,
            agents: buildAgents(),
            codex: { available: true, detail: "Ready" },
          },
        });
      }
      if (u.pathname === "/api/agents/models") {
        const id = u.searchParams.get("agentId") ?? "codex";
        return route.fulfill({ json: catalogs[id] ?? catalogs.codex });
      }
      if (u.pathname === "/api/intent") {
        const body = req.postDataJSON() as {
          text: string;
          agentId?: string;
          modelId?: string;
          effort?: string;
        };
        capturedIntents.push({
          text: body.text,
          agentId: body.agentId,
          modelId: body.modelId,
          effort: body.effort,
        });
        return route.fulfill({
          json: {
            intent: {
              action: "design",
              spec: {
                title: body.text.includes("Alpha")
                  ? "Alpha Tracker"
                  : "Beta Board",
                layout: "cards",
                fields: [
                  {
                    id: "title",
                    label: "Title",
                    type: "text",
                    required: true,
                    options: [],
                  },
                  {
                    id: "status",
                    label: "Status",
                    type: "choice",
                    required: true,
                    options: ["Todo", "Done"],
                  },
                ],
                month: null,
                filters: ["status"],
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
      }
      return route.continue();
    });

    await page.goto(`${PROD_PURITY_ORIGIN}/?scope=purity-r7-${Date.now()}&stream=off`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    const pickerTrigger = page.locator("[data-agent-model-trigger]");
    const pickerPopover = page.locator("[data-agent-model-popover]");

    // R24: Only 1 unified pill button exposed (zero separate model/effort dropdown buttons)
    await expect(pickerTrigger).toHaveCount(1);
    await expect(pickerTrigger).toHaveAttribute("data-selected-agent", "codex");
    await expect(pickerTrigger).toHaveText("Codex");

    // 1. Window 1: open unified popover -> choose Antigravity -> Gemini 4 Carbon -> High effort
    await pickerTrigger.click();
    await expect(pickerPopover).toBeVisible();
    await pickerPopover.locator("[data-agent-dropdown-trigger]").click();
    await pickerPopover.locator('[data-window-agent-option="antigravity"]').click();
    await expect(pickerTrigger).toHaveAttribute("data-selected-agent", "antigravity");

    await pickerPopover.locator('[data-window-model-option="gemini-4-carbon"]').click();
    await expect(pickerTrigger).toHaveAttribute("data-selected-model", "gemini-4-carbon");

    await pickerPopover.locator('[data-window-effort-option="high"]').click();
    await expect(pickerTrigger).toHaveAttribute("data-selected-effort", "high");
    await page.keyboard.press("Escape");
    await expect(pickerPopover).toBeHidden();
    await expect(pickerTrigger).toContainText("Antigravity · Gemini 4 Carbon · High");

    await page.locator("[data-pa]").fill("Build Alpha app");
    await page.locator(".composer .send").click();
    await expect(page.locator(".studio h1")).toHaveText("Alpha Tracker");

    // 2. Window 2 (+ New): choose Codex -> GPT-5.3 Codex -> Extra high effort
    await page.locator("[data-new-view]").click();
    await expect(pickerTrigger).toHaveAttribute("data-selected-agent", "codex");
    await pickerTrigger.click();
    await expect(pickerPopover).toBeVisible();
    await pickerPopover.locator('[data-window-model-option="gpt-5.3-codex"]').click();
    await pickerPopover.locator('[data-window-effort-option="xhigh"]').click();
    await page.keyboard.press("Escape");
    await expect(pickerTrigger).toHaveAttribute("data-selected-model", "gpt-5.3-codex");
    await expect(pickerTrigger).toHaveAttribute("data-selected-effort", "xhigh");

    await page.locator("[data-pa]").fill("Build Beta app");
    await page.locator(".composer .send").click();
    await expect(page.locator(".studio h1")).toHaveText("Beta Board");

    // 3. Switch back and forth + reload -> both windows keep independent triplets!
    await page
      .locator("aside .recents button", { hasText: "Alpha Tracker" })
      .first()
      .click();
    await expect(pickerTrigger).toHaveAttribute("data-selected-agent", "antigravity");
    await expect(pickerTrigger).toHaveAttribute("data-selected-model", "gemini-4-carbon");
    await expect(pickerTrigger).toHaveAttribute("data-selected-effort", "high");

    await page
      .locator("aside .recents button", { hasText: "Beta Board" })
      .first()
      .click();
    await expect(pickerTrigger).toHaveAttribute("data-selected-agent", "codex");
    await expect(pickerTrigger).toHaveAttribute("data-selected-model", "gpt-5.3-codex");
    await expect(pickerTrigger).toHaveAttribute("data-selected-effort", "xhigh");

    await page.reload();
    await expect(page.locator(".studio h1")).toHaveText("Beta Board");
    await expect(pickerTrigger).toHaveAttribute("data-selected-agent", "codex");
    await expect(pickerTrigger).toHaveAttribute("data-selected-model", "gpt-5.3-codex");
    await expect(pickerTrigger).toHaveAttribute("data-selected-effort", "xhigh");

    await page
      .locator("aside .recents button", { hasText: "Alpha Tracker" })
      .first()
      .click();
    await expect(pickerTrigger).toHaveAttribute("data-selected-agent", "antigravity");
    await expect(pickerTrigger).toHaveAttribute("data-selected-model", "gemini-4-carbon");
    await expect(pickerTrigger).toHaveAttribute("data-selected-effort", "high");

    // 4. Verify outgoing /api/intent requests carried exact { agentId, modelId, effort }!
    expect(capturedIntents).toEqual([
      {
        text: "Build Alpha app",
        agentId: "antigravity",
        modelId: "gemini-4-carbon",
        effort: "high",
      },
      {
        text: "Build Beta app",
        agentId: "codex",
        modelId: "gpt-5.3-codex",
        effort: "xhigh",
      },
    ]);

    // 5. Switch Window 1 to Claude (supportsEffort: false) -> effort section auto-hides & resets!
    await pickerTrigger.click();
    await expect(pickerPopover).toBeVisible();
    await pickerPopover.locator("[data-agent-dropdown-trigger]").click();
    await pickerPopover.locator('[data-window-agent-option="claude"]').click();
    await expect(pickerTrigger).toHaveAttribute("data-selected-agent", "claude");
    await expect(pickerTrigger).toHaveAttribute("data-selected-model", "");
    await expect(pickerPopover.locator("[data-agent-effort-section]")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // 6. Verify 390px mobile viewport unified picker has ZERO horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(overflow).toBe(false);

    expect(errors).toEqual([]);
  });

  test("Phase 4B (R13 + R16): Lazy Service Market dual entry, 7 categories / 26 plugins, offline icons, QQ IMAP & custom plugin persistence, allowed local folders & Composer localDir payload, zero jargon, 390px zero-overflow", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const tempLocalFolder = mkdtempSync(join(tmpdir(), "unapp-4b-local-dir-"));
    const capturedIntents: Array<{ text: string; localDir?: string }> = [];

    try {
      await page.route("**/*", async (route) => {
        const req = route.request();
        const u = new URL(req.url());
        if (u.origin !== PROD_PURITY_ORIGIN) return route.abort();
        if (u.pathname === "/api/intent") {
          const body = req.postDataJSON() as { text: string; localDir?: string };
          capturedIntents.push({ text: body.text, localDir: body.localDir });
          return route.fulfill({
            json: {
              intent: {
                action: "createList",
                title: "Folder Notes",
                items: ["Read local summary"],
              },
            },
          });
        }
        return route.continue();
      });

      const assertClean = async (label: string) => {
        const text = await page.locator("body").innerText();
        for (const re of FORBIDDEN_PATTERNS) {
          expect(text, `Forbidden jargon ${re} found in ${label}`).not.toMatch(re);
        }
      };

      await page.goto(`${PROD_PURITY_ORIGIN}/?scope=phase4b-${Date.now()}&stream=off`);
      await expect(page.locator("[data-pa]")).toBeVisible();

      // 1. Entry A: PA Rail Service Market button directly above Settings
      const serviceBtn = page.locator("[data-pa-rail] [data-services-trigger]");
      await expect(serviceBtn).toBeVisible();
      await serviceBtn.click();

      const store = page.locator("[data-service-store]");
      await expect(store).toBeVisible();
      await expect(store.locator("[data-plugin-card]")).toHaveCount(26);
      // 7 categories + All + Enabled = 9 pills
      await expect(store.locator("[data-service-cat]")).toHaveCount(9);
      // Local folder access must NOT appear as a service plugin
      await expect(store.locator('[data-plugin-card="local-files"]')).toHaveCount(0);

      // Verify all 26 brand icons load cleanly from /plugin-icons/ with crisp dimensions (>= 32px)
      await expect
        .poll(async () =>
          store.locator("img[data-plugin-icon]").evaluateAll((imgs) =>
            imgs.length === 26 &&
            imgs.every((el) => {
              const img = el as HTMLImageElement;
              return (
                img.getAttribute("src")?.startsWith("/plugin-icons/") &&
                img.complete &&
                img.naturalWidth >= 32
              );
            }),
          ),
        )
        .toBe(true);

      // Simulate onError on first icon -> seamlessly falls back to SVG monogram badge
      await store
        .locator("img[data-plugin-icon]")
        .first()
        .evaluate((img) => img.dispatchEvent(new Event("error")));
      await expect(store.locator("[data-plugin-icon-fallback]").first()).toBeVisible();

      await assertClean("EN ServiceStoreModal all 26 cards");

      // 2. Category filter & keyword search ("高德", "QQ", "Bilibili")
      await store.locator('[data-service-cat="travel-lifestyle"]').click();
      await expect(store.locator('[data-plugin-card="amap"]')).toBeVisible();
      await expect(store.locator('[data-plugin-card="weather"]')).toBeVisible();
      await store.locator('[data-service-cat="all"]').click();

      const searchInput = store.locator("[data-service-search]");
      await searchInput.fill("高德");
      await expect(store.locator('[data-plugin-card="amap"]')).toBeVisible();
      await searchInput.fill("QQ");
      await expect(store.locator('[data-plugin-card="imap-mail"]')).toBeVisible();
      await searchInput.fill("Bilibili");
      await expect(store.locator('[data-plugin-card="bilibili"]')).toBeVisible();
      await searchInput.fill("");

      // 3. One-click toggle persistence for zero-config plugin (bilibili)
      const biliToggle = store.locator('[data-plugin-toggle="bilibili"]');
      await expect(biliToggle).not.toBeChecked();
      await biliToggle.click();
      await expect(biliToggle).toBeChecked();

      // 4. Universal Email (imap-mail): select QQ preset, save email + auth code, reopen verifies configured & zero plaintext echo
      await store.locator('[data-plugin-configure-btn="imap-mail"]').click();
      const imapCfg = store.locator('[data-plugin-config="imap-mail"]');
      await expect(imapCfg).toBeVisible();
      await imapCfg.locator('[data-imap-preset="qq"]').click();
      await imapCfg.locator('[data-plugin-field="imapUser"]').fill("alice@qq.com");
      const imapSecret = "qq-auth-secret-9988";
      await imapCfg.locator('[data-plugin-field="password"]').fill(imapSecret);
      await imapCfg.locator('[data-plugin-save="imap-mail"]').click();
      await expect(imapCfg.locator('[data-plugin-feedback="imap-mail"]')).toBeVisible();
      // Password field cleared & never echoes plaintext
      await expect(imapCfg.locator('[data-plugin-field="password"]')).toHaveValue("");
      await expect(imapCfg.locator('[data-plugin-secret-saved="password"]')).toBeVisible();

      // Inspect expanded configs for GitHub, Feishu, Weather, AMap, Google -> zero jargon
      for (const pid of ["github", "feishu", "weather", "amap", "google-workspace"]) {
        await store.locator(`[data-plugin-configure-btn="${pid}"]`).click();
        await expect(store.locator(`[data-plugin-config="${pid}"]`)).toBeVisible();
        await assertClean(`EN ServiceStore config ${pid}`);
      }

      // 5. Add custom service plugin -> persists -> remove cleanly
      await store.locator("[data-toggle-add-custom]").click();
      await store.locator("[data-custom-plugin-name]").fill("Team Daily Feed");
      await store.locator("[data-custom-plugin-url]").fill("https://api.example.com/daily.json");
      await store.locator("[data-custom-plugin-submit]").click();
      await expect(store.locator('[data-plugin-card^="custom:"]')).toHaveCount(1);
      await expect(store.locator('[data-plugin-card^="custom:"]')).toContainText("Team Daily Feed");

      // Close modal & reload -> Entry B via Settings -> Service Market tab verifies persistence!
      await page.keyboard.press("Escape");
      await page.reload();
      await expect(page.locator("[data-pa]")).toBeVisible();

      await page.locator("[data-pa-rail] [data-settings-trigger]").click();
      const settingsPanel = page.locator("[data-settings-panel]");
      await expect(settingsPanel).toBeVisible();

      // Switch to ZH and verify Settings -> Service Market + General are clean
      await settingsPanel.locator('[data-runtime-lang="zh"]').click();
      await settingsPanel.locator('[data-settings-tab-btn="connections"]').click();
      const embeddedStore = settingsPanel.locator("[data-service-store]");
      await expect(embeddedStore).toBeVisible();
      await expect(embeddedStore.locator('[data-plugin-toggle="bilibili"]')).toBeChecked();
      await expect(embeddedStore.locator('[data-plugin-card="imap-mail"]')).toHaveAttribute(
        "data-plugin-configured",
        "true",
      );
      await embeddedStore.locator('[data-plugin-configure-btn="imap-mail"]').click();
      const reopenedImap = embeddedStore.locator('[data-plugin-config="imap-mail"]');
      await expect(reopenedImap.locator('[data-plugin-field="imapUser"]')).toHaveValue("alice@qq.com");
      await expect(reopenedImap.locator('[data-plugin-field="password"]')).toHaveValue("");
      await expect(reopenedImap.locator('[data-plugin-secret-saved="password"]')).toBeVisible();
      expect(await page.locator("body").innerText()).not.toContain(imapSecret);

      // Remove custom plugin
      const customCard = embeddedStore.locator('[data-plugin-card^="custom:"]').first();
      await expect(customCard).toBeVisible();
      await customCard.locator('[data-plugin-configure-btn^="custom:"]').click();
      await customCard.locator('[data-plugin-remove^="custom:"]').click();
      await expect(embeddedStore.locator('[data-plugin-card^="custom:"]')).toHaveCount(0);

      await assertClean("ZH Settings -> Service Market");

      // 6. R13: Settings -> General -> Allowed local folders (reject /, add temp dir) -> Composer folder chip carries localDir in /api/intent
      await settingsPanel.locator('[data-settings-tab-btn="general"]').click();
      const folderSection = settingsPanel.locator("[data-allowed-local-dirs]");
      await expect(folderSection).toBeVisible();
      await assertClean("ZH Settings -> General with local folders");

      // Sensitive root "/" rejected with friendly message
      await folderSection.locator("[data-allowed-dir-input]").fill("/");
      await folderSection.locator("[data-allowed-dir-add]").click();
      await expect(settingsPanel.locator("[data-runtime-error]")).toContainText(/安全|普通文件夹/);

      // Valid isolated folder added cleanly
      await folderSection.locator("[data-allowed-dir-input]").fill(tempLocalFolder);
      await folderSection.locator("[data-allowed-dir-add]").click();
      await expect(folderSection.locator("[data-allowed-dir-item]")).toHaveCount(1);
      await page.keyboard.press("Escape");

      // Composer shows pure-icon folder trigger -> pick authorized folder -> chip appears & localDir carried!
      const folderBtn = page.locator("[data-composer-folder-trigger]");
      await expect(folderBtn).toBeVisible();
      expect((await folderBtn.innerText()).trim()).toBe("");
      await folderBtn.click();
      await page
        .locator("[data-composer-folder-menu] [data-composer-folder-option]")
        .nth(1)
        .click();
      const selectedDirAttr = await folderBtn.getAttribute("data-selected-local-dir");
      expect(selectedDirAttr).toBeTruthy();
      await expect(page.locator("[data-composer-folder-chip]")).toBeVisible();

      await page.locator("[data-pa]").fill("整理这个文件夹里的笔记");
      await page.locator(".composer .send").click();
      await page.getByRole("button", { name: "确认改动", exact: true }).click();
      await expect(page.locator(".checklist")).toContainText("Read local summary");
      expect(capturedIntents.length).toBe(1);
      expect(capturedIntents[0].localDir).toBe(selectedDirAttr);

      // 7. 390px mobile zero horizontal overflow on main screen + ServiceStoreModal
      await page.setViewportSize({ width: 390, height: 844 });
      const mainOverflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth + 1,
      );
      expect(mainOverflow).toBe(false);

      // Open ServiceStoreModal from mobile drawer
      await page.locator("[data-sidebar-expand]").click();
      await page.locator("[data-services-trigger-mobile]").click();
      await expect(page.locator("[data-service-store]")).toBeVisible();
      const storeOverflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth + 1,
      );
      expect(storeOverflow).toBe(false);

      // Filter out only the intentional 400 from testing "/" sensitive directory rejection
      const unexpectedErrors = errors.filter(
        (e) => !/status of 400 \(Bad Request\)/.test(e),
      );
      expect(unexpectedErrors).toEqual([]);
    } finally {
      rmSync(tempLocalFolder, { recursive: true, force: true });
    }
  });

  test("Batch #5 (R23–R27): Single top-right icon menu, merged agent/model/effort popover, no New line button, icon-only Attach & Folder, real 26+5 plugin icons, 390px zero-overflow & zero jargon", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const sentTexts: string[] = [];
    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== PROD_PURITY_ORIGIN) return route.abort();
      if (u.pathname === "/api/status") {
        return route.fulfill({
          json: {
            activeAgentId: "codex",
            defaultAgentId: "codex",
            enabledAgentIds: ["codex", "antigravity", "claude"],
            codex: { available: true, detail: "Ready" },
            agents: [
              {
                id: "codex",
                name: "Codex",
                vendor: "OpenAI",
                category: "subscription",
                kind: "codex",
                available: true,
                detectedTransport: "app-server",
                transports: ["app-server"],
                capabilities: {
                  streaming: true,
                  jsonSchema: true,
                  attachments: true,
                  readOnlyIsolation: "sandbox",
                },
                detail: "Codex ready",
              },
              {
                id: "antigravity",
                name: "Google Antigravity",
                vendor: "Google",
                category: "subscription",
                kind: "acp",
                available: true,
                detectedTransport: "acp",
                transports: ["acp"],
                capabilities: {
                  streaming: true,
                  jsonSchema: true,
                  attachments: true,
                  readOnlyIsolation: "protocol",
                },
                detail: "Antigravity ready",
              },
              {
                id: "claude",
                name: "Claude Code",
                vendor: "Anthropic",
                category: "subscription",
                kind: "claude",
                available: true,
                detectedTransport: "claude-cli",
                transports: ["acp", "claude-cli"],
                capabilities: {
                  streaming: true,
                  jsonSchema: true,
                  attachments: true,
                  readOnlyIsolation: "protocol",
                },
                detail: "Claude ready",
              },
            ],
          },
        });
      }
      if (u.pathname === "/api/agents/models") {
        const agentId = u.searchParams.get("agentId") ?? "codex";
        if (agentId === "antigravity") {
          return route.fulfill({
            json: {
              agentId: "antigravity",
              defaultModelId: "gemini-4-neon",
              supportsEffort: true,
              defaultEffort: "medium",
              source: "cache",
              models: [
                {
                  id: "gemini-4-neon",
                  label: "Gemini Neon",
                  isDefault: true,
                  efforts: ["low", "medium", "high", "xhigh"],
                  defaultEffort: "medium",
                },
                {
                  id: "gemini-4-carbon",
                  label: "Gemini Carbon",
                  efforts: ["low", "medium", "high"],
                  defaultEffort: "medium",
                },
              ],
            },
          });
        }
        return route.fulfill({
          json: {
            agentId,
            defaultModelId: "gpt-5.4",
            supportsEffort: agentId === "codex",
            defaultEffort: agentId === "codex" ? "high" : undefined,
            source: "cache",
            models: [
              {
                id: "gpt-5.4",
                label: "GPT-5.4",
                isDefault: true,
                efforts: agentId === "codex" ? ["low", "medium", "high", "xhigh"] : [],
                defaultEffort: agentId === "codex" ? "high" : undefined,
              },
            ],
          },
        });
      }
      if (u.pathname === "/api/intent") {
        const body = req.postDataJSON() as { text: string };
        sentTexts.push(body.text);
        return route.fulfill({
          json: {
            intent: {
              action: "createList",
              title: "Minimal UI Checklist",
              items: ["Clean top-right menu", "Unified picker"],
            },
          },
        });
      }
      return route.continue();
    });

    await page.addInitScript(() => {
      window.localStorage.setItem("personal-agent.enable-fork.1", "1");
    });
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.goto(`${PROD_PURITY_ORIGIN}/?scope=batch5-${Date.now()}&stream=off`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // R25: Zero "New line" / "换行" buttons exist in the composer
    await expect(page.locator('button[aria-label*="New line"], button[aria-label*="换行"]')).toHaveCount(0);

    // R24 & R26: Bottom control bar exposes ONLY 1 agent/model pill + icon-only attach & folder + send
    const composerBar = page.locator("[data-composer-bar]");
    await expect(composerBar).toBeVisible();
    await expect(composerBar.locator("[data-agent-model-trigger]")).toHaveCount(1);
    const attachBtn = composerBar.locator("[data-composer-attach]");
    const folderBtn = composerBar.locator("[data-composer-folder-trigger]");
    await expect(attachBtn).toBeVisible();
    await expect(folderBtn).toBeVisible();
    expect((await attachBtn.innerText()).trim()).toBe("");
    expect((await folderBtn.innerText()).trim()).toBe("");

    // Clicking unified agent/model pill allows switching assistant + model + effort in one popover
    const agentTrigger = composerBar.locator("[data-agent-model-trigger]");
    await agentTrigger.click();
    const ampPopover = page.locator("[data-agent-model-popover]");
    await expect(ampPopover).toBeVisible();
    await ampPopover.locator("[data-agent-dropdown-trigger]").click();
    await ampPopover.locator('[data-window-agent-option="antigravity"]').click();
    await ampPopover.locator('[data-window-model-option="gemini-4-carbon"]').click();
    await ampPopover.locator('[data-window-effort-option="high"]').click();
    await page.keyboard.press("Escape");
    await expect(ampPopover).toBeHidden();
    await expect(agentTrigger).toContainText("Antigravity · Gemini Carbon · High");

    // R25: Shift+Enter inserts newline and grows textarea; composing Enter does NOT send; Enter sends!
    const textarea = page.locator("[data-pa]");
    await textarea.fill("Line one");
    const hBefore = await textarea.evaluate((el) => el.clientHeight);
    await textarea.press("Shift+Enter");
    await page.keyboard.type("Line two");
    await expect(textarea).toHaveValue("Line one\nLine two");
    const hAfter = await textarea.evaluate((el) => el.clientHeight);
    expect(hAfter).toBeGreaterThan(hBefore);
    await textarea.dispatchEvent("keydown", {
      key: "Enter",
      code: "Enter",
      isComposing: true,
      bubbles: true,
    });
    expect(sentTexts).toHaveLength(0);
    await textarea.press("Enter");
    await page.getByRole("button", { name: "Apply changes", exact: true }).click();
    await expect(page.locator(".checklist h1")).toHaveText("Minimal UI Checklist");
    expect(sentTexts).toEqual(["Line one\nLine two"]);

    // R23: Top-right action strip exposes STRICTLY 1 icon-only button!
    const surfaceActions = page.locator("[data-surface-actions]");
    await expect(surfaceActions).toBeVisible();
    await expect(surfaceActions.locator(":scope > button")).toHaveCount(1);
    const menuTrigger = surfaceActions.locator("[data-surface-menu-trigger]");
    await expect(menuTrigger).toBeVisible();
    expect((await menuTrigger.innerText()).trim()).toBe("");

    // Open single top-right menu -> verify all grouped actions & Escape/outside dismiss
    await menuTrigger.click();
    const surfaceMenu = page.locator("[data-surface-menu]");
    await expect(surfaceMenu).toBeVisible();
    for (const sel of [
      "[data-surface-pin]",
      "[data-surface-bookmark]",
      "[data-surface-fork]",
      "[data-surface-split]",
      "[data-surface-share]",
      "[data-surface-rename]",
      "[data-surface-close]",
      '[data-surface-menu-action="delete"]',
    ]) {
      await expect(surfaceMenu.locator(sel)).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(surfaceMenu).toBeHidden();

    // Reopen menu & verify Fork works cleanly and auto-closes menu
    await menuTrigger.click();
    await page.locator("[data-surface-fork]").click();
    await expect(surfaceMenu).toBeHidden();
    await expect(page.locator(".checklist h1")).toContainText("Minimal UI Checklist · Branch");

    // R27: Service Market loads all 26 built-in real/high-res static icons + 5 IMAP preset icons
    await page.locator("[data-pa-rail] [data-services-trigger]").click();
    const store = page.locator("[data-service-store]");
    await expect(store).toBeVisible();
    await expect
      .poll(async () =>
        store.locator("img[data-plugin-icon]").evaluateAll((imgs) =>
          imgs.length === 26 &&
          imgs.every((el) => {
            const img = el as HTMLImageElement;
            return (
              img.getAttribute("src")?.startsWith("/plugin-icons/") &&
              img.complete &&
              img.naturalWidth >= 32
            );
          }),
        ),
      )
      .toBe(true);

    // Expand Universal Email to verify 5 official email provider icons load cleanly
    await store.locator('[data-plugin-configure-btn="imap-mail"]').click();
    await expect
      .poll(async () =>
        store.locator("img.ssPresetIcon").evaluateAll((imgs) =>
          imgs.length === 5 &&
          imgs.every((el) => {
            const img = el as HTMLImageElement;
            return (
              img.getAttribute("src")?.startsWith("/plugin-icons/mail-") &&
              img.complete &&
              img.naturalWidth >= 32
            );
          }),
        ),
      )
      .toBe(true);
    await page.keyboard.press("Escape");

    // Verify 390px mobile zero horizontal overflow & zero forbidden engineering jargon
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    );
    expect(mobileOverflow).toBe(false);

    const visibleText = await page.locator("body").innerText();
    for (const re of FORBIDDEN_PATTERNS) {
      expect(visibleText, `Forbidden jargon ${re} leaked in Batch #5 UI`).not.toMatch(re);
    }

    expect(errors).toEqual([]);
  });
});
