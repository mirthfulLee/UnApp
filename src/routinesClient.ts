import { notifyAuthRequired } from "./authClient.ts";
import { apiFetch, isCrossOriginDesktopActive } from "./desktopLinkClient.ts";
import { lang, local } from "./i18n.ts";
import type { Task } from "./model.ts";
import type {
  RoutineConfigInput,
  RoutineOutcome,
  RoutineSseEvent,
  TaskRoutine,
} from "./routines.ts";
import { storageController } from "./storage/index.ts";
import { SseLineParser } from "./ui/stream.ts";

export type RoutinePartitionQuery = {
  scope?: string;
  paId?: string;
};

function resolvePartitionQuery(override?: RoutinePartitionQuery): string {
  const snap = storageController.snapshot;
  const scope = override?.scope ?? snap.scopeId;
  const paId = override?.paId ?? snap.paId;
  const params = new URLSearchParams();
  if (scope) params.set("scope", scope);
  if (paId) params.set("paId", paId);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function defaultHeaders(json = false): Record<string, string> {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    "X-Personal-Agent": "1",
    "X-UnApp-Language": lang,
  };
}

export type RoutineListItemDto = {
  taskId: string;
  taskTitle: string;
  pinned: boolean;
  routine: TaskRoutine;
};

export type RoutineRunResponseDto = {
  ok: true;
  taskId: string;
  outcome: RoutineOutcome;
  task: Task;
  routine: TaskRoutine;
  digest?: string;
  shouldNotify: boolean;
};

export async function listTaskRoutines(
  partition?: RoutinePartitionQuery,
): Promise<RoutineListItemDto[]> {
  const res = await apiFetch(`/api/routines${resolvePartitionQuery(partition)}`, {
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
    routines?: RoutineListItemDto[];
    detail?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail || local("Failed to load routines.", "无法读取自动更新设置。"),
    );
  }
  return Array.isArray(data.routines) ? data.routines : [];
}

export async function configureTaskRoutine(
  taskId: string,
  input: RoutineConfigInput | null,
  partition?: RoutinePartitionQuery,
): Promise<{ taskId: string; routine: TaskRoutine | null }> {
  const qs = resolvePartitionQuery(partition);
  const url = `/api/routines/${encodeURIComponent(taskId)}${qs}`;
  const res = await apiFetch(url, {
    method: "PUT",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(true),
    body: JSON.stringify(input === null ? { routine: null } : input),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    taskId?: string;
    routine?: TaskRoutine | null;
    detail?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail ||
        local("Failed to save auto-update schedule.", "保存自动更新设置失败。"),
    );
  }
  await storageController.reloadServerWorkspace().catch(() => null);
  return {
    taskId: data.taskId ?? taskId,
    routine: data.routine ?? null,
  };
}

