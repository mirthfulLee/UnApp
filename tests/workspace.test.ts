import { test } from "node:test";
import assert from "node:assert/strict";
import { active, blankWorkspace, openTask } from "../src/model.ts";
import { archive, historyOf, readKey, namedApp } from "../src/workspace.ts";
import {
  inputs,
  localDiscovery,
  outputs,
  startDiscovery,
} from "../src/discover.ts";
import { parseRepositories } from "../bridge/discovery.ts";
import { interpret } from "../src/command.ts";
test("clean state and reversible archive, including a first local list", () => {
  const state = blankWorkspace();
  assert.deepEqual(state.tasks, []);
  assert.deepEqual(state.events, []);
  const next = interpret(state, "新建旅行清单：机票、护照", true);
  assert.equal(next.tasks.length, 1);
  const t = active(next);
  t.pin = { kind: "app" };
  t.alias = "Trip";
  assert.equal(namedApp(next, "Open trip")?.id, t.id);
  assert.equal(namedApp(next, "Open tri"), undefined);
  t.input = "not sent";
  t.pin = { kind: "task" };
  archive(next);
  assert.equal(next.active, "");
  openTask(next, historyOf(next)[0].id);
  assert.equal(active(next).input, "not sent");
  assert.deepEqual(active(next).pin, { kind: "task" });
  assert.equal(historyOf(next).length, 0);
});
test("refresh consent follows only the exact tool, arguments and mode", () => {
  const s = blankWorkspace();
  for (const view of ["shop", "web", "nav", "repos"] as const) {
    startDiscovery(s, view);
    const t = active(s);
    assert.ok(t.kind === "discover");
    t.live.query = "ai-agents";
    if (view === "nav") {
      assert.equal(readKey(t), undefined);
      continue;
    }
    const key = readKey(t);
    assert.ok(key);
    t.live.query = "python";
    assert.notEqual(key, readKey(t));
    t.mode = "mock";
    t.mock.query = "ai-agents";
    assert.notEqual(key, readKey(t));
  }
});
test("GitHub contracts: bounded inputs, source data only, no URLs or private/partial records", () => {
  assert.equal(
    localDiscovery("关注 GitHub 热门 Agent 项目")?.query,
    "ai-agents",
  );
  assert.equal(localDiscovery("Popular GitHub topic:rust")?.query, "rust");
  assert.throws(() => inputs.repositories.parse({ topic: "foo&private=true" }));
  assert.throws(() =>
    inputs.repositories.parse({ topic: "foo", url: "https://example.org" }),
  );
  const row = {
    full_name: "a/b",
    language: "Go",
    description: "Public",
    private: false,
    archived: false,
    stargazers_count: 10,
    forks_count: 5,
    pushed_at: "2026-12-15T00:00:00Z",
  };
  const data = { incomplete_results: false, items: [row] };
  assert.equal(parseRepositories(data).items[0].stars, 10);
  assert.throws(() => parseRepositories({ ...data, incomplete_results: true }));
  for (const patch of [
    { private: true },
    { archived: true },
    { full_name: "https://evil/" },
  ])
    assert.throws(() =>
      parseRepositories({ ...data, items: [{ ...row, ...patch }] }),
    );
  assert.throws(() =>
    outputs.repositories.parse({
      ...parseRepositories(data),
      url: "http://untrusted",
    }),
  );
});

import { forRun, commitRun } from "../src/queue.ts";
import { context } from "../src/intents.ts";
test("multiline command only, and concurrent user changes cannot be overwritten", () => {
  const live = interpret(blankWorkspace(), "Create a trip list: book", true);
  const job = {
    id: crypto.randomUUID(),
    source: live.active,
    text: "first\nsecond",
    mode: "codex" as const,
  };
  const base = forRun(live, job);
  assert.equal(context(base, "codex", job.text, false).text, job.text);
  assert.throws(() => context(base, "codex", "first\u0000second", false));
  const changed = structuredClone(base);
  active(changed).title = "stale";
  active(live).title = "user";
  assert.throws(() => commitRun(live, base, changed, job));
  assert.equal(active(live).title, "user");
});
