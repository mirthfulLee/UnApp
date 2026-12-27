import { z } from "zod/v4";
import { capability, line, type Profile } from "./identity.ts";
import { parseProposal } from "./team.ts";
import { local } from "./i18n.ts";

// Part of the ordinary intent response. The lead supplies a useful independent
// answer even if it cannot get the requested review. No roster in this pass.
export const advice = z.strictObject({
  action: z.literal("answer"),
  title: line(52),
  answer: z.string().trim().min(1).max(4000),
  basis: z.enum(["solo", "requested", "independent_review", "expertise_gap"]),
  evidence: z.string().trim().max(160),
  reason: z.string().trim().max(150),
  skills: z.array(capability).max(3),
});
export type Advice = z.infer<typeof advice>;
export const mandate = advice.pick({ basis: true, skills: true });

export function enabled(profiles: Profile[], id: string) {
  const lead = profiles.find((p) => p.id === id);
  return (
    !!lead &&
    lead.coordinate !== false &&
    profiles.some((p) => p.id !== id && p.grants?.length)
  );
}

// Conservative local vetoes supplement the lead's semantic judgment. No word
// or phrase can opt a goal into automatic execution.
export function soloOnly(text: string) {
  return /(?:单独|独自|自己|独立)(?:来|做|完成|处理|回答|解决|分析|算|就好|即可|决定)|只(?:请|让|需|要)?你(?:一人|自己|来|做|回答|处理)|(?:不(?:要|必|用|需(?:要)?)?|别|无需|禁止|拒绝|请勿|勿|不要再)(?:再|让|请|找|用|进行|调用|与|和|其他|其它|别的|任何|多|给|把|向|的|\s|PA|助手|代理|人|参与|任务){0,12}(?:协作|分工|合作|委派|委托|分派|转交|拆分|转派|参与|帮忙|助手|PA)|\b(?:solo|alone|on your own|by yourself|only you|just you|without (?:any )?(?:help|assistance|collaboration|delegation|others?|other pas?)|(?:no|never|do not|don['’]t|avoid|without)\b.{0,40}\b(?:delegat\w*|collaborat\w*|consult\w*|helpers?|other (?:agents?|pas?|assistants?)|split\w*|involv\w*|teamwork))\b/iu.test(
    text,
  );
}
// Safety veto for imperative actions. The normal intent handles workspace
// commands. A mention of an app, a book or a calendar is not itself a write.
function direct(goal: string) {
  return /^(?:(?:please|can you|could you)\s+)?(?:delete|remove|send|email|book|buy|publish|pay|purchase|schedule|reschedule|invite|(?:make|create|build) (?:a |an )?(?:tracker|dashboard|app|checklist))\b|^(?:请|请帮我|帮我)?(?:删除|移除|发送|发给|写入|下单|预[订定]|付款|购买|创建日程|订票)/i.test(
    goal.trim(),
  );
}
export function routeAdvice(
  goal: string,
  profiles: Profile[],
  id: string,
  a: Advice,
) {
  if (a.basis === "solo") return "solo";
  if (direct(goal) || soloOnly(goal) || parseProposal(goal, profiles))
    return "solo";
  if (
    !a.evidence ||
    !goal.includes(a.evidence) ||
    !line(150).safeParse(a.reason).success ||
    !a.skills.length ||
    new Set(a.skills).size !== a.skills.length
  )
    return "uncertain";
  if (profiles.find((p) => p.id === id)?.coordinate === false)
    return "disabled";
  if (
    !enabled(profiles, id) ||
    !a.skills.every((k) =>
      profiles.some((p) => p.id !== id && p.grants?.includes(k)),
    )
  )
    return "unavailable";
  return "plan";
}
export const fallback = {
  solo: "",
  get unavailable() {
    return local(
      "No matching authorized specialist. I handled this myself.",
      "没有符合要求且已授权的助手，已由我单独处理。",
    );
  },
  get disabled() {
    return local(
      "Automatic assignments are disabled. I handled this myself.",
      "自动分工已关闭，已由我单独处理。",
    );
  },
  get uncertain() {
    return local(
      "The need for specialist input was unclear. I handled this myself.",
      "无法确认分工的必要性，已由我单独处理。",
    );
  },
};
export function rationale(a: Advice) {
  return (
    (a.basis === "requested"
      ? local("Collaboration requested · ", "按要求协作 · ")
      : local("Why involve specialists · ", "分工原因 · ")) + a.reason
  );
}
