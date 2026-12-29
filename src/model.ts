import { addDays, format, isValid, parseISO } from "date-fns";
import { tr } from "./i18n.ts";
import { blank } from "./personal.ts";
import type {
  BackendContextUsage,
  BackendSessionRef,
  ReasoningEffort,
} from "./protocol.ts";
import type { TaskExecutionTrace } from "./liveActivity.ts";
import type { TaskRoutine } from "./routines.ts";

export type Slot = { date: string; start: string; end: string };
export type Appointment = Slot & { id: string; title: string };
type Base = {
  id: string;
  title: string;
  input: string;
  note: string;
  agentId?: string;
  modelId?: string;
  effort?: ReasoningEffort;
  localDir?: string;
};
export type Plan = Base & {
  kind: "plan";
  date: string;
  status: "draft" | "confirmed" | "cancelled";
  request: Slot;
  choice: Slot;
};
export type Todo = { id: string; label: string; done: boolean; important: boolean };
export type List = Base & {
  kind: "list";
  items: Todo[];
  entry: string;
  filter: "全部" | "未完成" | "已完成" | "重要";
  edit?: { id: string; value: string };
};
export type PinRefreshInterval = "off" | "1m" | "5m" | "15m";
export type PinRefreshMeta = {
  interval: PinRefreshInterval;
  baselineFingerprint?: string;
  baselineRowHashes?: Record<string, string>;
  lastRefreshedAt?: string;
};
export type TaskForkOrigin = {
  taskId: string;
  title: string;
  label?: string;
  checkpointId?: string;
  at?: number;
};

export type SnapshotSource = "user" | "pa";

export type TaskPaAutoSnapshotMeta = {
  checkpointId: string;
  title: string;
  createdAt: number;
  note?: string;
};

export type PAppBuildingStageEntry = {
  stage: string;
  label: string;
  at: number;
};

export type PAppBuildingState = {
  status: "building" | "error";
  prompt: string;
  startedAt: number;
  error?: string;
  stages?: PAppBuildingStageEntry[];
};

export type TaskCheckpoint = {
  id: string;
  createdAt: number;
  turnCount: number;
  summary: string;
  snapshotName?: string;
  snapshotAt?: number;
  snapshotSource?: SnapshotSource;
  snapshotNote?: string;
  uiChoices?: Record<string, unknown>;
  snapshot: Record<string, unknown>;
};

export type CanvasTask = Base & {
  kind: "canvas";
  mode: "openui" | "markdown";
  openuiProgram?: string;
  openuiState?: Record<string, unknown>;
  markdown?: string;
  source?: string;
  executionTrace?: TaskExecutionTrace;
  routine?: TaskRoutine;
  contextUsage?: BackendContextUsage;
};

export type Task = (
  | CanvasTask
  | import("./collaboration.ts").Decision
  | Plan
  | List
  | import("./services.ts").Flow
  | import("./studio.ts").Mini
  | import("./discover.ts").Discover
) & {
  position?: number;
  archived?: number;
  alias?: string;
  agentId?: string;
  modelId?: string;
  effort?: ReasoningEffort;
  localDir?: string;
  backendSession?: BackendSessionRef;
  contextUsage?: BackendContextUsage;
  pin?: {
    kind: "app" | "task" | "view";
    read?: string;
    refresh?: PinRefreshMeta;
    pinnedAt?: number;
  };
  turns?: import("./transcript.ts").Turn[];
  intentKey?: string;
  intentSignature?: string;
  datasets?: import("./ui/datasets.ts").DatasetMap;
  bindings?: import("./ui/datasets.ts").DataBinding[];
  checkpoints?: TaskCheckpoint[];
  forkedFrom?: TaskForkOrigin;
  lastPaAutoSnapshot?: TaskPaAutoSnapshotMeta;
  building?: PAppBuildingState;
  routeHistory?: import("./pappRouter.ts").PAppRouteHistory;
  paQuestions?: import("./protocol.ts").PAQuestion[];
  paNote?: string;
  routine?: TaskRoutine;
};
export const UNAPP_WORKSPACE_SCHEMA_VERSION = 3;

export type Workspace = {
  schemaVersion?: number;
  personal: import("./scenes.ts").Personal;
  tasks: Task[];
  active: string;
  events: Appointment[];
  goal: string;
  question: string;
  draftAgentId?: string;
  draftModelId?: string;
  draftEffort?: ReasoningEffort;
  draftLocalDir?: string;
};

