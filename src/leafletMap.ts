import { useEffect, useRef } from "react";
import L from "leaflet";

export const DEFAULT_TILE_URL = "https://tile.openstreetmap.de/{z}/{x}/{y}.png";

function clampZoom(map: L.Map, target: number): number {
  const minZ = Number.isFinite(map.getMinZoom()) ? map.getMinZoom() : 2;
  const maxZ = Number.isFinite(map.getMaxZoom()) ? map.getMaxZoom() : 18;
  return Math.max(minZ, Math.min(maxZ, target));
}

function resolveCursorLatLng(
  map: L.Map,
  el: HTMLElement,
  clientX: number,
  clientY: number,
): L.LatLng {
  const rect = el.getBoundingClientRect();
  if (
    rect.width > 0 &&
    rect.height > 0 &&
    clientX >= rect.left &&
    clientX <= rect.right &&
    clientY >= rect.top &&
    clientY <= rect.bottom
  ) {
    return map.containerPointToLatLng(
      L.point(clientX - rect.left, clientY - rect.top),
    );
  }
  return map.getCenter();
}

/**
 * Shared Leaflet map container lifecycle hook used across Navigation,
 * CrossAppBriefing, PAppComponentBlocks, and Route screens.
 *
 * Supports:
 * - Native Mac trackpad pinch-to-zoom (`wheel` with `ctrlKey: true` and WebKit `gesture*`)
 *   without triggering page/window zoom.
 * - Smooth two-finger scroll zoom (`scrollWheelZoom: true`, fine `zoomSnap: 0.25`).
 * - Mobile two-finger pinch zoom (`touchZoom: true`, `touch-action: none`).
 */
export function useLeafletMap(opts: {
  center: [number, number];
  zoom?: number;
  withTiles?: boolean;
  onClick?: (ev: L.LeafletMouseEvent) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const onClickRef = useRef(opts.onClick);
  onClickRef.current = opts.onClick;

  const [lat, lng] = opts.center;
  const zoom = opts.zoom ?? 13;
  const withTiles = Boolean(opts.withTiles);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    el.style.touchAction = "none";

    const map = L.map(el, {
      center: [lat, lng],
      zoom,
      scrollWheelZoom: true,
      touchZoom: true,
      doubleClickZoom: true,
      dragging: true,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 120,
      wheelDebounceTime: 25,
      bounceAtZoomLimits: false,
      attributionControl: true,
      zoomControl: true,
    });
    map.attributionControl.setPrefix(false);
    if (withTiles) {
      L.tileLayer(DEFAULT_TILE_URL, {
        maxZoom: 18,
        referrerPolicy: "origin",
        attribution: "© Map data",
      }).addTo(map);
    }
    const layer = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerRef.current = layer;

    const syncZoomAttr = () => {
      el.dataset.mapZoom = map.getZoom().toFixed(2);
    };
    syncZoomAttr();
    map.on("zoom zoomend load", syncZoomAttr);

    map.on("click", (ev: L.LeafletMouseEvent) => {
      onClickRef.current?.(ev);
    });

    // Mac trackpad pinch-to-zoom (`ctrlKey === true` wheel signature in Chromium/Electron/Firefox)
    const onWheelCapture = (ev: WheelEvent) => {
      if (!ev.ctrlKey) return;
      ev.preventDefault();
      ev.stopPropagation();
      const rawDelta = -ev.deltaY * 0.012;
      if (!Number.isFinite(rawDelta) || Math.abs(rawDelta) < 0.001) return;
      const clampedDelta = Math.max(-0.85, Math.min(0.85, rawDelta));
      const nextZoom = clampZoom(map, map.getZoom() + clampedDelta);
      if (Math.abs(nextZoom - map.getZoom()) < 0.001) return;
      const pivot = resolveCursorLatLng(map, el, ev.clientX, ev.clientY);
      map.setZoomAround(pivot, nextZoom, { animate: false });
      syncZoomAttr();
    };
    el.addEventListener("wheel", onWheelCapture, { passive: false, capture: true });

    // Safari / WebKit trackpad gesture events fallback
    let gestureBaseZoom: number | null = null;
    const onGestureStart = (ev: Event) => {
      ev.preventDefault();
      gestureBaseZoom = map.getZoom();
    };
    const onGestureChange = (ev: Event) => {
      ev.preventDefault();
      if (gestureBaseZoom === null) return;
      const ge = ev as Event & { scale?: number; clientX?: number; clientY?: number };
      const scale = typeof ge.scale === "number" && ge.scale > 0 ? ge.scale : 1;
      const nextZoom = clampZoom(map, gestureBaseZoom + Math.log2(scale));
      const pivot = resolveCursorLatLng(
        map,
        el,
        typeof ge.clientX === "number" ? ge.clientX : 0,
        typeof ge.clientY === "number" ? ge.clientY : 0,
      );
      map.setZoomAround(pivot, nextZoom, { animate: false });
      syncZoomAttr();
    };
    const onGestureEnd = (ev: Event) => {
      ev.preventDefault();
      gestureBaseZoom = null;
    };
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd, { passive: false });

    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    ro.observe(el);

    return () => {
      el.removeEventListener("wheel", onWheelCapture, { capture: true });
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, [lat, lng, zoom, withTiles]);

  return { containerRef, mapRef, layerRef };
}
