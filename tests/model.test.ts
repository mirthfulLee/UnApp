import "./zh.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { LocalAgent } from "../src/agent.ts";
import { active, finish, iso, issue, options, original, shift, slot, type List, type Plan, type Workspace } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";
import { interpret } from "../src/command.ts";

test("A time is reserved only when confirmed; touching boundaries are fine", () => {
  const s = seed(),
    p = active(s) as Plan;
  assert.deepEqual(
    options(s, p).map((x) => x.start),
    ["16:00", "17:00"],
  );
  p.choice = slot(iso(), "15:30");
  finish(s, p, true);
  assert.match(issue(s, p), /客户沟通/);
  assert.equal(original(s, p)?.start, "14:00");
  p.choice = slot(iso(), "16:00");
  finish(s, p, true);
  assert.equal(original(s, p)?.start, "16:00");
  assert.equal(s.events.filter((e) => e.id === p.id).length, 1);
});
test("A second task filling a chosen slot invalidates that draft", () => {
  const s = seed(),
    p = active(s) as Plan;
  s.events.push({ ...p.choice, id: "other", title: "晚到的邀请" });
  finish(s, p, true);
  assert.equal(p.status, "draft");
  assert.match(p.note, /晚到的邀请/);
});
test("AG-UI run reads the manual choice and the next command commits that result", async () => {
  const agent = new LocalAgent(seed());
  const s: Workspace = structuredClone(agent.state);
  const p = active(s) as Plan;
  p.choice = options(s, p)[1];
  agent.setState(s);
  for (const content of ["提前半小时", "确认改期"]) {
    agent.setMessages([{ id: content, role: "user", content }]);
    await agent.runAgent();
  }
  assert.equal(original(agent.state, p)?.start, "16:30");
  assert.equal((active(agent.state) as Plan).status, "confirmed");
});
test("Interleaved tasks keep unsent drafts and cross-day edits intact", () => {
  let s = seed();
  const initial = active(s);
  initial.input = "稍后再改";
  s = interpret(s, "新建旅行清单：订机票、收拾行李", true);
  assert.equal(active(s).title, "旅行清单");
  assert.equal((active(s) as List).items.length, 2);
  s = interpret(s, "完成订机票");
  assert.equal((active(s) as List).items[0].done, true);
  s = interpret(s, "把项目评审会改到明天下午三点半", true);
  const p = active(s) as Plan;
  assert.equal(p.id, initial.id);
  assert.equal(p.input, "稍后再改");
  assert.equal(p.choice.date, shift(iso(), 1));
  assert.equal(p.choice.start, "15:30");
  s = interpret(s, "取消");
  assert.equal(original(s, p)?.date, iso());
  assert.equal(original(s, p)?.start, "14:00");
});
test("New appointments require confirmation and unknown goals do not change tasks", () => {
  let s = seed();
  const unknown = interpret(s, "今天会下雨吗", true);
  assert.deepEqual(unknown.tasks, s.tasks);
  assert.ok(unknown.question);
  const draft = interpret(s, "明天上午十点半安排牙医复诊", true);
  const p = active(draft) as Plan;
  assert.equal(p.title, "牙医复诊");
  assert.equal(p.request.start, "10:30");
  assert.equal(p.choice.start, "11:00");
  assert.equal(original(draft, p), undefined);
  s = interpret(draft, "确认");
  assert.equal(original(s, p)?.start, "11:00");
});
test("Source selection differs from a relative follow-up and a read-only lookup", () => {
  const s = seed();
  const opened = interpret(s, "打开日程重排", true);
  assert.deepEqual(active(opened), active(s));
  const moved = interpret(s, "把今天下午两点的会推迟一小时", true);
  assert.equal((active(moved) as Plan).request.start, "15:00");
  assert.equal((active(moved) as Plan).choice.start, "16:00");
  const later = interpret(moved, "再晚半小时");
  assert.equal((active(later) as Plan).choice.start, "16:30");
  const other = interpret(s, "把下午三点的会议挪到五点", true);
  assert.equal(active(other).title, "客户沟通");
  assert.equal((active(other) as Plan).choice.start, "17:00");
});
test("List lookups do not create items; action phrases do", () => {
  let s = interpret(seed(), "整理今天的待办", true);
  assert.equal((active(s) as List).items.length, 5);
  s = interpret(s, "下班后买牛奶", true);
  assert.equal((active(s) as List).items.at(-1)?.label, "下班后买牛奶");
  s = interpret(s, "完成第六条");
  assert.ok((active(s) as List).items.at(-1)?.done);
});
