import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { ReasoningEffort } from "../../src/protocol.ts";
import { normalizeAgentId } from "../providers/agentIds.ts";
import { readRuntimeConfigForEnv } from "../runtimeConfig.ts";
import {
  DefaultCodingAgentBackendRunner,
  buildEngineeringSystemPrompt,
} from "./backendRunner.ts";
import {
  deriveTestSummaryFromCommands,
  extractDiffSnapshot,
  extractSingleFileDiff,
} from "./diffExtractor.ts";
import { CodingActionGuard } from "./guards.ts";
import {
  CodingSessionStore,
  resolveCodingSessionsDataDir,
} from "./store.ts";
import {
  BackendSessionInvalidError,
  CodingSessionError,
  type CodingAgentBackendRunner,
  type CodingAgentRunOutput,
  type CodingContinuationContext,
  type CodingPendingAction,
  type CodingProgressEvent,
  type CodingSessionRecord,
  type CodingSessionTurnResult,
  type CodingSessionTurnSummary,
  type InspectCodingSessionOptions,
  type InspectCodingSessionResult,
  type ListCodingSessionsFilter,
  type SendCodingInstructionOptions,
  type StartCodingSessionInput,
  type WorktreeCleanupResult,
} from "./types.ts";
import {
  cleanupManagedWorktree,
  prepareSessionWorkspace,
} from "./worktreeManager.ts";

export type CodingSessionManagerOptions = {
  store?: CodingSessionStore;
  runner?: CodingAgentBackendRunner;
  guard?: CodingActionGuard;
  dataDir?: string;
  dbPath?: string;
  allowedLocalDirs?: readonly string[];
  requireAuthorizedDir?: boolean;
  defaultAgentId?: string;
  defaultModel?: string;
  defaultEffort?: ReasoningEffort;
  maxConcurrentSessions?: number;
  env?: NodeJS.ProcessEnv;
  home?: string;
  tempDir?: string;
  onEvent?: (event: CodingProgressEvent) => void;
};

type QueueWaiter = {
  resolve: () => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
  settled: boolean;
};

class PerSessionMutex {
  private readonly held = new Set<string>();
  private readonly queues = new Map<string, QueueWaiter[]>();

  isHeld(key: string): boolean {
    return this.held.has(key);
  }

  async acquire(key: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new CodingSessionError("aborted", "Operation aborted while waiting for session lock.");
    }
    if (!this.held.has(key)) {
      this.held.add(key);
      return this.makeReleaser(key);
    }

    const queue = this.queues.get(key) ?? [];
    this.queues.set(key, queue);

    await new Promise<void>((resolve, reject) => {
      const waiter: QueueWaiter = {
        resolve,
        reject,
        signal,
        settled: false,
      };
      if (signal) {
        const onAbort = () => {
          if (waiter.settled) return;
          waiter.settled = true;
          const idx = queue.indexOf(waiter);
          if (idx >= 0) queue.splice(idx, 1);
          if (queue.length === 0) this.queues.delete(key);
          reject(
            new CodingSessionError(
              "aborted",
              "Operation aborted while queued on coding session.",
            ),
          );
        };
        waiter.onAbort = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
      }
      queue.push(waiter);
    });

    return this.makeReleaser(key);
  }

  private makeReleaser(key: string): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const queue = this.queues.get(key);
      if (queue) {
        while (queue.length > 0) {
          const next = queue.shift()!;
          if (next.onAbort && next.signal) {
            next.signal.removeEventListener("abort", next.onAbort);
          }
          if (next.settled || next.signal?.aborted) continue;
          next.settled = true;
          if (queue.length === 0) this.queues.delete(key);
          next.resolve();
          return;
        }
        if (queue.length === 0) this.queues.delete(key);
      }
      this.held.delete(key);
    };
  }
}

class ConcurrencySemaphore {
  private active = 0;
  private readonly max: number;
  private readonly queue: QueueWaiter[] = [];

  constructor(max: number) {
    this.max = Math.max(1, Math.min(32, Math.floor(max)));
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new CodingSessionError("aborted", "Operation aborted.");
    }
    if (this.active < this.max) {
      this.active += 1;
      return this.makeReleaser();
    }

