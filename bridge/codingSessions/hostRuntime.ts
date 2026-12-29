import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { ActivityStep, ActivityStepStatus } from "../../src/liveActivity.ts";
import type {
  ActionClassificationRequest,
  ActionPolicyVerdict,
} from "../executionPolicy.ts";
import { effectiveAllowedLocalDirs } from "../runtimeConfig.ts";
import type {
  HostActionDriver,
  PendingApprovalProposal,
  TaskExecutionRegistry,
  TaskRunSnapshot,
} from "../taskRunner.ts";
import { CodingSessionManager } from "./sessionManager.ts";
import { resolveCodingSessionsDataDir } from "./store.ts";
import {
  CodingSessionError,
  type CodingAgentBackendRunner,
  type CodingAgentRunOutput,
  type CodingAgentRunRequest,
  type CodingProgressEvent,
  type CodingSessionTurnResult,
  type InspectCodingSessionOptions,
  type InspectCodingSessionResult,
  type ListCodingSessionsFilter,
  type SendCodingInstructionOptions,
  type StartCodingSessionInput,
} from "./types.ts";

export type CodingSessionTurnWithApproval = CodingSessionTurnResult & {
  requiresConfirmation?: boolean;
  tier?: 3;
  proposal?: PendingApprovalProposal;
  run?: TaskRunSnapshot;
};

export type CodingSessionHostRuntimeOptions = {
  env?: NodeJS.ProcessEnv;
  dataDir?: string;
  runner?: CodingAgentBackendRunner;
  taskRegistry?: TaskExecutionRegistry;
  allowedLocalDirs?: readonly string[];
  requireAuthorizedDir?: boolean;
  onEvent?: (event: CodingProgressEvent) => void;
};

/**
 * Deterministic mock runner enabled ONLY when `UNAPP_CODING_SESSION_MOCK=1` (for isolated offline E2E).
 * Performs real file edits inside the target git repo / worktree so `diffExtractor.ts` produces
 * authentic `git diff` additions/deletions, preserves backend session handles across Turn 1 -> Turn 2+,
 * and reports realistic test run results without requiring external LLM credentials or network access.
 */
