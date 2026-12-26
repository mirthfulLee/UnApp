export type PopoverGeometry = {
  placement: "top" | "bottom";
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};

export function computePopoverPosition(input: {
  triggerRect: {
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
  };
  viewportWidth: number;
  viewportHeight: number;
  desiredHeight: number;
  preferredWidth?: number;
  margin?: number;
  gap?: number;
  minHeight?: number;
  maxCapHeight?: number;
  preferredPlacement?: "top" | "bottom";
}): PopoverGeometry {
  const margin = input.margin ?? 12;
  const gap = input.gap ?? 8;
  const preferredWidth = input.preferredWidth ?? 304;
  const minHeight = input.minHeight ?? 180;
  const maxCapHeight = input.maxCapHeight ?? 480;

  const vw = Math.max(240, input.viewportWidth);
  const vh = Math.max(240, input.viewportHeight);
  const width = Math.min(preferredWidth, Math.max(200, vw - margin * 2));
  const maxLeft = Math.max(margin, vw - width - margin);
  const left = Math.round(
    Math.min(Math.max(margin, input.triggerRect.left), maxLeft),
  );

  const spaceAbove = Math.max(0, input.triggerRect.top - margin - gap);
  const spaceBelow = Math.max(0, vh - input.triggerRect.bottom - margin - gap);
  const desiredHeight = Math.max(120, input.desiredHeight);

  // Automatic Vertical Flip: honor preferredPlacement, flipping when the opposite side has more room
  const preferred = input.preferredPlacement ?? "top";
  const placement: "top" | "bottom" =
    preferred === "bottom"
      ? spaceBelow < desiredHeight && spaceAbove > spaceBelow
        ? "top"
        : "bottom"
      : spaceAbove < desiredHeight && spaceBelow > spaceAbove
        ? "bottom"
        : "top";

  const maxViewportHeight = Math.max(120, vh - margin * 2);

  if (placement === "bottom") {
    const available = Math.floor(spaceBelow);
    if (available >= minHeight) {
      const maxHeight = Math.min(maxCapHeight, available);
      const top = Math.round(input.triggerRect.bottom + gap);
      return { placement, left, width, top, maxHeight };
    }
    const maxHeight = Math.min(
      maxCapHeight,
      Math.min(maxViewportHeight, Math.max(minHeight, available)),
    );
    const effectiveHeight = Math.min(desiredHeight, maxHeight);
    const top = Math.round(
      Math.max(
        margin,
        Math.min(input.triggerRect.bottom + gap, vh - margin - effectiveHeight),
      ),
    );
    return {
      placement,
      left,
      width,
      top,
      maxHeight: Math.min(
        maxHeight,
        Math.max(120, Math.floor(vh - margin - top)),
      ),
    };
  }

  const available = Math.floor(spaceAbove);
  if (available >= minHeight) {
    const maxHeight = Math.min(maxCapHeight, available);
    const bottom = Math.round(vh - input.triggerRect.top + gap);
    return { placement, left, width, bottom, maxHeight };
  }
  const maxHeight = Math.min(
    maxCapHeight,
    Math.min(maxViewportHeight, Math.max(minHeight, available)),
  );
  const effectiveHeight = Math.min(desiredHeight, maxHeight);
  const idealBottom = vh - input.triggerRect.top + gap;
  const maxBottom = Math.max(margin, vh - margin - effectiveHeight);
  const bottom = Math.round(Math.max(margin, Math.min(idealBottom, maxBottom)));
  return {
    placement,
    left,
    width,
    bottom,
    maxHeight: Math.min(
      maxHeight,
      Math.max(120, Math.floor(vh - margin - bottom)),
    ),
  };
}
