import { observeChoice } from "./uiChoices";
import { usePreparations } from "./Preparation";
import { attach, type Preparation } from "./progressive";
import { beginUi, markUi, finishUi, type UiPath } from "./uiMetrics";
import type { Checkpoint } from "./collaboration";
import { stale, readDirectory } from "./identity";

const interrupted = (c: Checkpoint): Checkpoint => ({
  ...c,
  failed: [...new Set([...c.failed, ...c.pending])],
  pending: [],
});
import { extensions } from "./extensions/index";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  workspaceCurrent,
  LocalAgent,
  type Outcome,
  type StreamPreviewState,
} from "./agent";
import { revokeAttachmentUrls, type DraftAttachment } from "./attachments";
import type { LiveSurfaceState } from "./surfaceContext";
import { local, tr } from "./i18n";
import {
  active,
  uid,
  type PAppBuildingStageEntry,
  type WindowModelSelection,
  type Workspace,
} from "./model";
import {
  appendBuildingStageEntry,
  createOptimisticBuildingPApp,
} from "./optimisticPApp";
import { tree, type Mini } from "./studio";
import { DirtyStateTracker } from "./ui/stream";
import {
  type ActivityStep,
  type ComputerUseLiveSnapshot,
} from "./liveActivity";
import {
  isSafeFollowupProsePreview,
  reduceSequentialActivityStep,
} from "./liveExecutionHelpers";
import type { PendingApprovalProposalDto } from "./taskRunnerClient";
import {
  commitRun,
  forRun,
  isJobForTask,
  jobTargetTaskId,
  restoreDraft,
  queueKey,
  recoverQueue,
  selectNextRunnableJobs,
  selectScopedComposerState,
  sendMode,
  sendModeKey,
  type Job,
  type Policy,
} from "./queue";
import type { Mode, StreamMode } from "./protocol";
import { storageController } from "./storage/index";
import type { Update } from "./ui";

type Pending = { base: Workspace; result: Workspace; review: string; job: Job };
type Session = { state: unknown; setState: (value: Workspace) => void };
export type StreamingSurface = StreamPreviewState & { jobId: string };

export type PersistOptions = {
  userMutated?: boolean;
  forceEmpty?: boolean;
};

function omitRecordKey<T>(rec: Record<string, T>, key: string): Record<string, T> {
  if (!(key in rec)) return rec;
  const copy = { ...rec };
  delete copy[key];
  return copy;
}