export function isCurrentSchemaWorkspace(raw: unknown): raw is Workspace {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const ws = raw as Partial<Workspace>;
  if (ws.schemaVersion !== UNAPP_WORKSPACE_SCHEMA_VERSION) return false;
  if (!Array.isArray(ws.tasks) || !Array.isArray(ws.events)) return false;
  if (ws.active !== "" && !ws.tasks.some((t) => t && t.id === ws.active)) return false;
  return true;
}

export type WindowModelSelection = {
  agentId?: string;
  modelId?: string;
  effort?: ReasoningEffort;
  localDir?: string;
};

/**
 * Sets the selected Agent on a specific task window (or draft blank window when
 * `taskId` is empty). Whenever the Agent actually changes, resets the window's
 * `modelId` and `effort` back to the new Agent's defaults so incompatible model
 * IDs are never carried across Agents.
 */
export function setWindowAgent(
  s: Workspace,
  taskId: string | undefined,
  nextAgentId: string | undefined,
): void {
  const normalized = nextAgentId?.trim() || undefined;
  if (taskId) {
    const task = s.tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (task.agentId === normalized) return;
    if (normalized) task.agentId = normalized;
    else delete task.agentId;
    delete task.modelId;
    delete task.effort;
    delete task.backendSession;
    delete task.contextUsage;
    return;
  }
  if (s.draftAgentId === normalized) return;
  if (normalized) s.draftAgentId = normalized;
  else delete s.draftAgentId;
  delete s.draftModelId;
  delete s.draftEffort;
}

/**
 * Updates `modelId` and/or `effort` for a specific task window (or draft blank
 * window when `taskId` is empty). Passing `null` or `""` / `"default"` clears
 * the override back to backend default.
 */
export function setWindowModelSelection(
  s: Workspace,
  taskId: string | undefined,
  patch: {
    modelId?: string | null;
    effort?: ReasoningEffort | null;
  },
): void {
  const applyModel = (target: { modelId?: string }) => {
    if (!("modelId" in patch)) return;
    const raw = patch.modelId?.trim();
    if (!raw || raw.toLowerCase() === "default") delete target.modelId;
    else target.modelId = raw;
  };
  const applyEffort = (target: { effort?: ReasoningEffort }) => {
    if (!("effort" in patch)) return;
    if (!patch.effort) delete target.effort;
    else target.effort = patch.effort;
  };

  if (taskId) {
    const task = s.tasks.find((t) => t.id === taskId);
    if (!task) return;
    applyModel(task);
    applyEffort(task);
    return;
  }
  if ("modelId" in patch) {
    const raw = patch.modelId?.trim();
    if (!raw || raw.toLowerCase() === "default") delete s.draftModelId;
    else s.draftModelId = raw;
  }
  if ("effort" in patch) {
    if (!patch.effort) delete s.draftEffort;
    else s.draftEffort = patch.effort;
  }
}

/**
 * Updates the authorized read-only `localDir` associated with a specific task
 * window (or blank draft window when `taskId` is empty). Passing `null` or `""`
 * detaches the folder from that window.
 */
export function setWindowLocalDir(
  s: Workspace,
  taskId: string | undefined,
  nextLocalDir: string | null | undefined,
): void {
  const normalized = nextLocalDir?.trim() || undefined;
  if (taskId) {
    const task = s.tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (task.localDir === normalized) return;
    if (normalized) task.localDir = normalized;
    else delete task.localDir;
    delete task.backendSession;
    delete task.contextUsage;
    return;
  }
  if (normalized) s.draftLocalDir = normalized;
  else delete s.draftLocalDir;
}

export const uid = () => crypto.randomUUID();
export const iso = (d = new Date()) => format(d, "yyyy-MM-dd");
export const shift = (day: string, n: number) => iso(addDays(parseISO(day), n));
export const relative = (day: string) =>
  !day
    ? tr("请选择日期")
    : day === iso()
      ? tr("今天")
      : day === shift(iso(), 1)
        ? tr("明天")
        : format(parseISO(day), tr("M月d日"));
export const mins = (time: string) =>
  time ? 60 * Number(time.slice(0, 2)) + Number(time.slice(3)) : NaN;
export const clock = (n: number) =>
  n >= 0 && n < 1440
    ? `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`
    : "";
export const range = (s: Slot) => s.start + " – " + s.end;
export const slot = (date: string, start: string, length = 60): Slot => ({
  date,
  start,
  end: clock(mins(start) + length),
});
export const same = (a: Slot, b: Slot) =>
  a.date === b.date && a.start === b.start && a.end === b.end;
