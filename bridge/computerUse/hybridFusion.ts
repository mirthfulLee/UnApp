import { detectAuthOrCaptchaGate, formatCompactAxTree } from "./guards.ts";
import type {
  AccessibilityElement,
  GateDetection,
  OcrMode,
  OcrTextBlock,
  WindowBounds,
  WindowInfo,
} from "./types.ts";

const WINDOW_CHROME_ROLES = new Set([
  "axclosebutton",
  "axminimizebutton",
  "axzoombutton",
  "axfullscreenbutton",
  "axwindow",
  "axapplication",
  "axtoolbar",
  "axgrowarea",
]);

const GENERIC_CONTAINER_ROLES = new Set([
  "axwindow",
  "axgroup",
  "axscrollarea",
  "axsplitgroup",
  "axwebarea",
  "axpane",
  "axsheet",
  "controltype.window",
  "controltype.pane",
  "controltype.group",
  "controltype.custom",
]);

const GENERIC_LABELS = new Set([
  "",
  "element",
  "axunknown",
  "axgroup",
  "axwindow",
  "axscrollarea",
  "axsplitgroup",
  "axstatictext",
  "axbutton",
  "close",
  "minimize",
  "zoom",
  "full screen",
  "关闭",
  "最小化",
  "缩放",
  "全屏",
]);

const INTERACTIVE_ROLES = new Set([
  "axbutton",
  "axtextfield",
  "axtextarea",
  "axcheckbox",
  "axradiobutton",
  "axpopupbutton",
  "axmenuitem",
  "axlink",
  "axtab",
  "controltype.button",
  "controltype.edit",
  "controltype.hyperlink",
  "controltype.menuitem",
  "controltype.tabitem",
  "controltype.checkbox",
  "controltype.listitem",
]);

function normalizeText(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

export function isWindowChromeElement(el: AccessibilityElement): boolean {
  const role = normalizeText(el.role);
  if (WINDOW_CHROME_ROLES.has(role)) return true;
  const label = normalizeText(el.label);
  if (
    (role === "axbutton" || role === "controltype.button") &&
    (label === "close" ||
      label === "minimize" ||
      label === "zoom" ||
      label === "full screen" ||
      label === "关闭" ||
      label === "最小化" ||
      label === "最大化" ||
      label === "缩放")
  ) {
    return true;
  }
  return false;
}

export function hasMeaningfulAxLabel(el: AccessibilityElement): boolean {
  if (isWindowChromeElement(el)) return false;
  const label = normalizeText(el.label);
  const role = normalizeText(el.role);
  const val = normalizeText(el.value);
  if (label && label !== role && !GENERIC_LABELS.has(label)) {
    return true;
  }
  if (val && val.length >= 2) {
    return true;
  }
  return false;
}

export type AutoOcrDecision = {
  trigger: boolean;
  reason: string;
  meaningfulAxCount: number;
  interactiveAxCount: number;
};

/**
 * Purely structural (zero app-name hardcoding) decision on whether to run local OCR
 * during `inspectWindow`.
 */
export function shouldTriggerAutoOcr(
  elements: readonly AccessibilityElement[],
  window: WindowInfo,
  opts?: {
    ocrMode?: OcrMode;
    gateDetected?: GateDetection;
    minMeaningfulAxNodes?: number;
  },
): AutoOcrDecision {
  const mode = opts?.ocrMode ?? "auto";
  const meaningful = elements.filter(hasMeaningfulAxLabel);
  const interactive = meaningful.filter((el) => {
    const role = normalizeText(el.role);
    return (
      INTERACTIVE_ROLES.has(role) ||
      el.actions.some((a) => /press|invoke|value|toggle/i.test(a))
    );
  });

  if (opts?.gateDetected === "password") {
    return {
      trigger: false,
      reason: "skipped_password_gate",
      meaningfulAxCount: meaningful.length,
      interactiveAxCount: interactive.length,
    };
  }

  if (mode === "never") {
    return {
      trigger: false,
      reason: "mode_never",
      meaningfulAxCount: meaningful.length,
      interactiveAxCount: interactive.length,
    };
  }

  if (mode === "always") {
    return {
      trigger: true,
      reason: "mode_always",
      meaningfulAxCount: meaningful.length,
      interactiveAxCount: interactive.length,
    };
  }

  const threshold = Math.max(1, opts?.minMeaningfulAxNodes ?? 4);
  if (meaningful.length < threshold) {
    return {
      trigger: true,
      reason: `sparse_ax_tree (${meaningful.length} meaningful nodes < ${threshold})`,
      meaningfulAxCount: meaningful.length,
      interactiveAxCount: interactive.length,
    };
  }

  const area = Math.max(0, window.bounds.width) * Math.max(0, window.bounds.height);
  if (area >= 250_000 && interactive.length <= 1 && meaningful.length < 6) {
    return {
      trigger: true,
      reason: `large_canvas_sparse_interactive (${interactive.length} interactive nodes)`,
      meaningfulAxCount: meaningful.length,
      interactiveAxCount: interactive.length,
    };
  }

  return {
    trigger: false,
    reason: `rich_ax_tree (${meaningful.length} meaningful nodes)`,
    meaningfulAxCount: meaningful.length,
    interactiveAxCount: interactive.length,
  };
}

export function computeRectIntersectionArea(
  a: WindowBounds,
  b: WindowBounds,
): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
}

