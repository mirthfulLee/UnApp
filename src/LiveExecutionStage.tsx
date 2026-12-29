import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Hand,
  Layers,
  LoaderCircle,
  Monitor,
  OctagonX,
  Pause,
  Play,
  RotateCw,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { local } from "./i18n.ts";
import {
  computeHighlightOverlayBox,
  formatElapsedClock,
  formatStepDuration,
  type ActivityStep,
  type ActivityStepKind,
  type ComputerUseLiveSnapshot,
  type TaskExecutionTrace,
} from "./liveActivity.ts";
import {
  controlComputerUseSession,
  type ComputerUseSessionDto,
} from "./computerUseClient.ts";
import {
  decideTaskApproval,
  type PendingApprovalProposalDto,
} from "./taskRunnerClient.ts";
import type { PAppBuildingStageEntry, PAppBuildingState, Task } from "./model.ts";
import { displayName } from "./workspace.ts";
import {
  computeSentRequestDisclosure,
  normalizeLiveActivitySteps,
} from "./liveExecutionHelpers.ts";
import "./pappBuilding.css";
import "./liveExecutionStage.css";

function StepKindIcon({ kind }: { kind: ActivityStepKind }) {
  switch (kind) {
    case "research":
      return <Search size={13} className="liveExecStepKindIcon" />;
    case "file":
      return <FileText size={13} className="liveExecStepKindIcon" />;
    case "tool":
      return <Wrench size={13} className="liveExecStepKindIcon" />;
    case "reasoning":
      return <Brain size={13} className="liveExecStepKindIcon" />;
    case "action":
      return <Zap size={13} className="liveExecStepKindIcon" />;
    case "computer_use":
      return <Monitor size={13} className="liveExecStepKindIcon" />;
    case "synthesis":
      return <Layers size={13} className="liveExecStepKindIcon" />;
    default:
      return <Sparkles size={13} className="liveExecStepKindIcon" />;
  }
}

function StepStatusBadgeIcon({ status }: { status: ActivityStep["status"] }) {
  switch (status) {
    case "done":
      return <Check size={13} />;
    case "waiting_approval":
      return <Clock size={13} />;
    case "takeover":
      return <Hand size={13} />;
    case "paused":
      return <Pause size={13} />;
    case "error":
      return <XCircle size={13} />;
    default:
      return <LoaderCircle size={13} className="spin" />;
  }
}

function cuStatusLabel(status: ComputerUseLiveSnapshot["status"]): string {
  switch (status) {
    case "active":
      return local("Live", "运行中");
    case "waiting_approval":
      return local("Waiting approval", "待确认");
    case "takeover":
      return local("Taken over", "人工接管");
    case "paused":
      return local("Paused", "已暂停");
    case "completed":
      return local("Completed", "已完成");
    case "stopped":
      return local("Stopped", "已急停");
    case "error":
      return local("Error", "异常");
  }
}

function verificationBadgeLabel(
  verification?: string,
  status?: string,
): { text: string; cls: string } | null {
  if (status === "waiting_approval") {
    return { text: local("Pending", "待确认"), cls: "waiting" };
  }
  if (verification === "verified") {
    return { text: local("Verified ✓", "已读回校验 ✓"), cls: "verified" };
  }
  if (verification === "unverified_synthetic") {
    return { text: local("Synthetic", "模拟输入"), cls: "neutral" };
  }
  if (verification === "unverified_noop" || verification === "unverified_mismatch") {
    return { text: local("Unverified", "未校验"), cls: "neutral" };
  }
  return null;
}

export function sessionDtoToLiveSnapshot(
  s: ComputerUseSessionDto,
): ComputerUseLiveSnapshot {
  return {
    sessionId: s.sessionId,
    taskId: s.taskId,
    appName: s.appName,
    ...(s.windowTitle ? { windowTitle: s.windowTitle } : {}),
    ...(s.windowBounds ? { windowBounds: s.windowBounds } : {}),
    status: s.status,
    ...(s.frameUrl ? { frameUrl: s.frameUrl } : {}),
    ...(s.frameWidth ? { frameWidth: s.frameWidth } : {}),
    ...(s.frameHeight ? { frameHeight: s.frameHeight } : {}),
    ...(s.targetElement ? { targetElement: s.targetElement } : {}),
    ...(s.verification ? { verification: s.verification } : {}),
    recentActions: Array.isArray(s.recentActions) ? s.recentActions : [],
    ...(s.pendingProposalId ? { pendingProposalId: s.pendingProposalId } : {}),
  };
}

