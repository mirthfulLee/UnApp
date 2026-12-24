import { useEffect, useState, type RefObject } from "react";
import {
  classifyViewport,
  readWindowViewport,
  VIEWPORT_BREAKPOINTS,
  type ViewportClass,
} from "./ui/responsive.ts";

export function useViewport(
  containerRef?: RefObject<HTMLElement | null>,
): ViewportClass {
  const [viewport, setViewport] = useState<ViewportClass>(() => {
    const width = containerRef?.current?.clientWidth;
    if (width && width > 0) return classifyViewport(width);
    return readWindowViewport();
  });

  useEffect(() => {
    if (typeof window === "undefined") return;

    const measure = () => {
      const el = containerRef?.current;
      const width =
        el && el.clientWidth > 0 ? el.clientWidth : window.innerWidth;
      const next = classifyViewport(width);
      setViewport((prev) => (prev === next ? prev : next));
    };

    measure();

    const mqDesktop =
      typeof window.matchMedia === "function"
        ? window.matchMedia(`(min-width: ${VIEWPORT_BREAKPOINTS.desktopMin}px)`)
        : null;
    const mqTablet =
      typeof window.matchMedia === "function"
        ? window.matchMedia(`(min-width: ${VIEWPORT_BREAKPOINTS.tabletMin}px)`)
        : null;

    window.addEventListener("resize", measure, { passive: true });
    mqDesktop?.addEventListener?.("change", measure);
    mqTablet?.addEventListener?.("change", measure);

    let observer: ResizeObserver | null = null;
    const target = containerRef?.current;
    if (target && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(target);
    }

    return () => {
      window.removeEventListener("resize", measure);
      mqDesktop?.removeEventListener?.("change", measure);
      mqTablet?.removeEventListener?.("change", measure);
      observer?.disconnect();
    };
  }, [containerRef]);

  useEffect(() => {
    if (typeof document !== "undefined" && !containerRef) {
      document.documentElement.dataset.viewport = viewport;
    }
  }, [viewport, containerRef]);

  return viewport;
}
