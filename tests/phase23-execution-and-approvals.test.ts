import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  classifyActionPolicy,
  registerExecutionPolicyClassifier,
} from "../bridge/executionPolicy.ts";
import {
  registerHostActionDriver,
  resetMockCreatedIssues,
  TaskExecutionRegistry,
  TaskRunnerError,
} from "../bridge/taskRunner.ts";
import { BridgeConcurrencyScheduler } from "../bridge/concurrencyScheduler.ts";
import {
  readExecutionPolicyConfig,
  updateRuntimeSettings,
} from "../bridge/runtimeConfig.ts";
import { allowedTasksApi, isTasksApiUrl } from "../bridge/http.ts";
import {
  STATIC_OPENUI_SYSTEM_PREFIX,
  buildOpenUIPrompt,
} from "../bridge/openuiPrompt.ts";
import {
  UNAPP_COMPONENT_NAMES,
  UNAPP_MUTATION_TOOLS,
  unappSpecLibrary,
} from "../src/openui/spec.ts";
import { classifyStreamedOutput, getUnAppOpenUIParser } from "../src/openui/runtime.ts";
import {
  buildShareSnapshotPayload,
  generateShareSnapshotHtml,
} from "../src/shareSnapshot.ts";
import type { CanvasTask } from "../src/model.ts";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("Phase 23: 3-tier executionPolicy classification & security redlines", () => {
  const workspace = makeTempDir("unapp-p23-ws-");
  const outside = makeTempDir("unapp-p23-out-");
  try {
    writeFileSync(join(workspace, "existing.md"), "# Existing\n", "utf8");
    writeFileSync(join(outside, "secret.md"), "outside", "utf8");
    symlinkSync(join(outside, "secret.md"), join(workspace, "escape-link.md"));

    // Tier 0: Read & Research auto-allowed
    for (const readTool of ["weather", "web_search", "github", "local_files"]) {
      const v = classifyActionPolicy({
        toolName: readTool,
        args: { query: "test" },
        allowedLocalDirs: [workspace],
      });
      assert.equal(v.tier, 0);
      assert.equal(v.decision, "auto");
      assert.equal(v.requiresApproval, false);
    }

    // Tier 1 toggle OFF (default): new draft upgrades to Tier 2 confirm
    const vDefault = classifyActionPolicy({
      toolName: "local_files.save_file",
      args: { path: "notes/new-report.md", content: "# Report\n" },
      allowedLocalDirs: [workspace],
      settings: { allowScopedWorkspaceWrites: false },
    });
    assert.equal(vDefault.tier, 2);
    assert.equal(vDefault.decision, "confirm");
    assert.equal(vDefault.requiresApproval, true);

    // Tier 1 toggle ON: brand-new draft allowed as Tier 1 scoped
    const vScoped = classifyActionPolicy({
      toolName: "local_files.save_file",
      args: { path: "notes/new-report.md", content: "# Report\n" },
      allowedLocalDirs: [workspace],
      settings: { allowScopedWorkspaceWrites: true },
    });
    assert.equal(vScoped.tier, 1);
    assert.equal(vScoped.decision, "scoped");
    assert.equal(vScoped.requiresApproval, false);

    // Existing file overwrite ALWAYS stays Tier 2 confirm even when toggle is ON!
    const vOverwrite = classifyActionPolicy({
      toolName: "local_files.save_file",
      args: { path: "existing.md", content: "# Overwritten\n" },
      allowedLocalDirs: [workspace],
      settings: { allowScopedWorkspaceWrites: true },
    });
    assert.equal(vOverwrite.tier, 2);
    assert.equal(vOverwrite.decision, "confirm");
    assert.equal(vOverwrite.riskLevel, "high");
    assert.equal(vOverwrite.requiresApproval, true);

    // External mutations & future computer_use actions default to Tier 2 confirm
    for (const t2 of [
      "github.comment_issue",
      "github.create_issue",
      "webhook_post",
      "computer_use.click",
      "computer_use.type",
    ]) {
      const v = classifyActionPolicy({
        toolName: t2,
        args: { repo: "owner/repo", issueNumber: 1, body: "hi" },
        allowedLocalDirs: [workspace],
      });
      assert.equal(v.tier, 2, `${t2} should be Tier 2`);
      assert.equal(v.decision, "confirm");
      assert.equal(v.requiresApproval, true);
    }

    // Hard-blocked security redlines (sensitive files, traversal, symlink escape, unauth)
    const deniedCases = [
      { path: ".env" },
      { path: ".env.local" },
      { path: "~/.ssh/id_rsa" },
      { path: ".aws/credentials" },
      { path: ".gnupg/secring.gpg" },
      { path: "vault.key" },
      { path: "vault.enc.json" },
      { path: "companion-devices.json" },
      { path: "../outside.md" },
      { path: join(outside, "escape.md") },
      { path: "escape-link.md" },
    ];
    for (const badArgs of deniedCases) {
      const v = classifyActionPolicy({
        toolName: "local_files.save_file",
        args: { ...badArgs, content: "nope" },
        allowedLocalDirs: [workspace],
        settings: { allowScopedWorkspaceWrites: true },
      });
      assert.equal(v.tier, "deny", `Expected deny for ${badArgs.path}`);
      assert.equal(v.decision, "deny");
      assert.equal(v.requiresApproval, false);
    }

    const vUnauth = classifyActionPolicy({
      toolName: "local_files.save_file",
      args: { path: "safe.md", content: "hi" },
      allowedLocalDirs: [workspace],
      settings: { allowScopedWorkspaceWrites: true },
      originContext: { authenticated: false },
    });
    assert.equal(vUnauth.tier, "deny");

    // Phase 24 extensibility: custom policy classifier hook
    const unregister = registerExecutionPolicyClassifier((req) => {
      if (req.toolName === "computer_use.safe_focus") {
        return {
          tier: 1,
          decision: "scoped",
          family: "computer_use",
          actionKind: req.toolName,
          riskLevel: "normal",
          reason: "Custom safe focus rule",
          requiresApproval: false,
        };
      }
      return null;
    });
    try {
      const customV = classifyActionPolicy({
        toolName: "computer_use.safe_focus",
        allowedLocalDirs: [workspace],
      });
      assert.equal(customV.tier, 1);
      assert.equal(customV.family, "computer_use");
    } finally {
      unregister();
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("Phase 23: TaskExecutionRegistry non-starving approval releases BridgeConcurrencyScheduler slot", async () => {
  const scheduler = new BridgeConcurrencyScheduler({ maxConcurrentPerAgent: 4 });
  const registry = new TaskExecutionRegistry({ scheduler, proposalTtlMs: 60_000 });
  const workspace = makeTempDir("unapp-p23-conc-");
  try {
    // Task 1 acquires a scheduler slot and begins multi-step execution
    const lease1 = await scheduler.acquireSlot({
      agentKey: "codex",
      sessionKeys: ["task:t1"],
    });
    assert.equal(scheduler.getStats().activeByAgent.codex, 1);

    const run1 = registry.createRun({
      runId: "run-1",
      taskId: "t1",
      title: "Research & Save",
      steps: [
        { id: "s1", label: "Research specs", status: "done" },
        { id: "s2", label: "Save report", status: "pending" },
      ],
      lease: lease1,
      agentKey: "codex",
    });
    assert.equal(run1.status, "running");

    // Suspend Run 1 for human approval -> MUST release active scheduler slot immediately!
    const { proposal, run: waitingRun } = registry.suspendForApproval("run-1", {
      toolName: "local_files.save_file",
      actionKind: "local_files.save_file",
      family: "local_files",
      title: "Save comparison report",
      summary: "Save report to linked folder",
      riskLevel: "normal",
      fields: [
        { key: "path", label: "File path", value: "report.md", editable: true },
        { key: "content", label: "Content", value: "# Original", editable: true, multiline: true },
      ],
      args: { path: "report.md", content: "# Original" },
      allowedLocalDirs: [workspace],
      stepId: "s2",
    });

    assert.equal(waitingRun.status, "waiting_approval");
    assert.match(proposal.proposalId, /^prop_[A-Za-z0-9_-]{16,}$/);
    assert.equal(scheduler.getStats().activeByAgent.codex ?? 0, 0);
    assert.equal(scheduler.getStats().activeSessionKeys.length, 0);

    // 4 OTHER concurrent tasks can run simultaneously with ZERO waiting while Run 1 waits for human approval!
    const otherLeases = await Promise.all([
      scheduler.acquireSlot({ agentKey: "codex", sessionKeys: ["task:t2"] }),
      scheduler.acquireSlot({ agentKey: "codex", sessionKeys: ["task:t3"] }),
      scheduler.acquireSlot({ agentKey: "codex", sessionKeys: ["task:t4"] }),
      scheduler.acquireSlot({ agentKey: "codex", sessionKeys: ["task:t5"] }),
    ]);
    assert.equal(scheduler.getStats().activeByAgent.codex, 4);
    for (const l of otherLeases) {
      assert.equal(l.waited, false);
      l.release();
    }

    // Pause & resume while waiting_approval preserves pending proposal state cleanly
    const paused = await registry.controlRun("run-1", "pause");
    assert.equal(paused.status, "paused");
    const resumed = await registry.controlRun("run-1", "resume");
    assert.equal(resumed.status, "waiting_approval");

    // User edits filename and content inline before clicking Approve!
    const decided = await registry.decideApproval(proposal.proposalId, {
      decision: "approve",
      editedFields: {
        path: "reports/edited-report.md",
        content: "# Edited by Human\nConfirmed!\n",
      },
      allowedLocalDirs: [workspace],
    });
    assert.equal(decided.proposal.status, "approved");
    assert.equal(decided.run.status, "completed");
    assert.equal(decided.result?.path, "reports/edited-report.md");

    const diskPath = join(workspace, "reports/edited-report.md");
    assert.ok(existsSync(diskPath), "Approved edited file should be written to disk");
    assert.equal(readFileSync(diskPath, "utf8"), "# Edited by Human\nConfirmed!\n");

    // One-time proposal replay MUST fail with 409 proposal_already_settled
    await assert.rejects(
      () =>
        registry.decideApproval(proposal.proposalId, {
          decision: "approve",
          allowedLocalDirs: [workspace],
        }),
      (err: unknown) =>
        err instanceof TaskRunnerError &&
        err.code === "proposal_already_settled" &&
        err.status === 409,
    );
  } finally {
    registry.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("Phase 23: Host action drivers (append, rename, github mock, computer_use hook) & edited traversal defense", async () => {
  const registry = new TaskExecutionRegistry();
  const workspace = makeTempDir("unapp-p23-drivers-");
  resetMockCreatedIssues();
  try {
    // 1. Tier 1 scoped write executes immediately when toggle ON
    const immediate = await registry.submitMutation({
      taskId: "t-drivers",
      toolName: "local_files.save_file",
      args: { path: "draft.md", content: "Line 1\n" },
      allowedLocalDirs: [workspace],
      settings: { allowScopedWorkspaceWrites: true },
    });
    assert.equal(immediate.status, "executed");
    assert.equal(immediate.tier, 1);
    assert.equal(readFileSync(join(workspace, "draft.md"), "utf8"), "Line 1\n");

    // 2. Append requires Tier 2 approval
    const appendMut = await registry.submitMutation({
      taskId: "t-drivers",
      toolName: "local_files.append_file",
      args: { path: "draft.md", content: "Line 2" },
      allowedLocalDirs: [workspace],
      settings: { allowScopedWorkspaceWrites: true },
    });
    assert.equal(appendMut.status, "requires_approval");

    // User attempts to edit path to traversal during approval -> blocked 403!
    await assert.rejects(
      () =>
        registry.decideApproval(appendMut.proposal.proposalId, {
          decision: "approve",
          editedFields: { path: "../escape.md" },
          allowedLocalDirs: [workspace],
        }),
      (err: unknown) =>
        err instanceof TaskRunnerError &&
        err.code === "policy_denied" &&
        err.status === 403,
    );

    // Valid approval executes append
    const appended = await registry.decideApproval(appendMut.proposal.proposalId, {
      decision: "approve",
      allowedLocalDirs: [workspace],
    });
    assert.equal(appended.result?.status, "appended");
    assert.equal(
      readFileSync(join(workspace, "draft.md"), "utf8"),
      "Line 1\nLine 2\n",
    );

    // 3. Organize rename
    const renameMut = await registry.submitMutation({
      taskId: "t-drivers",
      toolName: "local_files.organize_rename",
      args: { fromPath: "draft.md", toPath: "archive/final.md" },
      allowedLocalDirs: [workspace],
    });
    assert.equal(renameMut.status, "requires_approval");
    const renamed = await registry.decideApproval(renameMut.proposal.proposalId, {
      decision: "approve",
      allowedLocalDirs: [workspace],
    });
    assert.equal(renamed.result?.toPath, "archive/final.md");
    assert.ok(existsSync(join(workspace, "archive/final.md")));

    // 4. GitHub comment & create issue (offline mock)
    const ghCreate = await registry.submitMutation({
      taskId: "t-gh",
      toolName: "github.create_issue",
      args: {
        repo: "mirthfulLee/UnApp",
        title: "Phase 23 test issue",
        body: "Initial body",
        mode: "mock",
      },
      allowedLocalDirs: [workspace],
    });
    assert.equal(ghCreate.status, "requires_approval");
    const ghRes = await registry.decideApproval(ghCreate.proposal.proposalId, {
      decision: "approve",
      editedFields: { title: "Edited issue title" },
    });
    assert.equal(ghRes.result?.status, "created");
    assert.equal(ghRes.result?.title, "Edited issue title");

    // 5. Phase 24 custom computer_use driver registration hook
    const unregDriver = registerHostActionDriver(
      "computer_use.",
      async (tool, args) => ({
        status: "simulated_ok",
        tool,
        target: args.target ?? "window",
      }),
    );
    try {
      const cuMut = await registry.submitMutation({
        taskId: "t-cu",
        toolName: "computer_use.click",
        args: { target: "Submit Button" },
        allowedLocalDirs: [workspace],
      });
      assert.equal(cuMut.status, "requires_approval");
      const cuDone = await registry.decideApproval(cuMut.proposal.proposalId, {
        decision: "approve",
      });
      assert.equal(cuDone.result?.status, "simulated_ok");
    } finally {
      unregDriver();
    }
  } finally {
    registry.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("Phase 23: Runtime config executionPolicy persistence & /api/tasks/* HTTP guards", () => {
  const cfgDir = makeTempDir("unapp-p23-cfg-");
  const cfgPath = join(cfgDir, "runtime.json");
  const env: NodeJS.ProcessEnv = { UNAPP_RUNTIME_CONFIG_PATH: cfgPath };
  try {
    // Defaults: scoped writes OFF, background multi-step tasks ON
    assert.deepEqual(readExecutionPolicyConfig(env), {
      allowScopedWorkspaceWrites: false,
      enableBackgroundMultiStepTasks: true,
    });

    updateRuntimeSettings(
      {
        executionPolicy: {
          allowScopedWorkspaceWrites: true,
          enableBackgroundMultiStepTasks: false,
        },
      },
      env,
    );
    assert.deepEqual(readExecutionPolicyConfig(env), {
      allowScopedWorkspaceWrites: true,
      enableBackgroundMultiStepTasks: false,
    });

    // HTTP route URL & same-origin guards
    assert.equal(isTasksApiUrl("/api/tasks/runs?taskId=task-1"), true);
    assert.equal(isTasksApiUrl("/api/tasks/runs/run_123/control"), true);
    assert.equal(isTasksApiUrl("/api/tasks/approvals/prop_abc123/decide"), true);
    assert.equal(isTasksApiUrl("/api/tasks/mutations"), true);
    assert.equal(isTasksApiUrl("/api/tasks/runs/../etc/passwd"), false);

    assert.equal(
      allowedTasksApi({
        url: "/api/tasks/runs?taskId=t1",
        method: "GET",
        headers: {
          host: "127.0.0.1:4217",
          "sec-fetch-site": "same-origin",
          "x-personal-agent": "1",
        },
      }),
      true,
    );
    // Cross-origin POST without headers must be rejected
    assert.equal(
      allowedTasksApi({
        url: "/api/tasks/mutations",
        method: "POST",
        headers: {
          host: "127.0.0.1:4217",
          origin: "https://evil.example",
          "content-type": "application/json",
          "content-length": "20",
        },
      }),
      false,
    );
  } finally {
    rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("Phase 23: Isomorphic OpenUI Layer 4 schema, proposal binding, prompt prefix & share snapshot sanitization", () => {
  // 1. Layer 4 components & mutation tools registered in isomorphic spec
  for (const comp of [
    "TaskProgress",
    "TaskStep",
    "ActionConfirmCard",
    "ActionField",
  ]) {
    assert.ok(UNAPP_COMPONENT_NAMES.has(comp), `Missing ${comp} in UNAPP_COMPONENT_NAMES`);
  }
  assert.ok(UNAPP_MUTATION_TOOLS.some((t) => t.name === "local_files.save_file"));
  assert.ok(UNAPP_MUTATION_TOOLS.some((t) => t.name === "github.comment_issue"));
  assert.ok(unappSpecLibrary.toSpec().components.TaskProgress);
  assert.ok(unappSpecLibrary.toSpec().components.ActionConfirmCard);

  // 2. Parse Layer 4 program + Mutation statement with 0 errors in Node
  const program = [
    'saveMut = Mutation("local_files.save_file", { path: "summary.md", content: "# Summary" })',
    'root = Canvas("Research & Save Report", [prog, confirm], "2 steps completed · waiting for confirmation", "ocean-indigo")',
    'prog = TaskProgress("Save Comparison Report", [s1, s2, s3], "waiting_approval", "run-demo-1", "Ready to save Markdown report.")',
    's1 = TaskStep("step-1", "Gather candidate specs", "done", "Collected 3 options", "1.2s")',
    's2 = TaskStep("step-2", "Synthesize Markdown summary", "done", "Drafted 42 lines", "0.8s")',
    's3 = TaskStep("step-3", "Save file to linked folder", "waiting_approval", "Waiting for your confirmation")',
    'confirm = ActionConfirmCard("placeholder-save-1", "Save Markdown Report", "Create summary.md inside your linked folder.", [f1, f2], "local_files.save_file", "normal", "Save file")',
    'f1 = ActionField("path", "File path", "summary.md", true, false)',
    'f2 = ActionField("content", "Markdown content", "# EV Summary\\nWinner: Model A", true, true)',
  ].join("\n");

  const parser = getUnAppOpenUIParser();
  const parsed = parser.parse(program);
  assert.ok(parsed.root, "Layer 4 program should parse with valid root");
  assert.equal(
    parsed.meta.errors.filter((e) => e.severity !== "warning").length,
    0,
    `Unexpected parse errors: ${JSON.stringify(parsed.meta.errors)}`,
  );

  // Classify incremental patch updating TaskProgress
  const patch = classifyStreamedOutput(
    'prog = TaskProgress("Done", [TaskStep("s1", "Saved", "done")], "completed")',
  );
  assert.equal(patch.kind, "openui");
  if (patch.kind === "openui") assert.equal(patch.isPatch, true);

  // 3. Server-side proposal binding replaces placeholder proposalId with cryptographic prop_...
  const registry = new TaskExecutionRegistry();
  const workspace = makeTempDir("unapp-p23-bind-");
  try {
    const bound = registry.bindOpenUIProgramProposals({
      taskId: "task-ev",
      runId: "run-ev-1",
      title: "Research & Save Report",
      openuiProgram: program,
      allowedLocalDirs: [workspace],
    });
    assert.equal(bound.proposals.length, 1);
    const liveProposalId = bound.proposals[0].proposalId;
    assert.match(liveProposalId, /^prop_[A-Za-z0-9_-]{16,}$/);
    assert.ok(!bound.openuiProgram.includes("placeholder-save-1"));
    assert.ok(bound.openuiProgram.includes(liveProposalId));

    // 4. Share snapshot sanitization strips live proposalId tokens & renders clean receipts
    const task: CanvasTask = {
      kind: "canvas",
      id: "task-ev",
      title: "Research & Save Report",
      input: "",
      note: "",
      mode: "openui",
      openuiProgram: bound.openuiProgram,
      openuiState: {
        __approvals: {
          [liveProposalId]: {
            status: "approved",
            decidedAt: "2026-12-29T12:00:00.000Z",
            summary: `Saved summary.md (token ${liveProposalId})`,
            title: "Save Markdown Report",
            fields: [
              { key: "path", label: "File path", value: "summary.md" },
            ],
          },
        },
      },
    };
    const payload = buildShareSnapshotPayload(task, { language: "en" });
    const html = generateShareSnapshotHtml(task, { language: "en" });
    assert.ok(!JSON.stringify(payload).includes(liveProposalId), "Live proposalId must be stripped from share payload");
    assert.ok(!html.includes(liveProposalId), "Live proposalId must be stripped from share HTML");
    assert.ok(
      payload.items.some((it) => it.badge === "Executed ✓"),
      "Executed receipt badge should appear in share snapshot",
    );
    assert.ok(
      payload.items.some((it) => it.title === "Save Comparison Report"),
      "TaskProgress block should appear in share snapshot",
    );
  } finally {
    registry.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }

  // 5. Prefix-cache stability & Layer 4 prompt inclusion
  assert.ok(STATIC_OPENUI_SYSTEM_PREFIX.includes("TaskProgress"));
  assert.ok(STATIC_OPENUI_SYSTEM_PREFIX.includes("ActionConfirmCard"));
  assert.ok(STATIC_OPENUI_SYSTEM_PREFIX.includes("local_files.save_file"));
  const p1 = buildOpenUIPrompt({
    text: "Save this comparison to my folder",
    lang: "en",
    today: "2026-12-29",
    provider: "codex",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
  });
  const p2 = buildOpenUIPrompt({
    text: "Compare two monitors",
    lang: "en",
    today: "2026-12-29",
    provider: "codex",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
  });
  assert.equal(p1.staticPrefix, p2.staticPrefix);
});
