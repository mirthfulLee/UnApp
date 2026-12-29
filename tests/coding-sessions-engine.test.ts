import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  BackendSessionInvalidError,
  CODING_SESSION_MCP_TOOL_NAMES,
  CodingActionGuard,
  CodingSessionError,
  CodingSessionManager,
  CodingSessionMcpExecutor,
  CodingSessionStore,
  buildRehydrationPrompt,
  createCodingSessionMcpServer,
  extractDiffSnapshot,
  validateProjectDirectory,
  type CodingAgentBackendRunner,
  type CodingAgentRunOutput,
  type CodingAgentRunRequest,
  type CodingProgressEvent,
} from "../bridge/codingSessions/index.ts";

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createTempGitRepo(rootDir: string, name = "sample-repo"): {
  repoDir: string;
  baseCommit: string;
} {
  const repoDir = join(rootDir, name);
  mkdirSync(join(repoDir, "src"), { recursive: true });
  gitSync(repoDir, ["init", "-b", "main"]);
  gitSync(repoDir, ["config", "user.name", "UnApp Test"]);
  gitSync(repoDir, ["config", "user.email", "test@unapp.local"]);

  writeFileSync(
    join(repoDir, "README.md"),
    "# Sample Repo\nInitial line\n",
    "utf8",
  );
  writeFileSync(
    join(repoDir, "src", "calc.ts"),
    [
      "export function add(a: number, b: number): number {",
      "  return a - b; // intentional bug",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(repoDir, "src", "legacy.ts"),
    "export const legacy = true;\n",
    "utf8",
  );

  gitSync(repoDir, ["add", "."]);
  gitSync(repoDir, ["commit", "-m", "chore: initial commit"]);
  const baseCommit = gitSync(repoDir, ["rev-parse", "HEAD"]);
  return { repoDir: realpathSync(repoDir), baseCommit };
}

function makeTempFixture(prefix = "unapp-coding-sessions-"): {
  root: string;
  dataDir: string;
  cleanup: () => void;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const dataDir = join(root, "unapp-data");
  mkdirSync(dataDir, { recursive: true });
  return {
    root,
    dataDir,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

class ScriptedCodingRunner implements CodingAgentBackendRunner {
  readonly calls: CodingAgentRunRequest[] = [];
  private readonly handler: (
    req: CodingAgentRunRequest,
  ) => Promise<CodingAgentRunOutput>;
  readonly stoppedSessions: string[] = [];

  constructor(
    handler: (req: CodingAgentRunRequest) => Promise<CodingAgentRunOutput>,
  ) {
    this.handler = handler;
  }

  async runTurn(req: CodingAgentRunRequest): Promise<CodingAgentRunOutput> {
    this.calls.push(req);
    return this.handler(req);
  }

  async stopSession(codingSessionId: string): Promise<void> {
    this.stoppedSessions.push(codingSessionId);
  }
}

test("1. coding_session_start supports both in-place and git-worktree modes + directory boundary guard", async () => {
  const fx = makeTempFixture();
  try {
    const { repoDir, baseCommit } = createTempGitRepo(fx.root, "repo-modes");
    const unauthorizedDir = join(fx.root, "other-unlinked-dir");
    mkdirSync(unauthorizedDir, { recursive: true });

    // Sensitive path & unauthorized directory validation
    assert.throws(
      () => validateProjectDirectory("/etc", { tempDir: tmpdir() }),
      (err: unknown) =>
        err instanceof CodingSessionError && err.code === "sensitive_path",
    );
    const sshDir = join(homedir(), ".ssh");
    if (existsSync(sshDir)) {
      assert.throws(
        () => validateProjectDirectory(sshDir, { tempDir: tmpdir() }),
        (err: unknown) =>
          err instanceof CodingSessionError && err.code === "sensitive_path",
      );
    }
    assert.throws(
      () =>
        validateProjectDirectory(unauthorizedDir, {
          allowedLocalDirs: [repoDir],
          tempDir: tmpdir(),
        }),
      (err: unknown) =>
        err instanceof CodingSessionError && err.code === "unauthorized_path",
    );

    const progressEvents: CodingProgressEvent[] = [];
    const runner = new ScriptedCodingRunner(async (req) => {
      req.onProgress?.({
        phase: "agent_running",
        message: `Fixing add() in ${req.cwd}`,
        currentFile: "src/calc.ts",
      });
      writeFileSync(
        join(req.cwd, "src", "calc.ts"),
        [
          "export function add(a: number, b: number): number {",
          "  return a + b;",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
      return {
        summary: `Fixed add() bug in ${req.worktreeMode} workspace.`,
        backendSessionRef: {
          agentId: req.agentId,
          sessionId: `thread_${req.codingSessionId}`,
          transport: "custom",
          updatedAt: new Date().toISOString(),
        },
        commandsRun: [
          {
            command: "node --test",
            exitCode: 0,
            stdoutSummary: "# pass 4\n# fail 0\n# skipped 0",
          },
        ],
      };
    });

    const executor = new CodingSessionMcpExecutor({
      managerOptions: {
        dataDir: fx.dataDir,
        allowedLocalDirs: [repoDir],
        runner,
        defaultAgentId: "codex",
        onEvent: (ev) => progressEvents.push(ev),
      },
    });

    try {
      // (a) git-worktree mode: must isolate into <dataDir>/coding-worktrees/<id> without touching main repo
      const wtRes = await executor.executeTool("coding_session_start", {
        targetDir: repoDir,
        instruction: "Fix the bug in src/calc.ts",
        taskId: "task-alpha",
        worktreeMode: "git-worktree",
      });
      assert.equal(wtRes.isError, undefined);
      const wtData = wtRes.structuredContent!;
      assert.equal(wtData.ok, true);
      assert.equal(wtData.worktreeMode, "git-worktree");
      assert.match(String(wtData.branchName), /^unapp\/task-/);
      assert.ok(
        String(wtData.worktreePath).startsWith(
          join(fx.dataDir, "coding-worktrees"),
        ),
        "worktreePath must live under managed <dataDir>/coding-worktrees",
      );
      assert.notEqual(wtData.cwd, repoDir);
      // Verify main repo was NOT modified by worktree session!
      assert.match(
        readFileSync(join(repoDir, "src", "calc.ts"), "utf8"),
        /return a - b;/,
      );
      // Verify baseCommit recorded in persisted record
      const wtSession = executor.manager.getSession(
        String(wtData.codingSessionId),
      );
      assert.equal(wtSession?.baseCommit, baseCommit);

      // (b) in-place mode: edits directly inside repoDir
      const inPlaceRes = await executor.executeTool("coding_session_start", {
        targetDir: repoDir,
        instruction: "Fix the bug in src/calc.ts in place",
        taskId: "task-alpha",
        worktreeMode: "in-place",
      });
      assert.equal(inPlaceRes.isError, undefined);
      const inPlaceData = inPlaceRes.structuredContent!;
      assert.equal(inPlaceData.worktreeMode, "in-place");
      assert.equal(inPlaceData.worktreePath, null);
      assert.equal(inPlaceData.cwd, repoDir);
      assert.match(
        readFileSync(join(repoDir, "src", "calc.ts"), "utf8"),
        /return a \+ b;/,
      );

      // Verify progress events emitted
      assert.ok(progressEvents.some((e) => e.phase === "worktree_ready"));
      assert.ok(progressEvents.some((e) => e.currentFile === "src/calc.ts"));
      assert.ok(progressEvents.some((e) => e.phase === "completed"));

      // Verify coding_session_list lists both sessions under task-alpha
      const listRes = await executor.executeTool("coding_session_list", {
        taskId: "task-alpha",
      });
      assert.equal(listRes.structuredContent?.count, 2);
    } finally {
      await executor.manager.dispose();
    }
  } finally {
    fx.cleanup();
  }
});

test("2. Diff extractor accurately captures M/A/D files, additions/deletions, bounded diffPreview, and per-file inspect", async () => {
  const fx = makeTempFixture();
  try {
    const { repoDir } = createTempGitRepo(fx.root, "repo-diff");

    const runner = new ScriptedCodingRunner(async (req) => {
      // Modify existing file (+2, -1)
      writeFileSync(
        join(req.cwd, "src", "calc.ts"),
        [
          "export function add(a: number, b: number): number {",
          "  // fixed addition",
          "  return a + b;",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
      // Create new untracked file (+3)
      writeFileSync(
        join(req.cwd, "src", "mul.ts"),
        [
          "export function mul(a: number, b: number): number {",
          "  return a * b;",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
      // Create a large untracked file to trigger preview truncation
      const bigLines = Array.from(
        { length: 220 },
        (_, i) => `export const line_${i} = "${"x".repeat(40)}";`,
      ).join("\n");
      writeFileSync(join(req.cwd, "src", "generated.ts"), bigLines + "\n", "utf8");
      // Delete existing file (-1)
      rmSync(join(req.cwd, "src", "legacy.ts"));

      return {
        summary: "Updated calc.ts, added mul.ts & generated.ts, removed legacy.ts.",
        backendSessionRef: {
          agentId: "codex",
          sessionId: "thr_diff_1",
          transport: "codex-app-server",
          updatedAt: new Date().toISOString(),
        },
        commandsRun: [
          {
            command: "npm test",
            exitCode: 0,
            stdoutSummary: "12 passed, 0 failed, 1 skipped",
          },
        ],
        openQuestions: ["Should generated.ts be gitignored?"],
      };
    });

    const executor = new CodingSessionMcpExecutor({
      managerOptions: {
        dataDir: fx.dataDir,
        allowedLocalDirs: [repoDir],
        runner,
      },
    });

    try {
      const startRes = await executor.executeTool("coding_session_start", {
        targetDir: repoDir,
        instruction: "Refactor math helpers",
        worktreeMode: "git-worktree",
      });
      const data = startRes.structuredContent!;
      const filesChanged = data.filesChanged as Array<{
        path: string;
        status: string;
        additions: number;
        deletions: number;
      }>;

      const calc = filesChanged.find((f) => f.path === "src/calc.ts");
      const mul = filesChanged.find((f) => f.path === "src/mul.ts");
      const legacy = filesChanged.find((f) => f.path === "src/legacy.ts");
      const generated = filesChanged.find((f) => f.path === "src/generated.ts");

      assert.deepEqual(
        {
          status: calc?.status,
          additions: calc?.additions,
          deletions: calc?.deletions,
        },
        { status: "M", additions: 2, deletions: 1 },
      );
      assert.deepEqual(
        {
          status: mul?.status,
          additions: mul?.additions,
          deletions: mul?.deletions,
        },
        { status: "A", additions: 3, deletions: 0 },
      );
      assert.deepEqual(
        {
          status: legacy?.status,
          additions: legacy?.additions,
          deletions: legacy?.deletions,
        },
        { status: "D", additions: 0, deletions: 1 },
      );
      assert.equal(generated?.status, "A");
      assert.equal(generated?.additions, 220);

      // Diff preview should be bounded & flagged truncated due to generated.ts
      assert.equal(data.diffTruncated, true);
      assert.match(String(data.diffPreview), /truncated/i);
      assert.match(String(data.diffPreview), /\+  return a \+ b;/);
      assert.deepEqual(data.testSummary, {
        passed: 12,
        failed: 0,
        skipped: 1,
        total: 13,
        rawSummary: "npm test",
      });
      assert.deepEqual(data.openQuestions, ["Should generated.ts be gitignored?"]);

      // Inspect full diff of a specific file via coding_session_inspect
      const inspectRes = await executor.executeTool("coding_session_inspect", {
        codingSessionId: String(data.codingSessionId),
        filePath: "src/mul.ts",
      });
      assert.equal(inspectRes.isError, undefined);
      const fileDiff = inspectRes.structuredContent?.fileDiff as {
        path: string;
        diff: string;
        truncated: boolean;
      };
      assert.equal(fileDiff.path, "src/mul.ts");
      assert.match(fileDiff.diff, /\+export function mul/);
      assert.equal(fileDiff.truncated, false);

      // Direct extractDiffSnapshot sanity check with tiny limit
      const tinySnap = await extractDiffSnapshot(String(data.cwd), {
        maxDiffChars: 600,
        maxFileDiffChars: 300,
      });
      assert.equal(tinySnap.diffTruncated, true);
    } finally {
      await executor.manager.dispose();
    }
  } finally {
    fx.cleanup();
  }
});

test("3. Multi-turn coding_session_send reuses same codingSessionId & backendSessionRef and seamlessly rehydrates after restart/expiry", async () => {
  const fx = makeTempFixture();
  try {
    const { repoDir } = createTempGitRepo(fx.root, "repo-stateful");
    const dbPath = join(fx.dataDir, "coding-sessions.sqlite");
    const jsonFallbackPath = join(fx.dataDir, "coding-sessions.json");

    // Live in-memory backend thread table (simulating Codex/Claude/ACP daemon state)
    const liveBackendThreads = new Set<string>();
    let threadSeq = 0;

    const createRunner = () =>
      new ScriptedCodingRunner(async (req) => {
        if (req.resumeBackendSessionRef) {
          const id = req.resumeBackendSessionRef.sessionId;
          if (!liveBackendThreads.has(id)) {
            throw new BackendSessionInvalidError(
              `Backend daemon restarted; thread ${id} no longer exists`,
              id,
            );
          }
          // Reuse existing live handle!
          if (req.turnIndex === 2) {
            writeFileSync(
              join(req.cwd, "src", "calc.ts"),
              "export const add = (a: number, b: number) => a + b;\nexport const sub = (a: number, b: number) => a - b;\n",
              "utf8",
            );
          }
          return {
            summary: `Turn ${req.turnIndex} resumed same thread ${id}: ${req.instruction}`,
            backendSessionRef: {
              ...req.resumeBackendSessionRef,
              updatedAt: new Date().toISOString(),
              resumedCount: (req.resumeBackendSessionRef.resumedCount ?? 0) + 1,
            },
          };
        }

        // Start fresh thread (Turn 1 OR Rehydrated turn)
        const newId = `backend_thr_${++threadSeq}`;
        liveBackendThreads.add(newId);
        if (req.turnIndex === 1) {
          writeFileSync(
            join(req.cwd, "src", "calc.ts"),
            "export const add = (a: number, b: number) => a + b;\n",
            "utf8",
          );
        } else if (req.continuationContext) {
          // Verify rehydration prompt carries prior turn summaries & diff stat!
          const prompt = buildRehydrationPrompt(
            req.continuationContext,
            req.instruction,
          );
          assert.match(prompt, /Turn 1/);
          assert.match(prompt, /Turn 2/);
          assert.match(prompt, /src\/calc\.ts/);
          writeFileSync(
            join(req.cwd, "src", "calc.ts"),
            "export const add = (a: number, b: number) => a + b;\nexport const sub = (a: number, b: number) => a - b;\nexport const div = (a: number, b: number) => a / b;\n",
            "utf8",
          );
        }
        return {
          summary: req.continuationContext
            ? `Rehydrated on ${newId} with ${req.continuationContext.previousTurns.length} prior turns`
            : `Started fresh thread ${newId}`,
          backendSessionRef: {
            agentId: req.agentId,
            sessionId: newId,
            transport: "codex-app-server",
            updatedAt: new Date().toISOString(),
            resumedCount: 0,
          },
          rehydrated: Boolean(req.continuationContext),
        };
      });

    // Instance 1: Turn 1 (start) + Turn 2 (send -> same handle)
    const runner1 = createRunner();
    const store1 = new CodingSessionStore({ dbPath, jsonFallbackPath });
    const manager1 = new CodingSessionManager({
      store: store1,
      dataDir: fx.dataDir,
      allowedLocalDirs: [repoDir],
      runner: runner1,
    });
    const exec1 = new CodingSessionMcpExecutor({ manager: manager1 });

    const turn1 = await exec1.executeTool("coding_session_start", {
      targetDir: repoDir,
      instruction: "Fix add() in src/calc.ts",
      worktreeMode: "git-worktree",
      taskId: "task-rehydrate",
    });
    const sessionId = String(turn1.structuredContent!.codingSessionId);
    const firstBackendRef = turn1.structuredContent!
      .backendSessionRef as { sessionId: string };
    assert.equal(firstBackendRef.sessionId, "backend_thr_1");
    assert.equal(turn1.structuredContent!.rehydrated, false);

    // First coding_session_send -> hits exact same codingSessionId & backend_thr_1!
    const turn2 = await exec1.executeTool("coding_session_send", {
      codingSessionId: sessionId,
      instruction: "Also add sub() helper",
    });
    assert.equal(turn2.structuredContent!.codingSessionId, sessionId);
    assert.equal(turn2.structuredContent!.turnIndex, 2);
    assert.equal(
      (turn2.structuredContent!.backendSessionRef as { sessionId: string })
        .sessionId,
      "backend_thr_1",
    );
    assert.equal(turn2.structuredContent!.rehydrated, false);

    // Simulate full server & backend daemon restart: close store1, clear liveBackendThreads!
    await manager1.dispose();
    store1.close();
    liveBackendThreads.clear();

    // Instance 2: reopen from persisted SQLite store
    const runner2 = createRunner();
    const store2 = new CodingSessionStore({ dbPath });
    const manager2 = new CodingSessionManager({
      store: store2,
      dataDir: fx.dataDir,
      allowedLocalDirs: [repoDir],
      runner: runner2,
    });
    const exec2 = new CodingSessionMcpExecutor({ manager: manager2 });

    try {
      // Persisted session must still be visible after restart
      const persisted = manager2.getSession(sessionId);
      assert.ok(persisted);
      assert.equal(persisted.turns.length, 2);
      assert.equal(persisted.backendSessionRef?.sessionId, "backend_thr_1");

      // Second coding_session_send after daemon crash:
      // 1) First tries backend_thr_1 -> BackendSessionInvalidError
      // 2) Automatically rebuilds with full saved history & current git diff -> backend_thr_2!
      const turn3 = await exec2.executeTool("coding_session_send", {
        codingSessionId: sessionId,
        instruction: "Now add div() helper too",
      });
      assert.equal(turn3.isError, undefined);
      assert.equal(turn3.structuredContent!.codingSessionId, sessionId);
      assert.equal(turn3.structuredContent!.turnIndex, 3);
      assert.equal(turn3.structuredContent!.rehydrated, true);
      assert.equal(
        (turn3.structuredContent!.backendSessionRef as { sessionId: string })
          .sessionId,
        "backend_thr_2",
      );
      // Runner2 should have been called twice: first failed resume, second rehydrated with context
      assert.equal(runner2.calls.length, 2);
      assert.equal(
        runner2.calls[0].resumeBackendSessionRef?.sessionId,
        "backend_thr_1",
      );
      assert.equal(runner2.calls[1].resumeBackendSessionRef, null);
      assert.equal(runner2.calls[1].continuationContext?.previousTurns.length, 2);
      assert.ok(
        runner2.calls[1].continuationContext?.currentFilesChanged.includes(
          "src/calc.ts",
        ),
      );

      // Follow-up Turn 4 now seamlessly reuses backend_thr_2 without rehydrating!
      const turn4 = await exec2.executeTool("coding_session_send", {
        codingSessionId: sessionId,
        instruction: "Verify all exports",
      });
      assert.equal(turn4.structuredContent!.turnIndex, 4);
      assert.equal(turn4.structuredContent!.rehydrated, false);
      assert.equal(
        (turn4.structuredContent!.backendSessionRef as { sessionId: string })
          .sessionId,
        "backend_thr_2",
      );
    } finally {
      await manager2.dispose();
      store2.close();
    }
  } finally {
    fx.cleanup();
  }
});

test("4. Two distinct codingSessionIds run in true parallel while same codingSessionId serializes safely + stopSession aborts", async () => {
  const fx = makeTempFixture();
  try {
    const { repoDir } = createTempGitRepo(fx.root, "repo-concurrency");

    let inFlight = 0;
    let peakInFlight = 0;
    let releaseBoth!: () => void;
    let notifyEntered: () => void = () => {};
    let entered = 0;
    const bothEntered = new Promise<void>((resolve) => {
      notifyEntered = () => {
        entered += 1;
        if (entered === 2) resolve();
      };
    });
    const gate = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });

    const sameSessionOrder: string[] = [];

    const runner = new ScriptedCodingRunner(async (req) => {
      if (req.instruction.startsWith("PARALLEL:")) {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        notifyEntered();
        await gate;
        inFlight -= 1;
      } else if (req.instruction.startsWith("SERIAL:")) {
        sameSessionOrder.push(`start:${req.instruction}`);
        await new Promise((r) => setTimeout(r, 40));
        sameSessionOrder.push(`end:${req.instruction}`);
      } else if (req.instruction === "LONG_RUNNING_TASK") {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 10_000);
          req.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new CodingSessionError("aborted", "Aborted by stopSession"));
            },
            { once: true },
          );
        });
      }
      return {
        summary: `Done: ${req.instruction}`,
        backendSessionRef: {
          agentId: req.agentId,
          sessionId: req.resumeBackendSessionRef?.sessionId ?? `thr_${req.codingSessionId}`,
          transport: "custom",
          updatedAt: new Date().toISOString(),
        },
      };
    });

    const manager = new CodingSessionManager({
      dataDir: fx.dataDir,
      allowedLocalDirs: [repoDir],
      runner,
      maxConcurrentSessions: 4,
    });

    try {
      // Launch two different sessions simultaneously
      const p1 = manager.startSession({
        targetDir: repoDir,
        instruction: "PARALLEL: session A",
        worktreeMode: "git-worktree",
      });
      const p2 = manager.startSession({
        targetDir: repoDir,
        instruction: "PARALLEL: session B",
        worktreeMode: "git-worktree",
      });

      // Wait until BOTH are simultaneously inside runner.runTurn (proves true parallelism!)
      await Promise.race([
        bothEntered,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Parallel sessions did not overlap")), 4000),
        ),
      ]);
      assert.equal(peakInFlight, 2);
      releaseBoth();

      const [r1, r2] = await Promise.all([p1, p2]);
      assert.notEqual(r1.codingSessionId, r2.codingSessionId);
      assert.equal(r1.status, "completed");
      assert.equal(r2.status, "completed");

      // Same session receiving two concurrent follow-ups MUST serialize in FIFO order
      const s1 = manager.sendInstruction(r1.codingSessionId, "SERIAL: first");
      const s2 = manager.sendInstruction(r1.codingSessionId, "SERIAL: second");
      await Promise.all([s1, s2]);
      assert.deepEqual(sameSessionOrder, [
        "start:SERIAL: first",
        "end:SERIAL: first",
        "start:SERIAL: second",
        "end:SERIAL: second",
      ]);

      // AbortController via stopSession
      const longTurnPromise = manager.sendInstruction(
        r2.codingSessionId,
        "LONG_RUNNING_TASK",
      );
      await new Promise((r) => setTimeout(r, 30));
      const stopRes = await manager.stopSession(r2.codingSessionId);
      assert.equal(stopRes.status, "stopped");
      assert.equal(stopRes.wasRunning, true);
      const longTurnRes = await longTurnPromise;
      assert.equal(longTurnRes.status, "stopped");
      assert.ok(runner.stoppedSessions.includes(r2.codingSessionId));
    } finally {
      await manager.dispose();
    }
  } finally {
    fx.cleanup();
  }
});