export function useRequests(
  agent: Session,
  ready: boolean,
  mode: Mode,
  persist: (n: Workspace, opts?: PersistOptions) => boolean,
  streamMode?: StreamMode,
  resolveWindowSelection?: (
    sourceTaskId: string,
  ) => WindowModelSelection | string | undefined,
  enableSnapshots = false,
  onTaskRunEvent?: (ev: {
    type: "task_step" | "task_approval_required" | "task_status";
    taskId: string;
    runId: string;
    status?: string;
    proposal?: PendingApprovalProposalDto;
  }) => void,
) {
  const enableSnapshotsRef = useRef(enableSnapshots);
  enableSnapshotsRef.current = enableSnapshots;
  const onTaskRunEventRef = useRef(onTaskRunEvent);
  onTaskRunEventRef.current = onTaskRunEvent;
  const early = usePreparations();
  const [progressiveId, stage] = useState("");
  const [streamingByTarget, setStreamingByTarget] = useState<
    Record<string, StreamingSurface>
  >({});
  const [streamProgressByTarget, setStreamProgressByTarget] = useState<
    Record<string, string>
  >({});
  const [buildingStages, setBuildingStages] = useState<
    Record<string, PAppBuildingStageEntry[]>
  >({});
  const [activityStepsByTarget, setActivityStepsByTarget] = useState<
    Record<string, ActivityStep[]>
  >({});
  const [computerUseLiveByTarget, setComputerUseLiveByTarget] = useState<
    Record<string, ComputerUseLiveSnapshot>
  >({});
  const [runStartedAtByTarget, setRunStartedAtByTarget] = useState<
    Record<string, number>
  >({});
  const [liveProposalByTarget, setLiveProposalByTarget] = useState<
    Record<string, PendingApprovalProposalDto>
  >({});
  const [formDraft, setFormDraft] = useState<Record<string, string>>({});
  const dirtyTrackersRef = useRef(new Map<string, DirtyStateTracker>());
  const liveWorkspaceRef = useRef<Workspace>(agent.state as Workspace);
  liveWorkspaceRef.current = agent.state as Workspace;

  // Memory-only per-job attachments (NEVER written to sessionStorage/localStorage/SQLite)
  const jobAttachmentsRef = useRef(new Map<string, DraftAttachment[]>());
  const liveSurfaceRef = useRef<LiveSurfaceState | undefined>(undefined);
  const reportSurfaceState = useCallback((state: LiveSurfaceState) => {
    liveSurfaceRef.current = state;
  }, []);
  const [jobs, setJobs] = useState(() =>
    recoverQueue().map((j): Job =>
      j.coordination ? { ...j, coordination: interrupted(j.coordination) } : j,
    ),
  );
  const retry = useRef<number | undefined>(undefined);
  const latest = useRef(jobs);
  const [paused, pause] = useState(jobs.length > 0);
  const [policy, choose] = useState<Policy>(sendMode);
  const [errorByTarget, setErrorByTarget] = useState<Record<string, string>>({});
  const [lastFailedByTarget, setLastFailedByTarget] = useState<
    Record<string, { text: string; source: string }>
  >({});
  const [review, ask] = useState<Pending>();
  const [resolvingReview, setResolvingReview] = useState(false);
  const [revision, revise] = useState<{ id: string; text: string }>();
  const activeRunnersRef = useRef(new Map<string, LocalAgent>());
  const [activeJobIds, setActiveJobIds] = useState<string[]>([]);
  const activeJobIdSet = new Set(activeJobIds);
  const first = jobs[0];
  const held = !!first && first.id === revision?.id;
  const runningJobs = jobs.filter((j) => activeJobIdSet.has(j.id));
  const running =
    runningJobs[0] ??
    (ready && !paused && !review && !resolvingReview && !held ? first : undefined);

  const getActiveTargetKey = () => liveWorkspaceRef.current.active || "";
  const setTargetError = (targetId: string, msg: string) => {
    setErrorByTarget((prev) =>
      msg ? { ...prev, [targetId]: msg } : omitRecordKey(prev, targetId),
    );
  };
  const warn = (msg: string, targetId = getActiveTargetKey()) => {
    setTargetError(targetId, msg);
  };

  const publish = (n: Workspace, opts?: PersistOptions) => {
    liveWorkspaceRef.current = n;
    agent.setState(n);
    return persist(n, { userMutated: true, ...opts });
  };
  const edit: Update = (fn) => {
    const next = structuredClone(liveWorkspaceRef.current);
    fn(next);
    publish(next, { userMutated: true });
  };
  const editAndForcePersist = (fn: (s: Workspace) => void) => {
    const next = structuredClone(liveWorkspaceRef.current);
    fn(next);
    publish(next, { userMutated: true, forceEmpty: true });
  };
  const clearDirtyFor = (jobId?: string) => {
    if (jobId) {
      dirtyTrackersRef.current.delete(jobId);
    } else {
      dirtyTrackersRef.current.clear();
    }
    setFormDraft({});
  };

  function getActiveDirtyTracker(targetId = getActiveTargetKey()): DirtyStateTracker | undefined {
    if (!targetId) return undefined;
    const runningForTarget = latest.current.find(
      (j) => isJobForTask(j, targetId) && activeRunnersRef.current.has(j.id),
    );
    return runningForTarget ? dirtyTrackersRef.current.get(runningForTarget.id) : undefined;
  }

  function editStreaming(fn: (task: Mini) => void, targetId = getActiveTargetKey()) {
    setStreamingByTarget((prev) => {
      const currentStream = targetId ? prev[targetId] : undefined;
      if (!currentStream || currentStream.task.kind !== "mini") return prev;
      const before = currentStream.task as Mini & {
        density?: "compact" | "comfortable";
      };
      const next = structuredClone(before);
      fn(next);
      const t = dirtyTrackersRef.current.get(currentStream.jobId);
      if (t) {
        if (next.search !== before.search) t.markSearch(next.search);
        if (next.month !== before.month) t.markMonth(next.month);
        if (next.order !== before.order && next.order) t.markOrder(next.order);
        if (next.layout !== before.layout && next.layout) t.markLayout(next.layout);
        if (next.limit !== before.limit) t.markLimit(next.limit);
        if (next.density !== before.density && next.density) t.markDensity(next.density);
        for (const k of new Set([
          ...Object.keys(before.filter),
          ...Object.keys(next.filter),
        ])) {
          if ((before.filter[k] ?? "") !== (next.filter[k] ?? ""))
            t.markFilter(k, next.filter[k] ?? "");
        }
      }
      return { ...prev, [targetId]: { ...currentStream, task: next } };
    });
  }
  const markDraftField = (fieldId: string, value: string) => {
    getActiveDirtyTracker()?.markDraftField(fieldId, value);
    setFormDraft((prev) => ({ ...prev, [fieldId]: value }));
  };
  const clearFormDraft = () => setFormDraft({});
  const markSelected = (rowId: string | undefined) =>
    getActiveDirtyTracker()?.markSelected(rowId);

  function change(items: Job[], strict = false) {
    latest.current = items;
    setJobs(items);
    try {
      if (items.length) sessionStorage.setItem(queueKey, JSON.stringify(items));
      else sessionStorage.removeItem(queueKey);
    } catch {
      if (strict) throw stale();
    }
  }
  function select(p: Policy) {
    try {
      localStorage.setItem(sendModeKey, p);
      choose(p);
    } catch {
      warn(local("Could not save send preference.", "无法保存发送偏好。"));
    }
  }
  function valid(text: string, provider: Mode, targetId = "") {
    if (!text.trim() || text.length > 280) return false;
    if (
      latest.current.length &&
      provider === "demo" &&
      /^(?:confirm|确定|同意|应用|确认|就这样)/i.test(text.trim())
    ) {
      warn(
        local("Review the proposal before confirming.", "请先核对待确认的提案。"),
        targetId,
      );
      return false;
    }
    return true;
  }

  function cancelRunner(jobId: string, targetId?: string) {
    const runner = activeRunnersRef.current.get(jobId);
    activeRunnersRef.current.delete(jobId);
    setActiveJobIds((prev) =>
      prev.includes(jobId) ? prev.filter((id) => id !== jobId) : prev,
    );
    dirtyTrackersRef.current.delete(jobId);
    if (targetId !== undefined) {
      setStreamingByTarget((prev) => omitRecordKey(prev, targetId));
      setStreamProgressByTarget((prev) => omitRecordKey(prev, targetId));
      setActivityStepsByTarget((prev) => omitRecordKey(prev, targetId));
      setComputerUseLiveByTarget((prev) => omitRecordKey(prev, targetId));
      setRunStartedAtByTarget((prev) => omitRecordKey(prev, targetId));
      setLiveProposalByTarget((prev) => omitRecordKey(prev, targetId));
    }
    if (early.active?.id === jobId) early.end();
    if (runner) {
      runner.abortRun();
      if (runner.flight) finishUi(runner.flight.id, "error");
    }
  }

  function cancelAllRunners() {
    early.end();
    setStreamingByTarget({});
    setStreamProgressByTarget({});
    setActivityStepsByTarget({});
    setComputerUseLiveByTarget({});
    setRunStartedAtByTarget({});
    setLiveProposalByTarget({});
    clearDirtyFor();
    const entries = Array.from(activeRunnersRef.current.entries());
    activeRunnersRef.current.clear();
    setActiveJobIds([]);
    for (const [, runner] of entries) {
      runner.abortRun();
      if (runner.flight) finishUi(runner.flight.id, "error");
    }
  }

  function submit(
    text: string,
    source: string,
    once: Policy = policy,
    example = false,
    recovery?: Preparation,
    attachments?: DraftAttachment[],
    explicitAgentId?: string,
  ) {
    if (review || !valid(text, mode, source)) return;
    const items = latest.current;
    if (
      !source &&
      early.active &&
      items[0]?.id === early.active.id &&
      early.active.text.trim() === text.trim()
    ) {
      warn(local("This request is already running.", "该请求正在处理中。"), "");
      return;
    }
    if (items.length >= 24) {
      warn(
        local("Queue full. Remove a request first.", "队列已满，请先移除一项。"),
        source,
      );
      return;
    }
    const resolvedSel = resolveWindowSelection?.(source);
    const windowSelection: WindowModelSelection =
      typeof resolvedSel === "string"
        ? { agentId: resolvedSel }
        : (resolvedSel ?? {});
    const windowAgentId = explicitAgentId ?? windowSelection.agentId;
    const windowModelId = explicitAgentId ? undefined : windowSelection.modelId;
    const windowEffort = explicitAgentId ? undefined : windowSelection.effort;
    const windowLocalDir = windowSelection.localDir?.trim() || undefined;
    const shellTaskId = !source ? uid() : undefined;
    const targetId = source || shellTaskId || "";
    const now = Date.now();
    const job: Job = {
      id: uid(),
      text,
      source,
      ...(shellTaskId ? { shellTaskId } : {}),
      mode,
      ...(windowAgentId ? { agentId: windowAgentId } : {}),
      ...(windowModelId ? { modelId: windowModelId } : {}),
      ...(windowEffort ? { effort: windowEffort } : {}),
      ...(windowLocalDir ? { localDir: windowLocalDir } : {}),
    };
    if (attachments?.length) {
      jobAttachmentsRef.current.set(job.id, attachments);
    }
    if (recovery) early.transfer(recovery, job);
    beginUi(job.id);
    if (shellTaskId) {
      setBuildingStages((prev) => ({
        ...prev,
        [shellTaskId]: [
          {
            stage: "understand",
            label: local(
              "Understanding request and planning services…",
              "正在理解需求并规划服务…",
            ),
            at: now,
          },
        ],
      }));
      edit((s) => {
        createOptimisticBuildingPApp(s, {
          id: shellTaskId,
          prompt: text,
          agentId: windowAgentId,
          modelId: windowModelId,
          effort: windowEffort,
          localDir: windowLocalDir,
          now,
        });
      });
    } else if (!example) {
      edit((s) => {
        const target = s.tasks.find((t) => t.id === source) ?? active(s);
        if (target) {
          target.input = "";
          target.note = "";
        }
      });
    }
    setTargetError(targetId, "");
    if (!source) setTargetError("", "");
    setLastFailedByTarget((prev) => omitRecordKey(prev, targetId));

    // R64: "interrupt" applies ONLY to an active job on the SAME target PApp;
    // creating a new PApp or prompting another PApp NEVER cancels unrelated background builds.
    const activeForSameTarget = items.find(
      (j) => isJobForTask(j, targetId) && activeRunnersRef.current.has(j.id),
    );
    if (activeForSameTarget && once === "interrupt") {
      cancelRunner(activeForSameTarget.id, targetId);
      change(items.map((j) => (j.id === activeForSameTarget.id ? job : j)));
    } else {
      change([...items, job]);
    }
    if (paused && activeRunnersRef.current.size === 0 && items.length === 0) {
      pause(false);
    }
  }
  function retryBuildingTask(taskId: string) {
    if (review) return;
    const live = liveWorkspaceRef.current;
    const target = live.tasks.find((t) => t.id === taskId && t.building);
    if (!target?.building) return;
    const promptText = target.building.prompt.trim();
    if (!promptText || !valid(promptText, mode, taskId)) return;
    const items = latest.current;
    if (items.some((j) => j.shellTaskId === taskId)) return;
    if (items.length >= 24) {
      warn(
        local("Queue full. Remove a request first.", "队列已满，请先移除一项。"),
        taskId,
      );
      return;
    }
    const now = Date.now();
    const initialStage: PAppBuildingStageEntry = {
      stage: "understand",
      label: local("Retrying request…", "正在重新发起请求…"),
      at: now,
    };
    setBuildingStages((prev) => ({ ...prev, [taskId]: [initialStage] }));
    edit((s) => {
      const cur = s.tasks.find((t) => t.id === taskId);
      if (cur?.building) {
        cur.building = {
          status: "building",
          prompt: promptText,
          startedAt: now,
          stages: [initialStage],
        };
      }
    });
    const job: Job = {
      id: uid(),
      text: promptText,
      source: "",
      shellTaskId: taskId,
      mode,
      ...(target.agentId ? { agentId: target.agentId } : {}),
      ...(target.modelId ? { modelId: target.modelId } : {}),
      ...(target.effort ? { effort: target.effort } : {}),
      ...(target.localDir ? { localDir: target.localDir } : {}),
    };
    beginUi(job.id);
    setTargetError(taskId, "");
    change([...items, job]);
  }

  useEffect(() => {
    const leave = () => {
      cancelAllRunners();
      pause(true);
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      cancelAllRunners();
    };
  }, []);

  function stop(targetTaskId?: string) {
    const items = latest.current;
    const targetJob =
      targetTaskId !== undefined
        ? items.find(
            (j) => isJobForTask(j, targetTaskId) && activeRunnersRef.current.has(j.id),
          )
        : items.find((j) => activeRunnersRef.current.has(j.id));
    if (!targetJob) return;
    const resolvedTargetId = jobTargetTaskId(targetJob);
    cancelRunner(targetJob.id, resolvedTargetId);
    const rest = items.filter((j) => j.id !== targetJob.id);

    if (targetJob.shellTaskId) {
      const stoppedShellId = targetJob.shellTaskId;
      const stopMsg = local("Generation stopped", "已停止生成");
      edit((s) => {
        const cur = s.tasks.find((t) => t.id === stoppedShellId);
        if (cur?.building) {
          cur.building = { ...cur.building, status: "error", error: stopMsg };
        }
      });
      change(rest);
      const hasOtherActiveOrWaiting = rest.some(
        (j) => !isJobForTask(j, resolvedTargetId),
      );
      if (!hasOtherActiveOrWaiting) {
        pause(rest.length > 0);
      }
      setTargetError(resolvedTargetId, local("Stopped", "已停止"));
      return;
    }

    let restored = false;
    edit((s) => {
      restored = restoreDraft(s, targetJob);
    });
    const nextItems =
      restored || targetJob.coordination ? rest : items;
    change(nextItems);
    const remainingSameTarget = nextItems.filter((j) =>
      isJobForTask(j, resolvedTargetId),
    );
    if (activeRunnersRef.current.size === 0 && remainingSameTarget.length > 0) {
      pause(true);
    }
    setTargetError(resolvedTargetId, local("Stopped", "已停止"));
  }
  function remove(id: string) {
    if (activeRunnersRef.current.has(id) || review?.job.id === id || revision?.id === id)
      return;
    const dropped = jobAttachmentsRef.current.get(id);
    if (dropped) {
      revokeAttachmentUrls(dropped);
      jobAttachmentsRef.current.delete(id);
    }
    const tail = latest.current.filter((j) => j.id !== id);
    finishUi(id, "error");
    change(tail);
    if (!tail.length) pause(false);
  }
  function purgeTasks(taskIds: readonly string[]) {
    const idSet = new Set(taskIds.filter(Boolean));
    if (!idSet.size) return;

    for (const j of latest.current) {
      if (
        idSet.has(j.source) ||
        idSet.has(j.id) ||
        (j.shellTaskId ? idSet.has(j.shellTaskId) : false)
      ) {
        if (activeRunnersRef.current.has(j.id)) {
          cancelRunner(j.id, jobTargetTaskId(j));
        }
      }
    }

    if (
      review &&
      (idSet.has(review.job.source) ||
        idSet.has(review.job.id) ||
        (review.job.shellTaskId ? idSet.has(review.job.shellTaskId) : false) ||
        idSet.has(review.result.active))
    ) {
      ask(undefined);
    }

    setBuildingStages((prev) => {
      let changed = false;
      const copy = { ...prev };
      for (const id of idSet) {
        if (id in copy) {
          delete copy[id];
          changed = true;
        }
      }
      return changed ? copy : prev;
    });
    for (const setter of [
      setActivityStepsByTarget,
      setComputerUseLiveByTarget,
      setRunStartedAtByTarget,
      setLiveProposalByTarget,
    ] as const) {
      (setter as React.Dispatch<React.SetStateAction<Record<string, unknown>>>)((prev) => {
        let changed = false;
        const copy = { ...prev };
        for (const id of idSet) {
          if (id in copy) {
            delete copy[id];
            changed = true;
          }
        }
        return changed ? copy : prev;
      });
    }
    setErrorByTarget((prev) => {
      let changed = false;
      const copy = { ...prev };
      for (const id of idSet) {
        if (id in copy) {
          delete copy[id];
          changed = true;
        }
      }
      return changed ? copy : prev;
    });

    const remaining: Job[] = [];
    let droppedAny = false;
    for (const j of latest.current) {
      if (
        idSet.has(j.source) ||
        idSet.has(j.id) ||
        (j.shellTaskId ? idSet.has(j.shellTaskId) : false)
      ) {
        droppedAny = true;
        const droppedAtts = jobAttachmentsRef.current.get(j.id);
        if (droppedAtts) {
          revokeAttachmentUrls(droppedAtts);
          jobAttachmentsRef.current.delete(j.id);
        }
        finishUi(j.id, "error");
        if (revision?.id === j.id) revise(undefined);
      } else {
        remaining.push(j);
      }
    }
    if (droppedAny) {
      change(remaining);
      if (!remaining.length) pause(false);
    }
  }
  function abortAll(reason?: string) {
    cancelAllRunners();
    ask(undefined);
    revise(undefined);
    const items = latest.current;
    if (items.length) {
      const stopMsg = reason || local("Assistant paused", "当前 PA 已暂停");
      edit((s) => {
        for (const j of items) {
          if (j.shellTaskId) {
            const cur = s.tasks.find((t) => t.id === j.shellTaskId);
            if (cur?.building) {
              cur.building = { ...cur.building, status: "error", error: stopMsg };
            }
          } else {
            restoreDraft(s, j);
          }
        }
      });
      for (const j of items) {
        const droppedAtts = jobAttachmentsRef.current.get(j.id);
        if (droppedAtts) {
          revokeAttachmentUrls(droppedAtts);
          jobAttachmentsRef.current.delete(j.id);
        }
        finishUi(j.id, "error");
      }
      change([]);
    }
    pause(false);
    setErrorByTarget({});
  }
  function beginRevision(job: Job) {
    if (
      revision ||
      review ||
      activeRunnersRef.current.has(job.id) ||
      !latest.current.includes(job)
    )
      return;
    revise({ id: job.id, text: job.text });
  }
  function saveRevision() {
    if (!revision || review) return;
    const items = latest.current;
    const job = items.find((j) => j.id === revision.id);
    if (!job) return;
    const targetId = jobTargetTaskId(job);
    if (
      extensions
        .getRoutingAdvisor()
        ?.parseProposal(revision.text, readDirectory().profiles)
    ) {
      warn(
        local(
          "Send manual delegations from the main input.",
          "请在主输入框中发送手动委派。",
        ),
        targetId,
      );
      return;
    }
    if (!valid(revision.text, job.mode, targetId)) return;
    if (job.text !== revision.text && early.find(job)) early.detach(job);
    change(items.map((j) => (j === job ? { ...j, text: revision.text } : j)));
    revise(undefined);
  }
  function cancelRevision() {
    if (revision && latest.current[0]?.id === revision.id) pause(true);
    revise(undefined);
  }
  function resume(index?: number) {
    if (revision || !paused) return;
    const failed = first?.coordination?.failed;
    if (failed?.length && (index === undefined || !failed.includes(index))) return;
    retry.current = index;
    setErrorByTarget({});
    pause(false);
  }
  function settle(
    job: Job,
    message?: string,
    opts?: { removeShellOnCancel?: boolean },
  ) {
    const targetId = jobTargetTaskId(job);
    const usedAtts = jobAttachmentsRef.current.get(job.id);
    if (usedAtts) {
      revokeAttachmentUrls(usedAtts);
      jobAttachmentsRef.current.delete(job.id);
    }
    activeRunnersRef.current.delete(job.id);
    setActiveJobIds((prev) =>
      prev.includes(job.id) ? prev.filter((id) => id !== job.id) : prev,
    );
    dirtyTrackersRef.current.delete(job.id);
    if (early.active?.id === job.id) early.end();
    setStreamingByTarget((prev) => omitRecordKey(prev, targetId));
    setStreamProgressByTarget((prev) => omitRecordKey(prev, targetId));
    setActivityStepsByTarget((prev) => omitRecordKey(prev, targetId));
    setComputerUseLiveByTarget((prev) => omitRecordKey(prev, targetId));
    setRunStartedAtByTarget((prev) => omitRecordKey(prev, targetId));
    setLiveProposalByTarget((prev) => omitRecordKey(prev, targetId));
    if (job.shellTaskId && !message) {
      const doneId = job.shellTaskId;
      setBuildingStages((prev) => {
        if (!(doneId in prev)) return prev;
        const copy = { ...prev };
        delete copy[doneId];
        return copy;
      });
    }
    let restored = true;
    if (message) {
      setFormDraft({});
      finishUi(job.id, "error");
      if (job.shellTaskId) {
        const failedShellId = job.shellTaskId;
        if (opts?.removeShellOnCancel) {
          setBuildingStages((prev) => {
            if (!(failedShellId in prev)) return prev;
            const copy = { ...prev };
            delete copy[failedShellId];
            return copy;
          });
          edit((s) => {
            s.tasks = s.tasks.filter((t) => t.id !== failedShellId);
            if (s.active === failedShellId) s.active = "";
            s.goal ||= job.text;
          });
        } else {
          edit((s) => {
            const cur = s.tasks.find((t) => t.id === failedShellId);
            if (cur?.building) {
              cur.building = { ...cur.building, status: "error", error: message };
            }
          });
        }
        setTargetError(targetId, message);
        const rest = latest.current.filter((j) => j.id !== job.id);
        change(rest);
        return;
      }
      setTargetError(targetId, message);
      setLastFailedByTarget((prev) => ({
        ...prev,
        [targetId]: { text: job.text, source: job.source },
      }));
      edit((s) => {
        restored = restoreDraft(s, job);
      });
    } else {
      setTargetError(targetId, "");
      setLastFailedByTarget((prev) => omitRecordKey(prev, targetId));
    }
    const rest = latest.current.filter(
      (j) => j.id !== job.id || (!restored && !j.coordination),
    );
    change(rest);
    if (message && activeRunnersRef.current.size === 0 && rest.length > 0) {
      pause(true);
    }
  }
  async function commit(p: Pending, client?: LocalAgent) {
    if (
      p.result.tasks.some((t) => t.kind === "decision" && t.id === p.job.id) &&
      !workspaceCurrent()
    )
      throw stale();
    const id = p.job.id;
    const targetId = jobTargetTaskId(p.job);
    const runner = client ?? activeRunnersRef.current.get(id);
    const path: UiPath = runner?.path ?? "model";
    const pendingCache = runner?.pendingCache;
    const evolutionMeta = runner?.evolutionMeta;
    const live = liveWorkspaceRef.current;
    // Never resurrect a PApp that was deleted while its run was in flight
    if (p.job.source && !live.tasks.some((t) => t.id === p.job.source)) {
      setStreamingByTarget((prev) => omitRecordKey(prev, targetId));
      setStreamProgressByTarget((prev) => omitRecordKey(prev, targetId));
      finishUi(id, "error");
      return;
    }
    if (p.job.shellTaskId && !live.tasks.some((t) => t.id === p.job.shellTaskId)) {
      setStreamingByTarget((prev) => omitRecordKey(prev, targetId));
      setStreamProgressByTarget((prev) => omitRecordKey(prev, targetId));
      finishUi(id, "error");
      return;
    }
    const draft = early.find(p.job);
    if ((draft || runner?.modelPatch) && !workspaceCurrent()) throw stale();
    const patch = runner?.modelPatch;
    const next = patch
      ? (await import("./rebase")).rebase(live, p.base, p.job, patch)
      : commitRun(live, p.base, p.result, p.job, evolutionMeta, {
          enableSnapshots: enableSnapshotsRef.current,
        });
    const target = next.tasks.find((t) => t.id === p.result.active);
    if (patch && target) {
      const baseTask = p.base.tasks.find((t) => t.id === p.result.active);
      const resTask = p.result.tasks.find((t) => t.id === p.result.active);
      if (resTask) {
        if (
          resTask.backendSession &&
          JSON.stringify(baseTask?.backendSession) !==
            JSON.stringify(resTask.backendSession)
        ) {
          target.backendSession = resTask.backendSession;
        }
        if (
          resTask.contextUsage &&
          JSON.stringify(baseTask?.contextUsage) !==
            JSON.stringify(resTask.contextUsage)
        ) {
          target.contextUsage = resTask.contextUsage;
        }
        if (
          resTask.paQuestions &&
          JSON.stringify(baseTask?.paQuestions) !==
            JSON.stringify(resTask.paQuestions)
        ) {
          target.paQuestions = resTask.paQuestions;
        }
        if (resTask.paNote !== baseTask?.paNote) {
          if (resTask.paNote) target.paNote = resTask.paNote;
          else delete target.paNote;
        }
      }
    }
    if (target && runner?.committedContextUsage) {
      target.contextUsage = runner.committedContextUsage;
      if (target.backendSession && !target.backendSession.contextUsage) {
        target.backendSession = {
          ...target.backendSession,
          contextUsage: runner.committedContextUsage,
        };
      }
    }
    const jobDirty = dirtyTrackersRef.current.get(id);
    if (target?.kind === "mini" && jobDirty) {
      Object.assign(target, jobDirty.mergeInto(target));
      tree(target);
    }
    const applied =
      draft &&
      target &&
      !live.tasks.some((t) => t.id === target.id) &&
      attach(target, draft);
    if (path === "model" && target?.kind === "mini" && !p.job.source) stage(target.id);
    if (applied && draft.layout && target.kind === "mini") {
      const memory = next.personal[target.lane ?? "demo"];
      if (!memory.paused && !memory.evolution.paused)
        observeChoice(target, "layout", draft.layout);
    }
    const detectedRoutine = runner?.detectedRoutine;
    let routineSyncPayload:
      | { taskId: string; input: import("./routines").RoutineConfigInput | null }
      | undefined;
    if (detectedRoutine && target) {
      const { computeNextRoutineRunAt } = await import("./routines");
      const tz = (() => {
        try {
          return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
        } catch {
          return "UTC";
        }
      })();
      if (detectedRoutine.action === "cancel") {
        delete target.routine;
        routineSyncPayload = { taskId: target.id, input: null };
      } else if (detectedRoutine.action === "pause" && target.routine) {
        target.routine = { ...target.routine, enabled: false };
        routineSyncPayload = { taskId: target.id, input: { enabled: false } };
      } else if (detectedRoutine.action === "resume" && target.routine) {
        target.routine = {
          ...target.routine,
          enabled: true,
          nextRunAt: computeNextRoutineRunAt(
            target.routine.cadence,
            new Date(),
            target.routine.timezone || tz,
          ),
        };
        routineSyncPayload = { taskId: target.id, input: { enabled: true } };
      } else if (detectedRoutine.action === "configure") {
        const effTz = detectedRoutine.timezone || tz;
        target.routine = {
          ...(target.routine ?? {}),
          enabled: true,
          cadence: detectedRoutine.cadence,
          timezone: effTz,
          ...(detectedRoutine.condition
            ? { condition: detectedRoutine.condition }
            : {}),
          ...(detectedRoutine.intentPrompt
            ? { intentPrompt: detectedRoutine.intentPrompt }
            : {}),
          nextRunAt: computeNextRoutineRunAt(
            detectedRoutine.cadence,
            new Date(),
            effTz,
          ),
        };
        routineSyncPayload = {
          taskId: target.id,
          input: {
            enabled: true,
            cadence: detectedRoutine.cadence,
            timezone: effTz,
            ...(detectedRoutine.condition
              ? { condition: detectedRoutine.condition }
              : {}),
            ...(detectedRoutine.intentPrompt
              ? { intentPrompt: detectedRoutine.intentPrompt }
              : {}),
          },
        };
      }
    }
    markUi(id, "render");
    setStreamingByTarget((prev) => omitRecordKey(prev, targetId));
    setStreamProgressByTarget((prev) => omitRecordKey(prev, targetId));
    setActivityStepsByTarget((prev) => omitRecordKey(prev, targetId));
    setComputerUseLiveByTarget((prev) => omitRecordKey(prev, targetId));
    setRunStartedAtByTarget((prev) => omitRecordKey(prev, targetId));
    setLiveProposalByTarget((prev) => omitRecordKey(prev, targetId));
    const persisted = publish(next);
    if (persisted && applied) early.drop(id);
    if (routineSyncPayload) {
      const { taskId: rTaskId, input: rInput } = routineSyncPayload;
      void (async () => {
        try {
          const { configureTaskRoutine } = await import("./routinesClient");
          if (storageController.snapshot.mode === "server") {
            await storageController.persistWorkspace(next);
          }
          const synced = await configureTaskRoutine(rTaskId, rInput);
          const currentLive = liveWorkspaceRef.current;
          const existing = currentLive.tasks.find((t) => t.id === rTaskId);
          if (existing) {
            const curJson = JSON.stringify(existing.routine ?? null);
            const nextJson = JSON.stringify(synced.routine ?? null);
            if (curJson !== nextJson) {
              edit((s) => {
                const t = s.tasks.find((x) => x.id === rTaskId);
                if (!t) return;
                if (synced.routine) t.routine = synced.routine;
                else delete t.routine;
              });
            }
          }
        } catch {
          /* keep optimistic local routine state if offline or browser-only */
        }
      })();
    }
    if (persisted && pendingCache) {
      void import("./templates")
        .then((m) =>
          m.remember(
            pendingCache.plan,
            pendingCache.intent,
            new AbortController().signal,
          ),
        )
        .then((sig) => {
          if (!sig) return;
          const found = liveWorkspaceRef.current.tasks.find(
            (t) => t.id === pendingCache.taskId,
          );
          if (found && !found.intentSignature) {
            edit((s) => {
              const t = s.tasks.find((x) => x.id === pendingCache.taskId);
              if (t) t.intentSignature = sig;
            });
          }
        });
    }
    requestAnimationFrame(() => finishUi(id, path));
  }
  function resolve(approved: boolean) {
    if (!review || resolvingReview) return;
    const pendingReview = review;
    setResolvingReview(true);
    ask(undefined);
    void (async () => {
      try {
        if (approved) await commit(pendingReview);
        settle(
          pendingReview.job,
          approved ? undefined : local("Change cancelled.", "已取消改动。"),
          approved ? undefined : { removeShellOnCancel: true },
        );
      } catch (e) {
        settle(pendingReview.job, (e as Error).message);
      } finally {
        setResolvingReview(false);
      }
    })();
  }

  useEffect(() => {
    const runnable = selectNextRunnableJobs(jobs, new Set(activeRunnersRef.current.keys()), {
      ready,
      paused,
      hasReview: Boolean(review),
      resolvingReview,
      revisionJobId: revision?.id,
    });
    if (runnable.length === 0) return;

    for (const job of runnable) {
      const targetId = jobTargetTaskId(job);
      beginUi(job.id);
      markUi(job.id, "route");
      const dirtyTracker = new DirtyStateTracker();
      dirtyTrackersRef.current.set(job.id, dirtyTracker);
      setStreamingByTarget((prev) => omitRecordKey(prev, targetId));
      setStreamProgressByTarget((prev) => omitRecordKey(prev, targetId));
      setActivityStepsByTarget((prev) => omitRecordKey(prev, targetId));
      setComputerUseLiveByTarget((prev) => omitRecordKey(prev, targetId));
      setLiveProposalByTarget((prev) => omitRecordKey(prev, targetId));
      setRunStartedAtByTarget((prev) => ({ ...prev, [targetId]: Date.now() }));

      if (job.mode !== mode) {
        settle(
          job,
          local(
            "Provider changed. Check the draft before sending.",
            "模型设置已变更，请核对草稿后再发送。",
          ),
        );
        continue;
      }
      let base: Workspace;
      try {
        base = forRun(liveWorkspaceRef.current, job);
      } catch (e) {
        settle(job, (e as Error).message);
        continue;
      }

      const client = new LocalAgent(structuredClone(base));
      activeRunnersRef.current.set(job.id, client);
      setActiveJobIds((prev) => (prev.includes(job.id) ? prev : [...prev, job.id]));

      client.streamMode = streamMode;
      client.dirtyTracker = dirtyTracker;
      client.attachments = jobAttachmentsRef.current.get(job.id);
      client.liveSurface =
        liveSurfaceRef.current?.taskId === targetId
          ? liveSurfaceRef.current
          : undefined;
      client.onStreamPreview = (preview) => {
        if (activeRunnersRef.current.get(job.id) !== client) return;
        let safePreview = preview;
        if (safePreview && safePreview.task.kind === "canvas") {
          const liveTask = liveWorkspaceRef.current.tasks.find(
            (t) => t.id === targetId,
          );
          if (liveTask?.kind === "canvas") {
            if (liveTask.mode === "openui" && liveTask.openuiProgram?.trim()) {
              if (safePreview.task.mode === "markdown") {
                const rawMd = safePreview.task.markdown ?? "";
                const safeProse = isSafeFollowupProsePreview(rawMd)
                  ? rawMd
                  : undefined;
                safePreview = {
                  ...safePreview,
                  task: {
                    ...safePreview.task,
                    mode: "openui",
                    openuiProgram: liveTask.openuiProgram,
                    title: liveTask.title,
                    ...(liveTask.openuiState
                      ? { openuiState: liveTask.openuiState }
                      : {}),
                    ...(safeProse
                      ? { markdown: safeProse }
                      : { markdown: undefined }),
                  },
                };
              } else if (!safePreview.task.openuiProgram?.trim()) {
                safePreview = {
                  ...safePreview,
                  task: {
                    ...safePreview.task,
                    openuiProgram: liveTask.openuiProgram,
                    ...(liveTask.openuiState
                      ? { openuiState: liveTask.openuiState }
                      : {}),
                  },
                };
              }
            } else if (
              liveTask.mode === "markdown" &&
              liveTask.markdown?.trim() &&
              safePreview.task.mode === "markdown" &&
              !safePreview.task.markdown?.trim()
            ) {
              safePreview = {
                ...safePreview,
                task: {
                  ...safePreview.task,
                  markdown: liveTask.markdown,
                },
              };
            }
          }
        }
        setStreamingByTarget((prev) =>
          safePreview
            ? { ...prev, [targetId]: { jobId: job.id, ...safePreview } }
            : omitRecordKey(prev, targetId),
        );
      };
      client.onStreamProgress = (label, stage) => {
        if (activeRunnersRef.current.get(job.id) !== client) return;
        setStreamProgressByTarget((prev) => ({ ...prev, [targetId]: label ?? "" }));
        if (job.shellTaskId && label) {
          const targetShellId = job.shellTaskId;
          setBuildingStages((prev) => ({
            ...prev,
            [targetShellId]: appendBuildingStageEntry(
              prev[targetShellId] ?? [],
              stage || "progress",
              label,
            ),
          }));
        }
      };
      client.onActivityStep = (step) => {
        if (activeRunnersRef.current.get(job.id) !== client) return;
        setActivityStepsByTarget((prev) => ({
          ...prev,
          [targetId]: reduceSequentialActivityStep(prev[targetId] ?? [], step),
        }));
      };
      client.onComputerUseLive = (snapshot) => {
        if (activeRunnersRef.current.get(job.id) !== client) return;
        setComputerUseLiveByTarget((prev) => ({
          ...prev,
          [targetId]: snapshot,
        }));
      };
      client.onTaskRunEvent = (ev) => {
        if (ev.type === "task_approval_required" && ev.proposal) {
          setLiveProposalByTarget((prev) => ({
            ...prev,
            [targetId]: ev.proposal!,
          }));
        }
        onTaskRunEventRef.current?.(ev);
      };
      let startedDirectory: string | undefined;
      client.onWaiting = () => {
        startedDirectory = JSON.stringify(readDirectory());
        if (
          activeRunnersRef.current.get(job.id) === client &&
          latest.current[0]?.id === job.id &&
          (early.drafts.length < 24 || early.find(job))
        )
          early.start(job);
      };
      client.flight = {
        id: job.id,
        state: job.coordination,
        retry: retry.current,
        save: (coordination) => {
          if (
            !workspaceCurrent() ||
            activeRunnersRef.current.get(job.id) !== client
          )
            throw stale();
          change(
            latest.current.map((j) =>
              j.id === job.id ? { ...j, coordination } : j,
            ),
            true,
          );
        },
      };
      retry.current = undefined;
      client.setMessages([{ role: "user", id: uid(), content: job.text.trim() }]);

      void (async () => {
        try {
          const response = await client.runAgent({
            forwardedProps: {
              newGoal: !job.source,
              mode: job.mode,
              streamMode,
              ...(job.shellTaskId ? { shellTaskId: job.shellTaskId } : {}),
              ...(job.agentId ? { agentId: job.agentId } : {}),
              ...(job.modelId ? { modelId: job.modelId } : {}),
              ...(job.effort ? { effort: job.effort } : {}),
              ...(job.localDir ? { localDir: job.localDir } : {}),
            },
          });
          if (activeRunnersRef.current.get(job.id) !== client) return;
          if (
            startedDirectory &&
            JSON.stringify(readDirectory()) !== startedDirectory &&
            !latest.current.find((j) => j.id === job.id)?.coordination
          )
            throw stale();
          markUi(job.id, "apply");
          const outcome: Outcome = response.result ?? {};
          if (outcome.paused) {
            finishUi(job.id, "error");
            activeRunnersRef.current.delete(job.id);
            setActiveJobIds((prev) => prev.filter((id) => id !== job.id));
            pause(true);
            return;
          }
          if (outcome.cancelled || outcome.error)
            return settle(job, outcome.error || local("Stopped", "已停止"));
          if (outcome.pending) {
            ask({
              base,
              job,
              review: outcome.pending.review,
              result: outcome.pending.next,
            });
            return;
          }
          await commit(
            { base, job, review: "", result: client.state as Workspace },
            client,
          );
          settle(job);
        } catch (e) {
          if (activeRunnersRef.current.get(job.id) === client)
            settle(job, e instanceof Error ? e.message : tr("指令未执行，请重试。"));
        }
      })();
    }
  }, [jobs, ready, paused, review, resolvingReview, revision?.id, mode, streamMode]);

  const activeTargetId = getActiveTargetKey();
  const getRunningFor = (targetTaskId: string): Job | undefined =>
    selectScopedComposerState(jobs, activeJobIdSet, targetTaskId).runningJob;
  const getQueuedFor = (targetTaskId: string): Job[] =>
    selectScopedComposerState(jobs, activeJobIdSet, targetTaskId).queuedJobs;
  const getStreamProgressFor = (targetTaskId: string): string =>
    targetTaskId ? (streamProgressByTarget[targetTaskId] ?? "") : "";
  const getActivityStepsFor = (targetTaskId: string): ActivityStep[] =>
    targetTaskId ? (activityStepsByTarget[targetTaskId] ?? []) : [];
  const getComputerUseLiveFor = (
    targetTaskId: string,
  ): ComputerUseLiveSnapshot | null =>
    targetTaskId ? (computerUseLiveByTarget[targetTaskId] ?? null) : null;
  const getRunStartedAtFor = (targetTaskId: string): number | undefined =>
    targetTaskId ? runStartedAtByTarget[targetTaskId] : undefined;
  const getLiveProposalFor = (
    targetTaskId: string,
  ): PendingApprovalProposalDto | undefined =>
    targetTaskId ? liveProposalByTarget[targetTaskId] : undefined;
  const getErrorFor = (targetTaskId: string): string =>
    errorByTarget[targetTaskId] ?? "";
  const getStreamingFor = (targetTaskId: string): StreamingSurface | null =>
    targetTaskId ? (streamingByTarget[targetTaskId] ?? null) : null;
  const getAttachmentsFor = (jobId: string): readonly DraftAttachment[] | undefined =>
    jobAttachmentsRef.current.get(jobId);
  const isTaskRunning = (taskId: string): boolean =>
    Boolean(taskId) && jobs.some((j) => isJobForTask(j, taskId));
  const getRetryLastFailedFor = (targetTaskId: string) => {
    const failed = lastFailedByTarget[targetTaskId];
    if (!failed) return undefined;
    return () => {
      setLastFailedByTarget((prev) => omitRecordKey(prev, targetTaskId));
      setTargetError(targetTaskId, "");
      submit(failed.text, failed.source);
    };
  };

  return {
    early,
    progressiveId,
    streaming: getStreamingFor(activeTargetId),
    streamProgress: getStreamProgressFor(activeTargetId),
    buildingStages,
    retryBuildingTask,
    retryLastFailed: getRetryLastFailedFor(activeTargetId),
    getRunningFor,
    getQueuedFor,
    getStreamProgressFor,
    getActivityStepsFor,
    getComputerUseLiveFor,
    getRunStartedAtFor,
    getLiveProposalFor,
    getErrorFor,
    getStreamingFor,
    getAttachmentsFor,
    isTaskRunning,
    getRetryLastFailedFor,
    runningJobs,
    editStreaming,
    formDraft,
    markDraftField,
    clearFormDraft,
    markSelected,
    reportSurfaceState,
    retryDraft: (d: Preparation) => {
      if (!latest.current.length && mode === d.mode)
        submit(d.text, "", "queue", liveWorkspaceRef.current.goal !== d.text, d);
    },
    jobs,
    running,
    held,
    paused,
    policy,
    select,
    error: getErrorFor(activeTargetId),
    review,
    resolve,
    submit,
    stop,
    resume,
    remove,
    purgeTasks,
    abortAll,
    revision,
    beginRevision,
    updateRevision: (text: string) => revise((r) => r && { ...r, text }),
    saveRevision,
    cancelRevision,
    edit,
    editAndForcePersist,
  };
}
export type Requests = ReturnType<typeof useRequests>;
