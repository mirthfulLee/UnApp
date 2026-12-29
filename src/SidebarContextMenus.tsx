import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Camera,
  Columns2,
  GitBranch,
  History,
  MessagesSquare,
  Pause,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  Share2,
  SquarePen,
  Trash2,
} from "lucide-react";
import { local } from "./i18n";
import { computePopoverPosition, type PopoverGeometry } from "./popoverPosition";

export type ContextMenuAnchor =
  | { kind: "point"; x: number; y: number }
  | {
      kind: "rect";
      top: number;
      bottom: number;
      left: number;
      right: number;
      width: number;
    };

function anchorToTriggerRect(anchor: ContextMenuAnchor) {
  if (anchor.kind === "rect") {
    return {
      top: anchor.top,
      bottom: anchor.bottom,
      left: anchor.left,
      right: anchor.right,
      width: anchor.width,
    };
  }
  return {
    top: anchor.y,
    bottom: anchor.y,
    left: anchor.x,
    right: anchor.x,
    width: 0,
  };
}

function usePortaledContextMenu(
  anchor: ContextMenuAnchor,
  desiredHeight: number,
  preferredWidth: number,
  onClose: () => void,
) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [geom, setGeom] = useState<PopoverGeometry>(() =>
    computePopoverPosition({
      triggerRect: anchorToTriggerRect(anchor),
      viewportWidth: typeof window !== "undefined" ? window.innerWidth : 1280,
      viewportHeight: typeof window !== "undefined" ? window.innerHeight : 800,
      desiredHeight,
      preferredWidth,
      margin: 10,
      gap: anchor.kind === "point" ? 2 : 6,
      minHeight: 120,
      maxCapHeight: 420,
      preferredPlacement: "bottom",
    }),
  );

  useLayoutEffect(() => {
    const recalc = () => {
      const measuredHeight = menuRef.current?.offsetHeight || desiredHeight;
      setGeom(
        computePopoverPosition({
          triggerRect: anchorToTriggerRect(anchor),
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          desiredHeight: measuredHeight,
          preferredWidth,
          margin: 10,
          gap: anchor.kind === "point" ? 2 : 6,
          minHeight: 120,
          maxCapHeight: 420,
          preferredPlacement: "bottom",
        }),
      );
    };
    recalc();
    window.addEventListener("resize", recalc);
    return () => window.removeEventListener("resize", recalc);
  }, [anchor, desiredHeight, preferredWidth]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose]);

  const style: React.CSSProperties = {
    position: "fixed",
    left: `${geom.left}px`,
    width: `${geom.width}px`,
    maxHeight: `${geom.maxHeight}px`,
    ...(geom.top !== undefined
      ? { top: `${geom.top}px` }
      : { bottom: `${geom.bottom ?? 10}px` }),
  };

  return { menuRef, style };
}

export type PAppContextMenuProps = {
  taskId: string;
  taskTitle: string;
  isPinned: boolean;
  hasRoutine?: boolean;
  snapshotCount: number;
  canOpenInSplit: boolean;
  enableSnapshots?: boolean;
  enableFork?: boolean;
  anchor: ContextMenuAnchor;
  onPin: () => void;
  onRoutine?: () => void;
  onRename: () => void;
  onSnapshots: () => void;
  onTranscript: () => void;
  onFork: () => void;
  onShare?: () => void;
  onOpenInSplit: () => void;
  onDelete: () => void;
  onClose: () => void;
};

