import { notifyAuthRequired } from "./authClient.ts";
import { apiFetch } from "./desktopLinkClient.ts";
import { lang, local } from "./i18n.ts";
import type { ActivityStep, ComputerUseLiveSnapshot } from "./liveActivity.ts";

export type TaskRunStatusDto =
  | "running"
  | "waiting_approval"
  | "paused"
  | "completed"
  | "cancelled"
  | "failed";

export type TaskStepStatusDto =
  | "pending"
  | "running"
  | "waiting_approval"
  | "done"
  | "skipped"
  | "error";

export interface TaskRunStepDto {
  id: string;
  label: string;
  status: TaskStepStatusDto;
  detail?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
}

export interface ApprovalFieldDto {
  key: string;
  label: string;
  value: string;
  editable?: boolean;
  multiline?: boolean;
}

export interface PendingApprovalProposalDto {
  proposalId: string;
  runId: string;
  taskId: string;
  toolName: string;
  actionKind: string;
  family: string;
  title: string;
  summary: string;
  riskLevel: "normal" | "high";
  fields: ApprovalFieldDto[];
  createdAt: string;
  expiresAt: string;
  status: "pending" | "approved" | "rejected" | "expired" | "failed";
  stepId?: string;
  previewFrameUrl?: string;
  targetElementLabel?: string;
  sessionId?: string;
  decisionSummary?: string;
  result?: Record<string, unknown>;
  error?: string;
}

export interface TaskRunSnapshotDto {
  runId: string;
  taskId: string;
  title: string;
  status: TaskRunStatusDto;
  steps: TaskRunStepDto[];
  activitySteps?: ActivityStep[];
  computerUseSnapshot?: ComputerUseLiveSnapshot;
  pendingProposals: PendingApprovalProposalDto[];
  resolvedProposals: PendingApprovalProposalDto[];
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  summary?: string;
  error?: string;
}

export interface ApprovalReceipt {
  status: "approved" | "rejected" | "failed";
  decidedAt: string;
  summary?: string;
  actionKind?: string;
  title?: string;
  fields?: Array<{ key: string; label: string; value: string }>;
  result?: Record<string, unknown>;
}

function defaultHeaders(json = false): Record<string, string> {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    "X-Personal-Agent": "1",
    "X-UnApp-Language": lang,
  };
}

export async function fetchTaskRuns(taskId?: string): Promise<{
  runs: TaskRunSnapshotDto[];
  pendingApprovalsByTask: Record<string, PendingApprovalProposalDto[]>;
}> {
  const qs = taskId ? `?taskId=${encodeURIComponent(taskId)}` : "";
  const res = await apiFetch(`/api/tasks/runs${qs}`, {
    method: "GET",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(false),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    runs?: TaskRunSnapshotDto[];
    pendingApprovalsByTask?: Record<string, PendingApprovalProposalDto[]>;
    detail?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail || local("Failed to load task runs.", "无法读取任务执行状态。"),
    );
  }
  return {
    runs: Array.isArray(data.runs) ? data.runs : [],
    pendingApprovalsByTask: data.pendingApprovalsByTask ?? {},
  };
}

export async function controlTaskRun(
  runId: string,
  action: "pause" | "resume" | "cancel",
): Promise<TaskRunSnapshotDto> {
  const res = await apiFetch(
    `/api/tasks/runs/${encodeURIComponent(runId)}/control`,
    {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: defaultHeaders(true),
      body: JSON.stringify({ action }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    run?: TaskRunSnapshotDto;
    detail?: string;
  };
  if (!res.ok || !data.run) {
    throw new Error(
      data.detail || local("Failed to update task run.", "无法更新任务状态。"),
    );
  }
  return data.run;
}

export async function decideTaskApproval(
  proposalId: string,
  decision: "approve" | "reject",
  editedFields?: Record<string, string>,
): Promise<{
  proposal: PendingApprovalProposalDto;
  run: TaskRunSnapshotDto;
  result?: Record<string, unknown>;
}> {
  const res = await apiFetch(
    `/api/tasks/approvals/${encodeURIComponent(proposalId)}/decide`,
    {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: defaultHeaders(true),
      body: JSON.stringify({
        decision,
        ...(editedFields ? { editedFields } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    proposal?: PendingApprovalProposalDto;
    run?: TaskRunSnapshotDto;
    result?: Record<string, unknown>;
    detail?: string;
    error?: string;
  };
  if (!res.ok || !data.proposal || !data.run) {
    throw new Error(
      data.detail ||
        local("Failed to process approval.", "处理确认操作失败。"),
    );
  }
  return {
    proposal: data.proposal,
    run: data.run,
    ...(data.result ? { result: data.result } : {}),
  };
}

export async function submitTaskMutation(input: {
  taskId: string;
  runId?: string;
  toolName: string;
  args: Record<string, unknown>;
  title?: string;
  summary?: string;
}): Promise<
  | {
      status: "executed";
      tier: 0 | 1;
      result: Record<string, unknown>;
      run: TaskRunSnapshotDto;
    }
  | {
      status: "requires_approval";
      tier: 2;
      proposal: PendingApprovalProposalDto;
      run: TaskRunSnapshotDto;
    }
> {
  const res = await apiFetch("/api/tasks/mutations", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(true),
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    status?: "executed" | "requires_approval";
    tier?: number;
    result?: Record<string, unknown>;
    proposal?: PendingApprovalProposalDto;
    run?: TaskRunSnapshotDto;
    detail?: string;
  };
  if (!res.ok || !data.status || !data.run) {
    throw new Error(
      data.detail ||
        local("Action blocked or failed.", "操作被拦截或执行失败。"),
    );
  }
  if (data.status === "executed") {
    return {
      status: "executed",
      tier: data.tier === 0 ? 0 : 1,
      result: data.result ?? {},
      run: data.run,
    };
  }
  if (!data.proposal) {
    throw new Error(
      local("Missing confirmation proposal.", "缺少待确认提案。"),
    );
  }
  return {
    status: "requires_approval",
    tier: 2,
    proposal: data.proposal,
    run: data.run,
  };
}