export function computeRectIoU(a: WindowBounds, b: WindowBounds): number {
  const inter = computeRectIntersectionArea(a, b);
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.width) * Math.max(0, a.height);
  const areaB = Math.max(0, b.width) * Math.max(0, b.height);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

export function computeContainmentRatio(
  a: WindowBounds,
  b: WindowBounds,
): number {
  const inter = computeRectIntersectionArea(a, b);
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.width) * Math.max(0, a.height);
  const areaB = Math.max(0, b.width) * Math.max(0, b.height);
  const minArea = Math.min(areaA, areaB);
  return minArea > 0 ? inter / minArea : 0;
}

/**
 * Maps OCR image-pixel bounds (top-left origin) into both:
 * - `relativeBounds`: window-local logical coordinates (`0..window.bounds.width`, `0..window.bounds.height`)
 * - `screenBounds`: screen-absolute coordinates matching macOS AX / Windows UIA `bounds`
 * Automatically accounts for Retina/HiDPI capture scaling (`imageWidth` vs `windowBounds.width`).
 */
export function scaleOcrBoundsToWindow(
  ocrBounds: WindowBounds,
  imageWidth: number,
  imageHeight: number,
  windowBounds: WindowBounds,
): { relativeBounds: WindowBounds; screenBounds: WindowBounds } {
  const scaleX =
    windowBounds.width > 0 && imageWidth > 0
      ? windowBounds.width / imageWidth
      : 1;
  const scaleY =
    windowBounds.height > 0 && imageHeight > 0
      ? windowBounds.height / imageHeight
      : 1;

  const relX = Math.max(0, Math.round(ocrBounds.x * scaleX));
  const relY = Math.max(0, Math.round(ocrBounds.y * scaleY));
  const relW = Math.max(1, Math.round(ocrBounds.width * scaleX));
  const relH = Math.max(1, Math.round(ocrBounds.height * scaleY));

  const relativeBounds: WindowBounds = {
    x: relX,
    y: relY,
    width: relW,
    height: relH,
  };
  const screenBounds: WindowBounds = {
    x: Math.round(windowBounds.x + relX),
    y: Math.round(windowBounds.y + relY),
    width: relW,
    height: relH,
  };
  return { relativeBounds, screenBounds };
}

function textsOverlapSemantically(axEl: AccessibilityElement, ocrText: string): boolean {
  const ocrNorm = normalizeText(ocrText);
  if (!ocrNorm) return false;
  const labelNorm = normalizeText(axEl.label);
  const valNorm = normalizeText(axEl.value);
  for (const candidate of [labelNorm, valNorm]) {
    if (!candidate || GENERIC_LABELS.has(candidate)) continue;
    if (
      candidate === ocrNorm ||
      candidate.includes(ocrNorm) ||
      ocrNorm.includes(candidate)
    ) {
      return true;
    }
  }
  return false;
}

function isRedundantWithAxElement(
  ocrScreenBounds: WindowBounds,
  ocrText: string,
  axEl: AccessibilityElement,
): boolean {
  if (!axEl.bounds || axEl.bounds.width <= 0 || axEl.bounds.height <= 0) {
    return false;
  }
  if (!hasMeaningfulAxLabel(axEl)) {
    return false;
  }
  const role = normalizeText(axEl.role);
  const isContainer = GENERIC_CONTAINER_ROLES.has(role);
  const textMatch = textsOverlapSemantically(axEl, ocrText);
  const iou = computeRectIoU(ocrScreenBounds, axEl.bounds);
  const containment = computeContainmentRatio(ocrScreenBounds, axEl.bounds);

  // Large generic containers should never swallow unrelated OCR text blocks
  if (isContainer) {
    return textMatch && iou >= 0.45;
  }

  // Exact or near-exact spatial overlap with an already-labeled AX control
  if (iou >= 0.5) {
    return true;
  }

  // OCR text is cleanly contained inside a labeled AX control of comparable size or matching text
  const axArea = axEl.bounds.width * axEl.bounds.height;
  const ocrArea = Math.max(1, ocrScreenBounds.width * ocrScreenBounds.height);
  if (containment >= 0.7 && (textMatch || axArea <= ocrArea * 3.5)) {
    return true;
  }

  return false;
}

