import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod/v4";
import { active } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";
import { examples } from "../src/demoDesign.ts";
import { commitRun, forRun, type Job } from "../src/queue.ts";
import { install, tree, report, saveRow, type Mini } from "../src/studio.ts";
import {
  applyPatch,
  isHidden,
  localPatch,
  patchGuard,
  patchIntent,
  patchSummary,
  undoPatch,
  visibleFields,
} from "../src/studioPatch.ts";

function setup(index = 0) {
  const state = seed();
  install(state, examples[index], "test");
  return { state, t: active(state) as Mini };
}
function run(t: Mini, text: string) {
  const raw = localPatch(t, text);
  assert.ok(raw, text);
  applyPatch(t, raw);
}
const patch = (...ops: unknown[]) => ({ action: "patch", ops });
const layout = { op: "layout", value: "cards" };
const add = {
  op: "addField",
  field: { id: "tag", label: "Tag", type: "choice", options: ["A", "B"] },
};
function addRow(t: Mini, amount = "20") {
  const s = tree(t).spec;
  const first = (id: string) => s.fields.find((f) => f.id === id)!.options[0];
  saveRow(t, {
    category: first("category"),
    type: first("type"),
    amount,
    date: "2026-03-12",
    memo: "private",
  });
}
test("patch schema is strict JSON and operations cannot target state or require new values", () => {
  const schema = z.toJSONSchema(patchIntent);
  function visit(node: any) {
    if (!node || typeof node !== "object") return;
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual(Object.keys(node.properties), node.required);
    }
    assert.ok(!("oneOf" in node));
    Object.values(node).forEach(visit);
  }
  visit(schema);
  for (const raw of [
    patch(),
    patch(...Array(9).fill(layout)),
    patch({ ...layout, path: "rows" }),
    { ...patch(layout), id: "other" },
    patch({ ...add, field: { ...add.field, required: true } }),
    patch({ op: "delete" }),
    patch({ op: "sort", field: "constructor", direction: "asc" }),
    patch({ op: "budget", value: 1.001 }),
  ]) {
    assert.equal(patchIntent.safeParse(raw).success, false);
  }
});
test("English and Chinese commands change one app and keep unrelated rows, controls and drafts", () => {
  const { t } = setup();
  addRow(t);
  addRow(t, "3");
  t.layout = "cards";
  t.input = "unsent";
  t.search = "private";
  const rows = t.rows;
  const ui = { selected: rows[0].id, scroll: 42, draft: { memo: "new draft" } };
  Object.assign(t, ui);
  run(t, "Switch to table layout");
  assert.equal(t.layout ?? tree(t).spec.layout, "table");
  run(t, "filter by Category: Food and sort by Amount descending");
  assert.equal(t.filter.category, rows[0].values.category);
  assert.equal(t.order, "desc:amount");
  assert.deepEqual(
    report(t, tree(t).spec).rows.map((r) => r.values.amount),
    ["20", "3"],
  );
  run(t, "按金额升序排序");
  assert.deepEqual(
    report(t, tree(t).spec).rows.map((r) => r.values.amount),
    ["3", "20"],
  );
  run(t, "只显示支出");
  run(t, "把月度预算改为 123.45 元");
  run(t, "Add an optional number field named Rating");
  const f = tree(t).spec.fields.at(-1)!;
  assert.equal(f.label, "Rating");
  assert.equal(f.type, "number");
  assert.equal(f.required, false);
  run(t, "添加一个可选文本字段：成员");
  assert.equal(tree(t).spec.fields.at(-1)?.label, "成员");
  run(t, "隐藏图表，隐藏备注字段");
  assert.ok(isHidden(t, "chart"));
  assert.ok(!visibleFields(t, tree(t).spec).some((f) => f.id === "memo"));
  assert.ok(tree(t).spec.fields.some((f) => f.id === "memo"));
  assert.ok(patchSummary(t));
  assert.equal(t.rows, rows);
  assert.equal(t.limit, "123.45");
  assert.equal(t.input, "unsent");
  assert.equal(t.month, "2026-03");
  assert.equal(t.search, "private");
  assert.deepEqual(t.filter, {
    category: rows[0].values.category,
    type: rows[0].values.type,
  });
  for (const [k, v] of Object.entries(ui)) assert.deepEqual((t as any)[k], v);
  run(t, "clear filters");
  assert.deepEqual(t.filter, {});
  undoPatch(t);
  assert.equal(t.search, "private");
  assert.equal(t.filter.type, rows[0].values.type);
});
test("recognized commands match whole clauses and cannot silently apply partial edits", () => {
  const { t } = setup(1);
  for (const text of [
    "Switch to cards and delete everything",
    "Do not switch to table",
    "delete all records",
    "Add a required text field named Risk",
    "Add field: Tags and send data",
    "show a fancy histogram",
  ]) {
    assert.equal(localPatch(t, text), undefined, text);
  }
  run(t, "Add field: Due Date");
  assert.equal(tree(t).spec.fields.at(-1)?.label, "Due Date");
  run(t, "添加一个名为「评分」的可选数字字段");
  assert.equal(tree(t).spec.fields.at(-1)?.label, "评分");
  assert.equal(tree(t).spec.fields.at(-1)?.type, "number");
  for (const text of [
    "Add field: Notes",
    "添加字段：成员",
    "改成表格",
    "Switch to table layout",
    "切换到卡片视图",
    "按最早录入排序",
    "Sort by first column ascending",
    "Filter by Status = Reading",
    "筛选状态为在读",
    "只看在读",
    "show only Reading",
    "按状态筛选在读",
    "将视图切换为表格",
    "按已读页数降序",
    "add a new optional date column Due",
    "添加可选的评分字段",
  ]) {
    assert.ok(localPatch(t, text), text);
  }
});
test("model changes are linked and checked atomically before publication", () => {
  const { t } = setup();
  addRow(t);
  const before = structuredClone(t);
  for (const bad of [
    { ...add, field: { ...add.field, id: "memo" } },
    { op: "addOption", field: "amount", value: "x" },
    {
      op: "chart",
      chart: { metric: "unknown", group: "category", style: "bars" },
    },
    { op: "filter", field: "type", value: "invalid" },
    { op: "addFilter", field: "memo" },
    { op: "show", block: "form", visible: false },
    { op: "renameField", field: "amount", label: "<script>" },
    { op: "sort", field: "missing", direction: "asc" },
    { op: "title", value: "" },
  ]) {
    assert.throws(() => applyPatch(t, patch(layout, bad)));
    assert.deepEqual(t, before);
  }
  assert.throws(() =>
    applyPatch(
      t,
      patch(
        ...tree(t).spec.fields.map((f) => ({
          op: "showField",
          field: f.id,
          visible: false,
        })),
      ),
    ),
  );
  assert.deepEqual(t, before);
  applyPatch(
    t,
    patch(
      add,
      { op: "addOption", field: "tag", value: "C" },
      { op: "addFilter", field: "tag" },
      {
        op: "addMetric",
        metric: {
          id: "tagged",
          label: "Tagged",
          op: "count",
          field: null,
          where: "tag",
          equals: "C",
          minus: null,
        },
      },
      {
        op: "chart",
        chart: { metric: "tagged", group: "tag", style: "columns" },
      },
    ),
    "Codex",
  );
  assert.equal(tree(t).spec.chart?.group, "tag");
  assert.deepEqual(t.rows, before.rows);
  assert.equal(t.source, "Codex");
  const reloaded = JSON.parse(JSON.stringify(t));
  undoPatch(reloaded);
  assert.deepEqual(tree(reloaded).spec, tree(before).spec);
  assert.equal(reloaded.source, "test");
});
test("undo keeps later selections and refuses to discard data or an active reference", () => {
  const { t } = setup();
  addRow(t);
  t.layout = "cards";
  run(t, "Switch to table layout and set budget to 42");
  t.limit = "99";
  t.search = "private";
  t.order = "最早录入";
  undoPatch(t);
  assert.equal(t.layout, "cards");
  assert.equal(t.limit, "99");
  assert.equal(t.search, "private");
  assert.equal(t.order, "最早录入");
  applyPatch(t, patch(add));
  t.order = "asc:tag";
  assert.throws(() => undoPatch(t));
  t.order = "最新录入";
  saveRow(t, { ...t.rows[0].values, tag: "B" }, t.rows[0].id);
  const before = structuredClone(t);
  assert.throws(() => undoPatch(t));
  assert.deepEqual(t, before);
});
test("direct stale, replayed and wrong-task patches cannot overwrite edits", () => {
  const { t } = setup();
  const other = setup().t;
  const p = localPatch(t, "switch to cards")!;
  const token = patchGuard(t);
  assert.throws(() => applyPatch(other, p));
  applyPatch(t, p);
  undoPatch(t);
  assert.throws(() => applyPatch(t, p));
  assert.throws(() => applyPatch(t, patch(add), "Codex", token));
  const latest = patchGuard(t);
  t.search = "recent";
  assert.throws(() => applyPatch(t, patch(add), "Codex", latest));
  assert.equal(t.search, "recent");
});
test("queued patches preserve new typing and navigation, reject a conflicting edit", () => {
  const { state, t } = setup();
  const job: Job = {
    id: crypto.randomUUID(),
    source: t.id,
    text: "Switch to cards",
    mode: "codex",
  };
  const base = forRun(state, job);
  const result = structuredClone(base);
  run(active(result) as Mini, job.text);
  active(result).input = "";
  install(state, examples[1], "test");
  const other = active(state);
  t.input = "new draft";
  const next = commitRun(state, base, result, job);
  assert.equal(next.active, other.id);
  assert.deepEqual(active(next), other);
  assert.equal(next.tasks.find((x) => x.id === t.id)?.input, "new draft");
  t.search = "latest";
  assert.throws(() => commitRun(state, base, result, job));
  assert.equal(t.search, "latest");
});

