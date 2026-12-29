import { useState } from "react";
import {
  Camera,
  CameraOff,
  Check,
  Columns2,
  Eye,
  GitBranch,
  History,
  Pencil,
  Sparkles,
  X,
} from "lucide-react";
import { local, locale } from "./i18n";
import type { Task, TaskCheckpoint } from "./model";
import {
  getCheckpointSnapshotAt,
  getCheckpointSnapshotName,
  getCheckpointSnapshotSource,
  getTaskCheckpoints,
  getTaskSnapshots,
} from "./checkpoints";
import { displayName } from "./workspace";
import { Modal } from "./ui";

function formatTime(ts: number): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(ts);
  } catch {
    return new Date(ts).toLocaleString();
  }
}

export function BookmarkHistoryModal({
  task,
  activePreviewId,
  enableSnapshots = false,
  enableFork = false,
  onSaveSnapshot,
  onSnapshotStep,
  onRenameSnapshot,
  onRemoveSnapshot,
  onPreviewCheckpoint,
  onForkCheckpoint,
  onCompareCheckpoint,
  close,
}: {
  task: Task;
  activePreviewId?: string;
  enableSnapshots?: boolean;
  enableFork?: boolean;
  onSaveSnapshot: (name: string) => void;
  onSnapshotStep: (checkpointId: string, name: string) => void;
  onRenameSnapshot: (checkpointId: string, nextName: string) => void;
  onRemoveSnapshot: (checkpointId: string) => void;
  onPreviewCheckpoint: (checkpointId: string) => void;
  onForkCheckpoint: (checkpointId: string) => void;
  onCompareCheckpoint: (checkpointId: string) => void;
  close: () => void;
}) {
  const checkpoints = getTaskCheckpoints(task);
  const snapshots = getTaskSnapshots(task);
  const defaultSnapshotName = local(
    `Snapshot ${snapshots.length + 1}`,
    `快照 ${snapshots.length + 1}`,
  );
  const [draftName, setDraftName] = useState(defaultSnapshotName);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [namingStepId, setNamingStepId] = useState<string | null>(null);
  const [stepNameDraft, setStepNameDraft] = useState("");

  const reversedSnapshots = [...snapshots].reverse();
  const reversedSteps = [...checkpoints].reverse();

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draftName.trim();
    if (!clean) return;
    onSaveSnapshot(clean);
    setDraftName(
      local(`Snapshot ${snapshots.length + 2}`, `快照 ${snapshots.length + 2}`),
    );
  };

  const startRename = (cp: TaskCheckpoint) => {
    setEditingId(cp.id);
    setEditValue(getCheckpointSnapshotName(cp) ?? "");
  };

  const commitRename = (cpId: string) => {
    const clean = editValue.trim();
    if (!clean) return;
    onRenameSnapshot(cpId, clean);
    setEditingId(null);
    setEditValue("");
  };

  return (
    <Modal
      title={
        (enableSnapshots
          ? local("Snapshots & history", "快照与历史")
          : local("Session history", "历史会话")) +
        " · " +
        displayName(task)
      }
      kind="bookmarkModal"
      close={close}
    >
      <div className="bmRoot" data-snapshot-modal="">
        {enableSnapshots && (
          <>
            <form className="bmCreateForm" onSubmit={handleCreate}>
              <div className="bmCreateRow">
                <input
                  className="field"
                  data-snapshot-name-input=""
                  aria-label={local("Snapshot name", "快照名称")}
                  placeholder={local(
                    "Name current snapshot (e.g. Initial picks, 1500 budget)",
                    "给当前快照命名（如：海选清单、1500预算定稿）",
                  )}
                  maxLength={60}
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                />
                <button
                  type="submit"
                  className="primary"
                  data-snapshot-save-btn=""
                  disabled={!draftName.trim()}
                >
                  <Camera size={15} />
                  {local("Save snapshot", "保存快照")}
                </button>
              </div>
              <small className="bmHint">
                {local(
                  "Saved snapshots (yours and PA auto-snapshots) are kept permanently and never pruned.",
                  "命名快照（手动保存及 PA 自动快照）将永久保留，不会被自动历史滚动淘汰。",
                )}
              </small>
            </form>

            <section className="bmSection">
              <div className="bmSectionHead">
                <h3>
                  <Camera size={14} />
                  {local("Saved snapshots", "已保存快照")} ({reversedSnapshots.length})
                </h3>
              </div>
              {reversedSnapshots.length === 0 ? (
                <p className="bmEmpty">
                  {local(
                    enableFork
                      ? "No saved snapshots yet. Save the current view above to revisit, compare, or fork anytime."
                      : "No saved snapshots yet. Save the current view above to revisit or compare anytime.",
                    enableFork
                      ? "还没有已保存快照。在上方保存当前快照，随时无损回看、分屏对比或分叉。"
                      : "还没有已保存快照。在上方保存当前快照，随时无损回看或分屏对比。",
                  )}
                </p>
              ) : (
                <div className="bmList" data-snapshot-list="">
                  {reversedSnapshots.map((cp) => {
                    const isViewing = activePreviewId === cp.id;
                    const snapName =
                      getCheckpointSnapshotName(cp) ?? cp.summary;
                    const snapSource = getCheckpointSnapshotSource(cp);
                    return (
                      <div
                        key={cp.id}
                        className={"bmCard" + (isViewing ? " active" : "")}
                        data-snapshot-item={cp.id}
                        data-snapshot-source={snapSource}
                      >
                        {editingId === cp.id ? (
                          <form
                            className="bmInlineEdit"
                            onSubmit={(e) => {
                              e.preventDefault();
                              commitRename(cp.id);
                            }}
                          >
                            <input
                              className="field"
                              autoFocus
                              maxLength={60}
                              data-snapshot-rename-input={cp.id}
                              aria-label={local(
                                "Rename snapshot",
                                "重命名快照",
                              )}
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                            />
                            <button
                              type="submit"
                              className="secondary"
                              data-snapshot-rename-confirm={cp.id}
                              disabled={!editValue.trim()}
                            >
                              <Check size={14} />
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => setEditingId(null)}
                            >
                              <X size={14} />
                            </button>
                          </form>
                        ) : (
                          <div className="bmCardHead">
                            <div className="bmCardTitle">
                              <div className="bmCardTitleRow">
                                <strong>{snapName}</strong>
                                {snapSource === "pa" && (
                                  <span
                                    className="snapshotPaBadge"
                                    data-snapshot-pa-badge=""
                                  >
                                    <Sparkles size={11} />
                                    {local("PA auto", "PA 自动快照")}
                                  </span>
                                )}
                              </div>
                              <small>
                                {formatTime(getCheckpointSnapshotAt(cp))} ·{" "}
                                {cp.snapshotNote || cp.summary}
                              </small>
                            </div>
                            <div className="bmCardActions">
                              <button
                                type="button"
                                className="secondary bmMiniBtn"
                                data-snapshot-preview-btn={cp.id}
                                onClick={() => {
                                  onPreviewCheckpoint(cp.id);
                                  close();
                                }}
                              >
                                <Eye size={13} />
                                {local("View", "回看")}
                              </button>
                              <button
                                type="button"
                                className="secondary bmMiniBtn"
                                data-snapshot-compare-btn={cp.id}
                                onClick={() => {
                                  onCompareCheckpoint(cp.id);
                                  close();
                                }}
                              >
                                <Columns2 size={13} />
                                {local("Split", "分屏对比")}
                              </button>
                              {enableFork && (
                                <button
                                  type="button"
                                  className="secondary bmMiniBtn"
                                  data-snapshot-fork-btn={cp.id}
                                  onClick={() => {
                                    onForkCheckpoint(cp.id);
                                    close();
                                  }}
                                >
                                  <GitBranch size={13} />
                                  {local("Fork", "分叉")}
                                </button>
                              )}
                              <button
                                type="button"
                                className="icon"
                                data-snapshot-rename-btn={cp.id}
                                aria-label={local(
                                  "Rename snapshot",
                                  "重命名快照",
                                )}
                                title={local("Rename snapshot", "重命名快照")}
                                onClick={() => startRename(cp)}
                              >
                                <Pencil size={14} />
                              </button>
                              <button
                                type="button"
                                className="secondary bmMiniBtn"
                                data-snapshot-remove-btn={cp.id}
                                aria-label={local(
                                  "Remove snapshot",
                                  "取消快照",
                                )}
                                title={local("Remove snapshot", "取消快照")}
                                onClick={() => onRemoveSnapshot(cp.id)}
                              >
                                <CameraOff size={13} />
                                {local("Remove snapshot", "取消快照")}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}

        <section className="bmSection">
          <div className="bmSectionHead">
            <h3>
              <History size={14} />
              {enableSnapshots
                ? local("History steps", "历史节点")
                : local("Session history", "历史会话")}{" "}
              ({reversedSteps.length})
            </h3>
          </div>
          {reversedSteps.length === 0 ? (
            <p className="bmEmpty">
              {enableSnapshots
                ? local(
                    "Automatic history steps will appear here as this session evolves.",
                    "随着多轮交互演进，这里会自动记录最近 12 步轻量历史节点。",
                  )
                : local(
                    "Historical turns will appear here as this session evolves.",
                    "随着多轮对话演进，这里会自动记录各轮历史会话供随时预览。",
                  )}
            </p>
          ) : (
            <div className="bmList" data-checkpoint-list="">
              {reversedSteps.map((cp, idx) => {
                const stepNum = reversedSteps.length - idx;
                const cpName = enableSnapshots
                  ? getCheckpointSnapshotName(cp)
                  : undefined;
                const isPaSnap = Boolean(
                  cpName && getCheckpointSnapshotSource(cp) === "pa",
                );
                return (
                  <div
                    key={cp.id}
                    className={
                      "bmCard" + (activePreviewId === cp.id ? " active" : "")
                    }
                    data-checkpoint-item={cp.id}
                  >
                    <div className="bmCardHead">
                      <div className="bmCardTitle">
                        <div className="bmCardTitleRow">
                          <strong>
                            #{stepNum} · {cpName || cp.summary}
                          </strong>
                          {isPaSnap && (
                            <span className="snapshotPaBadge">
                              <Sparkles size={11} />
                              {local("PA auto", "PA 自动快照")}
                            </span>
                          )}
                        </div>
                        <small>
                          {formatTime(cp.createdAt)}
                          {cp.turnCount > 0
                            ? ` · ${cp.turnCount} ${local("turns", "轮")}`
                            : ""}
                        </small>
                      </div>
                      <div className="bmCardActions">
                        {enableSnapshots &&
                          (cpName ? (
                            <button
                              type="button"
                              className="secondary bmMiniBtn"
                              data-checkpoint-remove-snapshot-btn={cp.id}
                              onClick={() => onRemoveSnapshot(cp.id)}
                            >
                              <CameraOff size={13} />
                              {local("Remove snapshot", "取消快照")}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="secondary bmMiniBtn"
                              data-checkpoint-snapshot-btn={cp.id}
                              onClick={() => {
                                setNamingStepId(cp.id);
                                setStepNameDraft(
                                  local(
                                    `Snapshot ${stepNum}`,
                                    `第 ${stepNum} 步快照`,
                                  ),
                                );
                              }}
                            >
                              <Camera size={13} />
                              {local("Save snapshot", "存为快照")}
                            </button>
                          ))}
                        <button
                          type="button"
                          className="secondary bmMiniBtn"
                          data-checkpoint-preview-btn={cp.id}
                          onClick={() => {
                            onPreviewCheckpoint(cp.id);
                            close();
                          }}
                        >
                          <Eye size={13} />
                          {local("Preview", "预览")}
                        </button>
                        {enableFork && (
                          <button
                            type="button"
                            className="secondary bmMiniBtn"
                            data-checkpoint-fork-btn={cp.id}
                            onClick={() => {
                              onForkCheckpoint(cp.id);
                              close();
                            }}
                          >
                            <GitBranch size={13} />
                            {local("Fork step", "从此步分叉")}
                          </button>
                        )}
                      </div>
                    </div>
                    {enableSnapshots && namingStepId === cp.id && (
                      <form
                        className="bmInlineEdit"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!stepNameDraft.trim()) return;
                          onSnapshotStep(cp.id, stepNameDraft.trim());
                          setNamingStepId(null);
                          setStepNameDraft("");
                        }}
                      >
                        <input
                          className="field"
                          autoFocus
                          maxLength={60}
                          data-checkpoint-snapshot-input={cp.id}
                          value={stepNameDraft}
                          onChange={(e) => setStepNameDraft(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="primary bmMiniBtn"
                          disabled={!stepNameDraft.trim()}
                        >
                          {local("Save", "保存")}
                        </button>
                        <button
                          type="button"
                          className="secondary bmMiniBtn"
                          onClick={() => setNamingStepId(null)}
                        >
                          {local("Cancel", "取消")}
                        </button>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
}