export function createMockDeterministicCodingRunner(): CodingAgentBackendRunner {
  const sessionHistory = new Map<
    string,
    { backendSessionId: string; instructions: string[]; editedFiles: string[] }
  >();

  return {
    async runTurn(req: CodingAgentRunRequest): Promise<CodingAgentRunOutput> {
      const prior = sessionHistory.get(req.codingSessionId);
      const resumedHandle = req.resumeBackendSessionRef?.sessionId ?? null;
      const backendSessionId =
        resumedHandle ||
        prior?.backendSessionId ||
        `mock_backend_${req.codingSessionId}`;

      req.onProgress?.({
        phase: "agent_running",
        message:
          req.turnIndex > 1
            ? `Continuing coding session turn ${req.turnIndex} on ${req.branchName ?? "workspace"}`
            : `Implementing turn 1 changes in ${basename(req.cwd)}`,
        currentFile: "src/feature.ts",
      });

      // Handle confirmed Tier 3 actions cleanly without touching any real remote
      if (req.confirmedAction) {
        const prevInstructions = prior?.instructions ?? [];
        const updatedInstructions = [...prevInstructions, req.instruction];
        sessionHistory.set(req.codingSessionId, {
          backendSessionId,
          instructions: updatedInstructions,
          editedFiles: prior?.editedFiles ?? [],
        });
        return {
          summary: `Executed confirmed high-risk action (${req.confirmedAction.actionKind}): ${req.confirmedAction.command || req.instruction}`,
          backendSessionRef: {
            agentId: req.agentId,
            sessionId: backendSessionId,
            transport: "custom",
            updatedAt: new Date().toISOString(),
            resumedCount: Math.max(0, req.turnIndex - 1),
          },
          commandsRun: [
            {
              command: req.confirmedAction.command || "git push (simulated)",
              exitCode: 0,
              durationMs: 42,
              stdoutSummary: "Confirmed Tier 3 action completed safely in mock runner.",
            },
          ],
          testSummary: {
            passed: 5,
            failed: 0,
            skipped: 0,
            total: 5,
            rawSummary: "5 passed, 0 failed",
          },
        };
      }

      // Perform genuine file edits inside req.cwd so git diff is 100% real
      const srcDir = join(req.cwd, "src");
      mkdirSync(srcDir, { recursive: true });
      const featurePath = join(srcDir, "feature.ts");
      const existingContent = existsSync(featurePath)
        ? readFileSync(featurePath, "utf8")
        : "";

      const turnTag = `turn_${req.turnIndex}`;
      const cleanNote = req.instruction.replace(/[\r\n]+/g, " ").slice(0, 120);
      let nextContent: string;
      if (req.turnIndex === 1 || !existingContent.trim()) {
        nextContent = [
          `// Managed by UnApp Coding Session ${req.codingSessionId}`,
          `export function computeSum(values: number[]): number {`,
          `  return values.reduce((acc, n) => acc + n, 0);`,
          `}`,
          ``,
          `export const LAST_INSTRUCTION = ${JSON.stringify(cleanNote)};`,
          `export const COMPLETED_TURNS = [${JSON.stringify(turnTag)}];`,
          ``,
        ].join("\n");
      } else {
        // Turn 2+ appends a new helper & updates turn history while preserving Turn 1 code
        const preservedBase = existingContent.includes("computeAverage")
          ? existingContent
          : `${existingContent.trimEnd()}\n\nexport function computeAverage(values: number[]): number {\n  if (values.length === 0) return 0;\n  return computeSum(values) / values.length;\n}\n`;
        nextContent = `${preservedBase}\n// Turn ${req.turnIndex} follow-up (resumed ${backendSessionId}): ${cleanNote}\nexport const TURN_${req.turnIndex}_APPLIED = true;\n`;
      }
      writeFileSync(featurePath, nextContent, "utf8");

      const prevInstructions = prior?.instructions ?? [];
      const updatedInstructions = [...prevInstructions, req.instruction];
      const editedFiles = Array.from(
        new Set([...(prior?.editedFiles ?? []), "src/feature.ts"]),
      );
      sessionHistory.set(req.codingSessionId, {
        backendSessionId,
        instructions: updatedInstructions,
        editedFiles,
      });

      const passedCount = req.turnIndex === 1 ? 3 : 3 + req.turnIndex;
      const summary =
        req.turnIndex === 1
          ? `Turn 1 completed in ${basename(req.cwd)}: implemented computeSum in src/feature.ts for "${cleanNote}".`
          : `Turn ${req.turnIndex} continued session ${req.codingSessionId} (reused handle ${backendSessionId}, prior turns: ${prevInstructions.length}): added computeAverage in src/feature.ts for "${cleanNote}".`;

      return {
        summary,
        backendSessionRef: {
          agentId: req.agentId,
          sessionId: backendSessionId,
          transport: "custom",
          updatedAt: new Date().toISOString(),
          resumedCount: Math.max(0, req.turnIndex - 1),
        },
        commandsRun: [
          {
            command: "npm test",
            exitCode: 0,
            durationMs: 180 + req.turnIndex * 25,
            stdoutSummary: `${passedCount} passing`,
            passed: passedCount,
            failed: 0,
            skipped: 0,
          },
        ],
        testSummary: {
          passed: passedCount,
          failed: 0,
          skipped: 0,
          total: passedCount,
          rawSummary: `${passedCount} passed, 0 failed`,
        },
        openQuestions: [],
      };
    },
  };
}

/**
 * Translates a `CodingProgressEvent` from `CodingSessionManager` into a unified
 * UnApp `ActivityStep` suitable for `LiveExecutionStage` and sidebar micro-status.
 */
