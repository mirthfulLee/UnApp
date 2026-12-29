import "./codingSessionBlocks.css";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  defineComponent,
  useIsStreaming,
} from "@openuidev/react-lang";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FolderGit2,
  GitBranch,
  Layers,
  LoaderCircle,
  MinusCircle,
  Send,
  ShieldAlert,
  Terminal,
  XCircle,
} from "lucide-react";
import { local } from "../../i18n.ts";
import { apiFetch } from "../../desktopLinkClient.ts";
import type { PendingApprovalProposalDto } from "../../taskRunnerClient.ts";
import { useOpenUICanvas } from "../context.tsx";
import {
  CODING_OPENUI_COMPONENT_NAMES,
  CODING_OPENUI_COMPONENT_SPECS,
  CODING_OPENUI_PROMPT_SPEC,
  CodeDiffFileSchema,
  CodeDiffViewerSchema,
  CodingQuickActionSchema,
  CodingSessionCardSchema,
  TestRunItemSchema,
  TestRunSummarySchema,
  buildCodingSessionFollowupPayload,
  computeDiffCollapse,
  normalizeCodeDiffViewerProps,
  normalizeCodingSessionCardProps,
  normalizeTestRunSummaryProps,
  parseUnifiedDiff,
  sanitizeCodingPathsForShare,
  type CodeDiffFileData,
  type CodeDiffViewerData,
  type CodingQuickActionData,
  type CodingSessionCardData,
  type CodingSessionFollowupPayload,
  type CodingSessionStatus,
  type DiffFileStatus,
  type TestRunItemData,
  type TestRunStatus,
  type TestRunSummaryData,
} from "./codingSessionHelpers.ts";

export {
  CODING_OPENUI_COMPONENT_NAMES,
  CODING_OPENUI_COMPONENT_SPECS,
  CODING_OPENUI_PROMPT_SPEC,
  CodeDiffFileSchema,
  CodeDiffViewerSchema,
  CodingQuickActionSchema,
  CodingSessionCardSchema,
  TestRunItemSchema,
  TestRunSummarySchema,
  buildCodingSessionFollowupPayload,
  computeDiffCollapse,
  normalizeCodeDiffViewerProps,
  normalizeCodingSessionCardProps,
  normalizeTestRunSummaryProps,
  parseUnifiedDiff,
  sanitizeCodingPathsForShare,
};

function copyToClipboard(text: string): boolean {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* ignore clipboard permission failure */
  }
  return false;
}

// --- 1. CodingSessionCard ---

function sessionStatusLabel(status: CodingSessionStatus): string {
  switch (status) {
    case "running":
      return local("Running", "运行中");
    case "completed":
      return local("Completed", "已完成");
    case "waiting_approval":
      return local("Needs approval", "待确认");
    case "stopped":
      return local("Stopped", "已停止");
    case "failed":
      return local("Failed", "执行失败");
    case "idle":
      return local("Ready", "待命");
  }
}

function SessionStatusIcon({ status }: { status: CodingSessionStatus }) {
  switch (status) {
    case "running":
      return <LoaderCircle size={12} className="ouiCodingSpin" />;
    case "completed":
      return <CheckCircle2 size={12} />;
    case "waiting_approval":
      return <ShieldAlert size={12} />;
    case "failed":
      return <XCircle size={12} />;
    case "stopped":
    case "idle":
    default:
      return <MinusCircle size={12} />;
  }
}

function defaultQuickActions(): CodingQuickActionData[] {
  return [
    {
      label: local("Run tests", "运行测试"),
      instruction: local(
        "Run the test suite and summarize any failures.",
        "运行测试套件并汇总结果。",
      ),
      actionKind: "test",
    },
    {
      label: local("Review edge cases", "审查边界情况"),
      instruction: local(
        "Review edge cases, error handling, and potential regressions in the current diff.",
        "审查当前改动中的边界情况、错误处理与潜在回归风险。",
      ),
      actionKind: "review",
    },
    {
      label: local("Prepare commit", "准备提交"),
      instruction: local(
        "Check git status and prepare a clean commit without pushing.",
        "检查 git status 并准备清晰的提交（暂不 push）。",
      ),
      actionKind: "commit",
    },
  ];
}

export interface CodingSessionCardViewProps {
  data: CodingSessionCardData;
  isStreaming?: boolean;
  taskId?: string;
  onDispatchFollowup?: (
    prompt: string,
    context: CodingSessionFollowupPayload["context"],
  ) => void;
  onMutationProposal?: (proposal: PendingApprovalProposalDto) => void;
  onNotifyUpdated?: () => void;
}

type LiveCodingSessionPatch = {
  status?: CodingSessionStatus;
  turn?: number;
  turnLabel?: string;
  summary?: string;
  branch?: string;
  pendingApprovalAction?: string;
  approvalProposalId?: string;
};

