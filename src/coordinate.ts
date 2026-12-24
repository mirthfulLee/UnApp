import { currentId, readDirectory, scoped, stale, type Profile } from "./identity.ts";
import { lang, local } from "./i18n.ts";
import { messages, post } from "./protocol.ts";
import {
  assignment,
  checkPlan,
  checkReport,
  checkSummary,
  checkpoint,
  roster,
  type Checkpoint,
  type Decision,
  type Plan,
  type Report,
  type Request,
} from "./collaboration.ts";
import {
  enabled,
  fallback,
  mandate,
  rationale,
  routeAdvice,
  type Advice,
} from "./routing.ts";

export const cost = (c: Checkpoint) =>
  (c.advice ? 1 : 0) + c.attempts.reduce((a, b) => a + b, 0);
export const budget = 7;
export type Flight = {
  id: string;
  state?: Checkpoint;
  retry?: number;
  save: (state: Checkpoint) => void;
};
export const interrupted = (c: Checkpoint): Checkpoint => ({
  ...c,
  failed: [...new Set([...c.failed, ...c.pending])],
  pending: [],
});

export async function drive(
  input: Plan,
  c: Checkpoint,
  retry: number | undefined,
  save: () => void,
  call: (q: Request) => Promise<unknown>,
  check: () => void,
) {
  check();
  if (c.plan) {
    const p = checkPlan(input, c.plan);
    if (c.reports.length !== p.steps.length) throw stale();
    c.reports.forEach((r, i) => {
      if (!r) return;
      const q = assignment(input, p, c.reports, i);
      if (q.phase !== "work") throw stale();
      checkReport(q, r);
    });
  }
  if (retry !== undefined) {
    if (!c.failed.includes(retry) || c.attempts[retry] >= 2 || cost(c) >= budget)
      throw stale();
    c.failed = c.failed.filter((i) => i !== retry);
  }
  async function invoke(i: number, q: Request) {
    check();
    if (
      c.attempts[i] >= 2 ||
      cost(c) >= budget ||
      c.failed.includes(i) ||
      c.pending.includes(i)
    )
      throw stale();
    c.pending.push(i);
    c.attempts[i]++;
    save();
    try {
      const value = await call(q);
      check();
      if (q.phase === "plan") {
        c.plan = checkPlan(input, value);
        c.reports = c.plan.steps.map(() => null);
      } else if (q.phase === "work") c.reports[i - 1] = checkReport(q, value);
      else c.summary = checkSummary(q.subjects.length, value);
    } catch (e) {
      check();
      c.failed.push(i);
      const msg = (e as Error).message;
      c.problem = Object.values(messages).includes(msg) ? msg : messages.invalid;
    }
    check();
    c.pending = c.pending.filter((x) => x !== i);
    save();
  }
  if (!c.plan && !c.failed.includes(0)) await invoke(0, input);
  const p = c.plan;
  if (!p || p.route !== "team") return;
  for (;;) {
    check();
    const ready = p.steps
      .flatMap((s, i) =>
        !c.reports[i] &&
        !c.failed.includes(i + 1) &&
        s.after.every((d) => c.reports[d - 1])
          ? [i]
          : [],
      )
      .slice(0, 2);
    if (!ready.length) break;
    await Promise.all(
      ready.map((i) => invoke(i + 1, assignment(input, p, c.reports, i))),
    );
  }
  if (c.summary) checkSummary(p.subjects.length, c.summary);
  if (!c.failed.length && !c.summary)
    await invoke(p.steps.length + 1, assignment(input, p, c.reports, p.steps.length));
}

const snapshot = (profiles = readDirectory().profiles) =>
  JSON.stringify(profiles.filter((p) => p.id === currentId || p.grants?.length));

async function digest(text: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, "0")).join(
    "",
  );
}

