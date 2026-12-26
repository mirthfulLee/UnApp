import { useEffect, useRef } from "react";
import L from "leaflet";

export const DEFAULT_TILE_URL = "https://tile.openstreetmap.de/{z}/{x}/{y}.png";

/**
 * Shared Leaflet map container lifecycle hook used by Navigation and
 * CrossAppBriefing map views. Initializes the map, attaches an overlay
 * LayerGroup and ResizeObserver, optionally mounts the default tile layer,
 * and cleans up cleanly on unmount.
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
    const map = L.map(el, {
      center: [lat, lng],
      zoom,
      scrollWheelZoom: false,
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

    map.on("click", (ev: L.LeafletMouseEvent) => {
      onClickRef.current?.(ev);
    });

    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, [lat, lng, zoom, withTiles]);

  return { containerRef, mapRef, layerRef };
}
