import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  Bike,
  BookOpen,
  Car,
  ChevronDown,
  ChevronUp,
  CloudSun,
  Columns2,
  Compass,
  Droplets,
  ExternalLink,
  Footprints,
  Info,
  LayoutGrid,
  LoaderCircle,
  Map as MapIcon,
  MapPin,
  Route,
  Send,
  Sparkles,
  Star,
  Wind,
  X,
} from "lucide-react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { lang, local } from "./i18n.ts";
import type {
  CrossAppPrefetchedData,
  PAppInteractionState,
  PAppTravelMode,
  PAppViewMode,
  ResearchAnchor,
  ResearchVenueRecommendation,
} from "./crossAppResearchTypes.ts";
import {
  defaultPAppInteractionState,
  sanitizeCardMicroCopy,
} from "./pappContract.ts";
import {
  canGoBackRoute,
  canGoForwardRoute,
  createPAppRouteHistory,
  currentPAppRoute,
  goBackPAppRoute,
  goForwardPAppRoute,
  jumpToPAppBreadcrumb,
  normalizePAppRouteHistory,
  pushPAppRoute,
  routeBreadcrumbs,
  updateCurrentPAppRoute,
  type PAppRouteHandle,
  type PAppRouteHistory,
} from "./pappRouter.ts";
import type {
  ArticleDetailResult,
  RoutePlanResult,
} from "./servicePluginTypes.ts";
import {
  formatDistanceLabel,
  formatDurationLabel,
  isSafeExternalHref,
  planRouteZeroToken,
  readArticleZeroToken,
} from "./pluginClient.ts";
import {
  readChoices,
  resolveDefaults,
  savePAppPreference,
} from "./uiChoices.ts";
import { PAppRouteBar } from "./PAppRouteBar.tsx";
import {
  CrossAppCompareScreen,
  CrossAppDetailScreen,
  CrossAppReaderScreen,
  CrossAppRouteScreen,
} from "./CrossAppBriefingScreens.tsx";
import "./crossAppBriefing.css";

const MODE_COLOR: Record<PAppTravelMode, string> = {
  driving: "#1d5fd1",
  cycling: "#0f8c67",
  walking: "#c9661e",
};

function CrossAppMapCanvas({
  anchor,
  venues,
  selectedId,
  hoveredId,
  shortlistedIds,
  route,
  compact,
  tall,
  onSelectVenue,
}: {
  anchor: ResearchAnchor;
  venues: readonly ResearchVenueRecommendation[];
  selectedId?: string;
  hoveredId?: string;
  shortlistedIds: readonly string[];
  route?: RoutePlanResult | null;
  compact?: boolean;
  tall?: boolean;
  onSelectVenue: (v: ResearchVenueRecommendation) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const onSelectRef = useRef(onSelectVenue);
  onSelectRef.current = onSelectVenue;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center: [anchor.lat, anchor.lng],
      zoom: 13,
      scrollWheelZoom: false,
      attributionControl: true,
      zoomControl: true,
    });
    map.attributionControl.setPrefix(false);
    L.tileLayer("https://tile.openstreetmap.de/{z}/{x}/{y}.png", {
      maxZoom: 18,
      referrerPolicy: "origin",
      attribution: "© Map data",
    }).addTo(map);
    const layer = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerRef.current = layer;

    const ro = new ResizeObserver(() => map.invalidateSize({ animate: false }));
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, [anchor.lat, anchor.lng]);

  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    const bounds: [number, number][] = [[anchor.lat, anchor.lng]];

    if (route && route.geometry.length >= 2) {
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
      for (const pt of route.geometry) bounds.push(pt);
    }

    L.circleMarker([anchor.lat, anchor.lng], {
      radius: 10,
      fillColor: "#117a5b",
      fillOpacity: 1,
      color: "#ffffff",
      weight: 3,
    })
      .bindTooltip(
        local(`Start · ${anchor.label}`, `起点 · ${anchor.label}`),
        { permanent: true, direction: "top", offset: [0, -6] },
      )
      .addTo(layer);

    const shortlistSet = new Set(shortlistedIds);
    venues.forEach((v, idx) => {
      if (typeof v.lat !== "number" || typeof v.lng !== "number") return;
      const isSelected = v.id === selectedId;
      const isHovered = v.id === hoveredId;
      const isStarred = shortlistSet.has(v.id);
      const fillColor = isSelected
        ? "#c54524"
        : isHovered
          ? "#d97706"
          : isStarred
            ? "#b45309"
            : "#2d68c4";
      const marker = L.circleMarker([v.lat, v.lng], {
        radius: isSelected || isHovered ? 10.5 : 8,
        fillColor,
        fillOpacity: 0.96,
        color: "#ffffff",
        weight: isSelected || isHovered ? 3 : 2,
      });
      const title = v.title || v.name;
      const label =
        typeof v.distanceKm === "number"
          ? `${idx + 1}. ${title} (${v.distanceKm} km)`
          : `${idx + 1}. ${title}`;
      marker.bindTooltip(label, {
        permanent: isSelected || isHovered || venues.length <= 5,
        direction: "top",
        offset: [0, -6],
      });
      marker.on("click", () => onSelectRef.current(v));
      marker.addTo(layer);
      bounds.push([v.lat, v.lng]);
    });

    map.invalidateSize({ animate: false });
    if (bounds.length === 1) {
      map.setView(bounds[0], 14, { animate: false });
    } else {
      map.fitBounds(L.latLngBounds(bounds), {
        padding: [36, 36],
        maxZoom: 15,
        animate: false,
      });
    }
  }, [anchor, venues, selectedId, hoveredId, shortlistedIds, route]);

  return (
    <div
      className={
        "cabMapCanvas" + (compact ? " compact" : "") + (tall ? " tall" : "")
      }
      ref={containerRef}
      data-cross-app-map=""
      aria-label={local("Recommended places map", "周边推荐地点地图")}
    />
  );
}

