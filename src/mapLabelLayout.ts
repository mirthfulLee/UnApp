export type MapLabelDirection = "top" | "right" | "bottom" | "left";

export type MapLabelPinInput = {
  id: string;
  x: number;
  y: number;
  label: string;
  priority: number;
  /** Pin visual protection radius in CSS pixels (default 16). */
  pinRadius?: number;
  /** Optional pre-measured label width in CSS pixels. */
  width?: number;
  /** Optional pre-measured label height in CSS pixels. */
  height?: number;
  /** When true (e.g. actively hovered pin), forces display even if crowded. */
  forceVisible?: boolean;
};

export type MapLabelViewport = {
  width: number;
  height: number;
  padding?: number;
};

export type MapLabelRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type MapLabelPlacement = {
  id: string;
  visible: boolean;
  direction: MapLabelDirection;
  rect: MapLabelRect;
  compactLabel: string;
};

const DIRECTIONS: readonly MapLabelDirection[] = ["top", "right", "bottom", "left"];
const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/;

/**
 * Strips trailing parenthesized distance/proximity suffixes (e.g. `(0.8 km)`,
 * `（步行 5 分钟）`) from map labels so map chips stay concise and readable.
 */
export function formatCompactMapLabel(rawLabel: string, maxVisualUnits = 22): string {
  let clean = (rawLabel ?? "")
    .replace(/\s*[（(][^()（）]{1,28}(?:km|公里|米|m|分钟|min|步行|骑行|驾车|直达)[^()（）]*[）)]\s*$/iu, "")
    .replace(/\s*[·|]\s*\d+(?:\.\d+)?\s*(?:km|公里|米|m)\b.*$/iu, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean) clean = (rawLabel ?? "").trim();
  if (!clean) return "";

  let units = 0;
  let cutIdx = clean.length;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const w = CJK_RE.test(ch) ? 1.85 : 1;
    if (units + w > maxVisualUnits) {
      cutIdx = Math.max(1, i - 1);
      break;
    }
    units += w;
  }
  if (cutIdx < clean.length) {
    return `${clean.slice(0, cutIdx).trim()}…`;
  }
  return clean;
}

/**
 * Conservatively estimates CSS pixel dimensions of a compact map pill label
 * (`font-size: 11.5px; padding: 3px 8px; line-height: 1.35`).
 */
export function estimateMapLabelSize(label: string): { width: number; height: number } {
  let textW = 0;
  for (const ch of label) {
    textW += CJK_RE.test(ch) ? 13 : 7.4;
  }
  const width = Math.min(204, Math.max(48, Math.ceil(textW + 22)));
  const height = 26;
  return { width, height };
}

/**
 * Returns true if two axis-aligned rectangles overlap (with optional spacing gap).
 */
export function rectsOverlap(a: MapLabelRect, b: MapLabelRect, gap = 0): boolean {
  return !(
    a.right + gap <= b.left ||
    b.right + gap <= a.left ||
    a.bottom + gap <= b.top ||
    b.bottom + gap <= a.top
  );
}

function buildDirectionRect(
  x: number,
  y: number,
  width: number,
  height: number,
  pinRadius: number,
  direction: MapLabelDirection,
): MapLabelRect {
  const offset = pinRadius + 5;
  switch (direction) {
    case "top":
      return {
        left: x - width / 2,
        right: x + width / 2,
        top: y - offset - height,
        bottom: y - offset,
      };
    case "right":
      return {
        left: x + offset,
        right: x + offset + width,
        top: y - height / 2,
        bottom: y + height / 2,
      };
    case "bottom":
      return {
        left: x - width / 2,
        right: x + width / 2,
        top: y + offset,
        bottom: y + offset + height,
      };
    case "left":
      return {
        left: x - offset - width,
        right: x - offset,
        top: y - height / 2,
        bottom: y + height / 2,
      };
  }
}

function isInsideViewport(rect: MapLabelRect, viewport: MapLabelViewport): boolean {
  if (viewport.width <= 0 || viewport.height <= 0) return true;
  const pad = viewport.padding ?? 8;
  return (
    rect.left >= pad &&
    rect.top >= pad &&
    rect.right <= viewport.width - pad &&
    rect.bottom <= viewport.height - pad
  );
}

