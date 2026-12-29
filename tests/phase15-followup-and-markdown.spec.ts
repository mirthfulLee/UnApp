import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_PHASE15_PORT?.trim() || "4371");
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

test.describe("Phase 15 (R53+R54+R55+R56): Answer Markdown rendering, internal tag removal, session reuse follow-up, Fork isolation, and Context Usage Ring", () => {
  let serverProc: ChildProcess | null = null;
  let tmpDir = "";

  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "unapp-phase15-pw-"));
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

  test("Full user scenario: Markdown bold/list rendering, zero internal tags, follow-up reuses sessionId without old schedule prompt, Context Usage Ring toggle & reset, and Fork session isolation", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    let sessionSeq = 0;
    const capturedRequests: Array<{
      text: string;
      pappId?: string;
      backendSession?: { agentId: string; sessionId: string; turnCount?: number };
      surfaceContext?: { taskKind?: string; title?: string; answerSummary?: string };
    }> = [];
    const evictedPayloads: Array<Record<string, unknown>> = [];

    await page.route("**/*", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== ORIGIN) return route.abort();

      if (u.pathname === "/api/sessions/evict") {
        try {
          evictedPayloads.push(req.postDataJSON() as Record<string, unknown>);
        } catch {
          evictedPayloads.push({});
        }
        return route.fulfill({ json: { ok: true, evicted: 1 } });
      }

      if (u.pathname === "/api/intent") {
        const body = req.postDataJSON() as {
          text: string;
          pappId?: string;
          backendSession?: { agentId: string; sessionId: string; turnCount?: number };
          surfaceContext?: { taskKind?: string; title?: string; answerSummary?: string };
        };
        capturedRequests.push({
          text: body.text,
          pappId: body.pappId,
          backendSession: body.backendSession,
          surfaceContext: body.surfaceContext,
        });

        const reused = Boolean(body.backendSession?.sessionId);
        const sessionId = reused
          ? body.backendSession!.sessionId
          : `sess-p15-${++sessionSeq}`;
        const turnCount = reused ? (body.backendSession?.turnCount ?? 1) + 1 : 1;
        const usedTokens = turnCount === 1 ? 27_200 : 76_160; // 10% -> 28%
        const maxTokens = 272_000;
        const ratio = Number((usedTokens / maxTokens).toFixed(4));

        if (body.text.includes("具体哪些医生")) {
          return route.fulfill({
            json: {
              intent: {
                action: "answer",
                title: "主动脉瘤科普与上海就医推荐",
                answer: [
                  "### 上海主动脉瘤知名专家参考",
                  "",
                  "1. **复旦大学附属中山医院**：符伟国教授、王玉琦教授团队（胸腹主动脉瘤微创腔内修复与开放手术经验丰富）。",
                  "2. **海军军医大学第一附属医院（长海医院）**：景在平教授、陆清声教授团队（主动脉夹层与腔内治疗全国领先）。",
                  "3. **上海交通大学医学院附属瑞金医院**：血管外科团队，适合多学科联合评估。",
                  "",
                  "**挂号建议**：优先通过医院官方公众号或「健康云」预约「血管外科」专家门诊，携带完整 CTA 影像资料。",
                ].join("\n"),
                basis: "solo",
                evidence: "",
                reason: "",
                skills: [],
              },
              backendSession: {
                agentId: "codex",
                sessionId,
                turnCount,
                updatedAt: Date.now(),
                contextUsage: { usedTokens, maxTokens, ratio },
              },
            },
          });
        }

        if (body.text.includes("术后恢复")) {
          return route.fulfill({
            json: {
              intent: {
                action: "answer",
                title: "主动脉瘤科普与上海就医推荐",
                answer:
                  "**术后复查建议**：一般术后 1 个月、3 个月、6 个月及每年复查主动脉 CTA，严格控制血压与心率。",
                basis: "solo",
                evidence: "",
                reason: "",
                skills: [],
              },
              backendSession: {
                agentId: "codex",
                sessionId,
                turnCount,
                updatedAt: Date.now(),
                contextUsage: { usedTokens, maxTokens, ratio },
              },
            },
          });
        }

        return route.fulfill({
          json: {
            intent: {
              action: "answer",
              title: "主动脉瘤科普与上海就医推荐",
              answer: [
                "主动脉瘤是主动脉壁局部异常扩张形成的动脉瘤，早期常无明显症状，但破裂风险高。",
                "",
                "**上海推荐医院**：",
                "- **复旦大学附属中山医院**（血管外科全国领先）",
                "- **长海医院**（主动脉微创介入经验丰富）",
                "- **上海瑞金医院**（心胸与血管综合实力强）",
                "",
                "**挂号建议**：携带近期 CT 或超声报告，优先挂「血管外科」或「心脏大血管外科」。",
                "",
                "**如突发剧烈胸痛或撕裂样背痛，立即拨打120。 **",
              ].join("\n"),
              basis: "solo",
              evidence: "",
              reason: "",
              skills: [],
            },
            backendSession: {
              agentId: "codex",
              sessionId,
              turnCount,
              updatedAt: Date.now(),
              contextUsage: { usedTokens, maxTokens, ratio },
            },
          },
        });
      }

      return route.continue();
    });

    await page.goto(`${ORIGIN}/?scope=phase15-${Date.now()}&stream=off`);
    await expect(page.locator("[data-pa]")).toBeVisible();

    // R83: Context Usage Ring is visible ON by default at 0% on a blank surface
    const ring = page.locator("[data-context-usage-ring]");
    await expect(ring).toBeVisible();
    await expect(ring).toHaveAttribute("data-context-ratio", "0");

    // Switch to Simplified Chinese via Settings -> General, and verify the toggle can hide & re-show the ring
    await page.locator("[data-pa-rail] [data-settings-trigger]").click();
    const settingsPanel = page.locator("[data-settings-panel]");
    await expect(settingsPanel).toBeVisible();
    await settingsPanel.locator('[data-runtime-lang="zh"]').click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");

    // R56+R83: Verify "在输入栏显示上下文占用比例" is checked by default, toggle OFF to hide, then back ON
    const ctxToggle = settingsPanel.locator("[data-settings-show-context-usage]");
    await expect(ctxToggle).toBeVisible();
    await expect(ctxToggle).toBeChecked();
    await ctxToggle.click();
    await expect(ctxToggle).not.toBeChecked();
    await expect(page.locator("[data-context-usage-ring]")).toHaveCount(0);
    await ctxToggle.click();
    await expect(ctxToggle).toBeChecked();
    await page.keyboard.press("Escape");

    // Ring is visible again at 0% on blank surface
    await expect(ring).toBeVisible();
    await expect(ring).toHaveAttribute("data-context-ratio", "0");

    // Turn 1: Ask about aortic aneurysm & Shanghai hospitals
    await page
      .locator("[data-pa]")
      .fill("给我介绍一下主动脉瘤，上海哪个医院在这个领域比较专业？");
    await page.locator(".composer .send").click();

    const decision = page.locator(".decision");
    await expect(decision).toBeVisible();
    await expect(decision.locator("h1")).toHaveText("主动脉瘤科普与上海就医推荐");

    // R54 Assertions: strong tags rendered, ZERO raw "**" asterisks, ZERO internal labels!
    const strongTexts = await decision.locator(".verdict strong").allInnerTexts();
    expect(strongTexts).toContain("上海推荐医院");
    expect(strongTexts).toContain("挂号建议");
    expect(
      strongTexts.some((t) => t.includes("如突发剧烈胸痛") && t.includes("立即拨打120")),
    ).toBe(true);

    const decisionText = await decision.innerText();
    expect(decisionText).not.toContain("**");
    expect(decisionText).not.toMatch(/只读|Codex\s*×|独立回答|Independent answer/i);

    // R56: Ring updated to 10% after Turn 1
    await expect(ring).toHaveAttribute("data-context-ratio", "10");
    await expect(ring).toHaveAttribute("data-has-session", "true");

    // Turn 2: Follow-up question in bottom composer -> reuses SAME sessionId, clears input, ZERO schedule prompt!
    await page.locator("[data-pa]").fill("具体哪些医生比较有经验呢？");
    await page.locator(".composer .send").click();

    await expect(decision.locator(".verdict")).toContainText("符伟国教授");
    await expect(decision.locator(".verdict")).toContainText("景在平教授");
    await expect(page.locator("[data-pa]")).toHaveValue("");
    await expect(page.locator("body")).not.toContainText(
      "请补充要处理的日程、清单或待办名称",
    );
    await expect(decision.innerText()).resolves.not.toContain("**");

    // Verify Turn 2 carried Turn 1's sessionId and surfaceContext!
    expect(capturedRequests.length).toBe(2);
    expect(capturedRequests[1].backendSession?.sessionId).toBe("sess-p15-1");
    expect(capturedRequests[1].surfaceContext?.taskKind).toBe("decision");
    expect(capturedRequests[1].surfaceContext?.title).toBe("主动脉瘤科普与上海就医推荐");

    // R56: Ring grew to 28% after Turn 2; click to inspect summary & reset context
    await expect(ring).toHaveAttribute("data-context-ratio", "28");
    await ring.click();
    const popover = page.locator("[data-context-popover]");
    await expect(popover).toBeVisible();
    await expect(popover.locator("[data-context-summary]")).toContainText("28%");
    await popover.locator("[data-context-reset-btn]").click();

    // Ring immediately drops to 0% while keeping PApp UI intact!
    await expect(ring).toHaveAttribute("data-context-ratio", "0");
    await expect(ring).toHaveAttribute("data-has-session", "false");
    await expect(decision.locator(".verdict")).toContainText("符伟国教授");
    expect(evictedPayloads.some((p) => p.sessionId === "sess-p15-1")).toBe(true);

    // Turn 3 after clicking "开启新上下文": allocates brand-new sessionId (sess-p15-2)!
    await page.locator("[data-pa]").fill("术后恢复要注意什么？");
    await page.locator(".composer .send").click();
    await expect(decision.locator(".verdict")).toContainText("术后复查建议");
    expect(capturedRequests[2].backendSession).toBeUndefined();
    await expect(ring).toHaveAttribute("data-context-ratio", "10");

    // Enable opt-in Fork in Settings (Phase 20 progressive disclosure) before forking
    await page.locator("[data-settings-trigger]").click();
    const forkToggle = page.locator("[data-settings-enable-fork]");
    await expect(forkToggle).toBeVisible();
    await forkToggle.click();
    await page.keyboard.press("Escape");

    // Fork the task -> forked child MUST start at 0% (no backendSession) & allocate a brand-new sessionId!
    await page.locator("[data-surface-menu-trigger]").click();
    await page.locator("[data-surface-fork]").click();
    await expect(page.locator("[data-forked-from]")).toBeVisible();
    await expect(ring).toHaveAttribute("data-context-ratio", "0");
    await expect(ring).toHaveAttribute("data-has-session", "false");

    await page.locator("[data-pa]").fill("术后恢复饮食注意什么？");
    await page.locator(".composer .send").click();
    await expect.poll(() => capturedRequests.length).toBe(4);
    await expect(decision.locator(".verdict")).toContainText("术后复查建议");
    expect(capturedRequests[3].backendSession).toBeUndefined();
    expect(capturedRequests[3].pappId).not.toBe(capturedRequests[2].pappId);

    expect(errors).toEqual([]);
  });
});
