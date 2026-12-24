import { z } from "zod/v4";
import {
  currentId,
  paId,
  modify,
  readDirectory,
  scoped,
  stale,
  type Profile,
} from "./identity.ts";
import { local } from "./i18n.ts";

const body = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .refine((t) => !/[\p{Cc}\p{Cf}]/u.test(t.replace(/\r?\n/g, "")));
export const brief = body(280);
export const draftSchema = z.strictObject({ answer: body(1600) });
const thread = z.strictObject({
  id: z.uuid(),
  from: paId,
  to: paId,
  kind: z.enum(["message", "task"]),
  text: brief,
  status: z.enum([
    "sent",
    "pending",
    "running",
    "review",
    "returned",
    "declined",
    "cancelled",
    "failed",
  ]),
  attempts: z.int().min(0).max(5),
  updated: z.number(),
  created: z.number(),
  replies: z
    .array(
      z.strictObject({
        by: paId,
        text: body(1600),
        at: z.number(),
        result: z.boolean(),
      }),
    )
    .max(40),
});
export type Thread = z.infer<typeof thread>;
export type Proposal = Pick<Thread, "kind" | "text" | "to">;
export const mailKey = "personal-agent.mail.1";
const mailbox = z.array(thread).max(200);
type Box = z.infer<typeof mailbox>;
const empty = (): Box => [];
export function inbox() {
  const box = mailbox.parse(JSON.parse(localStorage.getItem(mailKey) ?? "[]"));
  return box
    .filter((t) => [t.from, t.to].includes(currentId))
    .sort((a, b) => b.updated - a.updated);
}
export function parseProposal(
  input: string,
  profiles: Profile[],
): Proposal | undefined {
  const m = input
    .trim()
    .match(
      /^(?:please\s+)?(ask|delegate(?:\s+to)?|message|tell|@|请让|让|请|委派给|发消息给|告诉)\s*@?([\s\S]+)$/i,
    );
  if (!m) return;
  if (
    /^[a-z]/i.test(m[1]) &&
    !/^(?:please\s+)?(?:ask|delegate|tell|message)\s/i.test(input.trim())
  )
    return;
  const tail = m[2];
  for (const p of [...profiles].sort((a, b) => b.name.length - a.name.length)) {
    if (!tail.toLowerCase().startsWith(p.name.toLowerCase())) continue;
    const rest = tail.slice(p.name.length);
    if (rest && !/^[\s,，:：]/.test(rest) && !/^[\u3400-\u9fff]/.test(rest))
      continue;
    return {
      kind: /^(message|tell|告诉|发消息给)$/i.test(m[1]) ? "message" : "task",
      to: p.id,
      text: rest.replace(/^[\s,，:：]+(?:to\s+)?/i, "").trim(),
    };
  }
  // Explicit routing syntax must never fall through to a foreground model request.
  if (
    /^(?:@|(?:please )?(?:delegate|message|ask(?=\s+@)|tell(?=\s+@))\s|委派给|发消息给|(?:请让|让|告诉)\s*@)/i.test(
      input.trim(),
    )
  )
    return {
      kind: /^(message|tell|告诉|发消息给)$/i.test(m[1]) ? "message" : "task",
      to: "",
      text: tail,
    };
}
export function dispatch(p: Proposal, id: string) {
  return modify(mailKey, mailbox, empty, (box) => {
    if (
      p.to === currentId ||
      !readDirectory().profiles.some((a) => a.id === p.to)
    )
      throw stale();
    if (
      box.some(
        (t) =>
          t.id === id ||
          (t.from === currentId &&
            t.to === p.to &&
            t.text === p.text.trim() &&
            t.kind === p.kind &&
            (["pending", "review", "running", "failed"].includes(t.status) ||
              Date.now() - t.created < 3000)),
      )
    )
      throw Error(
        local("Already sent. Check the thread.", "已发送，请查看会话。"),
      );
    const now = Date.now();
    box.push({
      id,
      from: currentId,
      to: p.to,
      text: p.text,
      kind: p.kind,
      created: now,
      updated: now,
      status: p.kind === "task" ? "pending" : "sent",
      replies: [],
      attempts: 0,
    });
  });
}
type Action =
  | "reply"
  | "start"
  | "review"
  | "decline"
  | "cancel"
  | "return"
  | "fail"
  | "remove";
