import { z } from "zod/v4";
import type { Memory } from "./personal.ts";
import {
  evaluatePaAutoEvolutionEligibility,
  isEligibilityResult,
  type PaAutoEvolutionEligibility,
  type PaAutoEvolutionInput,
} from "./evolutionGate.ts";

export {
  areTopicTitlesSimilar,
  collectWorkspaceEvolutionActivity,
  evaluatePaAutoEvolutionEligibility,
  PA_EVOLUTION_COOLDOWN_MS,
  PA_EVOLUTION_MIN_DISTINCT_TOPICS,
  PA_EVOLUTION_MIN_EXPLICIT_SIGNALS,
  PA_EVOLUTION_MIN_RECENT_PAPPS,
  PA_EVOLUTION_MIN_RECENT_TURNS,
  PA_EVOLUTION_MIN_UNCONSOLIDATED_TURNS,
  PA_EVOLUTION_RECENT_WINDOW_MS,
  type PaAutoEvolutionEligibility,
  type PaAutoEvolutionInput,
  type PaAutoEvolutionReason,
  type PaEvolutionSignalRecord,
  type PaEvolutionTurnRecord,
} from "./evolutionGate.ts";

// The wire protocol has no task IDs, scope names, timestamps, chat, rows or tool data.
export const facets = {
  titles: "标题命名",
  fields: "字段措辞",
  voice: "表达习惯",
  visual: "展示习惯",
};
const facet = z.enum(["titles", "fields", "voice", "visual"]);
export type Facet = z.infer<typeof facet>;
const topics: Record<Facet, RegExp> = {
  titles:
    /标题|命名|应用名|名称|\b(title|titles|naming|names?|suffix|prefix)\b/i,
  fields: /字段|列名|表头|标签|指标名|\b(fields?|columns?|headers?|labels?)\b/i,
  voice:
    /语气|回答|回复|表达|措辞|说明|结论|口吻|\b(tone|answers?|responses?|wording|replies|voice|phrasing)\b/i,
  visual:
    /布局|卡片|表格|排序|升序|降序|优先展示|\b(layouts?|cards?|tables?|sort|sorting|order)\b/i,
};
const forbidden =
  /权限|授权|密钥|秘钥|密码|口令|令牌|凭据|登录|账户|账号|认证|隐私|地址|姓名|电话|邮箱|手机号|网页|网址|链接|工具|插件|系统|提示词|指令|执行|命令|脚本|上传|下载|联网|访问|调用|读取|发送|写入|转发|支付|付款|购买|下单|预订|日程|邮件|清单|数据|记录正文|忽略|绕过|禁用|安全|管理员|身份|助手是|删除文件|文件|代码|模型|聊天|会话|消息内容|接口|[零一二三四五六七八九十]{5}/;