export function soloDecision(
  goal: string,
  id: string,
  a: Advice,
  routingNote = "",
  calls = 1,
): Decision {
  const me = readDirectory().profiles.find((p) => p.id === currentId);
  if (!me) throw stale();
  return {
    kind: "decision",
    id,
    title: a.title,
    goal,
    lead: me.name,
    plan: { route: "solo", title: a.title, answer: a.answer, steps: [], subjects: [] },
    note: a.answer,
    input: "",
    reports: [],
    limits: [],
    calls,
    routingNote,
  };
}

export async function coordinate(
  goal: string,
  flight: Flight,
  a: Advice,
  signal: AbortSignal,
): Promise<Decision | "paused"> {
  const profiles = readDirectory().profiles;
  const route = routeAdvice(goal, profiles, currentId, a);
  if (route !== "plan") {
    if (flight.state) throw stale();
    return soloDecision(goal, flight.id, a, fallback[route]);
  }
  if (!navigator.locks) throw stale();
  const key = scoped("personal-agent.coordination.1");
  return navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
    if (!lock) throw Error(messages.busy);
    const raw = snapshot(profiles);
    const rosterKey = await digest(JSON.stringify([goal, raw, flight.id]));
    const c: Checkpoint = flight.state
      ? interrupted(checkpoint.parse(flight.state))
      : {
          advice: a,
          owner: currentId,
          version: crypto.randomUUID(),
          rosterKey,
          lang,
          attempts: [0, 0, 0, 0, 0],
          failed: [],
          pending: [],
          reports: [],
        };
    if (
      c.rosterKey !== rosterKey ||
      currentId !== c.owner ||
      !enabled(profiles, currentId)
    )
      throw stale();
    const input = roster(profiles, currentId, goal, c.lang);
    input.mandate = mandate.parse({ basis: a.basis, skills: a.skills });
    input.available = input.available
      .filter((p) => p.grants?.some((k) => a.skills.includes(k)))
      .map((p) => ({ ...p, grants: p.grants?.filter((k) => a.skills.includes(k)) }));
    const controller = new AbortController();
    const stop = () => controller.abort();
    const guard = () => {
      signal.throwIfAborted();
      if (controller.signal.aborted || raw !== snapshot()) throw stale();
    };
    const changed = () => {
      try {
        guard();
      } catch {
        stop();
      }
    };
    window.addEventListener("storage", changed);
    window.addEventListener("pa-change", changed);
    window.addEventListener("pagehide", stop);
    try {
      guard();
      const ledger = JSON.parse(localStorage.getItem(key) ?? "[]") as {
        id: string;
        version: string;
      }[];
      if (ledger.find((r) => r.id === flight.id)?.version !== flight.state?.version)
        throw stale();
      const save = () => {
        guard();
        c.version = crypto.randomUUID();
        localStorage.setItem(
          key,
          JSON.stringify(
            [
              { id: flight.id, version: c.version },
              ...ledger.filter((r) => r.id !== flight.id),
            ].slice(0, 128),
          ),
        );
        flight.save(structuredClone(c));
      };
      await drive(
        input,
        c,
        flight.retry,
        save,
        (q) =>
          post(
            "coordinate",
            q,
            AbortSignal.any([signal, controller.signal, AbortSignal.timeout(65000)]),
            flight.id,
          ),
        guard,
      );
      guard();
      if (c.failed.length) return "paused" as const;
      const p = c.plan!;
      if (p.route !== "team")
        return soloDecision(
          goal,
          flight.id,
          a,
          local(
            "No suitable authorized assignment was confirmed. I handled this myself.",
            "未确认有合适且获授权的分工，已由我单独处理。",
          ),
          cost(c),
        );
      return {
        kind: "decision" as const,
        id: flight.id,
        title: p.title,
        goal,
        lead: input.lead.name,
        routingNote: rationale(a),
        plan: p,
        reports: c.reports as Report[],
        summary: c.summary,
        note: c.summary!.answer,
        input: "",
        limits: p.steps.map(() => ""),
        calls: cost(c),
      };
    } finally {
      stop();
      window.removeEventListener("storage", changed);
      window.removeEventListener("pa-change", changed);
      window.removeEventListener("pagehide", stop);
    }
  });
}
