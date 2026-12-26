import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Camera,
  Eye,
  GitBranch,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { local, locale } from "./i18n";
import type { Task } from "./model";
import {
  buildTimelineRailNodes,
  type TimelineRailNode,
} from "./timelineRailData";
import "./timelineRail.css";

export { buildTimelineRailNodes, type TimelineRailNode };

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

function clampPopoverPosition(anchorRect: DOMRect, railRect: DOMRect): {
  top: number;
  left: number;
} {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cardWidth = Math.min(336, Math.max(240, vw - 64));
  const estimatedHeight = 228;
  const gap = 10;
  const left = Math.max(12, Math.min(railRect.left - cardWidth - gap, vw - cardWidth - 12));
  const centeredTop = anchorRect.top + anchorRect.height / 2 - estimatedHeight / 2;
  const top = Math.max(12, Math.min(centeredTop, vh - estimatedHeight - 12));
  return { top, left };
}

export function PAppTimelineRail({
  task,
  pane = "left",
  activePreviewId,
  onSelectPreview,
  onSaveSnapshot,
  onForkCheckpoint,
}: {
  task: Task;
  pane?: "left" | "right";
  activePreviewId?: string;
  onSelectPreview: (checkpointId: string | null) => void;
  onSaveSnapshot: (checkpointId: string, name: string) => void;
  onForkCheckpoint: (checkpointId: string) => void;
}) {
  const nodes = useMemo(() => buildTimelineRailNodes(task), [task]);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const [cardPos, setCardPos] = useState<{ top: number; left: number } | null>(
    null,
  );
  const railRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setPinned(false);
      setActiveIdx(null);
    }, 150);
  }, [clearCloseTimer]);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  // Reset hover state when switching tasks or if node count shrinks
  useEffect(() => {
    setActiveIdx(null);
    setPinned(false);
  }, [task.id]);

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
    setCardPos(clampPopoverPosition(anchorRect, railRect));
  }, []);

  const openTick = useCallback(
    (idx: number, shouldPin = false) => {
      clearCloseTimer();
      setActiveIdx(idx);
      if (shouldPin) setPinned(true);
      positionForTick(idx);
    },
    [clearCloseTimer, positionForTick],
  );

  // Close on Escape or outside click when pinned
  useEffect(() => {
    if (activeIdx === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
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
  }, [activeIdx, positionForTick]);

  if (nodes.length === 0) return null;

  const focusedNode = activeIdx !== null ? nodes[activeIdx] : undefined;
  const prevNode = activeIdx !== null && activeIdx > 0 ? nodes[activeIdx - 1] : undefined;
  const nextNode =
    activeIdx !== null && activeIdx < nodes.length - 1
      ? nodes[activeIdx + 1]
      : undefined;

  const handleTickClick = (node: TimelineRailNode) => {
    // Clicking the latest tick while in Snapshot preview returns to live latest PApp state
    if (node.isLatest && activePreviewId) {
      onSelectPreview(null);
      setPinned(false);
      setActiveIdx(null);
      return;
    }
    // Clicking a colored Snapshot tick immediately enters Snapshot preview
    if (node.snapshot) {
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
      return cleanPrompt.slice(0, 28);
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
        aria-label={local("Turn & snapshot timeline", "交互与快照时间轴")}
        onMouseEnter={clearCloseTimer}
        onMouseLeave={() => {
          if (!pinned) scheduleClose();
        }}
      >
        {nodes.length >= 4 && (
          <span className="pappTimelineEdgeCount" aria-hidden="true">
            1
          </span>
        )}
        {nodes.map((node) => {
          const isSnapshot = Boolean(node.snapshot);
          const isPaSnapshot = node.snapshotSource === "pa";
          const isActive = activePreviewId
            ? node.snapshot?.id === activePreviewId ||
              node.checkpoint?.id === activePreviewId
            : node.isLatest;
          const isHovered = activeIdx === node.index;
          const label = node.snapshotName
            ? `${node.snapshotName} · ${node.prompt.slice(0, 48)}`
            : node.prompt.slice(0, 60);
          return (
            <button
              key={node.key}
              type="button"
              className={
                "pappTimelineTick" +
                (isSnapshot ? " snapshot" : "") +
                (isPaSnapshot ? " paSnapshot" : "") +
                (isActive ? " active" : "") +
                (isHovered ? " hovered" : "")
              }
              data-timeline-tick={String(node.index)}
              data-has-snapshot={isSnapshot ? "true" : "false"}
              data-snapshot-source={isSnapshot ? node.snapshotSource : undefined}
              data-active={isActive ? "true" : "false"}
              aria-label={label}
              aria-current={isActive ? "step" : undefined}
              onMouseEnter={() => openTick(node.index, false)}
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
        createPortal(
          <div
            ref={cardRef}
            className="timelinePreviewCard"
            data-timeline-preview-card=""
            data-preview-index={String(focusedNode.index)}
            role="dialog"
            aria-label={local("Turn preview", "节点预览")}
            style={{
              top: `${cardPos.top}px`,
              left: `${cardPos.left}px`,
            }}
            onMouseEnter={clearCloseTimer}
            onMouseLeave={() => {
              if (!pinned) scheduleClose();
            }}
          >
            {prevNode && (
              <button
                type="button"
                className="timelineAdjacentItem"
                data-timeline-adjacent="prev"
                onClick={() => openTick(prevNode.index, pinned)}
              >
                <span
                  className={
                    "timelineAdjacentDot" +
                    (prevNode.snapshot
                      ? prevNode.snapshotSource === "pa"
                        ? " paSnapshot"
                        : " snapshot"
                      : "")
                  }
                  aria-hidden="true"
                />
                <span className="timelineAdjacentText">
                  {prevNode.snapshotName
                    ? `${prevNode.snapshotName} · ${prevNode.prompt}`
                    : prevNode.prompt}
                </span>
              </button>
            )}

            <div
              className={
                "timelineFocusCard" +
                (focusedNode.snapshot
                  ? focusedNode.snapshotSource === "pa"
                    ? " hasPaSnapshot"
                    : " hasSnapshot"
                  : "")
              }
              data-timeline-focus-card=""
            >
              <div className="timelineFocusMeta">
                {focusedNode.snapshot && focusedNode.snapshotName && (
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
                <span className="timelineTimeLabel">
                  #{focusedNode.turnNumber ?? focusedNode.index + 1}
                  {focusedNode.at ? ` · ${formatShortTime(focusedNode.at)}` : ""}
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

              {(focusedNode.snapshot ||
                focusedNode.checkpoint ||
                (focusedNode.isLatest && activePreviewId)) && (
                <div className="timelineActionsRow">
                  {focusedNode.isLatest && activePreviewId ? (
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
                      {local("Return to latest", "返回最新")}
                    </button>
                  ) : focusedNode.snapshot ? (
                    <>
                      <button
                        type="button"
                        className="timelineActionBtn primaryAction"
                        data-timeline-preview-btn=""
                        onClick={() => {
                          onSelectPreview(focusedNode.snapshot!.id);
                          setPinned(false);
                          setActiveIdx(null);
                        }}
                      >
                        <Eye size={12} />
                        {local("Preview", "预览快照")}
                      </button>
                      <button
                        type="button"
                        className="timelineActionBtn"
                        data-timeline-fork-btn=""
                        onClick={() => {
                          onForkCheckpoint(focusedNode.snapshot!.id);
                          setPinned(false);
                          setActiveIdx(null);
                        }}
                      >
                        <GitBranch size={12} />
                        {local("Fork", "分叉")}
                      </button>
                    </>
                  ) : focusedNode.checkpoint ? (
                    <>
                      {!focusedNode.isLatest && (
                        <button
                          type="button"
                          className="timelineActionBtn"
                          data-timeline-preview-btn=""
                          onClick={() => {
                            onSelectPreview(focusedNode.checkpoint!.id);
                            setPinned(false);
                            setActiveIdx(null);
                          }}
                        >
                          <Eye size={12} />
                          {local("Preview", "预览")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="timelineActionBtn"
                        data-timeline-save-snapshot-btn=""
                        onClick={() => {
                          onSaveSnapshot(
                            focusedNode.checkpoint!.id,
                            defaultSnapshotNameFor(focusedNode),
                          );
                        }}
                      >
                        <Camera size={12} />
                        {local("Save snapshot", "存为快照")}
                      </button>
                      <button
                        type="button"
                        className="timelineActionBtn"
                        data-timeline-fork-btn=""
                        onClick={() => {
                          onForkCheckpoint(focusedNode.checkpoint!.id);
                          setPinned(false);
                          setActiveIdx(null);
                        }}
                      >
                        <GitBranch size={12} />
                        {local("Fork", "分叉")}
                      </button>
                    </>
                  ) : null}
                </div>
              )}
            </div>

            {nextNode && (
              <button
                type="button"
                className="timelineAdjacentItem"
                data-timeline-adjacent="next"
                onClick={() => openTick(nextNode.index, pinned)}
              >
                <span
                  className={
                    "timelineAdjacentDot" +
                    (nextNode.snapshot
                      ? nextNode.snapshotSource === "pa"
                        ? " paSnapshot"
                        : " snapshot"
                      : "")
                  }
                  aria-hidden="true"
                />
                <span className="timelineAdjacentText">
                  {nextNode.snapshotName
                    ? `${nextNode.snapshotName} · ${nextNode.prompt}`
                    : nextNode.prompt}
                </span>
              </button>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