export function codingProgressToActivityStep(
  event: CodingProgressEvent,
  lang: "en" | "zh" = "en",
): ActivityStep {
  const zh = lang === "zh";
  const statusMap: Record<CodingProgressEvent["phase"], ActivityStepStatus> = {
    starting: "running",
    worktree_ready: "done",
    agent_running: "running",
    extracting_diff: "running",
    waiting_confirmation: "waiting_approval",
    completed: "done",
    failed: "error",
    stopped: "done",
  };

  const titleMap: Record<CodingProgressEvent["phase"], string> = {
    starting: zh
      ? `启动独立开发子会话（第 ${event.turnIndex} 轮）`
      : `Starting coding sub-session (Turn ${event.turnIndex})`,
    worktree_ready: zh ? "准备工作目录与分支隔离" : "Workspace & branch ready",
    agent_running: zh
      ? `Coding Agent 执行中（第 ${event.turnIndex} 轮）`
      : `Coding Agent executing (Turn ${event.turnIndex})`,
    extracting_diff: zh
      ? "提取代码 Diff 与测试结果"
      : "Extracting git diff & test summary",
    waiting_confirmation: zh
      ? "等待高敏感工程操作确认"
      : "Awaiting high-risk action confirmation",
    completed: zh
      ? `开发子会话第 ${event.turnIndex} 轮已完成`
      : `Coding session turn ${event.turnIndex} completed`,
    failed: zh
      ? `开发子会话第 ${event.turnIndex} 轮失败`
      : `Coding session turn ${event.turnIndex} failed`,
    stopped: zh ? "开发子会话已停止" : "Coding session stopped",
  };

  const chips: string[] = [];
  if (event.codingSessionId) chips.push(event.codingSessionId);
  if (event.currentFile) chips.push(event.currentFile);
  if (event.currentCommand) chips.push(event.currentCommand.slice(0, 40));

  return {
    id: `coding-${event.codingSessionId}-t${event.turnIndex}-${event.phase}`,
    kind:
      event.phase === "extracting_diff" || Boolean(event.currentFile)
        ? "file"
        : "tool",
    title: titleMap[event.phase],
    detail: event.message,
    status: statusMap[event.phase],
    ...(chips.length > 0 ? { chips: chips.slice(0, 4) } : {}),
    startedAt: Date.now() - Math.min(event.elapsedMs, 600_000),
    ...(statusMap[event.phase] === "done" || statusMap[event.phase] === "error"
      ? { finishedAt: Date.now() }
      : {}),
  };
}

function resolveHostDataDir(env: NodeJS.ProcessEnv, explicit?: string): string {
  if (explicit?.trim()) return resolve(explicit.trim());
  if (env.UNAPP_CODING_SESSIONS_DIR?.trim()) {
    return resolve(env.UNAPP_CODING_SESSIONS_DIR.trim());
  }
  const wsDb = env.UNAPP_WORKSPACE_DB?.trim();
  if (wsDb) {
    return join(dirname(resolve(wsDb)), "coding-sessions");
  }
  return resolveCodingSessionsDataDir(env);
}

/**
 * UnApp Host Runtime bridge for `CodingSessionManager`:
 * - Syncs every sub-session progress phase to `TaskExecutionRegistry` (`LiveExecutionStage` + sidebar micro-status)
 * - Enforces authorized directory alignment with `effectiveAllowedLocalDirs(env)`
 * - Bridges Tier 3 `CodingActionGuard` confirmations (`requires_confirmation`) into Layer 4 `ActionConfirmCard` proposals
 * - Registers built-in host action drivers (`coding_session.*` / `coding_session_*`) for all PA backends
 */
export class CodingSessionHostRuntime {
  readonly env: NodeJS.ProcessEnv;
  readonly manager: CodingSessionManager;
  private taskRegistry?: TaskExecutionRegistry;
  private readonly sessionTaskLinks = new Map<
    string,
    { taskId: string; runId?: string; title?: string }
  >();

  constructor(opts: CodingSessionHostRuntimeOptions = {}) {
    this.env = opts.env ?? process.env;
    this.taskRegistry = opts.taskRegistry;
    const dataDir = resolveHostDataDir(this.env, opts.dataDir);
    const runner =
      opts.runner ??
      (this.env.UNAPP_CODING_SESSION_MOCK === "1"
        ? createMockDeterministicCodingRunner()
        : undefined);

    this.manager = new CodingSessionManager({
      env: this.env,
      dataDir,
      runner,
      allowedLocalDirs: opts.allowedLocalDirs,
      requireAuthorizedDir: opts.requireAuthorizedDir,
      onEvent: (ev) => {
        this.forwardProgressToTaskRegistry(ev);
        opts.onEvent?.(ev);
      },
    });
  }

  attachTaskRegistry(registry?: TaskExecutionRegistry): void {
    this.taskRegistry = registry;
  }

