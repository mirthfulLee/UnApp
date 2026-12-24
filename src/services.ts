import { tr } from "./i18n.ts";
import { iso, openTask, shift, uid, type Workspace } from "./model.ts";
import { effective } from "./personal.ts";
import { steps as step } from "./ui/protocol.ts";
import { ensureFlowDatasets } from "./data/store.ts";
import {
  areas,
  catalogId,
  composeIntent,
  flowSurface,
  places,
  validateFlowSurface,
  version,
  type Entry,
  type FlowSurface,
  type Goal,
  type Invite,
  type Output,
  type Route,
  type Step,
} from "./services/contracts.ts";

export * from "./services/contracts.ts";

export const stepNames = {
  get inbox() {
    return tr("会议邀请");
  },
  get agenda() {
    return tr("日历冲突");
  },
  get routes() {
    return tr("出行方案");
  },
  get sheet() {
    return tr("文件表格");
  },
  get save() {
    return tr("加入日历");
  },
};

export type Flow = {
  order?: "默认" | "耗时最短" | "耗时最长";
  kind: "flow";
  id: string;
  title: string;
  note: string;
  input: string;
  source: string;
  surface: FlowSurface;
  date: string;
  start: string;
  origin: (typeof areas)[number];
  place: (typeof places)[number];
  buffer: number;
  invites?: Invite[];
  selected?: Invite;
  events?: Output<"events">["items"];
  routes?: Route[];
  road?: Route[];
  choice?: Route;
  via?: "map" | "road";
  rows?: Output<"table">["rows"];
  saved?: Entry;
  datasets?: import("./ui/datasets.ts").DatasetMap;
  bindings?: import("./ui/datasets.ts").DataBinding[];
};

export const components = (f: Flow) =>
  validateFlowSurface(f.id, f.buffer, f.surface, tr("无效的任务组合"));

export function compose(s: Workspace, goal: Goal, source: string, request = "") {
  const parsed = composeIntent.parse(goal);
  const id = uid();
  const children = step.options.filter((n) => parsed.steps.includes(n));
  const scope = "服务 · " + children.join("+");
  const order =
    request.match(/耗时最短|耗时最长|默认排序/)?.[0] ??
    effective(s.personal.demo, scope, "order")?.value;
  const buffer = Number(effective(s.personal.demo, scope, "buffer")?.value);
  const flow: Flow = {
    kind: "flow",
    id,
    title: parsed.title,
    input: "",
    note: "",
    source,
    date: shift(iso(), 1),
    start: "14:00",
    origin: areas[0],
    place: places[0],
    order: order === "耗时最短" || order === "耗时最长" ? order : "默认",
    buffer:
      children.includes("routes") &&
      parsed.buffer === 10 &&
      !/提前|缓冲/.test(request) &&
      Number.isInteger(buffer) &&
      buffer >= 0 &&
      buffer <= 90
        ? buffer
        : parsed.buffer,
    surface: flowSurface.parse([
      { version, createSurface: { surfaceId: id, catalogId } },
      {
        version,
        updateComponents: {
          surfaceId: id,
          components: [
            { id: "root", component: "Column", children },
            ...children.map((component) => ({ id: component, component })),
          ],
        },
      },
    ]),
  };
  components(flow);
  ensureFlowDatasets(flow);
  s.tasks.push(flow);
  openTask(s, id);
}

export const meeting: Goal = {
  action: "compose",
  get title() {
    return tr("规划参会");
  },
  steps: ["inbox", "agenda", "routes", "save"],
  buffer: 10,
};

export function localGoal(text: string): Goal | undefined {
  if (/^(完成|勾选|取消完成|添加待办|新建.*清单|标星|删除待办)/.test(text)) return;
  const steps: Step[] = [];
  if (/邀请|参会|邮箱|查邮件|invitation|invite|attendance|inbox/i.test(text))
    steps.push("inbox");
  if (/冲突|查日历|参会|conflict|attendance|check calendar/i.test(text))
    steps.push("agenda");
  if (/路线|出发|交通|参会|通勤|routes?|attendance|commute/i.test(text))
    steps.push("routes");
  if (/表格|文件|预算|spreadsheet|budget sheet/i.test(text)) steps.push("sheet");
  if (steps.includes("inbox") && /日历|参会|安排|calendar|attendance/i.test(text)) {
    if (!steps.includes("agenda")) steps.push("agenda");
    steps.push("save");
  }
  if (steps.length)
    return {
      ...meeting,
      title: text.slice(0, 24),
      steps,
      buffer: Math.min(90, Number(text.match(/提前\s*(\d+)\s*分钟/)?.[1] ?? 10)),
    };
}