function mapHostStatusToCardStatus(raw?: unknown): CodingSessionStatus | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().toLowerCase();
  if (s === "waiting_confirmation" || s === "requires_confirmation" || s === "waiting_approval") {
    return "waiting_approval";
  }
  if (s === "running" || s === "completed" || s === "stopped" || s === "failed" || s === "idle") {
    return s;
  }
  return undefined;
}

export function CodingSessionCardView({
  data,
  isStreaming = false,
  taskId,
  onDispatchFollowup,
  onMutationProposal,
  onNotifyUpdated,
}: CodingSessionCardViewProps) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [lastFeedback, setLastFeedback] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [livePatch, setLivePatch] = useState<LiveCodingSessionPatch | null>(null);

  const effectiveData = useMemo<CodingSessionCardData>(() => {
    if (!livePatch) return data;
    return {
      ...data,
      status: livePatch.status ?? data.status,
      turnLabel: livePatch.turnLabel ?? data.turnLabel,
      summary: livePatch.summary ?? data.summary,
      branch: livePatch.branch ?? data.branch,
      pendingApprovalAction:
        livePatch.pendingApprovalAction !== undefined
          ? livePatch.pendingApprovalAction || undefined
          : data.pendingApprovalAction,
      approvalProposalId:
        livePatch.approvalProposalId !== undefined
          ? livePatch.approvalProposalId || undefined
          : data.approvalProposalId,
    };
  }, [data, livePatch]);

  const hydrateLiveSession = useCallback(async () => {
    const sid = data.codingSessionId.trim();
    if (!sid || !sid.startsWith("cs_")) return;
    try {
      const res = await apiFetch(
        `/api/coding-sessions/${encodeURIComponent(sid)}`,
        {
          method: "GET",
          credentials: "same-origin",
          headers: { "X-Personal-Agent": "1" },
          signal: AbortSignal.timeout(5_000),
        },
      );
      if (!res.ok) return;
      const body = (await res.json().catch(() => null)) as {
        session?: {
          status?: string;
          branchName?: string | null;
          turns?: Array<{ turnIndex?: number; summary?: string }>;
          pendingAction?: { command?: string; summary?: string } | null;
        };
      } | null;
      const sess = body?.session;
      if (!sess) return;
      const turnCount = Array.isArray(sess.turns) ? sess.turns.length : 0;
      const lastTurn = turnCount > 0 ? sess.turns![turnCount - 1] : undefined;
      const nextStatus = mapHostStatusToCardStatus(sess.status);
      setLivePatch({
        ...(nextStatus ? { status: nextStatus } : {}),
        ...(turnCount > 0
          ? { turn: turnCount, turnLabel: `Turn ${turnCount}` }
          : {}),
        ...(lastTurn?.summary ? { summary: lastTurn.summary } : {}),
        ...(sess.branchName ? { branch: sess.branchName } : {}),
        pendingApprovalAction: sess.pendingAction
          ? sess.pendingAction.command || sess.pendingAction.summary || ""
          : "",
      });
    } catch {
      /* ignore offline or non-host session id */
    }
  }, [data.codingSessionId]);

  useEffect(() => {
    setLivePatch(null);
    void hydrateLiveSession();
  }, [hydrateLiveSession, data.turnLabel, data.summary, data.status]);

  useEffect(() => {
    const onUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ codingSessionId?: string }>).detail;
      if (
        !detail?.codingSessionId ||
        detail.codingSessionId === data.codingSessionId
      ) {
        void hydrateLiveSession();
      }
    };
    window.addEventListener("unapp:coding-session-updated", onUpdated);
    return () =>
      window.removeEventListener("unapp:coding-session-updated", onUpdated);
  }, [data.codingSessionId, hydrateLiveSession]);

  const presets = useMemo(
    () =>
      effectiveData.quickActions.length > 0
        ? effectiveData.quickActions
        : defaultQuickActions(),
    [effectiveData.quickActions],
  );

  const sendDirectToHost = async (
    payload: CodingSessionFollowupPayload,
  ): Promise<boolean> => {
    if (!payload.endpoint) return false;
    const res = await apiFetch(payload.endpoint, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Personal-Agent": "1",
      },
      body: JSON.stringify({
        instruction: payload.instruction,
        ...(taskId ? { taskId } : {}),
        presetKind: payload.context.presetKind,
        requiresApproval: payload.context.requiresApproval,
        approvalProposalId: payload.context.approvalProposalId,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: string;
      turnIndex?: number;
      summary?: string;
      branchName?: string | null;
      pendingAction?: { command?: string; summary?: string };
      proposal?: PendingApprovalProposalDto;
      error?: string;
      detail?: string;
    };
    if (!res.ok && body.status !== "requires_confirmation") {
      throw new Error(body.detail || body.error || `HTTP ${res.status}`);
    }
    const nextStatus = mapHostStatusToCardStatus(body.status);
    setLivePatch((prev) => ({
      ...(prev ?? {}),
      ...(nextStatus ? { status: nextStatus } : {}),
      ...(typeof body.turnIndex === "number" && body.turnIndex > 0
        ? { turn: body.turnIndex, turnLabel: `Turn ${body.turnIndex}` }
        : {}),
      ...(body.summary ? { summary: body.summary } : {}),
      ...(body.branchName ? { branch: body.branchName } : {}),
      pendingApprovalAction: body.pendingAction
        ? body.pendingAction.command || body.pendingAction.summary || ""
        : "",
      ...(body.proposal?.proposalId
        ? { approvalProposalId: body.proposal.proposalId }
        : {}),
    }));
    if (body.proposal) {
      onMutationProposal?.(body.proposal);
    }
    onNotifyUpdated?.();
    window.dispatchEvent(
      new CustomEvent("unapp:coding-session-updated", {
        detail: { codingSessionId: payload.codingSessionId },
      }),
    );
    return true;
  };

  const sendInstruction = async (
    instruction: string,
    opts?: {
      presetKind?: string;
      requiresApproval?: boolean;
      preferDirect?: boolean;
    },
  ) => {
    const clean = instruction.trim();
    if (!clean || sending || isStreaming) return;
    setErrorMsg("");
    setSending(true);

    const payload = buildCodingSessionFollowupPayload({
      codingSessionId: effectiveData.codingSessionId,
      instruction: clean,
      presetKind: opts?.presetKind,
      repo: effectiveData.repo,
      branch: effectiveData.branch,
      agent: effectiveData.agent,
      model: effectiveData.model,
      requiresApproval: opts?.requiresApproval,
      approvalProposalId: effectiveData.approvalProposalId,
    });

    try {
      if (opts?.preferDirect && payload.endpoint) {
        await sendDirectToHost(payload);
      } else if (onDispatchFollowup) {
        onDispatchFollowup(payload.prompt, payload.context);
      } else if (payload.endpoint) {
        await sendDirectToHost(payload);
      }
      setLastFeedback(
        effectiveData.shortSessionId
          ? local(
              `Sent to session ${effectiveData.shortSessionId}`,
              `已发送至会话 ${effectiveData.shortSessionId}`,
            )
          : local("Instruction sent", "指令已发送"),
      );
      setTimeout(() => setLastFeedback(""), 2400);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : local(
              "Could not send follow-up instruction.",
              "发送后续指令失败，请重试。",
            ),
      );
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const clean = draft.trim();
    if (!clean) return;
    setDraft("");
    void sendInstruction(clean, { presetKind: "custom" });
  };

  const handleCopySessionId = () => {
    if (!data.codingSessionId) return;
    if (copyToClipboard(data.codingSessionId)) {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1600);
    }
  };

  const displayTitle =
    effectiveData.title || local("Coding Agent Session", "独立开发会话");

  return (
    <section
      className={`ouiCodingCard status-${effectiveData.status}`}
      data-coding-session-card={effectiveData.codingSessionId || "anonymous"}
      data-coding-status={effectiveData.status}
      data-coding-turn-count={livePatch?.turn ?? undefined}
    >
      <header className="ouiCodingHead">
        <div className="ouiCodingTitleBlock">
          <span className="ouiCodingIconBadge" aria-hidden="true">
            <Terminal size={15} />
          </span>
          <div className="ouiCodingTitleText">
            <div className="ouiCodingTitleRow">
              <h3 className="ouiCodingTitle">{displayTitle}</h3>
              {effectiveData.shortSessionId && (
                <button
                  type="button"
                  className="ouiCodingIdChip"
                  title={effectiveData.codingSessionId}
                  data-coding-copy-id=""
                  onClick={handleCopySessionId}
                >
                  <code>{effectiveData.shortSessionId}</code>
                  {copiedId ? <Check size={11} /> : <Copy size={11} />}
                </button>
              )}
            </div>
          </div>
        </div>

        <span
          className={`ouiCodingStatusPill status-${effectiveData.status}`}
          data-coding-status-badge=""
        >
          <SessionStatusIcon status={effectiveData.status} />
          <span>{sessionStatusLabel(effectiveData.status)}</span>
        </span>
      </header>

      <div className="ouiCodingMetaStrip">
        {(effectiveData.agent || effectiveData.model) && (
          <span
            className={`ouiCodingMetaChip agent-${effectiveData.agentTone}`}
            data-coding-agent=""
          >
            {effectiveData.agent && <strong>{effectiveData.agent}</strong>}
            {effectiveData.agent && effectiveData.model && <span className="ouiCodingMetaSep">·</span>}
            {effectiveData.model && <span>{effectiveData.model}</span>}
          </span>
        )}

        {(effectiveData.repo || effectiveData.branch) && (
          <span className="ouiCodingMetaChip" data-coding-repo="">
            <GitBranch size={12} />
            {effectiveData.repo && <strong>{effectiveData.repo}</strong>}
            {effectiveData.repo && effectiveData.branch && <span className="ouiCodingMetaSep">/</span>}
            {effectiveData.branch && <code>{effectiveData.branch}</code>}
          </span>
        )}

        {effectiveData.isWorktree && (
          <span
            className="ouiCodingMetaChip tone-worktree"
            data-coding-worktree=""
          >
            <FolderGit2 size={12} />
            <span>
              {effectiveData.worktreeLabel && effectiveData.worktreeLabel !== "git-worktree"
                ? `git-worktree · ${effectiveData.worktreeLabel}`
                : "git-worktree"}
            </span>
          </span>
        )}

        {effectiveData.turnLabel && (
          <span className="ouiCodingMetaChip" data-coding-turn="">
            <Layers size={12} />
            <span>{effectiveData.turnLabel}</span>
          </span>
        )}
      </div>

      {effectiveData.summary && (
        <p className="ouiCodingSummary" data-coding-summary="">
          {effectiveData.summary}
        </p>
      )}

      {effectiveData.pendingApprovalAction && (
        <div
          className="ouiCodingApprovalBar"
          data-coding-approval-banner=""
          role="region"
          aria-label={local("Pending approval", "高敏操作待确认")}
        >
          <div className="ouiCodingApprovalInfo">
            <span className="ouiCodingApprovalTag">
              <ShieldAlert size={13} />
              {local("Needs confirmation", "高敏操作待确认")}
            </span>
            <code className="ouiCodingApprovalCmd">
              {effectiveData.pendingApprovalAction}
            </code>
          </div>
          <div className="ouiCodingApprovalBtns">
            <button
              type="button"
              className="ouiBtn secondary ouiBtnSm"
              disabled={sending || isStreaming}
              data-coding-approval="hold"
              onClick={() =>
                void sendInstruction(
                  local(
                    `Hold off on "${effectiveData.pendingApprovalAction}" for now and let me review first.`,
                    `暂缓执行“${effectiveData.pendingApprovalAction}”，我先审阅变更。`,
                  ),
                  { presetKind: "reject_action", requiresApproval: true },
                )
              }
            >
              {local("Hold", "暂缓")}
            </button>
            <button
              type="button"
              className="ouiBtn primary ouiBtnSm"
              disabled={sending || isStreaming}
              data-coding-approval="approve"
              onClick={() =>
                void sendInstruction(
                  local(
                    `Approved: proceed with "${effectiveData.pendingApprovalAction}".`,
                    `已确认：继续执行“${effectiveData.pendingApprovalAction}”。`,
                  ),
                  { presetKind: "approve_action", requiresApproval: true },
                )
              }
            >
              <Check size={13} />
              {local("Approve & Run", "确认执行")}
            </button>
          </div>
        </div>
      )}

      <div className="ouiCodingComposer">
        <div className="ouiCodingPresetRow" data-coding-presets="">
          {presets.map((preset, idx) => (
            <button
              key={`${preset.label}-${idx}`}
              type="button"
              className={
                preset.requiresApproval
                  ? "ouiCodingPresetChip requires-approval"
                  : "ouiCodingPresetChip"
              }
              disabled={sending || isStreaming}
              data-coding-preset={preset.actionKind || `preset-${idx}`}
              onClick={() =>
                void sendInstruction(preset.instruction, {
                  presetKind: preset.actionKind || "preset",
                  requiresApproval: preset.requiresApproval,
                })
              }
            >
              {preset.requiresApproval && <ShieldAlert size={11} />}
              <span>{preset.label}</span>
            </button>
          ))}
        </div>

        <form className="ouiCodingFollowupForm" onSubmit={handleSubmit}>
          <input
            type="text"
            className="ouiCodingFollowupInput"
            value={draft}
            disabled={sending || isStreaming}
            placeholder={local(
              "Continue instructing this coding session…",
              "继续向该会话发送指令…",
            )}
            aria-label={local(
              "Follow-up instruction for coding session",
              "向该开发会话发送后续指令",
            )}
            data-coding-followup-input=""
            onChange={(e) => setDraft(e.target.value)}
          />
          <button
            type="submit"
            className="ouiBtn primary ouiBtnSm ouiCodingSendBtn"
            disabled={!draft.trim() || sending || isStreaming}
            data-coding-followup-submit=""
          >
            {sending ? (
              <LoaderCircle size={13} className="ouiCodingSpin" />
            ) : (
              <Send size={13} />
            )}
            <span>{local("Send", "发送")}</span>
          </button>
        </form>

        {lastFeedback && (
          <div className="ouiCodingFeedback" role="status">
            <Check size={12} />
            <span>{lastFeedback}</span>
          </div>
        )}
        {errorMsg && (
          <div className="ouiCodingError" role="alert">
            <XCircle size={12} />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>
    </section>
  );
}

// --- 2. CodeDiffViewer ---

function diffStatusTitle(status: DiffFileStatus): string {
  switch (status) {
    case "A":
      return local("Added", "新增");
    case "D":
      return local("Deleted", "删除");
    case "R":
      return local("Renamed", "重命名");
    case "U":
      return local("Untracked", "未跟踪");
    case "M":
    default:
      return local("Modified", "修改");
  }
}

function computeStatSegments(additions: number, deletions: number): Array<"add" | "del" | "muted"> {
  const total = additions + deletions;
  if (total <= 0) return ["muted", "muted", "muted", "muted", "muted"];
  const segments = 5;
  let addCount = Math.round((additions / total) * segments);
  if (additions > 0 && addCount === 0) addCount = 1;
  if (deletions > 0 && addCount === segments) addCount = segments - 1;
  const delCount = deletions > 0 ? segments - addCount : 0;
  const out: Array<"add" | "del" | "muted"> = [];
  for (let i = 0; i < addCount; i += 1) out.push("add");
  for (let i = 0; i < delCount; i += 1) out.push("del");
  while (out.length < segments) out.push("muted");
  return out;
}

function CodeDiffFileRow({
  file,
  expanded,
  maxCollapsedLines,
  onToggle,
}: {
  file: CodeDiffFileData;
  expanded: boolean;
  maxCollapsedLines: number;
  onToggle: () => void;
}) {
  const [fullExpanded, setFullExpanded] = useState(false);
  const [copiedKind, setCopiedKind] = useState<"path" | "patch" | null>(null);

  const parsed = useMemo(
    () => (expanded ? parseUnifiedDiff(file.diff) : null),
    [expanded, file.diff],
  );
  const collapse = useMemo(
    () =>
      parsed
        ? computeDiffCollapse(parsed.lines, {
            maxLines: maxCollapsedLines,
            expanded: fullExpanded,
          })
        : null,
    [parsed, maxCollapsedLines, fullExpanded],
  );

  const handleCopy = (kind: "path" | "patch", value: string) => {
    if (!value) return;
    if (copyToClipboard(value)) {
      setCopiedKind(kind);
      setTimeout(() => setCopiedKind(null), 1500);
    }
  };

  return (
    <div
      className={expanded ? "ouiDiffFile open" : "ouiDiffFile"}
      data-diff-file={file.path}
      data-diff-status={file.status}
    >
      <div className="ouiDiffFileHeader">
        <button
          type="button"
          className="ouiDiffFileToggle"
          aria-expanded={expanded}
          data-diff-file-toggle={file.path}
          onClick={onToggle}
        >
          <span className="ouiDiffChevron" aria-hidden="true">
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
          <span
            className={`ouiDiffStatusBadge st-${file.status}`}
            title={diffStatusTitle(file.status)}
          >
            {file.status}
          </span>
          <span className="ouiDiffFilePath" title={file.path}>
            {file.status === "R" && file.oldPath ? (
              <>
                <span className="ouiDiffOldPath">{file.oldPath}</span>
                <span className="ouiDiffArrow"> → </span>
                <span>{file.path}</span>
              </>
            ) : (
              file.path
            )}
          </span>
        </button>

        <div className="ouiDiffFileRight">
          <span className="ouiDiffLineCounts">
            {file.additions > 0 && (
              <span className="ouiDiffAddCount">+{file.additions}</span>
            )}
            {file.deletions > 0 && (
              <span className="ouiDiffDelCount">-{file.deletions}</span>
            )}
            {file.additions === 0 && file.deletions === 0 && (
              <span className="ouiDiffZeroCount">0</span>
            )}
          </span>

          <div className="ouiDiffFileActions">
            <button
              type="button"
              className="ouiDiffMiniBtn"
              title={local("Copy file path", "复制文件路径")}
              aria-label={local("Copy file path", "复制文件路径")}
              data-diff-copy-path={file.path}
              onClick={() => handleCopy("path", file.path)}
            >
              {copiedKind === "path" ? <Check size={12} /> : <Copy size={12} />}
            </button>
            {file.diff.trim() && (
              <button
                type="button"
                className="ouiDiffMiniBtn"
                title={local("Copy patch", "复制补丁片段")}
                aria-label={local("Copy patch", "复制补丁片段")}
                data-diff-copy-patch={file.path}
                onClick={() => handleCopy("patch", file.diff)}
              >
                {copiedKind === "patch" ? (
                  <Check size={12} />
                ) : (
                  <FileCode2 size={12} />
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {expanded && (
        <div className="ouiDiffBody" data-diff-body={file.path}>
          {collapse && collapse.visibleLines.length > 0 ? (
            <>
              <div className="ouiDiffCodeScroll">
                <table className="ouiDiffTable" role="presentation">
                  <tbody>
                    {collapse.visibleLines.map((line, idx) => {
                      const prefix =
                        line.kind === "add"
                          ? "+"
                          : line.kind === "del"
                            ? "-"
                            : line.kind === "context"
                              ? " "
                              : "";
                      return (
                        <tr
                          key={idx}
                          className={`ouiDiffLine kind-${line.kind}`}
                          data-diff-line-kind={line.kind}
                        >
                          <td className="ouiDiffGutter" aria-hidden="true">
                            {line.oldLineNumber ?? ""}
                          </td>
                          <td className="ouiDiffGutter" aria-hidden="true">
                            {line.newLineNumber ?? ""}
                          </td>
                          <td className="ouiDiffPrefix" aria-hidden="true">
                            {prefix}
                          </td>
                          <td className="ouiDiffCode">
                            <span>{line.content}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {collapse.needsCollapse && (
                <div className="ouiDiffCollapseBar">
                  <button
                    type="button"
                    className="ouiDiffCollapseBtn"
                    data-diff-expand-all-lines={file.path}
                    onClick={() => setFullExpanded((v) => !v)}
                  >
                    {collapse.isCollapsed
                      ? local(
                          `Show all ${collapse.totalLines} lines (+${collapse.hiddenCount} hidden)`,
                          `展开全部 ${collapse.totalLines} 行（剩余 ${collapse.hiddenCount} 行）`,
                        )
                      : local("Collapse long diff", "收起超长 Diff")}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="ouiDiffEmptyNote">
              {local(
                "No inline diff hunk available for this file.",
                "该文件暂无内联 Diff 片段。",
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function CodeDiffViewerView({ data }: { data: CodeDiffViewerData }) {
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    const singleWithDiff =
      data.files.length === 1 && Boolean(data.files[0]?.diff.trim());
    for (const f of data.files) {
      if (f.defaultExpanded !== undefined) {
        init[f.path] = f.defaultExpanded;
      } else if (singleWithDiff) {
        init[f.path] = true;
      }
    }
    return init;
  });

  const segments = useMemo(
    () => computeStatSegments(data.totalAdditions, data.totalDeletions),
    [data.totalAdditions, data.totalDeletions],
  );

  const allExpanded =
    data.files.length > 0 && data.files.every((f) => Boolean(expandedMap[f.path]));

  const toggleAll = () => {
    const nextVal = !allExpanded;
    const next: Record<string, boolean> = {};
    for (const f of data.files) next[f.path] = nextVal;
    setExpandedMap(next);
  };

  return (
    <section
      className="ouiDiffViewer"
      data-code-diff-viewer=""
      data-diff-file-count={data.totalFiles}
    >
      <header className="ouiDiffSummaryBar">
        <div className="ouiDiffSummaryLeft">
          <h3 className="ouiDiffTitle">
            {data.title || local("Changed files", "代码变更审阅")}
          </h3>
          <span className="ouiDiffCountPill">
            {local(
              `${data.totalFiles} file${data.totalFiles === 1 ? "" : "s"}`,
              `${data.totalFiles} 个文件`,
            )}
          </span>
          <span className="ouiDiffTotals">
            <span className="ouiDiffAddCount">+{data.totalAdditions}</span>
            <span className="ouiDiffDelCount">-{data.totalDeletions}</span>
          </span>
          <span className="ouiDiffStatBlocks" aria-hidden="true">
            {segments.map((seg, i) => (
              <span key={i} className={`ouiDiffStatBlock seg-${seg}`} />
            ))}
          </span>
        </div>

        {data.files.length > 1 && (
          <button
            type="button"
            className="ouiDiffExpandAllBtn"
            data-diff-toggle-all=""
            onClick={toggleAll}
          >
            {allExpanded
              ? local("Collapse all", "全部收起")
              : local("Expand all", "全部展开")}
          </button>
        )}
      </header>

      {data.summary && <p className="ouiDiffSummaryText">{data.summary}</p>}

      {data.files.length === 0 ? (
        <div className="ouiDiffEmptyNote">
          {local("No changed files reported.", "暂无文件变更记录。")}
        </div>
      ) : (
        <div className="ouiDiffFileList">
          {data.files.map((file) => (
            <CodeDiffFileRow
              key={`${file.status}:${file.path}`}
              file={file}
              expanded={Boolean(expandedMap[file.path])}
              maxCollapsedLines={data.maxCollapsedLines}
              onToggle={() =>
                setExpandedMap((prev) => ({
                  ...prev,
                  [file.path]: !prev[file.path],
                }))
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}

// --- 3. TestRunSummary ---

function TestStatusIcon({ status }: { status: TestRunStatus }) {
  switch (status) {
    case "passed":
      return <CheckCircle2 size={14} className="ouiTestIcon st-passed" />;
    case "failed":
      return <XCircle size={14} className="ouiTestIcon st-failed" />;
    case "running":
      return (
        <LoaderCircle size={14} className="ouiTestIcon st-running ouiCodingSpin" />
      );
    case "skipped":
    default:
      return <MinusCircle size={14} className="ouiTestIcon st-skipped" />;
  }
}

function TestRunRow({
  run,
  defaultErrorOpen,
}: {
  run: TestRunItemData;
  defaultErrorOpen: boolean;
}) {
  const [errorOpen, setErrorOpen] = useState(defaultErrorOpen);
  const [copiedErr, setCopiedErr] = useState(false);
  const hasError = Boolean(run.errorSummary);

  const countBadge =
    run.total !== undefined
      ? `${run.passed ?? (run.status === "passed" ? run.total : 0)}/${run.total}`
      : run.failed !== undefined && run.failed > 0
        ? local(`${run.failed} failed`, `${run.failed} 失败`)
        : undefined;

  return (
    <li
      className={`ouiTestRow st-${run.status}`}
      data-test-run-status={run.status}
    >
      <div className="ouiTestRowMain">
        <div className="ouiTestRowLeft">
          <TestStatusIcon status={run.status} />
          <div className="ouiTestCmdWrap">
            <code className="ouiTestCmd">{run.command}</code>
            {run.label && <span className="ouiTestLabel">{run.label}</span>}
          </div>
        </div>

        <div className="ouiTestRowRight">
          {countBadge && (
            <span className={`ouiTestCountPill st-${run.status}`}>
              {countBadge}
            </span>
          )}
          {run.duration && (
            <span className="ouiTestDuration">{run.duration}</span>
          )}
          {hasError && (
            <button
              type="button"
              className="ouiTestErrToggle"
              aria-expanded={errorOpen}
              data-test-error-toggle=""
              onClick={() => setErrorOpen((v) => !v)}
            >
              {errorOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span>{errorOpen ? local("Hide error", "收起报错") : local("View error", "查看报错")}</span>
            </button>
          )}
        </div>
      </div>

      {hasError && errorOpen && (
        <div className="ouiTestErrBox" data-test-error-summary="">
          <div className="ouiTestErrHead">
            <span>{local("Failure summary", "失败摘要")}</span>
            <button
              type="button"
              className="ouiDiffMiniBtn"
              title={local("Copy error", "复制错误摘要")}
              onClick={() => {
                if (run.errorSummary && copyToClipboard(run.errorSummary)) {
                  setCopiedErr(true);
                  setTimeout(() => setCopiedErr(false), 1500);
                }
              }}
            >
              {copiedErr ? <Check size={12} /> : <Copy size={12} />}
            </button>
          </div>
          <pre className="ouiTestErrPre">
            <code>{run.errorSummary}</code>
          </pre>
        </div>
      )}
    </li>
  );
}

export function TestRunSummaryView({ data }: { data: TestRunSummaryData }) {
  const [expandedAllPassed, setExpandedAllPassed] = useState(false);

  if (data.totalRuns === 0) {
    return (
      <section
        className="ouiTestSummary is-empty"
        data-test-run-summary=""
        data-test-all-passed="false"
      >
        <div className="ouiTestCompactRow">
          <MinusCircle size={14} className="ouiTestIcon st-skipped" />
          <span className="ouiTestCompactText">
            {data.summary ||
              local(
                "No build or test runs recorded yet.",
                "暂无构建或测试执行记录。",
              )}
          </span>
        </div>
      </section>
    );
  }

  // Compact single-line mode when all checks pass (never crowds the canvas)
  if (data.allPassed && !expandedAllPassed) {
    const compactCounts = data.hasCaseCounts
      ? local(
          `${data.passedRuns}/${data.totalRuns} checks · ${data.totalCasesPassed}/${data.totalCases} passed`,
          `${data.passedRuns}/${data.totalRuns} 项检查 · ${data.totalCasesPassed}/${data.totalCases} 通过`,
        )
      : local(
          `${data.passedRuns}/${data.totalRuns} checks passed`,
          `${data.passedRuns}/${data.totalRuns} 项检查全部通过`,
        );

    return (
      <section
        className="ouiTestSummary is-compact-passed"
        data-test-run-summary=""
        data-test-all-passed="true"
      >
        <div className="ouiTestCompactRow">
          <div className="ouiTestCompactLeft">
            <CheckCircle2 size={15} className="ouiTestIcon st-passed" />
            <strong className="ouiTestCompactTitle">
              {data.title || local("All checks passed", "构建与测试全部通过")}
            </strong>
            <span className="ouiTestCountPill st-passed">{compactCounts}</span>
            {data.summary && (
              <span className="ouiTestCompactSub">{data.summary}</span>
            )}
          </div>
          <button
            type="button"
            className="ouiTestExpandBtn"
            aria-expanded={false}
            data-test-toggle-details=""
            onClick={() => setExpandedAllPassed(true)}
          >
            <span>{local("Details", "展开命令")}</span>
            <ChevronRight size={13} />
          </button>
        </div>
      </section>
    );
  }

  const firstFailedIndex = data.runs.findIndex((r) => r.status === "failed");

  return (
    <section
      className={`ouiTestSummary ${data.failedRuns > 0 ? "has-failures" : data.allPassed ? "all-passed" : "is-active"}`}
      data-test-run-summary=""
      data-test-all-passed={data.allPassed ? "true" : "false"}
    >
      <header className="ouiTestHead">
        <div className="ouiTestHeadLeft">
          {data.failedRuns > 0 ? (
            <XCircle size={15} className="ouiTestIcon st-failed" />
          ) : data.runningRuns > 0 ? (
            <LoaderCircle
              size={15}
              className="ouiTestIcon st-running ouiCodingSpin"
            />
          ) : (
            <CheckCircle2 size={15} className="ouiTestIcon st-passed" />
          )}
          <h3 className="ouiTestTitle">
            {data.title || local("Build & Test Checks", "构建与测试结果")}
          </h3>
          {data.failedRuns > 0 ? (
            <span className="ouiTestCountPill st-failed">
              {local(
                `${data.failedRuns} failed · ${data.passedRuns} passed`,
                `${data.failedRuns} 项失败 · ${data.passedRuns} 项通过`,
              )}
            </span>
          ) : data.runningRuns > 0 ? (
            <span className="ouiTestCountPill st-running">
              {local(
                `${data.runningRuns} running`,
                `${data.runningRuns} 项运行中`,
              )}
            </span>
          ) : (
            <span className="ouiTestCountPill st-passed">
              {local(
                `${data.passedRuns}/${data.totalRuns} passed`,
                `${data.passedRuns}/${data.totalRuns} 通过`,
              )}
            </span>
          )}
        </div>

        {data.allPassed && (
          <button
            type="button"
            className="ouiTestExpandBtn"
            aria-expanded={true}
            data-test-toggle-details=""
            onClick={() => setExpandedAllPassed(false)}
          >
            <span>{local("Compact", "收起为单行")}</span>
            <ChevronDown size={13} />
          </button>
        )}
      </header>

      {data.summary && <p className="ouiTestSummaryText">{data.summary}</p>}

      <ul className="ouiTestList">
        {data.runs.map((run, idx) => (
          <TestRunRow
            key={`${run.command}-${idx}`}
            run={run}
            defaultErrorOpen={idx === firstFailedIndex}
          />
        ))}
      </ul>
    </section>
  );
}

// --- OpenUI `defineComponent` Registration Objects ---

export const CodingQuickActionComp = defineComponent({
  name: "CodingQuickAction",
  props: CodingQuickActionSchema,
  description: "Preset follow-up action button inside CodingSessionCard.",
  component: () => null,
});

export const CodingSessionCardComp = defineComponent({
  name: "CodingSessionCard",
  props: CodingSessionCardSchema,
  description:
    "Independent Coding Agent session control card with inline same-session follow-up input.",
  component: ({ props }) => {
    const canvas = useOpenUICanvas();
    const isStreaming = useIsStreaming();
    const data = useMemo(() => normalizeCodingSessionCardProps(props), [props]);
    return (
      <CodingSessionCardView
        data={data}
        isStreaming={isStreaming}
        taskId={canvas.taskId}
        onMutationProposal={canvas.onMutationProposal}
        onNotifyUpdated={canvas.notifyTaskRunsUpdated}
        onDispatchFollowup={(prompt, context) =>
          canvas.dispatchToAssistant(prompt, context)
        }
      />
    );
  },
});

export const CodeDiffFileComp = defineComponent({
  name: "CodeDiffFile",
  props: CodeDiffFileSchema,
  description: "Single changed file entry inside CodeDiffViewer.",
  component: () => null,
});

export const CodeDiffViewerComp = defineComponent({
  name: "CodeDiffViewer",
  props: CodeDiffViewerSchema,
  description:
    "Structured changed files list with collapsible Unified Diff review and long-diff folding.",
  component: ({ props }) => {
    const data = useMemo(() => normalizeCodeDiffViewerProps(props), [props]);
    return <CodeDiffViewerView data={data} />;
  },
});

export const TestRunItemComp = defineComponent({
  name: "TestRunItem",
  props: TestRunItemSchema,
  description: "Single build/typecheck/test run item inside TestRunSummary.",
  component: () => null,
});

export const TestRunSummaryComp = defineComponent({
  name: "TestRunSummary",
  props: TestRunSummarySchema,
  description:
    "Compact build and test results matrix (single-line when all passed, expandable errors on failure).",
  component: ({ props }) => {
    const data = useMemo(() => normalizeTestRunSummaryProps(props), [props]);
    return <TestRunSummaryView data={data} />;
  },
});

/**
 * Ready-to-register OpenUI component bundle for `unappLibrary` (lazy-loaded with `OpenUICanvas`).
 */
export const CODING_OPENUI_COMPONENTS = [
  CodingSessionCardComp,
  CodingQuickActionComp,
  CodeDiffViewerComp,
  CodeDiffFileComp,
  TestRunSummaryComp,
  TestRunItemComp,
] as const;
