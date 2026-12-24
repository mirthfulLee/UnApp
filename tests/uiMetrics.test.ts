import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  beginUi,
  startModelUi,
  markUi,
  modelUi,
  finishUi,
  usageHeader,
  readUi,
  sumUi,
  clearUi,
} from "../src/uiMetrics.ts";

const store = new Map<string, string>();
const key = "personal-agent.ui-metrics.1";
beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });
  store.clear();
  clearUi();
});
const measured = {
  input_tokens: 123,
  output_tokens: 45,
  cached_input_tokens: 87,
};
const event = (usage: unknown) =>
  JSON.stringify({ type: "turn.completed", usage });
test("CLI usage is numeric, single-turn and allowlisted", () => {
  const output =
    '{"type":"item.completed","item":{"text":"private"}}\n' +
    event({ ...measured, extra: "private" });
  assert.deepEqual(JSON.parse(usageHeader(output)), measured);
  for (const data of [
    "",
    "invalid",
    event(measured) + "\n" + event(measured),
    event(undefined),
    event({ input_tokens: 100 }),
    event({ ...measured, input_tokens: "0" }),
    event({ ...measured, output_tokens: -1 }),
    event({ ...measured, cached_input_tokens: 124 }),
    event({ ...measured, input_tokens: 2 ** 60 }),
  ])
    assert.equal(usageHeader(data), "unknown");
});
test("overlapping requests keep independent non-overlapping stage totals", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  beginUi("one");
  now = 3;
  markUi("one", "route");
  now = 4;
  beginUi("two");
  markUi("two", "render");
  now = 8;
  markUi("one", "model");
  modelUi("one", JSON.stringify(measured));
  now = 12;
  finishUi("two", "cache");
  finishUi("two", "cache");
  now = 25;
  markUi("one", "apply");
  now = 28;
  markUi("one", "render");
  now = 37;
  finishUi("one", "model");
  const data = readUi()!;
  assert.deepEqual(data.model?.time, {
    queue: 3,
    route: 5,
    model: 17,
    apply: 3,
    render: 9,
  });
  assert.equal(data.cache?.time.render, 8);
  assert.equal(data.cache?.requests, 0);
  assert.equal(data.cache?.unknown, 0);
  const all = sumUi(data);
  assert.equal(all.operations, 2);
  assert.equal(all.input + all.output, 168);
  assert.equal(all.cached, 87);
});
test("lost responses and missing usage are unknown while preflight rejections are free", () => {
  beginUi("a");
  for (const header of [
    "none",
    null,
    "unknown",
    "{}",
    JSON.stringify({ input_tokens: 0, output_tokens: 0 }),
  ])
    modelUi("a", header);
  finishUi("a", "error");
  const all = sumUi(readUi()!);
  assert.equal(all.requests, 4);
  assert.equal(all.unknown, 3);
  assert.equal(all.missingCached, 1);
});
test("only aggregates persist, clear cannot resurrect a pending request or affect other keys", () => {
  store.set(key + ".other", "other PA");
  store.set("workspace", "state");
  for (let i = 0; i < 100; i++) {
    const id = "private" + i;
    beginUi(id);
    modelUi(id, JSON.stringify({ ...measured, extra: "private" }));
    finishUi(id, "model");
  }
  assert.equal(readUi()?.model?.operations, 100);
  assert.ok(store.get(key)!.length < 500);
  assert.doesNotMatch(store.get(key)!, /private/);
  beginUi("late");
  assert.equal(clearUi(), true);
  finishUi("late", "edit");
  assert.deepEqual(
    [...store],
    [
      [key + ".other", "other PA"],
      ["workspace", "state"],
    ],
  );
});
test("unknown shapes, malformed, full or unavailable storage do not break UI", () => {
  for (const value of [
    "{",
    '{"cache":{}}',
    '{"sensitive":1}',
    "x".repeat(10000),
  ]) {
    store.set(key, value);
    assert.deepEqual(readUi(), {});
  }
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        throw Error();
      },
    },
  });
  beginUi("a");
  finishUi("a", "reopen");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw Error();
    },
  });
  beginUi("b");
  finishUi("b", "edit");
  assert.equal(readUi(), null);
  assert.equal(clearUi(), false);
});

test("an interrupted request stays unknown even if the rejection arrives after finish", () => {
  beginUi("a");
  startModelUi("a");
  startModelUi("a");
  startModelUi("a");
  modelUi("a", "none");
  modelUi("a", JSON.stringify(measured));
  finishUi("a", "error");
  modelUi("a", null);
  const all = sumUi(readUi()!);
  assert.equal(all.requests, 2);
  assert.equal(all.unknown, 1);
  assert.equal(all.input, 123);
});
