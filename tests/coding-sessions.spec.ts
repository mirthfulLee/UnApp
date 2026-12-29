import { test, expect, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.UNAPP_CODING_E2E_PORT?.trim() || "4427");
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
  throw new Error(`Timed out waiting for isolated Coding Sessions E2E server at ${url}`);
}

function apiHeaders(json = false): Record<string, string> {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    Origin: ORIGIN,
    "Sec-Fetch-Site": "same-origin",
    "X-Personal-Agent": "1",
  };
}

function formatSseEvents(events: Array<Record<string, unknown>>): string {
  return events
    .map((ev) => `event: ${String(ev.type)}\ndata: ${JSON.stringify(ev)}\n\n`)
    .join("");
}

function initTempGitRepo(parentDir: string, name = "mini-repo"): string {
  const repoDir = join(parentDir, name);
  execFileSync("git", ["init", "-b", "main", repoDir], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.name", "UnApp E2E"], {
    stdio: "ignore",
  });
  execFileSync(
    "git",
    ["-C", repoDir, "config", "user.email", "unapp-e2e@example.com"],
    { stdio: "ignore" },
  );
  writeFileSync(
    join(repoDir, "README.md"),
    "# Mini Repo\n\nSeed repository for isolated Coding Sessions E2E.\n",
    "utf8",
  );
  execFileSync("git", ["-C", repoDir, "add", "."], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "commit", "-m", "chore: seed repo"], {
    stdio: "ignore",
  });
  return repoDir;
}

type CodingTurnDto = {
  ok: boolean;
  codingSessionId: string;
  turnIndex: number;
  status: string;
  summary: string;
  branchName: string | null;
  worktreeMode: string;
  filesChanged: Array<{
    path: string;
    status: string;
    additions: number;
    deletions: number;
  }>;
  diffStat: string;
  diffPreview: string;
  commandsRun: Array<{
    command: string;
    exitCode: number | null;
    durationMs?: number;
    passed?: number;
    failed?: number;
  }>;
  testSummary?: {
    passed: number;
    failed: number;
    skipped: number;
    total: number;
    rawSummary?: string;
  };
  backendSessionRef?: {
    agentId: string;
    sessionId: string;
  } | null;
};

function buildCodingCanvasProgram(turn: CodingTurnDto, title: string): string {
  const fileEntries = turn.filesChanged.map((f, idx) => {
    const varName = `f${idx + 1}`;
    const line = `${varName} = CodeDiffFile(${JSON.stringify(f.path)}, ${JSON.stringify(f.status)}, ${f.additions}, ${f.deletions}, ${JSON.stringify(turn.diffPreview)}, "", "ts", true)`;
    return { varName, line };
  });

  const runEntries = (turn.commandsRun.length > 0
    ? turn.commandsRun
    : [
        {
          command: "npm test",
          exitCode: 0,
          durationMs: 200,
          passed: turn.testSummary?.passed ?? 3,
          failed: turn.testSummary?.failed ?? 0,
        },
      ]
  ).map((cmd, idx) => {
    const varName = `t${idx + 1}`;
    const passed = cmd.passed ?? turn.testSummary?.passed ?? 0;
    const failed = cmd.failed ?? turn.testSummary?.failed ?? 0;
    const total = passed + failed;
    const status = cmd.exitCode === 0 && failed === 0 ? "passed" : "failed";
    const line = `${varName} = TestRunItem(${JSON.stringify(cmd.command)}, ${JSON.stringify(status)}, ${passed}, ${total}, ${failed}, ${JSON.stringify(`${((cmd.durationMs ?? 200) / 1000).toFixed(2)}s`)}, ${cmd.durationMs ?? 200})`;
    return { varName, line };
  });

  const totalAdd = turn.filesChanged.reduce((acc, f) => acc + f.additions, 0);
  const totalDel = turn.filesChanged.reduce((acc, f) => acc + f.deletions, 0);

  return [
    `root = Canvas(${JSON.stringify(title)}, [sessionCard, diffViewer, testSummary], ${JSON.stringify(`Turn ${turn.turnIndex} · ${turn.worktreeMode}`)}, "clean-teal")`,
    `sessionCard = CodingSessionCard(${JSON.stringify(turn.codingSessionId)}, ${JSON.stringify(title)}, "codex", "gpt-5.4", "mini-repo", ${JSON.stringify(turn.branchName || "main")}, ${turn.worktreeMode === "git-worktree"}, ${JSON.stringify(turn.status)}, ${turn.turnIndex}, ${JSON.stringify(turn.summary)})`,
    `diffViewer = CodeDiffViewer([${fileEntries.map((e) => e.varName).join(", ")}], "Changed Files", ${JSON.stringify(turn.diffStat || `${turn.filesChanged.length} file changed`)}, ${totalAdd}, ${totalDel}, 60, ${JSON.stringify(turn.codingSessionId)})`,
    ...fileEntries.map((e) => e.line),
    `testSummary = TestRunSummary([${runEntries.map((e) => e.varName).join(", ")}], "Build & Test Checks", ${JSON.stringify(turn.testSummary?.rawSummary || "All checks passed")}, ${JSON.stringify(turn.codingSessionId)})`,
    ...runEntries.map((e) => e.line),
  ].join("\n");
}