  private resolveTaskLink(
    codingSessionId: string,
  ): { taskId: string; runId?: string; title?: string } | null {
    const cached = this.sessionTaskLinks.get(codingSessionId);
    if (cached) return cached;
    const stored = this.manager.getSession(codingSessionId);
    if (stored?.taskId) {
      const link = { taskId: stored.taskId, title: stored.title };
      this.sessionTaskLinks.set(codingSessionId, link);
      return link;
    }
    return null;
  }

  private forwardProgressToTaskRegistry(ev: CodingProgressEvent): void {
    if (!this.taskRegistry) return;
    const link = this.resolveTaskLink(ev.codingSessionId);
    if (!link?.taskId) return;
    const lang: "en" | "zh" =
      this.env.UNAPP_LANGUAGE?.toLowerCase().startsWith("zh") ? "zh" : "en";
    const step = codingProgressToActivityStep(ev, lang);
    this.taskRegistry.recordActivityStep(link.taskId, step, {
      runId: link.runId,
      title: link.title || `Coding Session ${ev.codingSessionId}`,
    });
  }

  private async attachConfirmationProposalIfNeeded(
    result: CodingSessionTurnResult,
    meta?: { taskId?: string; runId?: string; isRemoteCompanion?: boolean },
  ): Promise<CodingSessionTurnWithApproval> {
    if (
      result.status !== "waiting_confirmation" ||
      !result.pendingAction ||
      !result.confirmCardPayload
    ) {
      return result;
    }

    const pending = result.pendingAction;
    const card = result.confirmCardPayload;
    const taskId = meta?.taskId?.trim() || result.taskId || "default";

    if (!this.taskRegistry) {
      return {
        ...result,
        requiresConfirmation: true,
        tier: 3,
      };
    }

    const mut = await this.taskRegistry.submitMutation({
      taskId,
      runId: meta?.runId,
      toolName: "coding_session.confirm_action",
      title: card.title,
      summary: card.summary,
      args: {
        codingSessionId: result.codingSessionId,
        actionId: pending.actionId,
        actionKind: pending.actionKind,
        confirmationToken: pending.confirmationToken,
        ...(pending.command ? { command: pending.command } : {}),
        ...(pending.targetPath ? { targetPath: pending.targetPath } : {}),
        ...(pending.instruction ? { instruction: pending.instruction } : {}),
        reason: pending.reason,
        fields: card.fields,
      },
      originContext: {
        authenticated: true,
        isRemoteCompanion: Boolean(meta?.isRemoteCompanion),
      },
      env: this.env,
    });

    if (mut.status === "requires_approval") {
      return {
        ...result,
        requiresConfirmation: true,
        tier: 3,
        proposal: mut.proposal,
        run: mut.run,
        confirmCardPayload: {
          ...card,
          proposalId: mut.proposal.proposalId,
        },
      };
    }

    return {
      ...result,
      requiresConfirmation: true,
      tier: 3,
    };
  }

  async startSession(
    input: StartCodingSessionInput,
    meta?: { taskId?: string; runId?: string; isRemoteCompanion?: boolean },
  ): Promise<CodingSessionTurnWithApproval> {
    const taskId = meta?.taskId?.trim() || input.taskId?.trim();
    const res = await this.manager.startSession({
      ...input,
      ...(taskId ? { taskId } : {}),
    });
    if (taskId) {
      this.sessionTaskLinks.set(res.codingSessionId, {
        taskId,
        runId: meta?.runId,
        title: input.title || `Coding Session ${res.codingSessionId}`,
      });
    }
    return this.attachConfirmationProposalIfNeeded(res, {
      taskId,
      runId: meta?.runId,
      isRemoteCompanion: meta?.isRemoteCompanion,
    });
  }

  async sendInstruction(
    codingSessionId: string,
    instruction: string,
    opts: SendCodingInstructionOptions = {},
    meta?: { taskId?: string; runId?: string; isRemoteCompanion?: boolean },
  ): Promise<CodingSessionTurnWithApproval> {
    const existing = this.manager.getSession(codingSessionId);
    const taskId = meta?.taskId?.trim() || existing?.taskId;
    if (taskId) {
      this.sessionTaskLinks.set(codingSessionId, {
        taskId,
        runId: meta?.runId,
        title: existing?.title || `Coding Session ${codingSessionId}`,
      });
    }
    const res = await this.manager.sendInstruction(
      codingSessionId,
      instruction,
      opts,
    );
    return this.attachConfirmationProposalIfNeeded(res, {
      taskId,
      runId: meta?.runId,
      isRemoteCompanion: meta?.isRemoteCompanion,
    });
  }

