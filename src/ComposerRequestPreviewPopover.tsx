import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  computePopoverPosition,
  type PopoverGeometry,
} from "./popoverPosition";

const HOVER_CLOSE_DELAY_MS = 120;

export function useRequestHoverPreview(fullText: string) {
  const popoverId = useId();
  const triggerRef = useRef<HTMLElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const openNow = useCallback(() => {
    if (!fullText.trim()) return;
    clearCloseTimer();
    setOpen(true);
  }, [clearCloseTimer, fullText]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  const closeNow = useCallback(() => {
    clearCloseTimer();
    setOpen(false);
  }, [clearCloseTimer]);

  useEffect(() => {
    if (!fullText.trim()) {
      closeNow();
    }
  }, [closeNow, fullText]);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  const onPointerEnter = useCallback(
    (e: ReactPointerEvent) => {
      if (e.pointerType === "touch") return;
      openNow();
    },
    [openNow],
  );

  const onBlur = useCallback(
    (e: FocusEvent) => {
      const next = e.relatedTarget as Node | null;
      if (
        next &&
        (triggerRef.current?.contains(next) ||
          popoverRef.current?.contains(next))
      ) {
        return;
      }
      closeNow();
    },
    [closeNow],
  );

  return {
    open: open && Boolean(fullText.trim()),
    popoverId,
    triggerRef,
    popoverRef,
    openNow,
    scheduleClose,
    closeNow,
    triggerHandlers: {
      onMouseEnter: openNow,
      onPointerEnter,
      onMouseLeave: scheduleClose,
      onFocus: openNow,
      onBlur,
    },
  };
}

export function ComposerRequestPreviewPopover({
  open,
  popoverId,
  fullText,
  kind,
  triggerRef,
  popoverRef,
  onEnter,
  onLeave,
  onClose,
}: {
  open: boolean;
  popoverId: string;
  fullText: string;
  kind: "running" | "queued";
  triggerRef: RefObject<HTMLElement | null>;
  popoverRef: RefObject<HTMLDivElement | null>;
  onEnter: () => void;
  onLeave: () => void;
  onClose: () => void;
}) {
  const [pos, setPos] = useState<PopoverGeometry | null>(null);

  const updatePos = useCallback(() => {
    const trEl = triggerRef.current;
    if (!trEl || typeof window === "undefined") return;
    const rect = trEl.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const maxCapHeight = Math.min(260, Math.max(120, Math.floor(vh * 0.42)));
    const preferredWidth = Math.min(
      Math.max(Math.round(rect.width), 320),
      620,
    );
    const measuredH = popoverRef.current
      ? Math.min(
          maxCapHeight,
          Math.max(48, popoverRef.current.scrollHeight + 2),
        )
      : Math.min(maxCapHeight, 140);
    setPos(
      computePopoverPosition({
        triggerRect: rect,
        viewportWidth: vw,
        viewportHeight: vh,
        desiredHeight: measuredH,
        preferredWidth,
        margin: 12,
        gap: 8,
        minHeight: 72,
        maxCapHeight,
        preferredPlacement: "top",
      }),
    );
  }, [popoverRef, triggerRef]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    updatePos();
  }, [open, fullText, updatePos]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose, updatePos]);

  if (!open || !fullText.trim() || typeof document === "undefined") return null;

  const style: React.CSSProperties = pos
    ? {
        position: "fixed",
        left: `${pos.left}px`,
        width: `${pos.width}px`,
        maxHeight: `${pos.maxHeight}px`,
        top: pos.top !== undefined ? `${pos.top}px` : "auto",
        bottom: pos.bottom !== undefined ? `${pos.bottom}px` : "auto",
      }
    : { position: "fixed", visibility: "hidden" };

  return createPortal(
    <div
      ref={popoverRef}
      id={popoverId}
      role="tooltip"
      className="requestPreviewPopover"
      data-request-preview-popover="true"
      data-request-preview-kind={kind}
      data-placement={pos?.placement ?? "top"}
      style={style}
      onMouseEnter={onEnter}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") onEnter();
      }}
      onMouseLeave={onLeave}
    >
      <div className="requestPreviewBody" data-request-preview-body="true">
        {fullText}
      </div>
    </div>,
    document.body,
  );
}
