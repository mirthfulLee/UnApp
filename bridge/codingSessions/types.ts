import type { ReasoningEffort } from "../../src/protocol.ts";

export type CodingWorktreeMode = "in-place" | "git-worktree";

export type CodingSessionStatus =
  | "idle"
  | "running"
  | "waiting_confirmation"
  | "completed"
  | "failed"
  | "stopped";

export type CodingFileChangeStatus = "M" | "A" | "D" | "R";

export type CodingFileChange = {
  path: string;
  previousPath?: string;
  status: CodingFileChangeStatus;
  additions: number;
  deletions: number;
  binary?: boolean;
};

export type CodingCommandResult = {
  command: string;
  exitCode: number | null;
  durationMs?: number;
  stdoutSummary?: string;
  stderrSummary?: string;
  passed?: number;
  failed?: number;
  skipped?: number;
};

export type CodingTestSummary = {
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  rawSummary?: string;
};

export type CodingBackendTransport =
  | "codex-app-server"
  | "claude-cli"
  | "acp"
  | "agy-cli"
  | "custom";

export type CodingBackendSessionRef = {
  agentId: string;
  sessionId: string;
  transport: CodingBackendTransport;
  updatedAt: string;
  resumedCount?: number;
};

export type CodingActionTier = 1 | 2 | 3;

export type CodingActionKind =
  | "read_only"
  | "local_dev_op"
  | "git_push"
  | "gh_pr_action"
  | "git_reset_hard"
  | "git_clean"
  | "git_branch_force_delete"
  | "package_publish"
  | "out_of_bounds_write"
  | "sensitive_path_access"
  | "destructive_shell";

export type CodingConfirmCardField = {
  key: string;
  label: string;
  value: string;
  editable: boolean;
  multiline?: boolean;
};

export type CodingActionConfirmCardPayload = {
  kind: "ActionConfirmCard";
  proposalId: string;
  title: string;
  titleZh: string;
  summary: string;
  summaryZh: string;
  actionKind: CodingActionKind;
  riskLevel: "high";
  confirmLabel: string;
  cancelLabel: string;
  confirmationToken: string;
  fields: CodingConfirmCardField[];
};

export type CodingPendingAction = {
  actionId: string;
  actionKind: CodingActionKind;
  command?: string;
  targetPath?: string;
  summary: string;
  summaryZh: string;
  reason: string;
  reasonZh: string;
  riskLevel: "high";
  confirmationToken: string;
  expiresAt: string;
  createdAt: string;
  instruction?: string;
  metadata?: Record<string, unknown>;
};

export type CodingGuardCheckInput = {
  codingSessionId?: string;
  cwd: string;
  command?: string;
  targetPath?: string;
  targetPaths?: readonly string[];
  operation?: "read" | "write" | "delete" | "exec";
  instruction?: string;
  confirmed?: boolean;
  confirmationToken?: string;
};

export type CodingGuardDecision =
  | {
      allowed: true;
      tier: 1 | 2;
      actionKind: CodingActionKind;
      reason: string;
      confirmedByToken?: boolean;
    }
  | {
      allowed: false;
      status: "requires_confirmation";
      tier: 3;
      actionKind: CodingActionKind;
      reason: string;
      reasonZh: string;
      pendingAction: CodingPendingAction;
      confirmCardPayload: CodingActionConfirmCardPayload;
    };

export type CodingProgressPhase =
  | "starting"
  | "worktree_ready"
  | "agent_running"
  | "extracting_diff"
  | "waiting_confirmation"
  | "completed"
  | "failed"
  | "stopped";

export type CodingProgressEvent = {
  codingSessionId: string;
  turnIndex: number;
  phase: CodingProgressPhase;
  message: string;
  currentFile?: string;
  currentCommand?: string;
  elapsedMs: number;
  timestamp: string;
};

export type CodingDiffSnapshot = {
  isGitRepo: boolean;
  headCommit: string | null;
  branchName: string | null;
  filesChanged: CodingFileChange[];
  diffStat: string;
  diffPreview: string;
  diffTruncated: boolean;
  totalAdditions: number;
  totalDeletions: number;
  hasUncommittedChanges: boolean;
};

export type CodingSessionTurnSummary = {
  turnIndex: number;
  instruction: string;
  status: CodingSessionStatus;
  summary: string;
  filesChanged: CodingFileChange[];
  diffStat: string;
  commandsRun: CodingCommandResult[];
  testSummary?: CodingTestSummary;
  openQuestions: string[];
  rehydrated?: boolean;
  backendSessionId?: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  pendingAction?: CodingPendingAction;
};

export type CodingSessionRecord = {
  codingSessionId: string;
  taskId?: string;
  title: string;
  agentId: string;
  model?: string;
  effort?: ReasoningEffort;
  backendSessionRef: CodingBackendSessionRef | null;
  repoRoot: string;
  cwd: string;
  worktreeMode: CodingWorktreeMode;
  worktreePath: string | null;
  branchName: string | null;
  baseCommit: string | null;
  status: CodingSessionStatus;
  turns: CodingSessionTurnSummary[];
  pendingAction: CodingPendingAction | null;
  createdAt: string;
  updatedAt: string;
};