  async inspectSession(
    codingSessionId: string,
    opts: InspectCodingSessionOptions = {},
  ): Promise<InspectCodingSessionResult> {
    return this.manager.inspectSession(codingSessionId, opts);
  }

  listSessions(filter: ListCodingSessionsFilter = {}) {
    return this.manager.listSessions(filter);
  }

  async controlSession(
    codingSessionId: string,
    body: {
      action: "stop" | "confirm" | "cleanup_worktree";
      confirmed?: boolean;
      confirmationToken?: string;
      execute?: boolean;
      force?: boolean;
      deleteBranch?: boolean;
    },
    opts?: { signal?: AbortSignal; taskId?: string; runId?: string },
  ): Promise<Record<string, unknown>> {
    if (opts?.taskId) {
      const existing = this.manager.getSession(codingSessionId);
      this.sessionTaskLinks.set(codingSessionId, {
        taskId: opts.taskId,
        runId: opts.runId,
        title: existing?.title,
      });
    }
    if (body.action === "stop") {
      return this.manager.stopSession(codingSessionId);
    }
    if (body.action === "confirm") {
      const confirmed = await this.manager.confirmPendingAction(codingSessionId, {
        confirmed: body.confirmed,
        confirmationToken: body.confirmationToken,
        execute: body.execute,
        signal: opts?.signal,
      });
      return {
        ok: true,
        codingSessionId: confirmed.codingSessionId,
        approvedAction: confirmed.approvedAction,
        ...(confirmed.turnResult ? { turnResult: confirmed.turnResult } : {}),
      };
    }
    if (body.action === "cleanup_worktree") {
      const cleanup = await this.manager.cleanupWorktree(codingSessionId, {
        force: body.force,
        deleteBranch: body.deleteBranch,
      });
      return {
        ok: !cleanup.blocked,
        ...cleanup,
      };
    }
    throw new CodingSessionError(
      "invalid_input",
      `Unsupported coding session control action "${String((body as { action?: unknown }).action)}".`,
    );
  }

  /**
   * Execution policy classifier pluggable into `registerExecutionPolicyClassifier`.
   */
  classifyAction(req: ActionClassificationRequest): ActionPolicyVerdict | null {
    const tool = req.toolName.trim();
    if (
      !tool.startsWith("coding_session.") &&
      !tool.startsWith("coding_session_")
    ) {
      return null;
    }

    if (tool === "coding_session.confirm_action") {
      const actionKind =
        typeof req.args?.actionKind === "string" && req.args.actionKind.trim()
          ? req.args.actionKind.trim()
          : "coding_session_confirm";
      const reason =
        typeof req.args?.reason === "string" && req.args.reason.trim()
          ? req.args.reason.trim()
          : "High-risk coding operation requires explicit human confirmation.";
      return {
        tier: 2,
        decision: "confirm",
        family: "plugin",
        actionKind,
        riskLevel: "high",
        reason,
        requiresApproval: true,
      };
    }

    if (
      tool === "coding_session.inspect" ||
      tool === "coding_session_inspect" ||
      tool === "coding_session.list" ||
      tool === "coding_session_list"
    ) {
      return {
        tier: 0,
        decision: "auto",
        family: "read",
        actionKind: tool,
        riskLevel: "low",
        reason: "Read-only coding session inspection.",
        requiresApproval: false,
      };
    }

    return {
      tier: 1,
      decision: "scoped",
      family: "plugin",
      actionKind: tool,
      riskLevel: "normal",
      reason:
        "Coding sub-session action executes within authorized repository boundary with Tier 3 guardrails.",
      requiresApproval: false,
    };
  }

