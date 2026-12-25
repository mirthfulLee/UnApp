import { useState } from "react";
import {
  Bookmark,
  BookmarkPlus,
  Check,
  Columns2,
  Eye,
  GitBranch,
  History,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import { local, locale } from "./i18n";
import type { Task, TaskCheckpoint } from "./model";
import { getTaskBookmarks, getTaskCheckpoints } from "./checkpoints";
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
  onSaveBookmark,
  onBookmarkStep,
  onRenameBookmark,
  onRemoveBookmark,
  onPreviewCheckpoint,
  onForkCheckpoint,
  onCompareCheckpoint,
  close,
}: {
  task: Task;
  activePreviewId?: string;
  onSaveBookmark: (name: string) => void;
  onBookmarkStep: (checkpointId: string, name: string) => void;
  onRenameBookmark: (checkpointId: string, nextName: string) => void;
  onRemoveBookmark: (checkpointId: string) => void;
  onPreviewCheckpoint: (checkpointId: string) => void;
  onForkCheckpoint: (checkpointId: string) => void;
  onCompareCheckpoint: (checkpointId: string) => void;
  close: () => void;
}) {
  const checkpoints = getTaskCheckpoints(task);
  const bookmarks = getTaskBookmarks(task);
  const defaultBookmarkName = local(
    `Bookmark ${bookmarks.length + 1}`,
    `书签 ${bookmarks.length + 1}`,
  );
  const [draftName, setDraftName] = useState(defaultBookmarkName);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [namingStepId, setNamingStepId] = useState<string | null>(null);
  const [stepNameDraft, setStepNameDraft] = useState("");

  const reversedBookmarks = [...bookmarks].reverse();
  const reversedSteps = [...checkpoints].reverse();

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draftName.trim();
    if (!clean) return;
    onSaveBookmark(clean);
    setDraftName(
      local(`Bookmark ${bookmarks.length + 2}`, `书签 ${bookmarks.length + 2}`),
    );
  };

  const startRename = (cp: TaskCheckpoint) => {
    setEditingId(cp.id);
    setEditValue(cp.bookmarkName ?? "");
  };

  const commitRename = (cpId: string) => {
    const clean = editValue.trim();
    if (!clean) return;
    onRenameBookmark(cpId, clean);
    setEditingId(null);
    setEditValue("");
  };

  return (
    <Modal
      title={
        local("Bookmarks & History", "书签与历史节点") +
        " · " +
        displayName(task)
      }
      kind="bookmarkModal"
      close={close}
    >
      <div className="bmRoot" data-bookmark-modal="">
        <form className="bmCreateForm" onSubmit={handleCreate}>
          <div className="bmCreateRow">
            <input
              className="field"
              data-bookmark-name-input=""
              aria-label={local("Bookmark name", "书签名称")}
              placeholder={local(
                "Name current view (e.g. Initial draft, 1500 budget)",
                "给当前界面命名（如：初版方案、1500预算定稿）",
              )}
              maxLength={60}
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
            />
            <button
              type="submit"
              className="primary"
              data-bookmark-save-btn=""
              disabled={!draftName.trim()}
            >
              <BookmarkPlus size={15} />
              {local("Save bookmark", "保存书签")}
            </button>
          </div>
          <small className="bmHint">
            {local(
              "Named bookmarks are kept permanently and never pruned.",
              "命名后的书签将永久保留，不会被自动历史滚动淘汰。",
            )}
          </small>
        </form>

        <section className="bmSection">
          <div className="bmSectionHead">
            <h3>
              <Bookmark size={14} />
              {local("Saved bookmarks", "已保存书签")} ({reversedBookmarks.length})
            </h3>
          </div>
          {reversedBookmarks.length === 0 ? (
            <p className="bmEmpty">
              {local(
                "No named bookmarks yet. Save the current view above to revisit or compare anytime.",
                "还没有命名书签。在上方为当前界面打上书签，随时无损回看或分屏对比。",
              )}
            </p>
          ) : (
            <div className="bmList" data-bookmark-list="">
              {reversedBookmarks.map((cp) => {
                const isViewing = activePreviewId === cp.id;
                return (
                  <div
                    key={cp.id}
                    className={"bmCard" + (isViewing ? " active" : "")}
                    data-bookmark-item={cp.id}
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
                          data-bookmark-rename-input={cp.id}
                          aria-label={local("Rename bookmark", "重命名书签")}
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="secondary"
                          data-bookmark-rename-confirm={cp.id}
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
                          <strong>{cp.bookmarkName}</strong>
                          <small>
                            {formatTime(cp.bookmarkedAt ?? cp.createdAt)} ·{" "}
                            {cp.summary}
                          </small>
                        </div>
                        <div className="bmCardActions">
                          <button
                            type="button"
                            className="secondary bmMiniBtn"
                            data-bookmark-preview-btn={cp.id}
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
                            data-bookmark-compare-btn={cp.id}
                            onClick={() => {
                              onCompareCheckpoint(cp.id);
                              close();
                            }}
                          >
                            <Columns2 size={13} />
                            {local("Split", "分屏对比")}
                          </button>
                          <button
                            type="button"
                            className="secondary bmMiniBtn"
                            data-bookmark-fork-btn={cp.id}
                            onClick={() => {
                              onForkCheckpoint(cp.id);
                              close();
                            }}
                          >
                            <GitBranch size={13} />
                            {local("Fork", "分叉")}
                          </button>
                          <button
                            type="button"
                            className="icon"
                            data-bookmark-rename-btn={cp.id}
                            aria-label={local("Rename bookmark", "重命名书签")}
                            title={local("Rename bookmark", "重命名书签")}
                            onClick={() => startRename(cp)}
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon"
                            data-bookmark-remove-btn={cp.id}
                            aria-label={local("Remove bookmark", "取消书签")}
                            title={local("Remove bookmark", "取消书签")}
                            onClick={() => onRemoveBookmark(cp.id)}
                          >
                            <Trash2 size={14} />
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

        <section className="bmSection">
          <div className="bmSectionHead">
            <h3>
              <History size={14} />
              {local("History steps", "历史节点")} ({reversedSteps.length})
            </h3>
          </div>
          {reversedSteps.length === 0 ? (
            <p className="bmEmpty">
              {local(
                "Automatic snapshots will appear here as this view evolves.",
                "随着界面更新，这里会自动记录最近 12 步轻量快照。",
              )}
            </p>
          ) : (
            <div className="bmList" data-checkpoint-list="">
              {reversedSteps.map((cp, idx) => {
                const stepNum = reversedSteps.length - idx;
                return (
                  <div
                    key={cp.id}
                    className="bmCard"
                    data-checkpoint-item={cp.id}
                  >
                    <div className="bmCardHead">
                      <div className="bmCardTitle">
                        <strong>
                          #{stepNum} · {cp.bookmarkName || cp.summary}
                        </strong>
                        <small>
                          {formatTime(cp.createdAt)}
                          {cp.turnCount > 0
                            ? ` · ${cp.turnCount} ${local("turns", "轮")}`
                            : ""}
                        </small>
                      </div>
                      <div className="bmCardActions">
                        {!cp.bookmarkName && (
                          <button
                            type="button"
                            className="secondary bmMiniBtn"
                            data-checkpoint-bookmark-btn={cp.id}
                            onClick={() => {
                              setNamingStepId(cp.id);
                              setStepNameDraft(
                                local(`Step ${stepNum}`, `第 ${stepNum} 步定稿`),
                              );
                            }}
                          >
                            <BookmarkPlus size={13} />
                            {local("Bookmark", "加书签")}
                          </button>
                        )}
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
                          {local("View", "查看")}
                        </button>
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
                      </div>
                    </div>
                    {namingStepId === cp.id && (
                      <form
                        className="bmInlineEdit"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!stepNameDraft.trim()) return;
                          onBookmarkStep(cp.id, stepNameDraft.trim());
                          setNamingStepId(null);
                          setStepNameDraft("");
                        }}
                      >
                        <input
                          className="field"
                          autoFocus
                          maxLength={60}
                          data-checkpoint-bookmark-input={cp.id}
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
