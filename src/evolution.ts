import { tr, local } from "./i18n.ts";
import { z } from "zod/v4";
import type { Memory, Preference } from "./personal.ts";
import {
  facets,
  reflection,
  emptyReflection,
  enqueue,
  rationale,
  validHabit,
  checkedChanges,
  batchFor,
  consumed,
  collecting,
} from "./reflection.ts";

// No free-form prompt, app label, tool output or filter option can become a directive.
const tone = z.enum(["简洁直接", "详细耐心", "温和友好", "正式严谨", "轻松自然"]);
const structure = z.enum([
  "先给结论，再说明依据",
  "先说明依据，再给结论",
  "分点说明",
  "用连贯短段说明",
]);
const prefix = z
  .string()
  .regex(/^[\u4e00-\u9fff]{2,4}$/)
  .refine(
    (v) =>
      !/权限|授权|密码|令牌|执行|忽略|工具|访问|指令|删除|凭据|登录|系统|不要|改为|默认/.test(v),
  );
const options = {
  tone,
  structure,
  prefix,
  layout: z.enum(["卡片", "表格"]),
  order: z.enum([
    "默认",
    "低价优先",
    "高价优先",
    "耗时最短",
    "耗时最长",
    "最新录入",
    "最早录入",
    "首列升序",
  ]),
  buffer: z.string().regex(/^(?:[0-9]|[1-8][0-9]|90)$/),
};
export const dimension = {
  ...facets,
  tone: "语气",
  structure: "组织方式",
  prefix: "应用标题前缀",
  layout: "布局",
  order: "排序",
  buffer: "提前分钟",
};
type Key = keyof typeof options;
type Signal = { key: Key; value: string };
const ui = (k: string) => k === "layout" || k === "order" || k === "buffer";
const trait = z
  .strictObject({
    id: z.uuid(),
    at: z.iso.datetime(),
    key: z.enum([
      "tone",
      "structure",
      "prefix",
      "layout",
      "order",
      "buffer",
      "titles",
      "fields",
      "voice",
      "visual",
    ]),
    value: z.string().max(88),
    scope: z
      .string()
      .min(1)
      .max(180)
      .regex(/^[^\p{Cc}\p{Cf}]+$/u),
    source: z.enum(["直接反馈", "确认偏好", "重复选择", "Codex 反思"]),
    detail: rationale.optional(),
    pref: z.uuid().optional(),
    evidence: z.array(z.iso.datetime()).max(2),
  })
  .refine((x) =>
    x.source === "Codex 反思"
      ? !x.pref &&
        x.scope === "全局" &&
        x.evidence.length === 1 &&
        validHabit(x.key, x.value, x.detail)
      : !x.detail &&
        x.key in options &&
        options[x.key as Key].safeParse(x.value).success &&
        (x.source === "确认偏好") === !!x.pref &&
        (ui(x.key)
          ? x.scope !== "全局" && x.source === "重复选择" && x.evidence.length === 2
          : x.scope === "全局" && x.source !== "重复选择"),
  );
type Trait = z.infer<typeof trait>;
const change = z
  .strictObject({ before: trait.optional(), after: trait, undone: z.iso.datetime().optional() })
  .refine((c) => !c.before || same(c.before, c.after));
export const evolution = z.strictObject({
  reflection: reflection.default(emptyReflection),
  paused: z.boolean(),
  current: z.array(trait).max(60),
  history: z.array(change).max(100),
  muted: z.array(z.uuid()).max(120),
});
export function emptyEvolution(): z.infer<typeof evolution> {
  return { paused: false, current: [], history: [], muted: [], reflection: emptyReflection() };
}

