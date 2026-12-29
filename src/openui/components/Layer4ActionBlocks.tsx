import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  FilePenLine,
  GitPullRequest,
  Globe,
  Hand,
  LoaderCircle,
  Monitor,
  OctagonX,
  Pause,
  Play,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import { local } from "../../i18n.ts";
import { apiFetch } from "../../desktopLinkClient.ts";
import {
  controlComputerUseSession,
  type ActionVerificationDto,
  type ComputerUseSessionStatusDto,
} from "../../computerUseClient.ts";
import {
  controlTaskRun,
  decideTaskApproval,
  type ApprovalFieldDto,
  type TaskRunStatusDto,
  type TaskStepStatusDto,
} from "../../taskRunnerClient.ts";
import { useOpenUICanvas } from "../context.tsx";

export interface TaskStepItemData {
  id: string;
  label: string;
  status: TaskStepStatusDto;
  detail?: string;
  duration?: string;
}

function formatDurationMs(ms?: number): string | undefined {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return undefined;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function runStatusLabel(status: TaskRunStatusDto): string {
  switch (status) {
    case "running":
      return local("Running", "执行中");
    case "waiting_approval":
      return local("Needs approval", "待确认");
    case "paused":
      return local("Paused", "已暂停");
    case "completed":
      return local("Completed", "已完成");
    case "cancelled":
      return local("Cancelled", "已取消");
    case "failed":
      return local("Failed", "执行失败");
  }
}

function StepIcon({ status }: { status: TaskStepStatusDto }) {
  switch (status) {
    case "done":
      return <CheckCircle2 size={15} className="ouiStepIcon done" />;
    case "running":
      return <LoaderCircle size={15} className="ouiStepIcon running spin" />;
    case "waiting_approval":
      return <Clock size={15} className="ouiStepIcon waiting" />;
    case "error":
      return <XCircle size={15} className="ouiStepIcon error" />;
    case "skipped":
      return <Circle size={14} className="ouiStepIcon skipped" />;
    default:
      return <Circle size={14} className="ouiStepIcon pending" />;
  }
}

export function TaskProgressView({
  title,
  steps,
  status: propStatus,
  runId,
  summary: propSummary,
}: {
  title: string;
  steps: TaskStepItemData[];
  status?: TaskRunStatusDto;
  runId?: string;
  summary?: string;
}) {
  const { liveRuns, refreshLiveRuns, notifyTaskRunsUpdated } = useOpenUICanvas();
  const [expandedDone, setExpandedDone] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [controlErr, setControlErr] = useState("");

  const liveRun = useMemo(() => {
    if (runId) {
      const exact = liveRuns.find((r) => r.runId === runId);
      if (exact) return exact;
    }
    return liveRuns[0];
  }, [liveRuns, runId]);

  const effectiveSteps: TaskStepItemData[] = useMemo(() => {
    if (liveRun && liveRun.steps.length > 0) {
      return liveRun.steps.map((s) => ({
        id: s.id,
        label: s.label,
        status: s.status,
        detail: s.detail,
        duration: formatDurationMs(s.durationMs),
      }));
    }
    return steps;
  }, [liveRun, steps]);

  const effectiveStatus: TaskRunStatusDto = useMemo(() => {
    if (liveRun) return liveRun.status;
    if (propStatus) return propStatus;
    if (effectiveSteps.some((s) => s.status === "waiting_approval")) {
      return "waiting_approval";
    }
    if (effectiveSteps.some((s) => s.status === "running")) return "running";
    if (effectiveSteps.some((s) => s.status === "error")) return "failed";
    if (
      effectiveSteps.length > 0 &&
      effectiveSteps.every((s) => s.status === "done" || s.status === "skipped")
    ) {
      return "completed";
    }
    return "running";
  }, [liveRun, propStatus, effectiveSteps]);

  const effectiveSummary = liveRun?.summary || propSummary;
  const boundRunId = liveRun?.runId || runId;

  const doneSteps = effectiveSteps.filter(
    (s) => s.status === "done" || s.status === "skipped",
  );
  const activeOrPendingSteps = effectiveSteps.filter(
    (s) => s.status !== "done" && s.status !== "skipped",
  );
  const collapseCompleted =
    doneSteps.length > 0 &&
    activeOrPendingSteps.length > 0 &&
    !expandedDone;

  const visibleSteps = collapseCompleted ? activeOrPendingSteps : effectiveSteps;

  const canPause =
    Boolean(boundRunId) &&
    (effectiveStatus === "running" || effectiveStatus === "waiting_approval");
  const canResume = Boolean(boundRunId) && effectiveStatus === "paused";
  const canCancel =
    Boolean(boundRunId) &&
    (effectiveStatus === "running" ||
      effectiveStatus === "waiting_approval" ||
      effectiveStatus === "paused");

  const handleControl = async (action: "pause" | "resume" | "cancel") => {
    if (!boundRunId || busyAction) return;
    setBusyAction(action);
    setControlErr("");
    try {
      await controlTaskRun(boundRunId, action);
      await refreshLiveRuns();
      notifyTaskRunsUpdated();
    } catch (err) {
      setControlErr(
        err instanceof Error
          ? err.message
          : local("Failed to update task.", "更新任务状态失败。"),
      );
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section
      className={`ouiTaskProgress status-${effectiveStatus}`}
      data-task-progress=""
      data-task-status={effectiveStatus}
      data-run-id={boundRunId || undefined}
    >
      <div className="ouiTaskProgressHead">
        <div className="ouiTaskProgressTitleRow">
          <h3 className="ouiTaskProgressTitle">{title}</h3>
          <span
            className={`ouiTaskStatusPill status-${effectiveStatus}`}
            data-task-status-badge=""
          >
            {runStatusLabel(effectiveStatus)}
          </span>
        </div>
        {(canPause || canResume || canCancel) && (
          <div className="ouiTaskProgressControls">
            {canPause && (
              <button
                type="button"
                className="ouiBtn secondary ouiBtnSm"
                disabled={busyAction !== null}
                data-task-control="pause"
                onClick={() => void handleControl("pause")}
              >
                <Pause size={13} />
                {local("Pause", "暂停")}
              </button>
            )}
            {canResume && (
              <button
                type="button"
                className="ouiBtn primary ouiBtnSm"
                disabled={busyAction !== null}
                data-task-control="resume"
                onClick={() => void handleControl("resume")}
              >
                <Play size={13} />
                {local("Resume", "继续")}
              </button>
            )}
            {canCancel && (
              <button
                type="button"
                className="ouiBtn ghost ouiBtnSm"
                disabled={busyAction !== null}
                data-task-control="cancel"
                onClick={() => void handleControl("cancel")}
              >
                <X size={13} />
                {local("Cancel", "取消")}
              </button>
            )}
          </div>
        )}
      </div>

      {effectiveSummary && (
        <p className="ouiTaskProgressSummary">{effectiveSummary}</p>
      )}

      {doneSteps.length > 0 && activeOrPendingSteps.length > 0 && (
        <button
          type="button"
          className="ouiTaskCollapseBtn"
          data-task-toggle-done=""
          aria-expanded={expandedDone}
          onClick={() => setExpandedDone((v) => !v)}
        >
          {expandedDone ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>
            {expandedDone
              ? local(
                  `Hide ${doneSteps.length} completed step${doneSteps.length > 1 ? "s" : ""}`,
                  `收起 ${doneSteps.length} 个已完成步骤`,
                )
              : local(
                  `${doneSteps.length} completed step${doneSteps.length > 1 ? "s" : ""}`,
                  `已完成 ${doneSteps.length} 个步骤（点击展开）`,
                )}
          </span>
        </button>
      )}

      <ol className="ouiTaskStepList">
        {visibleSteps.map((step) => (
          <li
            key={step.id}
            className={`ouiTaskStepItem status-${step.status}`}
            data-task-step={step.id}
            data-step-status={step.status}
          >
            <StepIcon status={step.status} />
            <div className="ouiTaskStepBody">
              <div className="ouiTaskStepTop">
                <span className="ouiTaskStepLabel">{step.label}</span>
                {step.duration && (
                  <span className="ouiTaskStepDuration">{step.duration}</span>
                )}
              </div>
              {step.detail && (
                <small className="ouiTaskStepDetail">{step.detail}</small>
              )}
            </div>
          </li>
        ))}
      </ol>

      {controlErr && <p className="ouiActionError">{controlErr}</p>}
    </section>
  );
}

function actionKindBadge(actionKind?: string): {
  label: string;
  icon: "file" | "github" | "web" | "shield";
} {
  const k = (actionKind ?? "").toLowerCase();
  if (k.includes("overwrite")) {
    return {
      label: local("Overwrite local file", "覆盖本地文件"),
      icon: "file",
    };
  }
  if (k.includes("append")) {
    return {
      label: local("Append to local file", "追加到本地文件"),
      icon: "file",
    };
  }
  if (k.includes("rename")) {
    return {
      label: local("Rename local file", "重命名本地文件"),
      icon: "file",
    };
  }
  if (k.includes("local_files") || k.includes("save_file") || k.includes("draft")) {
    return {
      label: local("Save local file", "写入本地文件"),
      icon: "file",
    };
  }
  if (k.includes("github.comment")) {
    return {
      label: local("Post GitHub comment", "发送外部评论"),
      icon: "github",
    };
  }
  if (k.includes("github.create")) {
    return {
      label: local("Create GitHub issue", "创建 GitHub Issue"),
      icon: "github",
    };
  }
  if (k.includes("webhook")) {
    return {
      label: local("Send external request", "发送外部请求"),
      icon: "web",
    };
  }
  if (k.includes("xiaohongshu") || k.includes("xhs")) {
    return {
      label: local("Publish Xiaohongshu note", "发布小红书笔记"),
      icon: "web",
    };
  }
  if (k.includes("feishu") || k.includes("slack") || k.includes("telegram")) {
    return {
      label: local("Send outbound message", "外发办公消息"),
      icon: "web",
    };
  }
  if (k.includes("apple_imessage") || k.includes("apple_mail")) {
    return {
      label: local("Send via Mac app", "通过 Mac 原生应用发送"),
      icon: "shield",
    };
  }
  if (k.includes("apple_shortcuts")) {
    return {
      label: local("Run Mac Shortcut", "运行快捷指令"),
      icon: "shield",
    };
  }
  if (k.includes("computer_use")) {
    return {
      label: local("Desktop action", "桌面交互操作"),
      icon: "shield",
    };
  }
  if (k.includes("git_push") || k.includes("gh_pr")) {
    return {
      label: local("Remote Git / PR action", "远程 Git / PR 操作"),
      icon: "github",
    };
  }
  if (
    k.includes("git_reset") ||
    k.includes("git_clean") ||
    k.includes("git_branch_force") ||
    k.includes("package_publish") ||
    k.includes("out_of_bounds_write") ||
    k.includes("sensitive_path_access") ||
    k.includes("destructive_shell") ||
    k.includes("coding_session")
  ) {
    return {
      label: local("High-risk coding action", "高敏感工程操作"),
      icon: "shield",
    };
  }
  return {
    label: local("Confirm action", "需要确认操作"),
    icon: "shield",
  };
}

function ActionBadgeIcon({ kind }: { kind: "file" | "github" | "web" | "shield" }) {
  if (kind === "file") return <FilePenLine size={13} />;
  if (kind === "github") return <GitPullRequest size={13} />;
  if (kind === "web") return <Globe size={13} />;
  return <ShieldCheck size={13} />;
}

export function ActionConfirmCardView({
  proposalId,
  title,
  summary,
  fields,
  actionKind,
  riskLevel = "normal",
  confirmLabel,
  previewFrameUrl: propPreviewFrameUrl,
  targetElementLabel: propTargetElementLabel,
  onResolved,
}: {
  proposalId: string;
  title: string;
  summary: string;
  fields: ApprovalFieldDto[];
  actionKind?: string;
  riskLevel?: "normal" | "high";
  confirmLabel?: string;
  previewFrameUrl?: string;
  targetElementLabel?: string;
  onResolved?: () => void;
}) {
  const {
    getApprovalReceipt,
    recordApprovalReceipt,
    liveRuns,
    refreshLiveRuns,
    refreshComputerUseSessions,
    notifyTaskRunsUpdated,
  } = useOpenUICanvas();

  const savedReceipt = getApprovalReceipt(proposalId);
  const liveProposal = useMemo(() => {
    for (const r of liveRuns) {
      const p =
        r.pendingProposals.find((x) => x.proposalId === proposalId) ??
        r.resolvedProposals.find((x) => x.proposalId === proposalId);
      if (p) return p;
    }
    return undefined;
  }, [liveRuns, proposalId]);

  const effectiveFields = useMemo(
    () => (liveProposal?.fields?.length ? liveProposal.fields : fields),
    [liveProposal, fields],
  );

  const [draftValues, setDraftValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const f of effectiveFields) init[f.key] = f.value;
    return init;
  });
  const [submitting, setSubmitting] = useState<"approve" | "reject" | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffMsg, setHandoffMsg] = useState("");

  useEffect(() => {
    setDraftValues((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const f of effectiveFields) {
        if (!(f.key in next)) {
          next[f.key] = f.value;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [effectiveFields]);

  // Determine settled state from persisted openuiState receipt or live server proposal
  const settledStatus: "approved" | "rejected" | "failed" | null =
    savedReceipt?.status ??
    (liveProposal && liveProposal.status !== "pending"
      ? liveProposal.status === "approved"
        ? "approved"
        : liveProposal.status === "failed"
          ? "failed"
          : "rejected"
      : null);

  const settledSummary =
    savedReceipt?.summary || liveProposal?.decisionSummary || liveProposal?.error;
  const settledResult = savedReceipt?.result || liveProposal?.result;

  const badge = actionKindBadge(actionKind || liveProposal?.actionKind);
  const rawFrameUrl =
    liveProposal?.previewFrameUrl || propPreviewFrameUrl || "";
  const safePreviewFrameUrl = rawFrameUrl.startsWith(
    "/api/computer-use/screenshots/",
  )
    ? rawFrameUrl
    : undefined;
  const targetElementLabel =
    liveProposal?.targetElementLabel || propTargetElementLabel;

  if (settledStatus === "approved") {
    const savedPath =
      typeof settledResult?.path === "string" ? settledResult.path : undefined;
    const savedUrl =
      typeof settledResult?.url === "string" ? settledResult.url : undefined;
    const savedBytes =
      typeof settledResult?.bytes === "number" ? settledResult.bytes : undefined;
    const handoffObj =
      settledResult &&
      typeof settledResult.handoff === "object" &&
      settledResult.handoff !== null
        ? (settledResult.handoff as {
            platform?: string;
            reason?: string;
            url?: string;
            message?: string;
            messageZh?: string;
          })
        : settledResult?.status === "human_handoff_required"
          ? (settledResult as {
              platform?: string;
              reason?: string;
              url?: string;
              message?: string;
              messageZh?: string;
            })
          : null;

    const handleOpenHandoffWindow = async () => {
      if (!handoffObj || handoffBusy) return;
      setHandoffBusy(true);
      setHandoffMsg("");
      try {
        const res = await apiFetch("/api/app-access/browser/open-login", {
          method: "POST",
          credentials: "same-origin",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            "X-Personal-Agent": "1",
          },
          body: JSON.stringify({
            platform: handoffObj.platform || "xiaohongshu",
            ...(handoffObj.url ? { url: handoffObj.url } : {}),
          }),
          signal: AbortSignal.timeout(15000),
        });
        const data = (await res.json().catch(() => ({}))) as {
          instructions?: string;
          instructionsZh?: string;
          detail?: string;
        };
        setHandoffMsg(
          local(
            data.instructions || data.detail || "Opened login/verification window.",
            data.instructionsZh || data.detail || "已为你打开登录/验证窗口，请完成后重试。",
          ),
        );
      } catch {
        setHandoffMsg(
          local(
            "Could not open browser window automatically. Please complete verification in your browser.",
            "未能自动打开浏览器窗口，请在浏览器中完成登录或验证后重试。",
          ),
        );
      } finally {
        setHandoffBusy(false);
      }
    };

    return (
      <section
        className="ouiActionCard settled approved"
        data-action-confirm-card={proposalId}
        data-approval-status="approved"
      >
        <div className="ouiActionReceiptRow">
          <div className="ouiActionReceiptMain">
            <span className="ouiActionReceiptBadge approved">
              <Check size={13} />
              {handoffObj
                ? local("Human Login / Verification Needed", "需要你登录或完成验证")
                : local("Executed ✓", "已确认并执行 ✓")}
            </span>
            <strong className="ouiActionReceiptTitle">{title}</strong>
          </div>
          <span className="ouiActionKindChip">
            <ActionBadgeIcon kind={badge.icon} />
            {badge.label}
          </span>
        </div>
        {handoffObj && (
          <div className="ouiActionReceiptDetail" data-human-handoff-banner="">
            <span>
              {local(
                handoffObj.message ||
                  "The target site requested sign-in or verification. Complete it directly in your browser.",
                handoffObj.messageZh ||
                  "目标网站需要登录或人机验证，请点击下方按钮在浏览器中亲自完成。",
              )}
            </span>
            <button
              type="button"
              className="ouiBtn secondary"
              disabled={handoffBusy}
              data-open-handoff-login=""
              onClick={() => void handleOpenHandoffWindow()}
            >
              <Globe size={13} />
              {handoffBusy
                ? local("Opening…", "正在打开…")
                : local("Open Login / Verification Window", "一键打开登录 / 验证窗口")}
            </button>
            {handoffMsg && <span>{handoffMsg}</span>}
          </div>
        )}
        {!handoffObj && (settledSummary || savedPath || savedUrl) && (
          <div className="ouiActionReceiptDetail">
            {savedPath && (
              <code className="ouiActionReceiptCode">
                {savedPath}
                {savedBytes !== undefined ? ` (${savedBytes} B)` : ""}
              </code>
            )}
            {!savedPath && settledSummary && <span>{settledSummary}</span>}
            {savedUrl && (
              <a
                href={savedUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ouiSourceLink"
              >
                {savedUrl}
              </a>
            )}
          </div>
        )}
      </section>
    );
  }

  if (settledStatus === "rejected") {
    return (
      <section
        className="ouiActionCard settled rejected"
        data-action-confirm-card={proposalId}
        data-approval-status="rejected"
      >
        <div className="ouiActionReceiptRow">
          <div className="ouiActionReceiptMain">
            <span className="ouiActionReceiptBadge rejected">
              <X size={13} />
              {local("Cancelled", "已取消")}
            </span>
            <strong className="ouiActionReceiptTitle">{title}</strong>
          </div>
          <span className="ouiActionKindChip">
            <ActionBadgeIcon kind={badge.icon} />
            {badge.label}
          </span>
        </div>
      </section>
    );
  }

  const handleDecision = async (decision: "approve" | "reject") => {
    if (submitting) return;
    setSubmitting(decision);
    setErrorMsg("");
    try {
      const editedFields: Record<string, string> = {};
      for (const f of effectiveFields) {
        if (f.editable) {
          editedFields[f.key] = draftValues[f.key] ?? f.value;
        }
      }
      const outcome = await decideTaskApproval(
        proposalId,
        decision,
        decision === "approve" ? editedFields : undefined,
      );
      recordApprovalReceipt(proposalId, {
        status: decision === "approve" ? "approved" : "rejected",
        decidedAt: new Date().toISOString(),
        summary: outcome.proposal.decisionSummary,
        actionKind: outcome.proposal.actionKind,
        title,
        fields: outcome.proposal.fields.map((f) => ({
          key: f.key,
          label: f.label,
          value: f.value,
        })),
        ...(outcome.result ? { result: outcome.result } : {}),
      });
      await refreshLiveRuns();
      await refreshComputerUseSessions();
      notifyTaskRunsUpdated();
      window.dispatchEvent(new CustomEvent("unapp:computer-use-updated"));
      window.dispatchEvent(new CustomEvent("unapp:coding-session-updated"));
      onResolved?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : local("Could not complete action.", "无法完成该操作。"),
      );
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <section
      className={`ouiActionCard pending risk-${riskLevel}`}
      data-action-confirm-card={proposalId}
      data-approval-status="pending"
      data-risk-level={riskLevel}
    >
      <div className="ouiActionHead">
        <div className="ouiActionBadges">
          <span className="ouiActionKindChip">
            <ActionBadgeIcon kind={badge.icon} />
            {badge.label}
          </span>
          {riskLevel === "high" && (
            <span className="ouiActionRiskChip">
              <ShieldAlert size={13} />
              {local("High impact", "高影响操作")}
            </span>
          )}
        </div>
        <h3 className="ouiActionTitle">{title}</h3>
        <p className="ouiActionSummary">{summary}</p>
      </div>

      {safePreviewFrameUrl && (
        <div className="ouiActionPreviewBox" data-action-preview-frame="">
          <img
            src={safePreviewFrameUrl}
            alt={
              targetElementLabel
                ? local(
                    `Target window preview: ${targetElementLabel}`,
                    `目标窗口预览：${targetElementLabel}`,
                  )
                : local("Target window preview", "目标窗口预览")
            }
            className="ouiActionPreviewImg"
          />
          {targetElementLabel && (
            <div className="ouiActionPreviewCaption">
              <span>{local("Target control:", "将要操作：")}</span>
              <strong>{targetElementLabel}</strong>
            </div>
          )}
        </div>
      )}

      {effectiveFields.length > 0 && (
        <div className="ouiActionFields">
          {effectiveFields.map((f) => {
            const val = draftValues[f.key] ?? f.value;
            return (
              <div
                key={f.key}
                className="ouiActionFieldRow"
                data-action-field={f.key}
              >
                <label className="ouiActionFieldLabel" htmlFor={`af-${proposalId}-${f.key}`}>
                  {f.label}
                </label>
                {f.editable ? (
                  f.multiline ? (
                    <textarea
                      id={`af-${proposalId}-${f.key}`}
                      className="ouiInput ouiTextarea ouiActionFieldInput"
                      rows={5}
                      disabled={submitting !== null}
                      data-action-input={f.key}
                      value={val}
                      onChange={(e) =>
                        setDraftValues((prev) => ({
                          ...prev,
                          [f.key]: e.target.value,
                        }))
                      }
                    />
                  ) : (
                    <input
                      id={`af-${proposalId}-${f.key}`}
                      type="text"
                      className="ouiInput ouiActionFieldInput"
                      disabled={submitting !== null}
                      data-action-input={f.key}
                      value={val}
                      onChange={(e) =>
                        setDraftValues((prev) => ({
                          ...prev,
                          [f.key]: e.target.value,
                        }))
                      }
                    />
                  )
                ) : (
                  <div className="ouiActionFieldReadonly">{val}</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {errorMsg && (
        <p className="ouiActionError" role="alert">
          <AlertTriangle size={14} />
          <span>{errorMsg}</span>
        </p>
      )}

      <div className="ouiActionButtons">
        <button
          type="button"
          className="ouiBtn secondary"
          disabled={submitting !== null}
          data-action-reject={proposalId}
          onClick={() => void handleDecision("reject")}
        >
          {submitting === "reject"
            ? local("Cancelling…", "正在取消…")
            : local("Cancel", "取消")}
        </button>
        <button
          type="button"
          className="ouiBtn primary"
          disabled={submitting !== null}
          data-action-approve={proposalId}
          onClick={() => void handleDecision("approve")}
        >
          {submitting === "approve" ? (
            <>
              <LoaderCircle size={14} className="spin" />
              {local("Running…", "执行中…")}
            </>
          ) : (
            <>
              <Check size={14} />
              {confirmLabel?.trim() || local("Confirm & Run", "确认执行")}
            </>
          )}
        </button>
      </div>
    </section>
  );
}

function cuStatusLabel(
  status: ComputerUseSessionStatusDto,
  gateDetected?: "captcha" | "password" | null,
): string {
  if (status === "takeover" && gateDetected) {
    return local("Human step needed", "需要人工验证");
  }
  switch (status) {
    case "active":
      return local("Active", "操控中");
    case "takeover":
      return local("Taken over", "我已接管");
    case "paused":
      return local("Paused", "已暂停");
    case "waiting_approval":
      return local("Needs confirmation", "待确认");
    case "completed":
      return local("Completed", "已完成");
    case "stopped":
      return local("Stopped", "已急停");
  }
}

function cuVerificationLabel(v?: ActionVerificationDto): string | null {
  switch (v) {
    case "verified":
      return local("Verified ✓", "已读回校验 ✓");
    case "unverified_synthetic":
      return local("Synthetic input", "已模拟输入");
    case "unverified_mismatch":
      return local("Read-back mismatch", "读回值不一致");
    case "unverified_noop":
      return local("No change detected", "未检测到状态变更");
    default:
      return null;
  }
}

export function ComputerUseViewportView({
  sessionId,
  appName,
  windowTitle: propWindowTitle,
  status: propStatus,
  lastAction: propLastAction,
  verification: propVerification,
  frameUrl: propFrameUrl,
  note: propNote,
}: {
  sessionId: string;
  appName: string;
  windowTitle?: string;
  status?: ComputerUseSessionStatusDto;
  lastAction?: string;
  verification?: ActionVerificationDto;
  frameUrl?: string;
  note?: string;
}) {
  const {
    computerUseSessions,
    refreshComputerUseSessions,
    refreshLiveRuns,
    notifyTaskRunsUpdated,
  } = useOpenUICanvas();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [localOverride, setLocalOverride] = useState<{
    status?: ComputerUseSessionStatusDto;
    frameUrl?: string;
    note?: string;
  } | null>(null);

  const liveSession = useMemo(
    () => computerUseSessions.find((s) => s.sessionId === sessionId),
    [computerUseSessions, sessionId],
  );

  const effectiveApp = liveSession?.appName || appName;
  const effectiveWindowTitle = liveSession?.windowTitle || propWindowTitle;
  const effectiveStatus: ComputerUseSessionStatusDto =
    liveSession?.status || localOverride?.status || propStatus || "active";
  const effectiveLastAction = liveSession?.lastAction || propLastAction;
  const effectiveVerification = liveSession?.verification || propVerification;
  const effectiveNote =
    liveSession?.note ?? localOverride?.note ?? propNote ?? undefined;
  const rawFrame =
    liveSession?.frameUrl || localOverride?.frameUrl || propFrameUrl || "";
  const safeFrameUrl = rawFrame.startsWith("/api/computer-use/screenshots/")
    ? rawFrame
    : undefined;

  const canTakeOver =
    effectiveStatus === "active" ||
    effectiveStatus === "paused" ||
    effectiveStatus === "waiting_approval";
  const canResume =
    effectiveStatus === "takeover" || effectiveStatus === "paused";
  const canStop =
    effectiveStatus !== "completed" && effectiveStatus !== "stopped";

  const handleControl = async (
    action: "takeover" | "resume" | "emergency_stop",
  ) => {
    if (busyAction) return;
    setBusyAction(action);
    setErrorMsg("");
    try {
      const res = await controlComputerUseSession(sessionId, action);
      setLocalOverride({
        status: res.session.status,
        frameUrl: res.frame?.url || res.session.frameUrl,
        note: res.session.note,
      });
      await refreshComputerUseSessions();
      await refreshLiveRuns();
      notifyTaskRunsUpdated();
      window.dispatchEvent(new CustomEvent("unapp:computer-use-updated"));
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : local(
              "Could not update Computer Use session.",
              "更新电脑操控会话失败。",
            ),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const verLabel = cuVerificationLabel(effectiveVerification);

  return (
    <section
      className={`ouiComputerUseViewport status-${effectiveStatus}`}
      data-computer-use-viewport={sessionId}
      data-cu-status={effectiveStatus}
    >
      <div className="ouiCuHeader">
        <div className="ouiCuAppMeta">
          <span className="ouiCuAppIcon" aria-hidden="true">
            <Monitor size={15} />
          </span>
          <div className="ouiCuAppTitles">
            <div className="ouiCuTitleRow">
              <strong className="ouiCuAppName">{effectiveApp}</strong>
              <span
                className={`ouiCuStatusPill status-${effectiveStatus}`}
                data-cu-status-badge=""
              >
                {cuStatusLabel(effectiveStatus, liveSession?.gateDetected)}
              </span>
            </div>
            {effectiveWindowTitle && (
              <small className="ouiCuWindowTitle">{effectiveWindowTitle}</small>
            )}
          </div>
        </div>

        <div className="ouiCuControls">
          {canTakeOver && (
            <button
              type="button"
              className="ouiBtn secondary ouiBtnSm"
              disabled={busyAction !== null}
              data-cu-action="takeover"
              onClick={() => void handleControl("takeover")}
            >
              <Hand size={13} />
              {local("Take over", "我来接管")}
            </button>
          )}
          {canResume && (
            <button
              type="button"
              className="ouiBtn primary ouiBtnSm"
              disabled={busyAction !== null}
              data-cu-action="resume"
              onClick={() => void handleControl("resume")}
            >
              <Play size={13} />
              {local("Resume", "交回继续")}
            </button>
          )}
          {canStop && (
            <button
              type="button"
              className="ouiBtn ghost ouiBtnSm ouiCuStopBtn"
              disabled={busyAction !== null}
              data-cu-action="stop"
              onClick={() => void handleControl("emergency_stop")}
            >
              <OctagonX size={13} />
              {local("Stop", "停止")}
            </button>
          )}
        </div>
      </div>

      {safeFrameUrl && (
        <div className="ouiCuFrameBox" data-cu-frame-box="">
          <img
            src={safeFrameUrl}
            alt={local(
              `${effectiveApp} live window preview`,
              `${effectiveApp} 实时窗口预览`,
            )}
            className="ouiCuFrameImg"
          />
        </div>
      )}

      {(effectiveLastAction || verLabel) && (
        <div className="ouiCuActionRow">
          {effectiveLastAction && (
            <span className="ouiCuLastAction" data-cu-last-action="">
              {effectiveLastAction}
            </span>
          )}
          {verLabel && (
            <span
              className={`ouiCuVerificationBadge v-${effectiveVerification}`}
              data-cu-verification={effectiveVerification}
            >
              {verLabel}
            </span>
          )}
        </div>
      )}

      {effectiveNote && <p className="ouiCuNote">{effectiveNote}</p>}

      {errorMsg && (
        <p className="ouiActionError" role="alert">
          <AlertTriangle size={14} />
          <span>{errorMsg}</span>
        </p>
      )}
    </section>
  );
}
