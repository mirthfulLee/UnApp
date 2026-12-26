import "./zh.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { active } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";
import { examples, demoDesign } from "../src/demoDesign.ts";
import { context, preview } from "../src/intents.ts";
import {
  definition,
  install,
  tree,
  measure,
  report,
  saveRow,
  rollback,
  type Mini,
} from "../src/studio.ts";
function setup(i = 0) {
  const s = seed();
  install(s, examples[i], "test");
  const t = active(s) as Mini;
  return { s, t, spec: tree(t).spec };
}
test("Studio: schema rejects stray actions, bad bindings, duplicate ids, unsafe keys and malformed surfaces", () => {
  const { spec, t } = setup();
  for (const bad of [
    { execute: "script" },
    { fields: [...spec.fields, spec.fields[0]] },
    { filters: ["constructor"] },
    { month: "amount" },
    { chart: { ...spec.chart, metric: "missing" } },
    { limit: { ...spec.limit, initial: -1 } },
    { metrics: [{ ...spec.metrics[0], equals: "不存在" }] },
    ...["constructor", "toString", "__proto__", "a.b"].map((id) => ({
      fields: [...spec.fields, { ...spec.fields[0], id, label: "new" }],
    })),
  ]) {
    assert.equal(definition.safeParse({ ...spec, ...bad }).success, false);
  }
  t.surface[1].updateComponents.components.pop();
  assert.throws(() => tree(t));
});
test("Studio: integer hundredths, category vs whole-month scope, data never sent to design, migration is atomic", () => {
  const { s, t, spec } = setup();
  const v = {
    type: "支出",
    date: "2026-12-01",
    category: "交通",
    amount: "0.10",
    memo: "private-sentinel",
  };
  saveRow(t, v);
  saveRow(t, { ...v, category: "餐饮", amount: "0.20" });
  for (const amount of ["0.009", "-1", "1e2", "Infinity"])
    assert.throws(() => saveRow(t, { ...v, amount }));
  assert.equal(measure(spec.metrics[2], t.rows), -30);
  t.filter.category = "交通";
  assert.equal(report(t, spec).limited, 30);
  assert.deepEqual(report(t, spec).series, [{ label: "交通", value: 10 }]);
  const body = context(s, "codex", "增加成员", false);
  assert.deepEqual(body.app, spec);
  assert.deepEqual(body.lists, []);
  assert.doesNotMatch(JSON.stringify(body), /private-sentinel/);
  assert.equal(context(s, "codex", "另一个", true).app, undefined);
  const before = structuredClone(t);
  assert.throws(() => install(s, { ...spec, fields: spec.fields.slice(0, -1) }, "test", t));
  assert.throws(() => preview(s, { action: "openList", list: 1 }, false));
  assert.deepEqual(t, before);
  install(s, demoDesign("新增字段：成员", t)!, "test", t);
  assert.deepEqual(t.rows, before.rows);
  rollback(t);
  assert.deepEqual(tree(t).spec, spec);
  install(s, demoDesign("新增字段：成员", t)!, "test", t);
  saveRow(t, { ...v, extra5: "甲" }, t.rows[0].id);
  assert.throws(() => rollback(t));
  assert.equal(t.rows[0].values.extra5, "甲");
});
test("Studio: open-ended third schema, local ratios, average, date groups and validation", () => {
  const { t } = setup(1);
  assert.throws(() => saveRow(t, { book: "甲", state: "在读", pages: "20", read: "21" }));
  const s = seed();
  install(
    s,
    {
      title: "练习时长",
      layout: "table",
      fields: [
        { id: "when", label: "练习日", type: "date", required: true, options: [] },
        { id: "duration", label: "时长", type: "number", required: true, options: [] },
      ],
      filters: [],
      month: null,
      metrics: [
        {
          id: "avg",
          field: "duration",
          op: "average",
          label: "平均时长",
          where: null,
          equals: null,
          minus: null,
        },
      ],
      progress: null,
      limit: null,
      chart: { style: "columns", group: "when", metric: "avg" },
    },
    "test",
  );
  const task = active(s) as Mini;
  saveRow(task, { when: "2026-12-01", duration: "20" });
  saveRow(task, { when: "2026-12-02", duration: "21" });
  assert.deepEqual(report(task, tree(task).spec).series, [{ label: "2026-12", value: 2050 }]);
  const spec = tree(task).spec;
  install(s, { ...spec, month: "when" }, "test", task);
  assert.equal(task.month, "");
  assert.equal(report(task, tree(task).spec).rows.length, 2);
});