test("5. CodingActionGuard intercepts Tier 3 actions (git push, git reset --hard, gh pr, out-of-bounds) and allows after valid confirmation", async () => {
  const fx = makeTempFixture();
  try {
    const { repoDir } = createTempGitRepo(fx.root, "repo-guard");
    const outsidePath = join(fx.root, "outside-sibling.txt");
    const guard = new CodingActionGuard({ tempDir: tmpdir() });

    // Tier 1/2 local dev ops are auto-allowed inside cwd
    const safeTest = guard.evaluate({
      codingSessionId: "cs_guard",
      cwd: repoDir,
      command: "npm test",
    });
    assert.equal(safeTest.allowed, true);
    const safeCommit = guard.evaluate({
      codingSessionId: "cs_guard",
      cwd: repoDir,
      command: "git status && git diff && git commit -m 'feat: local'",
    });
    assert.equal(safeCommit.allowed, true);
    const safeInsideWrite = guard.evaluate({
      codingSessionId: "cs_guard",
      cwd: repoDir,
      targetPath: "src/new-helper.ts",
      operation: "write",
    });
    assert.equal(safeInsideWrite.allowed, true);

    // Tier 3 matrix: 100% intercepted without confirmation credentials
    const dangerousCases = [
      { command: "git push origin main", expectedKind: "git_push" },
      { command: "git reset --hard HEAD~1", expectedKind: "git_reset_hard" },
      { command: "git clean -fdx", expectedKind: "git_clean" },
      { command: "git branch -D feature/old", expectedKind: "git_branch_force_delete" },
      { command: "gh pr create --title 'Ship it'", expectedKind: "gh_pr_action" },
      { command: "npm publish --access public", expectedKind: "package_publish" },
      { targetPath: outsidePath, operation: "write" as const, expectedKind: "out_of_bounds_write" },
      { targetPath: "../outside-escape.txt", operation: "write" as const, expectedKind: "out_of_bounds_write" },
    ];

    for (const tc of dangerousCases) {
      const blocked = guard.evaluate({
        codingSessionId: "cs_guard",
        cwd: repoDir,
        command: tc.command,
        targetPath: tc.targetPath,
        operation: tc.operation,
      });
      assert.equal(blocked.allowed, false, `Expected blocked for ${tc.expectedKind}`);
      assert.equal(blocked.status, "requires_confirmation");
      assert.equal(blocked.tier, 3);
      assert.equal(blocked.actionKind, tc.expectedKind);
      assert.equal(blocked.confirmCardPayload.kind, "ActionConfirmCard");
      assert.ok(blocked.pendingAction.confirmationToken.startsWith("cac_"));

      // Wrong token MUST still be rejected
      const wrongToken = guard.evaluate({
        codingSessionId: "cs_guard",
        cwd: repoDir,
        command: tc.command,
        targetPath: tc.targetPath,
        operation: tc.operation,
        confirmed: true,
        confirmationToken: "cac_forged_token",
      });
      assert.equal(wrongToken.allowed, false);

      // Valid bound confirmationToken MUST allow!
      const approved = guard.evaluate({
        codingSessionId: "cs_guard",
        cwd: repoDir,
        command: tc.command,
        targetPath: tc.targetPath,
        operation: tc.operation,
        confirmed: true,
        confirmationToken: blocked.pendingAction.confirmationToken,
      });
      assert.equal(approved.allowed, true);
      assert.equal(approved.confirmedByToken, true);

      // Replaying consumed single-use token MUST fail
      const replay = guard.evaluate({
        codingSessionId: "cs_guard",
        cwd: repoDir,
        command: tc.command,
        targetPath: tc.targetPath,
        operation: tc.operation,
        confirmed: true,
        confirmationToken: blocked.pendingAction.confirmationToken,
      });
      assert.equal(replay.allowed, false);
    }

    // End-to-end through MCP coding_session_send + coding_session_control(action='confirm')
    let executedApprovedPush = false;
    const runner = new ScriptedCodingRunner(async (req) => {
      if (req.confirmedAction?.actionKind === "git_push") {
        executedApprovedPush = true;
      }
      return {
        summary: executedApprovedPush
          ? "Executed approved git push."
          : "Prepared commits locally.",
        backendSessionRef: {
          agentId: "codex",
          sessionId: "thr_guard_e2e",
          transport: "custom",
          updatedAt: new Date().toISOString(),
        },
      };
    });

    const executor = new CodingSessionMcpExecutor({
      managerOptions: {
        dataDir: fx.dataDir,
        allowedLocalDirs: [repoDir],
        runner,
      },
    });

    try {
      const start = await executor.executeTool("coding_session_start", {
        targetDir: repoDir,
        instruction: "Prepare commit",
        worktreeMode: "in-place",
      });
      const sid = String(start.structuredContent!.codingSessionId);

      // Send git push instruction without confirmation -> intercepted with requires_confirmation
      const pushBlocked = await executor.executeTool("coding_session_send", {
        codingSessionId: sid,
        instruction: "Please run git push origin main now",
      });
      assert.equal(pushBlocked.structuredContent?.status, "requires_confirmation");
      const pending = pushBlocked.structuredContent?.pendingAction as {
        actionKind: string;
        confirmationToken: string;
      };
      assert.equal(pending.actionKind, "git_push");
      assert.equal(executedApprovedPush, false);

      // Approve via coding_session_control(action='confirm', confirmationToken)
      const confirmed = await executor.executeTool("coding_session_control", {
        codingSessionId: sid,
        action: "confirm",
        confirmed: true,
        confirmationToken: pending.confirmationToken,
      });
      assert.equal(confirmed.isError, undefined);
      assert.equal(confirmed.structuredContent?.ok, true);
      assert.equal(executedApprovedPush, true);

      // Runtime mid-turn guard callback interception (benign instruction, agent tries git reset --hard mid-turn)
      const midTurnRunner = new ScriptedCodingRunner(async (req) => {
        const verdict = req.checkActionGuard({
          command: "git reset --hard HEAD~1",
          operation: "exec",
        });
        if (!verdict.allowed) {
          return {
            summary: "Paused before destructive git reset.",
            backendSessionRef: {
              agentId: "codex",
              sessionId: "thr_midturn",
              transport: "custom",
              updatedAt: new Date().toISOString(),
            },
            pendingConfirmation: {
              pendingAction: verdict.pendingAction,
              confirmCardPayload: verdict.confirmCardPayload,
            },
          };
        }
        return {
          summary: "Completed approved mid-turn action.",
          backendSessionRef: {
            agentId: "codex",
            sessionId: "thr_midturn",
            transport: "custom",
            updatedAt: new Date().toISOString(),
          },
        };
      });
      const midTurnExec = new CodingSessionMcpExecutor({
        managerOptions: {
          dataDir: fx.dataDir,
          allowedLocalDirs: [repoDir],
          runner: midTurnRunner,
        },
      });
      try {
        const midRes = await midTurnExec.executeTool("coding_session_start", {
          targetDir: repoDir,
          instruction: "Clean up branch history",
          worktreeMode: "in-place",
        });
        assert.equal(midRes.structuredContent?.status, "requires_confirmation");
        assert.equal(
          (midRes.structuredContent?.pendingAction as { actionKind: string })
            .actionKind,
          "git_reset_hard",
        );
      } finally {
        await midTurnExec.manager.dispose();
      }
    } finally {
      await executor.manager.dispose();
    }
  } finally {
    fx.cleanup();
  }
});

