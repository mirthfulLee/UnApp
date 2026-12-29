import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "../../mapLabelLayout.css";
import { useLeafletMap } from "../../leafletMap.ts";
import {
  computeMapLabelLayout,
  type MapLabelPinInput,
  type MapLabelPlacement,
} from "../../mapLabelLayout.ts";
import { local } from "../../i18n.ts";
import { useOpenUICanvas, type OpenUIDrilldownItem } from "../context.tsx";
import type { RoutePlanResult } from "../../servicePluginTypes.ts";

export interface SpatialMapPinData {
  id: string;
  name: string;
  lat: number;
  lng: number;
  badge?: string;
  summary?: string;
  address?: string;
}

const ROUTE_COLORS: Record<string, string> = {
  driving: "#1d5fd1",
  cycling: "#0f8c67",
  walking: "#c9661e",
};

function makePinIcon(label: string, variant: string): L.DivIcon {
  return L.divIcon({
    className: `cabMapPinIcon ${variant}`,
    html: `<span class="cabMapPinDot ${variant}">${label}</span>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

export function SpatialMapView({
  pins,
  title,
  route,
  selectedId,
  tall,
  disablePinNavigation,
}: {
  pins: readonly SpatialMapPinData[];
  title?: string;
  route?: RoutePlanResult | null;
  selectedId?: string;
  tall?: boolean;
  disablePinNavigation?: boolean;
}) {
  const canvas = useOpenUICanvas();
  const validPins = useMemo(
    () =>
      pins.filter(
        (p) =>
          p &&
          typeof p.lat === "number" &&
          typeof p.lng === "number" &&
          Number.isFinite(p.lat) &&
          Number.isFinite(p.lng) &&
          Math.abs(p.lat) <= 90 &&
          Math.abs(p.lng) <= 180,
      ),
    [pins],
  );

  // Register pins with canvas item registry for Detail / Route drilldowns
  useEffect(() => {
    for (const p of validPins) {
      const item: OpenUIDrilldownItem = {
        id: p.id,
        name: p.name,
        badge: p.badge,
        summary: p.summary,
        address: p.address,
        lat: p.lat,
        lng: p.lng,
      };
      canvas.registerItem(item);
    }
  }, [validPins, canvas]);

  const [localHoveredId, setLocalHoveredId] = useState<string | undefined>();
  const [placements, setPlacements] = useState<MapLabelPlacement[]>([]);
  const markersRef = useRef<Map<string, L.Marker>>(new Map());
  const effectiveHoveredId = localHoveredId ?? canvas.hoveredItemId;

  const initialCenter: [number, number] =
    validPins.length > 0 ? [validPins[0].lat, validPins[0].lng] : [31.2304, 121.4737];

  const { containerRef, mapRef, layerRef } = useLeafletMap({
    center: initialCenter,
    zoom: 13,
    withTiles: true,
  });

  const pinsRef = useRef(validPins);
  pinsRef.current = validPins;
  const stateRef = useRef({ selectedId, effectiveHoveredId });
  stateRef.current = { selectedId, effectiveHoveredId };

  const recomputeLabels = useCallback(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    if (width <= 0 || height <= 0) return;

    const { selectedId: sel, effectiveHoveredId: hov } = stateRef.current;
    const inputs: MapLabelPinInput[] = pinsRef.current.map((pin, idx) => {
      const pt = map.latLngToContainerPoint([pin.lat, pin.lng]);
      const isHovered = pin.id === hov;
      const isSelected = pin.id === sel;
      let priority = 2000 - idx;
      if (isSelected) priority = 5000;
      if (isHovered) priority = 10_000;
      return {
        id: pin.id,
        x: pt.x,
        y: pt.y,
        label: `${idx + 1}. ${pin.name}`,
        priority,
        pinRadius: isSelected || isHovered ? 16 : 14,
        forceVisible: isHovered,
      };
    });
    setPlacements(computeMapLabelLayout(inputs, { width, height, padding: 8 }));
  }, [containerRef, mapRef]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const handler = () => recomputeLabels();
    map.on("move zoom zoomend moveend resize", handler);
    return () => {
      map.off("move zoom zoomend moveend resize", handler);
    };
  }, [mapRef, recomputeLabels]);

  const boundsSig = useMemo(() => {
    const pts = validPins.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join("|");
    const rSig =
      route && Array.isArray(route.geometry)
        ? `${route.mode}:${route.geometry.length}`
        : "";
    return `${pts}#${rSig}`;
  }, [validPins, route]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || validPins.length === 0) return;
    const bounds: [number, number][] = validPins.map((p) => [p.lat, p.lng]);
    if (route && Array.isArray(route.geometry) && route.geometry.length >= 2) {
      for (const pt of route.geometry) bounds.push(pt);
    }
    map.invalidateSize({ animate: false });
    if (bounds.length <= 1) {
      map.setView(bounds[0], 14, { animate: false });
    } else {
      map.fitBounds(L.latLngBounds(bounds), {
        padding: [42, 42],
        maxZoom: 15,
        animate: false,
      });
    }
    const raf = requestAnimationFrame(() => recomputeLabels());
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsSig]);

  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    markersRef.current.clear();

    if (route && Array.isArray(route.geometry) && route.geometry.length >= 2) {
      const color = ROUTE_COLORS[route.mode] ?? ROUTE_COLORS.driving;
      L.polyline(route.geometry, {
        color: "#fff",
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

    validPins.forEach((pin, idx) => {
      const marker = L.marker([pin.lat, pin.lng], {
        icon: makePinIcon(String(idx + 1), "venue"),
        zIndexOffset: 100,
      });
      marker.on("mouseover", () => {
        setLocalHoveredId(pin.id);
        canvas.setHoveredItemId(pin.id);
      });
      marker.on("mouseout", () => {
        setLocalHoveredId((cur) => (cur === pin.id ? undefined : cur));
        canvas.setHoveredItemId(undefined);
      });
      if (!disablePinNavigation) {
        marker.on("click", () => {
          const existing = canvas.getItem(pin.id);
          canvas.openDetail(
            existing ?? {
              id: pin.id,
              name: pin.name,
              badge: pin.badge,
              summary: pin.summary,
              address: pin.address,
              lat: pin.lat,
              lng: pin.lng,
            },
          );
        });
      }
      marker.addTo(layer);
      const el = marker.getElement();
      if (el) {
        el.setAttribute("data-map-pin-id", pin.id);
        el.setAttribute("aria-label", pin.name);
      }
      markersRef.current.set(pin.id, marker);
    });
    recomputeLabels();
  }, [validPins, route, mapRef, layerRef, recomputeLabels, canvas, disablePinNavigation]);

  useEffect(() => {
    for (const pin of validPins) {
      const marker = markersRef.current.get(pin.id);
      if (!marker) continue;
      const isSelected = pin.id === selectedId;
      const isHovered = pin.id === effectiveHoveredId;
      const variant = isHovered ? "hovered" : isSelected ? "selected" : "venue";
      marker.setZIndexOffset(isHovered ? 900 : isSelected ? 600 : 100);
      const dot = marker.getElement()?.querySelector<HTMLElement>(".cabMapPinDot");
      if (dot) dot.className = `cabMapPinDot ${variant}`;
    }
    recomputeLabels();
  }, [validPins, selectedId, effectiveHoveredId, recomputeLabels]);

  if (validPins.length === 0) return null;
  const visible = placements.filter((p) => p.visible);

  return (
    <section className="ouiMapCard" data-openui-spatial-map="true">
      {title && <header className="ouiMapHeader">{title}</header>}
      <div className={`cabMapCanvasOuter${tall ? " tall" : ""}`} data-map-wrapper="true">
        <div
          className={`cabMapCanvas${tall ? " tall" : ""}`}
          ref={containerRef}
          data-cross-app-map=""
          aria-label={title || local("Interactive map", "交互地图")}
        />
        <div className="cabMapLabelLayer" aria-hidden="true">
          {visible.map((p) => (
            <div
              key={p.id}
              className={
                `cabMapLabel dir-${p.direction}` +
                (p.id === effectiveHoveredId ? " hovered" : "") +
                (p.id === selectedId ? " selected" : "")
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
          ))}
        </div>
      </div>
    </section>
  );
}
