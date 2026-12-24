import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { bind, type Parameters } from "../src/blueprints.ts";
import { observe } from "../src/personal.ts";
import { preview } from "../src/intents.ts";
import { active, blankWorkspace } from "../src/model.ts";
import { install, tree } from "../src/studio.ts";
import { applyPatch, undoPatch } from "../src/studioPatch.ts";
import { clearTemplates, remember, route, scopeKey } from "../src/templates.ts";
import {
  applyChoices,
  choicesKey,
  clearLearning,
  choiceScope,
  combinations,
  observeChoice,
  readChoices,
  resetChoices,
  saveChoices,
  type ChoiceApp,
} from "../src/uiChoices.ts";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  });
});
function fresh(
  subject: Parameters["subject"],
  params: Partial<Parameters> = {},
  text = "",
  lane: "personal" | "demo" = "demo",
) {
  const s = blankWorkspace();
  install(s, bind({ subject, ...params }), "Local", undefined, text, lane);
  const task = active(s) as ChoiceApp;
  applyChoices(task, text, s.personal[lane]);
  return task;
}
const layout = (task: ChoiceApp) => task.layout ?? tree(task).spec.layout;

test("Independent scene and component choices refine broad defaults and explicit slots survive", () => {
  saveChoices((s) => {
    s.defaults = { density: "compact", layout: "table" };
  });
  const original = choiceScope();
  const a = fresh("reading");
  observeChoice(a, "layout", "cards");
  observeChoice(a, "layout", "table");
  observeChoice(a, "layout", "cards");
  observeChoice(a, "metricsSpacing", "comfortable");
  assert.deepEqual(choiceScope(), original);
  const b = fresh("course");
  assert.equal(layout(b), "table");
  observeChoice(b, "layout", "卡片");
  observeChoice(b, "metricsSpacing", "comfortable");
  observeChoice(b, "recordsSpacing", "compact");
  const project = fresh("project");
  assert.equal(layout(project), "cards");
  assert.equal(project.density, "compact");
  assert.equal(project.metricsSpacing, "comfortable");
  assert.equal(project.recordsSpacing, undefined);
  assert.equal(layout(fresh("travel")), "table");
  assert.equal(layout(fresh("project", { chart: false })), "table");
  assert.equal(layout(fresh("project", {}, "", "personal")), "table");
  const requested = fresh(
    "project",
    { layout: "table" },
    "Build a project tracker in table layout",
  );
  assert.equal(layout(requested), "table");
  assert.equal(requested.metricsSpacing, "comfortable");
  saveChoices((s) => {
    s.defaults.density = "comfortable";
  });
  observeChoice(a, "recordsSpacing", "compact");
  const next = fresh("project");
  assert.equal(layout(next), "cards");
  assert.equal(next.density, "comfortable");
  assert.equal(next.recordsSpacing, "compact");
  assert.equal(next.metricsSpacing, "comfortable");
  assert.equal(fresh("travel").recordsSpacing, undefined);
  const zh = fresh("project", { layout: "table" }, "表格布局");
  assert.equal(layout(zh), "table");
  assert.equal(zh.recordsSpacing, "compact");
});

test("Pause, resume, reset and clear are scoped and reversible without touching app content", () => {
  saveChoices((s) => {
    s.defaults = { density: "compact", layout: "cards" };
  });
  const a = fresh("home"),
    b = fresh("travel");
  for (const t of [a, b]) {
    t.layout = "table";
    observeChoice(t, "layout", "table");
  }
  const learned = fresh("event");
  assert.equal(learned.layout, "table");
  saveChoices((s) => {
    s.paused = true;
  });
  const frozen = store.get(choicesKey);
  observeChoice(a, "layout", "cards");
  assert.equal(store.get(choicesKey), frozen);
  assert.equal(fresh("event").layout, "cards");
  saveChoices((s) => {
    s.paused = false;
  });
  assert.equal(fresh("event").layout, "table");
  a.input = "Synthetic draft";
  a.rows = [{ id: crypto.randomUUID(), values: { memo: "Synthetic record" } }];
  a.pin = { kind: "app" };
  a.search = "Synthetic";
  const copy = structuredClone(a);
  applyChoices(a, "");
  assert.deepEqual(a, copy);
  resetChoices(b);
  assert.equal(fresh("event").layout, "cards");
  observeChoice(b, "layout", "table");
  saveChoices((s) => {
    s.samples = [];
  });
  assert.equal(fresh("event").layout, "cards");
  assert.equal(readChoices().defaults.density, "compact");
  assert.deepEqual(a, copy);
  assert.equal(learned.layout, "table");
  resetChoices(a);
  assert.equal(layout(a), "cards");
  assert.deepEqual(a.rows, copy.rows);
  assert.equal(a.input, copy.input);
  assert.equal(a.search, copy.search);
  assert.deepEqual(a.pin, copy.pin);
  assert.deepEqual(a.surface, copy.surface);
});

