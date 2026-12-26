import { z } from "zod/v4";
import { scoped } from "./identity.ts";
import type { Task } from "./model.ts";
import { effective, lane, type Memory } from "./personal.ts";
import { tree, type Mini } from "./studio.ts";
import { readWindowViewport, type ViewportClass } from "./ui/responsive.ts";

export const choicesKey = scoped("personal-agent.ui-choices.1");
const layout = z.enum(["cards", "table"]);
const density = z.enum(["compact", "comfortable"]);
const pappViewModeSchema = z.enum(["cards", "map", "shortlist"]);
const pappSortBySchema = z.enum(["recommended", "distance"]);
const pick = z.strictObject({
  layout: layout.optional(),
  density: density.optional(),
  metricsSpacing: density.optional(),
  recordsSpacing: density.optional(),
  chartSpacing: density.optional(),
  pappViewMode: pappViewModeSchema.optional(),
  pappSortBy: pappSortBySchema.optional(),
});
type Picked = z.infer<typeof pick>;
export type ChoiceApp = Mini & Task & Picked & { choiceToken?: string };
const shape = z.strictObject({
  lane,
  progress: z.boolean(),
  limit: z.boolean(),
  chart: z.boolean(),
  month: z.boolean(),
});
const sample = shape.extend({ token: z.uuid(), ...pick.shape });
const capacity = 48;
const viewportOverride = z.strictObject({
  layout: z.union([layout, z.literal("auto")]).optional(),
  density: z.union([density, z.literal("auto")]).optional(),
});
const schema = z.strictObject({
  defaults: pick.pick({ layout: true, density: true, pappViewMode: true, pappSortBy: true }),
  byViewport: z
    .strictObject({
      desktop: viewportOverride.optional(),
      tablet: viewportOverride.optional(),
      mobile: viewportOverride.optional(),
    })
    .optional(),
  paused: z.boolean(),
  clearedAt: z.iso.datetime().optional(),
  samples: z.array(sample).max(capacity),
});
export type Choices = z.infer<typeof schema>;
export type ViewportDefaults = {
  layout?: z.infer<typeof layout>;
  density?: z.infer<typeof density>;
  pappViewMode?: z.infer<typeof pappViewModeSchema>;
  pappSortBy?: z.infer<typeof pappSortBySchema>;
};
type Shape = z.infer<typeof shape>;
const empty = (): Choices => ({ defaults: {}, paused: false, samples: [] });

export function readChoices(): Choices {
  try {
    if (typeof window === "undefined" && typeof localStorage === "undefined")
      return empty();
    const raw = localStorage.getItem(choicesKey);
    return raw === null ? empty() : schema.parse(JSON.parse(raw));
  } catch {
    return { ...empty(), paused: true };
  }
}

type ChoicesListener = (state: Choices) => void;
const choicesListeners = new Set<ChoicesListener>();
export function onChoicesSaved(listener: ChoicesListener): () => void {
  choicesListeners.add(listener);
  return () => choicesListeners.delete(listener);
}

function writeChoicesRaw(validated: Choices) {
  if (typeof localStorage !== "undefined")
    localStorage.setItem(choicesKey, JSON.stringify(validated));
  if (typeof window !== "undefined") window.dispatchEvent(new Event(choicesKey));
}

export function hydrateChoices(raw: unknown): boolean {
  try {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return false;
    writeChoicesRaw(parsed.data);
    return true;
  } catch {
    return false;
  }
}

export function saveChoices(edit: (state: Choices) => void): boolean {
  try {
    const state = readChoices();
    edit(state);
    const validated = schema.parse(state);
    writeChoicesRaw(validated);
    for (const listener of choicesListeners) {
      try {
        listener(validated);
      } catch {
        /* ignore listener errors */
      }
    }
    return true;
  } catch {
    return false;
  }
}

function structure(task: ChoiceApp): Shape {
  const { spec } = tree(task);
  return {
    lane: task.lane ?? (task.source === "Codex" ? "personal" : "demo"),
    progress: !!spec.progress,
    limit: !!spec.limit,
    chart: !!spec.chart,
    month: !!spec.month,
  };
}
const signature = (s: Shape) =>
  [s.lane, +s.progress, +s.limit, +s.chart, +s.month].join(":");
