import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  Camera,
  CameraOff,
  Eye,
  GitBranch,
  LoaderCircle,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { local, locale } from "./i18n";
import { smartTruncate } from "./smartTruncate";
import type { Task } from "./model";
import {
  buildTimelineRailNodes,
  shouldHoldTimelineSwitch,
  type TimelineInFlightTurn,
  type TimelinePointerPoint,
  type TimelineRailNode,
} from "./timelineRailData";
import "./timelineRail.css";

export { buildTimelineRailNodes, type TimelineRailNode, type TimelineInFlightTurn };

const CLOSE_DELAY_MS = 200;
const AIM_HOLD_MS = 180;

function formatShortTime(ts: number): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
    }).format(ts);
  } catch {
    return "";
  }
}

function clampPopoverPosition(
  anchorRect: DOMRect,
  railRect: DOMRect,
  cardHeight = 168,
): {
  top: number;
  left: number;
} {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cardWidth = Math.min(336, Math.max(240, vw - 64));
  const height = Math.max(88, Math.min(cardHeight, vh - 24));
  const gap = 10;
  const left = Math.max(
    12,
    Math.min(railRect.left - cardWidth - gap, vw - cardWidth - 12),
  );
  const centeredTop = anchorRect.top + anchorRect.height / 2 - height / 2;
  const top = Math.max(12, Math.min(centeredTop, vh - height - 12));
  return { top, left };
}

