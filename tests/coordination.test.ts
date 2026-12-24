import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  request,
  checkPlan,
  checkReport,
  checkSummary,
  assignment,
  roster,
  type Checkpoint,
} from "../src/collaboration.ts";
import { routeAdvice, soloOnly, type Advice } from "../src/routing.ts";
import { drive, interrupted } from "../src/coordinate.ts";
import { parseEvents } from "../bridge/codex.ts";
import { type Profile } from "../src/identity.ts";
const profiles: Profile[] = [
  { id: "default", name: "Iris", role: "Lead" },
  { id: crypto.randomUUID(), name: "Fin", role: "Cost", grants: ["budget"] },
  {
    id: crypto.randomUUID(),
    name: "Time",
    role: "Trips",
    grants: ["duration"],
  },
  { id: crypto.randomUUID(), name: "Safety", role: "Risk", grants: ["risk"] },
  { id: crypto.randomUUID(), name: "Private", role: "Private" },
];
const input = roster(profiles, "default", "Synthetic goal", "en");
const p = checkPlan(input, {
  route: "team",
  answer: "",
  title: "Choice",
  subjects: ["A"],
  steps: [
    { pa: "Fin", skill: "budget", brief: "Cost", after: [] },
    { pa: "Time", skill: "duration", brief: "Duration", after: [] },
    { pa: "Safety", skill: "risk", brief: "Risk", after: [2] },
  ],
});
const r = {
  metric: "Time",
  unit: "min",
  rows: [{ ref: 1, value: 15, detail: "15 min" }],
};
const result = { ranking: [1], answer: "A" };
const blank = (): Checkpoint => ({
  owner: "default",
  rosterKey: "key",
  lang: "en",
  version: crypto.randomUUID(),
  attempts: [0, 0, 0, 0, 0],
  reports: [],
  pending: [],
  failed: [],
});
test("Public roster, authorizations and fixed DAG reject invalid or recursive plans", () => {
  assert.equal(input.available.length, 3);
  assert.doesNotMatch(JSON.stringify(input), /Private|default/);
  for (const patch of [
    { pa: "Iris" },
    { pa: "Time" },
    { pa: "Private" },
    { pa: "fake" },
    { skill: "send" },
    { after: [1] },
    { after: [2] },
    { tool: "email" },
  ])
    assert.throws(() =>
      checkPlan(input, { ...p, steps: [{ ...p.steps[0], ...patch }] }),
    );
  for (const bad of [
    { ...p, steps: [...p.steps, p.steps[0]] },
    { ...p, steps: [p.steps[0], p.steps[0]] },
    { ...p, route: "solo" },
    { ...p, subjects: ["A", "a"] },
  ])
    assert.throws(() => checkPlan(input, bad));
  assert.throws(() =>
    checkPlan(input, {
      ...p,
      steps: [...p.steps.slice(0, 2), { ...p.steps[2], after: [1, 1] }],
    }),
  );
});
test("Only explicit predecessors, no history, goals or executable responses", () => {
  const q = assignment(input, p, [r, r, null], 2);
  if (q.phase !== "work") throw Error();
  assert.deepEqual(
    q.inputs.map((i) => i.step),
    [2],
  );
  assert.doesNotMatch(JSON.stringify(q), /Fin|Iris|Synthetic goal/);
  assert.throws(() => assignment(input, p, [r, null, null], 2));
  assert.throws(() => request.parse({ ...q, personal: {} }));
  assert.throws(() => checkReport(q, { ...r, tool: "send" }));
  assert.throws(() => checkReport(q, { ...r, rows: [...r.rows, ...r.rows] }));
  assert.throws(() => checkSummary(2, { answer: "bad", ranking: [1, 1] }));
  const events = (type: string) =>
    [
      { type: "item.completed", item: { type, text: JSON.stringify(r) } },
      { type: "turn.completed" },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n");
  assert.deepEqual(
    parseEvents(events("agent_message"), undefined, false, q),
    r,
  );
  assert.throws(() =>
    parseEvents(events("command_execution"), undefined, false, q),
  );
});
const advice: Advice = {
  action: "answer",
  title: "Independent audit",
  answer: "45",
  evidence: "independent audit",
  basis: "independent_review",
  skills: ["budget"],
  reason: "The record requires a separate audit of the total.",
};
const audit = "The record requires an independent audit of the total.";
test("A grant by itself cannot trigger planning. Explicit solo overrides a positive model decision.", () => {
  for (const goal of [
    "Ask Fin to total",
    "@Fin hi",
    "创建日程",
    "send an email",
    "Build a tracker",
    "订票并付款",
  ])
    assert.equal(
      routeAdvice(goal, profiles, "default", { ...advice, evidence: goal }),
      "solo",
    );
  for (const veto of [
    "Do it yourself, don't delegate",
    "solo please",
    "by yourself",
    "on your own",
    "No other PAs",
    "请你独立完成",
    "不要让其他 PA 参与",
    "请单独做",
    "无需分工",
    "你自己来",
    "别委派",
  ]) {
    assert.ok(soloOnly(veto), veto);
    assert.equal(
      routeAdvice(veto + " " + audit, profiles, "default", advice),
      "solo",
    );
  }
  assert.equal(
    routeAdvice(audit, profiles, "default", { ...advice, basis: "solo" }),
    "solo",
  );
  for (const patch of [
    { evidence: "" },
    { evidence: "not in goal" },
    { reason: "" },
    { skills: [] },
    { skills: ["budget", "budget"] },
  ] as Partial<Advice>[])
    assert.equal(
      routeAdvice(audit, profiles, "default", { ...advice, ...patch }),
      "uncertain",
    );
  assert.equal(routeAdvice(audit, profiles, "default", advice), "plan");
  assert.equal(
    routeAdvice(audit, profiles.slice(0, 1), "default", advice),
    "unavailable",
  );
  assert.equal(
    routeAdvice(
      audit,
      [{ ...profiles[0], coordinate: false }, profiles[1]],
      "default",
      advice,
    ),
    "disabled",
  );
});
test("The planner cannot widen the lead's scope", () => {
  assert.throws(() =>
    checkPlan(
      { ...input, mandate: { basis: "requested", skills: ["duration"] } },
      p,
    ),
  );
  assert.throws(() =>
    checkPlan(
      {
        ...input,
        mandate: { basis: "solo", skills: ["budget", "duration", "risk"] },
      },
      p,
    ),
  );
});
test("Failed node retry reuses successes, retries bounded, interrupted requests never replay", async () => {
  const c = blank();
  const log: string[] = [];
  const run = (retry?: number) =>
    drive(
      input,
      c,
      retry,
      () => {},
      async (q) => {
        if (q.phase === "plan") return p;
        if (q.phase === "combine") return result;
        log.push(q.skill);
        if (q.skill === "duration" && log.length < 3) throw Error();
        return r;
      },
      () => {},
    );
  await run();
  assert.deepEqual(c.failed, [2]);
  assert.deepEqual(log, ["budget", "duration"]);
  await run();
  assert.equal(log.length, 2);
  await run(2);
  assert.deepEqual(log, ["budget", "duration", "duration", "risk"]);
  assert.deepEqual(c.summary, result);
  await assert.rejects(run(2));
  assert.equal(c.attempts[2], 2);
  const aborted = interrupted({
    ...blank(),
    pending: [0],
    attempts: [1, 0, 0, 0, 0],
  });
  await drive(
    input,
    aborted,
    undefined,
    () => {},
    async () => assert.fail(),
    () => {},
  );
  assert.deepEqual(aborted.failed, [0]);
  assert.deepEqual(aborted.attempts, [1, 0, 0, 0, 0]);
});
test("No specialists can return a one-call solo answer", async () => {
  const c = blank();
  await drive(
    roster(profiles.slice(0, 1), "default", "2+3?", "en"),
    c,
    undefined,
    () => {},
    async () => ({
      route: "solo",
      answer: "5",
      subjects: [],
      title: "Sum",
      steps: [],
    }),
    () => {},
  );
  assert.deepEqual(c.attempts, [1, 0, 0, 0, 0]);
  assert.equal(c.plan?.answer, "5");
});
test("Recorded WSL responses replay under current validation and data minimization rules", async () => {
  const calls = JSON.parse(
    readFileSync(
      new URL("./fixtures/coordination-trace.json", import.meta.url),
      "utf8",
    ),
  );
  const q = request.parse(calls[0].input);
  if (q.phase !== "plan") throw Error();
  const c = blank();
  const seen: string[] = [];
  await drive(
    q,
    c,
    undefined,
    () => {},
    async (data) => {
      const record = calls.find(
        (x: any) =>
          JSON.stringify(request.parse(x.input)) === JSON.stringify(data),
      );
      if (!record) throw Error();
      seen.push(data.phase);
      return record.output;
    },
    () => {},
  );
  assert.deepEqual(seen, ["plan", "work", "work", "work", "combine"]);
  assert.deepEqual(c.summary, calls[4].output);
});