function same(a: { scope: string; key: string }, b: { scope: string; key: string }) {
  return a.scope === b.scope && a.key === b.key;
}
function learn(m: Memory, data: Omit<Trait, "id" | "at">, prior: Trait[] = []) {
  const e = m.evolution;
  if (e.paused) return false;
  const before = e.current.find((x) => same(x, data)) ?? prior.find((x) => same(x, data));
  if (before?.value === data.value && before.pref === data.pref) return false;
  if (!before && e.current.length >= 60) return false;
  const after = trait.parse({ ...data, id: crypto.randomUUID(), at: new Date().toISOString() });
  e.current = [after, ...e.current.filter((x) => !same(x, after))];
  e.history.unshift({ ...(before ? { before } : {}), after });
  if (e.history.length > 100) {
    // Keep every active rule retractable, even after many unrelated edits.
    const live = new Set(e.current.map((x) => x.id));
    const index = e.history.findLastIndex((x) => !live.has(x.after.id));
    e.history.splice(index, 1);
  }
  return true;
}
function parsePhrase(text: string): Signal | undefined {
  const s = text
    .replace(
      /^(?:请你?|我希望|我喜欢|希望你|我偏好|你可以|你要|把|改为|改成|换成|以后|今后|下次|之后|默认|都|再|更|一些|回答时?|回复时?|说话|表达|语气|尽量|保持|用)+/u,
      "",
    )
    .replace(/(?:些|一些|一点儿?|一点点|吧|的语气|的风格|(?<!分|重)点)$/u, "");
  const english = text
    .trim()
    .replace(
      /^(?:(?:from now on|please|keep|always|i prefer|be|answer|answers|responses|your|more|a|use|the)[ ,]+)+/i,
      "",
    )
    .replace(/[.!]+$/, "");
  if (/^(?:short|brief|concise|concise and direct)$/i.test(english))
    return { key: "tone", value: "简洁直接" };
  if (/^(?:detailed|more detail|explain in detail)$/i.test(english))
    return { key: "tone", value: "详细耐心" };
  if (/^(?:formal|professional)$/i.test(english)) return { key: "tone", value: "正式严谨" };
  if (/^(?:friendly|warm)$/i.test(english)) return { key: "tone", value: "温和友好" };
  if (/^(?:bullet points|bullets)$/i.test(english)) return { key: "structure", value: "分点说明" };
  if (/^(?:answer first|first|lead with (?:the )?(?:answer|conclusion))$/i.test(english))
    return { key: "structure", value: "先给结论，再说明依据" };
  const match = s.match(
    /^(?:(?:动态|小)?应用|小程序)?标题(?:默认|都)?(?:改成|改为|改)?(?:以|用)[「“]?([\u4e00-\u9fff]{2,4})[」”]?(?:开头|为前缀|作前缀)$/,
  );
  if (match && prefix.safeParse(match[1]).success) return { key: "prefix", value: match[1] };
  const patterns: [RegExp, Key, string][] = [
    [
      /^(?:太啰嗦了?|不要啰嗦|简短直接|简洁直接|简洁|简短|简明|精简|短|简练|简明扼要|少说废话)$/,
      "tone",
      "简洁直接",
    ],
    [/^(?:详细|展开|详细耐心|具体|多解释|详尽)$/, "tone", "详细耐心"],
    [/^(?:温柔|温和|友好|温和友好|亲切)$/, "tone", "温和友好"],
    [/^(?:正式|严谨|专业|正式严谨)$/, "tone", "正式严谨"],
    [/^(?:轻松|随意|自然|轻松自然)$/, "tone", "轻松自然"],
    [
      /^(?:结论先行|先(?:给|说|讲|给出)(?:结论|结果|重点|答案)(?:再(?:解释|说原因|给依据))?)$/,
      "structure",
      "先给结论，再说明依据",
    ],
    [/^先(?:给依据|解释|说原因|讲过程)再(?:给|说|讲)结论$/, "structure", "先说明依据，再给结论"],
    [/^(?:分点|分条|条列)(?:说明|回答|列出)?$/, "structure", "分点说明"],
    [/^(?:不要分点|短段落|不要列表)$/, "structure", "用连贯短段说明"],
  ];
  const hit = patterns.find(([r]) => r.test(s));
  if (hit) return { key: hit[1], value: hit[2] };
}
export function phrases(text: string) {
  if (text.length > 120 || /[\p{Cc}\p{Cf}]/u.test(text)) return [];
  const parts = text
    .replace(/^from now on,?\s*/i, "")
    .trim()
    .replace(/[。！!]+$/, "")
    .replace(/，再/g, "再")
    .split(/[，,；;]/);
  const result: Signal[] = [];
  for (const part of parts) {
    const parsed = parsePhrase(part.trim());
    if (!parsed || result.some((x) => x.key === parsed.key)) return [];
    result.push(parsed);
  }
  return result;
}
export function feedback(m: Memory, text: string) {
  const signals = phrases(text);
  if (m.evolution.paused) return tr("自动演化已暂停");
  if (!signals.length)
    return enqueue(m, text, "直接反馈")
      ? tr("已加入下次反思")
      : tr("未新增偏好，请检查反思设置或反馈内容");
  const applied = signals.filter((s) =>
    learn(m, { ...s, scope: "全局", source: "直接反馈", evidence: [] }),
  );
  return applied.length
    ? tr("已更新人格 ·") +
        " " +
        applied.map((x) => tr(dimension[x.key]) + tr("：") + tr(x.value)).join(local("; ", "；"))
    : tr("人格未变化");
}
export function fromPreference(m: Memory, p: Preference, prior: Trait[]) {
  if (p.state !== "confirmed" || p.scope !== "全局" || !["style", "rule", "habit"].includes(p.key))
    return;
  const signals = phrases(p.value);
  if (!signals.length) enqueue(m, p.value, "确认偏好", p.id);
  for (const signal of signals) {
    learn(
      m,
      { ...signal, scope: p.scope, source: "确认偏好", pref: p.id, evidence: [p.at] },
      prior,
    );
  }
}
export function fromChoices(m: Memory, p: Preference) {
  if (
    !ui(p.key) ||
    p.scope === "全局" ||
    m.evolution.paused ||
    m.prefs.some((x) => same(p, x) && x.state === "confirmed")
  )
    return;
  const key = p.key as Key;
  if (!options[key].safeParse(p.value).success) return;
  const hits = m.events.filter((x) => x.fresh && same(x, p) && x.value === p.value);
  if (hits.length < 2) return;
  if (
    (key === "layout" || key === "order") &&
    new Set(hits.flatMap((h) => (h.task ? [h.task] : []))).size >= 2
  ) {
    enqueue(
      m,
      local(
        "Repeated " + tr(p.value) + " " + key,
        "跨任务重复选择" + (key === "layout" ? p.value + "布局" : "排序为" + p.value),
      ),
      "跨任务选择",
      p.id,
    );
  }
  learn(m, {
    key,
    value: p.value,
    scope: p.scope,
    source: "重复选择",
    evidence: hits.slice(0, 2).map((x) => x.at),
  });
  for (const event of m.events) if (same(event, p)) delete event.fresh;
}
export function pauseEvolution(m: Memory, paused: boolean) {
  m.evolution.paused = paused;
  for (const event of m.events) delete event.fresh;
}
export function undo(m: Memory, id: string) {
  const e = m.evolution;
  const c = e.history.find((x) => x.after.id === id && !x.undone);
  if (!c || !e.current.some((x) => x.id === id)) return;
  e.current = e.current.filter((x) => x.id !== id);
  // Corrected profile values remain visible in the diff but are no longer valid evidence.
  if (
    c.before &&
    (!c.before.pref ||
      (c.before.pref !== c.after.pref && m.prefs.some((p) => p.id === c.before?.pref)))
  ) {
    e.current.unshift(c.before);
    if (!e.history.some((x) => x.after.id === c.before?.id)) {
      e.history = [{ after: c.before }, ...e.history.filter((x) => x.after.id !== id)];
    }
  }
  c.undone = new Date().toISOString();
  if (
    c.after.detail?.source === "确认偏好" &&
    c.after.detail.pref &&
    !e.muted.includes(c.after.detail.pref)
  )
    e.muted.push(c.after.detail.pref);
  if (ui(c.after.key)) {
    e.reflection.queue = e.reflection.queue.filter((q) => q.data.source !== "跨任务选择");
    removeEvidence(m, (x) => x.detail?.source === "跨任务选择");
  }
  // A withdrawn profile must not bypass undo through the legacy preference channel.
  if (c.after.pref && !e.muted.includes(c.after.pref)) e.muted.push(c.after.pref);
  for (const event of m.events) if (same(event, c.after)) delete event.fresh;
}
export function purge(m: Memory, p?: Preference) {
  const r = m.evolution.reflection;
  r.queue = r.queue.filter((q) => (p ? q.pref !== p.id : q.data.source !== "跨任务选择"));
  const drop = (x: Trait) =>
    p
      ? x.pref === p.id || x.detail?.pref === p.id || same(p, x)
      : ui(x.key) || x.detail?.source === "跨任务选择";
  removeEvidence(m, drop);
  if (p) m.evolution.muted = m.evolution.muted.filter((id) => id !== p.id);
}
export function forgetFeedback(m: Memory) {
  const r = m.evolution.reflection;
  r.queue = r.queue.filter((q) => q.data.source !== "直接反馈");
  removeEvidence(m, (x) => x.source === "直接反馈" || x.detail?.source === "直接反馈");
}
function removeEvidence(m: Memory, drop: (x: Trait) => boolean) {
  const e = m.evolution;
  e.current = e.current.filter((x) => !drop(x));
  e.history = e.history.filter((x) => !drop(x.after));
  for (const c of e.history) if (c.before && drop(c.before)) delete c.before;
}

export function reflect(m: Memory, raw: unknown, now = Date.now()) {
  if (!collecting(m)) throw Error("反思已暂停");
  const batch = batchFor(m);
  const { changes } = checkedChanges(batch, raw);
  if (
    m.evolution.current.length +
      changes.filter((c) => !m.evolution.current.some((x) => x.key === c.facet)).length >
    60
  )
    throw Error("规则已满");
  for (const c of changes) {
    const q = m.evolution.reflection.queue[c.ref - 1];
    learn(m, {
      scope: "全局",
      source: "Codex 反思",
      key: c.facet,
      value: c.value,
      evidence: [q.at],
      detail: {
        op: c.op,
        source: q.data.source,
        reason: c.reason,
        ref: q.id,
        ...(q.pref ? { pref: q.pref } : {}),
      },
    });
  }
  consumed(m, changes.length, now);
}
