import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  Bike,
  BookOpen,
  Car,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudSun,
  Compass,
  Droplets,
  ExternalLink,
  Footprints,
  Info,
  LayoutGrid,
  Lightbulb,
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
  onSelectVenue,
}: {
  anchor: ResearchAnchor;
  venues: readonly ResearchVenueRecommendation[];
  selectedId?: string;
  hoveredId?: string;
  shortlistedIds: readonly string[];
  route?: RoutePlanResult | null;
  compact?: boolean;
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

    // Distinct anchor marker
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
      className={"cabMapCanvas" + (compact ? " compact" : "")}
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
}: {
  research: CrossAppPrefetchedData;
  density?: "compact" | "comfortable";
  onInteractionStateChange?: (next: PAppInteractionState) => void;
  onAskPa?: (prompt: string) => void;
}) {
  const isZh = lang === "zh";
  const weather = research.weather;
  const savedUiDefaults = useMemo(() => resolveDefaults(readChoices()), []);
  const effectiveDensity = density ?? savedUiDefaults.density ?? "comfortable";

  // Day switcher for compact interactive weather strip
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

  // Synchronized Dual-Actor Interactive PApp state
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
  const lastRemoteSigRef = useRef<string>(
    JSON.stringify(research.interactionState ?? null),
  );

  // Sync incoming PA-actuated interactionState updates from research without clobbering local edits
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

  const [hoveredId, setHoveredId] = useState<string | undefined>();
  const [route, setRoute] = useState<RoutePlanResult | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const lastComputedRouteKeyRef = useRef<string>("");

  // 0-Token Ad-Free In-App Guide Reader state
  const [readerOpenUrl, setReaderOpenUrl] = useState<string>("");
  const [readerTitle, setReaderTitle] = useState<string>("");
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerCache, setReaderCache] = useState<Record<string, ArticleDetailResult>>({});

  // Categories & spatial metadata derived from items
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

  // Filtered & sorted visible items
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
    interaction.activeRoute?.itemId ??
    interaction.activeDetailItemId ??
    visibleGeocoded[0]?.id ??
    geocodedAll[0]?.id;
  const travelMode: PAppTravelMode = interaction.activeRoute?.mode ?? "driving";

  const selectedVenue = useMemo(
    () => geocodedAll.find((v) => v.id === activeRouteItemId),
    [geocodedAll, activeRouteItemId],
  );

  const detailItem = useMemo(
    () =>
      interaction.activeDetailItemId
        ? allItems.find((item) => item.id === interaction.activeDetailItemId) ?? null
        : null,
    [allItems, interaction.activeDetailItemId],
  );

  const computeRoute = useCallback(
    async (
      venue: ResearchVenueRecommendation,
      mode: PAppTravelMode = travelMode,
      opts?: { syncState?: boolean },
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
        updateInteraction((prev) => ({
          ...prev,
          activeRoute: { itemId: venue.id, mode },
        }));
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
    [research.anchor, travelMode, updateInteraction],
  );

  // Automatically fetch OSRM route when PA actuates `plan_route`
  useEffect(() => {
    if (!interaction.activeRoute || !research.anchor) return;
    const key = `${interaction.activeRoute.itemId}:${interaction.activeRoute.mode}`;
    if (key === lastComputedRouteKeyRef.current) return;
    const target = geocodedAll.find(
      (v) => v.id === interaction.activeRoute!.itemId,
    );
    if (target) {
      void computeRoute(target, interaction.activeRoute.mode, {
        syncState: false,
      });
    }
  }, [interaction.activeRoute, research.anchor, geocodedAll, computeRoute]);

  const openGuideReader = async (url: string, title: string) => {
    setReaderOpenUrl(url);
    setReaderTitle(title);
    if (readerCache[url]) return;
    setReaderLoading(true);
    const res = await readArticleZeroToken("web-search", { url, title });
    setReaderLoading(false);
    if (res.ok) {
      setReaderCache((prev) => ({
        ...prev,
        [url]: res.data as ArticleDetailResult,
      }));
    }
  };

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

  const openDetail = (itemId: string) => {
    updateInteraction((prev) => ({ ...prev, activeDetailItemId: itemId }));
  };

  const closeDetail = () => {
    updateInteraction((prev) => ({ ...prev, activeDetailItemId: null }));
  };

  const dismissPaFeedback = () => {
    updateInteraction((prev) => {
      const next = { ...prev };
      delete next.lastPaActionSummary;
      return next;
    });
  };

  const activeArticle = readerOpenUrl ? readerCache[readerOpenUrl] : undefined;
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
  const showDockMap =
    interaction.viewMode !== "map" &&
    Boolean(research.anchor) &&
    geocodedAll.length > 0;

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
        onClick={() => openDetail(rec.id)}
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
                <Star
                  size={15}
                  fill={isStarred ? "currentColor" : "none"}
                />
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

        <div
          className="cabRecActions"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="secondary cabActionBtn"
            data-papp-open-detail={rec.id}
            onClick={() => openDetail(rec.id)}
          >
            <Info size={13} />
            {local("Details", "详情")}
          </button>
          {hasCoord && research.anchor && (
            <button
              type="button"
              className="secondary cabActionBtn"
              onClick={() => void computeRoute(rec, travelMode)}
            >
              <Route size={13} />
              {local("Route on map", "路线")}
            </button>
          )}
          {primarySourceUrl && isSafeExternalHref(primarySourceUrl) && (
            <button
              type="button"
              className="secondary cabActionBtn"
              onClick={() =>
                void openGuideReader(primarySourceUrl, primarySourceTitle)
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

  const renderMapPanel = (isSplit: boolean) => {
    if (!research.anchor || geocodedAll.length === 0) return null;
    const mapVenues = visibleGeocoded.length > 0 ? visibleGeocoded : geocodedAll;
    return (
      <div className={"cabMapPanel" + (isSplit ? " split" : "")}>
        <div className="cabSectionHead">
          <h2>
            <MapPin size={15} color="#11816a" />
            {local("Map & Route · ", "位置与路线 · ")}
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
          compact={!isSplit}
          onSelectVenue={(v) => {
            openDetail(v.id);
            void computeRoute(v, travelMode);
          }}
        />

        <div className="cabRouteBar">
          {routeLoading ? (
            <span
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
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
                "Click a map pin or “Route on map” for live distance & route.",
                "点击地图标记或卡片「路线」即可查看真实距离与出行路径。",
              )}
            </span>
          )}
          {selectedVenue &&
            typeof selectedVenue.lat === "number" &&
            typeof selectedVenue.lng === "number" && (
              <a
                href={`https://uri.amap.com/marker?position=${selectedVenue.lng},${selectedVenue.lat}&name=${encodeURIComponent(selectedVenue.title || selectedVenue.name)}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  fontSize: 12.5,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                {local("Open in AMap", "高德地图")}
                <ExternalLink size={12} />
              </a>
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
      aria-label={local(
        "Interactive PApp summary & recommendations",
        "互动 PApp 实时概览与推荐",
      )}
    >
      {/* 1. Compact Interactive Context & Weather Strip */}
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

      {/* 1b. Transparent PA Action Feedback Pill */}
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

      {/* 2. Interactive App Control Bar (Filters, Sort, View Switcher, Shortlist) */}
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

          <div className="cabFilterRow">
            {categories.length > 1 && (
              <div className="cabChipGroup" aria-label={local("Category filter", "分类筛选")}>
                <button
                  type="button"
                  className={
                    "cabChip" +
                    (!interaction.activeCategoryFilter ? " on" : "")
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
              <div className="cabChipGroup" aria-label={local("Environment filter", "场景筛选")}>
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

      {/* 2b. Shortlist Quick PA Itinerary Bar */}
      {interaction.viewMode === "shortlist" && shortlistCount > 0 && onAskPa && (
        <div className="cabShortlistBar">
          <span>
            <Compass size={14} color="#11816a" />
            {isZh
              ? `已选 ${shortlistCount} 项候选，可直接交给 PA 编排行程或并排对比`
              : `${shortlistCount} shortlisted — ask PA to plan an itinerary or compare`}
          </span>
          <button
            type="button"
            className="primary"
            style={{ minHeight: 30, padding: "4px 12px", fontSize: 12.5 }}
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
        </div>
      )}

      {/* 3. Main Content Area: Cards / Map-Sync Split / Shortlist */}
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
                        prev.viewMode === "shortlist" ? "cards" : prev.viewMode,
                    }))
                  }
                >
                  {local("Reset filters", "重置筛选")}
                </button>
              </div>
            )}
          </div>

          {showSplitMap && (
            <div className="cabMapStickyPane">{renderMapPanel(true)}</div>
          )}
        </div>
      )}

      {/* 3b. Secondary Progressive-Disclosure Detail Drawer */}
      {detailItem && (
        <aside
          className="cabDetailDrawer"
          data-papp-detail-drawer={detailItem.id}
          aria-label={local("Item details", "推荐详情")}
        >
          <div className="cabDetailHead">
            <div style={{ display: "grid", gap: 4 }}>
              <div className="cabDetailTitleRow">
                <h3>{detailItem.title || detailItem.name}</h3>
                <span className="cabBadge cat">{detailItem.category}</span>
              </div>
              <div className="cabBadgeRow">
                {(isZh
                  ? detailItem.proximityLabelZh
                  : detailItem.proximityLabelEn) && (
                  <span className="cabBadge dist">
                    <MapPin size={12} />
                    {isZh
                      ? detailItem.proximityLabelZh
                      : detailItem.proximityLabelEn}
                  </span>
                )}
                {(detailItem.contextFit ||
                  (isZh
                    ? detailItem.weatherFitZh
                    : detailItem.weatherFitEn)) && (
                  <span className="cabBadge fit">
                    {detailItem.contextFit ||
                      (isZh
                        ? detailItem.weatherFitZh
                        : detailItem.weatherFitEn)}
                  </span>
                )}
              </div>
            </div>
            <div style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
              <button
                type="button"
                className={
                  "secondary cabActionBtn" +
                  (interaction.shortlistedIds.includes(detailItem.id)
                    ? " starred"
                    : "")
                }
                onClick={() => toggleShortlist(detailItem.id)}
              >
                <Star
                  size={13.5}
                  fill={
                    interaction.shortlistedIds.includes(detailItem.id)
                      ? "currentColor"
                      : "none"
                  }
                />
                {interaction.shortlistedIds.includes(detailItem.id)
                  ? local("Shortlisted", "已加候选")
                  : local("Shortlist", "加入候选")}
              </button>
              <button
                type="button"
                className="secondary"
                style={{ minHeight: 30, padding: "2px 8px" }}
                aria-label={local("Close detail", "关闭详情")}
                onClick={closeDetail}
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <p className="cabDetailLead">
            {sanitizeCardMicroCopy(
              detailItem.summary || detailItem.highlights || "",
              detailItem.title || detailItem.name,
            )}
          </p>

          {detailItem.detailHighlights &&
            detailItem.detailHighlights.length > 0 && (
              <ul className="cabDetailBullets">
                {detailItem.detailHighlights.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            )}

          {(detailItem.bestTime || detailItem.tips || detailItem.address) && (
            <div className="cabDetailMetaGrid">
              {detailItem.bestTime && (
                <div className="cabDetailMetaItem">
                  <Clock size={14} color="#11816a" />
                  <span>
                    <strong>{local("Best time: ", "建议时段：")}</strong>
                    {detailItem.bestTime}
                  </span>
                </div>
              )}
              {detailItem.tips && (
                <div className="cabDetailMetaItem">
                  <Lightbulb size={14} color="#c97706" />
                  <span>
                    <strong>{local("Tips: ", "实用贴士：")}</strong>
                    {detailItem.tips}
                  </span>
                </div>
              )}
              {detailItem.address && (
                <div className="cabDetailMetaItem">
                  <MapPin size={14} color="#24529a" />
                  <span>
                    <strong>{local("Location: ", "参考地址：")}</strong>
                    {detailItem.address}
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="cabDetailFooter">
            <div className="cabRecActions">
              {typeof detailItem.lat === "number" &&
                typeof detailItem.lng === "number" &&
                research.anchor && (
                  <button
                    type="button"
                    className="secondary cabActionBtn"
                    onClick={() => void computeRoute(detailItem, travelMode)}
                  >
                    <Route size={13.5} />
                    {local("Show route on map", "在地图规划路线")}
                  </button>
                )}
              {onAskPa && (
                <button
                  type="button"
                  className="primary cabActionBtn"
                  data-papp-ask-pa={detailItem.id}
                  onClick={() =>
                    onAskPa(
                      isZh
                        ? `围绕「${detailItem.title || detailItem.name}」帮我继续安排前后衔接的玩法、用餐或交通建议`
                        : `Build a detailed mini-plan around "${detailItem.title || detailItem.name}" with timing, food, and transit tips`,
                    )
                  }
                >
                  <Sparkles size={13.5} />
                  {local(
                    "Ask PA to plan around this",
                    "让 PA 围绕此项继续安排",
                  )}
                </button>
              )}
            </div>

            {((detailItem.sources && detailItem.sources.length > 0) ||
              (detailItem.sourceUrl &&
                isSafeExternalHref(detailItem.sourceUrl))) && (
              <div className="cabDetailSources">
                <span>{local("References:", "参考来源：")}</span>
                {(detailItem.sources?.length
                  ? detailItem.sources
                  : detailItem.sourceUrl
                    ? [
                        {
                          title:
                            detailItem.sourceTitle ||
                            detailItem.title ||
                            detailItem.name,
                          url: detailItem.sourceUrl,
                        },
                      ]
                    : []
                ).map((src) =>
                  isSafeExternalHref(src.url) ? (
                    <span key={src.url} className="cabDetailSourceChip">
                      <button
                        type="button"
                        className="linkBtn"
                        onClick={() => void openGuideReader(src.url, src.title)}
                      >
                        <BookOpen size={12} />
                        {src.title.slice(0, 28)}
                      </button>
                      <a
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={local("Open original", "打开原网页")}
                      >
                        <ExternalLink size={11.5} />
                      </a>
                    </span>
                  ) : null,
                )}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* 3c. Inline 0-Token Ad-Free Guide Reader */}
      {readerOpenUrl && (
        <div className="cabReaderPanel" data-cross-app-reader="">
          <div className="cabSectionHead">
            <strong style={{ fontSize: 15 }}>
              {activeArticle?.title || readerTitle}
            </strong>
            <div
              style={{ display: "inline-flex", gap: 8, alignItems: "center" }}
            >
              {isSafeExternalHref(readerOpenUrl) && (
                <a
                  href={readerOpenUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    fontSize: 12.5,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  {local("Open original", "打开原网页")}
                  <ExternalLink size={13} />
                </a>
              )}
              <button
                type="button"
                className="secondary"
                style={{ minHeight: 28, padding: "2px 8px" }}
                onClick={() => setReaderOpenUrl("")}
              >
                <X size={14} />
              </button>
            </div>
          </div>
          {readerLoading && !activeArticle ? (
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: 13,
              }}
            >
              <LoaderCircle size={14} className="spin" />
              {local("Extracting clean guide text…", "正在提取干净正文…")}
            </div>
          ) : (
            <div className="cabReaderBody">
              {(activeArticle?.paragraphs?.slice(0, 8) ?? []).map((p, i) => (
                <p key={i}>{p}</p>
              ))}
              {!activeArticle?.paragraphs?.length && (
                <p>
                  {local(
                    "Preview excerpt unavailable for this site; open the original page above.",
                    "该站点暂不支持正文提取，可点击上方链接查看原文。",
                  )}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. Compact Interactive Map Dock when in Cards/Shortlist mode */}
      {showDockMap && renderMapPanel(false)}

      {/* 5. Lightweight Provenance Footer */}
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
    </section>
  );
}