export function PAppContextMenu({
  taskId,
  taskTitle,
  isPinned,
  hasRoutine = false,
  snapshotCount,
  canOpenInSplit,
  enableSnapshots = false,
  enableFork = false,
  anchor,
  onPin,
  onRoutine,
  onRename,
  onSnapshots,
  onTranscript,
  onFork,
  onShare,
  onOpenInSplit,
  onDelete,
  onClose,
}: PAppContextMenuProps) {
  const { menuRef, style } = usePortaledContextMenu(anchor, 286, 220, onClose);
  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return createPortal(
    <div
      ref={menuRef}
      className="ctxMenuPopover"
      role="menu"
      aria-label={local("More actions", "更多操作") + " · " + taskTitle}
      data-papp-context-menu={taskId}
      style={style}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        className="ctxMenuItem"
        data-papp-menu-pin={taskId}
        onClick={() => run(onPin)}
      >
        {isPinned ? <PinOff size={15} /> : <Pin size={15} />}
        <span>
          {isPinned
            ? local("Unpin", "取消置顶")
            : local("Pin", "置顶")}
        </span>
      </button>
      {onRoutine && (
        <button
          type="button"
          role="menuitem"
          className="ctxMenuItem"
          data-papp-menu-routine={taskId}
          onClick={() => run(onRoutine)}
        >
          <RefreshCw size={15} />
          <span>{local("Auto-update…", "自动更新…")}</span>
          {hasRoutine && <b className="surfaceMenuDot" aria-hidden="true" />}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        className="ctxMenuItem"
        data-papp-menu-rename={taskId}
        onClick={() => run(onRename)}
      >
        <SquarePen size={15} />
        <span>{local("Rename", "重命名")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="ctxMenuItem"
        data-papp-menu-snapshots={taskId}
        onClick={() => run(onSnapshots)}
      >
        {enableSnapshots ? <Camera size={15} /> : <History size={15} />}
        <span>
          {enableSnapshots
            ? local("Snapshots & history", "快照与历史")
            : local("Session history", "历史会话")}
        </span>
        {enableSnapshots && snapshotCount > 0 && (
          <b className="surfaceMenuCount">{snapshotCount}</b>
        )}
      </button>
      <button
        type="button"
        role="menuitem"
        className="ctxMenuItem"
        data-papp-menu-transcript={taskId}
        onClick={() => run(onTranscript)}
      >
        <MessagesSquare size={15} />
        <span>{local("Conversation log", "对话记录")}</span>
      </button>
      {enableFork && (
        <button
          type="button"
          role="menuitem"
          className="ctxMenuItem"
          data-papp-menu-fork={taskId}
          onClick={() => run(onFork)}
        >
          <GitBranch size={15} />
          <span>{local("Fork", "分叉")}</span>
        </button>
      )}
      {onShare && (
        <button
          type="button"
          role="menuitem"
          className="ctxMenuItem"
          data-papp-menu-share={taskId}
          onClick={() => run(onShare)}
        >
          <Share2 size={15} />
          <span>{local("Share", "分享")}</span>
        </button>
      )}
      {canOpenInSplit && (
        <button
          type="button"
          role="menuitem"
          className="ctxMenuItem"
          data-papp-menu-split={taskId}
          onClick={() => run(onOpenInSplit)}
        >
          <Columns2 size={15} />
          <span>{local("Open in split view", "在分屏中打开")}</span>
        </button>
      )}
      <div className="surfaceMenuSep" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="ctxMenuItem dangerItem"
        data-papp-menu-delete={taskId}
        onClick={() => run(onDelete)}
      >
        <Trash2 size={15} />
        <span>{local("Delete", "删除")}</span>
      </button>
    </div>,
    document.body,
  );
}

export type PaContextMenuProps = {
  paId: string;
  paName: string;
  paused: boolean;
  canDelete: boolean;
  anchor: ContextMenuAnchor;
  onEdit: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
  onClose: () => void;
};

export function PaContextMenu({
  paId,
  paName,
  paused,
  canDelete,
  anchor,
  onEdit,
  onTogglePause,
  onDelete,
  onClose,
}: PaContextMenuProps) {
  const { menuRef, style } = usePortaledContextMenu(anchor, 152, 206, onClose);
  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return createPortal(
    <div
      ref={menuRef}
      className="ctxMenuPopover"
      role="menu"
      aria-label={local("Assistant actions", "PA 操作") + " · " + paName}
      data-pa-context-menu={paId}
      style={style}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        className="ctxMenuItem"
        data-pa-menu-edit=""
        onClick={() => run(onEdit)}
      >
        <SquarePen size={15} />
        <span>{local("Edit PA…", "编辑资料…")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="ctxMenuItem"
        data-pa-menu-toggle-pause=""
        onClick={() => run(onTogglePause)}
      >
        {paused ? <Play size={15} /> : <Pause size={15} />}
        <span>
          {paused
            ? local("Resume PA", "恢复此 PA")
            : local("Pause PA", "暂停此 PA")}
        </span>
      </button>
      <div className="surfaceMenuSep" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="ctxMenuItem dangerItem"
        data-pa-menu-delete=""
        disabled={!canDelete}
        title={
          !canDelete
            ? local("Keep at least one assistant", "至少保留一位 PA")
            : undefined
        }
        onClick={() => {
          if (canDelete) run(onDelete);
        }}
      >
        <Trash2 size={15} />
        <span>{local("Delete PA…", "删除此 PA…")}</span>
      </button>
    </div>,
    document.body,
  );
}
