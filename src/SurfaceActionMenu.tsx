import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArrowLeft,
  CalendarDays,
  Camera,
  ChevronRight,
  Columns2,
  Ellipsis,
  GitBranch,
  History,
  MessagesSquare,
  PanelsTopLeft,
  Pin,
  PinOff,
  RefreshCw,
  Share2,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { local, tr } from "./i18n";

export type SurfaceSplitBookmark = {
  id: string;
  snapshotName?: string;
};

export type SurfaceSplitCandidate = {
  id: string;
  title: string;
};

export type SurfaceActionMenuProps = {
  isPinned: boolean;
  pinLabel: string;
  pinDisabled?: boolean;
  onPin: () => void;
  hasRoutine?: boolean;
  onRoutine?: () => void;
  bookmarkCount: number;
  onBookmarks: () => void;
  onTranscript?: () => void;
  onFork: () => void;
  isSplitOpen: boolean;
  onCloseSplit: () => void;
  onForkInSplit: () => void;
  taskBookmarks: SurfaceSplitBookmark[];
  onCompareBookmark: (checkpointId: string) => void;
  otherSplitCandidates: SurfaceSplitCandidate[];
  onOpenTaskInSplit: (taskId: string) => void;
  onShare: () => void;
  renameLabel: string;
  renameDisabled?: boolean;
  onRename: () => void;
  closeLabel: string;
  closeDisabled?: boolean;
  onClose: () => void;
  deleteDisabled?: boolean;
  onDelete: () => void;
  showTimeline?: boolean;
  onTimeline?: () => void;
  enableSnapshots?: boolean;
  enableFork?: boolean;
};

