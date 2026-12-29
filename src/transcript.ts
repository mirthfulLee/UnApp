import { local } from "./i18n.ts";
import { currentId, readDirectory } from "./identity.ts";
import type { Task, Workspace } from "./model.ts";
import type { Job } from "./queue.ts";

// Stored on the task inside the current PA's workspace. Snapshot the name and
// localized response so renames and language changes don't rewrite old turns.
export type Turn = {
  id: string;
  user: string;
  answer: string;
  at: number;
  author: string;
  receipt?: true;
};

function author() {
  try {
    return (
      readDirectory().profiles.find((a) => a.id === currentId)?.name ?? "PA"
    );
  } catch {
    return "PA";
  }
}

// Older tasks have no transcript. Neither a current task note nor a draft
// establishes what was sent. Ignore damaged rows rather than guessing.
export function recordedTurns(task: Task): Turn[] {
  if (!Array.isArray(task.turns)) return [];
  return task.turns.filter(
    (turn) =>
      turn &&
      typeof turn.id === "string" &&
      typeof turn.user === "string" &&
      turn.user.trim() &&
      typeof turn.answer === "string" &&
      turn.answer.trim() &&
      typeof turn.author === "string" &&
      Number.isFinite(turn.at) &&
      Number.isFinite(new Date(turn.at).getTime()),
  );
}

// commitRun calls this once a run is accepted. Use the resolved target, never
// the foreground task or the current contents of the editor.
export function recordTurn(
  next: Workspace,
  base: Workspace,
  result: Workspace,
  job: Job,
) {
  const resolved = result.tasks.find((t) => t.id === result.active);
  const target = next.tasks.find((t) => t.id === result.active);
  if (!resolved || !target || target.archived || !job.text.trim()) return;
  const turns = recordedTurns(target);
  if (turns.some((t) => t.id === job.id)) return;

  const before = base.tasks.find((t) => t.id === target.id);
  // Opening an existing task can carry its previous note across unchanged.
  const note =
    resolved.note !== before?.note && resolved.note?.trim()
      ? resolved.note.slice(0, 600)
      : resolved.kind === "canvas"
        ? (resolved.markdown ?? resolved.paNote ?? resolved.title ?? "").slice(0, 600)
        : resolved.kind === "decision"
          ? (resolved.summary?.answer ?? resolved.plan.answer ?? "").slice(0, 600)
          : "";
  const turn: Turn = {
    id: job.id,
    user: job.text,
    answer: note || receipt(resolved, !before, job.source !== resolved.id),
    ...(note ? {} : { receipt: true }),
    at: Date.now(),
    author: author(),
  };
  // A newly created task may still share its object with the run snapshot.
  next.tasks[next.tasks.indexOf(target)] = {
    ...target,
    turns: [...turns, turn],
  };
}

// For actions with no message, issue a short, visible receipt at commit time.
// Reading history never recomputes it from the task's later state.
function receipt(t: Task, fresh: boolean, opened: boolean) {
  const title = t.title.slice(0, 64);
  if (t.kind === "plan" && t.status === "draft")
    return local("Ready for review · ", "请核对日程 · ") + title;
  if (fresh) return local("Created ", "已创建 · ") + title;
  if (opened) return local("Opened ", "已打开 · ") + title;
  if (t.kind === "plan")
    return (
      (t.status === "confirmed"
        ? local("Confirmed ", "已确认 · ")
        : local("Cancelled ", "已取消 · ")) + title
    );
  if (t.kind === "list")
    return (
      title +
      " · " +
      t.items.filter((i) => i.done).length +
      "/" +
      t.items.length +
      local(" complete", " 已完成")
    );
  return local("Updated ", "已更新 · ") + title;
}
