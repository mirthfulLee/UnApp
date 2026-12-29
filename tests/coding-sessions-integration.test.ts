import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createParser } from "@openuidev/lang-core";
import {
  CODING_OPENUI_COMPONENT_NAMES,
  CODING_OPENUI_PROMPT_SPEC,
  UNAPP_COMPONENT_NAMES,
  UNAPP_COMPONENT_SPECS,
  unappLibraryJSONSchema,
} from "../src/openui/spec.ts";
import {
  buildShareSnapshotPayload,
  generateShareSnapshotHtml,
} from "../src/shareSnapshot.ts";
import type { CanvasTask, Task } from "../src/model.ts";
import { STATIC_OPENUI_SYSTEM_PREFIX } from "../bridge/openuiPrompt.ts";
import { humanizeToolName } from "../bridge/activityTranslator.ts";
import {
  buildBuiltinAppAccessMcpServerConfig,
  buildBuiltinCodingSessionsMcpServerConfig,
} from "../bridge/acp.ts";
import { startDesktopServer } from "../bridge/desktopServer.ts";

function initTempGitRepo(parentDir: string, name = "demo-repo"): string {
  const repoDir = join(parentDir, name);
  execFileSync("git", ["init", "-b", "main", repoDir], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.name", "UnApp Test"], {
    stdio: "ignore",
  });
  execFileSync(
    "git",
    ["-C", repoDir, "config", "user.email", "unapp-test@example.com"],
    { stdio: "ignore" },
  );
  writeFileSync(
    join(repoDir, "README.md"),
    "# Demo Repo\n\nInitial commit for coding session integration tests.\n",
    "utf8",
  );
  execFileSync("git", ["-C", repoDir, "add", "."], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "commit", "-m", "chore: initial commit"], {
    stdio: "ignore",
  });
  return repoDir;
}

test("Stage M1: OpenUI spec registers all 6 coding components, parses cleanly, and PA system prompt includes coding orchestration rules", () => {
  for (const name of CODING_OPENUI_COMPONENT_NAMES) {
    assert.ok(
      UNAPP_COMPONENT_NAMES.has(name),
      `Missing "${name}" in UNAPP_COMPONENT_NAMES`,
    );
    assert.ok(
      UNAPP_COMPONENT_SPECS.some((s) => s.name === name),
      `Missing "${name}" in UNAPP_COMPONENT_SPECS`,
    );
  }

  const parser = createParser(unappLibraryJSONSchema);
  const sampleProgram = [
    'root = Canvas("Implement Feature", [card, diff, tests], "Isolated git-worktree session", "clean-teal")',
    'card = CodingSessionCard("cs_test001", "Add computeSum", "codex", "gpt-5.4", "demo-repo", "unapp/test001", true, "completed", 1, "Added computeSum and passing tests.", [qa1])',
    'qa1 = CodingQuickAction("Run tests", "Run npm test", "test", false)',
    'diff = CodeDiffViewer([f1], "Changed Files", "1 file changed", 6, 0, 40, "cs_test001")',
    'f1 = CodeDiffFile("src/feature.ts", "A", 6, 0, "@@ -0,0 +1,3 @@\\n+export const sum = (a: number, b: number) => a + b;")',
    'tests = TestRunSummary([r1], "Checks", "All checks passed", "cs_test001")',
    'r1 = TestRunItem("npm test", "passed", 3, 3, 0, "0.2s", 200)',
  ].join("\n");

  const parsed = parser.parse(sampleProgram);
  const fatalErrors = parsed.meta.errors.filter((e) => e.severity !== "warning");
  assert.equal(fatalErrors.length, 0);
  assert.equal(parsed.root?.typeName, "Canvas");

  // PA system prompt includes coding orchestration guidance & CODING_OPENUI_PROMPT_SPEC
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /INDEPENDENT CODING AGENT ORCHESTRATION/i);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /coding_session_start/);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /coding_session_send/);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /git-worktree/);
  assert.ok(STATIC_OPENUI_SYSTEM_PREFIX.includes(CODING_OPENUI_PROMPT_SPEC));

  // Activity translator & ACP MCP config builders
  assert.equal(humanizeToolName("coding_session_start", "zh").kind, "tool");
  assert.equal(humanizeToolName("coding_session_send", "en").kind, "tool");
  assert.equal(humanizeToolName("coding_session_inspect", "zh").kind, "file");
  assert.equal(humanizeToolName("coding_session_list", "en").kind, "tool");
  assert.equal(humanizeToolName("coding_session_control", "zh").kind, "tool");

  const codingCfg = buildBuiltinCodingSessionsMcpServerConfig({
    url: "http://127.0.0.1:4555",
    token: "tok-coding",
    taskId: "task-coding-1",
    runId: "run-coding-1",
  });
  assert.equal(codingCfg.name, "unapp-coding-sessions");
  assert.equal(codingCfg.args[1], "coding-sessions");
  assert.ok(codingCfg.env.some((e) => e.name === "UNAPP_INTERNAL_BRIDGE_URL"));

  const unifiedCfg = buildBuiltinAppAccessMcpServerConfig({
    url: "http://127.0.0.1:4555",
    token: "tok-coding",
  });
  assert.equal(unifiedCfg.name, "unapp-app-access");
  assert.equal(unifiedCfg.args[1], "app-access");
});