export function CrossAppBriefing({
  research,
  density,
  onInteractionStateChange,
  onAskPa,
  onRegisterRouteController,
  getScrollTop,
  setScrollTop,
}: {
  research: CrossAppPrefetchedData;
  density?: "compact" | "comfortable";
  onInteractionStateChange?: (next: PAppInteractionState) => void;
  onAskPa?: (prompt: string) => void;
  onRegisterRouteController?: (handle: PAppRouteHandle | null) => void;
  getScrollTop?: () => number;
  setScrollTop?: (top: number) => void;
}) {
  const isZh = lang === "zh";
  const weather = research.weather;
  const savedUiDefaults = useMemo(() => resolveDefaults(readChoices()), []);
  const effectiveDensity = density ?? savedUiDefaults.density ?? "comfortable";
  const rootCrumbTitle =
    research.headline ||
    research.anchor?.displayName ||
    weather?.city ||
    local("Overview", "精选推荐");

  const defaultDayKey: "tomorrow" | "today" =
    research.targetDateLabelEn === "Tomorrow" || research.targetDateLabelZh === "明天"
      ? "tomorrow"
      : "today";
  const [weatherDayKey, setWeatherDayKey] = useState<"tomorrow" | "today">(defaultDayKey);
  const [weatherExpanded, setWeatherExpanded] = useState(false);

  const targetDay = useMemo(() => {
    if (!weather) return undefined;
    if (weatherDayKey === "tomorrow") {
      return weather.tomorrow ?? weather.daily[1] ?? weather.today ?? weather.daily[0];
    }
    return weather.today ?? weather.daily[0];
  }, [weather, weatherDayKey]);

  const initialState = useMemo(
    () =>
      defaultPAppInteractionState(research, {
        viewMode: savedUiDefaults.pappViewMode,
        sortBy: savedUiDefaults.pappSortBy,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [interaction, setInteraction] = useState<PAppInteractionState>(initialState);
  const interactionRef = useRef(interaction);
  interactionRef.current = interaction;
  const lastRemoteSigRef = useRef<string>(
    JSON.stringify(research.interactionState ?? null),
  );

  useEffect(() => {
    const incomingSig = JSON.stringify(research.interactionState ?? null);
    if (incomingSig !== lastRemoteSigRef.current && research.interactionState) {
      lastRemoteSigRef.current = incomingSig;
      setInteraction(
        defaultPAppInteractionState({
          ...research,
          interactionState: research.interactionState,
        }),
      );
    }
  }, [research]);

  const updateInteraction = useCallback(
    (updater: (prev: PAppInteractionState) => PAppInteractionState) => {
      setInteraction((prev) => {
        const next = updater(prev);
        lastRemoteSigRef.current = JSON.stringify(next);
        onInteractionStateChange?.(next);
        return next;
      });
    },
    [onInteractionStateChange],
  );

  const routeHistory: PAppRouteHistory = useMemo(
    () =>
      interaction.routeHistory
        ? normalizePAppRouteHistory(interaction.routeHistory, rootCrumbTitle)
        : createPAppRouteHistory(rootCrumbTitle),
    [interaction.routeHistory, rootCrumbTitle],
  );
  const activeRouteEntry = currentPAppRoute(routeHistory);
  const canBack = canGoBackRoute(routeHistory);
  const canForward = canGoForwardRoute(routeHistory);
  const crumbs = useMemo(
    () =>
      routeBreadcrumbs(routeHistory).map((c) => ({
        title: c.entry.title,
        index: c.index,
        isCurrent: c.isCurrent,
      })),
    [routeHistory],
  );

  const [hoveredId, setHoveredId] = useState<string | undefined>();
  const [route, setRoute] = useState<RoutePlanResult | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const lastComputedRouteKeyRef = useRef<string>("");

  const [readerLoading, setReaderLoading] = useState(false);
  const [readerCache, setReaderCache] = useState<Record<string, ArticleDetailResult>>({});
  const readerCacheRef = useRef(readerCache);
  readerCacheRef.current = readerCache;

  const allItems = research.recommendations;
  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of allItems) {
      if (!r.category) continue;
      counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
    }
    return Array.from(counts.entries());
  }, [allItems]);

  const hasSpatialEnv = useMemo(
    () =>
      allItems.some((r) => {
        const env = r.environment ?? r.indoorOutdoor;
        return env === "indoor" || env === "outdoor" || env === "mixed";
      }),
    [allItems],
  );

  const hasDistances = useMemo(
    () => allItems.some((r) => typeof r.distanceKm === "number"),
    [allItems],
  );

  const geocodedAll = useMemo(
    () =>
      allItems.filter(
        (r) => typeof r.lat === "number" && typeof r.lng === "number",
      ),
    [allItems],
  );

  const visibleItems = useMemo(() => {
    const shortlistSet = new Set(interaction.shortlistedIds);
    let list = allItems.filter((item) => {
      if (interaction.viewMode === "shortlist" && !shortlistSet.has(item.id)) {
        return false;
      }
      if (
        interaction.activeCategoryFilter &&
        item.category !== interaction.activeCategoryFilter
      ) {
        return false;
      }
      if (interaction.activeEnvFilter !== "all") {
        const env = item.environment ?? item.indoorOutdoor ?? "general";
        if (env !== interaction.activeEnvFilter) return false;
      }
      return true;
    });

    if (interaction.sortBy === "distance" && hasDistances) {
      list = list.slice().sort((a, b) => {
        const da = typeof a.distanceKm === "number" ? a.distanceKm : 9999;
        const db = typeof b.distanceKm === "number" ? b.distanceKm : 9999;
        return da - db;
      });
    }
    return list;
  }, [
    allItems,
    interaction.viewMode,
    interaction.shortlistedIds,
    interaction.activeCategoryFilter,
    interaction.activeEnvFilter,
    interaction.sortBy,
    hasDistances,
  ]);

  const visibleGeocoded = useMemo(
    () =>
      visibleItems.filter(
        (r) => typeof r.lat === "number" && typeof r.lng === "number",
      ),
    [visibleItems],
  );

  const activeRouteItemId =
    (activeRouteEntry.kind === "route" ? activeRouteEntry.itemId : undefined) ??
    interaction.activeRoute?.itemId ??
    interaction.activeDetailItemId ??
    visibleGeocoded[0]?.id ??
    geocodedAll[0]?.id;
  const travelMode: PAppTravelMode =
    (activeRouteEntry.kind === "route" ? activeRouteEntry.travelMode : undefined) ??
    interaction.activeRoute?.mode ??
    "driving";

  const selectedVenue = useMemo(
    () => geocodedAll.find((v) => v.id === activeRouteItemId),
    [geocodedAll, activeRouteItemId],
  );

  const detailItem = useMemo(() => {
    const targetId =
      activeRouteEntry.kind === "detail"
        ? activeRouteEntry.itemId
        : interaction.activeDetailItemId;
    return targetId
      ? allItems.find((item) => item.id === targetId) ?? null
      : null;
  }, [allItems, activeRouteEntry, interaction.activeDetailItemId]);

  const computeRoute = useCallback(
    async (
      venue: ResearchVenueRecommendation,
      mode: PAppTravelMode = travelMode,
      opts?: { syncState?: boolean; updateCurrentRoute?: boolean },
    ) => {
      if (
        !research.anchor ||
        typeof venue.lat !== "number" ||
        typeof venue.lng !== "number"
      ) {
        return;
      }
      const routeKey = `${venue.id}:${mode}`;
      lastComputedRouteKeyRef.current = routeKey;
      if (opts?.syncState !== false) {
        updateInteraction((prev) => {
          const hist = prev.routeHistory
            ? normalizePAppRouteHistory(prev.routeHistory, rootCrumbTitle)
            : createPAppRouteHistory(rootCrumbTitle);
          const nextHist = opts?.updateCurrentRoute
            ? updateCurrentPAppRoute(hist, { travelMode: mode })
            : hist;
          return {
            ...prev,
            activeRoute: { itemId: venue.id, mode },
            routeHistory: nextHist,
          };
        });
      }
      setRouteLoading(true);
      const res = await planRouteZeroToken({
        from: { lat: research.anchor.lat, lng: research.anchor.lng },
        to: { lat: venue.lat, lng: venue.lng },
        mode,
      });
      setRouteLoading(false);
      if (res.ok) {
        setRoute(res.data);
      }
    },
    [research.anchor, travelMode, updateInteraction, rootCrumbTitle],
  );

  // Automatically fetch OSRM route when entering Route screen or when PA actuates `plan_route`
  useEffect(() => {
    const targetId =
      activeRouteEntry.kind === "route"
        ? activeRouteEntry.itemId
        : interaction.activeRoute?.itemId;
    const targetMode =
      (activeRouteEntry.kind === "route" ? activeRouteEntry.travelMode : undefined) ??
      interaction.activeRoute?.mode ??
      "driving";
    if (!targetId || !research.anchor) return;
    if (activeRouteEntry.kind !== "route" && !interaction.activeRoute) return;
    const key = `${targetId}:${targetMode}`;
    if (key === lastComputedRouteKeyRef.current) return;
    const target = geocodedAll.find((v) => v.id === targetId);
    if (target) {
      void computeRoute(target, targetMode, { syncState: false });
    }
  }, [
    activeRouteEntry.kind,
    activeRouteEntry.itemId,
    activeRouteEntry.travelMode,
    interaction.activeRoute,
    research.anchor,
    geocodedAll,
    computeRoute,
  ]);

  // Fetch article text whenever entering Reader screen
  useEffect(() => {
    if (activeRouteEntry.kind !== "reader" || !activeRouteEntry.url) return;
    const url = activeRouteEntry.url;
    if (readerCacheRef.current[url]) return;
    let cancelled = false;
    setReaderLoading(true);
    void readArticleZeroToken("web-search", {
      url,
      title: activeRouteEntry.title,
    }).then((res) => {
      if (cancelled) return;
      setReaderLoading(false);
      if (res.ok) {
        setReaderCache((prev) => ({
          ...prev,
          [url]: res.data as ArticleDetailResult,
        }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeRouteEntry.kind, activeRouteEntry.url, activeRouteEntry.title]);

  const getScrollTopRef = useRef(getScrollTop);
  getScrollTopRef.current = getScrollTop;
  const setScrollTopRef = useRef(setScrollTop);
  setScrollTopRef.current = setScrollTop;

  const scrollToPos = useCallback((top: number) => {
    requestAnimationFrame(() => setScrollTopRef.current?.(top));
  }, []);

  const pushScreen = useCallback(
    (
      nextEntry: Parameters<typeof pushPAppRoute>[1],
      extraState?: Partial<PAppInteractionState>,
    ) => {
      const outgoingScrollTop = getScrollTopRef.current?.() ?? 0;
      updateInteraction((prev) => {
        const hist = prev.routeHistory
          ? normalizePAppRouteHistory(prev.routeHistory, rootCrumbTitle)
          : createPAppRouteHistory(rootCrumbTitle);
        const nextHist = pushPAppRoute(hist, nextEntry, { outgoingScrollTop });
        return {
          ...prev,
          ...extraState,
          routeHistory: nextHist,
        };
      });
      scrollToPos(0);
    },
    [updateInteraction, rootCrumbTitle, scrollToPos],
  );

  const handleGoBack = useCallback((): boolean => {
    const cur = interactionRef.current;
    const hist = cur.routeHistory
      ? normalizePAppRouteHistory(cur.routeHistory, rootCrumbTitle)
      : createPAppRouteHistory(rootCrumbTitle);
    if (!canGoBackRoute(hist)) return false;
    const res = goBackPAppRoute(hist, { outgoingScrollTop: getScrollTopRef.current?.() ?? 0 });
    if (!res.changed) return false;
    updateInteraction((prev) => ({
      ...prev,
      activeDetailItemId:
        res.entry.kind === "detail" && res.entry.itemId
          ? res.entry.itemId
          : res.entry.kind === "home"
            ? null
            : prev.activeDetailItemId,
      routeHistory: res.history,
    }));
    scrollToPos(res.entry.scrollTop ?? 0);
    return true;
  }, [rootCrumbTitle, updateInteraction, scrollToPos]);

  const handleGoForward = useCallback((): boolean => {
    const cur = interactionRef.current;
    const hist = cur.routeHistory
      ? normalizePAppRouteHistory(cur.routeHistory, rootCrumbTitle)
      : createPAppRouteHistory(rootCrumbTitle);
    if (!canGoForwardRoute(hist)) return false;
    const res = goForwardPAppRoute(hist, { outgoingScrollTop: getScrollTopRef.current?.() ?? 0 });
    if (!res.changed) return false;
    updateInteraction((prev) => ({
      ...prev,
      activeDetailItemId:
        res.entry.kind === "detail" && res.entry.itemId
          ? res.entry.itemId
          : res.entry.kind === "home"
            ? null
            : prev.activeDetailItemId,
      routeHistory: res.history,
    }));
    scrollToPos(res.entry.scrollTop ?? 0);
    return true;
  }, [rootCrumbTitle, updateInteraction, scrollToPos]);

  const handleJumpBreadcrumb = useCallback(
    (index: number) => {
      const cur = interactionRef.current;
      const hist = cur.routeHistory
        ? normalizePAppRouteHistory(cur.routeHistory, rootCrumbTitle)
        : createPAppRouteHistory(rootCrumbTitle);
      const res = jumpToPAppBreadcrumb(hist, index, {
        outgoingScrollTop: getScrollTopRef.current?.() ?? 0,
      });
      if (!res.changed) return;
      updateInteraction((prev) => ({
        ...prev,
        activeDetailItemId:
          res.entry.kind === "detail" && res.entry.itemId
            ? res.entry.itemId
            : res.entry.kind === "home"
              ? null
              : prev.activeDetailItemId,
        routeHistory: res.history,
      }));
      scrollToPos(res.entry.scrollTop ?? 0);
    },
    [rootCrumbTitle, updateInteraction, scrollToPos],
  );

  // Register unified intra-PApp Back/Forward handle with App shell
  useEffect(() => {
    if (!onRegisterRouteController) return;
    onRegisterRouteController({
      canGoBack: canBack,
      canGoForward: canForward,
      goBack: handleGoBack,
      goForward: handleGoForward,
      activeScreen: activeRouteEntry.kind,
      activeTitle: activeRouteEntry.title,
    });
  }, [
    onRegisterRouteController,
    canBack,
    canForward,
    handleGoBack,
    handleGoForward,
    activeRouteEntry.kind,
    activeRouteEntry.title,
  ]);

  useEffect(() => {
    return () => {
      onRegisterRouteController?.(null);
    };
  }, [onRegisterRouteController]);

  const openDetailScreen = useCallback(
    (item: ResearchVenueRecommendation) => {
      pushScreen(
        {
          kind: "detail",
          itemId: item.id,
          title: item.title || item.name,
        },
        { activeDetailItemId: item.id },
      );
    },
    [pushScreen],
  );

  const openRouteScreen = useCallback(
    (item: ResearchVenueRecommendation, mode: PAppTravelMode = travelMode) => {
      const title = item.title || item.name;
      const fromDetail =
        activeRouteEntry.kind === "detail" && activeRouteEntry.itemId === item.id;
      pushScreen(
        {
          kind: "route",
          itemId: item.id,
          travelMode: mode,
          title: fromDetail
            ? local("Route", "路线规划")
            : local(`Route · ${title}`, `路线规划 · ${title}`),
        },
        { activeRoute: { itemId: item.id, mode } },
      );
    },
    [pushScreen, travelMode, activeRouteEntry.kind, activeRouteEntry.itemId],
  );

  const openReaderScreen = useCallback(
    (url: string, title: string, excerpt?: string, itemId?: string) => {
      pushScreen({
        kind: "reader",
        url,
        ...(itemId ? { itemId } : {}),
        ...(excerpt ? { excerpt } : {}),
        title: title || local("Source Guide", "攻略正文"),
      });
    },
    [pushScreen],
  );

  const openCompareScreen = useCallback(() => {
    const ids =
      interactionRef.current.shortlistedIds.length >= 2
        ? interactionRef.current.shortlistedIds
        : visibleItems.slice(0, 4).map((x) => x.id);
    if (ids.length < 2) return;
    pushScreen({
      kind: "compare",
      itemIds: ids,
      title: local(`Compare (${ids.length})`, `方案对比 (${ids.length})`),
    });
  }, [pushScreen, visibleItems]);

  const toggleShortlist = (itemId: string) => {
    updateInteraction((prev) => {
      const exists = prev.shortlistedIds.includes(itemId);
      return {
        ...prev,
        shortlistedIds: exists
          ? prev.shortlistedIds.filter((id) => id !== itemId)
          : [...prev.shortlistedIds, itemId],
      };
    });
  };

  const setViewMode = (mode: PAppViewMode) => {
    savePAppPreference("pappViewMode", mode);
    updateInteraction((prev) => ({ ...prev, viewMode: mode }));
  };

  const setSortBy = (sortBy: string) => {
    if (sortBy === "recommended" || sortBy === "distance") {
      savePAppPreference("pappSortBy", sortBy);
    }
    updateInteraction((prev) => ({ ...prev, sortBy }));
  };

  const dismissPaFeedback = () => {
    updateInteraction((prev) => {
      const next = { ...prev };
      delete next.lastPaActionSummary;
      return next;
    });
  };

  const takeaway = isZh ? research.takeawayZh : research.takeawayEn;
  const headline =
    research.headline ||
    research.anchor?.displayName ||
    weather?.city ||
    local("Interactive Picks", "实时综合推荐");
  const activeSources = research.sources.filter((s) => s.status !== "skipped");
  const shortlistCount = interaction.shortlistedIds.length;
  const showSplitMap =
    interaction.viewMode === "map" &&
    Boolean(research.anchor) &&
    geocodedAll.length > 0;

  const detailStepperPool = visibleItems.length > 0 ? visibleItems : allItems;
  const detailIdx = detailItem
    ? detailStepperPool.findIndex((x) => x.id === detailItem.id)
    : -1;
  const prevDetailItem =
    detailIdx > 0 ? detailStepperPool[detailIdx - 1] : undefined;
  const nextDetailItem =
    detailIdx >= 0 && detailIdx < detailStepperPool.length - 1
      ? detailStepperPool[detailIdx + 1]
      : undefined;

  const compareItems = useMemo(() => {
    if (activeRouteEntry.kind !== "compare") return [];
    const ids = activeRouteEntry.itemIds?.length
      ? activeRouteEntry.itemIds
      : interaction.shortlistedIds;
    const matched = ids
      .map((id) => allItems.find((item) => item.id === id))
      .filter((x): x is ResearchVenueRecommendation => Boolean(x));
    return matched.length >= 2 ? matched : allItems.slice(0, 4);
  }, [activeRouteEntry, interaction.shortlistedIds, allItems]);

  const renderCard = (rec: ResearchVenueRecommendation, idx: number) => {
    const title = rec.title || rec.name;
    const isSelected = rec.id === activeRouteItemId || rec.id === detailItem?.id;
    const isStarred = interaction.shortlistedIds.includes(rec.id);
    const distLabel = isZh ? rec.proximityLabelZh : rec.proximityLabelEn;
    const fitLabel =
      rec.contextFit || (isZh ? rec.weatherFitZh : rec.weatherFitEn);
    const hasCoord = typeof rec.lat === "number" && typeof rec.lng === "number";
    const cardSummary = sanitizeCardMicroCopy(
      rec.summary || rec.highlights || "",
      title,
    );
    const env = rec.environment ?? rec.indoorOutdoor;
    const envLabel =
      env === "indoor"
        ? local("Indoor", "室内")
        : env === "outdoor"
          ? local("Outdoor", "户外")
          : env === "mixed"
            ? local("Mixed", "室内外")
            : null;
    const primarySourceUrl = rec.sources?.[0]?.url || rec.sourceUrl;
    const primarySourceTitle = rec.sources?.[0]?.title || rec.sourceTitle || title;

    return (
      <article
        key={rec.id}
        className={
          "cabRecCard" +
          (isSelected ? " active" : "") +
          (isStarred ? " starred" : "")
        }
        data-rec-id={rec.id}
        onMouseEnter={() => setHoveredId(rec.id)}
        onMouseLeave={() =>
          setHoveredId((cur) => (cur === rec.id ? undefined : cur))
        }
        onClick={() => openDetailScreen(rec)}
      >
        <div className="cabRecContent">
          <div className="cabRecTitleRow">
            <div className="cabRecTitleMain">
              {hasCoord && <span className="cabPinIndex">{idx + 1}</span>}
              <h3>{title}</h3>
            </div>
            <div className="cabRecTitleRight">
              <span className="cabBadge cat">{rec.category}</span>
              <button
                type="button"
                className={"cabStarBtn" + (isStarred ? " on" : "")}
                data-papp-shortlist-toggle={rec.id}
                aria-pressed={isStarred}
                aria-label={
                  isStarred
                    ? local("Remove from shortlist", "移出候选")
                    : local("Add to shortlist", "加入候选")
                }
                onClick={(e) => {
                  e.stopPropagation();
                  toggleShortlist(rec.id);
                }}
              >
                <Star size={15} fill={isStarred ? "currentColor" : "none"} />
              </button>
            </div>
          </div>

          <div className="cabBadgeRow">
            {distLabel && (
              <span className="cabBadge dist">
                <MapPin size={11.5} />
                {distLabel}
              </span>
            )}
            {envLabel && <span className="cabBadge env">{envLabel}</span>}
            {fitLabel && <span className="cabBadge fit">{fitLabel}</span>}
          </div>

          <p className="cabRecSummary">{cardSummary}</p>

          {rec.tags && rec.tags.length > 0 && (
            <div className="cabTagRow">
              {rec.tags.slice(0, 3).map((tag) => (
                <span key={tag} className="cabMicroTag">
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="cabRecActions" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="secondary cabActionBtn"
            data-papp-open-detail={rec.id}
            onClick={() => openDetailScreen(rec)}
          >
            <Info size={13} />
            {local("Details", "详情")}
          </button>
          {hasCoord && research.anchor && (
            <button
              type="button"
              className="secondary cabActionBtn"
              data-papp-open-route={rec.id}
              onClick={() => openRouteScreen(rec, travelMode)}
            >
              <Route size={13} />
              {local("Route", "路线")}
            </button>
          )}
          {primarySourceUrl && isSafeExternalHref(primarySourceUrl) && (
            <button
              type="button"
              className="secondary cabActionBtn"
              data-papp-open-reader={rec.id}
              onClick={() =>
                openReaderScreen(
                  primarySourceUrl,
                  primarySourceTitle,
                  rec.detailHighlights?.join(" ") || cardSummary,
                  rec.id,
                )
              }
            >
              <BookOpen size={13} />
              {local("Read guide", "读攻略")}
            </button>
          )}
        </div>
      </article>
    );
  };

  const renderSplitMapPanel = () => {
    if (!research.anchor || geocodedAll.length === 0) return null;
    const mapVenues = visibleGeocoded.length > 0 ? visibleGeocoded : geocodedAll;
    return (
      <div className="cabMapPanel split">
        <div className="cabSectionHead">
          <h2>
            <MapPin size={15} color="#11816a" />
            {local("Map · ", "地图联动 · ")}
            {research.anchor.label}
          </h2>
          {selectedVenue && (
            <div className="cabModeGroup">
              {(
                [
                  ["driving", Car, local("Drive", "驾车")],
                  ["cycling", Bike, local("Bike", "骑行")],
                  ["walking", Footprints, local("Walk", "步行")],
                ] as const
              ).map(([m, Icon, lbl]) => (
                <button
                  key={m}
                  type="button"
                  className={travelMode === m ? "primary" : "secondary"}
                  style={{ minHeight: 28, padding: "3px 9px", fontSize: 12 }}
                  onClick={() => void computeRoute(selectedVenue, m)}
                >
                  <Icon size={13} />
                  {lbl}
                </button>
              ))}
            </div>
          )}
        </div>

        <CrossAppMapCanvas
          anchor={research.anchor}
          venues={mapVenues}
          selectedId={activeRouteItemId}
          hoveredId={hoveredId}
          shortlistedIds={interaction.shortlistedIds}
          route={route}
          onSelectVenue={(v) => openDetailScreen(v)}
        />

        <div className="cabRouteBar">
          {routeLoading ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <LoaderCircle size={14} className="spin" />
              {local("Calculating route…", "正在规划路线…")}
            </span>
          ) : route && selectedVenue ? (
            <span>
              <strong>
                {research.anchor.label} →{" "}
                {selectedVenue.title || selectedVenue.name}
              </strong>
              {" · "}
              {formatDistanceLabel(route.distanceMeters)} ·{" "}
              {formatDurationLabel(route.durationSeconds)}
            </span>
          ) : (
            <span style={{ color: "var(--sub)" }}>
              {local(
                "Click a map pin for details, or click Route for full-screen navigation.",
                "点击地图标记查看详情，点击「路线」进入全屏路线规划。",
              )}
            </span>
          )}
          {selectedVenue && (
            <button
              type="button"
              className="secondary cabActionBtn"
              onClick={() => openRouteScreen(selectedVenue, travelMode)}
            >
              <Route size={13} />
              {local("Full route →", "全屏路线 →")}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section
      className={"cabRoot" + (effectiveDensity === "compact" ? " compact" : "")}
      data-cross-app-briefing="true"
      data-papp-view-mode={interaction.viewMode}
      data-papp-density={effectiveDensity}
      data-papp-active-screen={activeRouteEntry.kind}
      aria-label={local(
        "Interactive PApp summary & recommendations",
        "互动 PApp 实时概览与推荐",
      )}
    >
      {/* Sleek Intra-PApp Route Bar (hidden at root when no forward history) */}
      <PAppRouteBar
        breadcrumbs={crumbs}
        canGoBack={canBack}
        canGoForward={canForward}
        hasHistory={routeHistory.entries.length > 1}
        onBack={() => {
          handleGoBack();
        }}
        onForward={() => {
          handleGoForward();
        }}
        onBreadcrumb={handleJumpBreadcrumb}
      />

      {/* Transparent PA Action Feedback Pill */}
      {interaction.lastPaActionSummary && (
        <div
          className="cabPaFeedback"
          data-papp-pa-feedback="true"
          role="status"
        >
          <span className="cabPaFeedbackText">
            <Sparkles size={14} color="#11816a" />
            {interaction.lastPaActionSummary}
          </span>
          <button
            type="button"
            className="cabIconClose"
            aria-label={local("Dismiss", "关闭提示")}
            onClick={dismissPaFeedback}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Screen 2: Dedicated Item Detail Screen */}
      {activeRouteEntry.kind === "detail" && detailItem ? (
        <CrossAppDetailScreen
          item={detailItem}
          isZh={isZh}
          hasAnchor={Boolean(research.anchor)}
          isStarred={interaction.shortlistedIds.includes(detailItem.id)}
          shortlistCount={shortlistCount}
          prevItem={prevDetailItem}
          nextItem={nextDetailItem}
          onToggleShortlist={toggleShortlist}
          onStepItem={(nextItem) => {
            updateInteraction((prev) => {
              const hist = prev.routeHistory
                ? normalizePAppRouteHistory(prev.routeHistory, rootCrumbTitle)
                : createPAppRouteHistory(rootCrumbTitle);
              const nextHist = updateCurrentPAppRoute(hist, {
                itemId: nextItem.id,
                title: nextItem.title || nextItem.name,
              });
              return {
                ...prev,
                activeDetailItemId: nextItem.id,
                routeHistory: nextHist,
              };
            });
            scrollToPos(0);
          }}
          onPushRoute={(item) => openRouteScreen(item, travelMode)}
          onPushReader={openReaderScreen}
          onOpenCompare={openCompareScreen}
          onAskPa={onAskPa}
        />
      ) : activeRouteEntry.kind === "route" && research.anchor && selectedVenue ? (
        /* Screen 3: Dedicated Full-Stage Route & Navigation Screen */
        <CrossAppRouteScreen
          anchor={research.anchor}
          venue={selectedVenue}
          travelMode={travelMode}
          route={route}
          routeLoading={routeLoading}
          isZh={isZh}
          mapCanvas={
            <CrossAppMapCanvas
              anchor={research.anchor}
              venues={geocodedAll}
              selectedId={selectedVenue.id}
              shortlistedIds={interaction.shortlistedIds}
              route={route}
              tall
              onSelectVenue={(v) => {
                if (v.id !== selectedVenue.id) {
                  openRouteScreen(v, travelMode);
                }
              }}
            />
          }
          onSelectMode={(nextMode) => {
            void computeRoute(selectedVenue, nextMode, {
              syncState: true,
              updateCurrentRoute: true,
            });
          }}
          onOpenDetail={openDetailScreen}
        />
      ) : activeRouteEntry.kind === "reader" && activeRouteEntry.url ? (
        /* Screen 4: Dedicated In-App Guide Reader Screen */
        <CrossAppReaderScreen
          url={activeRouteEntry.url}
          title={activeRouteEntry.title}
          excerpt={activeRouteEntry.excerpt}
          article={readerCache[activeRouteEntry.url]}
          loading={readerLoading}
        />
      ) : activeRouteEntry.kind === "compare" ? (
        /* Screen 5: Dedicated Side-by-Side Comparison Screen */
        <CrossAppCompareScreen
          items={compareItems}
          isZh={isZh}
          hasAnchor={Boolean(research.anchor)}
          shortlistedIds={interaction.shortlistedIds}
          onToggleShortlist={toggleShortlist}
          onOpenDetail={openDetailScreen}
          onOpenRoute={(item) => openRouteScreen(item, travelMode)}
          onAskPa={onAskPa}
        />
      ) : (
        /* Screen 1: Clean Home / Discovery Screen (ZERO inline bottom detail/route boxes) */
        <div className="cabHomeScreen" data-papp-screen="home">
          {(weather || takeaway) && (
            <div className="cabHeroCard" data-cross-app-weather="">
              <div className="cabHeroTop">
                <div className="cabHeroLead">
                  <div className="cabHeroTitleRow">
                    <strong className="cabHeroTitle">
                      <Sparkles size={15} color="#11816a" />
                      {headline}
                    </strong>
                    {weather && weather.today && weather.tomorrow && (
                      <div
                        className="cabDaySwitch"
                        role="tablist"
                        aria-label={local("Forecast day", "切换预报日期")}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={weatherDayKey === "today"}
                          className={
                            "cabDayBtn" + (weatherDayKey === "today" ? " on" : "")
                          }
                          onClick={() => setWeatherDayKey("today")}
                        >
                          {local("Today", "今日")}
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={weatherDayKey === "tomorrow"}
                          className={
                            "cabDayBtn" +
                            (weatherDayKey === "tomorrow" ? " on" : "")
                          }
                          onClick={() => setWeatherDayKey("tomorrow")}
                        >
                          {local("Tomorrow", "明日")}
                        </button>
                      </div>
                    )}
                  </div>
                  {takeaway && <p className="cabTakeaway">{takeaway}</p>}
                </div>

                {weather && targetDay && (
                  <div className="cabWeatherPill">
                    <CloudSun size={22} color="#11816a" />
                    <div style={{ display: "grid", gap: 1 }}>
                      <span className="cabTempRange">
                        {targetDay.tempMin}°–{targetDay.tempMax}°{weather.unit}
                      </span>
                      <span style={{ fontSize: 12, color: "var(--sub)" }}>
                        {isZh
                          ? targetDay.conditionZh || targetDay.condition
                          : targetDay.conditionEn || targetDay.condition}
                        {targetDay.date ? ` · ${targetDay.date.slice(5)}` : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="cabExpandBtn"
                      aria-expanded={weatherExpanded}
                      aria-label={local("Toggle weather details", "展开或收起天气详情")}
                      onClick={() => setWeatherExpanded((v) => !v)}
                    >
                      {weatherExpanded ? (
                        <ChevronUp size={15} />
                      ) : (
                        <ChevronDown size={15} />
                      )}
                    </button>
                  </div>
                )}
              </div>

              {weather && targetDay && (
                <div className="cabWeatherMeta">
                  {typeof targetDay.precipitationProb === "number" && (
                    <span>
                      <Droplets size={13} />
                      {local("Rain", "降水")} {targetDay.precipitationProb}%
                    </span>
                  )}
                  {typeof targetDay.windSpeedMax === "number" && (
                    <span>
                      <Wind size={13} />
                      {local("Wind", "风速")} {targetDay.windSpeedMax} km/h
                    </span>
                  )}
                  {typeof weather.current?.temperature === "number" && (
                    <span>
                      {local("Now", "当前")} {weather.current.temperature}°
                      {weather.unit}
                    </span>
                  )}
                  {(isZh ? targetDay.comfortHintZh : targetDay.comfortHintEn) && (
                    <span className="cabComfortInline">
                      {isZh ? targetDay.comfortHintZh : targetDay.comfortHintEn}
                    </span>
                  )}
                </div>
              )}

              {weatherExpanded && weather?.daily && weather.daily.length > 0 && (
                <div className="cabWeatherForecastStrip">
                  {weather.daily.slice(0, 4).map((day) => (
                    <div key={day.date} className="cabForecastDay">
                      <span>
                        {day.date.slice(5)}{" "}
                        {isZh ? day.weekdayZh || "" : day.weekdayEn || ""}
                      </span>
                      <strong>
                        {day.tempMin}°–{day.tempMax}°{weather.unit}
                      </strong>
                      <small>
                        {isZh
                          ? day.conditionZh || day.condition
                          : day.conditionEn || day.condition}
                      </small>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {allItems.length > 0 && (
            <div className="cabControlBar" data-papp-controls="true">
              <div className="cabControlTop">
                <div
                  className="cabSegmented"
                  role="tablist"
                  aria-label={local("View mode", "切换视图")}
                >
                  <button
                    type="button"
                    role="tab"
                    data-papp-mode="cards"
                    aria-selected={interaction.viewMode === "cards"}
                    className={
                      "cabSegBtn" + (interaction.viewMode === "cards" ? " on" : "")
                    }
                    onClick={() => setViewMode("cards")}
                  >
                    <LayoutGrid size={13.5} />
                    {local("Cards", "精选卡片")}
                  </button>
                  {geocodedAll.length > 0 && (
                    <button
                      type="button"
                      role="tab"
                      data-papp-mode="map"
                      aria-selected={interaction.viewMode === "map"}
                      className={
                        "cabSegBtn" + (interaction.viewMode === "map" ? " on" : "")
                      }
                      onClick={() => setViewMode("map")}
                    >
                      <MapIcon size={13.5} />
                      {local("Map", "地图联动")}
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    data-papp-mode="shortlist"
                    aria-selected={interaction.viewMode === "shortlist"}
                    className={
                      "cabSegBtn" +
                      (interaction.viewMode === "shortlist" ? " on" : "")
                    }
                    onClick={() => setViewMode("shortlist")}
                  >
                    <Star size={13.5} />
                    {local("Shortlist", "已选候选")}
                    {shortlistCount > 0 && (
                      <span className="cabCountPill">{shortlistCount}</span>
                    )}
                  </button>
                </div>

                <div className="cabControlRight">
                  {shortlistCount >= 2 && (
                    <button
                      type="button"
                      className="primary cabActionBtn cabCompareLaunchBtn"
                      data-papp-open-compare=""
                      onClick={openCompareScreen}
                    >
                      <Columns2 size={13.5} />
                      {local(
                        `Compare Selected (${shortlistCount}) →`,
                        `对比已选 (${shortlistCount}) →`,
                      )}
                    </button>
                  )}

                  {hasDistances && (
                    <div className="cabSortWrap">
                      <ArrowUpDown size={13} color="var(--sub)" />
                      <button
                        type="button"
                        className={
                          "cabChip" +
                          (interaction.sortBy !== "distance" ? " on" : "")
                        }
                        data-papp-sort="recommended"
                        onClick={() => setSortBy("recommended")}
                      >
                        {local("Recommended", "综合推荐")}
                      </button>
                      <button
                        type="button"
                        className={
                          "cabChip" +
                          (interaction.sortBy === "distance" ? " on" : "")
                        }
                        data-papp-sort="distance"
                        onClick={() => setSortBy("distance")}
                      >
                        {local("Nearest", "距离最近")}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="cabFilterRow">
                {categories.length > 1 && (
                  <div
                    className="cabChipGroup"
                    aria-label={local("Category filter", "分类筛选")}
                  >
                    <button
                      type="button"
                      className={
                        "cabChip" + (!interaction.activeCategoryFilter ? " on" : "")
                      }
                      onClick={() =>
                        updateInteraction((prev) => ({
                          ...prev,
                          activeCategoryFilter: "",
                        }))
                      }
                    >
                      {local("All", "全部")} ({allItems.length})
                    </button>
                    {categories.map(([cat, count]) => (
                      <button
                        key={cat}
                        type="button"
                        className={
                          "cabChip" +
                          (interaction.activeCategoryFilter === cat ? " on" : "")
                        }
                        onClick={() =>
                          updateInteraction((prev) => ({
                            ...prev,
                            activeCategoryFilter:
                              prev.activeCategoryFilter === cat ? "" : cat,
                          }))
                        }
                      >
                        {cat} ({count})
                      </button>
                    ))}
                  </div>
                )}

                {hasSpatialEnv && (
                  <div
                    className="cabChipGroup"
                    aria-label={local("Environment filter", "场景筛选")}
                  >
                    {(
                      [
                        ["all", local("Any setting", "不限室内外")],
                        ["indoor", local("Indoor", "室内")],
                        ["outdoor", local("Outdoor", "户外")],
                        ["mixed", local("Mixed", "室内外")],
                      ] as const
                    ).map(([envVal, label]) => (
                      <button
                        key={envVal}
                        type="button"
                        data-papp-env={envVal}
                        className={
                          "cabChip" +
                          (interaction.activeEnvFilter === envVal ? " on" : "")
                        }
                        onClick={() =>
                          updateInteraction((prev) => ({
                            ...prev,
                            activeEnvFilter: envVal,
                          }))
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {interaction.viewMode === "shortlist" && shortlistCount > 0 && (
            <div className="cabShortlistBar">
              <span>
                <Compass size={14} color="#11816a" />
                {isZh
                  ? `已选 ${shortlistCount} 项候选，可并排对比或交给 PA 编排行程`
                  : `${shortlistCount} shortlisted — compare side by side or ask PA to plan`}
              </span>
              <div className="cabShortlistBarBtns">
                {shortlistCount >= 2 && (
                  <button
                    type="button"
                    className="secondary cabActionBtn"
                    onClick={openCompareScreen}
                  >
                    <Columns2 size={13} />
                    {local(
                      `Compare (${shortlistCount}) →`,
                      `并排对比 (${shortlistCount}) →`,
                    )}
                  </button>
                )}
                {onAskPa && (
                  <button
                    type="button"
                    className="primary cabActionBtn"
                    onClick={() =>
                      onAskPa(
                        isZh
                          ? "按我已选的候选项目，帮我规划一个顺路的下午加晚上行程并更新顶部建议"
                          : "Plan an efficient itinerary from my shortlisted picks and update the banner summary",
                      )
                    }
                  >
                    <Send size={12.5} />
                    {local("Ask PA to plan itinerary", "让 PA 按已选安排行程")}
                  </button>
                )}
              </div>
            </div>
          )}

          {allItems.length > 0 && (
            <div className={showSplitMap ? "cabSplitLayout" : "cabMainStack"}>
              <div className="cabCardsPane">
                {visibleItems.length > 0 ? (
                  <div
                    className={
                      "cabRecGrid" + (showSplitMap ? " singleCol" : "")
                    }
                    data-cross-app-recommendations=""
                  >
                    {visibleItems.map((rec, idx) => renderCard(rec, idx))}
                  </div>
                ) : (
                  <div className="cabEmptyState">
                    <p>
                      {interaction.viewMode === "shortlist"
                        ? local(
                            "No shortlisted picks yet. Click ☆ on any card to shortlist it.",
                            "暂无已选候选。点击任一卡片右上角的 ☆ 即可加入候选清单。",
                          )
                        : local(
                            "No items match the current filters.",
                            "当前筛选条件下暂无匹配项。",
                          )}
                    </p>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        updateInteraction((prev) => ({
                          ...prev,
                          activeCategoryFilter: "",
                          activeEnvFilter: "all",
                          viewMode:
                            prev.viewMode === "shortlist"
                              ? "cards"
                              : prev.viewMode,
                        }))
                      }
                    >
                      {local("Reset filters", "重置筛选")}
                    </button>
                  </div>
                )}
              </div>

              {showSplitMap && (
                <div className="cabMapStickyPane">{renderSplitMapPanel()}</div>
              )}
            </div>
          )}

          {(activeSources.length > 0 || research.guides.length > 0) && (
            <footer className="cabProvenance" data-cross-app-provenance="">
              <span>
                {local("Sources:", "数据来源：")}{" "}
                {activeSources
                  .map((s) => (isZh ? s.labelZh : s.label))
                  .join(" · ")}
              </span>
              {research.guides.length > 0 && (
                <div className="cabSourceLinks">
                  {research.guides.slice(0, 4).map((g, i) =>
                    isSafeExternalHref(g.url) ? (
                      <a
                        key={g.url || i}
                        href={g.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {g.title.slice(0, 26)}
                        {g.title.length > 26 ? "…" : ""}
                        <ExternalLink size={11} />
                      </a>
                    ) : null,
                  )}
                </div>
              )}
            </footer>
          )}
        </div>
      )}
    </section>
  );
}
