import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./mapLabelLayout.css";
import { useLeafletMap } from "./leafletMap.ts";
import {
  computeMapLabelLayout,
  type MapLabelPinInput,
  type MapLabelPlacement,
} from "./mapLabelLayout.ts";
import { local } from "./i18n.ts";
import type {
  PAppTravelMode,
  ResearchAnchor,
  ResearchVenueRecommendation,
} from "./crossAppResearchTypes.ts";
import type { RoutePlanResult } from "./servicePluginTypes.ts";

const MODE_COLOR: Record<PAppTravelMode, string> = {
  driving: "#1d5fd1",
  cycling: "#0f8c67",
  walking: "#c9661e",
};

type PinMeta = {
  id: string;
  lat: number;
  lng: number;
  label: string;
  isAnchor?: boolean;
  index?: number;
  venue?: ResearchVenueRecommendation;
};

function createPinIcon(text: string, variant: string): L.DivIcon {
  const html = `<span class="cabMapPinDot ${variant}">${text}</span>`;
  return L.divIcon({
    className: `cabMapPinIcon ${variant}`,
    html,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

export function CrossAppMapCanvas({
  anchor,
  venues,
  selectedId,
  hoveredId,
  shortlistedIds,
  route,
  compact,
  tall,
  defaultZoom,
  onSelectVenue,
  onHoverVenue,
}: {
  anchor: ResearchAnchor;
  venues: readonly ResearchVenueRecommendation[];
  selectedId?: string;
  hoveredId?: string;
  shortlistedIds: readonly string[];
  route?: RoutePlanResult | null;
  compact?: boolean;
  tall?: boolean;
  defaultZoom?: number;
  onSelectVenue: (v: ResearchVenueRecommendation) => void;
  onHoverVenue?: (id: string | undefined) => void;
}) {
  const onSelectRef = useRef(onSelectVenue);
  onSelectRef.current = onSelectVenue;
  const onHoverRef = useRef(onHoverVenue);
  onHoverRef.current = onHoverVenue;

  const [localHoveredId, setLocalHoveredId] = useState<string | undefined>();
  const [placements, setPlacements] = useState<MapLabelPlacement[]>([]);
  const markersRef = useRef<Map<string, L.Marker>>(new Map());
  const effectiveHoveredId = localHoveredId ?? hoveredId;

  const { containerRef, mapRef, layerRef } = useLeafletMap({
    center: [anchor.lat, anchor.lng],
    zoom: defaultZoom ?? 13,
    withTiles: true,
  });

  const pinMetas = useMemo<PinMeta[]>(() => {
    const list: PinMeta[] = [
      {
        id: "__anchor__",
        lat: anchor.lat,
        lng: anchor.lng,
        label: local(`Start · ${anchor.label}`, `起点 · ${anchor.label}`),
        isAnchor: true,
      },
    ];
    venues.forEach((v, idx) => {
      if (typeof v.lat !== "number" || typeof v.lng !== "number") return;
      list.push({
        id: v.id,
        lat: v.lat,
        lng: v.lng,
        label: `${idx + 1}. ${v.title || v.name}`,
        index: idx + 1,
        venue: v,
      });
    });
    return list;
  }, [anchor, venues]);

  const pinMetasRef = useRef(pinMetas);
  pinMetasRef.current = pinMetas;
  const stateRef = useRef({
    selectedId,
    effectiveHoveredId,
    shortlistedIds,
  });
  stateRef.current = { selectedId, effectiveHoveredId, shortlistedIds };

  const recomputeLabels = useCallback(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    if (width <= 0 || height <= 0) return;

    const {
      selectedId: curSelected,
      effectiveHoveredId: curHovered,
      shortlistedIds: curShortlist,
    } = stateRef.current;
    const shortlistSet = new Set(curShortlist);

    const inputs: MapLabelPinInput[] = pinMetasRef.current.map((meta, idx) => {
      const pt = map.latLngToContainerPoint([meta.lat, meta.lng]);
      const isHovered = meta.id === curHovered;
      const isSelected = meta.id === curSelected;
      const isStarred = !meta.isAnchor && shortlistSet.has(meta.id);
      let priority = 2000 - idx;
      if (isStarred) priority = 3500 - idx;
      if (meta.isAnchor) priority = 4000;
      if (isSelected) priority = 5000;
      if (isHovered) priority = 10_000;
      return {
        id: meta.id,
        x: pt.x,
        y: pt.y,
        label: meta.label,
        priority,
        pinRadius: isSelected || isHovered ? 16 : 14,
        forceVisible: isHovered,
      };
    });

    setPlacements(computeMapLabelLayout(inputs, { width, height, padding: 8 }));
  }, [containerRef, mapRef]);

  // Attach map viewport listeners for real-time label re-layout on pan/zoom/resize
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const onViewChange = () => recomputeLabels();
    map.on("move zoom zoomend moveend resize", onViewChange);
    return () => {
      map.off("move zoom zoomend moveend resize", onViewChange);
    };
  }, [mapRef, recomputeLabels]);

  // Fit bounds ONLY when anchor, venue coordinates, or route geometry actually change
  const boundsSig = useMemo(() => {
    const pts = pinMetas.map((m) => `${m.lat.toFixed(5)},${m.lng.toFixed(5)}`).join("|");
    const routeSig =
      route && Array.isArray(route.geometry)
        ? `${route.mode}:${route.distanceMeters}:${route.geometry.length}`
        : "";
    return `${pts}#${routeSig}#${defaultZoom ?? ""}`;
  }, [pinMetas, route, defaultZoom]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const bounds: [number, number][] = pinMetas.map((m) => [m.lat, m.lng]);
    if (route && Array.isArray(route.geometry) && route.geometry.length >= 2) {
      for (const pt of route.geometry) bounds.push(pt);
    }
    map.invalidateSize({ animate: false });
    if (bounds.length <= 1) {
      map.setView(bounds[0] ?? [anchor.lat, anchor.lng], defaultZoom ?? 14, {
        animate: false,
      });
    } else {
      map.fitBounds(L.latLngBounds(bounds), {
        padding: [42, 42],
        maxZoom: defaultZoom ?? 15,
        animate: false,
      });
    }
    const raf = requestAnimationFrame(() => recomputeLabels());
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsSig]);

  // Build markers & route polylines ONLY when pinMetas or route change (no DOM teardown on hover!)
  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    markersRef.current.clear();

    if (route && Array.isArray(route.geometry) && route.geometry.length >= 2) {
      const color =
        MODE_COLOR[
          route.mode === "walking" || route.mode === "cycling"
            ? route.mode
            : "driving"
        ];
      L.polyline(route.geometry, {
        color: "#ffffff",
        weight: 9,
        opacity: 0.9,
        interactive: false,
      }).addTo(layer);
      L.polyline(route.geometry, {
        color,
        weight: 4.5,
        opacity: 0.95,
      }).addTo(layer);
    }

    for (const meta of pinMetas) {
      const text = meta.isAnchor ? local("S", "起") : String(meta.index ?? "•");
      const baseVariant = meta.isAnchor ? "anchor" : "venue";
      const marker = L.marker([meta.lat, meta.lng], {
        icon: createPinIcon(text, baseVariant),
        zIndexOffset: meta.isAnchor ? 400 : 100,
      });

      marker.on("mouseover", () => {
        setLocalHoveredId(meta.id);
        if (!meta.isAnchor) onHoverRef.current?.(meta.id);
      });
      marker.on("mouseout", () => {
        setLocalHoveredId((cur) => (cur === meta.id ? undefined : cur));
        if (!meta.isAnchor) onHoverRef.current?.(undefined);
      });
      if (meta.venue) {
        const targetVenue = meta.venue;
        marker.on("click", () => onSelectRef.current(targetVenue));
      }

      marker.addTo(layer);
      const markerEl = marker.getElement();
      if (markerEl) {
        markerEl.setAttribute("data-map-pin-id", meta.id);
        markerEl.setAttribute("aria-label", meta.label);
      }
      markersRef.current.set(meta.id, marker);
    }

    recomputeLabels();
  }, [pinMetas, route, mapRef, layerRef, recomputeLabels]);

  // In-place highlight & zIndex updates on hover/selection/shortlist without recreating DOM nodes
  useEffect(() => {
    const shortlistSet = new Set(shortlistedIds);
    for (const meta of pinMetas) {
      const marker = markersRef.current.get(meta.id);
      if (!marker) continue;
      const isSelected = meta.id === selectedId;
      const isHovered = meta.id === effectiveHoveredId;
      const isStarred = !meta.isAnchor && shortlistSet.has(meta.id);
      const variant = meta.isAnchor
        ? "anchor"
        : isHovered
          ? "hovered"
          : isSelected
            ? "selected"
            : isStarred
              ? "starred"
              : "venue";
      const zOffset = isHovered ? 900 : isSelected ? 600 : meta.isAnchor ? 400 : 100;
      marker.setZIndexOffset(zOffset);
      const el = marker.getElement();
      const dot = el?.querySelector<HTMLElement>(".cabMapPinDot");
      if (dot) {
        dot.className = `cabMapPinDot ${variant}`;
      }
    }
    recomputeLabels();
  }, [pinMetas, selectedId, effectiveHoveredId, shortlistedIds, recomputeLabels]);

  const visiblePlacements = placements.filter((p) => p.visible);

  return (
    <div
      className={
        "cabMapCanvasOuter" + (compact ? " compact" : "") + (tall ? " tall" : "")
      }
      data-map-wrapper="true"
    >
      <div
        className={
          "cabMapCanvas" + (compact ? " compact" : "") + (tall ? " tall" : "")
        }
        ref={containerRef}
        data-cross-app-map=""
        aria-label={local("Recommended places map", "周边推荐地点地图")}
      />
      <div className="cabMapLabelLayer" aria-hidden="true">
        {visiblePlacements.map((p) => {
          const isHovered = p.id === effectiveHoveredId;
          const isSelected = p.id === selectedId;
          const isAnchor = p.id === "__anchor__";
          return (
            <div
              key={p.id}
              className={
                `cabMapLabel dir-${p.direction}` +
                (isHovered ? " hovered" : "") +
                (isSelected ? " selected" : "") +
                (isAnchor ? " anchor" : "")
              }
              data-map-label-id={p.id}
              data-map-label-dir={p.direction}
              style={{
                left: `${Math.round(p.rect.left)}px`,
                top: `${Math.round(p.rect.top)}px`,
                maxWidth: `${Math.max(48, Math.round(p.rect.right - p.rect.left))}px`,
              }}
            >
              {p.compactLabel}
            </div>
          );
        })}
      </div>
    </div>
  );
}