    await new Promise<void>((resolve, reject) => {
      const waiter: QueueWaiter = {
        resolve,
        reject,
        signal,
        settled: false,
      };
      if (signal) {
        const onAbort = () => {
          if (waiter.settled) return;
          waiter.settled = true;
          const idx = this.queue.indexOf(waiter);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(new CodingSessionError("aborted", "Operation aborted."));
        };
        waiter.onAbort = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
      }
      this.queue.push(waiter);
    });

    return this.makeReleaser();
  }

  private makeReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      while (this.queue.length > 0) {
        const next = this.queue.shift()!;
        if (next.onAbort && next.signal) {
          next.signal.removeEventListener("abort", next.onAbort);
        }
        if (next.settled || next.signal?.aborted) continue;
        next.settled = true;
        next.resolve();
        return;
      }
      this.active = Math.max(0, this.active - 1);
    };
  }
}

function deriveDefaultTitle(instruction: string, fallback: string): string {
  const cleaned = instruction.replace(/\s+/g, " ").trim();
  if (!cleaned) return fallback;
  return cleaned.length <= 72 ? cleaned : `${cleaned.slice(0, 69)}...`;
}

function linkAbortSignals(
  controller: AbortController,
  external?: AbortSignal,
): () => void {
  if (!external) return () => {};
  if (external.aborted) {
    controller.abort(external.reason);
    return () => {};
  }
  const onAbort = () => controller.abort(external.reason);
  external.addEventListener("abort", onAbort, { once: true });
  return () => external.removeEventListener("abort", onAbort);
}

/**
 * Manages persistent, stateful Coding Agent sub-sessions (`CodingSession`) with:
 * - SQLite persistence across restarts
 * - Optional managed `git-worktree` isolation & safe cleanup
 * - True concurrency across distinct sessions + FIFO serialization (or explicit interrupt) per session
 * - Stateful backend session handle reuse with automatic history-rehydration fallback
 * - Automated git diff & test summary extraction
 * - Three-tier engineering safety guardrail (`CodingActionGuard`)
 */
export class CodingSessionManager {
  readonly dataDir: string;
  readonly store: CodingSessionStore;
  readonly guard: CodingActionGuard;
  private readonly runner: CodingAgentBackendRunner;
  private readonly ownsStore: boolean;
  private readonly allowedLocalDirs?: readonly string[];
  private readonly requireAuthorizedDir: boolean;
  private readonly defaultAgentId?: string;
  private readonly defaultModel?: string;
  private readonly defaultEffort?: ReasoningEffort;
  private readonly env: NodeJS.ProcessEnv;
  private readonly home?: string;
  private readonly tempDir?: string;
  private readonly onEvent?: (event: CodingProgressEvent) => void;

  private readonly sessionMutex = new PerSessionMutex();
  private readonly globalSemaphore: ConcurrencySemaphore;
  private readonly activeControllers = new Map<string, AbortController>();

  constructor(opts: CodingSessionManagerOptions = {}) {
    this.env = opts.env ?? process.env;
    this.dataDir = opts.dataDir ?? resolveCodingSessionsDataDir(this.env);
    this.ownsStore = !opts.store;
    this.store =
      opts.store ??
      new CodingSessionStore({
        dbPath: opts.dbPath ?? join(this.dataDir, "coding-sessions.sqlite"),
        env: this.env,
      });
    this.runner = opts.runner ?? new DefaultCodingAgentBackendRunner({ env: this.env });
    this.guard =
      opts.guard ??
      new CodingActionGuard({
        home: opts.home,
        tempDir: opts.tempDir,
      });
    this.allowedLocalDirs = opts.allowedLocalDirs;
    this.requireAuthorizedDir = opts.requireAuthorizedDir ?? false;
    this.defaultAgentId = opts.defaultAgentId;
    this.defaultModel = opts.defaultModel;
    this.defaultEffort = opts.defaultEffort;
    this.home = opts.home;
    this.tempDir = opts.tempDir;
    this.onEvent = opts.onEvent;
    this.globalSemaphore = new ConcurrencySemaphore(
      opts.maxConcurrentSessions ?? 8,
    );
  }

  private resolveAgentId(requested?: string): string {
    const explicit = requested?.trim();
    if (explicit) return normalizeAgentId(explicit) ?? explicit;
    if (this.defaultAgentId?.trim()) {
      return normalizeAgentId(this.defaultAgentId) ?? this.defaultAgentId.trim();
    }
    const cfg = readRuntimeConfigForEnv(this.env);
    const configured = cfg.activeAgentId ?? cfg.defaultAgentId;
    if (
      configured &&
      configured !== "demo-stream" &&
      configured !== "openai-compatible" &&
      configured !== "ag-ui"
    ) {
      return configured;
    }
    return "codex";
  }