function InlineApprovalCard({
  proposal,
  onResolved,
}: {
  proposal: PendingApprovalProposalDto;
  onResolved?: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const f of proposal.fields) init[f.key] = f.value;
    return init;
  });
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [err, setErr] = useState("");
  const [settled, setSettled] = useState<"approved" | "rejected" | null>(
    proposal.status === "approved"
      ? "approved"
      : proposal.status === "rejected"
        ? "rejected"
        : null,
  );

  useEffect(() => {
    setValues((prev) => {
      const next = { ...prev };
      for (const f of proposal.fields) {
        if (!(f.key in next)) next[f.key] = f.value;
      }
      return next;
    });
  }, [proposal.fields]);

  if (settled) {
    return (
      <div
        className="liveCuApprovalCard"
        data-live-cu-approval={proposal.proposalId}
        data-approval-status={settled}
      >
        <div className="liveCuApprovalHead">
          {settled === "approved" ? <Check size={14} /> : <X size={14} />}
          <span>
            {settled === "approved"
              ? local("Confirmed & executed ✓", "已确认并执行 ✓")
              : local("Action cancelled", "已取消操作")}
          </span>
        </div>
      </div>
    );
  }

  const submitDecision = async (decision: "approve" | "reject") => {
    if (busy) return;
    setBusy(decision);
    setErr("");
    try {
      const editedFields: Record<string, string> = {};
      if (decision === "approve") {
        for (const f of proposal.fields) {
          if (f.editable) editedFields[f.key] = values[f.key] ?? f.value;
        }
      }
      await decideTaskApproval(
        proposal.proposalId,
        decision,
        decision === "approve" ? editedFields : undefined,
      );
      setSettled(decision === "approve" ? "approved" : "rejected");
      window.dispatchEvent(new CustomEvent("unapp:computer-use-updated"));
      onResolved?.();
    } catch (e) {
      setErr(
        e instanceof Error
          ? e.message
          : local("Could not complete confirmation.", "无法完成确认操作。"),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="liveCuApprovalCard"
      data-live-cu-approval={proposal.proposalId}
      data-approval-status="pending"
    >
      <div className="liveCuApprovalHead">
        <ShieldAlert size={14} />
        <span>{proposal.title}</span>
      </div>
      {proposal.summary && (
        <p className="liveCuApprovalSummary">{proposal.summary}</p>
      )}
      {proposal.fields.length > 0 && (
        <div className="liveCuApprovalFields">
          {proposal.fields.map((f) => (
            <label key={f.key} className="liveCuApprovalField">
              <span>{f.label}</span>
              {f.editable ? (
                f.multiline ? (
                  <textarea
                    rows={2}
                    data-approval-field={f.key}
                    value={values[f.key] ?? f.value}
                    onChange={(e) =>
                      setValues((prev) => ({ ...prev, [f.key]: e.target.value }))
                    }
                  />
                ) : (
                  <input
                    type="text"
                    data-approval-field={f.key}
                    value={values[f.key] ?? f.value}
                    onChange={(e) =>
                      setValues((prev) => ({ ...prev, [f.key]: e.target.value }))
                    }
                  />
                )
              ) : (
                <div className="liveCuApprovalFieldReadonly">{f.value}</div>
              )}
            </label>
          ))}
        </div>
      )}
      <div className="liveCuApprovalBtns">
        <button
          type="button"
          className="primary"
          disabled={busy !== null}
          data-approval-confirm=""
          onClick={() => void submitDecision("approve")}
        >
          <Check size={13} />
          {busy === "approve"
            ? local("Running…", "执行中…")
            : local("Confirm & Run", "确认并执行")}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy !== null}
          data-approval-reject=""
          onClick={() => void submitDecision("reject")}
        >
          <X size={13} />
          {local("Cancel", "取消")}
        </button>
      </div>
      {err && <p className="liveCuApprovalError">{err}</p>}
    </div>
  );
}

