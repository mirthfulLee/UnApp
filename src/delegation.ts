import { currentId, stale } from "./identity.ts";
import { lang, local } from "./i18n.ts";
import { assignment, post, type Assignment, type Mode } from "./protocol.ts";
import { projection, type Memory } from "./personal.ts";
import {
  act,
  draftKey,
  draftSchema,
  inbox,
  runLock,
  type Thread,
} from "./team.ts";

export function offline({ brief, personal }: Assignment) {
  const prefix = personal.role ?? personal.soul.identity;
  const lines = brief
    .replace(/^.*?[:：]/, "")
    .split(/[,，、;\n；]/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (
    /^(?:sum|total|求和|合计)/i.test(brief) &&
    lines.length &&
    lines.every((v) => /^-?\d{1,8}$/.test(v))
  )
    return (
      prefix +
      " · " +
      local("Total", "总计") +
      " " +
      lines.reduce((n, x) => n + Number(x), 0)
    );
  if (
    /^(?:create |make |build |新建|生成)?(?:a )?(?:list|checklist|清单|列表|列出)/i.test(
      brief,
    ) &&
    /[:：]/.test(brief) &&
    lines.length
  ) {
    const style =
      personal.preferences.map((p) => p.value).join(" ") + personal.soul.tone;
    return (
      prefix +
      "\n" +
      lines
        .map(
          (x, i) => (/number|编号|序号/i.test(style) ? i + 1 + ". " : "• ") + x,
        )
        .join("\n")
    );
  }
  throw Error(
    local(
      "Local demo supports “Total: 5, 7” or “Checklist: map, tickets”. Try Codex for other requests.",
      "本地演示支持“合计：5，7”或“清单：地图、车票”。其他请求可尝试 Codex。",
    ),
  );
}
function payload(t: Thread, m: Memory) {
  return assignment.parse({
    lang,
    brief: t.text,
    personal: projection(m, "全局"),
  });
}
export function privateResult(t: Thread) {
  return localStorage.getItem(draftKey(t)) ?? "";
}
export async function perform(t: Thread, mode: Mode, m: Memory) {
  return navigator.locks.request(
    runLock(t.id),
    { ifAvailable: true },
    async (lock) => {
      if (!lock) throw stale();
      await act(t, "start");
      const running = {
        ...t,
        status: "running" as const,
        attempts: t.attempts + 1,
      };
      const controller = new AbortController();
      const check = () => {
        if (
          !inbox().some(
            (x) =>
              x.id === t.id &&
              x.status === "running" &&
              x.attempts === running.attempts,
          )
        )
          controller.abort();
      };
      window.addEventListener("storage", check);
      window.addEventListener("pa-change", check);
      const leave = () => controller.abort();
      window.addEventListener("pagehide", leave);
      try {
        check();
        if (controller.signal.aborted) return;
        const data = payload(t, m);
        const response =
          mode === "demo"
            ? { answer: offline(data) }
            : await post(
                "delegate",
                data,
                AbortSignal.any([
                  controller.signal,
                  AbortSignal.timeout(65000),
                ]),
              );
        if (
          controller.signal.aborted ||
          JSON.stringify(data) !== JSON.stringify(payload(t, m))
        )
          throw stale();
        const answer = draftSchema.parse(response).answer;
        localStorage.setItem(draftKey(running), answer);
        await act(running, "review");
      } catch (e) {
        localStorage.removeItem(draftKey(running));
        if (!controller.signal.aborted) {
          await act(running, "fail");
          throw e;
        }
      } finally {
        window.removeEventListener("pagehide", leave);
        window.removeEventListener("storage", check);
        window.removeEventListener("pa-change", check);
      }
    },
  );
}
// Lost document / reload releases the lock. Never replay a billed call.
export async function recover(t: Thread) {
  if (t.to !== currentId || t.status !== "running") return;
  await navigator.locks.request(
    runLock(t.id),
    { ifAvailable: true },
    async (lock) => {
      if (lock) await act(t, "fail");
    },
  );
}