export type CodingSessionTurnResult = {
  codingSessionId: string;
  taskId?: string;
  turnIndex: number;
  status: CodingSessionStatus;
  summary: string;
  filesChanged: CodingFileChange[];
  diffStat: string;
  diffPreview: string;
  diffTruncated: boolean;
  commandsRun: CodingCommandResult[];
  testSummary?: CodingTestSummary;
  openQuestions: string[];
  branchName: string | null;
  worktreePath: string | null;
  cwd: string;
  repoRoot: string;
  worktreeMode: CodingWorktreeMode;
  backendSessionRef: CodingBackendSessionRef | null;
  rehydrated: boolean;
  durationMs: number;
  pendingAction?: CodingPendingAction;
  confirmCardPayload?: CodingActionConfirmCardPayload;
};

export type CodingContinuationContext = {
  codingSessionId: string;
  title: string;
  repoRoot: string;
  cwd: string;
  worktreeMode: CodingWorktreeMode;
  branchName: string | null;
  previousTurns: Array<{
    turnIndex: number;
    instruction: string;
    status: CodingSessionStatus;
    summary: string;
    filesChanged: string[];
    testSummary?: CodingTestSummary;
  }>;
  currentDiffStat: string;
  currentFilesChanged: string[];
  reason: string;
};

export type CodingAgentRunRequest = {
  codingSessionId: string;
  turnIndex: number;
  agentId: string;
  model?: string;
  effort?: ReasoningEffort;
  cwd: string;
  repoRoot: string;
  worktreeMode: CodingWorktreeMode;
  branchName: string | null;
  instruction: string;
  systemPrompt: string;
  resumeBackendSessionRef: CodingBackendSessionRef | null;
  continuationContext: CodingContinuationContext | null;
  confirmedAction?: {
    actionKind: CodingActionKind;
    command?: string;
    targetPath?: string;
    confirmationToken?: string;
  };
  signal: AbortSignal;
  onProgress?: (event: Omit<CodingProgressEvent, "codingSessionId" | "turnIndex" | "elapsedMs" | "timestamp">) => void;
  checkActionGuard: (input: Omit<CodingGuardCheckInput, "codingSessionId" | "cwd">) => CodingGuardDecision;
};

export type CodingAgentRunOutput = {
  summary: string;
  backendSessionRef: CodingBackendSessionRef | null;
  commandsRun?: CodingCommandResult[];
  testSummary?: CodingTestSummary;
  openQuestions?: string[];
  rehydrated?: boolean;
  sessionExpired?: boolean;
  rawOutput?: string;
  pendingConfirmation?: {
    pendingAction: CodingPendingAction;
    confirmCardPayload: CodingActionConfirmCardPayload;
  };
};

export interface CodingAgentBackendRunner {
  runTurn(req: CodingAgentRunRequest): Promise<CodingAgentRunOutput>;
  stopSession?(
    codingSessionId: string,
    backendSessionRef?: CodingBackendSessionRef | null,
  ): Promise<void>;
  dispose?(): Promise<void>;
}

export type CodingSessionErrorCode =
  | "invalid_input"
  | "unauthorized_path"
  | "sensitive_path"
  | "not_found"
  | "not_git_repo"
  | "worktree_dirty"
  | "worktree_error"
  | "session_running"
  | "confirmation_required"
  | "invalid_confirmation"
  | "aborted"
  | "runner_error";

export class CodingSessionError extends Error {
  readonly code: CodingSessionErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: CodingSessionErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CodingSessionError";
    this.code = code;
    this.details = details;
  }
}

export class BackendSessionInvalidError extends Error {
  readonly backendSessionId?: string;

  constructor(message: string, backendSessionId?: string) {
    super(message);
    this.name = "BackendSessionInvalidError";
    this.backendSessionId = backendSessionId;
  }
}

export type StartCodingSessionInput = {
  targetDir: string;
  instruction: string;
  title?: string;
  taskId?: string;
  agentId?: string;
  model?: string;
  effort?: ReasoningEffort;
  worktreeMode?: CodingWorktreeMode;
  branchPrefix?: string;
  command?: string;
  targetPaths?: readonly string[];
  confirmed?: boolean;
  confirmationToken?: string;
  signal?: AbortSignal;
  onProgress?: (event: CodingProgressEvent) => void;
};

export type SendCodingInstructionOptions = {
  command?: string;
  targetPaths?: readonly string[];
  confirmed?: boolean;
  confirmationToken?: string;
  interruptRunning?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: CodingProgressEvent) => void;
};

export type InspectCodingSessionOptions = {
  filePath?: string;
  includeFullDiff?: boolean;
  maxDiffChars?: number;
};

export type InspectCodingSessionResult = {
  session: CodingSessionRecord;
  diff: CodingDiffSnapshot;
  fileDiff?: {
    path: string;
    diff: string;
    truncated: boolean;
  };
};

export type ListCodingSessionsFilter = {
  taskId?: string;
  status?: CodingSessionStatus;
  limit?: number;
};

export type WorktreeCleanupResult = {
  codingSessionId: string;
  cleaned: boolean;
  blocked: boolean;
  worktreePath: string | null;
  branchName: string | null;
  branchDeleted: boolean;
  uncommittedCount: number;
  unmergedCommitCount: number;
  reason: string;
  hint?: string;
};
