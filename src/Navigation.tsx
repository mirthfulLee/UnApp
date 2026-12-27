import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bike,
  Car,
  ChevronRight,
  Clock,
  CloudSun,
  ExternalLink,
  Footprints,
  Globe,
  LoaderCircle,
  MapPin,
  Navigation as NavIcon,
  Phone,
  Route,
  Search,
  Star,
} from "lucide-react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./mapLabelLayout.css";
import { DEFAULT_TILE_URL, useLeafletMap } from "./leafletMap";
import {
  computeMapLabelLayout,
  type MapLabelPinInput,
  type MapLabelPlacement,
} from "./mapLabelLayout";
import { local } from "./i18n.ts";
import type { Controls } from "./Explorer";
import { PAppRouteBar } from "./PAppRouteBar.tsx";
import type { PAppRouteHandle } from "./pappRouter.ts";
import type {
  PlaceDetailResult,
  PlaceSearchItem,
  RoutePlanResult,
  WeatherForecastResult,
} from "./servicePluginTypes.ts";
import {
  createDrilldownHistory,
  fetchPlaceDetailZeroToken,
  fetchWeatherZeroToken,
  formatDistanceLabel,
  formatDurationLabel,
  goBackDrilldownHistory,
  goForwardDrilldownHistory,
  isSafeExternalHref,
  jumpDrilldownHistory,
  peekDrilldown,
  planRouteZeroToken,
  pushDrilldownHistory,
  searchPlacesZeroToken,
  type DrilldownHistory,
} from "./pluginClient.ts";
import "./drilldown.css";

type MapLevel = "list" | "detail" | "route";
type TravelMode = "driving" | "cycling" | "walking";

type OriginPoint = {
  label: string;
  lat: number;
  lng: number;
};

const ROUTE_COLORS: Record<TravelMode, string> = {
  driving: "#1d5fd1",
  cycling: "#0f8c67",
  walking: "#c9661e",
};

function getScroller(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".scroller");
}

function defaultOriginForPlace(
  target: PlaceSearchItem,
  allPlaces: readonly PlaceSearchItem[],
): OriginPoint {
  const other = allPlaces.find(
    (p) =>
      p.id !== target.id &&
      (Math.abs(p.lat - target.lat) > 0.001 || Math.abs(p.lng - target.lng) > 0.001),
  );
  if (other) {
    return { label: other.name, lat: other.lat, lng: other.lng };
  }
  return {
    label: local("City Center Start", "市中心出发点"),
    lat: Number((target.lat - 0.014).toFixed(5)),
    lng: Number((target.lng - 0.018).toFixed(5)),
  };
}

