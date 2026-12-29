import { applyChoices } from "./uiChoices.ts";
import { tr } from "./i18n.ts";
import { z } from "zod/v4";
import { active, openTask, uid, type Task, type Workspace } from "./model.ts";
import { blank, lane, memory, words, type Lane } from "./personal.ts";
import { definition, install, tree } from "./studio.ts";
import { compose, composeIntent, components } from "./services.ts";
import { views, startDiscovery } from "./discover.ts";
import { migrateWorkspaceDatasets } from "./data/store.ts";

const template = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("discover"),
    view: z.enum(["web", "nav", "shop", "repos", "mail"]),
  }),
  z.strictObject({ kind: z.literal("mini"), spec: definition }),
  z.strictObject({ kind: z.literal("flow"), goal: composeIntent }),
]);
const scene = z.strictObject({
  id: z.uuid(),
  original: z.uuid(),
  name: words(40),
  pinned: z.boolean(),
  lane,
  template,
});
export type Scene = z.infer<typeof scene>;
const schema = z.strictObject({
  version: z.literal(1),
  demo: memory,
  personal: memory,
  scenes: z.array(scene).max(48),
});
export type Personal = z.infer<typeof schema>;
export function createPersonal(): Personal {
  return { version: 1, demo: blank(), personal: blank(), scenes: [] };
}
export function migrate(s: Workspace) {
  // Keep unrelated task fields and future/invalid profile bytes intact; persist only supported versions.
  if (s.personal === undefined) s.personal = createPersonal();
  else s.personal = schema.parse(s.personal);
  return migrateWorkspaceDatasets(s);
}
export function sceneOf(t: Task): { scope: string; lane: Lane } {
  if (t.kind === "canvas" || t.kind === "decision")
    return { scope: "全局", lane: "personal" };
  if (t.kind === "discover")
    return {
      scope: "服务 · " + views[t.view],
      lane: t.mode === "mock" ? "demo" : "personal",
    };
  if (t.kind === "mini")
    return {
      scope: t.scope ?? "应用 · " + t.title,
      lane: t.lane ?? (t.source === "Codex" ? "personal" : "demo"),
    };
  if (t.kind === "flow") return { scope: "服务 · " + components(t).join("+"), lane: "demo" };
  return { scope: t.kind === "plan" ? "日程" : "待办", lane: "demo" };
}
export function bookmark(s: Workspace, name: string) {
  const t = active(s);
  if (t.kind !== "mini" && t.kind !== "flow" && t.kind !== "discover")
    throw Error(tr("当前任务不支持保存场景"));
  if (s.personal.scenes.length >= 48) throw Error(tr("场景已达 48 个上限"));
  const snapshot = scene.parse({
    id: uid(),
    original: t.id,
    name,
    pinned: false,
    lane: sceneOf(t).lane,
    template:
      t.kind === "mini"
        ? { kind: "mini", spec: tree(t).spec }
        : t.kind === "discover"
          ? { kind: "discover", view: t.view }
          : {
              kind: "flow",
              goal: {
                action: "compose",
                steps: components(t),
                title: t.title,
                buffer: 10,
              },
            },
  });
  s.personal.scenes.unshift(snapshot);
}
export function launch(s: Workspace, id: string, original: boolean) {
  const saved = scene.parse(s.personal.scenes.find((x) => x.id === id));
  if (original) {
    if (!s.tasks.some((t) => t.id === saved.original)) throw Error(tr("原任务已不存在"));
    openTask(s, saved.original);
    return;
  }
  const a = saved.template;
  if (a.kind === "discover") return startDiscovery(s, a.view, undefined, saved.lane === "demo");
  if (a.kind === "flow") compose(s, a.goal, "场景模板");
  else {
    install(s, a.spec, "场景模板", undefined, "", saved.lane);
    const task = active(s);
    if (task.kind === "mini") applyChoices(task, "", s.personal[saved.lane]);
  }
}