export async function runTaskRoutineNow(
  taskId: string,
  opts?: { force?: boolean; partition?: RoutinePartitionQuery },
): Promise<RoutineRunResponseDto> {
  const qs = resolvePartitionQuery(opts?.partition);
  const url = `/api/routines/${encodeURIComponent(taskId)}/run${qs}`;
  const res = await apiFetch(url, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(true),
    body: JSON.stringify(opts?.force ? { force: true } : {}),
    signal: AbortSignal.timeout(90_000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as Partial<RoutineRunResponseDto> & {
    detail?: string;
    error?: string;
  };
  if (!res.ok || !data.outcome || !data.routine || !data.task) {
    throw new Error(
      data.detail ||
        local("Failed to run auto-update check.", "立即检查更新失败。"),
    );
  }
  await storageController.reloadServerWorkspace().catch(() => null);
  return data as RoutineRunResponseDto;
}

export async function ackTaskRoutineUpdate(
  taskId: string,
  partition?: RoutinePartitionQuery,
): Promise<{ taskId: string; routine: TaskRoutine | null }> {
  const qs = resolvePartitionQuery(partition);
  const url = `/api/routines/${encodeURIComponent(taskId)}/ack${qs}`;
  const res = await apiFetch(url, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(true),
    body: "{}",
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    taskId?: string;
    routine?: TaskRoutine | null;
  };
  await storageController.reloadServerWorkspace().catch(() => null);
  return {
    taskId: data.taskId ?? taskId,
    routine: data.routine ?? null,
  };
}

/**
 * Subscribes to `/api/routines/events` SSE stream.
 * - On same-origin desktop: uses native `EventSource` (zero `networkidle` blocking, built-in reconnect).
 * - On cross-origin Mobile Companion: uses `apiFetch` streaming with `Authorization: Bearer` + backoff reconnect.
 * Disposes cleanly with zero leaked listeners.
 */
export function subscribeRoutineEvents(
  onEvent: (event: RoutineSseEvent) => void,
  opts?: {
    onReady?: () => void;
    onError?: (err: unknown) => void;
  },
): () => void {
  let disposed = false;

  const dispatchData = (raw: string) => {
    if (disposed) return;
    try {
      const parsed = JSON.parse(raw) as Partial<RoutineSseEvent>;
      if (
        parsed &&
        parsed.type === "routine_event" &&
        typeof parsed.taskId === "string" &&
        parsed.routine
      ) {
        onEvent(parsed as RoutineSseEvent);
      }
    } catch {
      /* ignore malformed event */
    }
  };

  if (typeof EventSource !== "undefined" && !isCrossOriginDesktopActive()) {
    const es = new EventSource("/api/routines/events", {
      withCredentials: true,
    });
    const onReadyListener = () => {
      if (!disposed) opts?.onReady?.();
    };
    const onRoutineListener = (ev: MessageEvent) => {
      if (typeof ev.data === "string") dispatchData(ev.data);
    };
    const onErrListener = (err: Event) => {
      if (!disposed) opts?.onError?.(err);
    };
    es.addEventListener("ready", onReadyListener);
    es.addEventListener("routine_event", onRoutineListener);
    es.addEventListener("error", onErrListener);
    return () => {
      disposed = true;
      es.removeEventListener("ready", onReadyListener);
      es.removeEventListener("routine_event", onRoutineListener);
      es.removeEventListener("error", onErrListener);
      es.close();
    };
  }

  let activeController: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const scheduleReconnect = () => {
    if (disposed) return;
    attempt += 1;
    const delayMs = Math.min(15_000, 1500 * Math.pow(1.6, Math.min(attempt, 6)));
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delayMs);
  };

  const connect = async () => {
    if (disposed) return;
    const controller = new AbortController();
    activeController = controller;
    try {
      const res = await apiFetch("/api/routines/events", {
        method: "GET",
        credentials: "same-origin",
        redirect: "error",
        headers: {
          Accept: "text/event-stream",
          "X-Personal-Agent": "1",
          "X-UnApp-Language": lang,
        },
        signal: controller.signal,
      });
      if (disposed) return;
      if (res.status === 401 || res.status === 403 || !res.ok || !res.body) {
        if (res.status === 401) notifyAuthRequired();
        if (res.status !== 401 && res.status !== 403 && res.status !== 404) {
          scheduleReconnect();
        }
        return;
      }
      attempt = 0;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = new SseLineParser();
      while (!disposed) {
        const { value, done } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        for (const msg of parser.push(text)) {
          if (msg.event === "ready") {
            opts?.onReady?.();
            continue;
          }
          if (msg.event === "routine_event" || msg.event === "message") {
            dispatchData(msg.data);
          }
        }
      }
      if (!disposed) {
        scheduleReconnect();
      }
    } catch (err) {
      if (disposed || controller.signal.aborted) return;
      opts?.onError?.(err);
      scheduleReconnect();
    }
  };

  void connect();

  return () => {
    disposed = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  };
}