  private resolveAllowedDirs(): readonly string[] | undefined {
    if (this.allowedLocalDirs !== undefined) return this.allowedLocalDirs;
    const cfg = readRuntimeConfigForEnv(this.env);
    const dirs: string[] = [];
    const envRoot = this.env.UNAPP_LOCAL_FILES_ROOT?.trim();
    if (envRoot) dirs.push(envRoot);
    if (Array.isArray(cfg.allowedLocalDirs)) {
      for (const d of cfg.allowedLocalDirs) {
        if (typeof d === "string" && d.trim() && !dirs.includes(d.trim())) {
          dirs.push(d.trim());
        }
      }
    }
    if (cfg.localFilesRoot?.trim() && !dirs.includes(cfg.localFilesRoot.trim())) {
      dirs.push(cfg.localFilesRoot.trim());
    }
    return dirs.length > 0 ? dirs : undefined;
  }

  private emitProgress(
    codingSessionId: string,
    turnIndex: number,
    startedAtMs: number,
    ev: Omit<
      CodingProgressEvent,
      "codingSessionId" | "turnIndex" | "elapsedMs" | "timestamp"
    >,
    localCallback?: (event: CodingProgressEvent) => void,
  ): void {
    const full: CodingProgressEvent = {
      codingSessionId,
      turnIndex,
      ...ev,
      elapsedMs: Math.max(0, Date.now() - startedAtMs),
      timestamp: new Date().toISOString(),
    };
    try {
      localCallback?.(full);
    } catch {
      /* ignore observer errors */
    }
    try {
      this.onEvent?.(full);
    } catch {
      /* ignore observer errors */
    }
  }