export function SurfaceActionMenu({
  isPinned,
  pinLabel,
  pinDisabled,
  onPin,
  hasRoutine = false,
  onRoutine,
  bookmarkCount,
  onBookmarks,
  onTranscript,
  onFork,
  isSplitOpen,
  onCloseSplit,
  onForkInSplit,
  taskBookmarks,
  onCompareBookmark,
  otherSplitCandidates,
  onOpenTaskInSplit,
  onShare,
  renameLabel,
  renameDisabled,
  onRename,
  closeLabel,
  closeDisabled,
  onClose,
  deleteDisabled,
  onDelete,
  showTimeline,
  onTimeline,
  enableSnapshots = false,
  enableFork = false,
}: SurfaceActionMenuProps) {
  const [open, setOpen] = useState(false);
  const [splitView, setSplitView] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) {
      setSplitView(false);
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const runAndClose = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  const triggerLabel = local("View options", "更多操作");

  return (
    <div className="surfaceActionStrip" data-surface-actions="" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={"surfaceMenuBtn" + (open ? " open" : "")}
        data-surface-menu-trigger=""
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={triggerLabel}
        title={triggerLabel}
        onClick={() => setOpen((v) => !v)}
      >
        <Ellipsis size={18} />
      </button>

      {open && (
        <div
          className="surfaceMenuPopover"
          role="menu"
          aria-label={triggerLabel}
          data-surface-menu=""
        >
          {!splitView ? (
            <>
              <button
                type="button"
                role="menuitem"
                className="surfaceMenuItem"
                data-surface-pin=""
                disabled={pinDisabled}
                onClick={() => runAndClose(onPin)}
              >
                {isPinned ? <PinOff size={15} /> : <Pin size={15} />}
                <span>{pinLabel}</span>
              </button>
              {onRoutine && (
                <button
                  type="button"
                  role="menuitem"
                  className="surfaceMenuItem"
                  data-surface-routine=""
                  onClick={() => runAndClose(onRoutine)}
                >
                  <RefreshCw size={15} />
                  <span>{local("Auto-update…", "自动更新…")}</span>
                  {hasRoutine && <b className="surfaceMenuDot" aria-hidden="true" />}
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="surfaceMenuItem"
                data-surface-bookmark=""
                data-surface-snapshot=""
                onClick={() => runAndClose(onBookmarks)}
              >
                {enableSnapshots ? <Camera size={15} /> : <History size={15} />}
                <span>
                  {enableSnapshots
                    ? local("Snapshots & history", "快照与历史")
                    : local("Session history", "历史会话")}
                </span>
                {enableSnapshots && bookmarkCount > 0 && (
                  <b className="surfaceMenuCount">{bookmarkCount}</b>
                )}
              </button>
              {onTranscript && (
                <button
                  type="button"
                  role="menuitem"
                  className="surfaceMenuItem"
                  data-surface-transcript=""
                  onClick={() => runAndClose(onTranscript)}
                >
                  <MessagesSquare size={15} />
                  <span>{local("Conversation log", "对话记录")}</span>
                </button>
              )}
              {showTimeline && onTimeline && (
                <button
                  type="button"
                  role="menuitem"
                  className="surfaceMenuItem narrowMenuOnly"
                  onClick={() => runAndClose(onTimeline)}
                >
                  <CalendarDays size={15} />
                  <span>{tr("查看日程")}</span>
                </button>
              )}

              <div className="surfaceMenuSep" role="separator" />

              {enableFork && (
                <button
                  type="button"
                  role="menuitem"
                  className="surfaceMenuItem"
                  data-surface-fork=""
                  onClick={() => runAndClose(onFork)}
                >
                  <GitBranch size={15} />
                  <span>{local("Fork", "分叉")}</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="surfaceMenuItem"
                data-surface-split=""
                onClick={() => setSplitView(true)}
              >
                <Columns2 size={15} />
                <span>{local("Open in split view", "在分屏中打开")}</span>
                <ChevronRight size={14} className="surfaceMenuChevron" />
              </button>

              <div className="surfaceMenuSep" role="separator" />

              <button
                type="button"
                role="menuitem"
                className="surfaceMenuItem"
                data-surface-share=""
                onClick={() => runAndClose(onShare)}
              >
                <Share2 size={15} />
                <span>{local("Share", "分享")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="surfaceMenuItem"
                data-surface-rename=""
                disabled={renameDisabled}
                onClick={() => runAndClose(onRename)}
              >
                <SquarePen size={15} />
                <span>{renameLabel}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="surfaceMenuItem"
                data-surface-close=""
                disabled={closeDisabled}
                onClick={() => runAndClose(onClose)}
              >
                <Archive size={15} />
                <span>{closeLabel}</span>
              </button>
              <div className="surfaceMenuSep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="surfaceMenuItem dangerItem"
                data-surface-menu-action="delete"
                disabled={deleteDisabled}
                onClick={() => runAndClose(onDelete)}
              >
                <Trash2 size={15} />
                <span>{local("Delete", "删除")}</span>
              </button>
            </>
          ) : (
            <div className="surfaceSplitSub" data-split-menu="">
              <button
                type="button"
                className="surfaceMenuBack"
                onClick={() => setSplitView(false)}
              >
                <ArrowLeft size={14} />
                <span>{local("Split view", "分屏对比")}</span>
              </button>
              <div className="surfaceMenuSep" role="separator" />
              {isSplitOpen && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="surfaceMenuItem"
                    data-split-menu-close=""
                    onClick={() => runAndClose(onCloseSplit)}
                  >
                    <X size={15} />
                    <span>{local("Close split view", "关闭左右分屏")}</span>
                  </button>
                  <div className="surfaceMenuSep" role="separator" />
                </>
              )}
              {enableFork && (
                <button
                  type="button"
                  role="menuitem"
                  className="surfaceMenuItem"
                  data-split-option-fork=""
                  onClick={() => runAndClose(onForkInSplit)}
                >
                  <GitBranch size={15} />
                  <span>
                    {local("Fork & open on right", "分叉并在右侧分屏打开")}
                  </span>
                </button>
              )}
              {enableSnapshots && taskBookmarks.length > 0 && (
                <>
                  <div className="surfaceMenuSep" role="separator" />
                  <div className="surfaceMenuHead">
                    {local("Compare with snapshot", "与本窗口快照对比")}
                  </div>
                  {taskBookmarks.map((cp) => (
                    <button
                      key={cp.id}
                      type="button"
                      role="menuitem"
                      className="surfaceMenuItem"
                      data-split-option-snapshot={cp.id}
                      onClick={() => runAndClose(() => onCompareBookmark(cp.id))}
                    >
                      <Camera size={14} />
                      <span>{cp.snapshotName}</span>
                    </button>
                  ))}
                </>
              )}
              {otherSplitCandidates.length > 0 && (
                <>
                  <div className="surfaceMenuSep" role="separator" />
                  <div className="surfaceMenuHead">
                    {local("Open another view on right", "在右侧打开其他界面")}
                  </div>
                  {otherSplitCandidates.slice(0, 8).map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      role="menuitem"
                      className="surfaceMenuItem"
                      data-split-option-task={cand.id}
                      onClick={() => runAndClose(() => onOpenTaskInSplit(cand.id))}
                    >
                      <PanelsTopLeft size={14} />
                      <span>{cand.title}</span>
                    </button>
                  ))}
                </>
              )}
              {!isSplitOpen &&
                !enableFork &&
                !(enableSnapshots && taskBookmarks.length > 0) &&
                otherSplitCandidates.length === 0 && (
                  <div className="surfaceMenuHead">
                    {local(
                      "Open another item to compare side by side",
                      "再打开一项即可并排分屏对比",
                    )}
                  </div>
                )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