test("Cache misses on changed defaults and learned rules, hits reapply choices without transferring data", async () => {
  const s = blankWorkspace();
  const request = "Create another reading tracker";
  const key = () => scopeKey(s, "demo");
  async function cached(hit: boolean) {
    const plan = (await route(s, "demo", request))!;
    assert.equal(plan.hit, hit);
    s.goal = request;
    const t = active(preview(s, plan.intent!, true, "Local").next) as ChoiceApp;
    await remember(plan, plan.intent!, new AbortController().signal);
    return t;
  }
  const before = await key();
  await cached(false);
  await cached(true);
  saveChoices((s) => {
    s.defaults = { layout: "table" };
  });
  assert.notEqual(await key(), before);
  const a = await cached(false);
  assert.equal(layout(a), "table");
  observeChoice(a, "layout", "cards");
  const b = await cached(true);
  observeChoice(b, "layout", "cards");
  const c = await cached(false);
  assert.equal(layout(c), "cards");
  assert.equal(layout(await cached(true)), "cards");
  clearTemplates();
  assert.equal(layout(await cached(false)), "cards");
  saveChoices((s) => {
    s.samples = [];
  });
  assert.equal(layout(await cached(false)), "table");
});

test("App edits, undo and manual overrides are independent of template specs", () => {
  saveChoices((s) => {
    s.defaults = { layout: "table", density: "compact" };
  });
  const task = fresh("reading");
  assert.equal(tree(task).spec.layout, "cards");
  assert.equal(layout(task), "table");
  applyPatch(task, {
    action: "patch",
    ops: [{ op: "layout", value: "cards" }],
  });
  assert.equal(layout(task), "cards");
  undoPatch(task);
  assert.equal(layout(task), "table");
  assert.equal(task.density, "compact");
});

test("Bounded samples omit identifiers, user content, arbitrary values and filters, and malformed storage fails closed", () => {
  for (let i = 0; i < 52; i++) {
    const t = fresh("reading");
    t.input = "Should never persist";
    t.rows = [{ id: "Synthetic", values: { book: "Sentinel" } }];
    observeChoice(t, "filter:state", "Sensitive");
    observeChoice(t, "layout", "cards");
    observeChoice(t, "metricsSpacing", "arbitrary");
    assert.ok(!store.get(choicesKey)!.includes(t.id));
  }
  assert.equal(readChoices().samples.length, 48);
  assert.doesNotMatch(
    store.get(choicesKey)!,
    /Sentinel|Synthetic|Should|arbitrary|Sensitive|filter|reading|book/i,
  );
  assert.equal(combinations(readChoices()).length, 1);
  store.set(
    choicesKey,
    '{"paused":false,"defaults":{"layout":"<script>"},"samples":[]}',
  );
  assert.equal(readChoices().paused, true);
  assert.equal(layout(fresh("home")), "table");
  assert.equal(store.get(choicesKey)?.includes("<script>"), true);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw Error("blocked");
    },
  });
  assert.equal(readChoices().paused, true);
  assert.equal(
    saveChoices((s) => {
      s.paused = false;
    }),
    false,
  );
});

test("A recent component choice never promotes an older record layout vote", () => {
  const apps = ["reading", "course", "reading", "course"].map((subject) =>
    fresh(subject as Parameters["subject"]),
  );
  apps.forEach((a, i) => observeChoice(a, "layout", i < 2 ? "cards" : "table"));
  assert.equal(layout(fresh("project")), "table");
  for (const a of apps.slice(0, 2)) observeChoice(a, "chartSpacing", "compact");
  const latest = fresh("project");
  assert.equal(layout(latest), "table");
  assert.equal(latest.chartSpacing, "compact");
});

test("Pausing or clearing prevents automatic same-scene replay but retains older history", () => {
  const s = blankWorkspace();
  const m = s.personal.demo;
  const spec = bind({ subject: "reading" });
  const make = () => {
    install(s, spec, "Local");
    const task = active(s) as ChoiceApp;
    applyChoices(task, "", m);
    return task;
  };
  saveChoices((s) => {
    s.defaults.layout = "cards";
  });
  for (let i = 0; i < 2; i++) {
    const task = make();
    observe(m, task.scope!, "layout", "表格", task.title, task.id);
    observeChoice(task, "layout", "table");
  }
  const before = structuredClone(m);
  assert.equal(layout(make()), "table");
  saveChoices((s) => {
    s.paused = true;
  });
  assert.equal(layout(make()), "cards");
  saveChoices((s) => {
    s.paused = false;
  });
  assert.equal(layout(make()), "table");
  saveChoices(clearLearning);
  assert.equal(layout(make()), "cards");
  assert.deepEqual(m, before);
});

test("Unconfigured P0 profiles and single votes retain the original hash scope", () => {
  assert.equal(choiceScope(), null);
  observeChoice(fresh("reading"), "layout", "table");
  assert.equal(choiceScope(), null);
  saveChoices((s) => {
    s.paused = true;
  });
  assert.notEqual(choiceScope(), null);
  saveChoices((s) => {
    s.paused = false;
  });
  assert.equal(choiceScope(), null);
  saveChoices(clearLearning);
  assert.notEqual(choiceScope(), null);
});