  async startSession(
    input: StartCodingSessionInput,
  ): Promise<CodingSessionTurnResult> {
    const instruction = (input.instruction ?? "").trim();
    if (!instruction) {
      throw new CodingSessionError(
        "invalid_input",
        "Coding session instruction cannot be empty.",
      );
    }

    const codingSessionId = `cs_${randomBytes(6).toString("hex")}`;
    const worktreeMode = input.worktreeMode ?? "in-place";
    const startedAtMs = Date.now();

    this.emitProgress(
      codingSessionId,
      1,
      startedAtMs,
      {
        phase: "starting",
        message: `Preparing ${worktreeMode} workspace for ${input.targetDir}`,
      },
      input.onProgress,
    );

    const workspace = await prepareSessionWorkspace({
      codingSessionId,
      targetDir: input.targetDir,
      worktreeMode,
      dataDir: this.dataDir,
      allowedLocalDirs: this.resolveAllowedDirs(),
      requireAuthorizedDir: this.requireAuthorizedDir,
      branchPrefix: input.branchPrefix,
      home: this.home,
      tempDir: this.tempDir,
    });

    this.emitProgress(
      codingSessionId,
      1,
      startedAtMs,
      {
        phase: "worktree_ready",
        message:
          worktreeMode === "git-worktree"
            ? `Isolated git worktree ready on branch ${workspace.branchName}`
            : `In-place workspace ready at ${workspace.cwd}`,
      },
      input.onProgress,
    );

    const nowIso = new Date().toISOString();
    const record: CodingSessionRecord = {
      codingSessionId,
      ...(input.taskId?.trim() ? { taskId: input.taskId.trim() } : {}),
      title:
        input.title?.trim() ||
        deriveDefaultTitle(instruction, `Coding Session ${codingSessionId}`),
      agentId: this.resolveAgentId(input.agentId),
      ...(input.model ?? this.defaultModel
        ? { model: input.model ?? this.defaultModel }
        : {}),
      ...(input.effort ?? this.defaultEffort
        ? { effort: input.effort ?? this.defaultEffort }
        : {}),
      backendSessionRef: null,
      repoRoot: workspace.repoRoot,
      cwd: workspace.cwd,
      worktreeMode: workspace.worktreeMode,
      worktreePath: workspace.worktreePath,
      branchName: workspace.branchName,
      baseCommit: workspace.baseCommit,
      status: "idle",
      turns: [],
      pendingAction: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.store.save(record);

    return this.executeTurn(codingSessionId, instruction, {
      command: input.command,
      targetPaths: input.targetPaths,
      confirmed: input.confirmed,
      confirmationToken: input.confirmationToken,
      signal: input.signal,
      onProgress: input.onProgress,
    });
  }

  async sendInstruction(
    codingSessionId: string,
    instruction: string,
    opts: SendCodingInstructionOptions = {},
  ): Promise<CodingSessionTurnResult> {
    const cleanInstruction = (instruction ?? "").trim();
    if (!cleanInstruction) {
      throw new CodingSessionError(
        "invalid_input",
        "Follow-up instruction cannot be empty.",
      );
    }
    const existing = this.store.get(codingSessionId);
    if (!existing) {
      throw new CodingSessionError(
        "not_found",
        `Coding session "${codingSessionId}" was not found.`,
      );
    }

    if (opts.interruptRunning && this.activeControllers.has(codingSessionId)) {
      this.activeControllers.get(codingSessionId)?.abort("Interrupted by follow-up instruction");
    }

    return this.executeTurn(codingSessionId, cleanInstruction, opts);
  }

  private async executeTurn(
    codingSessionId: string,
    instruction: string,
    opts: SendCodingInstructionOptions & {
      bypassPreflightGuard?: boolean;
      confirmedAction?: {
        actionKind: CodingPendingAction["actionKind"];
        command?: string;
        targetPath?: string;
        confirmationToken?: string;
      };
    } = {},
  ): Promise<CodingSessionTurnResult> {
    const releaseSession = await this.sessionMutex.acquire(
      codingSessionId,
      opts.signal,
    );
    let releaseGlobal: (() => void) | null = null;
    try {
      releaseGlobal = await this.globalSemaphore.acquire(opts.signal);

      const record = this.store.get(codingSessionId);
      if (!record) {
        throw new CodingSessionError(
          "not_found",
          `Coding session "${codingSessionId}" was not found.`,
        );
      }

      const turnIndex = record.turns.length + 1;
      const startedAtMs = Date.now();
      const startedAt = new Date(startedAtMs).toISOString();

      // 1. Pre-flight Tier 3 guardrail check
      let approvedAction = opts.confirmedAction;
      if (!opts.bypassPreflightGuard) {
        const verdict = this.guard.evaluate({
          codingSessionId,
          cwd: record.cwd,
          instruction,
          command: opts.command,
          targetPaths: opts.targetPaths,
          confirmed: opts.confirmed,
          confirmationToken: opts.confirmationToken,
        });

        if (!verdict.allowed) {
          const diff = await extractDiffSnapshot(record.cwd, {
            baseCommit: record.baseCommit,
          });
          const finishedAt = new Date().toISOString();
          const durationMs = Math.max(0, Date.now() - startedAtMs);
          const turnSummary: CodingSessionTurnSummary = {
            turnIndex,
            instruction,
            status: "waiting_confirmation",
            summary: verdict.reason,
            filesChanged: diff.filesChanged,
            diffStat: diff.diffStat,
            commandsRun: [],
            openQuestions: [],
            backendSessionId: record.backendSessionRef?.sessionId,
            startedAt,
            finishedAt,
            durationMs,
            pendingAction: verdict.pendingAction,
          };

          record.status = "waiting_confirmation";
          record.pendingAction = verdict.pendingAction;
          record.turns.push(turnSummary);
          record.updatedAt = finishedAt;
          this.store.save(record);

          this.emitProgress(
            codingSessionId,
            turnIndex,
            startedAtMs,
            {
              phase: "waiting_confirmation",
              message: verdict.reason,
              ...(verdict.pendingAction.command
                ? { currentCommand: verdict.pendingAction.command }
                : {}),
              ...(verdict.pendingAction.targetPath
                ? { currentFile: verdict.pendingAction.targetPath }
                : {}),
            },
            opts.onProgress,
          );

          return {
            codingSessionId,
            ...(record.taskId ? { taskId: record.taskId } : {}),
            turnIndex,
            status: "waiting_confirmation",
            summary: verdict.reason,
            filesChanged: diff.filesChanged,
            diffStat: diff.diffStat,
            diffPreview: diff.diffPreview,
            diffTruncated: diff.diffTruncated,
            commandsRun: [],
            openQuestions: [],
            branchName: record.branchName,
            worktreePath: record.worktreePath,
            cwd: record.cwd,
            repoRoot: record.repoRoot,
            worktreeMode: record.worktreeMode,
            backendSessionRef: record.backendSessionRef,
            rehydrated: false,
            durationMs,
            pendingAction: verdict.pendingAction,
            confirmCardPayload: verdict.confirmCardPayload,
          };
        }

        if (verdict.confirmedByToken !== undefined) {
          approvedAction = {
            actionKind: verdict.actionKind,
            command: opts.command,
            targetPath: opts.targetPaths?.[0],
            confirmationToken: opts.confirmationToken,
          };
        }
      }

      // 2. Mark running & bind AbortController
      const controller = new AbortController();
      this.activeControllers.set(codingSessionId, controller);
      const unlinkAbort = linkAbortSignals(controller, opts.signal);

      record.status = "running";
      record.pendingAction = null;
      record.updatedAt = new Date().toISOString();
      this.store.save(record);

      this.emitProgress(
        codingSessionId,
        turnIndex,
        startedAtMs,
        {
          phase: "agent_running",
          message: record.backendSessionRef
            ? `Continuing coding session (${record.agentId}) turn ${turnIndex}`
            : `Starting coding session (${record.agentId}) turn ${turnIndex}`,
        },
        opts.onProgress,
      );

      const systemPrompt = buildEngineeringSystemPrompt({
        cwd: record.cwd,
        repoRoot: record.repoRoot,
        worktreeMode: record.worktreeMode,
        branchName: record.branchName,
      });

      const checkActionGuard = (
        req: Parameters<CodingActionGuard["evaluate"]>[0] extends infer _T
          ? Omit<Parameters<CodingActionGuard["evaluate"]>[0], "codingSessionId" | "cwd">
          : never,
      ) => {
        // If this turn already has a verified approval matching this action, allow it once
        if (approvedAction) {
          return this.guard.evaluate({
            ...req,
            codingSessionId,
            cwd: record.cwd,
            confirmed: true,
          });
        }
        return this.guard.evaluate({
          ...req,
          codingSessionId,
          cwd: record.cwd,
        });
      };

      let output: CodingAgentRunOutput;
      let rehydrated = false;

      try {
        try {
          output = await this.runner.runTurn({
            codingSessionId,
            turnIndex,
            agentId: record.agentId,
            model: record.model,
            effort: record.effort,
            cwd: record.cwd,
            repoRoot: record.repoRoot,
            worktreeMode: record.worktreeMode,
            branchName: record.branchName,
            instruction,
            systemPrompt,
            resumeBackendSessionRef: record.backendSessionRef,
            continuationContext: null,
            confirmedAction: approvedAction,
            signal: controller.signal,
            onProgress: (ev) =>
              this.emitProgress(
                codingSessionId,
                turnIndex,
                startedAtMs,
                ev,
                opts.onProgress,
              ),
            checkActionGuard,
          });

          if (output.sessionExpired) {
            throw new BackendSessionInvalidError(
              "Backend reported expired session handle.",
              record.backendSessionRef?.sessionId,
            );
          }
        } catch (err) {
          if (err instanceof BackendSessionInvalidError) {
            // Seamless rehydration fallback with saved history + current workspace diff!
            const currentDiff = await extractDiffSnapshot(record.cwd, {
              baseCommit: record.baseCommit,
              maxDiffChars: 2000,
            });
            const continuationContext: CodingContinuationContext = {
              codingSessionId,
              title: record.title,
              repoRoot: record.repoRoot,
              cwd: record.cwd,
              worktreeMode: record.worktreeMode,
              branchName: record.branchName,
              previousTurns: record.turns.map((t) => ({
                turnIndex: t.turnIndex,
                instruction: t.instruction,
                status: t.status,
                summary: t.summary,
                filesChanged: t.filesChanged.map((f) => f.path),
                ...(t.testSummary ? { testSummary: t.testSummary } : {}),
              })),
              currentDiffStat: currentDiff.diffStat,
              currentFilesChanged: currentDiff.filesChanged.map((f) => f.path),
              reason: err.message,
            };

            this.emitProgress(
              codingSessionId,
              turnIndex,
              startedAtMs,
              {
                phase: "agent_running",
                message:
                  "Backend session handle expired; seamlessly rehydrating with saved turn history.",
              },
              opts.onProgress,
            );

            output = await this.runner.runTurn({
              codingSessionId,
              turnIndex,
              agentId: record.agentId,
              model: record.model,
              effort: record.effort,
              cwd: record.cwd,
              repoRoot: record.repoRoot,
              worktreeMode: record.worktreeMode,
              branchName: record.branchName,
              instruction,
              systemPrompt,
              resumeBackendSessionRef: null,
              continuationContext,
              confirmedAction: approvedAction,
              signal: controller.signal,
              onProgress: (ev) =>
                this.emitProgress(
                  codingSessionId,
                  turnIndex,
                  startedAtMs,
                  ev,
                  opts.onProgress,
                ),
              checkActionGuard,
            });
            rehydrated = true;
          } else {
            throw err;
          }
        }
      } catch (err) {
        unlinkAbort();
        if (this.activeControllers.get(codingSessionId) === controller) {
          this.activeControllers.delete(codingSessionId);
        }

        const isAborted =
          controller.signal.aborted ||
          (err instanceof CodingSessionError && err.code === "aborted");
        const finalStatus = isAborted ? "stopped" : "failed";
        const message =
          err instanceof Error ? err.message : "Coding session turn failed.";
        const finishedAt = new Date().toISOString();
        const durationMs = Math.max(0, Date.now() - startedAtMs);

        const diff = await extractDiffSnapshot(record.cwd, {
          baseCommit: record.baseCommit,
        }).catch(() => ({
          isGitRepo: false,
          headCommit: null,
          branchName: record.branchName,
          filesChanged: [],
          diffStat: "",
          diffPreview: "",
          diffTruncated: false,
          totalAdditions: 0,
          totalDeletions: 0,
          hasUncommittedChanges: false,
        }));

        record.status = finalStatus;
        record.turns.push({
          turnIndex,
          instruction,
          status: finalStatus,
          summary: message,
          filesChanged: diff.filesChanged,
          diffStat: diff.diffStat,
          commandsRun: [],
          openQuestions: [],
          backendSessionId: record.backendSessionRef?.sessionId,
          startedAt,
          finishedAt,
          durationMs,
        });
        record.updatedAt = finishedAt;
        this.store.save(record);

        this.emitProgress(
          codingSessionId,
          turnIndex,
          startedAtMs,
          {
            phase: finalStatus,
            message,
          },
          opts.onProgress,
        );

        if (isAborted) {
          return {
            codingSessionId,
            ...(record.taskId ? { taskId: record.taskId } : {}),
            turnIndex,
            status: "stopped",
            summary: message,
            filesChanged: diff.filesChanged,
            diffStat: diff.diffStat,
            diffPreview: diff.diffPreview,
            diffTruncated: diff.diffTruncated,
            commandsRun: [],
            openQuestions: [],
            branchName: record.branchName,
            worktreePath: record.worktreePath,
            cwd: record.cwd,
            repoRoot: record.repoRoot,
            worktreeMode: record.worktreeMode,
            backendSessionRef: record.backendSessionRef,
            rehydrated,
            durationMs,
          };
        }
        throw err;
      } finally {
        unlinkAbort();
        if (this.activeControllers.get(codingSessionId) === controller) {
          this.activeControllers.delete(codingSessionId);
        }
      }

      // 3. Extract structured engineering diff & test summary
      this.emitProgress(
        codingSessionId,
        turnIndex,
        startedAtMs,
        {
          phase: "extracting_diff",
          message: "Collecting git diff, changed files, and test summary",
        },
        opts.onProgress,
      );

      const diff = await extractDiffSnapshot(record.cwd, {
        baseCommit: record.baseCommit,
      });

      const commandsRun = output.commandsRun ?? [];
      const testSummary =
        output.testSummary ?? deriveTestSummaryFromCommands(commandsRun);
      const openQuestions = output.openQuestions ?? [];
      const wasRehydrated = rehydrated || Boolean(output.rehydrated);
      const nextStatus = output.pendingConfirmation
        ? "waiting_confirmation"
        : "idle";
      const finishedAt = new Date().toISOString();
      const durationMs = Math.max(0, Date.now() - startedAtMs);

      if (output.backendSessionRef) {
        record.backendSessionRef = output.backendSessionRef;
      }
      record.status = nextStatus;
      record.pendingAction = output.pendingConfirmation?.pendingAction ?? null;
      if (diff.branchName) {
        record.branchName = diff.branchName;
      }
      record.turns.push({
        turnIndex,
        instruction,
        status: output.pendingConfirmation ? "waiting_confirmation" : "completed",
        summary: output.summary,
        filesChanged: diff.filesChanged,
        diffStat: diff.diffStat,
        commandsRun,
        ...(testSummary ? { testSummary } : {}),
        openQuestions,
        ...(wasRehydrated ? { rehydrated: true } : {}),
        backendSessionId: record.backendSessionRef?.sessionId,
        startedAt,
        finishedAt,
        durationMs,
        ...(output.pendingConfirmation
          ? { pendingAction: output.pendingConfirmation.pendingAction }
          : {}),
      });
      record.updatedAt = finishedAt;
      this.store.save(record);

      this.emitProgress(
        codingSessionId,
        turnIndex,
        startedAtMs,
        {
          phase: output.pendingConfirmation
            ? "waiting_confirmation"
            : "completed",
          message: output.pendingConfirmation
            ? output.pendingConfirmation.pendingAction.reason
            : `Turn ${turnIndex} completed (${diff.filesChanged.length} file(s) changed)`,
        },
        opts.onProgress,
      );

      return {
        codingSessionId,
        ...(record.taskId ? { taskId: record.taskId } : {}),
        turnIndex,
        status: output.pendingConfirmation
          ? "waiting_confirmation"
          : "completed",
        summary: output.summary,
        filesChanged: diff.filesChanged,
        diffStat: diff.diffStat,
        diffPreview: diff.diffPreview,
        diffTruncated: diff.diffTruncated,
        commandsRun,
        ...(testSummary ? { testSummary } : {}),
        openQuestions,
        branchName: record.branchName,
        worktreePath: record.worktreePath,
        cwd: record.cwd,
        repoRoot: record.repoRoot,
        worktreeMode: record.worktreeMode,
        backendSessionRef: record.backendSessionRef,
        rehydrated: wasRehydrated,
        durationMs,
        ...(output.pendingConfirmation
          ? {
              pendingAction: output.pendingConfirmation.pendingAction,
              confirmCardPayload: output.pendingConfirmation.confirmCardPayload,
            }
          : {}),
      };
    } finally {
      releaseGlobal?.();
      releaseSession();
    }
  }

  async inspectSession(
    codingSessionId: string,
    opts: InspectCodingSessionOptions = {},
  ): Promise<InspectCodingSessionResult> {
    const session = this.store.get(codingSessionId);
    if (!session) {
      throw new CodingSessionError(
        "not_found",
        `Coding session "${codingSessionId}" was not found.`,
      );
    }

    const diff = await extractDiffSnapshot(session.cwd, {
      baseCommit: session.baseCommit,
      maxDiffChars: opts.includeFullDiff
        ? 256_000
        : (opts.maxDiffChars ?? undefined),
      maxFileDiffChars: opts.includeFullDiff ? 128_000 : undefined,
    });

    const result: InspectCodingSessionResult = { session, diff };
    if (opts.filePath?.trim()) {
      result.fileDiff = await extractSingleFileDiff(
        session.cwd,
        opts.filePath.trim(),
        {
          baseCommit: session.baseCommit,
          maxChars: opts.maxDiffChars,
        },
      );
    }
    return result;
  }

  listSessions(filter: ListCodingSessionsFilter = {}): CodingSessionRecord[] {
    return this.store.list(filter);
  }

  getSession(codingSessionId: string): CodingSessionRecord | null {
    return this.store.get(codingSessionId);
  }

  async stopSession(
    codingSessionId: string,
  ): Promise<{ ok: true; codingSessionId: string; status: "stopped"; wasRunning: boolean }> {
    const record = this.store.get(codingSessionId);
    if (!record) {
      throw new CodingSessionError(
        "not_found",
        `Coding session "${codingSessionId}" was not found.`,
      );
    }
    const controller = this.activeControllers.get(codingSessionId);
    const wasRunning = Boolean(controller) || record.status === "running";
    if (controller) {
      controller.abort("Stopped by coding_session_control");
      this.activeControllers.delete(codingSessionId);
    }
    await this.runner
      .stopSession?.(codingSessionId, record.backendSessionRef)
      .catch(() => {});

    record.status = "stopped";
    record.updatedAt = new Date().toISOString();
    this.store.save(record);

    return {
      ok: true,
      codingSessionId,
      status: "stopped",
      wasRunning,
    };
  }

  async confirmPendingAction(
    codingSessionId: string,
    opts: {
      confirmationToken?: string;
      confirmed?: boolean;
      execute?: boolean;
      signal?: AbortSignal;
      onProgress?: (event: CodingProgressEvent) => void;
    } = {},
  ): Promise<{
    ok: true;
    codingSessionId: string;
    approvedAction: CodingPendingAction;
    turnResult?: CodingSessionTurnResult;
  }> {
    const record = this.store.get(codingSessionId);
    if (!record) {
      throw new CodingSessionError(
        "not_found",
        `Coding session "${codingSessionId}" was not found.`,
      );
    }
    const pending = record.pendingAction;
    if (!pending) {
      throw new CodingSessionError(
        "invalid_confirmation",
        `Coding session "${codingSessionId}" has no pending high-risk action awaiting confirmation.`,
      );
    }

    const token = opts.confirmationToken?.trim();
    if (token) {
      const check = this.guard.verifyAndConsumeToken({
        token,
        codingSessionId,
        actionKind: pending.actionKind,
        command: pending.command,
        targetPath: pending.targetPath,
      });
      if (!check.ok) {
        throw new CodingSessionError(
          "invalid_confirmation",
          `Confirmation rejected: ${check.reason}`,
        );
      }
    } else if (opts.confirmed === true) {
      // For sensitive_path_access, always require the bound confirmationToken
      if (pending.actionKind === "sensitive_path_access") {
        throw new CodingSessionError(
          "invalid_confirmation",
          "Sensitive path actions require the exact issued confirmationToken.",
        );
      }
    } else {
      throw new CodingSessionError(
        "invalid_confirmation",
        "Explicit confirmationToken or confirmed: true is required to approve this action.",
      );
    }

    record.pendingAction = null;
    record.status = "idle";
    record.updatedAt = new Date().toISOString();
    this.store.save(record);

    if (opts.execute !== false && pending.instruction) {
      const turnResult = await this.executeTurn(
        codingSessionId,
        pending.instruction,
        {
          bypassPreflightGuard: true,
          confirmedAction: {
            actionKind: pending.actionKind,
            command: pending.command,
            targetPath: pending.targetPath,
            confirmationToken: token,
          },
          signal: opts.signal,
          onProgress: opts.onProgress,
        },
      );
      return {
        ok: true,
        codingSessionId,
        approvedAction: pending,
        turnResult,
      };
    }

    return {
      ok: true,
      codingSessionId,
      approvedAction: pending,
    };
  }

  async cleanupWorktree(
    codingSessionId: string,
    opts: { force?: boolean; deleteBranch?: boolean } = {},
  ): Promise<WorktreeCleanupResult> {
    const record = this.store.get(codingSessionId);
    if (!record) {
      throw new CodingSessionError(
        "not_found",
        `Coding session "${codingSessionId}" was not found.`,
      );
    }
    if (
      this.activeControllers.has(codingSessionId) ||
      this.sessionMutex.isHeld(codingSessionId) ||
      record.status === "running"
    ) {
      throw new CodingSessionError(
        "session_running",
        `Cannot clean up worktree while coding session "${codingSessionId}" is still running; stop it first.`,
      );
    }

    const res = await cleanupManagedWorktree({
      codingSessionId,
      repoRoot: record.repoRoot,
      worktreePath: record.worktreePath,
      branchName: record.branchName,
      baseCommit: record.baseCommit,
      dataDir: this.dataDir,
      force: opts.force,
      deleteBranch: opts.deleteBranch,
    });

    if (res.cleaned) {
      record.worktreePath = null;
      record.cwd = record.repoRoot;
      if (record.status === "idle" || record.status === "waiting_confirmation") {
        record.status = "completed";
      }
      record.updatedAt = new Date().toISOString();
      this.store.save(record);
    }

    return res;
  }

  async dispose(): Promise<void> {
    for (const [, controller] of this.activeControllers) {
      controller.abort("CodingSessionManager disposed");
    }
    this.activeControllers.clear();
    await this.runner.dispose?.().catch(() => {});
    if (this.ownsStore) {
      this.store.close();
    }
  }
}
