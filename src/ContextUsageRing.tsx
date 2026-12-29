import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { local } from "./i18n.ts";
import type { BackendContextUsage, BackendSessionRef } from "./protocol.ts";
import {
  formatCompactTokens,
  resolveContextRingState,
  resolveDefaultContextWindow,
  ringTone,
  type ContextRingState,
  type ContextRingTone,
} from "./contextUsageRingModel.ts";
import "./contextUsageRing.css";

export {
  formatCompactTokens,
  resolveContextRingState,
  resolveDefaultContextWindow,
  ringTone,
  type ContextRingState,
  type ContextRingTone,
};

const RADIUS = 7.2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function ContextUsageRing({
  backendSession,
  contextUsage,
  agentId,
  modelId,
  onResetContext,
}: {
  backendSession?: BackendSessionRef;
  contextUsage?: BackendContextUsage;
  agentId?: string;
  modelId?: string;
  onResetContext?: () => void;
}) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const open = pinned || hovered;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const hoverCloseTimer = useRef<number | null>(null);

  const state = resolveContextRingState({
    backendSession,
    contextUsage,
    agentId,
    modelId,
  });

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
      const popWidth = popoverRef.current?.offsetWidth || 242;
      const popHeight = popoverRef.current?.offsetHeight || 92;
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
  }, [open, state.hasSession, state.pct, state.turnCount]);

  const maxStr = formatCompactTokens(state.maxTokens);
  const usedStr = `${state.estimated ? "~" : ""}${formatCompactTokens(state.usedTokens)}`;

  const summaryLabel = state.hasUsage
    ? `${state.pct}% · ${usedStr} / ${maxStr} tokens`
    : local(
        `New session · ${maxStr} token window`,
        `尚未发送请求 · 上限 ${maxStr} tokens`,
      );

  const buttonTitle = state.hasUsage
    ? local(
        `Session context · ${state.pct}% (${usedStr} / ${maxStr} tokens)`,
        `会话上下文 · ${state.pct}%（${usedStr} / ${maxStr} tokens）`,
      )
    : local(
        `Session context · 0% (${maxStr} token window)`,
        `会话上下文 · 0%（上限 ${maxStr} tokens）`,
      );

  const turnLabel =
    state.turnCount > 0
      ? local(
          state.turnCount === 1 ? "1 turn" : `${state.turnCount} turns`,
          `已复用 ${state.turnCount} 轮`,
        )
      : "";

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
        className={
          `composerIconBtn ctxRingBtn ctxTone-${state.tone}` +
          (state.hasUsage ? "" : " ctxRingEmpty")
        }
        data-testid="composer-context-ring"
        data-context-usage-ring=""
        data-context-ratio={String(state.pct)}
        data-context-tone={state.tone}
        data-has-session={state.hasSession ? "true" : "false"}
        aria-label={buttonTitle}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={buttonTitle}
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
          width="17"
          height="17"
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
            strokeWidth="2.15"
          />
          {state.visualRatio > 0 && (
            <circle
              className="ctxRingArc"
              cx="10"
              cy="10"
              r={RADIUS}
              fill="none"
              strokeWidth="2.15"
              strokeLinecap="round"
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - state.visualRatio)}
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
          aria-label={local("Session context", "会话上下文")}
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
          <div className="ctxRingPopoverHead">
            <span className="ctxRingPopoverTitle">
              {local("Session context", "会话上下文")}
            </span>
            {turnLabel && (
              <span className="ctxRingTurnBadge" data-context-turns="">
                {turnLabel}
              </span>
            )}
          </div>
          <div className="ctxRingPopoverSummary" data-context-summary="">
            {summaryLabel}
          </div>
          {state.hasSession && onResetContext ? (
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
              <span>{local("Reset context", "重置上下文")}</span>
            </button>
          ) : (
            <div className="ctxRingPopoverHint">
              {local(
                "Your next message starts a fresh session context window.",
                "发送下一条消息时将自动开启全新上下文窗口。",
              )}
            </div>
          )}
        </div>
      )}
    </span>
  );
}
