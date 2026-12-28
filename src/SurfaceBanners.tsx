import {
  ArrowLeft,
  Camera,
  Columns2,
  GitBranch,
  History,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import {
  getCheckpointSnapshotName,
  getCheckpointSnapshotSource,
} from "./checkpoints";
import { local } from "./i18n";
import type { Task, TaskCheckpoint, TaskPaAutoSnapshotMeta } from "./model";
import type { CrossAppEntry } from "./ui/navigation";

export function SurfaceBanners({
  task,
  allTasks,
  taskSnapshots,
  activeLeftCheckpoint,
  activePaAutoSnapshot,
  activeCrossAppReturn,
  enableSnapshots = false,
  enableFork = false,
  onGoTask,
  onSelectPreview,
  onDismissPaAutoSnapshot,
  onOpenSnapshotModal,
  onForkSnapshot,
  onCompareSnapshotInSplit,
  onCrossAppBack,
}: {
  task?: Task;
  allTasks: readonly Task[];
  taskSnapshots: readonly TaskCheckpoint[];
  activeLeftCheckpoint?: TaskCheckpoint;
  activePaAutoSnapshot?: TaskPaAutoSnapshotMeta;
  activeCrossAppReturn: CrossAppEntry | null;
  enableSnapshots?: boolean;
  enableFork?: boolean;
  onGoTask: (id: string) => void;
  onSelectPreview: (checkpointId: string | null) => void;
  onDismissPaAutoSnapshot: () => void;
  onOpenSnapshotModal: () => void;
  onForkSnapshot: (checkpointId: string) => void;
  onCompareSnapshotInSplit: (checkpointId: string) => void;
  onCrossAppBack: () => void;
}) {
  const activeSnapName =
    enableSnapshots && activeLeftCheckpoint
      ? getCheckpointSnapshotName(activeLeftCheckpoint)
      : undefined;
  return (
    <>
      {task?.forkedFrom && (
        <div className="forkOriginBar" data-forked-from={task.forkedFrom.taskId}>
          <GitBranch size={13} />
          {allTasks.some((x) => x.id === task.forkedFrom!.taskId) ? (
            <button
              type="button"
              className="forkOriginLink"
              data-forked-from-link={task.forkedFrom.taskId}
              onClick={() => onGoTask(task.forkedFrom!.taskId)}
            >
              {local("Forked from: ", "分叉自：")}
              {task.forkedFrom.title}
              {task.forkedFrom.label ? ` · ${task.forkedFrom.label}` : ""}
            </button>
          ) : (
            <span
              className="forkOriginDeleted"
              data-forked-from-deleted="true"
            >
              {local("Forked from: ", "分叉自：")}
              {task.forkedFrom.title}
              {task.forkedFrom.label ? ` · ${task.forkedFrom.label}` : ""}
            </span>
          )}
        </div>
      )}
      {enableSnapshots && task && activePaAutoSnapshot && (
        <div
          className="paSnapshotPill"
          role="status"
          data-pa-auto-snapshot-pill={activePaAutoSnapshot.checkpointId}
        >
          <Sparkles size={13} />
          <span className="paSnapshotPillText">
            {local(
              `PA saved snapshot "${activePaAutoSnapshot.title}"`,
              `PA 已自动保存快照「${activePaAutoSnapshot.title}」`,
            )}
          </span>
          <button
            type="button"
            className="paSnapshotPillLink"
            data-pa-auto-snapshot-view={activePaAutoSnapshot.checkpointId}
            onClick={() => onSelectPreview(activePaAutoSnapshot.checkpointId)}
          >
            {local("View snapshot", "查看快照")}
          </button>
          <button
            type="button"
            className="paSnapshotPillDismiss"
            aria-label={local("Dismiss", "关闭")}
            onClick={onDismissPaAutoSnapshot}
          >
            <X size={12} />
          </button>
        </div>
      )}
      {enableSnapshots && task && taskSnapshots.length > 0 && (
        <div
          className="bookmarkCapsuleStrip"
          data-snapshot-strip=""
          aria-label={local("Saved snapshots", "已保存快照")}
        >
          <span className="bmStripLabel">
            <Camera size={12} />
            {local("Snapshots", "快照")}
          </span>
          {taskSnapshots.map((cp) => {
            const isSelected = activeLeftCheckpoint?.id === cp.id;
            const isPa = getCheckpointSnapshotSource(cp) === "pa";
            return (
              <button
                key={cp.id}
                type="button"
                className={"bmCapsule" + (isSelected ? " active" : "")}
                data-snapshot-pill={cp.id}
                data-snapshot-source={isPa ? "pa" : "user"}
                aria-pressed={isSelected}
                onClick={() => onSelectPreview(isSelected ? null : cp.id)}
              >
                {isPa && <Sparkles size={11} />}
                {getCheckpointSnapshotName(cp)}
              </button>
            );
          })}
          <button
            type="button"
            className="bmCapsuleManage"
            data-snapshot-manage=""
            onClick={onOpenSnapshotModal}
          >
            <Plus size={12} />
            {local("Manage", "管理")}
          </button>
        </div>
      )}
      {task && activeLeftCheckpoint && (
        <div
          className="bookmarkPreviewBanner"
          role="status"
          data-snapshot-preview-banner=""
        >
          <div className="bmPreviewText">
            {activeSnapName ? <Camera size={15} /> : <History size={15} />}
            <span>
              {activeSnapName
                ? local(
                    `Viewing snapshot: ${activeSnapName}`,
                    `正在查看快照：${activeSnapName}`,
                  )
                : activeLeftCheckpoint.turnCount > 0
                  ? local(
                      `Previewing turn #${activeLeftCheckpoint.turnCount}: ${activeLeftCheckpoint.summary}`,
                      `正在预览第 ${activeLeftCheckpoint.turnCount} 轮历史：${activeLeftCheckpoint.summary}`,
                    )
                  : local(
                      `Previewing history: ${activeLeftCheckpoint.summary}`,
                      `正在预览历史会话：${activeLeftCheckpoint.summary}`,
                    )}
            </span>
          </div>
          <div className="bmPreviewActions">
            <button
              type="button"
              className="primary bmPreviewBtn"
              data-snapshot-exit-preview=""
              onClick={() => onSelectPreview(null)}
            >
              {local("Back to latest", "返回最新")}
            </button>
            {enableFork && (
              <button
                type="button"
                className="secondary bmPreviewBtn"
                data-snapshot-fork=""
                onClick={() => onForkSnapshot(activeLeftCheckpoint.id)}
              >
                <GitBranch size={13} />
                {activeSnapName
                  ? local("Fork from snapshot", "从此快照分叉")
                  : local("Fork from here", "从此处分叉")}
              </button>
            )}
            {enableSnapshots && (
              <button
                type="button"
                className="secondary bmPreviewBtn"
                data-snapshot-split-compare=""
                onClick={() => onCompareSnapshotInSplit(activeLeftCheckpoint.id)}
              >
                <Columns2 size={13} />
                {local("Compare in split", "在分屏中对比")}
              </button>
            )}
          </div>
        </div>
      )}
      {activeCrossAppReturn && (
        <div
          className="crossAppBanner"
          data-cross-app-return="true"
          data-from-task-id={activeCrossAppReturn.fromTaskId}
          role="region"
          aria-label={local("Cross-app navigation", "跨应用返回路径")}
        >
          <button
            type="button"
            className="secondary crossAppBackBtn"
            onClick={onCrossAppBack}
          >
            <ArrowLeft size={15} />
            {local(
              `Back to ${activeCrossAppReturn.fromTitle}`,
              `返回上一应用：${activeCrossAppReturn.fromTitle}`,
            )}
          </button>
          <span className="crossAppMeta">
            {local(
              `Opened from ${activeCrossAppReturn.fromTitle}`,
              `由「${activeCrossAppReturn.fromTitle}」跳转而来`,
            )}
            {typeof activeCrossAppReturn.params?.search === "string" &&
              activeCrossAppReturn.params.search && (
                <span className="stBadge">
                  {local("Filter:", "预设筛选：")}{" "}
                  {activeCrossAppReturn.params.search}
                </span>
              )}
          </span>
        </div>
      )}
    </>
  );
}