export function transition(t: Thread, by: string, action: Action, text = "") {
  const recipient = by === t.to;
  if (t.from === t.to || (!recipient && by !== t.from)) throw stale();
  if (t.kind === "message" && action !== "reply") throw stale();
  const open = ["pending", "failed", "running", "review"].includes(t.status);
  if (
    action === "reply" &&
    (t.kind === "message" || !open || t.replies.length < 39)
  ) {
    t.replies.push({
      by,
      text: brief.parse(text),
      at: Date.now(),
      result: false,
    });
  } else if (action === "cancel" && !recipient && open) t.status = "cancelled";
  else if (recipient && open && action === "decline") t.status = "declined";
  else if (
    recipient &&
    action === "start" &&
    ["pending", "failed"].includes(t.status) &&
    t.attempts < 5
  ) {
    t.status = "running";
    t.attempts++;
  } else if (recipient && action === "fail" && t.status === "running")
    t.status = "failed";
  else if (recipient && action === "review" && t.status === "running")
    t.status = "review";
  else if (recipient && action === "return" && t.status === "review") {
    t.status = "returned";
    t.replies.push({
      by,
      text: draftSchema.parse({ answer: text }).answer,
      at: Date.now(),
      result: true,
    });
  } else throw stale();
  t.updated = Math.max(Date.now(), t.updated + 1);
}
export function act(snapshot: Thread, action: Action, text = "") {
  return modify(mailKey, mailbox, empty, (box) => {
    const t = box.find((x) => x.id === snapshot.id);
    if (
      !t ||
      t.from !== snapshot.from ||
      t.to !== snapshot.to ||
      t.text !== snapshot.text ||
      t.kind !== snapshot.kind ||
      t.attempts !== snapshot.attempts ||
      t.status !== snapshot.status
    )
      throw stale();
    if (
      action === "remove" &&
      [t.from, t.to].includes(currentId) &&
      ["sent", "returned", "declined", "cancelled"].includes(t.status) &&
      t.updated === snapshot.updated
    ) {
      box.splice(box.indexOf(t), 1);
      return;
    }
    if (action === "reply" && t.updated !== snapshot.updated) throw stale();
    if (
      action === "return" &&
      (t.to !== currentId || localStorage.getItem(draftKey(t)) !== text)
    )
      throw stale();
    transition(t, currentId, action, text);
  });
}
// Edited drafts never enter the shared envelope. Reject stale returns across tabs.
export function editPrivate(t: Thread, previous: string, next: string) {
  if (
    t.to !== currentId ||
    t.status !== "review" ||
    localStorage.getItem(draftKey(t)) !== previous
  )
    throw stale();
  localStorage.setItem(draftKey(t), next);
}
export const draftKey = (t: Thread) =>
  scoped("personal-agent.private-result." + t.id + "." + t.attempts);
export const runLock = (id: string) => "pa-run-" + id;
export const agendaKey = scoped("personal-agent.agenda.1");
export const agenda = z
  .array(
    z.strictObject({
      id: z.uuid(),
      day: z.iso.date(),
      text: brief,
      done: z.boolean(),
    }),
  )
  .max(500);
export function plans() {
  return agenda.parse(JSON.parse(localStorage.getItem(agendaKey) ?? "[]"));
}
export function changePlan(
  day: string,
  text: string,
  old?: ReturnType<typeof plans>[number],
  done = false,
) {
  return modify(
    agendaKey,
    agenda,
    () => [],
    (items) => {
      if (!old) {
        items.push({ id: crypto.randomUUID(), day, text, done });
        return;
      }
      const i = items.findIndex((a) => a.id === old.id);
      if (JSON.stringify(items[i]) !== JSON.stringify(old)) throw stale();
      if (!text) items.splice(i, 1);
      else items[i] = { ...old, day, text, done };
    },
  );
}