test("Stage M1: Standalone HTML share snapshot sanitizes personal absolute paths to ~/... for coding canvases", () => {
  const fakeTask = {
    id: "task-coding-share",
    kind: "canvas",
    mode: "openui",
    title: "Refactor Parser",
    localDir: "/Users/alice/projects/my-repo",
    openuiProgram: [
      'root = Canvas("Refactor Parser", [card, diff, tests])',
      'card = CodingSessionCard("cs_share123", "Refactor Parser", "codex", "gpt-5.4", "/Users/alice/projects/my-repo", "unapp/share123", true, "completed", 2, "Fixed bug in /Users/alice/projects/my-repo/src/parser.ts and C:\\\\Users\\\\Bob\\\\notes\\\\spec.md")',
      'diff = CodeDiffViewer([f1], "Changed Files", "Updated /Users/alice/projects/my-repo/src/parser.ts", 12, 3)',
      'f1 = CodeDiffFile("/Users/alice/projects/my-repo/src/parser.ts", "M", 12, 3, "")',
      'tests = TestRunSummary([r1], "Test Checks", "Passed in /home/devuser/work/my-repo")',
      'r1 = TestRunItem("npm test", "passed", 10, 10, 0, "1.1s")',
    ].join("\n"),
    openuiState: {},
    createdAt: Date.now(),
    updatedAt: Date.now(),
  } as unknown as CanvasTask & Task;

  const payload = buildShareSnapshotPayload(fakeTask, { language: "en" });
  const html = generateShareSnapshotHtml(fakeTask, { language: "en" });

  // Zero personal home path leaks
  assert.ok(!html.includes("/Users/alice"), "macOS personal path must not leak");
  assert.ok(!html.includes("C:\\Users\\Bob"), "Windows personal path must not leak");
  assert.ok(!html.includes("/home/devuser"), "Linux personal path must not leak");

  // Rewritten to ~/... or repo-relative paths
  const serialized = JSON.stringify(payload);
  assert.ok(
    serialized.includes("~/notes/spec.md"),
    "Windows personal path should sanitize to ~/...",
  );
  assert.ok(
    serialized.includes("~/work/my-repo"),
    "Linux personal path should sanitize to ~/...",
  );
  assert.ok(
    serialized.includes("src/parser.ts"),
    "Repo path should collapse cleanly to project-relative path",
  );
  assert.ok(
    payload.items.some((it) => it.category === "Coding Session"),
    "Share payload should include CodingSessionCard summary",
  );
  assert.ok(
    payload.items.some((it) => it.category === "Code Diff"),
    "Share payload should include CodeDiffViewer summary",
  );
  assert.ok(
    payload.items.some((it) => it.category === "Test Results"),
    "Share payload should include TestRunSummary",
  );
});