export function LiveComputerUseConsole({
  snapshot,
  pendingProposal,
  onControlUpdated,
}: {
  snapshot: ComputerUseLiveSnapshot;
  pendingProposal?: PendingApprovalProposalDto;
  onControlUpdated?: () => void;
}) {
  const [localSnapshot, setLocalSnapshot] =
    useState<ComputerUseLiveSnapshot>(snapshot);
  const [lastStableFrameUrl, setLastStableFrameUrl] = useState<string | undefined>(
    snapshot.frameUrl,
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [controlError, setControlError] = useState("");

  useEffect(() => {
    setLocalSnapshot(snapshot);
    if (snapshot.frameUrl) setLastStableFrameUrl(snapshot.frameUrl);
  }, [snapshot]);

  const effectiveFrameUrl = localSnapshot.frameUrl || lastStableFrameUrl;
  const safeFrameUrl = effectiveFrameUrl?.startsWith(
    "/api/computer-use/screenshots/",
  )
    ? effectiveFrameUrl
    : undefined;

  const highlightBox = useMemo(
    () =>
      computeHighlightOverlayBox({
        targetBounds: localSnapshot.targetElement?.bounds,
        windowBounds: localSnapshot.windowBounds,
        frameWidth: localSnapshot.frameWidth,
        frameHeight: localSnapshot.frameHeight,
      }),
    [
      localSnapshot.targetElement?.bounds,
      localSnapshot.windowBounds,
      localSnapshot.frameWidth,
      localSnapshot.frameHeight,
    ],
  );

  const isTakeover =
    localSnapshot.status === "takeover" || localSnapshot.status === "paused";
  const isTerminal =
    localSnapshot.status === "completed" || localSnapshot.status === "stopped";

  const handleControl = async (
    action: "takeover" | "resume" | "emergency_stop",
  ) => {
    if (busyAction) return;
    setBusyAction(action);
    setControlError("");
    try {
      const res = await controlComputerUseSession(
        localSnapshot.sessionId,
        action,
      );
      setLocalSnapshot((prev) => ({
        ...prev,
        ...sessionDtoToLiveSnapshot(res.session),
        ...(res.frame?.url ? { frameUrl: res.frame.url } : {}),
      }));
      if (res.frame?.url) setLastStableFrameUrl(res.frame.url);
      window.dispatchEvent(new CustomEvent("unapp:computer-use-updated"));
      onControlUpdated?.();
    } catch (e) {
      setControlError(
        e instanceof Error
          ? e.message
          : local("Failed to update desktop session.", "更新桌面控制状态失败。"),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const targetTagText = localSnapshot.targetElement
    ? localSnapshot.targetElement.actionLabel
      ? `${localSnapshot.targetElement.actionLabel}: ${localSnapshot.targetElement.label}`
      : localSnapshot.targetElement.label
    : "";

  return (
    <div
      className={`liveCuConsole status-${localSnapshot.status}`}
      data-live-cu-console={localSnapshot.sessionId}
      data-live-cu-status={localSnapshot.status}
    >
      <div className="liveCuPreviewCol">
        <div className="liveCuFrameWrap">
          <div className="liveCuWindowBar">
            <span className="liveCuTrafficLights" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <Monitor size={13} />
            <span className="liveCuWindowTitle">
              {localSnapshot.windowTitle || localSnapshot.appName}
            </span>
            <span
              className={`liveCuStatusPill status-${localSnapshot.status}`}
              data-live-cu-status-pill=""
            >
              {cuStatusLabel(localSnapshot.status)}
            </span>
          </div>
          <div className="liveCuPreviewStage" data-cu-live-preview="">
            {safeFrameUrl ? (
              <img
                src={safeFrameUrl}
                alt={localSnapshot.windowTitle || localSnapshot.appName}
                className="liveCuPreviewImg"
                data-cu-preview-img=""
              />
            ) : (
              <div className="liveCuPreviewEmpty">
                <Monitor size={20} />
                <span>
                  {local(
                    `Inspecting ${localSnapshot.appName}…`,
                    `正在读取 ${localSnapshot.appName} 窗口画面…`,
                  )}
                </span>
              </div>
            )}
            {highlightBox && localSnapshot.targetElement && (
              <div
                className={
                  "liveCuHighlightBox" + (highlightBox.topPct < 14 ? " tag-below" : "")
                }
                data-cu-highlight-box=""
                style={{
                  left: `${highlightBox.leftPct}%`,
                  top: `${highlightBox.topPct}%`,
                  width: `${highlightBox.widthPct}%`,
                  height: `${highlightBox.heightPct}%`,
                }}
              >
                {targetTagText && (
                  <span className="liveCuHighlightTag" data-cu-highlight-tag="">
                    {targetTagText}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="liveCuControlCol">
        {!isTerminal && (
          <div className="liveCuControlsBar">
            {isTakeover ? (
              <button
                type="button"
                className="primary"
                disabled={busyAction !== null}
                data-live-cu-resume=""
                onClick={() => void handleControl("resume")}
              >
                <Play size={12} />
                {local("Resume", "交回继续")}
              </button>
            ) : (
              <button
                type="button"
                className="secondary"
                disabled={busyAction !== null}
                data-live-cu-takeover=""
                onClick={() => void handleControl("takeover")}
              >
                <Hand size={12} />
                {local("Take over", "暂停 / 我来接管")}
              </button>
            )}
            <button
              type="button"
              className="danger"
              disabled={busyAction !== null}
              data-live-cu-stop=""
              onClick={() => void handleControl("emergency_stop")}
            >
              <OctagonX size={12} />
              {local("Stop (⌘⇧.)", "急停 (⌘⇧.)")}
            </button>
          </div>
        )}

        {localSnapshot.status === "takeover" && (
          <div className="liveCuTakeoverCallout" data-live-cu-takeover-callout="">
            <Hand size={15} />
            <span>
              {local(
                "You are in control of this window. Finish verification or edits, then click Resume so PA refreshes the window and continues.",
                "已交由你人工接管。完成验证或操作后，点击「交回继续」即可刷新窗口状态并继续执行。",
              )}
            </span>
          </div>
        )}

        {pendingProposal && pendingProposal.status === "pending" && (
          <InlineApprovalCard
            proposal={pendingProposal}
            onResolved={onControlUpdated}
          />
        )}

        {localSnapshot.recentActions.length > 0 && (
          <ol className="liveCuActionLog" data-cu-action-log="">
            {localSnapshot.recentActions.map((act) => {
              const badge = verificationBadgeLabel(act.verification, act.status);
              return (
                <li
                  key={act.id}
                  className="liveCuActionItem"
                  data-cu-action-item={act.id}
                >
                  <div className="liveCuActionMain">
                    <span className="liveCuActionLabel">{act.label}</span>
                    {act.detail && (
                      <span className="liveCuActionDetail">{act.detail}</span>
                    )}
                  </div>
                  {badge && (
                    <span
                      className={`liveCuVerifyBadge ${badge.cls}`}
                      data-cu-action-verification={act.verification || act.status}
                    >
                      {badge.text}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        )}

        {controlError && <p className="liveCuApprovalError">{controlError}</p>}
      </div>
    </div>
  );
}

function ActivityStepsList({
  steps,
  now,
}: {
  steps: readonly ActivityStep[];
  now?: number;
}) {
  return (
    <ol
      className="liveExecSteps"
      data-live-activity-steps=""
      data-building-steps=""
    >
      {steps.map((step) => {
        const durMs =
          step.durationMs !== undefined
            ? step.durationMs
            : step.status === "running" && now !== undefined
              ? Math.max(0, now - step.startedAt)
              : undefined;
        const durLabel = formatStepDuration(durMs);
        return (
          <li
            key={step.id}
            className={`liveExecStep status-${step.status}`}
            data-activity-step={step.id}
            data-building-step={step.id}
            data-step-kind={step.kind}
            data-step-status={step.status}
          >
            <span className="liveExecStepIcon" aria-hidden="true">
              <StepStatusBadgeIcon status={step.status} />
            </span>
            <div className="liveExecStepBody">
              <div className="liveExecStepTop">
                <StepKindIcon kind={step.kind} />
                <span className="liveExecStepTitle">{step.title}</span>
                {durLabel && (
                  <span className="liveExecStepDuration">{durLabel}</span>
                )}
              </div>
              {step.detail && (
                <p className="liveExecStepDetail" data-step-detail="">
                  {step.detail}
                </p>
              )}
              {step.chips && step.chips.length > 0 && (
                <div className="liveExecStepChips" data-step-chips="">
                  {step.chips.map((chip, i) => (
                    <span key={`${step.id}:c:${i}`} className="liveExecChip">
                      {chip}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function SentRequestDisclosure({
  prompt,
  displayedTitle,
  isFollowUp = false,
  isBuildingPrompt = false,
  standalone = false,
  requireExpandable = false,
}: {
  prompt?: string;
  displayedTitle?: string;
  isFollowUp?: boolean;
  isBuildingPrompt?: boolean;
  standalone?: boolean;
  requireExpandable?: boolean;
}) {
  const disclosure = useMemo(
    () =>
      computeSentRequestDisclosure({
        prompt,
        displayedTitle,
        isFollowUp,
      }),
    [prompt, displayedTitle, isFollowUp],
  );
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const textRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    setExpanded(false);
  }, [disclosure.fullText]);

  useEffect(() => {
    if (!disclosure.visible || expanded) return;
    const el = textRef.current;
    if (!el) return;
    const check = () => {
      setOverflows(el.scrollWidth > el.clientWidth + 1);
    };
    check();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(check);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [disclosure.visible, disclosure.singleLineText, expanded]);

  if (!disclosure.visible) return null;
  const canExpand = disclosure.expandable || overflows;
  if (requireExpandable && !disclosure.expandable) return null;

  return (
    <div
      className={
        "liveExecRequestBar" +
        (expanded ? " is-expanded" : "") +
        (standalone ? " is-standalone" : "")
      }
      data-testid="sent-request-disclosure"
      data-expanded={expanded ? "true" : "false"}
      {...(isBuildingPrompt ? { "data-building-prompt": "" } : {})}
    >
      <div className="liveExecRequestRow">
        <Sparkles size={13} className="liveExecRequestIcon" aria-hidden="true" />
        <span className="liveExecRequestLabel">
          {isFollowUp
            ? local("Follow-up", "追问")
            : local("Request", "请求")}
        </span>
        {!expanded ? (
          <span
            ref={textRef}
            className="liveExecRequestSummary"
            title={disclosure.fullText}
          >
            {disclosure.singleLineText}
          </span>
        ) : (
          <span className="liveExecRequestSummary is-open-hint">
            {local("Full sent request", "完整请求内容")}
          </span>
        )}
        {canExpand && (
          <button
            type="button"
            className="liveExecRequestToggle"
            data-testid="sent-request-toggle"
            aria-expanded={expanded}
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
          >
            {expanded ? (
              <>
                <ChevronDown size={13} />
                {local("Collapse", "收起")}
              </>
            ) : (
              <>
                <ChevronRight size={13} />
                {local("View full request", "查看完整请求")}
              </>
            )}
          </button>
        )}
      </div>
      {expanded && (
        <div
          className="liveExecRequestFull"
          data-testid="sent-request-full"
        >
          {disclosure.fullText}
        </div>
      )}
    </div>
  );
}

export function LiveExecutionStage({
  task,
  building,
  liveStages,
  activitySteps,
  computerUseSnapshot,
  pendingProposal,
  startedAt,
  activePrompt,
  isFollowUp = false,
  isActivelyRunning,
  isQueued,
  compact = false,
  onStop,
  onRetry,
  onDelete,
  onTaskRunsUpdated,
}: {
  task: Task;
  building?: PAppBuildingState;
  liveStages?: readonly PAppBuildingStageEntry[];
  activitySteps?: readonly ActivityStep[];
  computerUseSnapshot?: ComputerUseLiveSnapshot | null;
  pendingProposal?: PendingApprovalProposalDto;
  startedAt?: number;
  activePrompt?: string;
  isFollowUp?: boolean;
  isActivelyRunning: boolean;
  isQueued: boolean;
  compact?: boolean;
  onStop?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
  onTaskRunsUpdated?: () => void;
}) {
  const effectiveStartedAt =
    startedAt ?? building?.startedAt ?? activitySteps?.[0]?.startedAt ?? Date.now();
  const isError =
    Boolean(building?.status === "error") ||
    (!isActivelyRunning &&
      !isQueued &&
      !computerUseSnapshot &&
      !pendingProposal &&
      Boolean(building));

  const compactNeedsAttention =
    isError ||
    Boolean(computerUseSnapshot) ||
    Boolean(pendingProposal && pendingProposal.status === "pending");

  const [compactExpanded, setCompactExpanded] = useState(compactNeedsAttention);
  useEffect(() => {
    if (compactNeedsAttention) setCompactExpanded(true);
  }, [compactNeedsAttention]);

  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (isError) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 250);
    return () => window.clearInterval(timer);
  }, [isError, effectiveStartedAt]);

  const elapsedMs = Math.max(0, now - effectiveStartedAt);

  const normalizedSteps: ActivityStep[] = useMemo(() => {
    if (activitySteps && activitySteps.length > 0) {
      return normalizeLiveActivitySteps(activitySteps);
    }
    const stages =
      liveStages && liveStages.length > 0
        ? liveStages
        : building?.stages && building.stages.length > 0
          ? building.stages
          : [
              {
                stage: "understand",
                label: local(
                  "Understanding request and planning steps…",
                  "正在理解需求并规划执行步骤…",
                ),
                at: effectiveStartedAt,
              },
            ];
    return stages.map((st, idx) => ({
      id: `${st.stage}:${idx}`,
      kind:
        st.stage === "weather" || st.stage === "guides" || st.stage === "enrich"
          ? "research"
          : st.stage === "synthesize" || st.stage === "morph"
            ? "synthesis"
            : "plan",
      title: st.label,
      status: idx === stages.length - 1 ? "running" : "done",
      startedAt: st.at,
      ...(idx < stages.length - 1 && stages[idx + 1]
        ? {
            finishedAt: stages[idx + 1].at,
            durationMs: Math.max(0, stages[idx + 1].at - st.at),
          }
        : {}),
    }));
  }, [activitySteps, liveStages, building?.stages, effectiveStartedAt]);

  const activeStep =
    [...normalizedSteps].reverse().find((s) => s.status !== "done") ??
    normalizedSteps.at(-1);

  const headerStatus = isError
    ? "error"
    : pendingProposal?.status === "pending" ||
        computerUseSnapshot?.status === "waiting_approval"
      ? "waiting_approval"
      : computerUseSnapshot?.status === "takeover"
        ? "takeover"
        : computerUseSnapshot?.status === "paused"
          ? "paused"
          : "running";

  const phaseHeadline = isError
    ? local("Execution interrupted", "生成未完成")
    : headerStatus === "waiting_approval"
      ? local("Waiting for your confirmation", "等待你确认关键动作")
      : headerStatus === "takeover"
        ? local("Human takeover active", "人工接管中")
        : computerUseSnapshot
          ? local(
              `Operating ${computerUseSnapshot.appName}`,
              `正在操作 ${computerUseSnapshot.appName}`,
            )
          : activeStep?.title ||
            (isQueued && !isActivelyRunning
              ? local("Queued", "排队中")
              : local("Planning steps…", "正在规划步骤…"));

  const digestLine =
    !isError && activeStep?.detail && activeStep.detail !== phaseHeadline
      ? activeStep.detail
      : undefined;

  const stepNumber = Math.max(1, normalizedSteps.length);
  const errorMessage =
    building?.error ||
    local(
      "Build was interrupted before completion. Retry to continue.",
      "生成在完成前已中断，点击重试即可继续。",
    );

  const displayedTitle = displayName(task);
  const resolvedPrompt = activePrompt || building?.prompt;
  const showBody = !compact || compactExpanded;

  return (
    <section
      className={"liveExecStage" + (compact ? " compact" : "")}
      data-live-execution-stage={task.id}
      data-papp-building-stage={task.id}
      data-building-status={isError ? "error" : "building"}
      data-compact={compact ? "true" : "false"}
      aria-live="polite"
      aria-busy={!isError && headerStatus === "running"}
    >
      {!compact && (
        <div className="liveExecTaskHeader" data-live-task-header="">
          <h1 className="liveExecTitle">{displayedTitle}</h1>
        </div>
      )}

      <div
        className={
          "liveExecUnifiedCard" +
          (compact ? " compact" : "") +
          (compact && !compactExpanded ? " collapsed" : "")
        }
        data-live-stage-card=""
      >
        <div
          className={"liveExecHeader" + (compact ? " is-compact" : "")}
          onClick={compact ? () => setCompactExpanded((v) => !v) : undefined}
          role={compact ? "button" : undefined}
          tabIndex={compact ? 0 : undefined}
          aria-expanded={compact ? compactExpanded : undefined}
          onKeyDown={
            compact
              ? (e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setCompactExpanded((v) => !v);
                  }
                }
              : undefined
          }
          data-live-compact-toggle={compact ? "" : undefined}
        >
          <div className="liveExecHeaderTop">
            {compact && (
              <span className="liveExecCompactChevron" aria-hidden="true">
                {compactExpanded ? (
                  <ChevronDown size={14} />
                ) : (
                  <ChevronRight size={14} />
                )}
              </span>
            )}
            <span
              className={`liveExecPhaseBadge status-${headerStatus}`}
              data-live-phase-headline=""
            >
              {isError ? (
                <AlertCircle size={14} />
              ) : headerStatus === "waiting_approval" ? (
                <Clock size={14} />
              ) : headerStatus === "takeover" ? (
                <Hand size={14} />
              ) : (
                <LoaderCircle size={14} className="spin" />
              )}
              <span>{phaseHeadline}</span>
            </span>
            {!isError && (
              <>
                <span
                  className="liveExecMetaPill"
                  data-live-elapsed=""
                  data-building-elapsed=""
                >
                  {formatElapsedClock(elapsedMs)}
                </span>
                <span className="liveExecMetaPill" data-live-step-count="">
                  {local(`Step ${stepNumber}`, `第 ${stepNumber} 步`)}
                </span>
              </>
            )}
            {!isError && isActivelyRunning && onStop && (
              <div className="liveExecHeaderActions">
                <button
                  type="button"
                  className="secondary liveExecCtrlBtn"
                  data-building-stop=""
                  onClick={(e) => {
                    e.stopPropagation();
                    onStop();
                  }}
                >
                  <Square size={11} fill="currentColor" />
                  {local("Stop", "停止")}
                </button>
              </div>
            )}
          </div>

          {!compact && digestLine && (
            <p className="liveExecCurrentDigest" data-live-digest="">
              {digestLine}
            </p>
          )}
        </div>

        {showBody && (
          <div className="liveExecUnifiedBody">
            {resolvedPrompt && (
              <SentRequestDisclosure
                prompt={resolvedPrompt}
                displayedTitle={displayedTitle}
                isFollowUp={isFollowUp || compact}
                isBuildingPrompt={Boolean(building?.prompt)}
              />
            )}

            {isError ? (
              <div className="pappBuildErrorCard" role="alert" data-building-error="">
                <div className="pappBuildErrorBody">
                  <AlertCircle size={18} />
                  <div>
                    <strong>
                      {local("Could not complete this request", "暂时无法完成此次生成")}
                    </strong>
                    <p>{errorMessage}</p>
                  </div>
                </div>
                <div className="pappBuildErrorActions">
                  {onRetry && (
                    <button
                      type="button"
                      className="primary"
                      data-building-retry=""
                      onClick={onRetry}
                    >
                      <RotateCw size={14} />
                      {local("Retry", "重试")}
                    </button>
                  )}
                  {onDelete && (
                    <button
                      type="button"
                      className="secondary"
                      data-building-dismiss=""
                      onClick={onDelete}
                    >
                      <Trash2 size={14} />
                      {local("Delete", "删除")}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <>
                {computerUseSnapshot && (
                  <LiveComputerUseConsole
                    snapshot={computerUseSnapshot}
                    pendingProposal={pendingProposal}
                    onControlUpdated={onTaskRunsUpdated}
                  />
                )}

                <ActivityStepsList steps={normalizedSteps} now={now} />
              </>
            )}
          </div>
        )}
      </div>

      {!isError && !compact && !computerUseSnapshot && (
        <div className="pappBuildSkeleton" aria-hidden="true">
          <div className="pappSkHero">
            <div className="pappSkLine w40" />
            <div className="pappSkLine w80" />
            <div className="pappSkPills">
              <span className="pappSkPill" />
              <span className="pappSkPill" />
              <span className="pappSkPill" />
            </div>
          </div>
          <div className="pappSkGrid">
            <div className="pappSkCard">
              <div className="pappSkLine w60" />
              <div className="pappSkLine w90" />
              <div className="pappSkLine w50" />
            </div>
            <div className="pappSkCard">
              <div className="pappSkLine w55" />
              <div className="pappSkLine w85" />
              <div className="pappSkLine w45" />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Post-completion docked summary bar at the top of a completed CanvasTask.
 * Collapsed by default once completed; auto-expanded whenever approval or human
 * takeover is active so actionable controls stay immediately visible.
 */
export function ExecutionTraceBar({
  trace,
  liveComputerUseSnapshot,
  pendingProposal,
  latestPrompt,
  displayedTitle,
  isFollowUp = false,
  onTaskRunsUpdated,
}: {
  trace?: TaskExecutionTrace;
  liveComputerUseSnapshot?: ComputerUseLiveSnapshot | null;
  pendingProposal?: PendingApprovalProposalDto;
  latestPrompt?: string;
  displayedTitle?: string;
  isFollowUp?: boolean;
  onTaskRunsUpdated?: () => void;
}) {
  const needsAttention =
    Boolean(pendingProposal && pendingProposal.status === "pending") ||
    liveComputerUseSnapshot?.status === "waiting_approval" ||
    liveComputerUseSnapshot?.status === "takeover";

  const [expanded, setExpanded] = useState(needsAttention);

  useEffect(() => {
    if (needsAttention) setExpanded(true);
  }, [needsAttention]);

  const stepCount = trace?.steps.length ?? 0;
  const durationLabel = formatStepDuration(trace?.totalDurationMs);
  const cuSummary = trace?.computerUseSummary;

  if (!trace && !liveComputerUseSnapshot && !pendingProposal) return null;

  const summaryText =
    stepCount > 0
      ? local(
          `Execution trace · ${stepCount} step${stepCount > 1 ? "s" : ""}${durationLabel ? ` (${durationLabel})` : ""}`,
          `执行过程 · 共 ${stepCount} 步${durationLabel ? `（耗时 ${durationLabel}）` : ""}`,
        )
      : liveComputerUseSnapshot
        ? local(
            `Computer Use · ${liveComputerUseSnapshot.appName}`,
            `桌面操作 · ${liveComputerUseSnapshot.appName}`,
          )
        : local("Execution trace", "执行过程");

  return (
    <section
      className={"execTraceBar" + (needsAttention ? " attention" : "")}
      data-execution-trace-bar=""
      data-expanded={expanded ? "true" : "false"}
    >
      <button
        type="button"
        className="execTraceToggle"
        data-execution-trace-toggle=""
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span className="execTraceLabel">{summaryText}</span>
        {needsAttention ? (
          <span
            className={
              "execTraceBadge " +
              (liveComputerUseSnapshot?.status === "takeover"
                ? "takeover"
                : "waiting")
            }
          >
            {liveComputerUseSnapshot?.status === "takeover"
              ? local("Taken over", "人工接管中")
              : local("Needs confirmation", "待确认")}
          </span>
        ) : cuSummary ? (
          <span className="execTraceBadge">
            <Monitor size={11} />
            {cuSummary.appName}
            {cuSummary.verifiedCount > 0
              ? local(
                  ` · ${cuSummary.verifiedCount} verified ✓`,
                  ` · ${cuSummary.verifiedCount} 项已校验 ✓`,
                )
              : ""}
          </span>
        ) : null}
      </button>

      {latestPrompt && (
        <div className="execTraceRequestSlot">
          <SentRequestDisclosure
            prompt={latestPrompt}
            displayedTitle={displayedTitle}
            isFollowUp={isFollowUp}
          />
        </div>
      )}

      {expanded && (
        <div className="execTraceBody" data-execution-trace-body="">
          {liveComputerUseSnapshot && (
            <LiveComputerUseConsole
              snapshot={liveComputerUseSnapshot}
              pendingProposal={pendingProposal}
              onControlUpdated={onTaskRunsUpdated}
            />
          )}

          {!liveComputerUseSnapshot &&
            cuSummary &&
            cuSummary.recentActions.length > 0 && (
              <ol className="liveCuActionLog" data-trace-cu-log="">
                {cuSummary.recentActions.map((act) => {
                  const badge = verificationBadgeLabel(
                    act.verification,
                    act.status,
                  );
                  return (
                    <li key={act.id} className="liveCuActionItem">
                      <div className="liveCuActionMain">
                        <span className="liveCuActionLabel">{act.label}</span>
                        {act.detail && (
                          <span className="liveCuActionDetail">{act.detail}</span>
                        )}
                      </div>
                      {badge && (
                        <span className={`liveCuVerifyBadge ${badge.cls}`}>
                          {badge.text}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}

          {trace && trace.steps.length > 0 && (
            <ActivityStepsList steps={normalizeLiveActivitySteps(trace.steps)} />
          )}
        </div>
      )}
    </section>
  );
}
