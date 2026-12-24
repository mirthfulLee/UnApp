import { MessagesSquare } from "lucide-react";
import { local, locale } from "./i18n";
import type { Task } from "./model";
import { recordedTurns } from "./transcript";
import { displayName } from "./workspace";
import { Modal } from "./ui";
import "./transcript.css";

const getLabel = () => local("Conversation", "对话记录");
const formatTimestamp = (at: number) =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(at);

export function ConversationButton({
  task,
  open,
  compact = false,
}: {
  task: Task;
  open: () => void;
  compact?: boolean;
}) {
  const label = getLabel();
  const turns = recordedTurns(task);
  const last = turns.at(-1);
  const name = compact ? label + " · " + displayName(task) : label;
  return (
    <button
      className="conversationLink"
      type="button"
      onClick={open}
      title={name}
      aria-label={name}
      aria-haspopup="dialog"
    >
      <MessagesSquare aria-hidden />
      <span>
        {label}
        {!compact && last && " · " + turns.length}
      </span>
      {!compact && last?.receipt && !task.note && (
        <small aria-live="polite">{last.answer}</small>
      )}
    </button>
  );
}

export function Transcript({ task, close }: { task: Task; close: () => void }) {
  const label = getLabel();
  const turns = recordedTurns(task).sort((a, b) => a.at - b.at);
  return (
    <Modal
      title={label + " · " + displayName(task)}
      kind="transcript"
      close={close}
    >
      {task.archived && (
        <div className="archiveHint">
          {local("Archived · Read only", "已归档 · 只读")}
        </div>
      )}
      {!turns.length && (
        <p>
          {local(
            "No recorded conversation for this task.",
            "此任务暂无对话记录。",
          )}
        </p>
      )}
      {turns.map((turn) => (
        <section key={turn.id}>
          <div>
            <b>{local("You", "你")}</b>
            <time dateTime={new Date(turn.at).toISOString()}>
              {formatTimestamp(turn.at)}
            </time>
          </div>
          <p dir="auto">{turn.user}</p>
          <div>
            <b>{turn.author === "PA" ? "PA" : "PA · " + turn.author}</b>
            {turn.receipt && <span>{local("Action receipt", "操作回执")}</span>}
          </div>
          <p dir="auto">{turn.answer}</p>
        </section>
      ))}
    </Modal>
  );
}