export type HybridFusionResult = {
  elements: AccessibilityElement[];
  treeText: string;
  gateDetected: GateDetection;
  rawOcrCount: number;
  fusedOcrCount: number;
  dedupedCount: number;
};

/**
 * Fuses native Accessibility elements with offline OCR text blocks into a single
 * addressable element list:
 * - Preserves all native AX elements (with `source: "ax"` and `relativeBounds` when available)
 * - Drops OCR blocks that heavily overlap already-labeled AX controls
 * - Sorts surviving OCR blocks in natural top-to-bottom, left-to-right reading order
 * - Assigns `source: "ocr"`, `role: "ocr_text"`, `text`, `confidence`, `bounds`, and `relativeBounds`
 * - Recomputes `treeText` and re-checks CAPTCHA/password gates across the fused tree
 */
export function fuseAxAndOcrElements(input: {
  window: WindowInfo;
  axElements: readonly AccessibilityElement[];
  ocrBlocks: readonly OcrTextBlock[];
  imageWidth: number;
  imageHeight: number;
  maxElements?: number;
  minConfidence?: number;
}): HybridFusionResult {
  const { window: win, axElements, ocrBlocks, imageWidth, imageHeight } = input;
  const minConfidence = input.minConfidence ?? 0.35;
  const maxElements = Math.max(
    axElements.length,
    Math.min(200, input.maxElements ?? 120),
  );

  const normalizedAx: AccessibilityElement[] = axElements.map((el, idx) => {
    const relativeBounds = el.bounds
      ? {
          x: Math.round(el.bounds.x - win.bounds.x),
          y: Math.round(el.bounds.y - win.bounds.y),
          width: Math.round(el.bounds.width),
          height: Math.round(el.bounds.height),
        }
      : undefined;
    return {
      ...el,
      index: idx,
      source: el.source ?? "ax",
      actions: [...el.actions],
      ...(el.bounds ? { bounds: { ...el.bounds } } : {}),
      ...(relativeBounds ? { relativeBounds } : {}),
    };
  });

  type CandidateOcr = {
    text: string;
    confidence: number;
    screenBounds: WindowBounds;
    relativeBounds: WindowBounds;
  };

  const candidates: CandidateOcr[] = [];
  let dedupedCount = 0;

  for (const block of ocrBlocks) {
    const text = (block.text ?? "").trim();
    if (!text) continue;
    if (block.confidence < minConfidence) continue;
    if (block.bounds.width <= 0 || block.bounds.height <= 0) continue;

    const { relativeBounds, screenBounds } = scaleOcrBoundsToWindow(
      block.bounds,
      imageWidth,
      imageHeight,
      win.bounds,
    );

    const redundant = normalizedAx.some((axEl) =>
      isRedundantWithAxElement(screenBounds, text, axEl),
    );
    if (redundant) {
      dedupedCount += 1;
      continue;
    }

    candidates.push({
      text,
      confidence: Math.round(block.confidence * 1000) / 1000,
      screenBounds,
      relativeBounds,
    });
  }

  // Sort OCR blocks in reading order (row tolerance 14px, then left-to-right)
  candidates.sort((a, b) => {
    const dy = a.relativeBounds.y - b.relativeBounds.y;
    if (Math.abs(dy) > 14) return dy;
    return a.relativeBounds.x - b.relativeBounds.x;
  });

  const remainingSlots = Math.max(0, maxElements - normalizedAx.length);
  const chosenOcr = candidates.slice(0, remainingSlots);

  const ocrElements: AccessibilityElement[] = chosenOcr.map((c, offset) => ({
    index: normalizedAx.length + offset,
    role: "ocr_text",
    label: c.text,
    text: c.text,
    confidence: c.confidence,
    source: "ocr",
    actions: ["click_xy"],
    enabled: true,
    focused: false,
    bounds: c.screenBounds,
    relativeBounds: c.relativeBounds,
  }));

  const fused = [...normalizedAx, ...ocrElements];
  const treeText = formatCompactAxTree(win, fused);
  const gateDetected = detectAuthOrCaptchaGate(win.title, fused, treeText);

  return {
    elements: fused,
    treeText,
    gateDetected,
    rawOcrCount: ocrBlocks.length,
    fusedOcrCount: ocrElements.length,
    dedupedCount,
  };
}