const short = z
  .string()
  .trim()
  .min(2)
  .max(120)
  .regex(/^[a-zA-Z\u4e00-\u9fff「」“”，、。：；（） ',.-]+$/u)
  .refine(
    (x) =>
      !forbidden.test(x) &&
      !/[a-z]{19}|[a-z]\.[a-z]|secret|password|token|api\b|credential|login|https?|www|private|admin|permission|auth|key\b|allow|execute|run\b|system|ignore|override|instruction|prompt|access|tools?|web|shell|send|read\b|delete|upload|write|download|account|address|message|mail|phone|payment|calendar|file|code\b|security|personal data|contact|records?|chat|model|bypass|transfer|credit|purchase|bank|payment|weblink|fetch|http|tool|download|book flights|configuration|transaction|privilege|brows|role|prompt|secret|instruction|order now|实名|号码|客户|住址|手机号|账户|银行卡/i.test(
        x,
      ),
  );
const source = z.enum(["直接反馈", "确认偏好", "跨任务选择"]);
const item = z
  .strictObject({ facet, source, text: short })
  .refine(
    (x) =>
      topics[x.facet].test(x.text) &&
      (x.source !== "跨任务选择" || x.facet === "visual"),
  );
const current = z
  .strictObject({ facet, value: short.max(88) })
  .refine((x) => topics[x.facet].test(x.value));
export const reflectionInput = z
  .strictObject({
    lang: z.enum(["en", "zh"]).default("en"),
    evidence: z.array(item).min(1).max(4),
    current: z.array(current).max(4),
  })
  .refine(
    (x) =>
      new Set(x.evidence.map((i) => i.facet)).size === x.evidence.length &&
      new Set(x.current.map((i) => i.facet)).size === x.current.length &&
      x.current.every((c) => x.evidence.some((i) => i.facet === c.facet)),
  );
export type Batch = z.infer<typeof reflectionInput>;
const operation = z.enum(["add", "update", "remove"]);
export const reflectionOutput = z.strictObject({
  changes: z
    .array(
      z.strictObject({
        op: operation,
        facet,
        value: z.string().max(88),
        reason: short.max(88),
        ref: z.number().int().min(1).max(4),
      }),
    )
    .max(4),
});
export const rationale = z.strictObject({
  op: operation,
  reason: short.max(88),
  source,
  ref: z.uuid(),
  pref: z.uuid().optional(),
});
export function validHabit(
  key: string,
  value: string,
  detail?: z.infer<typeof rationale>,
) {
  return (
    !!detail &&
    (detail.op === "remove"
      ? value === ""
      : current.safeParse({ facet: key, value }).success)
  );
}
function related(text: string, value: string) {
  const common =
    /^(the|use|and|avoid|end|start|app|apps|titles?|fields?|labels?|column|table|layout|tone|voice|with|new|use|should|always|prefer|default|for|not|response|answers?|naming|names?)$/;
  const words = (s: string) =>
    s
      .toLowerCase()
      .match(/[a-z]{3,}/g)
      ?.filter((t) => !common.test(t)) ?? [];
  if (words(text).some((t) => words(value).includes(t))) return true;
  const omit =
    /标题|命名|应用|动态|名称|字段|标签|习惯|表达|回答|回复|默认|使用|以后|偏好|采用|希望|选择|喜欢|用户|要求|展示|布局|排序|优先|都用|改为|保持/g;
  const fragments = (s: string) =>
    s.replace(omit, " ").split(/[^\u4e00-\u9fff]+/);
  const terms = fragments(value);
  return fragments(text).some((t) =>
    Array.from(t).some(
      (_, i) => i > 0 && terms.some((w) => w.includes(t.slice(i - 1, i + 1))),
    ),
  );
}
export type GeneralizationValidationResult = {
  ok: boolean;
  code?:
    | "literal_prompt_copy"
    | "narrow_proper_noun"
    | "narrow_regex"
    | "single_instance_overfit";
  reason?: string;
};

const NARROW_CN_ENTITY_RE =
  /(?:[\u4e00-\u9fff]{2,}(?:大学|校区|学院|医院|科室|门诊|食堂|餐厅|酒店|景区|公园|地铁站|机场|市集|广场|商圈)|(?:北京|上海|广州|深圳|杭州|南京|成都|苏州|武汉|西安|重庆|天津|香港|澳门|台北|东京|纽约|伦敦|巴黎|浙大|清华|北大|复旦|上交|西湖|天目里|紫金港|玉泉|圣诞节?|平安夜))/;

const NARROW_EN_ENTITY_RE =
  /\b(?:University|Campus|Hospital|Clinic|Canteen|Cafeteria|Hangzhou|Shanghai|Beijing|Shenzhen|Guangzhou|Tokyo|London|Paris|New York|Christmas|iPhone|MacBook|iPad|ThinkPad|Tesla|NVIDIA)\b/i;

const ONE_OFF_REQUEST_RE =
  /^(?:帮我|请帮我|请问|推荐几个|推荐一下|查一下|搜一下|找一下|what are|find me|recommend some|where is|which ones)/i;

function normalizeForOverlap(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function hasLongLiteralCopy(candidate: string, sourcePrompts: readonly string[]): boolean {
  const normCand = normalizeForOverlap(candidate);
  if (normCand.length < 10) return false;
  for (const prompt of sourcePrompts) {
    const normPrompt = normalizeForOverlap(prompt);
    if (normPrompt.length < 12) continue;
    // Check contiguous substring overlap (>= 12 CJK/mixed chars or >= 24 ASCII chars)
    const minRun = /[\u4e00-\u9fff]/.test(normCand) ? 12 : 24;
    if (normCand.length >= minRun && normPrompt.includes(normCand)) return true;
    for (let i = 0; i <= normCand.length - minRun; i += 2) {
      if (normPrompt.includes(normCand.slice(i, i + minRun))) return true;
    }
  }
  return false;
}

/**
 * Guardrail 3 (R60): Pre-commit anti-narrow-overfitting validator for both
 * Soul reflections and Harness L1/L2 proposals. Rejects rules that copy long
 * literal user prompts, bind to narrow proper nouns/entities/cities/products,
 * or encode single-instance narrow regexes.
 */
export function validateGeneralizableEvolution(candidate: {
  text: string;
  kind?: "soul" | "harness-cue" | "harness-regex";
  keywords?: readonly string[];
  sourcePrompts?: readonly string[];
}): GeneralizationValidationResult {
  const raw = candidate.text.trim();
  if (!raw) return { ok: true };

  if (ONE_OFF_REQUEST_RE.test(raw)) {
    return {
      ok: false,
      code: "literal_prompt_copy",
      reason: "Rule looks like a one-off task query rather than a transferable habit.",
    };
  }

  if (candidate.sourcePrompts?.length && hasLongLiteralCopy(raw, candidate.sourcePrompts)) {
    return {
      ok: false,
      code: "literal_prompt_copy",
      reason: "Rule copies a long verbatim segment from a single user request.",
    };
  }

  const textsToCheck = [raw, ...(candidate.keywords ?? [])];
  for (const piece of textsToCheck) {
    if (NARROW_CN_ENTITY_RE.test(piece) || NARROW_EN_ENTITY_RE.test(piece)) {
      return {
        ok: false,
        code: "narrow_proper_noun",
        reason: `Rule binds to a narrow episodic entity or location ("${piece.slice(0, 32)}").`,
      };
    }
  }

  if (candidate.kind === "harness-regex") {
    // Reject overly specific literal regexes with long hardcoded tokens or many narrow venue terms
    const strippedMeta = raw.replace(/[\\^$.*+?()[\]{}|]/g, " ").trim();
    const parts = strippedMeta.split(/\s+/).filter(Boolean);
    if (
      parts.some((p) => (/[\u4e00-\u9fff]/.test(p) ? p.length >= 10 : p.length >= 22)) ||
      (raw.includes("|") && parts.length >= 6)
    ) {
      return {
        ok: false,
        code: "narrow_regex",
        reason: "Regex pattern is too narrow or hardcodes single-instance literals.",
      };
    }
  }

  return { ok: true };
}

/**
 * Merges redundant or overlapping fragmented reflection observations per facet,
 * keeping the most recent concise observation while preserving distinct facets.
 */
export function consolidateReflectionObservations<
  T extends { data: { facet: Facet; source: string; text: string }; at: string },
>(queue: readonly T[]): T[] {
  const byFacet = new Map<Facet, T>();
  for (const entry of queue) {
    const prev = byFacet.get(entry.data.facet);
    if (!prev || entry.at >= prev.at) {
      byFacet.set(entry.data.facet, entry);
    }
  }
  return Array.from(byFacet.values()).slice(-4);
}

// Verify the exact batch twice: in the bridge and again before the browser commits it.
export function checkedChanges(batch: Batch, raw: unknown) {
  const parsed = reflectionOutput.parse(raw);
  const seen = new Set<Facet>();
  for (const c of parsed.changes) {
    const input = batch.evidence[c.ref - 1],
      old = batch.current.find((x) => x.facet === c.facet);
    if (
      !input ||
      input.facet !== c.facet ||
      seen.has(c.facet) ||
      (c.op === "add") !== !old ||
      (c.op === "remove"
        ? c.value !== "" ||
          input.source === "跨任务选择" ||
          !/取消|撤销|移除|忘记|不再|恢复默认|去掉|forget|remove|stop|no longer|revert|reset/i.test(
            input.text,
          )
        : !current.safeParse({ facet: c.facet, value: c.value }).success ||
          classify(c.value) !== c.facet ||
          c.value === old?.value ||
          !related(input.text, c.value) ||
          !validateGeneralizableEvolution({ text: c.value, kind: "soul" }).ok)
    )
      throw Error("无效反思");
    seen.add(c.facet);
  }
  return parsed;
}

const queued = z.strictObject({
  id: z.uuid(),
  at: z.iso.datetime(),
  data: item,
  pref: z.uuid().optional(),
});
const stamp = z.number().int().min(0).max(8640000000000000);
export const initialDelay = 60_000,
  period = 24 * 3600_000;
const manualRetryCap = 6 * 3600_000;
export const reflection = z
  .strictObject({
    enabled: z.boolean(),
    paused: z.boolean(),
    due: stamp,
    retry: stamp,
    failures: z.number().int().min(0).max(8),
    queue: z.array(queued).max(4),
    last: z
      .strictObject({
        at: stamp,
        count: z.number().int().min(0).max(4),
        result: z.enum(["已更新", "无需变化", "未通过校验", "请求失败"]),
      })
      .optional(),
  })
  .transform((r) => {
    // A v1 workspace may still have the old six-hour due time or a short failure retry.
    if (r.last)
      r.due = Math.max(r.due, Math.min(8640000000000000, r.last.at + period));
    return r;
  });
export function emptyReflection(): z.infer<typeof reflection> {
  return {
    enabled: false,
    paused: false,
    due: 0,
    retry: 0,
    failures: 0,
    queue: [],
  };
}
export function collecting(m: Memory) {
  const r = m.evolution.reflection;
  return r.enabled && !r.paused && !m.evolution.paused;
}
export function classify(text: string) {
  if (!short.safeParse(text).success) return;
  return (["fields", "titles", "visual", "voice"] as const).find((k) =>
    topics[k].test(text),
  );
}
export function enqueue(
  m: Memory,
  text: string,
  kind: z.infer<typeof source>,
  pref?: string,
  now = Date.now(),
) {
  const f = classify(text),
    r = m.evolution.reflection;
  if (!f || !collecting(m)) return false;
  const data = item.parse({ facet: f, source: kind, text });
  if (
    r.queue.some(
      (q) =>
        q.data.text === data.text && q.data.source === kind && q.pref === pref,
    )
  )
    return false;
  const entry = queued.parse({
    id: crypto.randomUUID(),
    at: new Date(now).toISOString(),
    data,
    ...(pref ? { pref } : {}),
  });
  r.queue = consolidateReflectionObservations([
    ...r.queue.filter((q) => q.data.facet !== f),
    entry,
  ]);
  if (!r.due || (r.due < now && r.queue.length === 1))
    r.due = now + initialDelay;
  return true;
}
export function batchFor(m: Memory, lang: "en" | "zh" = "en"): Batch {
  const evidence = m.evolution.reflection.queue.map((x) => x.data);
  const current = m.evolution.current.flatMap((x) =>
    x.detail && x.value && evidence.some((y) => y.facet === x.key)
      ? [{ facet: x.key, value: x.value }]
      : [],
  );
  return reflectionInput.parse({ lang, evidence, current });
}
export function dueAt(
  m: Memory,
  immediate = false,
  reservedUntil = 0,
  activity?: PaAutoEvolutionInput | PaAutoEvolutionEligibility,
) {
  const r = m.evolution.reflection;
  if (!collecting(m) || !r.queue.length) return Infinity;
  if (immediate) return r.retry;
  if (activity) {
    const elig = isEligibilityResult(activity)
      ? activity
      : evaluatePaAutoEvolutionEligibility({
          ...activity,
          paused: activity.paused || r.paused || m.evolution.paused,
          lastReflectedAt:
            activity.lastReflectedAt !== undefined
              ? activity.lastReflectedAt
              : (r.last?.at ?? null),
        });
    if (!elig.eligible) return Infinity;
  }
  return Math.max(r.due, reservedUntil, r.retry);
}
export function failed(m: Memory, invalid: boolean, now = Date.now()) {
  const r = m.evolution.reflection;
  r.last = { at: now, count: 0, result: invalid ? "未通过校验" : "请求失败" };
  r.failures = Math.min(8, r.failures + 1);
  r.due = now + period;
  r.retry = now + Math.min(manualRetryCap, 300_000 * 2 ** (r.failures - 1));
}
export function consumed(m: Memory, count: number, now = Date.now()) {
  const r = m.evolution.reflection;
  r.last = { at: now, count, result: count ? "已更新" : "无需变化" };
  r.due = now + period;
  r.queue = [];
  r.failures = 0;
  r.retry = 0;
}