export const duration = (s: Slot) => mins(s.end) - mins(s.start);
export const active = (s: Workspace) => s.tasks.find((t) => t.id === s.active)!;
export const original = (s: Workspace, p: Plan) => s.events.find((e) => e.id === p.id);
export const valid = (s: Slot) =>
  /^\d{4}-\d\d-\d\d$/.test(s.date) &&
  isValid(parseISO(s.date)) &&
  /^([01]\d|2[0-3]):[0-5]\d$/.test(s.start) &&
  /^([01]\d|2[0-3]):[0-5]\d$/.test(s.end) &&
  duration(s) > 0 &&
  mins(s.end) < 1440 &&
  mins(s.start) >= 0;

export const overlap = (s: Workspace, id: string, d: Slot) =>
  s.events.find(
    (e) => e.id !== id && e.date === d.date && e.start < d.end && e.end > d.start,
  );

export function issue(s: Workspace, p: Plan) {
  if (!valid(p.choice)) return tr("请选择有效日期，结束时间须晚于开始时间。");
  const clash = overlap(s, p.id, p.choice);
  if (clash) return tr("与「") + clash.title + tr("」") + " " + range(clash);
  const prev = original(s, p);
  if (prev && same(p.choice, prev)) return tr("新时间与原日程相同，请重新选择。");
  return "";
}

export function options(s: Workspace, p: Plan) {
  const req = p.request;
  const result: Slot[] = [];
  if (!valid(req)) return result;
  const previous = original(s, p);
  const length = duration(req);
  const consider = (c: Slot) => {
    if (
      !valid(c) ||
      overlap(s, p.id, c) ||
      (previous && same(previous, c)) ||
      result.some((r) => r.date === c.date && r.start < c.end && c.start < r.end)
    )
      return;
    result.push(c);
  };
  consider(req);
  const start = mins(req.start);
  for (
    let i = Math.ceil(start / 30) * 30;
    i + length <= 1080 && result.length < 2;
    i += 30
  )
    consider(slot(req.date, clock(i), length));
  for (let i = Math.floor(start / 30) * 30; i >= 540 && result.length < 2; i -= 30)
    consider(slot(req.date, clock(i), length));
  for (let i = 540; i + length <= 1080 && result.length < 2; i += 30)
    consider(slot(shift(req.date, 1), clock(i), length));
  return result;
}

export function propose(s: Workspace, p: Plan, d: Slot) {
  p.request = d;
  p.status = "draft";
  p.choice = options(s, p)[0] ?? d;
  p.date = p.choice.date || p.date;
  p.note = "";
}

export function finish(s: Workspace, p: Plan, confirm: boolean) {
  if (p.status !== "draft") return;
  if (confirm) {
    const problem = issue(s, p);
    if (problem) {
      p.note = problem;
      return;
    }
    s.events = s.events.filter((e) => e.id !== p.id);
    s.events.push({ ...p.choice, id: p.id, title: p.title });
  }
  p.status = confirm ? "confirmed" : "cancelled";
  p.date = original(s, p)?.date || p.date;
  p.note = "";
}

export function openTask(s: Workspace, id: string) {
  const task = s.tasks.find((t) => t.id === id);
  if (!task) return;
  let pos = Math.max(0, ...s.tasks.map((t) => t.position ?? 0));
  for (const t of s.tasks) t.position ??= ++pos;
  delete task.archived;
  s.active = id;
  s.tasks = [task, ...s.tasks.filter((t) => t.id !== id)];
  s.question = "";
}

export function startPlan(s: Workspace, event: Appointment, request?: Slot) {
  let p = s.tasks.find((t) => t.id === event.id) as Plan | undefined;
  if (!p) {
    const { date, start, end, id, title } = event;
    const initial = { date, start, end };
    p = {
      kind: "plan",
      id,
      title,
      date,
      input: "",
      note: "",
      status: "draft",
      request: initial,
      choice: initial,
    };
    s.tasks.push(p);
    request ??= slot(date, end, duration(event));
  }
  if (request) propose(s, p, request);
  openTask(s, p.id);
  return p;
}

export function createList(s: Workspace, title: string, labels: string[] = []) {
  const list: List = {
    kind: "list",
    id: uid(),
    title,
    items: [],
    filter: "全部",
    entry: "",
    note: "",
    input: "",
  };
  s.tasks.push(list);
  labels.forEach((label) => addItem(list, label));
  openTask(s, list.id);
  return list;
}

export function addItem(list: List, label: string) {
  if (!label.trim()) return;
  list.items.push({ id: uid(), label: label.trim(), important: false, done: false });
  list.filter = "全部";
  list.note = "";
}

export const blankWorkspace = (): Workspace => ({
  schemaVersion: UNAPP_WORKSPACE_SCHEMA_VERSION,
  personal: { version: 1, demo: blank(), personal: blank(), scenes: [] },
  active: "",
  tasks: [],
  goal: "",
  question: "",
  events: [],
});
