import { z } from "zod/v4";
import { local, tr } from "./i18n.ts";
import { resetDiscoverDataset } from "./data/store.ts";
import { label, field } from "./componentRegistry.ts";
import { bind, parseTemplate } from "./blueprints.ts";
import { localDiscovery, term, views } from "./discover.ts";
import { tree, validAmount, type Spec } from "./studio.ts";
import type { Task } from "./model.ts";
import type { Job } from "./queue.ts";

const value = z.string().max(160);
const slot = z.strictObject({ label, type: field.shape.type, value });
export const preparation = z.strictObject({
  id: z.uuid(),
  text: z.string().min(1).max(280),
  mode: z.enum(["codex", "demo"]),
  kind: z.enum(["mini", "web", "shop", "nav", "repos", "mail"]),
  fields: z.array(slot).max(14),
  layout: z.enum(["cards", "table"]).optional(),
  order: z.enum(["最新录入", "最早录入", "首列升序"]).optional(),
});
export type Preparation = z.infer<typeof preparation>;
export type EarlyField = Preparation["fields"][number];
export const earlyFields = z.array(slot).max(14);

// A request can offer local controls. It cannot install a task, grant a
// permission, supply a report value or make a service call at this stage.
export function prepare(job: Job): Preparation | undefined {
  if (job.source || job.coordination) return;
  const { id, text, mode } = job;
  const raw = text.trim();
  const goal = localDiscovery(raw);
  if (goal) {
    const fields: EarlyField[] = [
      {
        label:
          goal.view === "nav"
            ? local("From", "起点")
            : goal.view === "repos"
              ? local("Topic", "主题")
              : local("Query", "查询词"),
        type: "text",
        value: goal.query,
      },
    ];
    if (goal.view === "nav")
      fields.push({
        label: local("To", "终点"),
        type: "text",
        value: goal.destination,
      });
    return preparation.parse({ id, text, mode, kind: goal.view, fields });
  }
  if (
    !/\b(app|tracker|dashboard|logbook|budget)\b|应用|记录器|管理工具|看板|预算表|进度表/.test(
      raw.toLowerCase(),
    )
  )
    return;
  const fields: EarlyField[] = [];
  const types: Record<string, EarlyField["type"]> = {
    文本: "text",
    数字: "number",
    整数: "integer",
    日期: "date",
    金额: "money",
    百分比: "percent",
  };
  for (const m of raw
    .normalize("NFKC")
    .matchAll(
      /(?:^|[,;:，、：]|\b(?:fields?|with)\s+|\band\s+|和)\s*([\p{L}\p{N} _-]{1,24}?)\s*\((text|number|integer|percent|date|money|文本|整数|数字|日期|金额|百分比)\)/giu,
    )) {
    const name = label.safeParse(m[1].replace(/^and\s+/i, ""));
    const type = field.shape.type.safeParse(types[m[2]] ?? m[2].toLowerCase());
    if (
      name.success &&
      type.success &&
      !fields.some((f) => f.label === name.data) &&
      fields.length < 14
    )
      fields.push({ label: name.data, type: type.data, value: "" });
  }
  if (!fields.length) {
    const prefix = parseTemplate(
      raw.split(/\s+with\s+|[,，。;；]|并且|另外/i)[0],
    );
    if (prefix)
      for (const f of bind(prefix.params).fields)
        if (f.type !== "choice")
          fields.push({ label: f.label, type: f.type, value: "" });
  }
  return preparation.parse({ id, text, mode, kind: "mini", fields });
}
export function matches(d: Preparation, j: Job) {
  return d.id === j.id && d.mode === j.mode && d.text === j.text && !j.source;
}
export function mapFields(spec: Spec, raw: unknown) {
  const values: Record<string, string> = {},
    unmatched: EarlyField[] = [];
  const parsed = earlyFields.safeParse(raw);
  for (const slot of parsed.success ? parsed.data : []) {
    if (!slot.value.trim()) continue;
    const candidates = spec.fields.filter(
      (f) =>
        f.label.toLowerCase() === slot.label.toLowerCase() &&
        f.type === slot.type,
    );
    const v = slot.value.trim();
    const fits =
      slot.type === "text" ||
      (slot.type === "date"
        ? z.iso.date().safeParse(v).success
        : slot.type !== "choice" &&
          validAmount(v) &&
          (slot.type !== "integer" || !v.includes(".")) &&
          (slot.type !== "percent" || Number(v) <= 100));
    if (
      candidates.length !== 1 ||
      !fits ||
      Object.hasOwn(values, candidates[0].id)
    )
      unmatched.push(slot);
    else values[candidates[0].id] = slot.value;
  }
  return { values, unmatched };
}

// Only call for a new task from the owning job. A reopened app, especially
// a pinned one, is never a target for pending edits.
export function attach(t: Task, d: Preparation) {
  if (t.kind === "mini" && d.kind === "mini") {
    tree(t);
    if (d.layout) t.layout = d.layout;
    if (d.order) t.order = d.order;
    const fields = d.fields.filter((f) => f.value.trim());
    if (fields.length) t.earlyFields = earlyFields.parse(fields);
    return true;
  }
  if (
    t.kind !== "discover" ||
    t.view !== d.kind ||
    d.fields.length !== (t.view === "nav" ? 2 : 1)
  )
    return false;
  const panel = t[t.mode],
    q = d.fields[0].value;
  // A user edit supersedes the original read. Even if the network replied,
  // never display its results under different input or auto-submit a new query.
  if (t.view === "nav") {
    panel.from = { q };
    panel.to = { q: d.fields[1].value };
    resetDiscoverDataset(t, t.mode, "fromMatches");
    resetDiscoverDataset(t, t.mode, "toMatches");
    resetDiscoverDataset(t, t.mode, "trip");
  } else {
    panel.query = q;
    panel.store = term(q).store;
    if (t.view === "web") resetDiscoverDataset(t, t.mode, "web");
    if (t.view === "repos") resetDiscoverDataset(t, t.mode, "repos");
    if (t.view === "shop") resetDiscoverDataset(t, t.mode, "results");
  }
  delete panel.initialRead;
  delete t.intentKey;
  delete t.intentSignature;
  t.title = [tr(views[t.view]), ...d.fields.map((f) => f.value)]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 65);
  t.note = local(
    "Inputs changed. Run the new query when ready.",
    "条件已更改，请自行发起新查询。",
  );
  return true;
}
