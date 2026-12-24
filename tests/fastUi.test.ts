import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { route, scopeKey, remember, clearTemplates } from "../src/templates.ts";
import { bind, blueprint, parseTemplate } from "../src/blueprints.ts";
import {
  registry,
  checkComponent,
  renderNode,
  studioNodes,
  steps,
} from "../src/componentRegistry.ts";
import { active, blankWorkspace, iso } from "../src/model.ts";
import { preview } from "../src/intents.ts";
import { directoryKey, initialDirectory } from "../src/identity.ts";
import { tree } from "../src/studio.ts";
const store = new Map<string, string>();
const key = "personal-agent.templates.2";
beforeEach(() => {
  store.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });
});
test("Registry rejects unknown names, stale versions, invalid props and missing capabilities before dispatch", () => {
  assert.equal(Object.keys(registry).length, 11);
  for (const name of steps.options) {
    assert.throws(() => checkComponent(name, 1, {}, ["local"]));
  }
  assert.throws(() =>
    checkComponent("constructor" as "agenda", 1, {}, ["calendar"]),
  );
  assert.throws(() => checkComponent("agenda", 2, {}, ["calendar"]));
  assert.throws(() =>
    checkComponent("agenda", 1, { grant: "write" }, ["calendar"]),
  );
  assert.throws(() => checkComponent("routes", 1, { buffer: -1 }, ["map"]));
  assert.deepEqual(checkComponent("routes", 1, { buffer: 5 }, ["map"]), {
    buffer: 5,
  });
  assert.equal(renderNode("routes", { routes: () => 1 }), 1);
  assert.throws(() => renderNode("routes", {} as { routes: () => number }));
});
test("Structural slots bind bilingual subjects and limits, with no shared state or dropped suffix", () => {
  const shape = blueprint("progress");
  const a = bind({ subject: "reading" }, shape),
    b = bind({ subject: "project" }, shape);
  assert.notEqual(a.title, b.title);
  assert.notEqual(a.fields[0].label, b.fields[0].label);
  assert.deepEqual(studioNodes(a), studioNodes(b));
  assert.throws(() => bind({ subject: "travel" }, shape));
  assert.throws(() =>
    bind({ subject: "course" }, { ...shape, nodes: ["form"] }),
  );
  assert.throws(() => bind({ subject: "reading", ceiling: 3 }));
  assert.equal(parseTemplate("做一个旅行预算表上限500元")?.params.ceiling, 500);
  assert.equal(
    parseTemplate("Build a household budget without a chart")?.params.chart,
    false,
  );
  assert.equal(
    parseTemplate("Build a reading tracker and email the report"),
    undefined,
  );
  assert.equal(parseTemplate("Change the course tracker"), undefined);
  assert.equal(parseTemplate("Make a home budget of 0"), undefined);
});
async function seedCache() {
  const s = blankWorkspace();
  const plan = (await route(s, "codex", "Create a reading progress tracker"))!;
  const { next } = preview(s, plan.intent!, true);
  const t = active(next);
  t.intentKey = plan.hash;
  t.intentSignature = await remember(
    plan,
    plan.intent!,
    new AbortController().signal,
  );
  return { next, t };
}
test("Exact hits, synonyms, independent creation, safe rebind and archive don't transfer records or pins", async () => {
  const { next, t } = await seedCache();
  if (t.kind !== "mini") throw Error();
  t.rows.push({
    id: crypto.randomUUID(),
    values: { book: "synthetic sentinel" },
  });
  t.pin = { kind: "app" };
  t.input = "a draft";
  for (const text of [
    "Create a reading progress tracker",
    "make a reading tracker",
    "打开阅读进度管理应用",
  ])
    assert.equal((await route(next, "codex", text))?.existing?.id, t.id);
  for (const text of [
    "Create another reading tracker",
    "新建一个课程进度应用",
    "Make a project tracker in table layout",
  ]) {
    const plan = await route(next, "codex", text);
    assert.ok(plan?.hit);
    assert.equal(plan.existing, undefined);
    const fresh = active(preview(next, plan.intent!, true).next);
    assert.equal(fresh.kind, "mini");
    assert.deepEqual(fresh.rows, []);
    assert.equal(fresh.pin, undefined);
    assert.notEqual(fresh.id, t.id);
    assert.equal(fresh.input, "");
    assert.ok(tree(fresh).spec.progress);
  }
  assert.equal(
    await route(next, "codex", "Add a reading tracker to my list"),
    undefined,
  );
  assert.doesNotMatch(
    store.get(key)!,
    /sentinel|draft|reading|pin|grant|rows|query|Create/,
  );
  clearTemplates();
  assert.equal(store.has(key), false);
  assert.equal(
    (await route(next, "codex", "open " + t.title))?.existing?.id,
    t.id,
  );
  assert.equal(t.rows.length, 1);
});
test("Corrupt structure, stale dimensions, preference, grant, mode and date changes miss safely", async (t) => {
  const { next } = await seedCache();
  const raw = store.get(key)!;
  for (const property of [
    { rev: 1 },
    { scope: "0".repeat(64) },
    { signature: "0".repeat(64) },
    { recipe: { ...blueprint("progress"), nodes: ["save"] } },
    { grant: "write" },
  ]) {
    store.set(key, JSON.stringify([{ ...JSON.parse(raw)[0], ...property }]));
    const replacement = await route(
      next,
      "codex",
      "Create a reading progress tracker",
    );
    assert.ok(!replacement?.existing && !replacement?.hit);
  }
  store.set(key, raw);
  const scope = await scopeKey(next, "codex");
  assert.notEqual(scope, await scopeKey(next, "demo"));
  const changed = structuredClone(next);
  changed.personal.personal.soul.tone = "calm";
  assert.notEqual(scope, await scopeKey(changed, "codex"));
  assert.equal(
    (await route(changed, "codex", "Build a reading tracker"))?.intent,
    undefined,
  );
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {},
  });
  try {
    const d = initialDirectory();
    d.profiles[0].grants = ["risk"];
    store.set(directoryKey, JSON.stringify(d));
    assert.notEqual(scope, await scopeKey(next, "codex"));
    d.profiles[0].id = crypto.randomUUID();
    store.set(directoryKey, JSON.stringify(d));
    assert.equal(
      await route(next, "codex", "Build a reading tracker"),
      undefined,
    );
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date(iso() + "T12:00:00").getTime(),
  });
  t.mock.timers.tick(86400000);
  assert.notEqual(scope, await scopeKey(next, "codex"));
});
test("Exact discovery reconstitutes only original validated inputs, never a read permission or result", async () => {
  const s = blankWorkspace();
  const raw = "Search for secret-synthetic";
  const plan = (await route(s, "codex", raw))!;
  const intent = {
    action: "discover",
    view: "web",
    query: "secret-synthetic",
    destination: "",
    usd: null,
  } as const;
  const { next } = preview(s, intent, true);
  const t = active(next);
  assert.equal(t.kind, "discover");
  t.intentKey = plan.hash;
  t.intentSignature = await remember(
    plan,
    intent,
    new AbortController().signal,
  );
  t.archived = 1;
  assert.deepEqual((await route(next, "codex", raw))?.intent, intent);
  assert.doesNotMatch(
    store.get(key)!,
    /secret|destination|query|authorization|web/,
  );
  t.live.query = "changed";
  assert.equal((await route(next, "codex", raw))?.intent, undefined);
});
