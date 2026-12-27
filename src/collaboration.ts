import { advice, mandate } from "./routing.ts";
import { z } from "zod/v4";
import { capability, line, profile, type Profile } from "./identity.ts";
import { brief } from "./team.ts";

const num = z.int().min(1).max(6);
const member = profile.pick({ name: true, role: true, grants: true });
const lead = profile.pick({ name: true, role: true });
const base = { lang: z.enum(["en", "zh"]) };
const subject = line(36);
const subjects = z.array(subject).min(1).max(6);
const skill = capability;
const step = z.strictObject({
  pa: line(24),
  skill,
  brief: line(180),
  after: z.array(num).max(2),
});
export const proposal = z.strictObject({
  route: z.enum(["solo", "team", "workspace"]),
  title: line(52),
  answer: z.string().trim().max(4000),
  subjects: z.array(subject).max(6),
  steps: z.array(step).max(3),
});
const cell = z.strictObject({
  ref: num,
  value: z.number().nonnegative().max(1e9).nullable(),
  detail: line(120),
});
export const report = z.strictObject({
  metric: line(24),
  unit: z
    .string()
    .trim()
    .max(12)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u),
  rows: z.array(cell).min(1).max(6),
});
const evidence = z.strictObject({ step: num, skill, report });
export const summary = z.strictObject({
  answer: line(480),
  ranking: z.array(num).min(1).max(6),
});
const plan = z.strictObject({
  ...base,
  phase: z.literal("plan"),
  lead,
  goal: brief,
  mandate: mandate.optional(),
  available: z.array(member).max(31),
});
const work = z.strictObject({
  ...base,
  phase: z.literal("work"),
  specialist: lead,
  skill,
  brief: step.shape.brief,
  subjects,
  inputs: z.array(evidence).max(2),
});
const combine = z.strictObject({
  ...base,
  phase: z.literal("combine"),
  lead,
  goal: brief,
  subjects,
  inputs: z.array(evidence).min(1).max(3),
});
export const request = z.discriminatedUnion("phase", [plan, work, combine]);
export const outputs = { plan: proposal, work: report, combine: summary };
export type Request = z.infer<typeof request>;
export type Proposal = z.infer<typeof proposal>;
export type Report = z.infer<typeof report>;
export type Summary = z.infer<typeof summary>;
export type Plan = z.infer<typeof plan>;

export function roster(
  profiles: Profile[],
  owner: string,
  goal: string,
  lang: Plan["lang"],
): Plan {
  const me = profiles.find((x) => x.id === owner);
  if (!me) throw Error();
  return plan.parse({
    phase: "plan",
    goal,
    lang,
    lead: { name: me.name, role: me.role },
    available: profiles
      .filter((x) => x.id !== owner && x.grants?.length)
      .map(({ name, role, grants }) => ({ name, role, grants })),
  });
}
function unique<T>(items: T[]) {
  return new Set(items).size === items.length;
}
export function checkPlan(input: Plan, value: unknown) {
  const p = proposal.parse(value);
  if (p.route !== "team") {
    if (
      p.steps.length ||
      p.subjects.length ||
      (p.route === "solo" && !p.answer)
    )
      throw Error();
    return p;
  }
  if (
    !p.steps.length ||
    !p.subjects.length ||
    !unique(p.subjects.map((s) => s.toLowerCase())) ||
    !unique(p.steps.map((s) => s.skill))
  )
    throw Error();
  if (
    input.mandate &&
    (input.mandate.basis === "solo" ||
      p.steps.length !== input.mandate.skills.length ||
      p.steps.some((s) => !input.mandate!.skills.includes(s.skill)))
  )
    throw Error();
  for (const [i, s] of p.steps.entries()) {
    const match = input.available.filter((a) => a.name === s.pa);
    if (
      s.pa === input.lead.name ||
      match.length !== 1 ||
      !match[0].grants?.includes(s.skill) ||
      !unique(s.after) ||
      s.after.some((d) => d > i)
    )
      throw Error();
  }
  return p;
}
function refs(ids: number[], n: number) {
  if (ids.length !== n || !unique(ids) || ids.some((x) => x > n)) throw Error();
}
export function checkReport(
  input: Extract<Request, { phase: "work" }>,
  value: unknown,
) {
  const r = report.parse(value);
  refs(
    r.rows.map((x) => x.ref),
    input.subjects.length,
  );
  if (r.rows.some((x) => x.value !== null) && !r.unit) throw Error();
  return r;
}
export function checkSummary(n: number, value: unknown) {
  const r = summary.parse(value);
  refs(r.ranking, n);
  return r;
}
export function checked(input: Request, value: unknown) {
  if (input.phase === "plan") return checkPlan(input, value);
  if (input.phase === "work") return checkReport(input, value);
  return checkSummary(input.subjects.length, value);
}
export function assignment(
  input: Plan,
  p: Proposal,
  results: (Report | null)[],
  index: number,
) {
  const inputs = (refs: number[]) =>
    refs.map((step) => {
      const report = results[step - 1];
      if (!report) throw Error();
      return { step, skill: p.steps[step - 1].skill, report };
    });
  if (index === p.steps.length)
    return combine.parse({
      phase: "combine",
      lang: input.lang,
      lead: input.lead,
      goal: input.goal,
      subjects: p.subjects,
      inputs: inputs(p.steps.map((_, i) => i + 1)),
    });
  const s = p.steps[index];
  const { name, role } = input.available.find((a) => a.name === s.pa)!;
  return work.parse({
    phase: "work",
    lang: input.lang,
    specialist: { name, role },
    skill: s.skill,
    brief: s.brief,
    subjects: p.subjects,
    inputs: inputs(s.after),
  });
}
export const checkpoint = z.strictObject({
  owner: profile.shape.id,
  version: z.uuid(),
  rosterKey: z.string().max(1500),
  lang: base.lang,
  plan: proposal.optional(),
  advice: advice.optional(),
  reports: z.array(report.nullable()).max(3),
  attempts: z.array(z.int().min(0).max(2)).length(5),
  failed: z.array(z.int().min(0).max(4)).max(5),
  pending: z.array(z.int().min(0).max(4)).max(2),
  problem: z.string().max(300).optional(),
  summary: summary.optional(),
});
export type Checkpoint = z.infer<typeof checkpoint>;
export type Decision = {
  kind: "decision";
  id: string;
  title: string;
  note: string;
  input: string;
  lead: string;
  routingNote?: string;
  goal: string;
  plan: Proposal;
  reports: Report[];
  summary?: Summary;
  limits: string[];
  chosen?: number;
  calls: number;
  research?: import("./crossAppResearchTypes.ts").CrossAppPrefetchedData;
};
