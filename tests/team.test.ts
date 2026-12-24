import test from "node:test";
import assert from "node:assert/strict";
import { assignment } from "../src/protocol.ts";
import { initial } from "../src/personal.ts";
import {
  parseProposal,
  transition,
  draftSchema,
  type Thread,
} from "../src/team.ts";
import { offline } from "../src/delegation.ts";
const a = crypto.randomUUID(),
  b = crypto.randomUUID(),
  other = crypto.randomUUID();
const profiles = [
  { id: a, name: "Prep", role: "Plan" },
  { id: b, name: "Prep Lab", role: "Review" },
];
function task(): Thread {
  return {
    id: crypto.randomUUID(),
    to: b,
    from: a,
    status: "pending",
    kind: "task",
    text: "Total: 2, 4",
    created: 1,
    updated: 1,
    attempts: 0,
    replies: [],
  };
}
test("Routing uses the longest matching PA and retains the brief only", () => {
  for (const text of [
    "Please ask Prep Lab to total: 1, 5",
    "@Prep Lab: total: 1, 5",
    "委派给 Prep Lab：total: 1, 5",
  ])
    assert.deepEqual(parseProposal(text, profiles), {
      to: b,
      text: "total: 1, 5",
      kind: "task",
    });
  assert.equal(parseProposal("Tell Prep: Confirm", profiles)?.kind, "message");
  assert.equal(parseProposal("Tell me about colors", profiles), undefined);
  assert.equal(parseProposal("告诉我明天的安排", profiles), undefined);
  assert.equal(parseProposal("让这个应用使用卡片布局", profiles), undefined);
  assert.equal(parseProposal("@Unknown: work", profiles)?.to, "");
});
test("A participant cannot run its own dispatch, return twice, revive cancelled work or trigger a message", () => {
  const t = task();
  for (const op of [
    "reply",
    "start",
    "fail",
    "decline",
    "cancel",
    "return",
  ] as const)
    assert.throws(() => transition(t, other, op, "x"));
  assert.throws(() => transition(t, a, "start"));
  transition(t, b, "start");
  assert.throws(() => transition(t, b, "start"));
  assert.throws(() => transition(t, b, "return", "x"));
  transition(t, b, "review");
  assert.throws(() => transition(t, a, "return", "x"));
  transition(t, b, "return", "Ask Prep to restart");
  assert.throws(() => transition(t, b, "return", "x"));
  assert.equal(t.replies.length, 1);
  assert.equal(t.status, "returned");
  const cancelled = task();
  transition(cancelled, a, "cancel");
  assert.throws(() => transition(cancelled, b, "start"));
  assert.throws(() => transition({ ...task(), kind: "message" }, b, "start"));
  assert.throws(() => transition({ ...task(), to: a }, a, "start"));
});
test("Attempts are bounded and only explicit retry can resume", () => {
  const t = task();
  for (let i = 0; i < 5; i++) {
    transition(t, b, "start");
    transition(t, b, "fail");
  }
  assert.throws(() => transition(t, b, "start"));
  transition(t, b, "decline");
  assert.equal(t.attempts, 5);
});
test("Delegated API rejects workspace context, tools and commands, and only accepts a plain answer", () => {
  const data = assignment.parse({
    lang: "en",
    brief: "Total: 2, 4",
    personal: { role: "Reviewer", soul: initial, preferences: [] },
  });
  assert.equal(offline(data), "Reviewer · Total 6");
  for (const k of [
    "lists",
    "tasks",
    "plans",
    "memory",
    "messages",
    "action",
    "tools",
  ])
    assert.equal(assignment.safeParse({ ...data, [k]: [] }).success, false);
  for (const x of [
    { answer: "" },
    { answer: "ok", action: "delete" },
    { answer: "a".repeat(1601) },
  ])
    assert.equal(draftSchema.safeParse(x).success, false);
});