const properties = pick.keyof().options;

export function combinations(state: Choices) {
  const votes = new Map<string, Set<string>>();
  const confirmed = new Map<string, Shape & Picked>();
  for (const s of state.samples) {
    const id = signature(s);
    for (const property of properties) {
      if (!s[property]) continue;
      const key = [id, property, s[property]].join(":");
      const seen = votes.get(key) ?? new Set<string>();
      votes.set(key, seen.add(s.token));
      if (seen.size !== 2) continue;
      const { lane, progress, limit, chart, month } = s;
      const rule = confirmed.get(id) ?? { lane, progress, limit, chart, month };
      if (!rule[property]) {
        Object.assign(rule, { [property]: s[property] });
        confirmed.set(id, rule);
      }
    }
  }
  return [...confirmed.values()].sort((a, b) => signature(a).localeCompare(signature(b)));
}

export function resolveDefaults(
  state: Choices,
  viewport: ViewportClass = readWindowViewport(),
): ViewportDefaults {
  const o = state.byViewport?.[viewport];
  const l = o?.layout === "auto" ? undefined : (o?.layout ?? state.defaults.layout);
  const d = o?.density === "auto" ? undefined : (o?.density ?? state.defaults.density);
  const vm = state.defaults.pappViewMode;
  const sb = state.defaults.pappSortBy;
  return {
    ...(l ? { layout: l } : {}),
    ...(d ? { density: d } : {}),
    ...(vm ? { pappViewMode: vm } : {}),
    ...(sb ? { pappSortBy: sb } : {}),
  };
}

export function savePAppPreference(
  key: "pappViewMode" | "pappSortBy",
  value: string,
): boolean {
  if (key === "pappViewMode" && !pappViewModeSchema.safeParse(value).success) return false;
  if (key === "pappSortBy" && !pappSortBySchema.safeParse(value).success) return false;
  return saveChoices((s) => {
    if (s.paused) return;
    if (key === "pappViewMode") {
      s.defaults.pappViewMode = value as z.infer<typeof pappViewModeSchema>;
    } else {
      s.defaults.pappSortBy = value as z.infer<typeof pappSortBySchema>;
    }
  });
}

function pruneViewportBuckets(state: Choices): void {
  if (!state.byViewport) return;
  for (const vp of ["desktop", "tablet", "mobile"] as const) {
    const b = state.byViewport[vp];
    if (b && !b.layout && !b.density) delete state.byViewport[vp];
  }
  if (!Object.keys(state.byViewport).length) delete state.byViewport;
}

const isValidDefault = (key: "layout" | "density", value: string) =>
  key === "layout"
    ? value === "cards" || value === "table"
    : value === "compact" || value === "comfortable";

export function setViewportDefault(
  state: Choices,
  viewport: ViewportClass,
  key: "layout" | "density",
  value: string,
): void {
  if (value !== "auto" && !isValidDefault(key, value)) return;
  if (viewport === "desktop") {
    if (value === "auto") delete state.defaults[key];
    else (state.defaults as Record<string, string>)[key] = value;
    if (state.byViewport?.desktop) {
      delete state.byViewport.desktop[key];
      pruneViewportBuckets(state);
    }
    return;
  }
  const bucket = ((state.byViewport ??= {})[viewport] ??= {});
  if (value === "auto") {
    if (state.defaults[key]) bucket[key] = "auto";
    else delete bucket[key];
  } else {
    (bucket as Record<string, string>)[key] = value;
  }
  pruneViewportBuckets(state);
}

export function resetViewportDefaults(state: Choices, viewport: ViewportClass): void {
  if (viewport === "desktop") {
    state.defaults = {};
    if (state.byViewport?.desktop) delete state.byViewport.desktop;
  } else if (state.defaults.layout || state.defaults.density) {
    (state.byViewport ??= {})[viewport] = {
      ...(state.defaults.layout ? { layout: "auto" } : {}),
      ...(state.defaults.density ? { density: "auto" } : {}),
    };
  } else if (state.byViewport?.[viewport]) {
    delete state.byViewport[viewport];
  }
  pruneViewportBuckets(state);
}

