import { active, openTask, type Task, type Workspace } from "./model.ts";
import { inputs, term, type Discover } from "./discover.ts";

export const displayName = (t: Task) => t.alias || t.title;
export function archive(s: Workspace) {
  const t = active(s);
  if (!t) return;
  t.archived = Math.max(
    Date.now(),
    ...s.tasks.map((x) => (x.archived || 0) + 1),
  );
  s.active = "";
  const next = s.tasks.find((x) => !x.archived);
  if (next) openTask(s, next.id);
}
export const historyOf = (s: Workspace) =>
  s.tasks.filter((t) => t.archived).sort((a, b) => b.archived! - a.archived!);

// A refresh permission covers exactly one read recipe, never a mutable draft or a service grant.
export function recipe(t: Discover) {
  const p = t[t.mode];
  switch (t.view) {
    case "repos":
      return { tool: "repositories", args: { topic: p.query } } as const;
    case "web":
      return { tool: "webSearch", args: { q: p.query } } as const;
    case "shop":
      return {
        tool: "products",
        args: { q: term(p.query).q, store: p.store },
      } as const;
    case "nav":
      if (p.from.choice && p.to.choice)
        return {
          tool: "planRoute",
          args: { from: p.from.choice.point, to: p.to.choice.point },
        } as const;
  }
}
export function readKey(t: Task) {
  if (t.kind !== "discover") return;
  const r = recipe(t);
  if (r && inputs[r.tool].safeParse(r.args).success)
    return JSON.stringify([t.mode, r]);
}
export function defaultPin(t: Task): NonNullable<Task["pin"]> {
  const read = readKey(t);
  return read && t.kind === "discover" && t.view === "repos"
    ? { kind: "view", read }
    : { kind: t.kind === "mini" || t.kind === "list" ? "app" : "task" };
}
export function openHome(s: Workspace) {
  s.active = "";
  s.question = "";
  delete s.draftAgentId;
  delete s.draftModelId;
  delete s.draftEffort;
  delete s.draftLocalDir;
}

export function namedApp(s: Workspace, text: string) {
  const name = text
    .match(/^(?:open |launch |打开|启动)\s*(.+)$/i)?.[1]
    ?.trim()
    .toLowerCase();
  if (!name) return;
  const matches = s.tasks.filter(
    (t) => t.pin?.kind === "app" && displayName(t).toLowerCase() === name,
  );
  return matches.length === 1 ? matches[0] : undefined;
}