function overlapArea(a: MapLabelRect, b: MapLabelRect): number {
  const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return dx > 0 && dy > 0 ? dx * dy : 0;
}

/**
 * Deterministic 4-way screen-space collision avoidance for interactive map pin labels.
 *
 * - Processes pins from highest `priority` to lowest (`hovered/selected > shortlisted > rank 1..N`).
 * - Tests `top -> right -> bottom -> left` against all previously placed labels, all pin
 *   circle protection zones, and the map viewport edges.
 * - If all 4 directions collide at the current zoom level, hides the permanent text box
 *   (`visible: false`) while keeping the numbered pin marker clearly visible.
 */
export function computeMapLabelLayout(
  pins: readonly MapLabelPinInput[],
  viewport: MapLabelViewport,
): MapLabelPlacement[] {
  if (pins.length === 0) return [];

  const prepared = pins.map((pin, idx) => {
    const compactLabel = formatCompactMapLabel(pin.label);
    const est = estimateMapLabelSize(compactLabel);
    const pinRadius = pin.pinRadius ?? 16;
    return {
      pin,
      idx,
      compactLabel,
      pinRadius,
      width: pin.width ?? est.width,
      height: pin.height ?? est.height,
      pinBox: {
        left: pin.x - pinRadius,
        right: pin.x + pinRadius,
        top: pin.y - pinRadius,
        bottom: pin.y + pinRadius,
      } satisfies MapLabelRect,
    };
  });

  const ordered = prepared.slice().sort((a, b) => {
    const forceDiff = Number(Boolean(b.pin.forceVisible)) - Number(Boolean(a.pin.forceVisible));
    if (forceDiff !== 0) return forceDiff;
    if (b.pin.priority !== a.pin.priority) return b.pin.priority - a.pin.priority;
    return a.idx - b.idx;
  });

  const placedRects: MapLabelRect[] = [];
  const results = new Array<MapLabelPlacement>(pins.length);
  const labelGap = 5;

  for (const entry of ordered) {
    let chosenDir: MapLabelDirection = "top";
    let chosenRect = buildDirectionRect(
      entry.pin.x,
      entry.pin.y,
      entry.width,
      entry.height,
      entry.pinRadius,
      "top",
    );
    let visible = false;

    for (const dir of DIRECTIONS) {
      const candidate = buildDirectionRect(
        entry.pin.x,
        entry.pin.y,
        entry.width,
        entry.height,
        entry.pinRadius,
        dir,
      );
      if (!isInsideViewport(candidate, viewport)) continue;
      if (placedRects.some((r) => rectsOverlap(candidate, r, labelGap))) continue;
      const hitsAnyPin = prepared.some(
        (other) => other.idx !== entry.idx && rectsOverlap(candidate, other.pinBox, 2),
      );
      if (hitsAnyPin) continue;

      chosenDir = dir;
      chosenRect = candidate;
      visible = true;
      break;
    }

    if (!visible && entry.pin.forceVisible) {
      // Hovered pin always appears: pick the direction that fits inside viewport with minimal overlap
      let bestScore = Number.POSITIVE_INFINITY;
      for (const dir of DIRECTIONS) {
        const candidate = buildDirectionRect(
          entry.pin.x,
          entry.pin.y,
          entry.width,
          entry.height,
          entry.pinRadius,
          dir,
        );
        const outPenalty = isInsideViewport(candidate, viewport) ? 0 : 1_000_000;
        const labelPenalty = placedRects.reduce(
          (acc, r) => acc + overlapArea(candidate, r),
          0,
        );
        const pinPenalty = prepared.reduce(
          (acc, o) => (o.idx === entry.idx ? acc : acc + overlapArea(candidate, o.pinBox)),
          0,
        );
        const score = outPenalty + labelPenalty + pinPenalty * 2;
        if (score < bestScore) {
          bestScore = score;
          chosenDir = dir;
          chosenRect = candidate;
        }
      }
      visible = true;
    }

    if (visible) {
      placedRects.push(chosenRect);
    }

    results[entry.idx] = {
      id: entry.pin.id,
      visible,
      direction: chosenDir,
      rect: chosenRect,
      compactLabel: entry.compactLabel,
    };
  }

  return results;
}
