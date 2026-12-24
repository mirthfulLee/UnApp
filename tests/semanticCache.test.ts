import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  semanticLookup,
  rememberSemantic,
  clearSemanticCache,
} from "../src/semanticCache.ts";
import { nearest } from "../src/semanticCache/embedding.ts";
import { parseTemplate, bind } from "../src/blueprints.ts";
import { positive, negative } from "./semanticCacheCases.ts";
import { route, remember, clearTemplates, scopeKey } from "../src/templates.ts";
import { active, blankWorkspace } from "../src/model.ts";
import { tree } from "../src/studio.ts";
import {
  choicesKey,
  saveChoices,
  observeChoice,
  type ChoiceApp,
} from "../src/uiChoices.ts";
import { initialDirectory, directoryKey } from "../src/identity.ts";
import { preview } from "../src/intents.ts";

const key = "personal-agent.semantic.1";
const p0 = "personal-agent.templates.2";
const scope = "c".repeat(64);
const signal = new AbortController().signal;
const store = new Map<string, string>();
const sample = "Help me track my reading progress";
const lookup = (s = sample) => semanticLookup(s, scope, signal);
const seed = () =>
  rememberSemantic("synthetic secret", scope, {
    subject: "reading",
    layout: "table",
  });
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

test("No seed, unavailable decoder, abort or unavailable storage all degrade to a miss", async (t) => {
  assert.equal(await lookup(), undefined);
  seed();
  const decoder = t.mock.method(globalThis, "atob", () => {
    throw Error("offline");
  });
  assert.equal(await lookup(), undefined);
  decoder.mock.restore();
  assert.ok(await lookup());
  assert.equal(
    await semanticLookup(sample, scope, AbortSignal.abort()),
    undefined,
  );
  t.mock.method(localStorage, "getItem", () => {
    throw Error("storage blocked");
  });
  t.mock.method(localStorage, "setItem", () => {
    throw Error("quota");
  });
  t.mock.method(localStorage, "removeItem", () => {
    throw Error("storage blocked");
  });
  assert.equal(await lookup(), undefined);
  seed();
  clearSemanticCache();
});
test("EN and ZH paraphrases outside P0 use only slots from this request", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () => {
    throw Error("no network");
  });
  seed();
  assert.equal(await lookup("Track my travel expenses"), undefined);
  rememberSemantic("never stored", scope, {
    subject: "home",
    ceiling: 123456,
    chart: false,
  });
  for (const [text, params] of positive) {
    assert.equal(parseTemplate(text), undefined, text);
    const hit = await lookup(text);
    assert.ok(hit, text);
    assert.deepEqual(hit.params, params, text);
    assert.deepEqual(Object.keys(hit).sort(), ["params", "score"]);
    assert.ok(hit.score >= 0.7 && hit.score <= 1);
    assert.deepEqual(bind(hit.params), bind(params));
  }
  assert.doesNotMatch(
    store.get(key)!,
    /secret|never|123456|home|reading|chart|layout|table|token|vector/,
  );
  assert.equal(network.mock.callCount(), 0);
});
test("High cosine is insufficient for opens, negation, actions, changed semantics and unsafe slots", async () => {
  seed();
  rememberSemantic("", scope, { subject: "event" });
  assert.ok(nearest("Track my reading progress and email my boss").score > 0.8);
  for (const text of negative)
    assert.equal(await lookup(text), undefined, text);
});
test("PA scope, revision, corruption, clear and capacity are enforced", async () => {
  seed();
  assert.equal(await semanticLookup(sample, "d".repeat(64), signal), undefined);
  const raw = store.get(key)!;
  const first = JSON.parse(raw)[0];
  for (const bad of [
    "{",
    JSON.stringify([{ ...first, revision: 0 }]),
    JSON.stringify([{ ...first, rows: [] }]),
    JSON.stringify(Array(25).fill(first)),
  ]) {
    store.set(key, bad);
    assert.equal(await lookup(), undefined);
  }
  store.set(key, raw);
  for (let i = 0; i < 24; i++)
    rememberSemantic("", String(i).padStart(64, "0"), { subject: "course" });
  assert.equal(JSON.parse(store.get(key)!).length, 24);
  assert.equal(await lookup(), undefined);
  clearSemanticCache();
  assert.equal(store.has(key), false);
});
async function workspace() {
  const state = blankWorkspace();
  const plan = (await route(state, "codex", "Create a reading tracker"))!;
  const next = preview(state, plan.intent!, true).next;
  const old = active(next);
  assert.equal(old.kind, "mini");
  old.intentKey = plan.hash;
  old.intentSignature = await remember(plan, plan.intent!, signal);
  old.rows.push({
    id: crypto.randomUUID(),
    values: { book: "synthetic sentinel" },
  });
  old.pin = { kind: "app" };
  old.input = "preserve draft";
  return { next, old };
}
test("Integrated semantic hits create clean surfaces, preserving P0 exact reopen, records, pin and draft", async () => {
  const { next, old } = await workspace();
  const saved = structuredClone(old);
  assert.equal(
    (await route(next, "codex", "Make a reading tracker"))?.existing?.id,
    old.id,
  );
  for (const text of [
    sample,
    "帮我追踪课程进度",
    "Set up a tracker for my project progress",
  ]) {
    const hit = await route(next, "codex", text);
    assert.ok(hit?.semantic && hit.hit, text);
    assert.equal(hit.existing, undefined);
    assert.equal(hit.hash, "");
    const fresh = active(preview(next, hit.intent!, true).next);
    assert.equal(fresh.kind, "mini");
    assert.notEqual(fresh.id, old.id);
    assert.deepEqual(fresh.rows, []);
    assert.equal(fresh.input, "");
    assert.equal(fresh.pin, undefined);
    assert.deepEqual(old, saved);
  }
  clearTemplates();
  assert.equal(store.has(key), false);
  assert.equal((await route(next, "codex", sample))?.intent, undefined);
  assert.deepEqual(old, saved);
});
test("Rebind with learned scene and component choices while preserving an explicit layout", async () => {
  const state = blankWorkspace();
  const create = async (text: string, semantic: boolean) => {
    state.goal = text;
    const plan = (await route(state, "demo", text))!;
    assert.equal(!!plan.semantic, semantic, text);
    if (!semantic) await remember(plan, plan.intent!, signal);
    const fresh = active(preview(state, plan.intent!, true, "本地演示").next);
    assert.equal(fresh.kind, "mini");
    return fresh as ChoiceApp;
  };
  saveChoices((s) => {
    s.defaults = { layout: "table", density: "compact" };
  });
  for (let n = 0; n < 2; n++) {
    const reading = await create("Create a reading tracker", false);
    observeChoice(reading, "layout", "cards");
    observeChoice(reading, "recordsSpacing", "comfortable");
    observeChoice(reading, "metricsSpacing", "compact");
  }
  // The new effective preference invalidates the old scope. Seed again.
  assert.equal((await route(state, "demo", sample))?.semantic, undefined);
  await create("Create a reading tracker", false);
  await create("Create a home budget", false);
  const reading = await create(sample, true);
  assert.equal(reading.layout, "cards");
  assert.equal(reading.density, "compact");
  assert.equal(reading.recordsSpacing, "comfortable");
  assert.equal(reading.metricsSpacing, "compact");
  const table = await create("Track my reading progress in table view", true);
  assert.equal(table.layout ?? tree(table).spec.layout, "table");
  assert.equal(table.recordsSpacing, "comfortable");
  const budget = await create("帮我管理家庭开销", true);
  assert.equal(budget.layout ?? tree(budget).spec.layout, "table");
  assert.equal(budget.recordsSpacing, undefined);
});
test("A verified P0 custom exact hit predates and outranks a semantic candidate", async () => {
  const state = blankWorkspace();
  const legacy = (await route(state, "codex", sample))!;
  assert.equal(legacy.kind, "exact");
  const intent = {
    action: "design" as const,
    spec: { ...bind({ subject: "reading" }), title: "Synthetic custom" },
  };
  const next = preview(state, intent, true, "Codex").next;
  const old = active(next);
  old.intentKey = legacy.hash;
  old.intentSignature = await remember(legacy, intent, signal);
  assert.ok(old.intentSignature);
  const builtin = (await route(next, "codex", "Create a reading tracker"))!;
  await remember(builtin, builtin.intent!, signal);
  assert.ok(await semanticLookup(sample, legacy.scope, signal));
  const reopened = await route(next, "codex", sample);
  assert.equal(reopened?.existing?.id, old.id);
  assert.equal(reopened?.semantic, undefined);
});
test("A semantic index cannot bypass the original recipe, permissions, mode or effective appearance", async () => {
  const { next } = await workspace();
  const raw = store.get(p0)!;
  const first = JSON.parse(raw)[0];
  const miss = async () =>
    assert.equal((await route(next, "codex", sample))?.intent, undefined);
  for (const patch of [
    { rev: 1 },
    { signature: "0".repeat(64) },
    { recipe: { ...first.recipe, revision: 2 } },
    { recipe: { ...first.recipe, nodes: ["chart"] } },
  ]) {
    store.set(p0, JSON.stringify([{ ...first, ...patch }]));
    await miss();
  }
  store.delete(p0);
  await miss();
  store.set(p0, raw);
  assert.equal((await route(next, "demo", sample))?.intent, undefined);
  const initial = await scopeKey(next, "codex");
  assert.ok(
    saveChoices((s) => {
      s.defaults.density = "compact";
    }),
  );
  assert.notEqual(initial, await scopeKey(next, "codex"));
  await miss();
  store.delete(choicesKey);
  const changed = structuredClone(next);
  changed.personal.personal.soul.tone = "calm";
  assert.equal((await route(changed, "codex", sample))?.intent, undefined);
  Object.defineProperty(globalThis, "window", {
    value: {},
    configurable: true,
  });
  try {
    const d = initialDirectory();
    d.profiles[0].grants = ["budget"];
    store.set(directoryKey, JSON.stringify(d));
    await miss();
    d.profiles[0].id = crypto.randomUUID();
    store.set(directoryKey, JSON.stringify(d));
    await miss();
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
  assert.ok((await route(next, "codex", sample))?.semantic);
});