export function PAppTimelineRail({
  task,
  pane = "left",
  inFlightTurn,
  activePreviewId,
  enableSnapshots = false,
  enableFork = false,
  onSelectPreview,
  onSaveSnapshot,
  onRemoveSnapshot,
  onForkCheckpoint,
}: {
  task: Task;
  pane?: "left" | "right";
  inFlightTurn?: TimelineInFlightTurn | null;
  activePreviewId?: string;
  enableSnapshots?: boolean;
  enableFork?: boolean;
  onSelectPreview: (checkpointId: string | null) => void;
  onSaveSnapshot: (checkpointId: string, name: string) => void;
  onRemoveSnapshot?: (checkpointId: string) => void;
  onForkCheckpoint: (checkpointId: string) => void;
}) {
  const nodes = useMemo(
    () =>
      buildTimelineRailNodes(task, {
        inFlightTurn,
        includeSnapshots: enableSnapshots,
      }),
    [task, inFlightTurn, enableSnapshots],
  );
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const [cardPos, setCardPos] = useState<{ top: number; left: number } | null>(
    null,
  );
  const railRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const aimTimerRef = useRef<number | null>(null);
  const lastPointerRef = useRef<TimelinePointerPoint | null>(null);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const clearAimTimer = useCallback(() => {
    if (aimTimerRef.current !== null) {
      window.clearTimeout(aimTimerRef.current);
      aimTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    clearAimTimer();
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      lastPointerRef.current = null;
      setPinned(false);
      setActiveIdx(null);
    }, CLOSE_DELAY_MS);
  }, [clearAimTimer, clearCloseTimer]);

  useEffect(
    () => () => {
      clearCloseTimer();
      clearAimTimer();
    },
    [clearAimTimer, clearCloseTimer],
  );

  // Reset hover state when switching tasks or if node count shrinks
  useEffect(() => {
    clearAimTimer();
    clearCloseTimer();
    lastPointerRef.current = null;
    setActiveIdx(null);
    setPinned(false);
  }, [clearAimTimer, clearCloseTimer, task.id]);

  useEffect(() => {
    if (activeIdx !== null && activeIdx >= nodes.length) {
      setActiveIdx(null);
      setPinned(false);
    }
  }, [activeIdx, nodes.length]);

  const positionForTick = useCallback((idx: number) => {
    const railEl = railRef.current;
    if (!railEl) return;
    const tickEl = railEl.querySelector<HTMLElement>(
      `[data-timeline-tick="${idx}"]`,
    );
    const railRect = railEl.getBoundingClientRect();
    const anchorRect = tickEl ? tickEl.getBoundingClientRect() : railRect;
    const measuredH = cardRef.current?.offsetHeight || 168;
    setCardPos(clampPopoverPosition(anchorRect, railRect, measuredH));
  }, []);

  const openTick = useCallback(
    (idx: number, shouldPin = false) => {
      clearAimTimer();
      clearCloseTimer();
      setActiveIdx(idx);
      if (shouldPin) setPinned(true);
      positionForTick(idx);
    },
    [clearAimTimer, clearCloseTimer, positionForTick],
  );

  // Re-clamp vertical alignment once the actual card height mounts/changes
  useLayoutEffect(() => {
    if (activeIdx === null) return;
    positionForTick(activeIdx);
  }, [activeIdx, nodes, positionForTick]);

  // Close on Escape or outside click when pinned
  useEffect(() => {
    if (activeIdx === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        clearAimTimer();
        setPinned(false);
        setActiveIdx(null);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        !target ||
        railRef.current?.contains(target) ||
        cardRef.current?.contains(target)
      ) {
        return;
      }
      clearAimTimer();
      setPinned(false);
      setActiveIdx(null);
    };
    const onResize = () => {
      if (activeIdx !== null) positionForTick(activeIdx);
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [activeIdx, clearAimTimer, positionForTick]);

  if (nodes.length === 0) return null;

  const focusedNode = activeIdx !== null ? nodes[activeIdx] : undefined;

  const handleTickMouseEnter = (
    idx: number,
    e: ReactMouseEvent<HTMLButtonElement>,
  ) => {
    const curr: TimelinePointerPoint = { x: e.clientX, y: e.clientY };
    const prev = lastPointerRef.current;
    lastPointerRef.current = curr;

    // Diagonal pointer-aim stability (R69): if moving leftward from the current tick
    // toward the open preview card, hold the active tick briefly instead of flipping
    // immediately when grazing a neighbor tick.
    if (
      activeIdx !== null &&
      activeIdx !== idx &&
      cardRef.current &&
      shouldHoldTimelineSwitch(prev, curr, cardRef.current.getBoundingClientRect())
    ) {
      clearCloseTimer();
      clearAimTimer();
      aimTimerRef.current = window.setTimeout(() => {
        aimTimerRef.current = null;
        openTick(idx, false);
      }, AIM_HOLD_MS);
      return;
    }

    openTick(idx, false);
  };

  const handleRailMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    lastPointerRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleTickClick = (node: TimelineRailNode) => {
    if (node.inFlight) {
      openTick(node.index, true);
      return;
    }
    // Clicking the latest tick while in Snapshot preview returns to live latest PApp state
    if (node.isLatest && activePreviewId) {
      onSelectPreview(null);
      setPinned(false);
      setActiveIdx(null);
      return;
    }
    // Clicking a colored Snapshot tick immediately enters Snapshot preview
    if (enableSnapshots && node.snapshot) {
      if (activePreviewId === node.snapshot.id) {
        onSelectPreview(null);
      } else {
        onSelectPreview(node.snapshot.id);
      }
      setPinned(false);
      return;
    }
    // Clicking an ordinary turn tick with a checkpoint previews that checkpoint
    if (node.checkpoint) {
      if (activePreviewId === node.checkpoint.id) {
        onSelectPreview(null);
      } else if (!node.isLatest) {
        onSelectPreview(node.checkpoint.id);
      } else {
        openTick(node.index, true);
      }
      return;
    }
    // Otherwise pin the floating preview card
    openTick(node.index, true);
  };

  const defaultSnapshotNameFor = (node: TimelineRailNode): string => {
    const cleanPrompt = node.prompt.replace(/\s+/g, " ").trim();
    if (cleanPrompt.length >= 2) {
      return smartTruncate(cleanPrompt, 28);
    }
    return local(
      `Snapshot ${node.turnNumber ?? node.index + 1}`,
      `快照 ${node.turnNumber ?? node.index + 1}`,
    );
  };

  return (
    <>
      <div
        ref={railRef}
        className={"pappTimelineRail" + (activeIdx !== null ? " open" : "")}
        data-papp-timeline-rail=""
        data-rail-pane={pane}
        data-turn-count={String(nodes.length)}
        role="navigation"
        aria-label={
          enableSnapshots
            ? local("Turn & snapshot timeline", "交互与快照时间轴")
            : local("Session history timeline", "历史会话时间轴")
        }
        onMouseEnter={clearCloseTimer}
        onMouseMove={handleRailMouseMove}
        onMouseLeave={() => {
          clearAimTimer();
          if (!pinned) scheduleClose();
        }}
      >
        {nodes.length >= 4 && (
          <span className="pappTimelineEdgeCount" aria-hidden="true">
            1
          </span>
        )}
        {nodes.map((node) => {
          const isSnapshot = Boolean(enableSnapshots && node.snapshot);
          const isPaSnapshot = isSnapshot && node.snapshotSource === "pa";
          const isInFlight = Boolean(node.inFlight);
          const isActive = activePreviewId
            ? (isSnapshot && node.snapshot?.id === activePreviewId) ||
              node.checkpoint?.id === activePreviewId
            : node.isLatest;
          const isHovered = activeIdx === node.index;
          const label =
            isSnapshot && node.snapshotName
              ? `${node.snapshotName} · ${smartTruncate(node.prompt, 48)}`
              : smartTruncate(node.prompt, 60);
          return (
            <button
              key={node.key}
              type="button"
              className={
                "pappTimelineTick" +
                (isSnapshot ? " snapshot" : "") +
                (isPaSnapshot ? " paSnapshot" : "") +
                (isInFlight ? " inFlight" : "") +
                (isActive ? " active" : "") +
                (isHovered ? " hovered" : "")
              }
              data-timeline-tick={String(node.index)}
              data-has-snapshot={isSnapshot ? "true" : "false"}
              data-snapshot-source={isSnapshot ? node.snapshotSource : undefined}
              data-in-flight={isInFlight ? "true" : undefined}
              data-active={isActive ? "true" : "false"}
              aria-label={label}
              aria-current={isActive ? "step" : undefined}
              onMouseEnter={(e) => handleTickMouseEnter(node.index, e)}
              onFocus={() => openTick(node.index, false)}
              onClick={() => handleTickClick(node)}
            >
              <span className="pappTimelineTickBar" aria-hidden="true" />
            </button>
          );
        })}
        {nodes.length >= 4 && (
          <span className="pappTimelineEdgeCount" aria-hidden="true">
            {nodes.length}
          </span>
        )}
      </div>

      {focusedNode &&
        cardPos &&
        typeof document !== "undefined" &&
        (() => {
          const focusedIsSnapshot = Boolean(
            enableSnapshots && focusedNode.snapshot,
          );
          const focusedTargetCp =
            (focusedIsSnapshot ? focusedNode.snapshot : undefined) ??
            focusedNode.checkpoint;
          const isReturnLatest = Boolean(
            activePreviewId &&
              (focusedNode.isLatest ||
                (focusedTargetCp && activePreviewId === focusedTargetCp.id)),
          );
          const canPreviewTurn = Boolean(
            !isReturnLatest && focusedTargetCp && !focusedNode.isLatest,
          );
          const canRemoveSnapshot = Boolean(
            enableSnapshots &&
              focusedIsSnapshot &&
              focusedTargetCp &&
              onRemoveSnapshot &&
              !(focusedNode.isLatest && activePreviewId),
          );
          const canSaveSnapshot = Boolean(
            enableSnapshots &&
              !focusedIsSnapshot &&
              focusedTargetCp &&
              !(focusedNode.isLatest && activePreviewId),
          );
          const canForkTurn = Boolean(
            enableFork &&
              focusedTargetCp &&
              !(focusedNode.isLatest && activePreviewId),
          );
          const hasActions = Boolean(
            !focusedNode.inFlight &&
              (isReturnLatest ||
                canPreviewTurn ||
                canRemoveSnapshot ||
                canSaveSnapshot ||
                canForkTurn),
          );
          return createPortal(
            <div
              ref={cardRef}
              className={
                "timelinePreviewCard" +
                (focusedIsSnapshot
                  ? focusedNode.snapshotSource === "pa"
                    ? " hasPaSnapshot"
                    : " hasSnapshot"
                  : focusedNode.inFlight
                    ? " isInFlight"
                    : "")
              }
              data-timeline-preview-card=""
              data-preview-index={String(focusedNode.index)}
              data-in-flight={focusedNode.inFlight ? "true" : undefined}
              role="dialog"
              aria-label={local("Turn preview", "节点预览")}
              style={{
                top: `${cardPos.top}px`,
                left: `${cardPos.left}px`,
              }}
              onMouseEnter={() => {
                clearAimTimer();
                clearCloseTimer();
              }}
              onMouseLeave={() => {
                if (!pinned) scheduleClose();
              }}
            >
              <div className="timelineFocusCard" data-timeline-focus-card="">
                <div className="timelineFocusMeta">
                  {focusedIsSnapshot && focusedNode.snapshotName && (
                    <span
                      className={
                        "timelineSnapshotBadge" +
                        (focusedNode.snapshotSource === "pa" ? " pa" : "")
                      }
                      data-timeline-snapshot-badge=""
                      data-snapshot-source={focusedNode.snapshotSource}
                    >
                      {focusedNode.snapshotSource === "pa" ? (
                        <Sparkles size={11} />
                      ) : (
                        <Camera size={11} />
                      )}
                      <span className="timelineSnapshotBadgeText">
                        {focusedNode.snapshotName}
                      </span>
                      {focusedNode.snapshotSource === "pa" && (
                        <span className="timelineSnapshotSourceTag">PA</span>
                      )}
                    </span>
                  )}
                  {focusedNode.inFlight && (
                    <span
                      className="timelineInFlightBadge"
                      data-timeline-in-flight-badge=""
                    >
                      <LoaderCircle size={11} className="spin" />
                      <span>{local("Generating…", "生成中…")}</span>
                    </span>
                  )}
                  <span className="timelineTimeLabel">
                    #{focusedNode.turnNumber ?? focusedNode.index + 1}
                    {focusedNode.at
                      ? ` · ${formatShortTime(focusedNode.at)}`
                      : ""}
                  </span>
                </div>

                <p className="timelinePromptText" dir="auto">
                  {focusedNode.prompt}
                </p>

                {focusedNode.answer && (
                  <p className="timelineAnswerText" dir="auto">
                    {focusedNode.answer}
                  </p>
                )}

                {hasActions && (
                  <div className="timelineActionsRow">
                    {isReturnLatest && (
                      <button
                        type="button"
                        className="timelineActionBtn primaryAction"
                        data-timeline-return-latest=""
                        onClick={() => {
                          onSelectPreview(null);
                          setPinned(false);
                          setActiveIdx(null);
                        }}
                      >
                        <RotateCcw size={12} />
                        {local("Back to latest", "返回最新")}
                      </button>
                    )}
                    {canPreviewTurn && focusedTargetCp && (
                      <button
                        type="button"
                        className={
                          "timelineActionBtn" +
                          (focusedIsSnapshot ? " primaryAction" : "")
                        }
                        data-timeline-preview-btn=""
                        onClick={() => {
                          onSelectPreview(focusedTargetCp.id);
                          setPinned(false);
                          setActiveIdx(null);
                        }}
                      >
                        <Eye size={12} />
                        {focusedIsSnapshot
                          ? local("Preview", "预览快照")
                          : local("Preview", "预览")}
                      </button>
                    )}
                    {canRemoveSnapshot && focusedTargetCp && onRemoveSnapshot && (
                      <button
                        type="button"
                        className="timelineActionBtn"
                        data-timeline-remove-snapshot-btn=""
                        onClick={() => {
                          onRemoveSnapshot(focusedTargetCp.id);
                        }}
                      >
                        <CameraOff size={12} />
                        {local("Remove snapshot", "取消快照")}
                      </button>
                    )}
                    {canSaveSnapshot && focusedTargetCp && (
                      <button
                        type="button"
                        className="timelineActionBtn"
                        data-timeline-save-snapshot-btn=""
                        onClick={() => {
                          onSaveSnapshot(
                            focusedTargetCp.id,
                            defaultSnapshotNameFor(focusedNode),
                          );
                        }}
                      >
                        <Camera size={12} />
                        {local("Save snapshot", "存为快照")}
                      </button>
                    )}
                    {canForkTurn && focusedTargetCp && (
                      <button
                        type="button"
                        className="timelineActionBtn"
                        data-timeline-fork-btn=""
                        onClick={() => {
                          onForkCheckpoint(focusedTargetCp.id);
                          setPinned(false);
                          setActiveIdx(null);
                        }}
                      >
                        <GitBranch size={12} />
                        {local("Fork", "分叉")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>,
            document.body,
          );
        })()}
    </>
  );
}