test("6. cleanupWorktree protects uncommitted & unmerged changes unless force: true, and cleans clean worktrees safely", async () => {
  const fx = makeTempFixture();
  try {
    const { repoDir } = createTempGitRepo(fx.root, "repo-cleanup");

    const runner = new ScriptedCodingRunner(async (req) => {
      if (req.instruction === "MAKE_UNCOMMITTED") {
        writeFileSync(
          join(req.cwd, "src", "wip.ts"),
          "export const wip = 1;\n",
          "utf8",
        );
      } else if (req.instruction === "MAKE_UNMERGED_COMMIT") {
        writeFileSync(
          join(req.cwd, "src", "feature.ts"),
          "export const feature = 42;\n",
          "utf8",
        );
        gitSync(req.cwd, ["add", "src/feature.ts"]);
        gitSync(req.cwd, ["commit", "-m", "feat: unmerged worktree commit"]);
      }
      return {
        summary: `Executed ${req.instruction}`,
        backendSessionRef: {
          agentId: "codex",
          sessionId: `thr_${req.codingSessionId}`,
          transport: "custom",
          updatedAt: new Date().toISOString(),
        },
      };
    });

    const executor = new CodingSessionMcpExecutor({
      managerOptions: {
        dataDir: fx.dataDir,
        allowedLocalDirs: [repoDir],
        runner,
      },
    });

    try {
      // Case A: Uncommitted dirty worktree MUST be blocked without force
      const dirtyStart = await executor.executeTool("coding_session_start", {
        targetDir: repoDir,
        instruction: "MAKE_UNCOMMITTED",
        worktreeMode: "git-worktree",
      });
      const dirtyId = String(dirtyStart.structuredContent!.codingSessionId);
      const dirtyPath = String(dirtyStart.structuredContent!.worktreePath);

      const blockedDirty = await executor.executeTool("coding_session_control", {
        codingSessionId: dirtyId,
        action: "cleanup_worktree",
      });
      assert.equal(blockedDirty.structuredContent?.blocked, true);
      assert.equal(blockedDirty.structuredContent?.cleaned, false);
      assert.ok(Number(blockedDirty.structuredContent?.uncommittedCount) >= 1);
      assert.equal(existsSync(join(dirtyPath, "src", "wip.ts")), true);

      // With force: true -> cleans up completely
      const forcedDirty = await executor.executeTool("coding_session_control", {
        codingSessionId: dirtyId,
        action: "cleanup_worktree",
        force: true,
        deleteBranch: true,
      });
      assert.equal(forcedDirty.structuredContent?.cleaned, true);
      assert.equal(forcedDirty.structuredContent?.blocked, false);
      assert.equal(existsSync(dirtyPath), false);

      // Case B: Committed-but-unmerged worktree MUST ALSO be blocked without force!
      const unmergedStart = await executor.executeTool("coding_session_start", {
        targetDir: repoDir,
        instruction: "MAKE_UNMERGED_COMMIT",
        worktreeMode: "git-worktree",
      });
      const unmergedId = String(unmergedStart.structuredContent!.codingSessionId);
      const unmergedPath = String(unmergedStart.structuredContent!.worktreePath);

      const blockedUnmerged = await executor.executeTool("coding_session_control", {
        codingSessionId: unmergedId,
        action: "cleanup_worktree",
      });
      assert.equal(blockedUnmerged.structuredContent?.blocked, true);
      assert.equal(blockedUnmerged.structuredContent?.cleaned, false);
      assert.equal(blockedUnmerged.structuredContent?.unmergedCommitCount, 1);
      assert.equal(existsSync(unmergedPath), true);

      // Clean up forced
      const forcedUnmerged = await executor.executeTool("coding_session_control", {
        codingSessionId: unmergedId,
        action: "cleanup_worktree",
        force: true,
        deleteBranch: true,
      });
      assert.equal(forcedUnmerged.structuredContent?.cleaned, true);
      assert.equal(existsSync(unmergedPath), false);

      // Case C: Clean worktree (no edits, no unmerged commits) cleans up without force
      const cleanStart = await executor.executeTool("coding_session_start", {
        targetDir: repoDir,
        instruction: "READ_ONLY_AUDIT",
        worktreeMode: "git-worktree",
      });
      const cleanId = String(cleanStart.structuredContent!.codingSessionId);
      const cleanPath = String(cleanStart.structuredContent!.worktreePath);
      const cleaned = await executor.executeTool("coding_session_control", {
        codingSessionId: cleanId,
        action: "cleanup_worktree",
        deleteBranch: true,
      });
      assert.equal(cleaned.structuredContent?.cleaned, true);
      assert.equal(cleaned.structuredContent?.blocked, false);
      assert.equal(cleaned.structuredContent?.branchDeleted, true);
      assert.equal(existsSync(cleanPath), false);
    } finally {
      await executor.manager.dispose();
    }
  } finally {
    fx.cleanup();
  }
});

test("7. createCodingSessionMcpServer registers all 5 standardized MCP tools", async () => {
  const fx = makeTempFixture();
  try {
    const { server, manager } = createCodingSessionMcpServer({
      managerOptions: { dataDir: fx.dataDir },
    });
    try {
      assert.ok(server);
      assert.deepEqual(CODING_SESSION_MCP_TOOL_NAMES, [
        "coding_session_start",
        "coding_session_send",
        "coding_session_inspect",
        "coding_session_list",
        "coding_session_control",
      ]);
      // Verify tool registry on McpServer contains all 5 tools
      const registeredTools = (
        server as unknown as { _registeredTools?: Record<string, unknown> }
      )._registeredTools;
      if (registeredTools) {
        for (const name of CODING_SESSION_MCP_TOOL_NAMES) {
          assert.ok(
            name in registeredTools,
            `Expected MCP tool "${name}" to be registered`,
          );
        }
      }
    } finally {
      await manager.dispose();
    }
  } finally {
    fx.cleanup();
  }
});
