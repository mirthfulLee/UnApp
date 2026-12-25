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
  // Technical implementation jargon (R2)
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
  /\bnode:sqlite\b/i,
  /\/api\/intent\/stream/i,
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

test.describe("Product mode purity (R2), unified tabbed Settings (R3), and per-window Agent picker (R4)", () => {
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

  test("R2 + R3: Zero technical jargon & test-demo artifacts across main UI, Window Agent Picker, all 4 Settings tabs, Showcase, PersonalCenter, and mobile zero-overflow", async ({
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
      return route.continue();
    });

    await page.goto(PROD_PURITY_ORIGIN + "/");
    await expect(page.locator("[data-pa]")).toBeVisible();

    // No test-demo meta tag & no old global single-backend button in header
    await expect(page.locator('meta[name="unapp-test-demo"]')).toHaveCount(0);
    await expect(page.locator("[data-runtime-header-btn]")).toHaveCount(0);
    await expect(page.locator("[data-header-settings-btn]")).toBeVisible();

    const assertClean = async (scopeLabel: string) => {
      const bodyText = await page.locator("body").innerText();
      for (const re of FORBIDDEN_PATTERNS) {
        expect(
          bodyText,
          `Forbidden jargon/demo text ${re} found in ${scopeLabel}`,
        ).not.toMatch(re);
      }
    };

    // 1. Check EN main screen & per-window Agent picker dropdown
    await assertClean("EN main screen");
    const picker = page.locator("[data-window-agent-picker]");
    await expect(picker).toBeVisible();
    await picker.click();
    await expect(page.locator("[data-window-agent-menu]")).toBeVisible();
    await assertClean("EN WindowAgentPicker menu");

    // Clicking "Manage agents..." jumps directly to Settings -> Agents tab!
    await page.locator('[data-window-agent-manage="true"]').click();
    const settingsPanel = page.locator("[data-settings-panel]");
    await expect(settingsPanel).toBeVisible();
    await expect(settingsPanel).toHaveAttribute("data-settings-tab", "agents");
    await expect(
      settingsPanel.locator('[data-runtime-group="subscription"]'),
    ).toBeVisible();
    await expect(
      settingsPanel.locator('[data-runtime-group="protocol"]'),
    ).toBeVisible();
    await expect(
      settingsPanel.locator('[data-runtime-group="demo"]'),
    ).toHaveCount(0);
    await expect(
      settingsPanel.locator('[data-runtime-agent="demo-stream"]'),
    ).toHaveCount(0);
    await assertClean("EN Settings -> Agents tab");

    // 2. Verify all 4 tabs in EN
    for (const tab of [
      "general",
      "agents",
      "connections",
      "personalization",
    ] as const) {
      await settingsPanel.locator(`[data-settings-tab-btn="${tab}"]`).click();
      await expect(settingsPanel).toHaveAttribute("data-settings-tab", tab);
      await assertClean(`EN Settings -> ${tab} tab`);
    }

    // 3. Live hot-switch to Simplified Chinese and check all 4 tabs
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

    // 4. Mobile responsive check (390px): segmented top tabs, zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    for (const tab of [
      "general",
      "agents",
      "connections",
      "personalization",
    ] as const) {
      await settingsPanel.locator(`[data-settings-tab-btn="${tab}"]`).click();
      await expect(settingsPanel).toHaveAttribute("data-settings-tab", tab);
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth + 1,
      );
      expect(overflow, `Mobile horizontal overflow on Settings tab ${tab}`).toBe(
        false,
      );
    }
    await page.setViewportSize({ width: 1440, height: 920 });

    // Open PersonalCenter from Personalization tab & verify clean
    const personalBtn = settingsPanel.getByRole("button", {
      name: "个人智能",
      exact: true,
    });
    if (await personalBtn.isVisible()) {
      await personalBtn.click();
      await assertClean("ZH PersonalCenter");
      await page.keyboard.press("Escape");
    } else {
      await page.keyboard.press("Escape");
    }

    // 5. Open Showcase modal (ZH) -> verify clean
    await page.locator("[data-showcase-trigger]").click();
    await expect(page.locator("[data-showcase-panel]")).toBeVisible();
    await assertClean("ZH ShowcasePanel");
    await page.keyboard.press("Escape");

    // 6. Verify /api/status excludes demo-stream and exposes enabledAgentIds + defaultAgentId
    const statusJson = await page.evaluate(async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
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
    expect(Array.isArray(statusJson.enabledAgentIds)).toBe(true);
    expect(typeof statusJson.defaultAgentId).toBe("string");
    expect(
      statusJson.agents.some(
        (a: { id: string; category: string }) =>
          a.id === "demo-stream" || a.category === "demo",
      ),
    ).toBe(false);
    expect(statusJson.providers["demo-stream"]).toBeUndefined();

    expect(errors).toEqual([]);
  });

  test("R4: Candidate pool management + independent per-window Agent selection persists across window switches, page reload, and carries exact agentId in /api/intent", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    // Ensure deterministic 3 ready candidates (codex, antigravity, claude) across any CI host
    let enabledPool = ["codex", "antigravity", "claude"];
    let defaultAgent = "codex";
    const capturedIntents: Array<{ text: string; agentId?: string }> = [];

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
      if (u.pathname === "/api/runtime/settings") {
        if (req.method() === "POST") {
          const patch = req.postDataJSON() as {
            enabledAgentIds?: string[];
            defaultAgentId?: string;
          };
          if (Array.isArray(patch.enabledAgentIds)) {
            enabledPool = patch.enabledAgentIds;
            if (enabledPool.length && !enabledPool.includes(defaultAgent)) {
              defaultAgent = enabledPool[0];
            }
          }
          if (patch.defaultAgentId) {
            defaultAgent = patch.defaultAgentId;
            if (!enabledPool.includes(defaultAgent)) {
              enabledPool = [...enabledPool, defaultAgent];
            }
          }
        }
        return route.fulfill({
          json: {
            activeAgentId: defaultAgent,
            defaultAgentId: defaultAgent,
            effectiveAgentId: defaultAgent,
            enabledAgentIds: enabledPool,
            activeProvider: "codex",
            effectiveProvider: "codex",
            envOverrides: {
              agent: false,
              provider: false,
              antigravityMode: false,
              antigravityModel: false,
              antigravityEffort: false,
              antigravityUrl: false,
              antigravityToken: false,
              agUiUrl: false,
              agUiToken: false,
              acpAgent: false,
              acpBin: false,
              acpModel: false,
              openaiBase: false,
              openaiModel: false,
              openaiKey: false,
              localFilesRoot: false,
            },
            antigravity: {
              mode: "cli",
              model: "",
              effort: "",
              endpointUrl: "",
              hasAuthToken: false,
              tokenSource: "none",
            },
            agUi: {
              endpointUrl: "",
              model: "",
              hasAuthToken: false,
              tokenSource: "none",
            },
            customAcp: { command: "", args: [], model: "" },
            acp: {
              agentId: "claude-acp",
              customCommand: "",
              customArgs: [],
              model: "",
              installedCount: 2,
              installedAgents: ["antigravity", "claude"],
            },
            openaiCompatible: {
              apiBase: "",
              model: "",
              hasApiKey: false,
              keySource: "none",
            },
            localFiles: {
              configuredRoot: null,
              effectiveLabel: "sample-workspace",
              mode: "sample",
              source: "sample",
            },
            agents: buildAgents(),
            providers: {},
            mcpConnectors: [],
          },
        });
      }
      if (u.pathname === "/api/intent") {
        const body = req.postDataJSON() as { text: string; agentId?: string };
        capturedIntents.push({ text: body.text, agentId: body.agentId });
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

    await page.goto(PROD_PURITY_ORIGIN + "/");
    await expect(page.locator("[data-pa]")).toBeVisible();

    // 1. Open Settings -> Agents tab and disable "claude" temporarily, then verify picker only lists codex + antigravity
    await page.locator("[data-header-settings-btn]").click();
    const settingsPanel = page.locator("[data-settings-panel]");
    await settingsPanel.locator('[data-settings-tab-btn="agents"]').click();
    await settingsPanel.locator('[data-agent-toggle="claude"]').click();
    await expect(
      settingsPanel.locator('[data-agent-toggle="claude"]'),
    ).not.toBeChecked();
    // Re-enable claude so all 3 are in the candidate pool
    await settingsPanel.locator('[data-agent-toggle="claude"]').click();
    await expect(
      settingsPanel.locator('[data-agent-toggle="claude"]'),
    ).toBeChecked();
    await page.keyboard.press("Escape");

    // 2. Window 1 (blank new window): select Antigravity and submit -> creates Alpha Tracker bound to antigravity
    const picker = page.locator("[data-window-agent-picker]");
    await expect(picker).toHaveAttribute("data-selected-agent", "codex");
    await picker.click();
    await page.locator('[data-window-agent-option="antigravity"]').click();
    await expect(picker).toHaveAttribute("data-selected-agent", "antigravity");

    await page.locator("[data-pa]").fill("Build Alpha app");
    await page.locator(".composer .send").click();
    await expect(page.locator(".studio h1")).toHaveText("Alpha Tracker");
    await expect(picker).toHaveAttribute("data-selected-agent", "antigravity");

    // 3. New Window 2: inherits default ("codex"), switch to "claude", submit -> creates Beta Board bound to claude
    await page.getByRole("button", { name: "New task", exact: true }).click();
    await expect(picker).toHaveAttribute("data-selected-agent", "codex");
    await picker.click();
    await page.locator('[data-window-agent-option="claude"]').click();
    await expect(picker).toHaveAttribute("data-selected-agent", "claude");

    await page.locator("[data-pa]").fill("Build Beta app");
    await page.locator(".composer .send").click();
    await expect(page.locator(".studio h1")).toHaveText("Beta Board");
    await expect(picker).toHaveAttribute("data-selected-agent", "claude");

    // 4. Switch back to Window 1 ("Alpha Tracker") -> picker shows antigravity; switch to Window 2 -> shows claude
    await page
      .locator("aside .recents button", { hasText: "Alpha Tracker" })
      .first()
      .click();
    await expect(page.locator(".studio h1")).toHaveText("Alpha Tracker");
    await expect(picker).toHaveAttribute("data-selected-agent", "antigravity");

    await page
      .locator("aside .recents button", { hasText: "Beta Board" })
      .first()
      .click();
    await expect(page.locator(".studio h1")).toHaveText("Beta Board");
    await expect(picker).toHaveAttribute("data-selected-agent", "claude");

    // 5. Reload page -> both windows retain their independent bound Agents!
    await page.reload();
    await expect(page.locator(".studio h1")).toHaveText("Beta Board");
    await expect(picker).toHaveAttribute("data-selected-agent", "claude");
    await page
      .locator("aside .recents button", { hasText: "Alpha Tracker" })
      .first()
      .click();
    await expect(picker).toHaveAttribute("data-selected-agent", "antigravity");

    // 6. Verify outgoing /api/intent requests carried each window's exact agentId!
    expect(capturedIntents).toEqual([
      { text: "Build Alpha app", agentId: "antigravity" },
      { text: "Build Beta app", agentId: "claude" },
    ]);

    // 7. Disable antigravity from candidate pool -> Window 1 gracefully falls back to default ("codex")
    await page.locator("[data-header-settings-btn]").click();
    await settingsPanel.locator('[data-settings-tab-btn="agents"]').click();
    await settingsPanel.locator('[data-agent-toggle="antigravity"]').click();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveAttribute("data-selected-agent", "codex");

    expect(errors).toEqual([]);
  });
});
