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
  commitRun,
  forRun,
  restoreDraft,
  queueKey,
  recoverQueue,
  sendMode,
  sendModeKey,
  type Job,
  type Policy,
} from "./queue";
import type { Mode, StreamMode } from "./protocol";
import type { Update } from "./ui";

type Pending = { base: Workspace; result: Workspace; review: string; job: Job };
type Session = { state: unknown; setState: (value: Workspace) => void };
export type StreamingSurface = StreamPreviewState & { jobId: string };

export type PersistOptions = {
  userMutated?: boolean;
  forceEmpty?: boolean;
};

export function useRequests(
  agent: Session,
  ready: boolean,
  mode: Mode,
  persist: (n: Workspace, opts?: PersistOptions) => boolean,
  streamMode?: StreamMode,
  resolveWindowSelection?: (
    sourceTaskId: string,
  ) => WindowModelSelection | string | undefined,
) {
  const early = usePreparations();
  const [progressiveId, stage] = useState("");
  const [streaming, setStreaming] = useState<StreamingSurface | null>(null);
  const [streamProgress, setStreamProgress] = useState<string>("");
  const [buildingStages, setBuildingStages] = useState<
    Record<string, PAppBuildingStageEntry[]>
  >({});
  const [formDraft, setFormDraft] = useState<Record<string, string>>({});
  const dirtyRef = useRef<DirtyStateTracker>(new DirtyStateTracker());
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
  const [error, warn] = useState("");
  const [lastFailed, setLastFailed] = useState<{ text: string; source: string } | null>(null);
  const [review, ask] = useState<Pending>();
  const [resolvingReview, setResolvingReview] = useState(false);
  const [revision, revise] = useState<{ id: string; text: string }>();
  const current = useRef<LocalAgent | null>(null);
  const first = jobs[0];
  const held = !!first && first.id === revision?.id;
  const running =
    ready && !paused && !review && !resolvingReview && !held ? first : undefined;

  const publish = (n: Workspace, opts?: PersistOptions) => {
    agent.setState(n);
    return persist(n, { userMutated: true, ...opts });
  };
  const edit: Update = (fn) => {
    const next = structuredClone(agent.state as Workspace);
    fn(next);
    publish(next, { userMutated: true });
  };
  const editAndForcePersist = (fn: (s: Workspace) => void) => {
    const next = structuredClone(agent.state as Workspace);
    fn(next);
    publish(next, { userMutated: true, forceEmpty: true });
  };
  const clearDirty = () => {
    dirtyRef.current.clear();
    setFormDraft({});
  };

  function editStreaming(fn: (task: Mini) => void) {
    setStreaming((prev) => {
      if (!prev) return prev;
      const before = prev.task as Mini & { density?: "compact" | "comfortable" };
      const next = structuredClone(before);
      fn(next);
      const t = dirtyRef.current;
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
      return { ...prev, task: next };
    });
  }
  const markDraftField = (fieldId: string, value: string) => {
    dirtyRef.current.markDraftField(fieldId, value);
    setFormDraft((prev) => ({ ...prev, [fieldId]: value }));
  };
  const clearFormDraft = () => setFormDraft({});
  const markSelected = (rowId: string | undefined) =>
    dirtyRef.current.markSelected(rowId);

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
  function valid(text: string, provider: Mode) {
    if (!text.trim() || text.length > 280) return false;
    if (
      latest.current.length &&
      provider === "demo" &&
      /^(?:confirm|确定|同意|应用|确认|就这样)/i.test(text.trim())
    ) {
      warn(local("Review the proposal before confirming.", "请先核对待确认的提案。"));
      return false;
    }
    return true;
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
    if (review || !valid(text, mode)) return;
    const items = latest.current;
    if (
      !source &&
      early.active &&
      items[0]?.id === early.active.id &&
      early.active.text.trim() === text.trim()
    ) {
      warn(local("This request is already running.", "该请求正在处理中。"));
      return;
    }
    if (items.length >= 24) {
      warn(local("Queue full. Remove a request first.", "队列已满，请先移除一项。"));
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
    warn("");
    setLastFailed(null);
    if (running && items[0]?.id === running.id && once === "interrupt") {
      cancel();
      change([job, ...items.slice(1)]);
    } else change([...items, job]);
  }
  function retryBuildingTask(taskId: string) {
    if (review) return;
    const live = agent.state as Workspace;
    const target = live.tasks.find((t) => t.id === taskId && t.building);
    if (!target?.building) return;
    const promptText = target.building.prompt.trim();
    if (!promptText || !valid(promptText, mode)) return;
    const items = latest.current;
    if (items.some((j) => j.shellTaskId === taskId)) return;
    if (items.length >= 24) {
      warn(local("Queue full. Remove a request first.", "队列已满，请先移除一项。"));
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
    warn("");
    change([...items, job]);
  }
  function cancel() {
    early.end();
    setStreaming(null);
    setStreamProgress("");
    clearDirty();
    const a = current.current;
    current.current = null;
    a?.abortRun();
    if (a?.flight) finishUi(a.flight.id, "error");
  }
  useEffect(() => {
    const leave = () => {
      cancel();
      pause(true);
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);
  function stop() {
    const items = latest.current;
    if (!running || items[0]?.id !== running.id) return;
    cancel();
    if (running.shellTaskId) {
      const stoppedShellId = running.shellTaskId;
      const stopMsg = local("Generation stopped", "已停止生成");
      edit((s) => {
        const cur = s.tasks.find((t) => t.id === stoppedShellId);
        if (cur?.building) {
          cur.building = { ...cur.building, status: "error", error: stopMsg };
        }
      });
      change(items.slice(1));
      pause(items.length > 1);
      warn(local("Stopped", "已停止"));
      return;
    }
    let restored = false;
    edit((s) => {
      restored = restoreDraft(s, running);
    });
    change(restored || items[0].coordination ? items.slice(1) : items);
    pause(items.length > (restored ? 1 : 0));
    warn(local("Stopped", "已停止"));
  }
  function remove(id: string) {
    if (running?.id === id || review?.job.id === id || revision?.id === id) return;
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

    const activeJob = latest.current[0];
    const runningTargeted = Boolean(
      activeJob &&
        running?.id === activeJob.id &&
        (idSet.has(activeJob.source) ||
          idSet.has(activeJob.id) ||
          (activeJob.shellTaskId ? idSet.has(activeJob.shellTaskId) : false)),
    );
    const streamingTargeted = Boolean(streaming && idSet.has(streaming.task.id));
    if (runningTargeted || streamingTargeted) {
      cancel();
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
    cancel();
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
    warn("");
  }
  function beginRevision(job: Job) {
    if (revision || review || job.id === running?.id || !latest.current.includes(job))
      return;
    revise({ id: job.id, text: job.text });
  }
  function saveRevision() {
    if (!revision || review) return;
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
      );
      return;
    }
    const items = latest.current;
    const job = items.find((j) => j.id === revision.id);
    if (!job || !valid(revision.text, job.mode)) return;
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
    warn("");
    pause(false);
  }
  function settle(
    job: Job,
    message?: string,
    opts?: { removeShellOnCancel?: boolean },
  ) {
    const usedAtts = jobAttachmentsRef.current.get(job.id);
    if (usedAtts) {
      revokeAttachmentUrls(usedAtts);
      jobAttachmentsRef.current.delete(job.id);
    }
    early.end();
    setStreaming(null);
    setStreamProgress("");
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
      clearDirty();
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
        warn(message);
        const rest = latest.current.filter((j) => j.id !== job.id);
        change(rest);
        pause(false);
        return;
      }
      warn(message);
      setLastFailed({ text: job.text, source: job.source });
      edit((s) => {
        restored = restoreDraft(s, job);
      });
    } else {
      setLastFailed(null);
    }
    const rest = latest.current.filter(
      (j) => j.id !== job.id || (!restored && !j.coordination),
    );
    change(rest);
    pause(!!message && !!rest.length);
  }
  async function commit(p: Pending) {
    if (
      p.result.tasks.some((t) => t.kind === "decision" && t.id === p.job.id) &&
      !workspaceCurrent()
    )
      throw stale();
    const id = p.job.id;
    const path: UiPath = current.current?.path ?? "model";
    const pendingCache = current.current?.pendingCache;
    const evolutionMeta = current.current?.evolutionMeta;
    const live = agent.state as Workspace;
    // Never resurrect a PApp that was deleted while its run was in flight
    if (p.job.source && !live.tasks.some((t) => t.id === p.job.source)) {
      setStreaming(null);
      setStreamProgress("");
      finishUi(id, "error");
      return;
    }
    if (p.job.shellTaskId && !live.tasks.some((t) => t.id === p.job.shellTaskId)) {
      setStreaming(null);
      setStreamProgress("");
      finishUi(id, "error");
      return;
    }
    const draft = early.find(p.job);
    if ((draft || current.current?.modelPatch) && !workspaceCurrent()) throw stale();
    const patch = current.current?.modelPatch;
    const next = patch
      ? (await import("./rebase")).rebase(live, p.base, p.job, patch)
      : commitRun(live, p.base, p.result, p.job, evolutionMeta);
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
    if (target?.kind === "mini") {
      Object.assign(target, dirtyRef.current.mergeInto(target));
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
    markUi(id, "render");
    setStreaming(null);
    setStreamProgress("");
    const persisted = publish(next);
    if (persisted && applied) early.drop(id);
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
        const found = (agent.state as Workspace).tasks.find(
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
    if (!running) return;
    const job = running;
    beginUi(job.id);
    markUi(job.id, "route");
    dirtyRef.current = new DirtyStateTracker();
    setFormDraft({});
    setStreaming(null);
    setStreamProgress("");
    let base: Workspace;
    if (job.mode !== mode) {
      settle(
        job,
        local(
          "Provider changed. Check the draft before sending.",
          "模型设置已变更，请核对草稿后再发送。",
        ),
      );
      return;
    }
    try {
      base = forRun(agent.state as Workspace, job);
    } catch (e) {
      settle(job, (e as Error).message);
      return;
    }
    const client = new LocalAgent(structuredClone(base));
    current.current = client;
    client.streamMode = streamMode;
    client.dirtyTracker = dirtyRef.current;
    client.attachments = jobAttachmentsRef.current.get(job.id);
    client.liveSurface = liveSurfaceRef.current;
    client.onStreamPreview = (preview) => {
      if (current.current === client)
        setStreaming(preview ? { jobId: job.id, ...preview } : null);
    };
    client.onStreamProgress = (label, stage) => {
      if (current.current !== client) return;
      setStreamProgress(label ?? "");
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
    let startedDirectory: string | undefined;
    client.onWaiting = () => {
      startedDirectory = JSON.stringify(readDirectory());
      if (
        current.current === client &&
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
          current.current !== client ||
          latest.current[0]?.id !== job.id
        )
          throw stale();
        change([{ ...job, coordination }, ...latest.current.slice(1)], true);
      },
    };
    retry.current = undefined;
    client.setMessages([{ role: "user", id: uid(), content: job.text.trim() }]);
    async function run() {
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
        if (current.current !== client) return;
        if (
          startedDirectory &&
          JSON.stringify(readDirectory()) !== startedDirectory &&
          !latest.current[0]?.coordination
        )
          throw stale();
        markUi(job.id, "apply");
        const outcome: Outcome = response.result ?? {};
        if (outcome.paused) {
          finishUi(job.id, "error");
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
        await commit({ base, job, review: "", result: client.state as Workspace });
        settle(job);
      } catch (e) {
        if (current.current === client)
          settle(job, e instanceof Error ? e.message : tr("指令未执行，请重试。"));
      }
    }
    void run();
    return () => {
      if (current.current === client) {
        current.current = null;
        client.abortRun();
      }
    };
  }, [running?.id]);

  return {
    early,
    progressiveId,
    streaming,
    streamProgress,
    buildingStages,
    retryBuildingTask,
    retryLastFailed: lastFailed
      ? () => {
          const target = lastFailed;
          setLastFailed(null);
          warn("");
          submit(target.text, target.source);
        }
      : undefined,
    editStreaming,
    formDraft,
    markDraftField,
    clearFormDraft,
    markSelected,
    reportSurfaceState,
    retryDraft: (d: Preparation) => {
      if (!latest.current.length && mode === d.mode)
        submit(d.text, "", "queue", (agent.state as Workspace).goal !== d.text, d);
    },
    jobs,
    running,
    held,
    paused,
    policy,
    select,
    error,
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