  /**
   * Built-in host action drivers pluggable into `registerHostActionDriver`.
   */
  createHostActionDrivers(): Array<{ prefix: string; driver: HostActionDriver }> {
    const driver: HostActionDriver = async (toolName, args, ctx) => {
      const normalized = toolName.replace(/^coding_session[._]/, "");
      if (normalized === "confirm_action") {
        const codingSessionId = String(args.codingSessionId ?? "").trim();
        const confirmationToken =
          typeof args.confirmationToken === "string"
            ? args.confirmationToken.trim()
            : undefined;
        if (!codingSessionId) {
          throw new CodingSessionError(
            "invalid_input",
            "Missing codingSessionId for confirmation.",
          );
        }
        const approved = await this.manager.confirmPendingAction(
          codingSessionId,
          {
            confirmationToken,
            confirmed: true,
            execute: true,
            signal: ctx.signal,
          },
        );
        return {
          ok: true,
          status: "approved",
          codingSessionId: approved.codingSessionId,
          approvedAction: approved.approvedAction,
          ...(approved.turnResult ? { turnResult: approved.turnResult } : {}),
        };
      }

      if (normalized === "start") {
        const res = await this.startSession({
          targetDir: String(args.targetDir ?? ""),
          instruction: String(args.instruction ?? ""),
          title: typeof args.title === "string" ? args.title : undefined,
          taskId: typeof args.taskId === "string" ? args.taskId : undefined,
          agentId: typeof args.agentId === "string" ? args.agentId : undefined,
          model: typeof args.model === "string" ? args.model : undefined,
          worktreeMode:
            args.worktreeMode === "git-worktree" ? "git-worktree" : "in-place",
          command: typeof args.command === "string" ? args.command : undefined,
          confirmed: args.confirmed === true,
          confirmationToken:
            typeof args.confirmationToken === "string"
              ? args.confirmationToken
              : undefined,
          signal: ctx.signal,
        });
        return { ok: res.status !== "failed", ...res };
      }

      if (normalized === "send") {
        const codingSessionId = String(args.codingSessionId ?? "").trim();
        const instruction = String(args.instruction ?? "");
        const res = await this.sendInstruction(codingSessionId, instruction, {
          command: typeof args.command === "string" ? args.command : undefined,
          confirmed: args.confirmed === true,
          confirmationToken:
            typeof args.confirmationToken === "string"
              ? args.confirmationToken
              : undefined,
          interruptRunning: args.interruptRunning === true,
          signal: ctx.signal,
        });
        return { ok: res.status !== "failed", ...res };
      }

      if (normalized === "inspect") {
        const codingSessionId = String(args.codingSessionId ?? "").trim();
        const res = await this.inspectSession(codingSessionId, {
          filePath: typeof args.filePath === "string" ? args.filePath : undefined,
          includeFullDiff: args.includeFullDiff === true,
          maxDiffChars:
            typeof args.maxDiffChars === "number" ? args.maxDiffChars : undefined,
        });
        return { ok: true, ...res };
      }

      if (normalized === "list") {
        const sessions = this.listSessions({
          taskId: typeof args.taskId === "string" ? args.taskId : undefined,
          limit: typeof args.limit === "number" ? args.limit : undefined,
        });
        return { ok: true, count: sessions.length, sessions };
      }

      if (normalized === "control") {
        const codingSessionId = String(args.codingSessionId ?? "").trim();
        const action = String(args.action ?? "") as
          | "stop"
          | "confirm"
          | "cleanup_worktree";
        return this.controlSession(
          codingSessionId,
          {
            action,
            confirmed: args.confirmed === true,
            confirmationToken:
              typeof args.confirmationToken === "string"
                ? args.confirmationToken
                : undefined,
            execute: args.execute !== false,
            force: args.force === true,
            deleteBranch: args.deleteBranch === true,
          },
          { signal: ctx.signal },
        );
      }

      throw new CodingSessionError(
        "invalid_input",
        `Unknown coding session host action "${toolName}".`,
      );
    };

    return [
      { prefix: "coding_session.", driver },
      { prefix: "coding_session_start", driver },
      { prefix: "coding_session_send", driver },
      { prefix: "coding_session_inspect", driver },
      { prefix: "coding_session_list", driver },
      { prefix: "coding_session_control", driver },
    ];
  }

  getAuthorizedDirs(): string[] {
    return effectiveAllowedLocalDirs(this.env);
  }

  async dispose(): Promise<void> {
    this.sessionTaskLinks.clear();
    await this.manager.dispose();
  }
}
