import { z } from "zod/v4";

export const VIEWPORT_CLASSES = ["desktop", "tablet", "mobile"] as const;
export type ViewportClass = (typeof VIEWPORT_CLASSES)[number];

export const viewportClassSchema = z.enum(VIEWPORT_CLASSES);

export const VIEWPORT_BREAKPOINTS = Object.freeze({
  mobileMax: 639,
  tabletMin: 640,
  tabletMax: 1023,
  desktopMin: 1024,
});

export type InboxPresentation = "split" | "drawer" | "subview";
export type TablePresentation = "table" | "compact-table" | "stacked-cards";
export type BoardPresentation = "columns" | "compact-columns" | "status-tabs";
export type OverlayPresentation = "modal" | "drawer" | "confirm" | "bottom-sheet";
export type FiltersPresentation = "inline" | "compact-wrap" | "drawer-trigger";
export type SchedulePresentation = "multi-day" | "single-day" | "day-stream";
export type DocPresentation = "three-pane" | "drawer-outline" | "stacked-outline";
export type ChartPresentation = "split-kpi" | "compact-grid" | "stacked-toggle";

export type AdaptivePresentation = {
  viewport: ViewportClass;
  archetypeId?: string;
  inbox: InboxPresentation;
  table: TablePresentation;
  board: BoardPresentation;
  overlay: OverlayPresentation;
  filters: FiltersPresentation;
  schedule: SchedulePresentation;
  doc: DocPresentation;
  chart: ChartPresentation;
  effectiveLayout: "cards" | "table";
};

export function classifyViewport(width: number): ViewportClass {
  if (!Number.isFinite(width) || width >= VIEWPORT_BREAKPOINTS.desktopMin) {
    return "desktop";
  }
  if (width >= VIEWPORT_BREAKPOINTS.tabletMin) {
    return "tablet";
  }
  return "mobile";
}

export function readWindowViewport(
  fallback: ViewportClass = "desktop",
): ViewportClass {
  if (
    typeof window !== "undefined" &&
    typeof window.innerWidth === "number" &&
    window.innerWidth > 0
  ) {
    return classifyViewport(window.innerWidth);
  }
  return fallback;
}

export function resolveAdaptivePresentation(
  viewport: ViewportClass,
  archetypeId?: string,
  requestedLayout: "cards" | "table" = "cards",
  overlayKind?: "modal" | "drawer" | "confirm" | null,
): AdaptivePresentation {
  const inbox: InboxPresentation =
    viewport === "desktop"
      ? "split"
      : viewport === "tablet"
        ? "drawer"
        : "subview";

  const table: TablePresentation =
    viewport === "desktop"
      ? "table"
      : viewport === "tablet"
        ? "compact-table"
        : "stacked-cards";

  const board: BoardPresentation =
    viewport === "desktop"
      ? "columns"
      : viewport === "tablet"
        ? "compact-columns"
        : "status-tabs";

  const overlay: OverlayPresentation =
    viewport === "mobile" ? "bottom-sheet" : (overlayKind ?? "modal");

  const filters: FiltersPresentation =
    viewport === "desktop"
      ? "inline"
      : viewport === "tablet"
        ? "compact-wrap"
        : "drawer-trigger";

  const schedule: SchedulePresentation =
    viewport === "desktop"
      ? "multi-day"
      : viewport === "tablet"
        ? "single-day"
        : "day-stream";

  const doc: DocPresentation =
    viewport === "desktop"
      ? "three-pane"
      : viewport === "tablet"
        ? "drawer-outline"
        : "stacked-outline";

  const chart: ChartPresentation =
    viewport === "desktop"
      ? "split-kpi"
      : viewport === "tablet"
        ? "compact-grid"
        : "stacked-toggle";

  const effectiveLayout: "cards" | "table" =
    requestedLayout === "table" && viewport === "mobile"
      ? "cards"
      : requestedLayout;

  return {
    viewport,
    ...(archetypeId ? { archetypeId } : {}),
    inbox,
    table,
    board,
    overlay,
    filters,
    schedule,
    doc,
    chart,
    effectiveLayout,
  };
}