test("Stage M1: Dedicated stdio MCP server `bridge/server.ts coding-sessions` registers and serves all 5 tools", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "unapp-coding-mcp-stdio-"));
  const client = new Client({ name: "coding-mcp-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("bridge/server.ts"), "coding-sessions"],
    cwd: process.cwd(),
    env: {
      ...process.env,
      UNAPP_CODING_SESSIONS_DIR: join(tempDir, "sessions"),
    },
    stderr: "ignore",
  });
  try {
    await client.connect(transport, { timeout: 10_000 });
    const list = await client.listTools(undefined, { timeout: 10_000 });
    const names = new Set(list.tools.map((t) => t.name));
    assert.deepEqual(
      Array.from(names).sort(),
      [
        "coding_session_control",
        "coding_session_inspect",
        "coding_session_list",
        "coding_session_send",
        "coding_session_start",
      ],
    );
    const listRes = await client.callTool({
      name: "coding_session_list",
      arguments: {},
    });
    const structured = listRes.structuredContent as Record<string, unknown>;
    assert.equal(structured.ok, true);
    assert.equal(structured.count, 0);
  } finally {
    await client.close().catch(() => {});
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Stage M1: Full HTTP /api/coding-sessions lifecycle, directory boundary enforcement, Turn 2 continuation, LiveExecutionStage sync & Tier 3 ActionConfirmCard approval", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "unapp-coding-host-int-"));
  const repoDir = initTempGitRepo(tempDir, "authorized-repo");
  const unauthorizedDir = initTempGitRepo(tempDir, "outside-repo");
  const runtimeCfgPath = join(tempDir, "runtime.json");
  writeFileSync(
    runtimeCfgPath,
    JSON.stringify({ allowedLocalDirs: [repoDir] }, null, 2),
    { encoding: "utf8", mode: 0o600 },
  );

  const prevEnv = {
    UNAPP_PORT: process.env.UNAPP_PORT,
    UNAPP_WORKSPACE_DB: process.env.UNAPP_WORKSPACE_DB,
    UNAPP_RUNTIME_CONFIG: process.env.UNAPP_RUNTIME_CONFIG,
    UNAPP_RUNTIME_CONFIG_PATH: process.env.UNAPP_RUNTIME_CONFIG_PATH,
    UNAPP_VAULT_DIR: process.env.UNAPP_VAULT_DIR,
    UNAPP_VAULT_DISABLE: process.env.UNAPP_VAULT_DISABLE,
    UNAPP_CODING_SESSION_MOCK: process.env.UNAPP_CODING_SESSION_MOCK,
    UNAPP_CODING_SESSIONS_DIR: process.env.UNAPP_CODING_SESSIONS_DIR,
  };

  process.env.UNAPP_WORKSPACE_DB = join(tempDir, "workspace.sqlite");
  process.env.UNAPP_RUNTIME_CONFIG = runtimeCfgPath;
  process.env.UNAPP_RUNTIME_CONFIG_PATH = runtimeCfgPath;
  process.env.UNAPP_VAULT_DIR = join(tempDir, "vault");
  process.env.UNAPP_VAULT_DISABLE = "1";
  process.env.UNAPP_CODING_SESSION_MOCK = "1";
  process.env.UNAPP_CODING_SESSIONS_DIR = join(tempDir, "coding-sessions");

  const handle = await startDesktopServer({
    host: "127.0.0.1",
    port: 0,
    staticDir: resolve("dist"),
  });
  process.env.UNAPP_PORT = String(handle.port);
  const baseUrl = handle.url;
  const headers = (json = false): Record<string, string> => ({
    ...(json ? { "Content-Type": "application/json" } : {}),
    Origin: baseUrl,
    "Sec-Fetch-Site": "same-origin",
    "X-Personal-Agent": "1",
  });

  try {
    // 1. Out-of-bounds repository must be rejected with HTTP 403 unauthorized_path
    const deniedRes = await fetch(`${baseUrl}/api/coding-sessions`, {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify({
        targetDir: unauthorizedDir,
        instruction: "Edit file outside authorized dir",
        taskId: "task-coding-int",
      }),
    });
    assert.equal(deniedRes.status, 403);
    const deniedJson = (await deniedRes.json()) as Record<string, unknown>;
    assert.equal(deniedJson.code, "unauthorized_path");

    // 2. Start Turn 1 in authorized repo using isolated git-worktree
    const startRes = await fetch(`${baseUrl}/api/coding-sessions`, {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify({
        targetDir: repoDir,
        instruction: "Implement computeSum utility and unit tests",
        title: "Implement Math Utilities",
        taskId: "task-coding-int",
        worktreeMode: "git-worktree",
      }),
    });
    assert.equal(startRes.status, 200);
    const turn1 = (await startRes.json()) as {
      ok: boolean;
      codingSessionId: string;
      turnIndex: number;
      status: string;
      worktreeMode: string;
      branchName: string | null;
      filesChanged: Array<{ path: string; status: string; additions: number }>;
      diffPreview: string;
      testSummary?: { passed: number; failed: number; total: number };
      backendSessionRef?: { sessionId: string } | null;
    };
    assert.equal(turn1.ok, true);
    assert.equal(turn1.turnIndex, 1);
    assert.equal(turn1.status, "completed");
    assert.equal(turn1.worktreeMode, "git-worktree");
    assert.ok(turn1.branchName?.startsWith("unapp/"));
    assert.ok(turn1.filesChanged.some((f) => f.path === "src/feature.ts"));
    assert.ok(turn1.diffPreview.includes("computeSum"));
    assert.equal(turn1.testSummary?.passed, 3);
    assert.ok(turn1.backendSessionRef?.sessionId);

    const codingSessionId = turn1.codingSessionId;
    const turn1BackendHandle = turn1.backendSessionRef!.sessionId;

    // Verify LiveExecutionStage activity steps synced into TaskExecutionRegistry
    const runsRes = await fetch(
      `${baseUrl}/api/tasks/runs?taskId=task-coding-int`,
      { headers: headers(false) },
    );
    assert.equal(runsRes.status, 200);
    const runsJson = (await runsRes.json()) as {
      runs: Array<{ activitySteps?: Array<{ id: string; title: string }> }>;
    };
    assert.ok(runsJson.runs.length >= 1);
    const allSteps = runsJson.runs.flatMap((r) => r.activitySteps ?? []);
    assert.ok(
      allSteps.some((s) => s.id.includes(codingSessionId)),
      "LiveExecutionStage activity steps must include coding session phases",
    );

    // 3. Turn 2 follow-up on the SAME codingSessionId
    const sendRes = await fetch(
      `${baseUrl}/api/coding-sessions/${encodeURIComponent(codingSessionId)}/send`,
      {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({
          instruction: "Add computeAverage helper reusing computeSum and expand tests",
          taskId: "task-coding-int",
        }),
      },
    );
    assert.equal(sendRes.status, 200);
    const turn2 = (await sendRes.json()) as typeof turn1 & { summary: string };
    assert.equal(turn2.ok, true);
    assert.equal(turn2.codingSessionId, codingSessionId);
    assert.equal(turn2.turnIndex, 2);
    assert.equal(
      turn2.backendSessionRef?.sessionId,
      turn1BackendHandle,
      "Turn 2 must reuse the exact same backend session handle",
    );
    assert.ok(turn2.diffPreview.includes("computeSum"));
    assert.ok(turn2.diffPreview.includes("computeAverage"));
    assert.equal(turn2.testSummary?.passed, 5);

    // 4. Inspect full file diff & list endpoint
    const inspectRes = await fetch(
      `${baseUrl}/api/coding-sessions/${encodeURIComponent(codingSessionId)}?filePath=src/feature.ts&includeFullDiff=1`,
      { headers: headers(false) },
    );
    assert.equal(inspectRes.status, 200);
    const inspected = (await inspectRes.json()) as {
      ok: boolean;
      session: { turns: unknown[] };
      fileDiff?: { path: string; diff: string };
    };
    assert.equal(inspected.ok, true);
    assert.equal(inspected.session.turns.length, 2);
    assert.equal(inspected.fileDiff?.path, "src/feature.ts");
    assert.ok(inspected.fileDiff?.diff.includes("computeAverage"));

    const listRes = await fetch(
      `${baseUrl}/api/coding-sessions?taskId=task-coding-int`,
      { headers: headers(false) },
    );
    assert.equal(listRes.status, 200);
    const listed = (await listRes.json()) as {
      ok: boolean;
      count: number;
      sessions: Array<{ codingSessionId: string; turnCount: number }>;
    };
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 1);
    assert.equal(listed.sessions[0].codingSessionId, codingSessionId);
    assert.equal(listed.sessions[0].turnCount, 2);

    // 5. Tier 3 gate: git push triggers requires_confirmation + TaskExecutionRegistry ActionConfirmCard proposal
    const pushRes = await fetch(
      `${baseUrl}/api/coding-sessions/${encodeURIComponent(codingSessionId)}/send`,
      {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({
          instruction: "Push this branch to origin",
          command: "git push origin HEAD",
          taskId: "task-coding-int",
        }),
      },
    );
    assert.equal(pushRes.status, 200);
    const pushJson = (await pushRes.json()) as {
      ok: boolean;
      status: string;
      tier: number;
      pendingAction?: { actionKind: string; confirmationToken: string };
      proposal?: { proposalId: string; status: string };
      confirmCardPayload?: { proposalId: string; actionKind: string };
    };
    assert.equal(pushJson.ok, false);
    assert.equal(pushJson.status, "requires_confirmation");
    assert.equal(pushJson.tier, 3);
    assert.equal(pushJson.pendingAction?.actionKind, "git_push");
    assert.ok(pushJson.proposal?.proposalId?.startsWith("prop_"));
    assert.equal(
      pushJson.confirmCardPayload?.proposalId,
      pushJson.proposal?.proposalId,
    );

    // Approve via Layer 4 ActionConfirmCard endpoint -> executes confirmed action cleanly
    const approveRes = await fetch(
      `${baseUrl}/api/tasks/approvals/${encodeURIComponent(pushJson.proposal!.proposalId)}/decide`,
      {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ decision: "approve" }),
      },
    );
    assert.equal(approveRes.status, 200);
    const approvedJson = (await approveRes.json()) as {
      proposal: { status: string };
      result?: { ok: boolean; codingSessionId: string };
    };
    assert.equal(approvedJson.proposal.status, "approved");
    assert.equal(approvedJson.result?.ok, true);
    assert.equal(approvedJson.result?.codingSessionId, codingSessionId);

    // 6. Safe worktree cleanup protects uncommitted edits unless force=true
    const cleanBlockedRes = await fetch(
      `${baseUrl}/api/coding-sessions/${encodeURIComponent(codingSessionId)}/control`,
      {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ action: "cleanup_worktree" }),
      },
    );
    assert.equal(cleanBlockedRes.status, 200);
    const cleanBlocked = (await cleanBlockedRes.json()) as {
      blocked: boolean;
      cleaned: boolean;
    };
    assert.equal(cleanBlocked.blocked, true);
    assert.equal(cleanBlocked.cleaned, false);

    const cleanForceRes = await fetch(
      `${baseUrl}/api/coding-sessions/${encodeURIComponent(codingSessionId)}/control`,
      {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({
          action: "cleanup_worktree",
          force: true,
          deleteBranch: true,
        }),
      },
    );
    assert.equal(cleanForceRes.status, 200);
    const cleanForce = (await cleanForceRes.json()) as {
      ok: boolean;
      cleaned: boolean;
      branchDeleted: boolean;
    };
    assert.equal(cleanForce.ok, true);
    assert.equal(cleanForce.cleaned, true);
    assert.equal(cleanForce.branchDeleted, true);
  } finally {
    await handle.close();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tempDir, { recursive: true, force: true });
  }
});