function InteractivePlacesMap({
  places,
  selectedPlace,
  route,
  origin,
  level,
  showTiles,
  onSelectPlace,
  onPickOriginOnMap,
}: {
  places: readonly PlaceSearchItem[];
  selectedPlace?: PlaceSearchItem;
  route?: RoutePlanResult | null;
  origin?: OriginPoint | null;
  level: MapLevel;
  showTiles: boolean;
  onSelectPlace: (place: PlaceSearchItem) => void;
  onPickOriginOnMap: (pt: OriginPoint) => void;
}) {
  const tileRef = useRef<L.TileLayer | null>(null);
  const [tileFailed, setTileFailed] = useState(false);
  const [localHoveredId, setLocalHoveredId] = useState<string | undefined>();
  const [labelPlacements, setLabelPlacements] = useState<MapLabelPlacement[]>([]);
  const pinInputsRef = useRef<
    Array<{ id: string; lat: number; lng: number; label: string; priority: number }>
  >([]);

  const onSelectRef = useRef(onSelectPlace);
  onSelectRef.current = onSelectPlace;
  const onPickRef = useRef(onPickOriginOnMap);
  onPickRef.current = onPickOriginOnMap;
  const levelRef = useRef(level);
  levelRef.current = level;

  const { containerRef, mapRef, layerRef } = useLeafletMap({
    center: [31.2304, 121.4737],
    zoom: 13,
    onClick: (ev) => {
      if (levelRef.current !== "route") return;
      const lat = Number(ev.latlng.lat.toFixed(5));
      const lng = Number(ev.latlng.lng.toFixed(5));
      onPickRef.current({
        label: local(`Map point (${lat}, ${lng})`, `地图选点 (${lat}, ${lng})`),
        lat,
        lng,
      });
    },
  });

  const hoveredRef = useRef(localHoveredId);
  hoveredRef.current = localHoveredId;

  const recomputeNavLabels = useCallback(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    if (width <= 0 || height <= 0) return;
    const curHover = hoveredRef.current;
    const inputs: MapLabelPinInput[] = pinInputsRef.current.map((p) => {
      const pt = map.latLngToContainerPoint([p.lat, p.lng]);
      const isHovered = p.id === curHover;
      return {
        id: p.id,
        x: pt.x,
        y: pt.y,
        label: p.label,
        priority: isHovered ? 10_000 : p.priority,
        pinRadius: 14,
        forceVisible: isHovered,
      };
    });
    setLabelPlacements(computeMapLabelLayout(inputs, { width, height, padding: 8 }));
  }, [containerRef, mapRef]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const onMove = () => recomputeNavLabels();
    map.on("move zoom zoomend moveend resize", onMove);
    return () => {
      map.off("move zoom zoomend moveend resize", onMove);
    };
  }, [mapRef, recomputeNavLabels]);

  useEffect(() => {
    recomputeNavLabels();
  }, [localHoveredId, recomputeNavLabels]);

  useEffect(() => () => { tileRef.current = null; }, []);

  // Optional online map tiles layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (showTiles && !tileRef.current) {
      setTileFailed(false);
      tileRef.current = L.tileLayer(DEFAULT_TILE_URL, {
        maxZoom: 18,
        referrerPolicy: "origin",
        attribution: "© Map data",
      })
        .on("tileerror", () => setTileFailed(true))
        .addTo(map);
    } else if (!showTiles && tileRef.current) {
      map.removeLayer(tileRef.current);
      tileRef.current = null;
      setTileFailed(false);
    }
  }, [showTiles]);

  // Synchronize markers & route path onto the persistent map layer
  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    const fitCoords: [number, number][] = [];
    const nextPinInputs: Array<{
      id: string;
      lat: number;
      lng: number;
      label: string;
      priority: number;
    }> = [];

    if (level === "route" && route && route.geometry.length >= 2) {
      const modeColor =
        ROUTE_COLORS[
          route.mode === "walking" || route.mode === "cycling" ? route.mode : "driving"
        ];
      // White casing + interactive colored route line on the same Leaflet map
      L.polyline(route.geometry, {
        color: "#ffffff",
        weight: 10,
        opacity: 0.92,
        interactive: false,
      }).addTo(layer);

      L.polyline(route.geometry, {
        color: modeColor,
        weight: 5,
        opacity: 0.96,
        className: "unapp-route-line",
        interactive: true,
      }).addTo(layer);

      for (const pt of route.geometry) fitCoords.push(pt);

      const startPt: [number, number] = [route.from.lat, route.from.lng];
      const endPt: [number, number] = [route.to.lat, route.to.lng];

      L.circleMarker(startPt, {
        radius: 9,
        fillColor: "#117a5b",
        fillOpacity: 1,
        color: "#ffffff",
        weight: 3,
      }).addTo(layer);
      nextPinInputs.push({
        id: "__start__",
        lat: startPt[0],
        lng: startPt[1],
        label: local("Start", "起点"),
        priority: 4000,
      });

      L.circleMarker(endPt, {
        radius: 9,
        fillColor: "#c54524",
        fillOpacity: 1,
        color: "#ffffff",
        weight: 3,
      }).addTo(layer);
      nextPinInputs.push({
        id: "__dest__",
        lat: endPt[0],
        lng: endPt[1],
        label: selectedPlace?.name || local("Dest", "终点"),
        priority: 5000,
      });
    } else if (level === "route" && origin && selectedPlace) {
      const pts: [number, number][] = [
        [origin.lat, origin.lng],
        [selectedPlace.lat, selectedPlace.lng],
      ];
      L.circleMarker(pts[0], {
        radius: 8,
        fillColor: "#117a5b",
        fillOpacity: 1,
        color: "#ffffff",
        weight: 3,
      }).addTo(layer);
      nextPinInputs.push({
        id: "__start__",
        lat: pts[0][0],
        lng: pts[0][1],
        label: local("Start", "起点"),
        priority: 4000,
      });
      L.circleMarker(pts[1], {
        radius: 9,
        fillColor: "#c54524",
        fillOpacity: 1,
        color: "#ffffff",
        weight: 3,
      }).addTo(layer);
      nextPinInputs.push({
        id: selectedPlace.id,
        lat: pts[1][0],
        lng: pts[1][1],
        label: selectedPlace.name,
        priority: 5000,
      });
      fitCoords.push(...pts);
    } else {
      // Level 1 (list) or Level 2 (detail): show place markers (clickable!)
      const visiblePlaces = places.length
        ? places
        : selectedPlace
          ? [selectedPlace]
          : [];
      visiblePlaces.forEach((place, idx) => {
        const isSelected = selectedPlace?.id === place.id;
        const marker = L.circleMarker([place.lat, place.lng], {
          radius: isSelected ? 11 : 8,
          fillColor: isSelected ? "#c54524" : "#11816a",
          fillOpacity: 0.96,
          color: "#ffffff",
          weight: isSelected ? 3.5 : 2.5,
          className: isSelected ? "unapp-place-marker active" : "unapp-place-marker",
        });
        marker.on("mouseover", () => setLocalHoveredId(place.id));
        marker.on("mouseout", () =>
          setLocalHoveredId((cur) => (cur === place.id ? undefined : cur)),
        );
        marker.on("click", () => onSelectRef.current(place));
        marker.addTo(layer);
        nextPinInputs.push({
          id: place.id,
          lat: place.lat,
          lng: place.lng,
          label: `${idx + 1}. ${place.name}`,
          priority: isSelected ? 5000 : 2000 - idx,
        });
        if (level === "list" || isSelected) {
          fitCoords.push([place.lat, place.lng]);
        }
      });
    }

    pinInputsRef.current = nextPinInputs;
    map.invalidateSize({ animate: false });
    if (fitCoords.length === 1) {
      map.setView(fitCoords[0], 15, { animate: false });
    } else if (fitCoords.length > 1) {
      map.fitBounds(L.latLngBounds(fitCoords), {
        padding: [40, 40],
        maxZoom: 16,
        animate: false,
      });
    }
    requestAnimationFrame(() => recomputeNavLabels());
  }, [places, selectedPlace, route, origin, level, recomputeNavLabels]);

  return (
    <div className="ddMapCanvasWrap" style={{ position: "relative" }}>
      <div
        className="ddMapCanvas exMap"
        ref={containerRef}
        data-map-canvas=""
        aria-label={local("Interactive map", "交互地点与路线地图")}
      />
      <div className="cabMapLabelLayer" aria-hidden="true">
        {labelPlacements
          .filter((p) => p.visible)
          .map((p) => (
            <div
              key={p.id}
              className={
                `cabMapLabel dir-${p.direction}` +
                (p.id === localHoveredId ? " hovered" : "")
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
      {tileFailed && (
        <div className="ddMapOverlayBar">
          <span>
            {local(
              "Map background tiles could not load; markers and routes remain active.",
              "在线底图暂不可用，地点标记与路线轨迹仍正常显示。",
            )}
          </span>
        </div>
      )}
    </div>
  );
}

export function Navigation({
  p,
  edit,
  onRegisterRouteController,
}: Controls & {
  onRegisterRouteController?: (handle: PAppRouteHandle | null) => void;
}) {
  const initialPlaceQuery = (p.to.q || p.from.q || "").trim();
  const [query, setQuery] = useState(initialPlaceQuery);
  const [places, setPlaces] = useState<PlaceSearchItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [hasSearched, setHasSearched] = useState(false);
  const [showTiles, setShowTiles] = useState(false);

  // Multi-level navigation history: list -> detail -> route (Back + Forward)
  const [history, setHistory] = useState<
    DrilldownHistory<MapLevel, { place?: PlaceSearchItem }>
  >(() => createDrilldownHistory("list", local("Places", "地点列表")));
  const stack = history.stack;
  const activeEntry = peekDrilldown(stack);
  const canGoBack = stack.length > 1;
  const canGoForward = history.forward.length > 0;
  const historyRef = useRef(history);
  historyRef.current = history;

  // Level 2: Place detail + destination weather cache (0-Token)
  const [detailCache, setDetailCache] = useState<Record<string, PlaceDetailResult>>({});
  const [weatherCache, setWeatherCache] = useState<Record<string, WeatherForecastResult>>({});
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  // Level 3: Same-map route planning state (0-Token)
  const [travelMode, setTravelMode] = useState<TravelMode>("driving");
  const [origin, setOrigin] = useState<OriginPoint | null>(null);
  const [originInput, setOriginInput] = useState(p.from.q || "");
  const [originSearching, setOriginSearching] = useState(false);
  const [route, setRoute] = useState<RoutePlanResult | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState("");

  const searchAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const routeAbortRef = useRef<AbortController | null>(null);
  const didAutoRef = useRef(false);

  const selectedPlace =
    activeEntry.payload?.place ??
    stack.find((e) => e.level === "detail")?.payload?.place;

  const runPlaceSearch = async (targetQuery: string) => {
    const clean = targetQuery.trim();
    if (!clean) return;
    searchAbortRef.current?.abort();
    const ctrl = new AbortController();
    searchAbortRef.current = ctrl;
    setSearching(true);
    setSearchError("");
    setHasSearched(true);
    edit((x) => {
      x.to.q = clean;
    });
    const res = await searchPlacesZeroToken(clean, 8, ctrl.signal);
    if (ctrl.signal.aborted) return;
    setSearching(false);
    if (!res.ok) {
      if (res.error) setSearchError(res.error);
      return;
    }
    setPlaces(res.data.items ?? []);
  };

  useEffect(() => {
    if (didAutoRef.current) return;
    didAutoRef.current = true;
    const autoQ = initialPlaceQuery || local("Coffee", "咖啡馆");
    setQuery(autoQ);
    void runPlaceSearch(autoQ);
    return () => {
      searchAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      routeAbortRef.current?.abort();
    };
  }, []);

  const hydratePlaceDetailAndWeather = async (place: PlaceSearchItem) => {
    detailAbortRef.current?.abort();
    const ctrl = new AbortController();
    detailAbortRef.current = ctrl;
    setDetailError("");

    const needDetail = !detailCache[place.id];
    const needWeather = !weatherCache[place.id];
    if (!needDetail && !needWeather) return;

    setDetailLoading(needDetail);
    const [detailRes, weatherRes] = await Promise.all([
      needDetail
        ? fetchPlaceDetailZeroToken(
            {
              lat: place.lat,
              lng: place.lng,
              osmId: place.osmId,
              osmType: place.osmType,
              name: place.name,
            },
            ctrl.signal,
          )
        : Promise.resolve(null),
      needWeather
        ? fetchWeatherZeroToken(
            { lat: place.lat, lng: place.lng, city: place.name },
            ctrl.signal,
          )
        : Promise.resolve(null),
    ]);
    if (ctrl.signal.aborted) return;
    setDetailLoading(false);

    if (detailRes) {
      if (detailRes.ok) {
        setDetailCache((prev) => ({ ...prev, [place.id]: detailRes.data }));
      } else if (detailRes.error) {
        setDetailError(detailRes.error);
      }
    }
    if (weatherRes && weatherRes.ok) {
      setWeatherCache((prev) => ({ ...prev, [place.id]: weatherRes.data }));
    }
  };

  const openPlaceDetail = (place: PlaceSearchItem) => {
    const scrollTop = getScroller()?.scrollTop ?? 0;
    setRoute(null);
    setRouteError("");
    setHistory((prev) => {
      // If clicking another marker while already in detail, replace top detail entry cleanly
      const baseStack =
        prev.stack.length > 1 && peekDrilldown(prev.stack).level === "detail"
          ? prev.stack.slice(0, -1)
          : prev.stack;
      return pushDrilldownHistory(
        { stack: baseStack, forward: [] },
        { level: "detail", title: place.name, payload: { place } },
        { scrollTop },
      );
    });
    void hydratePlaceDetailAndWeather(place);
  };

  const computeRoute = async (
    fromPt: OriginPoint,
    toPlace: PlaceSearchItem,
    mode: TravelMode,
  ) => {
    routeAbortRef.current?.abort();
    const ctrl = new AbortController();
    routeAbortRef.current = ctrl;
    setRouteLoading(true);
    setRouteError("");
    const res = await planRouteZeroToken(
      {
        from: { lat: fromPt.lat, lng: fromPt.lng },
        to: { lat: toPlace.lat, lng: toPlace.lng },
        mode,
      },
      ctrl.signal,
    );
    if (ctrl.signal.aborted) return;
    setRouteLoading(false);
    if (!res.ok) {
      if (res.error) setRouteError(res.error);
      return;
    }
    setRoute(res.data);
  };

  const openRoutePlanner = async (place: PlaceSearchItem) => {
    let chosenOrigin = origin;
    if (!chosenOrigin) {
      if (originInput.trim()) {
        const res = await searchPlacesZeroToken(originInput.trim(), 1);
        if (res.ok && res.data.items[0]) {
          const hit = res.data.items[0];
          chosenOrigin = { label: hit.name, lat: hit.lat, lng: hit.lng };
        }
      }
      if (!chosenOrigin) {
        chosenOrigin = defaultOriginForPlace(place, places);
      }
      setOrigin(chosenOrigin);
      setOriginInput(chosenOrigin.label);
    }
    setHistory((prev) =>
      pushDrilldownHistory(prev, {
        level: "route",
        title: local("Directions", "路线规划"),
        payload: { place },
      }),
    );
    void computeRoute(chosenOrigin, place, travelMode);
  };

  const handleOriginSearch = async (text: string) => {
    const clean = text.trim();
    if (!clean || !selectedPlace) return;
    setOriginSearching(true);
    setRouteError("");
    const res = await searchPlacesZeroToken(clean, 1);
    setOriginSearching(false);
    if (!res.ok || !res.data.items[0]) {
      setRouteError(
        local(
          "Could not locate that starting point. Try another name or click on the map.",
          "未能找到该起点位置，请换个名称或直接点击地图拾取起点。",
        ),
      );
      return;
    }
    const hit = res.data.items[0];
    const nextOrigin: OriginPoint = { label: hit.name, lat: hit.lat, lng: hit.lng };
    setOrigin(nextOrigin);
    setOriginInput(hit.name);
    void computeRoute(nextOrigin, selectedPlace, travelMode);
  };

  const handleModeSwitch = (mode: TravelMode) => {
    setTravelMode(mode);
    if (origin && selectedPlace) {
      void computeRoute(origin, selectedPlace, mode);
    }
  };

  const handleBack = useCallback((): boolean => {
    const { history: nextHistory, restoredSnapshot, changed } =
      goBackDrilldownHistory(historyRef.current, {
        scrollTop: getScroller()?.scrollTop ?? 0,
      });
    if (!changed) return false;
    if (peekDrilldown(nextHistory.stack).level !== "route") {
      setRoute(null);
      setRouteError("");
    }
    setHistory(nextHistory);
    if (restoredSnapshot) {
      requestAnimationFrame(() => getScroller()?.scrollTo(0, restoredSnapshot.scrollTop));
    }
    return true;
  }, []);

  const handleForward = useCallback((): boolean => {
    const { history: nextHistory, restoredSnapshot, changed } =
      goForwardDrilldownHistory(historyRef.current, {
        scrollTop: getScroller()?.scrollTop ?? 0,
      });
    if (!changed) return false;
    setHistory(nextHistory);
    if (restoredSnapshot) {
      requestAnimationFrame(() => getScroller()?.scrollTo(0, restoredSnapshot.scrollTop));
    }
    return true;
  }, []);

  const handleBreadcrumb = (idx: number) => {
    const { history: nextHistory, restoredSnapshot, changed } =
      jumpDrilldownHistory(historyRef.current, idx, {
        scrollTop: getScroller()?.scrollTop ?? 0,
      });
    if (!changed) return;
    if (peekDrilldown(nextHistory.stack).level !== "route") {
      setRoute(null);
      setRouteError("");
    }
    setHistory(nextHistory);
    if (restoredSnapshot) {
      requestAnimationFrame(() => getScroller()?.scrollTo(0, restoredSnapshot.scrollTop));
    }
  };

  useEffect(() => {
    if (!onRegisterRouteController) return;
    onRegisterRouteController({
      canGoBack,
      canGoForward,
      goBack: handleBack,
      goForward: handleForward,
      activeScreen: activeEntry.level,
      activeTitle: activeEntry.title,
    });
  }, [
    onRegisterRouteController,
    canGoBack,
    canGoForward,
    handleBack,
    handleForward,
    activeEntry.level,
    activeEntry.title,
  ]);
  useEffect(() => () => onRegisterRouteController?.(null), [onRegisterRouteController]);

  const currentDetail = selectedPlace ? detailCache[selectedPlace.id] : undefined;
  const currentWeather = selectedPlace ? weatherCache[selectedPlace.id] : undefined;

  const otherOriginCandidates = useMemo(
    () =>
      selectedPlace
        ? places.filter((item) => item.id !== selectedPlace.id)
        : [],
    [places, selectedPlace],
  );

  const quickCategories = [
    local("Coffee shop", "咖啡馆"),
    local("Restaurant", "特色餐厅"),
    local("Museum", "博物馆"),
    local("City park", "城市公园"),
  ];

  const modeTabs: ReadonlyArray<{
    id: TravelMode;
    label: string;
    icon: typeof Car;
  }> = [
    { id: "driving", label: local("Driving", "驾车"), icon: Car },
    { id: "cycling", label: local("Cycling", "骑行"), icon: Bike },
    { id: "walking", label: local("Walking", "步行"), icon: Footprints },
  ];

  return (
    <div
      className="ddMapLayout"
      data-map-drilldown=""
      data-drilldown-level={activeEntry.level}
      data-drilldown-depth={stack.length}
    >
      {/* Multi-level breadcrumb & back/forward route bar */}
      <PAppRouteBar
        breadcrumbs={stack.map((entry, idx) => ({
          title: entry.title,
          index: idx,
          isCurrent: idx === stack.length - 1,
        }))}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        hasHistory={canGoBack || canGoForward}
        backClassName="ddBackBtn"
        crumbsClassName="ddBreadcrumbs"
        crumbBtnClassName="ddCrumbBtn"
        onBack={() => {
          handleBack();
        }}
        onForward={() => {
          handleForward();
        }}
        onBreadcrumb={handleBreadcrumb}
      />

      {/* Persistent Interactive Map shared across Level 1, 2, and 3 */}
      <div>
        <InteractivePlacesMap
          places={places}
          selectedPlace={selectedPlace}
          route={activeEntry.level === "route" ? route : null}
          origin={origin}
          level={activeEntry.level}
          showTiles={showTiles}
          onSelectPlace={openPlaceDetail}
          onPickOriginOnMap={(pt) => {
            setOrigin(pt);
            setOriginInput(pt.label);
            if (selectedPlace) void computeRoute(pt, selectedPlace, travelMode);
          }}
        />
        <div className="ddMapOverlayBar">
          <span>
            {activeEntry.level === "route"
              ? local(
                  "Click anywhere on the map to adjust the starting point.",
                  "提示：可直接点击地图任意位置重新选择起点。",
                )
              : local(
                  "Click any map pin or place card below to view full details.",
                  "点击地图标记或下方店铺卡片即可查看详情与路线。",
                )}
          </span>
          <button
            type="button"
            className="secondary"
            style={{ minHeight: 28, padding: "2px 10px", fontSize: 12 }}
            onClick={() => setShowTiles((v) => !v)}
          >
            {showTiles
              ? local("Hide street tiles", "隐藏在线底图")
              : local("Load street tiles", "加载在线底图")}
          </button>
        </div>
      </div>

      {/* ==================== LEVEL 1: PLACES & SHOPS LIST ==================== */}
      <div hidden={activeEntry.level !== "list"} data-map-list-view="">
        <div className="ddRoot">
          <form
            className="exForm"
            onSubmit={(e) => {
              e.preventDefault();
              void runPlaceSearch(query);
            }}
          >
            <input
              className="field"
              aria-label={local("Search places or shops", "搜索地点或店铺")}
              data-map-search-input=""
              placeholder={local("Search cafes, landmarks, restaurants…", "搜索咖啡馆、餐厅、商场或景点…")}
              maxLength={140}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              type="submit"
              className="primary"
              data-map-search-submit=""
              disabled={searching || !query.trim()}
            >
              {searching ? <LoaderCircle size={15} className="spin" /> : <Search size={15} />}
              {local("Search", "查找地点")}
            </button>
          </form>

          <div className="ddQuickPills">
            {quickCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                className="ddPillBtn"
                onClick={() => {
                  setQuery(cat);
                  void runPlaceSearch(cat);
                }}
              >
                <MapPin size={13} />
                {cat}
              </button>
            ))}
          </div>

          {searchError && (
            <p role="alert" className="error">
              {searchError}
            </p>
          )}

          {places.length > 0 ? (
            <div className="ddPlaceList" data-place-list="">
              {places.map((place) => (
                <article
                  key={place.id}
                  className={
                    "ddPlaceCard" + (selectedPlace?.id === place.id ? " active" : "")
                  }
                  data-place-card={place.id}
                  tabIndex={0}
                  onClick={() => openPlaceDetail(place)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openPlaceDetail(place);
                    }
                  }}
                >
                  <div className="ddPlaceCardHead">
                    <strong>{place.name}</strong>
                    {typeof place.rating === "number" && (
                      <span className="ddRatingBadge">
                        <Star size={11} fill="currentColor" />
                        {place.rating.toFixed(1)}
                      </span>
                    )}
                  </div>
                  <div className="ddChipRow">
                    <span className="ddChip">{place.category}</span>
                  </div>
                  <small style={{ margin: 0 }}>{place.address}</small>
                  <div className="ddTopBar" style={{ marginTop: 4 }}>
                    <small style={{ margin: 0 }}>
                      {place.lat.toFixed(4)}, {place.lng.toFixed(4)}
                    </small>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 2,
                        color: "var(--accent)",
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      {local("Details", "店铺详情")}
                      <ChevronRight size={13} />
                    </span>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            hasSearched &&
            !searching && (
              <div className="ddEmptyState">
                {local("No matching places found. Try a broader query.", "暂未找到相关地点，试试更通用的地名。")}
              </div>
            )
          )}
        </div>
      </div>

      {/* ==================== LEVEL 2: SHOP / PLACE DETAIL + WEATHER ==================== */}
      {activeEntry.level === "detail" && selectedPlace && (
        <section
          className="ddDetailPage"
          data-place-detail-view={selectedPlace.id}
          aria-label={selectedPlace.name}
        >
          <div className="ddDetailHeaderCard">
            <div className="ddTopBar">
              <div>
                <h2 style={{ margin: "0 0 6px", fontSize: 20 }}>
                  {currentDetail?.name || selectedPlace.name}
                </h2>
                <div className="ddChipRow">
                  <span className="ddChip">
                    {currentDetail?.category || selectedPlace.category}
                  </span>
                  {typeof selectedPlace.rating === "number" && (
                    <span className="ddRatingBadge">
                      <Star size={12} fill="currentColor" />
                      {selectedPlace.rating.toFixed(1)}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="primary"
                data-open-route-btn=""
                onClick={() => void openRoutePlanner(selectedPlace)}
              >
                <Route size={15} />
                {local("Directions", "查看路线")}
              </button>
            </div>

            <div className="ddRoot" style={{ gap: 8 }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 14 }}>
                <MapPin size={16} color="var(--accent)" style={{ flexShrink: 0, marginTop: 2 }} />
                <span data-place-detail-address="">
                  {currentDetail?.address || selectedPlace.address}
                </span>
              </div>

              {detailLoading && !currentDetail && (
                <div className="ddSkeleton" role="status">
                  <div className="ddSkeletonBar" style={{ width: "65%" }} />
                  <div className="ddSkeletonBar" style={{ width: "45%" }} />
                </div>
              )}

              {currentDetail?.openingHours && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <Clock size={15} color="var(--sub)" />
                  <span data-place-opening-hours="">
                    {local("Hours:", "营业时间：")} {currentDetail.openingHours}
                  </span>
                </div>
              )}

              {currentDetail?.phone && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <Phone size={15} color="var(--sub)" />
                  <span>
                    {local("Phone:", "联系电话：")} {currentDetail.phone}
                  </span>
                </div>
              )}

              {currentDetail?.website && isSafeExternalHref(currentDetail.website) && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <Globe size={15} color="var(--sub)" />
                  <a
                    href={currentDetail.website}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {local("Official website", "访问主页")} <ExternalLink size={12} />
                  </a>
                </div>
              )}
            </div>

            {detailError && !currentDetail && (
              <p role="alert" className="error">
                {detailError}
              </p>
            )}

            {/* Destination live weather mini-card (0-Token) */}
            {currentWeather && (
              <div className="ddWeatherCard" data-place-weather="">
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <CloudSun size={24} color="#164b7a" />
                  <div>
                    <div className="ddWeatherTemp">
                      {Math.round(currentWeather.current.temperature)}°{currentWeather.unit}
                    </div>
                    <small style={{ margin: 0 }}>{currentWeather.current.condition}</small>
                  </div>
                </div>
                <div style={{ textAlign: "right", fontSize: 12, color: "var(--sub)" }}>
                  {currentWeather.current.humidity !== undefined && (
                    <div>
                      {local("Humidity", "湿度")} {currentWeather.current.humidity}%
                    </div>
                  )}
                  {currentWeather.daily[0] && (
                    <div>
                      {local("Today", "今日")} {Math.round(currentWeather.daily[0].tempMin)}° ~{" "}
                      {Math.round(currentWeather.daily[0].tempMax)}°{currentWeather.unit}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* External AMap / Google Maps one-tap navigation links */}
            <div className="ddDetailActions">
              {isSafeExternalHref(
                currentDetail?.navigationLinks?.amap ??
                  `https://uri.amap.com/marker?position=${selectedPlace.lng},${selectedPlace.lat}&name=${encodeURIComponent(selectedPlace.name)}`,
              ) && (
                <a
                  href={
                    currentDetail?.navigationLinks?.amap ??
                    `https://uri.amap.com/marker?position=${selectedPlace.lng},${selectedPlace.lat}&name=${encodeURIComponent(selectedPlace.name)}`
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ddExternalLinkBtn"
                  data-amap-link=""
                >
                  <NavIcon size={14} />
                  {local("Open in AMap", "高德地图导航")}
                  <ExternalLink size={13} />
                </a>
              )}
              {isSafeExternalHref(
                currentDetail?.navigationLinks?.googleMaps ??
                  `https://www.google.com/maps/search/?api=1&query=${selectedPlace.lat},${selectedPlace.lng}`,
              ) && (
                <a
                  href={
                    currentDetail?.navigationLinks?.googleMaps ??
                    `https://www.google.com/maps/search/?api=1&query=${selectedPlace.lat},${selectedPlace.lng}`
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ddExternalLinkBtn"
                  data-gmaps-link=""
                >
                  <NavIcon size={14} />
                  {local("Open in Google Maps", "Google 地图导航")}
                  <ExternalLink size={13} />
                </a>
              )}
            </div>
          </div>
        </section>
      )}

      {/* ==================== LEVEL 3: SAME-MAP ROUTE PLANNER ==================== */}
      {activeEntry.level === "route" && selectedPlace && (
        <section
          className="ddDetailPage"
          data-route-planner-view=""
          aria-label={local("Route planner", "路线规划")}
        >
          <div className="ddSectionCard">
            <h3>
              <Route size={16} />
              {local(`Directions to ${selectedPlace.name}`, `前往「${selectedPlace.name}」的路线`)}
            </h3>

            {/* Origin input + quick candidates */}
            <form
              className="exForm"
              style={{ marginTop: 8, marginBottom: 10 }}
              onSubmit={(e) => {
                e.preventDefault();
                void handleOriginSearch(originInput);
              }}
            >
              <input
                className="field"
                aria-label={local("Starting point", "出发起点")}
                data-route-origin-input=""
                placeholder={local("Enter starting point or click map…", "输入起点名称，或直接点击地图…")}
                value={originInput}
                onChange={(e) => setOriginInput(e.target.value)}
              />
              <button
                type="submit"
                className="secondary"
                disabled={originSearching || !originInput.trim()}
              >
                {originSearching ? <LoaderCircle size={14} className="spin" /> : <Search size={14} />}
                {local("Set origin", "设为起点")}
              </button>
            </form>

            {otherOriginCandidates.length > 0 && (
              <div className="ddQuickPills" style={{ marginBottom: 12 }}>
                <small style={{ margin: 0 }}>{local("Quick start:", "快捷起点：")}</small>
                {otherOriginCandidates.slice(0, 3).map((cand) => (
                  <button
                    key={cand.id}
                    type="button"
                    className={
                      "ddPillBtn" + (origin?.label === cand.name ? " active" : "")
                    }
                    onClick={() => {
                      const nextOrig: OriginPoint = {
                        label: cand.name,
                        lat: cand.lat,
                        lng: cand.lng,
                      };
                      setOrigin(nextOrig);
                      setOriginInput(cand.name);
                      void computeRoute(nextOrig, selectedPlace, travelMode);
                    }}
                  >
                    {cand.name}
                  </button>
                ))}
              </div>
            )}

            {/* Travel mode switch tabs: Driving / Cycling / Walking */}
            <div
              className="ddRouteModeTabs"
              role="tablist"
              aria-label={local("Travel mode", "出行方式")}
            >
              {modeTabs.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={travelMode === id}
                  className={"ddPillBtn" + (travelMode === id ? " active" : "")}
                  data-route-mode={id}
                  disabled={routeLoading}
                  onClick={() => handleModeSwitch(id)}
                >
                  <Icon size={15} />
                  {label}
                </button>
              ))}
            </div>
          </div>

          {routeLoading && (
            <div className="ddSectionCard" role="status">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <LoaderCircle size={15} className="spin" />
                {local("Calculating route…", "正在规划路线…")}
              </span>
            </div>
          )}

          {routeError && (
            <p role="alert" className="error">
              {routeError}
            </p>
          )}

          {route && (
            <div className="ddSectionCard" data-route-result="" data-route-active-mode={route.mode}>
              <div className="ddRouteSummary">
                <div>
                  <div className="ddRouteMetric" data-route-summary="">
                    {formatDistanceLabel(route.distanceMeters)} ·{" "}
                    {formatDurationLabel(route.durationSeconds)}
                  </div>
                  <small style={{ margin: 0 }}>
                    {origin?.label || local("Start", "起点")} → {selectedPlace.name}
                  </small>
                </div>
                <div className="ddDetailActions">
                  <a
                    href={`https://uri.amap.com/navigation?from=${route.from.lng},${route.from.lat},${encodeURIComponent(origin?.label || "起点")}&to=${route.to.lng},${route.to.lat},${encodeURIComponent(selectedPlace.name)}&mode=${route.mode === "walking" ? "walk" : route.mode === "cycling" ? "ride" : "car"}&callnative=1`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ddExternalLinkBtn"
                  >
                    {local("AMap Nav", "高德导航")}
                    <ExternalLink size={13} />
                  </a>
                  <a
                    href={`https://www.google.com/maps/dir/?api=1&travelmode=${route.mode === "cycling" ? "bicycling" : route.mode}&origin=${route.from.lat},${route.from.lng}&destination=${route.to.lat},${route.to.lng}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ddExternalLinkBtn"
                  >
                    {local("Google Maps", "Google 导航")}
                    <ExternalLink size={13} />
                  </a>
                </div>
              </div>

              {route.steps.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <h4 style={{ margin: "0 0 8px", fontSize: 14 }}>
                    {local("Route directions", "分段路线指引")}
                  </h4>
                  <ol className="ddRouteSteps" data-route-steps="">
                    {route.steps.map((step, idx) => (
                      <li key={idx}>
                        <span>{step.instruction}</span>
                        {step.distanceMeters > 0 && (
                          <small style={{ display: "inline", marginLeft: 8 }}>
                            · {formatDistanceLabel(step.distanceMeters)}
                          </small>
                        )}
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
