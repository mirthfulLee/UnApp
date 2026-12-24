import { z } from "zod/v4";
import { currentId, readDirectory } from "./identity.ts";
import { english } from "./catalog.ts";
import { lang, local, tr } from "./i18n.ts";
import { classify, collecting } from "./reflection.ts";
import {
  emptyEvolution,
  evolution,
  fromChoices,
  fromPreference,
  phrases,
  purge,
} from "./evolution.ts";

export const lane = z.enum(["demo", "personal"]);
export type Lane = z.infer<typeof lane>;
export const words = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const soul = z.strictObject({
  identity: words(60),
  tone: words(48),
  principles: words(300),
});
export type Soul = z.infer<typeof soul>;

const defaultSoul = (t: (k: string) => string): Soul => ({
  identity: t("个人任务助手"),
  tone: t("简洁、友好"),
  principles: t("明确不确定性，优先尊重当前指令。"),
});
export const initial = defaultSoul(tr);
const defaults = [defaultSoul((k) => k), defaultSoul((k) => english[k])];
export const standardSoul = (s: Soul) =>
  defaults.some(
    (d) =>
      s.identity === d.identity && s.tone === d.tone && s.principles === d.principles,
  );

const scope = words(180);
export const keyNames = {
  style: "表达",
  habit: "习惯",
  rule: "行为偏好",
  layout: "布局",
  order: "排序",
  buffer: "提前分钟",
};
const key = z.union([
  z.enum(["style", "habit", "rule", "layout", "order", "buffer"]),
  z.string().regex(/^filter:[a-z]\w{0,29}$/),
]);
export const uiKey = (k: string) => !["style", "habit", "rule"].includes(k);
export const keyName = (k: string) =>
  tr(keyNames[k as keyof typeof keyNames] ?? "筛选 ·") +
  (k.startsWith("filter:") ? " " + k.slice(7) : "");

const choice = z.strictObject({ scope, key, value: words(96) });
const observation = choice.extend({ at: z.iso.datetime(), origin: words(64) });
const event = observation.extend({
  fresh: z.literal(true).optional(),
  task: z.uuid().optional(),
});
export const preference = observation.extend({
  id: z.uuid(),
  state: z.enum(["pending", "confirmed"]),
  source: z.enum(["explicit", "observed", "corrected"]),
  evidence: z.array(z.iso.datetime()).max(5),
});
export type Preference = z.infer<typeof preference>;
export const memory = z.strictObject({
  soul,
  evolution: evolution.default(emptyEvolution),
  paused: z.boolean(),
  events: z.array(event).max(60),
  prefs: z.array(preference).max(120),
});
export type Memory = z.infer<typeof memory>;

export const blank = (): Memory => ({
  soul: { ...initial },
  evolution: emptyEvolution(),
  paused: false,
  events: [],
  prefs: [],
});
export const same = (
  a: { scope: string; key: string },
  b: { scope: string; key: string },
) => a.scope === b.scope && a.key === b.key;

const OVERRIDE_RE: Record<string, RegExp> = {
  titles: /标题|前缀|命名|应用名|名称|title|nam|suffix|prefix/i,
  fields: /字段|列名|表头|标签|指标|field|column|label/i,
  voice: /回答|表达|语气|顺序|措辞|说明|tone|voice|response|answer/i,
  visual: /布局|卡片|表格|排序|列表|table|card|sort|layout/i,
  tone: /语气|风格|简洁|详细|正式|简短|tone|formal|concise|brief|friendly|detailed/i,
  prefix: /命名|标题|前缀|开头|title|name|prefix/i,
  structure: /结论|分点|段落|依据|顺序|回答|bullet|answer|reason|conclusion|paragraph/i,
  layout: /布局|卡片|表格|列表|layout|card|table/i,
  order: /排序|优先展示|高价|低价|耗时|录入|升序|降序|order|sort/i,
  buffer: /提前|缓冲|early|buffer/i,
};

export function manualOverride(m: Memory, k: string) {
  const re = OVERRIDE_RE[k];
  if (!re) return false;
  if (
    (k === "voice" || k === "tone") &&
    !["简洁、友好", "Concise and friendly"].includes(m.soul.tone)
  )
    return true;
  return re.test(m.soul.principles);
}

export function effective(m: Memory, scene: string, k: string, explicit?: string) {
  if (explicit !== undefined) return { value: explicit, why: "当前指令" };
  for (const sc of [scene, "全局"]) {
    const p = m.prefs.find(
      (x) => x.state === "confirmed" && x.key === k && x.scope === sc,
    );
    if (p) return { value: p.value, why: sc, id: p.id };
  }
  const rule = m.evolution.current.find(
    (x) => x.scope === scene && x.key === k && uiKey(k),
  );
  if (rule && !manualOverride(m, k))
    return { value: rule.value, why: "演化人格", id: rule.id };
}

export function forget(m: Memory, id: string) {
  const p = m.prefs.find((x) => x.id === id);
  if (!p) return;
  purge(m, p);
  m.events = m.events.filter((x) => !same(p, x));
  m.prefs = m.prefs.filter(
    (x) =>
      x.id !== id && !(p.state === "confirmed" && same(p, x) && x.state === "pending"),
  );
}

export function resetUI(m: Memory) {
  purge(m);
  m.events = m.events.filter((x) => !uiKey(x.key));
  m.prefs = m.prefs.filter((x) => !uiKey(x.key));
}

