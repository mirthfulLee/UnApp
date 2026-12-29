import { notifyAuthRequired } from "./authClient.ts";
import { apiFetch } from "./desktopLinkClient.ts";
import { lang, local } from "./i18n.ts";
import type {
  ComputerUseRecentAction,
  ComputerUseRect,
  ComputerUseTargetElement,
} from "./liveActivity.ts";

export type ComputerUseScopeModeDto = "allowlist" | "all_standard";
export type ComputerUseApprovalModeDto = "terminal_only" | "every_action";

export interface ComputerUseConfigDto {
  enabled: boolean;
  scopeMode: ComputerUseScopeModeDto;
  allowedApps: string[];
  approvalMode: ComputerUseApprovalModeDto;
}

export interface ComputerUsePermissionsDto {
  platform: "darwin" | "win32" | "linux";
  supported: boolean;
  accessibility: "granted" | "denied" | "not_applicable";
  screenRecording: "granted" | "denied" | "not_applicable";
  notes?: string;
}

export type ComputerUseSessionStatusDto =
  | "active"
  | "paused"
  | "takeover"
  | "waiting_approval"
  | "completed"
  | "stopped";

export type ActionVerificationDto =
  | "verified"
  | "unverified_noop"
  | "unverified_mismatch"
  | "unverified_synthetic";

export interface ComputerUseSessionDto {
  sessionId: string;
  runId?: string;
  taskId: string;
  appName: string;
  windowId?: string;
  windowTitle?: string;
  windowBounds?: ComputerUseRect;
  status: ComputerUseSessionStatusDto;
  lastAction?: string;
  verification?: ActionVerificationDto;
  frameId?: string;
  frameUrl?: string;
  frameWidth?: number;
  frameHeight?: number;
  targetElement?: ComputerUseTargetElement;
  recentActions?: ComputerUseRecentAction[];
  pendingProposalId?: string;
  gateDetected?: "captcha" | "password" | null;
  note?: string;
  updatedAt: string;
  createdAt: string;
  elementCount?: number;
}

function defaultHeaders(json = false): Record<string, string> {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    "X-Personal-Agent": "1",
    "X-UnApp-Language": lang,
  };
}

export async function fetchComputerUsePermissions(): Promise<{
  permissions: ComputerUsePermissionsDto;
  config: ComputerUseConfigDto;
}> {
  const res = await apiFetch("/api/computer-use/permissions", {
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
    permissions?: ComputerUsePermissionsDto;
    config?: ComputerUseConfigDto;
    detail?: string;
  };
  if (!res.ok || !data.permissions || !data.config) {
    throw new Error(
      data.detail ||
        local(
          "Unable to check Computer Use permissions.",
          "无法检查电脑操控系统权限状态。",
        ),
    );
  }
  return { permissions: data.permissions, config: data.config };
}

export async function openComputerUsePermissionSettings(
  target: "accessibility" | "screenRecording",
): Promise<{ opened: boolean; note?: string }> {
  const res = await apiFetch("/api/computer-use/permissions/open", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(true),
    body: JSON.stringify({ target }),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    opened?: boolean;
    note?: string;
    detail?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail ||
        local("Could not open OS settings.", "无法打开系统权限设置。"),
    );
  }
  return { opened: Boolean(data.opened), note: data.note };
}

export async function fetchComputerUseWindows(
  app?: string,
): Promise<Array<Record<string, unknown>>> {
  const qs = app ? `?app=${encodeURIComponent(app)}` : "";
  const res = await apiFetch(`/api/computer-use/windows${qs}`, {
    method: "GET",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(false),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => ({}))) as {
    windows?: Array<Record<string, unknown>>;
    detail?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail ||
        local("Failed to list desktop windows.", "无法获取桌面窗口列表。"),
    );
  }
  return Array.isArray(data.windows) ? data.windows : [];
}

export async function inspectComputerUseWindow(
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await apiFetch("/api/computer-use/inspect", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(true),
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(12_000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(
      String(
        data.detail ||
          local("Failed to inspect desktop window.", "无法读取桌面窗口结构。"),
      ),
    );
  }
  return data;
}

export async function captureComputerUseWindow(
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await apiFetch("/api/computer-use/capture", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(true),
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(12_000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(
      String(
        data.detail ||
          local("Failed to capture desktop window.", "无法捕获目标窗口画面。"),
      ),
    );
  }
  return data;
}

export async function fetchComputerUseSessions(opts?: {
  taskId?: string;
  activeOnly?: boolean;
}): Promise<ComputerUseSessionDto[]> {
  const params = new URLSearchParams();
  if (opts?.taskId) params.set("taskId", opts.taskId);
  if (opts?.activeOnly) params.set("activeOnly", "1");
  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await apiFetch(`/api/computer-use/sessions${qs}`, {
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
    sessions?: ComputerUseSessionDto[];
    detail?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail ||
        local("Failed to fetch Computer Use sessions.", "无法读取电脑操控会话。"),
    );
  }
  return Array.isArray(data.sessions) ? data.sessions : [];
}

export async function controlComputerUseSession(
  sessionId: string,
  action: "pause" | "takeover" | "resume" | "emergency_stop",
  opts?: { focusWindow?: boolean },
): Promise<{
  session: ComputerUseSessionDto;
  frame?: { frameId: string; url: string };
}> {
  const res = await apiFetch(
    `/api/computer-use/sessions/${encodeURIComponent(sessionId)}/control`,
    {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: defaultHeaders(true),
      body: JSON.stringify({
        action,
        ...(opts?.focusWindow !== undefined
          ? { focusWindow: opts.focusWindow }
          : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    session?: ComputerUseSessionDto;
    frame?: { frameId: string; url: string };
    detail?: string;
  };
  if (!res.ok || !data.session) {
    throw new Error(
      data.detail ||
        local(
          "Failed to update Computer Use session.",
          "更新电脑操控会话状态失败。",
        ),
    );
  }
  return { session: data.session, ...(data.frame ? { frame: data.frame } : {}) };
}

export async function triggerGlobalComputerUseEmergencyStop(): Promise<{
  stoppedCount: number;
  sessions: ComputerUseSessionDto[];
}> {
  const res = await apiFetch("/api/computer-use/emergency-stop", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(true),
    body: JSON.stringify({ reason: "user_emergency_stop" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    stoppedCount?: number;
    sessions?: ComputerUseSessionDto[];
    detail?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail ||
        local("Emergency stop request failed.", "急停电脑操控请求失败。"),
    );
  }
  return {
    stoppedCount: Number(data.stoppedCount ?? 0),
    sessions: Array.isArray(data.sessions) ? data.sessions : [],
  };
}
