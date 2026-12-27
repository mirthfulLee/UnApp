import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { local } from "./i18n";
import type { BackendSessionRef } from "./protocol";
import "./contextUsageRing.css";

const RADIUS = 7.2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m >= 10 ? Math.round(m) : Number(m.toFixed(1))}M`;
  }
  if (n >= 1000) {
    const k = n / 1000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
  }
  return String(Math.round(n));
}

function ringTone(ratio: number): "normal" | "warn" | "high" {
  if (ratio >= 0.88) return "high";
  if (ratio >= 0.7) return "warn";
  return "normal";
}

export function ContextUsageRing({
  backendSession,
  onResetContext,
}: {
  backendSession?: BackendSessionRef;
  onResetContext?: () => void;
}) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const open = pinned || hovered;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const hoverCloseTimer = useRef<number | null>(null);

  const hasSession = Boolean(backendSession?.sessionId);
  const usage = backendSession?.contextUsage;
  const rawRatio = hasSession && usage ? usage.ratio : 0;
  const clampedRatio = Math.max(0, Math.min(1, Number.isFinite(rawRatio) ? rawRatio : 0));
  const pct = Math.round(clampedRatio * 100);
  const visualRatio =
    hasSession && clampedRatio > 0 ? Math.max(0.04, clampedRatio) : 0;
  const tone = ringTone(clampedRatio);

  const clearHoverTimer = () => {
    if (hoverCloseTimer.current !== null) {
      window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = null;
    }
  };

  useEffect(() => () => clearHoverTimer(), []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setPinned(false);
        setHovered(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinned(false);
        setHovered(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const updatePosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const popWidth = popoverRef.current?.offsetWidth || 230;
      const popHeight = popoverRef.current?.offsetHeight || 76;
      const margin = 12;
      let left = rect.right - popWidth;
      if (left < margin) left = margin;
      if (left + popWidth > window.innerWidth - margin) {
        left = Math.max(margin, window.innerWidth - popWidth - margin);
      }
      let top = rect.top - popHeight - 8;
      if (top < margin) {
        top = Math.min(window.innerHeight - popHeight - margin, rect.bottom + 8);
      }
      setPos({ left: Math.round(left), top: Math.round(top) });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, hasSession, pct]);

  const summaryLabel =
    hasSession && usage && usage.usedTokens > 0
      ? local(
          `Context used · ${pct}% (${formatCompactTokens(usage.usedTokens)} / ${formatCompactTokens(usage.maxTokens)})`,
          `上下文占用 · ${pct}%（${formatCompactTokens(usage.usedTokens)} / ${formatCompactTokens(usage.maxTokens)}）`,
        )
      : local(`Context used · ${pct}%`, `上下文占用 · ${pct}%`);

  const ariaLabel = summaryLabel;

  return (
    <span
      className="ctxRingWrap"
      onMouseEnter={() => {
        clearHoverTimer();
        setHovered(true);
      }}
      onMouseLeave={() => {
        clearHoverTimer();
        hoverCloseTimer.current = window.setTimeout(() => setHovered(false), 180);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`composerIconBtn ctxRingBtn ctxTone-${tone}`}
        data-context-usage-ring=""
        data-context-ratio={String(pct)}
        data-context-tone={tone}
        data-has-session={hasSession ? "true" : "false"}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={summaryLabel}
        onClick={() => {
          clearHoverTimer();
          if (pinned) {
            setPinned(false);
            setHovered(false);
          } else {
            setPinned(true);
          }
        }}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 20 20"
          aria-hidden="true"
          className="ctxRingSvg"
        >
          <circle
            className="ctxRingTrack"
            cx="10"
            cy="10"
            r={RADIUS}
            fill="none"
            strokeWidth="2.2"
          />
          {visualRatio > 0 && (
            <circle
              className="ctxRingArc"
              cx="10"
              cy="10"
              r={RADIUS}
              fill="none"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - visualRatio)}
              transform="rotate(-90 10 10)"
            />
          )}
        </svg>
      </button>
      {open && (
        <div
          ref={popoverRef}
          className="ctxRingPopover"
          role="dialog"
          aria-label={local("Context usage details", "上下文占用详情")}
          data-context-popover=""
          style={
            pos
              ? { left: `${pos.left}px`, top: `${pos.top}px` }
              : { visibility: "hidden", left: "12px", top: "12px" }
          }
          onMouseEnter={() => clearHoverTimer()}
          onMouseLeave={() => {
            clearHoverTimer();
            hoverCloseTimer.current = window.setTimeout(() => setHovered(false), 160);
          }}
        >
          <div className="ctxRingPopoverSummary" data-context-summary="">
            {summaryLabel}
          </div>
          {hasSession && onResetContext ? (
            <button
              type="button"
              className="ctxRingResetBtn"
              data-context-reset-btn=""
              onClick={() => {
                onResetContext();
                setPinned(false);
                setHovered(false);
              }}
            >
              <RotateCcw size={13} />
              <span>{local("Start fresh context", "开启新上下文")}</span>
            </button>
          ) : (
            <div className="ctxRingPopoverHint">
              {local(
                "A fresh conversation context will start on your next message.",
                "发送下一条消息时将自动开启全新上下文。",
              )}
            </div>
          )}
        </div>
      )}
    </span>
  );
}