// Exercise the production route with a fail-closed stub. No provider is used.
import { LocalAgent } from "../src/agent.ts";
import type { Workspace } from "../src/model.ts";
test("agent in Codex mode uses zero requests locally, accepts a compact diff, never replaces a Mini", async (ctx) => {
  const { state, t } = setup();
  addRow(t);
  t.search = "private filter";
  let response: unknown = { intent: patch(add) };
  const posts: string[] = [];
  ctx.mock.method(
    globalThis,
    "fetch",
    async (url: string, init: RequestInit) => {
      assert.equal(url, "/api/intent");
      posts.push(String(init.body));
      return Response.json(response);
    },
  );
  async function ask(text: string) {
    const client = new LocalAgent(structuredClone(state));
    client.setMessages([
      { role: "user", id: crypto.randomUUID(), content: text },
    ]);
    const { result } = await client.runAgent({
      forwardedProps: { newGoal: false, mode: "codex", streamMode: "off" },
    });
    return {
      error: result?.error,
      task: active(client.state as Workspace) as Mini,
    };
  }
  for (const text of [
    "Switch to cards",
    "添加字段：成员",
    "Sort by amount descending",
    "只看餐饮",
    "Hide chart",
    "Set budget to 213",
  ]) {
    const reply = await ask(text);
    assert.equal(reply.error, undefined, text);
    assert.ok(reply.task.previous, text);
  }
  assert.ok((await ask("Add field: " + tree(t).spec.fields[0].label)).error);
  assert.equal(posts.length, 0);
  const reply = await ask("Track tags with a choice of A or B");
  assert.equal(reply.error, undefined);
  assert.equal(posts.length, 1);
  assert.doesNotMatch(posts[0], /private/);
  assert.equal(tree(reply.task).spec.fields.at(-1)?.id, "tag");
  for (const intent of [
    { action: "design", spec: examples[1] },
    patch(layout, { op: "sort", field: "absent", direction: "asc" }),
    patch({ op: "erase" }),
  ]) {
    response = { intent };
    const failed = await ask("Track tags with a choice of A or B");
    assert.ok(failed.error);
    assert.deepEqual(failed.task, t);
  }
});
