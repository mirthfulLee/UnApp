import type { ReactNode, RefObject } from "react";
import { ArrowLeftRight, Camera, GitBranch, X } from "lucide-react";
import { getCheckpointSnapshotName } from "./checkpoints";
import { local } from "./i18n";
import type { Task, TaskCheckpoint } from "./model";
import { IconButton } from "./ui";
import { displayName } from "./workspace";

export function SplitPaneRight({
  rightRenderedTask,
  rightLiveTask,
  rightCheckpoint,
  isFocused,
  mobileHidden,
  splitRatio,
  rightScrollerRef,
  onStartResize,
  onResetRatio,
  onFocusRight,
  onForkRightSnapshot,
  onSwapSplit,
  onCloseSplit,
  rail,
  children,
}: {
  rightRenderedTask: Task;
  rightLiveTask: Task;
  rightCheckpoint?: TaskCheckpoint;
  isFocused: boolean;
  mobileHidden: boolean;
  splitRatio: number;
  rightScrollerRef: RefObject<HTMLDivElement | null>;
  onStartResize: (e: React.PointerEvent<HTMLDivElement>) => void;
  onResetRatio: () => void;
  onFocusRight: () => void;
  onForkRightSnapshot: () => void;
  onSwapSplit: () => void;
  onCloseSplit: () => void;
  rail?: ReactNode;
  children: ReactNode;
}) {
  const snapName = rightCheckpoint
    ? getCheckpointSnapshotName(rightCheckpoint)
    : undefined;

  return (
    <>
      <div
        className="splitResizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={local("Resize split panes", "拖拽调整分屏宽度")}
        data-split-resizer=""
        onPointerDown={onStartResize}
        onDoubleClick={onResetRatio}
      />
      <div
        className={
          "splitPane splitPaneRight" +
          (isFocused ? " focused" : "") +
          (mobileHidden ? " mobileHidden" : "")
        }
        data-split-pane="right"
        data-pane-focused={String(isFocused)}
        style={{
          flexBasis: `${((1 - splitRatio) * 100).toFixed(2)}%`,
        }}
        onMouseDown={onFocusRight}
      >
        <div className="splitPaneHeader" data-split-pane-header="right">
          <div className="splitPaneTitle">
            {rightCheckpoint && <Camera size={13} />}
            <strong>
              {snapName
                ? `${displayName(rightLiveTask)} · ${snapName}`
                : displayName(rightRenderedTask)}
            </strong>
            {rightCheckpoint && (
              <span className="splitBookmarkTag">
                {local("Snapshot", "快照对比")}
              </span>
            )}
          </div>
          <div className="splitPaneControls">
            {rightCheckpoint && (
              <IconButton
                data-split-right-fork=""
                label={local("Fork from snapshot", "从此快照分叉")}
                onClick={onForkRightSnapshot}
              >
                <GitBranch size={15} />
              </IconButton>
            )}
            <IconButton
              data-split-swap=""
              label={local("Swap left and right", "交换左右")}
              onClick={onSwapSplit}
            >
              <ArrowLeftRight size={15} />
            </IconButton>
            <IconButton
              data-split-close=""
              label={local("Close split view", "关闭分屏")}
              onClick={onCloseSplit}
            >
              <X size={15} />
            </IconButton>
          </div>
        </div>
        <div className="scroller" ref={rightScrollerRef}>
          <div
            className={
              rightRenderedTask.kind === "mini" ? "inner studioInner" : "inner"
            }
          >
            {children}
          </div>
        </div>
        {rail}
      </div>
    </>
  );
}
