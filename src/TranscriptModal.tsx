import { Camera, Sparkles } from "lucide-react";
import {
  getCheckpointSnapshotName,
  getCheckpointSnapshotSource,
  getTaskCheckpoints,
  isNamedSnapshot,
} from "./checkpoints";
import { local, locale } from "./i18n";
import type { Task } from "./model";
import { recordedTurns } from "./transcript";
import { displayName } from "./workspace";
import { Modal } from "./ui";

const getLabel = () => local("Conversation", "对话记录");
const formatTimestamp = (at: number) =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(at);

export function Transcript({
  task,
  enableSnapshots = false,
  close,
}: {
  task: Task;
  enableSnapshots?: boolean;
  close: () => void;
}) {
  const label = getLabel();
  const turns = recordedTurns(task).sort((a, b) => a.at - b.at);
  const snapshotsByTurn = new Map<
    number,
    { name: string; source: "user" | "pa" }
  >();
  if (enableSnapshots) {
    for (const cp of getTaskCheckpoints(task)) {
      if (!isNamedSnapshot(cp)) continue;
      const name = getCheckpointSnapshotName(cp);
      if (name && cp.turnCount > 0) {
        snapshotsByTurn.set(cp.turnCount, {
          name,
          source: getCheckpointSnapshotSource(cp),
        });
      }
    }
  }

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
            "No recorded conversation for this PApp.",
            "此轻应用暂无对话记录。",
          )}
        </p>
      )}
      {turns.map((turn, idx) => {
        const snap = snapshotsByTurn.get(idx + 1);
        return (
          <section
            key={turn.id}
            className="transcriptTurn"
            data-transcript-turn={turn.id}
          >
            <div className="transcriptMetaRow">
              <time dateTime={new Date(turn.at).toISOString()}>
                {formatTimestamp(turn.at)}
              </time>
              <div className="transcriptBadges">
                {snap && (
                  <span
                    className={
                      "transcriptSnapshotBadge" +
                      (snap.source === "pa" ? " pa" : "")
                    }
                    data-transcript-snapshot-badge=""
                    data-snapshot-source={snap.source}
                  >
                    {snap.source === "pa" ? (
                      <Sparkles size={11} />
                    ) : (
                      <Camera size={11} />
                    )}
                    <span>{snap.name}</span>
                  </span>
                )}
                {turn.receipt && (
                  <span className="transcriptReceiptTag">
                    {local("Action receipt", "操作回执")}
                  </span>
                )}
              </div>
            </div>
            <p className="transcriptPrompt" dir="auto">
              {turn.user}
            </p>
            <p className="transcriptAnswer" dir="auto">
              {turn.answer}
            </p>
          </section>
        );
      })}
    </Modal>
  );
}
