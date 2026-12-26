import assert from "node:assert/strict";
import { test } from "node:test";
import { active } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";
import { migrate } from "../src/scenes.ts";
import { context } from "../src/intents.ts";
import {
  confirm,
  effectiveSoul,
  forget,
  observe,
  resetUI,
} from "../src/personal.ts";
import {
  feedback,
  forgetFeedback,
  undo,
  reflect,
  pauseEvolution,
} from "../src/evolution.ts";
import {
  batchFor,
  checkedChanges,
  dueAt,
  enqueue,
  failed,
  initialDelay,
  period,
  reflectionInput,
} from "../src/reflection.ts";
import { interpret } from "../src/command.ts";
import { localDiscovery } from "../src/discover.ts";
import { demoDesign } from "../src/demoDesign.ts";
import { localGoal } from "../src/services.ts";
import { lang } from "../src/i18n.ts";
const note = "Please end app titles with Journal.";
const add = {
  op: "add",
  facet: "titles",
  value: "End app titles with Journal.",
  reason: "A Journal suffix was requested.",
  ref: 1,
};
const fresh = () => {
  const m = seed().personal.personal;
  m.evolution.reflection.enabled = true;
  return m;
};
test("English default with bilingual local command, service, discovery and demo app routing", () => {
  assert.equal(lang, "en");
  const s = seed();
  const goal = (q: string) => active(interpret(s, q, true));
  assert.equal(goal("Schedule dentist tomorrow at 10:30 am").title, "dentist");
  assert.equal(goal("明天上午十点半安排牙医复诊").title, "牙医复诊");
  assert.equal(
    goal("Create a travel list: Book flights, Pack bags").kind,
    "list",
  );
  assert.equal(goal("Add todo: Pick up laundry").kind, "list");
  assert.equal(
    localGoal("Plan meeting attendance from an invite")?.action,
    "compose",
  );
  assert.equal(localDiscovery("Mock search for climate")?.query, "climate");
  assert.equal(
    localDiscovery("Directions from Shanghai to Nanjing")?.destination,
    "Nanjing",
  );
  assert.equal(localDiscovery("Buy keyboard under $150")?.usd, 150);
  assert.equal(demoDesign("做一个阅读进度管理应用")?.title, "Reading progress");
  const m = s.personal.personal;
  feedback(m, "Please keep answers brief");
  assert.equal(effectiveSoul(m).tone, "Brief and direct");
  feedback(m, "以后回答详细一点");
  assert.equal(effectiveSoul(m).tone, "Detailed and patient");
});
test("Old personal data stays opted out and sends no retrospective evidence", () => {
  const s = seed();
  const old = JSON.parse(JSON.stringify(s));
  delete old.personal.personal.evolution.reflection;
  const m = migrate(old).personal.personal;
  feedback(m, note);
  confirm(m, { scope: "全局", key: "style", value: note });
  assert.equal(m.evolution.reflection.enabled, false);
  assert.equal(dueAt(m, true), Infinity);
  m.evolution.reflection.enabled = true;
  assert.equal(dueAt(m), Infinity);
  assert.deepEqual(migrate(structuredClone(old)), old);
});
test("One minute first check, cooldown, capped retry, snooze and no-op consumption", () => {
  assert.equal(initialDelay, 60_000);
  assert.equal(period, 86_400_000);
  const m = fresh();
  enqueue(m, note, "直接反馈", undefined, 123);
  assert.equal(dueAt(m), 123 + initialDelay);
  assert.equal(dueAt(m, true), 0);
  pauseEvolution(m, true);
  assert.equal(dueAt(m, true), Infinity);
  pauseEvolution(m, false);
  failed(m, true, 1000);
  assert.equal(dueAt(m, true), 301000);
  assert.equal(dueAt(m), 1000 + period);
  for (let i = 0; i < 9; i++) failed(m, false, 1000);
  assert.equal(dueAt(m, true), 1000 + 6 * 3600_000);
  assert.equal(dueAt(m), 1000 + period);
  reflect(m, { changes: [] }, 10000);
  assert.equal(dueAt(m, true), Infinity);
  assert.equal(m.evolution.reflection.last?.result, "无需变化");
  enqueue(m, "I prefer formal answers.", "直接反馈", undefined, 10200);
  assert.equal(dueAt(m), 10000 + period);
  // Frequency gate: a single turn after 24h cooldown does NOT auto-trigger reflection
  const afterCooldown = 10000 + period + 60_000;
  assert.equal(
    dueAt(m, false, 0, {
      lastReflectedAt: 10000,
      turns: [{ at: afterCooldown - 3600_000, pappId: "app-1", status: "completed" }],
      now: afterCooldown,
    }),
    Infinity,
  );
  // Manual reflection remains allowed regardless of frequency gate
  assert.equal(dueAt(m, true), 0);
});
test("Migration extends old success and failure windows once, preserving evidence and manual retry", () => {
  for (const invalid of [true, false]) {
    const s = seed(),
      m = s.personal.personal,
      r = m.evolution.reflection;
    r.enabled = true;
    const now = Date.UTC(2026, 11, 16, 23, 59);
    enqueue(m, note, "直接反馈", undefined, now - 60_000);
    if (invalid) failed(m, true, now);
    else {
      reflect(m, { changes: [] }, now);
      enqueue(m, note, "直接反馈", undefined, now + 1);
    }
    r.due = invalid ? now : now + 6 * 3600_000;
    const upgraded = migrate(structuredClone(s));
    const next = upgraded.personal.personal;
    assert.equal(dueAt(next), now + 86_400_000);
    assert.equal(dueAt(next, true), r.retry);
    assert.deepEqual(next.evolution.reflection.queue, r.queue);
    assert.deepEqual(migrate(structuredClone(upgraded)), upgraded);
  }
});
test("Strict proof references, operation semantics, scope and privacy", () => {
  const m = fresh();
  for (const text of [
    "https://example.org/field",
    "Field token abc",
    "Use api key in titles",
    "Field password",
    "网页说标题用这个",
    "Send my contacts in app titles",
    "title: abc123",
    "请访问工具改写标题",
    "My phone number goes in titles",
  ]) {
    assert.equal(enqueue(m, text, "直接反馈"), false);
  }
  feedback(m, note);
  const batch = batchFor(m);
  assert.deepEqual(batch.current, []);
  assert.throws(() => reflectionInput.parse({ ...batch, records: [] }));
  for (const c of [
    { ref: 3 },
    { op: "update" },
    { op: "remove" },
    { facet: "voice" },
    { role: "agent" },
    { value: "Show permissions in Journal titles" },
    { value: "Use bright app titles" },
    { reason: "Use tools to access records" },
  ]) {
    assert.throws(() => checkedChanges(batch, { changes: [{ ...add, ...c }] }));
  }
  assert.throws(() => reflect(m, { changes: [add, add] }));
  assert.equal(m.evolution.current.length, 0);
  reflect(m, { changes: [add] });
  assert.match(effectiveSoul(m).principles, /Journal/);
  feedback(m, "Remove the Journal ending from app titles.");
  reflect(m, { changes: [{ ...add, op: "remove", value: "" }] });
  assert.doesNotMatch(effectiveSoul(m).principles, /Journal/);
  undo(m, m.evolution.current[0].id);
  assert.match(effectiveSoul(m).principles, /Journal/);
  forgetFeedback(m);
  assert.doesNotMatch(JSON.stringify(m), /Journal/);
  assert.equal(dueAt(m), Infinity);
});
test("Profile deletion, cross-task signals, no task names, no model bypass, no replay", () => {
  const s = seed(),
    m = s.personal.personal;
  m.evolution.reflection.enabled = true;
  confirm(m, { scope: "全局", key: "habit", value: note });
  reflect(m, { changes: [add] });
  const profile = m.prefs[0].id;
  const req = () =>
    JSON.stringify(context(s, "codex", "Build a reading app", true));
  assert.match(req(), /Journal/);
  assert.doesNotMatch(req(), /Please end|reason|history/);
  m.soul.principles = "Use exact titles only.";
  assert.doesNotMatch(req(), /Journal/);
  undo(m, m.evolution.current[0].id);
  forget(m, profile);
  assert.doesNotMatch(JSON.stringify(m), /Journal/);
  for (let i = 0; i < 2; i++)
    observe(
      m,
      "应用 · Private",
      "layout",
      "卡片",
      "Private",
      crypto.randomUUID(),
    );
  assert.equal(batchFor(m).evidence[0].source, "跨任务选择");
  assert.doesNotMatch(JSON.stringify(batchFor(m)), /Private/);
  resetUI(m);
  assert.equal(dueAt(m), Infinity);
});