test.describe("Stage M1: Persistent Coding Agent Sub-Sessions, Multi-Turn Canvas Diff/Test Review & Tier 3 Confirmation Gate", () => {
  let serverProc: ChildProcess | null = null;
  let tempDir = "";
  let repoDir = "";

  test.beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "unapp-coding-e2e-"));
    repoDir = initTempGitRepo(tempDir, "mini-repo");
    const runtimeConfigPath = join(tempDir, "runtime.json");
    writeFileSync(
      runtimeConfigPath,
      JSON.stringify({ allowedLocalDirs: [repoDir] }, null, 2),
      { encoding: "utf8", mode: 0o600 },
    );

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UNAPP_PORT: String(PORT),
      UNAPP_WORKSPACE_DB: join(tempDir, "workspace.sqlite"),
      UNAPP_RUNTIME_CONFIG: runtimeConfigPath,
      UNAPP_RUNTIME_CONFIG_PATH: runtimeConfigPath,
      UNAPP_VAULT_DIR: join(tempDir, "vault"),
      UNAPP_VAULT_DISABLE: "1",
      UNAPP_CODING_SESSION_MOCK: "1",
      UNAPP_CODING_SESSIONS_DIR: join(tempDir, "coding-sessions"),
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
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    await waitForServer(`${ORIGIN}/api/workspace/status`);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 350));
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  async function openCleanApp(page: Page, tag: string) {
    await page.addInitScript(() => {
      try {
        localStorage.setItem("unapp.lang.v1", "en");
      } catch {
        /* ignore */
      }
    });
    await page.goto(`${ORIGIN}/?scope=coding-${tag}-${Date.now()}`, {
      waitUntil: "networkidle",
    });
    await expect(page.locator("[data-pa]").first()).toBeVisible({
      timeout: 15_000,
    });
  }

  test("Starts Turn 1 coding session with real git diff & tests on canvas, then continues SAME codingSessionId to Turn 2 via inline card composer", async ({
    page,
  }) => {
    await openCleanApp(page, "multiturn");

    let activeSessionId = "";
    let turn1BackendSessionId = "";
    let capturedFollowupPrompt = "";

    await page.route("**/api/intent/stream**", async (route) => {
      const bodyRaw = route.request().postData() ?? "{}";
      let surfaceId = "e2e-coding-task";
      let runId = `run-coding-${Date.now()}`;
      let baseRevision = 0;
      let userText = "";
      try {
        const parsed = JSON.parse(bodyRaw) as {
          text?: string;
          stream?: { surfaceId?: string; runId?: string; baseRevision?: number };
        };
        userText = parsed.text ?? "";
        if (parsed.stream?.surfaceId) surfaceId = parsed.stream.surfaceId;
        if (parsed.stream?.runId) runId = parsed.stream.runId;
        if (typeof parsed.stream?.baseRevision === "number") {
          baseRevision = parsed.stream.baseRevision;
        }
      } catch {
        /* ignore */
      }

      let turnData: CodingTurnDto;
      if (!activeSessionId) {
        // Turn 1: Start real persistent coding session in isolated git-worktree
        const startRes = await page.request.post(`${ORIGIN}/api/coding-sessions`, {
          headers: apiHeaders(true),
          data: {
            targetDir: repoDir,
            instruction: userText || "Implement computeSum in src/feature.ts",
            title: "Math Helper Module",
            taskId: surfaceId,
            worktreeMode: "git-worktree",
          },
        });
        expect(startRes.status()).toBe(200);
        turnData = (await startRes.json()) as CodingTurnDto;
        activeSessionId = turnData.codingSessionId;
        turn1BackendSessionId = turnData.backendSessionRef?.sessionId ?? "";
      } else {
        // Turn 2: Verify inline composer passed the SAME codingSessionId and continue via /api/coding-sessions/:id/send
        capturedFollowupPrompt = userText;
        const sendRes = await page.request.post(
          `${ORIGIN}/api/coding-sessions/${encodeURIComponent(activeSessionId)}/send`,
          {
            headers: apiHeaders(true),
            data: {
              instruction: userText,
              taskId: surfaceId,
            },
          },
        );
        expect(sendRes.status()).toBe(200);
        turnData = (await sendRes.json()) as CodingTurnDto;
        expect(turnData.codingSessionId).toBe(activeSessionId);
        expect(turnData.turnIndex).toBe(2);
        expect(turnData.backendSessionRef?.sessionId).toBe(turn1BackendSessionId);
      }

      const program = buildCodingCanvasProgram(turnData, "Math Helper Module");
      await route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        body: formatSseEvents([
          {
            type: "start",
            runId,
            surfaceId,
            baseRevision,
            seq: 1,
            mode: turnData.turnIndex > 1 ? "patch" : "create",
            provider: "codex",
          },
          {
            type: "text_delta",
            runId,
            surfaceId,
            baseRevision,
            seq: 2,
            delta: program,
          },
          {
            type: "commit",
            runId,
            surfaceId,
            baseRevision,
            seq: 3,
            openuiProgram: program,
            title: "Math Helper Module",
          },
        ]),
      });
    });

    // Trigger Turn 1 from the main UnApp composer
    const mainInput = page.locator("[data-pa]").first();
    await mainInput.fill("Implement computeSum utility in mini-repo and run tests");
    await mainInput.press("Enter");

    // Verify Turn 1 rendered CodingSessionCard, CodeDiffViewer, and TestRunSummary
    const sessionCard = page.locator("[data-coding-session-card]").first();
    await expect(sessionCard).toBeVisible({ timeout: 15_000 });
    expect(activeSessionId).toMatch(/^cs_/);
    await expect(sessionCard).toHaveAttribute(
      "data-coding-session-card",
      activeSessionId,
    );
    await expect(sessionCard.locator("[data-coding-worktree]")).toContainText(
      "git-worktree",
    );
    await expect(sessionCard.locator("[data-coding-turn]")).toContainText(
      "Turn 1",
    );

    const diffViewer = page.locator("[data-code-diff-viewer]").first();
    await expect(diffViewer).toBeVisible();
    await expect(diffViewer).toContainText("src/feature.ts");
    await expect(diffViewer).toContainText("computeSum");

    const testSummary = page.locator("[data-test-run-summary]").first();
    await expect(testSummary).toBeVisible();
    await expect(testSummary).toHaveAttribute("data-test-all-passed", "true");
    await expect(testSummary).toContainText("3/3");

    // Turn 2: Submit follow-up instruction via CodingSessionCard's inline composer
    const inlineInput = sessionCard.locator("[data-coding-followup-input]");
    await inlineInput.fill("Add computeAverage reusing computeSum and re-run tests");
    await sessionCard.locator("[data-coding-followup-submit]").click();

    // Verify Turn 2 advanced in place on the SAME codingSessionId with continuous context
    await expect(sessionCard.locator("[data-coding-turn]")).toContainText(
      "Turn 2",
      { timeout: 15_000 },
    );
    expect(capturedFollowupPrompt).toContain(`codingSessionId=${activeSessionId}`);
    await expect(sessionCard.locator("[data-coding-summary]")).toContainText(
      turn1BackendSessionId,
    );
    await expect(diffViewer).toContainText("computeSum");
    await expect(diffViewer).toContainText("computeAverage");
    await expect(testSummary).toContainText("5/5");

    // Verify live server persisted both turns under the same codingSessionId
    const inspectRes = await page.request.get(
      `${ORIGIN}/api/coding-sessions/${encodeURIComponent(activeSessionId)}`,
      { headers: apiHeaders(false) },
    );
    expect(inspectRes.status()).toBe(200);
    const inspected = (await inspectRes.json()) as {
      ok: boolean;
      session: { codingSessionId: string; turns: Array<{ turnIndex: number }> };
    };
    expect(inspected.ok).toBe(true);
    expect(inspected.session.codingSessionId).toBe(activeSessionId);
    expect(inspected.session.turns.map((t) => t.turnIndex)).toEqual([1, 2]);
  });

  test("Enforces Tier 3 confirmation gate on git push, renders Layer 4 ActionConfirmCard, and executes cleanly on Confirm & Run", async ({
    page,
  }) => {
    await openCleanApp(page, "tier3-gate");

    // 1. Start a real coding session in isolated repo
    const startRes = await page.request.post(`${ORIGIN}/api/coding-sessions`, {
      headers: apiHeaders(true),
      data: {
        targetDir: repoDir,
        instruction: "Prepare release helper change",
        title: "Release Push Guard",
        taskId: "e2e-coding-push",
        worktreeMode: "in-place",
      },
    });
    expect(startRes.status()).toBe(200);
    const started = (await startRes.json()) as CodingTurnDto;
    const codingSessionId = started.codingSessionId;

    // 2. Request a Tier 3 high-risk git push -> intercepted with requires_confirmation + real proposalId
    const pushRes = await page.request.post(
      `${ORIGIN}/api/coding-sessions/${encodeURIComponent(codingSessionId)}/send`,
      {
        headers: apiHeaders(true),
        data: {
          instruction: "Push branch changes to remote origin",
          command: "git push origin HEAD",
          taskId: "e2e-coding-push",
        },
      },
    );
    expect(pushRes.status()).toBe(200);
    const pushJson = (await pushRes.json()) as {
      ok: boolean;
      status: string;
      tier: number;
      pendingAction: { actionKind: string; command?: string };
      proposal: { proposalId: string; status: string };
      confirmCardPayload: {
        proposalId: string;
        title: string;
        summary: string;
        actionKind: string;
      };
    };
    expect(pushJson.ok).toBe(false);
    expect(pushJson.status).toBe("requires_confirmation");
    expect(pushJson.tier).toBe(3);
    expect(pushJson.pendingAction.actionKind).toBe("git_push");
    const proposalId = pushJson.proposal.proposalId;
    expect(proposalId).toMatch(/^prop_/);

    // 3. Render CodingSessionCard + Layer 4 ActionConfirmCard bound to the real proposalId
    const program = [
      `root = Canvas("Release Push Approval", [sessionCard, confirmCard], "Tier 3 engineering guardrail active", "warm-amber")`,
      `sessionCard = CodingSessionCard(${JSON.stringify(codingSessionId)}, "Release Push Guard", "codex", "gpt-5.4", "mini-repo", "main", false, "waiting_approval", 2, "Paused before remote git push.", [], "git push origin HEAD", ${JSON.stringify(proposalId)})`,
      `confirmCard = ActionConfirmCard(${JSON.stringify(proposalId)}, ${JSON.stringify(pushJson.confirmCardPayload.title)}, ${JSON.stringify(pushJson.confirmCardPayload.summary)}, [af1, af2], "git_push", "high", "Confirm & Push")`,
      `af1 = ActionField("codingSessionId", "Coding Session", ${JSON.stringify(codingSessionId)}, false, false)`,
      `af2 = ActionField("command", "Command", "git push origin HEAD", false, false)`,
    ].join("\n");

    await page.route("**/api/intent/stream**", async (route) => {
      const bodyRaw = route.request().postData() ?? "{}";
      let surfaceId = "e2e-coding-push";
      let runId = `run-push-${Date.now()}`;
      let baseRevision = 0;
      try {
        const parsed = JSON.parse(bodyRaw) as {
          stream?: { surfaceId?: string; runId?: string; baseRevision?: number };
        };
        if (parsed.stream?.surfaceId) surfaceId = parsed.stream.surfaceId;
        if (parsed.stream?.runId) runId = parsed.stream.runId;
        if (typeof parsed.stream?.baseRevision === "number") {
          baseRevision = parsed.stream.baseRevision;
        }
      } catch {
        /* ignore */
      }
      await route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        body: formatSseEvents([
          {
            type: "start",
            runId,
            surfaceId,
            baseRevision,
            seq: 1,
            mode: "create",
            provider: "codex",
          },
          {
            type: "text_delta",
            runId,
            surfaceId,
            baseRevision,
            seq: 2,
            delta: program,
          },
          {
            type: "commit",
            runId,
            surfaceId,
            baseRevision,
            seq: 3,
            openuiProgram: program,
            title: "Release Push Approval",
          },
        ]),
      });
    });

    const input = page.locator("[data-pa]").first();
    await input.fill("Push my changes to origin");
    await input.press("Enter");

    const confirmCardEl = page.locator(
      `[data-action-confirm-card="${proposalId}"]`,
    );
    await expect(confirmCardEl).toBeVisible({ timeout: 15_000 });
    await expect(confirmCardEl).toHaveAttribute("data-risk-level", "high");
    await expect(confirmCardEl).toContainText("git push origin HEAD");

    // 4. Approve on canvas -> executes confirmed action on live host and settles to approved
    await confirmCardEl.locator(`[data-action-approve="${proposalId}"]`).click();
    await expect(confirmCardEl).toHaveAttribute(
      "data-approval-status",
      "approved",
      { timeout: 15_000 },
    );

    // Verify LiveExecutionStage task runs recorded coding session progress steps
    const runsRes = await page.request.get(
      `${ORIGIN}/api/tasks/runs?taskId=e2e-coding-push`,
      { headers: apiHeaders(false) },
    );
    expect(runsRes.status()).toBe(200);
    const runsJson = (await runsRes.json()) as {
      runs: Array<{ activitySteps?: Array<{ id: string }> }>;
    };
    const steps = runsJson.runs.flatMap((r) => r.activitySteps ?? []);
    expect(steps.some((s) => s.id.includes(codingSessionId))).toBe(true);
  });
});