export function confirm(
  m: Memory,
  item: Pick<Preference, "scope" | "key" | "value">,
  id?: string,
) {
  const old = m.prefs.find((p) => p.id === id);
  const p = preference.parse({
    ...item,
    id: id ?? crypto.randomUUID(),
    at: new Date().toISOString(),
    state: "confirmed",
    origin: old?.origin ?? "手动填写",
    source: !old ? "explicit" : old.value === item.value ? old.source : "corrected",
    evidence: old?.evidence ?? [],
  });
  if (
    m.prefs.some(
      (x) =>
        same(x, p) &&
        x.state === "confirmed" &&
        x.value === p.value &&
        (!old || x.id === old.id),
    )
  )
    return;
  const next = [p, ...m.prefs.filter((x) => x.id !== p.id && !same(x, p))].slice(0, 120);
  const prior = m.evolution.current.filter((x) =>
    m.prefs.some((prev) => prev.id === x.pref && same(prev, p)),
  );
  for (const prev of m.prefs) if (!next.includes(prev)) purge(m, prev);
  m.prefs = next;
  fromPreference(m, p, prior);
  m.events = m.events.filter((e) => !same(e, p));
}

export function observe(
  m: Memory,
  sc: string,
  k: string,
  value: string,
  origin: string,
  task?: string,
) {
  if (m.paused || !value) return;
  const parsed = event.safeParse({
    scope: sc,
    key: k,
    value,
    origin,
    at: new Date().toISOString(),
  });
  if (!parsed.success) return;
  const e = parsed.data;
  if (m.prefs.some((p) => same(e, p) && p.state === "confirmed" && p.value === value)) {
    m.events = m.events.filter((x) => !same(e, x));
    m.prefs = m.prefs.filter((p) => !same(e, p) || p.state === "confirmed");
    return;
  }
  const ref = task && collecting(m) && z.uuid().safeParse(task).success ? { task } : {};
  m.events = [
    m.evolution.paused ? e : { ...e, ...ref, fresh: true as const },
    ...m.events,
  ].slice(0, 60);
  const hits = m.events.filter((x) => same(e, x) && x.value === value);
  if (hits.length < 2) return;
  const old = m.prefs.find((p) => same(p, e) && p.state === "pending");
  if (!old && m.prefs.length >= 120) return;
  m.prefs = [
    {
      ...e,
      id: old?.id ?? crypto.randomUUID(),
      state: "pending",
      source: "observed",
      evidence: hits.slice(0, 5).map((x) => x.at),
    },
    ...m.prefs.filter((p) => p.id !== old?.id),
  ];
  fromChoices(m, m.prefs[0]);
}

export function suggested(m: Memory) {
  const picks = m.prefs.filter(
    (p) => p.scope === "全局" && p.state === "confirmed" && !uiKey(p.key),
  );
  const notes = picks
    .filter((p) => p.key !== "style" && !m.soul.principles.includes(p.value))
    .map((p) => p.value);
  return {
    ...m.soul,
    tone: picks.find((p) => p.key === "style")?.value.slice(0, 48) ?? m.soul.tone,
    principles: [m.soul.principles, ...notes].join("；").slice(0, 300),
  };
}

export const personalContext = z.strictObject({
  role: words(96).optional(),
  soul,
  preferences: z.array(z.strictObject({ key: words(16), value: words(96) })).max(3),
});

export function effectiveSoul(m: Memory, sc = "全局") {
  const base = { ...m.soul };
  const active = m.evolution.current.filter(
    (x) => (x.scope === "全局" || x.scope === sc) && !manualOverride(m, x.key),
  );
  const tone = active.find((x) => x.key === "tone");
  if (tone) base.tone = tr(tone.value);
  for (const x of active) {
    const note =
      x.detail && x.value
        ? x.value.replace(/[。.]$/, "") + local(". ", "。")
        : x.key === "prefix"
          ? tr("动态应用标题默认以「") + x.value + tr("」开头。")
          : x.key === "structure"
            ? tr(x.value) + local(". ", "。")
            : x.key === "layout" || x.key === "order"
              ? tr("本场景新建时默认") +
                keyName(x.key) +
                tr("：") +
                tr(x.value) +
                tr("。")
              : "";
    if (note && base.principles.length + note.length <= 300)
      base.principles +=
        (lang === "en" && base.principles.length + note.length < 300 ? " " : "") + note;
  }
  return soul.parse(base);
}

export function projection(m: Memory, sc: string) {
  let directory: ReturnType<typeof readDirectory> | undefined;
  try {
    directory = readDirectory();
  } catch {}
  const role = directory?.profiles.find((p) => p.id === currentId)?.role;
  return {
    ...(role && (currentId !== "default" || role !== "Personal assistant")
      ? { role }
      : {}),
    soul: effectiveSoul(m, sc),
    preferences: (["style", "habit", "rule"] as const).flatMap((k) => {
      const p = effective(m, sc, k);
      if (p?.id && m.evolution.muted.includes(p.id)) return [];
      if (
        p?.why === "全局" &&
        m.evolution.current.some((x) => x.detail && x.key === classify(p.value))
      )
        return [];
      if (
        p?.why === "全局" &&
        phrases(p.value).some(
          (signal) =>
            manualOverride(m, signal.key) ||
            m.evolution.current.some(
              (x) => x.key === signal.key && (x.source === "直接反馈" || x.pref !== p.id),
            ),
        )
      )
        return [];
      const value = p?.value ?? directory?.shared[k];
      return value ? [{ key: keyName(k), value }] : [];
    }),
  };
}
