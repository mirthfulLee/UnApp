import { MessagesSquare } from "lucide-react";
import { local } from "./i18n";
import type { Task } from "./model";
import { recordedTurns } from "./transcript";
import { displayName } from "./workspace";
import "./transcript.css";

const getLabel = () => local("Conversation", "对话记录");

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