export function hasViewportOverride(state: Choices, viewport: ViewportClass): boolean {
  const b = state.byViewport?.[viewport];
  return Boolean(
    b?.layout ||
    b?.density ||
    (viewport === "desktop" && (state.defaults.layout || state.defaults.density)),
  );
}

export function choiceScope(viewport: ViewportClass = readWindowViewport()): unknown {
  const state = readChoices();
  const effectiveDefaults = resolveDefaults(state, viewport);
  const rules = state.paused ? [] : combinations(state);
  if (
    !effectiveDefaults.layout &&
    !effectiveDefaults.density &&
    !state.defaults.layout &&
    !state.defaults.density &&
    !state.byViewport &&
    !state.paused &&
    !state.clearedAt &&
    !rules.length
  )
    return null;
  return [
    1,
    viewport,
    effectiveDefaults,
    state.clearedAt,
    state.paused,
    rules.map((s) => [signature(s), ...properties.map((key) => s[key])]),
  ];
}

export function observeChoice(task: ChoiceApp, key: string, value: string): boolean {
  const state = readChoices();
  if (state.paused) return true;
  const property = properties.find((k) => k === key);
  if (!property) return true;
  const selected =
    key === "layout"
      ? layout.safeParse(value === "表格" ? "table" : value === "卡片" ? "cards" : value)
      : density.safeParse(value);
  if (!selected.success) return true;
  const group = structure(task);
  if (key === "chartSpacing" && !group.chart) return true;
  const token = (task.choiceToken ??= crypto.randomUUID());
  return saveChoices((s) => {
    if (s.paused) return;
    s.samples = [
      sample.parse({ ...group, token, [property]: selected.data }),
      ...s.samples.filter((x) => x.token !== token || !x[property]),
    ].slice(0, capacity);
  });
}

export function clearLearning(state: Choices) {
  state.samples = [];
  state.clearedAt = new Date().toISOString();
}

export function applyChoices(
  task: ChoiceApp,
  text: string,
  memory?: Memory,
  viewport: ViewportClass = readWindowViewport(),
): void {
  if (task.pin) return;
  const state = readChoices();
  const effectiveDefaults = resolveDefaults(state, viewport);
  const group = structure(task);
  const rule =
    state.paused || memory?.paused || memory?.evolution.paused
      ? undefined
      : combinations(state).find((x) => signature(x) === signature(group));
  if (!/卡片|表格|列表|\b(cards?|table|list)\b/i.test(text)) {
    const previous =
      memory && effective(memory, task.scope ?? "应用 · " + task.title, "layout");
    const auto =
      previous?.why === "演化人格" &&
      memory?.evolution.current.find((x) => x.id === previous.id);
    if (
      auto &&
      (state.paused ||
        (state.clearedAt && auto.evidence.some((at) => at <= state.clearedAt!)))
    )
      delete task.layout;
    if (!task.layout || previous?.why === "全局") {
      const next = rule?.layout ?? effectiveDefaults.layout;
      if (next) task.layout = next;
    }
  }
  const spacing = /紧凑|\bcompact\b/i.test(text)
    ? "compact"
    : /舒展|宽松|\b(comfortable|spacious)\b/i.test(text)
      ? "comfortable"
      : undefined;
  const resolved = spacing ?? rule?.density ?? effectiveDefaults.density;
  if (resolved && !task.density) task.density = resolved;
  if (!spacing) {
    for (const k of ["metricsSpacing", "recordsSpacing", "chartSpacing"] as const) {
      if (!task[k] && rule?.[k]) task[k] = rule[k];
    }
  }
}

export function resetChoices(
  task: ChoiceApp,
  viewport: ViewportClass = readWindowViewport(),
): boolean {
  const defaults = resolveDefaults(readChoices(), viewport);
  if (defaults.layout) task.layout = defaults.layout;
  else delete task.layout;
  if (defaults.density) task.density = defaults.density;
  else delete task.density;
  delete task.metricsSpacing;
  delete task.recordsSpacing;
  delete task.chartSpacing;
  if (!task.choiceToken) return true;
  const token = task.choiceToken;
  const ok = saveChoices((s) => {
    s.samples = s.samples.filter((x) => x.token !== token);
  });
  if (ok) delete task.choiceToken;
  return ok;
}
