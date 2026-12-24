import { z } from "zod/v4";
import { scoped } from "./identity.ts";

const count = z.int().nonnegative();
const usage = z
  .object({
    input_tokens: count,
    output_tokens: count,
    cached_input_tokens: count.optional(),
  })
  .refine((x) => (x.cached_input_tokens ?? 0) <= x.input_tokens);

export function usageHeader(output: string): string {
  let result: z.infer<typeof usage> | undefined;
  try {
    for (const line of output.trim().split("\n")) {
      if (!line.trim()) continue;
      const ev = JSON.parse(line);
      if (ev?.type !== "turn.completed") continue;
      if (result) return "unknown";
      result = usage.parse(ev.usage);
    }
  } catch {
    return "unknown";
  }
  return result ? JSON.stringify(result) : "unknown";
}

export const uiPaths = [
  "reopen",
  "cache",
  "semantic",
  "compose",
  "edit",
  "model",
  "demo",
  "error",
] as const;
export type UiPath = (typeof uiPaths)[number];
export const uiStages = ["queue", "route", "model", "apply", "render"] as const;
type Stage = (typeof uiStages)[number];

const ms = z.number().nonnegative();
const totals = z.strictObject({
  operations: count,
  requests: count,
  unknown: count,
  input: count,
  output: count,
  cached: count,
  missingCached: count,
  time: z.record(z.enum(uiStages), ms),
  firstOpMs: ms.optional(),
  firstOpCount: count.optional(),
  firstBindMs: ms.optional(),
  firstBindCount: count.optional(),
  commitMs: ms.optional(),
  commitCount: count.optional(),
  opCount: count.optional(),
});
const schema = z.partialRecord(z.enum(uiPaths), totals);
export type UiTotals = z.infer<typeof totals>;
type Totals = UiTotals;
type Summary = Partial<Record<UiPath, Totals>>;
type Pending = {
  outstanding: number;
  startedAt: number;
  since: number;
  stage: Stage;
  recorded: Set<string>;
  values: Totals;
};

const pending = new Map<string, Pending>();
const key = scoped("personal-agent.ui-metrics.1");
const event = "unapp-ui-metrics";
const baseKeys = [
  "operations",
  "requests",
  "unknown",
  "input",
  "output",
  "cached",
  "missingCached",
] as const;
const streamNumericKeys = [
  "firstOpMs",
  "firstOpCount",
  "firstBindMs",
  "firstBindCount",
  "commitMs",
  "commitCount",
  "opCount",
] as const;

const empty = (): Totals => ({
  operations: 0,
  requests: 0,
  unknown: 0,
  input: 0,
  output: 0,
  cached: 0,
  missingCached: 0,
  time: { queue: 0, route: 0, model: 0, apply: 0, render: 0 },
});

function add(a: Totals, b: Totals) {
  for (const k of baseKeys) a[k] += b[k];
  for (const k of uiStages) a.time[k] += b.time[k];
  for (const k of streamNumericKeys) {
    const av = a[k] ?? 0;
    const bv = b[k] ?? 0;
    if (av > 0 || bv > 0 || a[k] !== undefined || b[k] !== undefined) a[k] = av + bv;
  }
  return a;
}

export const sumUi = (summary: Summary) => Object.values(summary).reduce(add, empty());

export function readUi(): Summary | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > 8192) return {};
    const result = schema.safeParse(JSON.parse(raw));
    return result.success ? result.data : {};
  } catch (error) {
    return error instanceof SyntaxError ? {} : null;
  }
}

const notify = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(event));
};

export function subscribeUi(refresh: () => void) {
  const storage = (e: StorageEvent) => {
    if (!e.key || e.key === key) refresh();
  };
  window.addEventListener(event, refresh);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(event, refresh);
    window.removeEventListener("storage", storage);
  };
}

export function clearUi() {
  try {
    localStorage.removeItem(key);
    pending.clear();
    notify();
    return true;
  } catch {
    return false;
  }
}

export function beginUi(id: string) {
  if (pending.has(id)) return;
  if (pending.size >= 64) pending.delete(pending.keys().next().value!);
  const now = performance.now();
  pending.set(id, {
    outstanding: 0,
    startedAt: now,
    since: now,
    stage: "queue",
    recorded: new Set(),
    values: empty(),
  });
}

export function markUi(id: string, stage: Stage) {
  const row = pending.get(id);
  if (!row || !uiStages.includes(stage)) return;
  const now = performance.now();
  row.values.time[row.stage] += Math.max(0, now - row.since);
  row.stage = stage;
  row.since = now;
}

function markMilestone(
  id: string,
  msKey: "firstOpMs" | "firstBindMs" | "commitMs",
  countKey: "firstOpCount" | "firstBindCount" | "commitCount",
) {
  const row = pending.get(id);
  if (!row || row.recorded.has(msKey)) return;
  row.recorded.add(msKey);
  row.values[msKey] = Math.max(0, performance.now() - row.startedAt);
  row.values[countKey] = 1;
}

export const markFirstOpUi = (id: string) =>
  markMilestone(id, "firstOpMs", "firstOpCount");
export const markFirstBindUi = (id: string) =>
  markMilestone(id, "firstBindMs", "firstBindCount");
export const markCommitUi = (id: string) => markMilestone(id, "commitMs", "commitCount");

export function countOpUi(id: string, delta = 1) {
  const row = pending.get(id);
  if (row && delta > 0)
    row.values.opCount = (row.values.opCount ?? 0) + Math.trunc(delta);
}

export function startModelUi(id: string) {
  const row = pending.get(id);
  if (row) row.outstanding++;
}

export function modelUi(id: string, header: string | null) {
  const row = pending.get(id);
  if (!row) return;
  if (row.outstanding) row.outstanding--;
  if (header === "none") return;
  const v = row.values;
  v.requests++;
  try {
    const measured = usage.parse(JSON.parse(header ?? ""));
    v.input += measured.input_tokens;
    v.output += measured.output_tokens;
    if (measured.cached_input_tokens === undefined) v.missingCached++;
    else v.cached += measured.cached_input_tokens;
  } catch {
    v.unknown++;
  }
}

export function finishUi(id: string, path: UiPath) {
  const row = pending.get(id);
  if (!row) return;
  markUi(id, row.stage);
  pending.delete(id);
  if (!uiPaths.includes(path)) return;
  const summary = readUi();
  if (!summary) return;
  row.values.operations++;
  row.values.requests += row.outstanding;
  row.values.unknown += row.outstanding;
  summary[path] = add(summary[path] ?? empty(), row.values);
  try {
    localStorage.setItem(key, JSON.stringify(summary));
    notify();
  } catch {}
}
