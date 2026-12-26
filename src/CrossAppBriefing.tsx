import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bike,
  BookOpen,
  Car,
  CloudSun,
  Compass,
  Droplets,
  ExternalLink,
  Footprints,
  LoaderCircle,
  MapPin,
  Route,
  Sparkles,
  Wind,
  X,
} from "lucide-react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { lang, local } from "./i18n.ts";
import type {
  CrossAppPrefetchedData,
  ResearchAnchor,
  ResearchVenueRecommendation,
} from "./crossAppResearchTypes.ts";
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
import "./crossAppBriefing.css";

type TravelMode = "driving" | "cycling" | "walking";

const MODE_COLOR: Record<TravelMode, string> = {
  driving: "#1d5fd1",
  cycling: "#0f8c67",
  walking: "#c9661e",
};

function CrossAppMapCanvas({
  anchor,
  venues,
  selectedId,
  route,
  onSelectVenue,
}: {
  anchor: ResearchAnchor;
  venues: readonly ResearchVenueRecommendation[];
  selectedId?: string;
  route?: RoutePlanResult | null;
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
          route.mode === "walking" || route.mode === "cycling" ? route.mode : "driving"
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

    // Anchor marker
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

    for (const v of venues) {
      if (typeof v.lat !== "number" || typeof v.lng !== "number") continue;
      const isSelected = v.id === selectedId;
      const marker = L.circleMarker([v.lat, v.lng], {
        radius: isSelected ? 10 : 8,
        fillColor: isSelected ? "#c54524" : "#2d68c4",
        fillOpacity: 0.95,
        color: "#ffffff",
        weight: isSelected ? 3 : 2,
      });
      marker.bindTooltip(
        typeof v.distanceKm === "number" ? `${v.name} (${v.distanceKm} km)` : v.name,
        {
          permanent: isSelected || venues.length <= 5,
          direction: "top",
          offset: [0, -6],
        },
      );
      marker.on("click", () => onSelectRef.current(v));
      marker.addTo(layer);
      bounds.push([v.lat, v.lng]);
    }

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
  }, [anchor, venues, selectedId, route]);

  return (
    <div
      className="cabMapCanvas"
      ref={containerRef}
      data-cross-app-map=""
      aria-label={local("Recommended places map", "周边推荐地点地图")}
    />
  );
}

export function CrossAppBriefing({
  research,
}: {
  research: CrossAppPrefetchedData;
}) {
  const isZh = lang === "zh";
  const weather = research.weather;
  const targetDay = useMemo(() => {
    if (!weather) return undefined;
    if (research.targetDateLabelEn === "Tomorrow" || research.targetDateLabelZh === "明天") {
      return weather.tomorrow ?? weather.daily[1] ?? weather.today ?? weather.daily[0];
    }
    return weather.today ?? weather.daily[0];
  }, [weather, research.targetDateLabelEn, research.targetDateLabelZh]);

  const geocodedVenues = useMemo(
    () =>
      research.recommendations.filter(
        (r) => typeof r.lat === "number" && typeof r.lng === "number",
      ),
    [research.recommendations],
  );

  const [selectedVenueId, setSelectedVenueId] = useState<string | undefined>(
    () => geocodedVenues[0]?.id,
  );
  const [travelMode, setTravelMode] = useState<TravelMode>("driving");
  const [route, setRoute] = useState<RoutePlanResult | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);

  // 0-Token In-App Guide Reader state
  const [readerOpenUrl, setReaderOpenUrl] = useState<string>("");
  const [readerTitle, setReaderTitle] = useState<string>("");
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerCache, setReaderCache] = useState<Record<string, ArticleDetailResult>>({});

  const selectedVenue = geocodedVenues.find((v) => v.id === selectedVenueId);

  const computeRoute = async (
    venue: ResearchVenueRecommendation,
    mode: TravelMode = travelMode,
  ) => {
    if (!research.anchor || typeof venue.lat !== "number" || typeof venue.lng !== "number") {
      return;
    }
    setSelectedVenueId(venue.id);
    setTravelMode(mode);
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
  };

  const openGuideReader = async (url: string, title: string) => {
    setReaderOpenUrl(url);
    setReaderTitle(title);
    if (readerCache[url]) return;
    setReaderLoading(true);
    const res = await readArticleZeroToken("web-search", { url, title });
    setReaderLoading(false);
    if (res.ok) {
      setReaderCache((prev) => ({ ...prev, [url]: res.data as ArticleDetailResult }));
    }
  };

  const activeArticle = readerOpenUrl ? readerCache[readerOpenUrl] : undefined;
  const takeaway = isZh ? research.takeawayZh : research.takeawayEn;
  const activeSources = research.sources.filter((s) => s.status !== "skipped");

  return (
    <section
      className="cabRoot"
      data-cross-app-briefing="true"
      aria-label={local("Cross-app summary & recommendations", "跨应用实时天气与活动推荐")}
    >
      {/* 1. Direct Answer & Weather Context Header */}
      {(weather || takeaway) && (
        <div className="cabHeroCard" data-cross-app-weather="">
          <div className="cabHeroTop">
            <div style={{ display: "grid", gap: 4 }}>
              <strong style={{ fontSize: 16, display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Sparkles size={16} color="#11816a" />
                {research.anchor?.displayName || weather?.city || local("Live Briefing", "实时综合建议")}
                {(research.targetDateLabelZh || research.targetDateLabelEn) && (
                  <span className="cabBadge">
                    {isZh ? research.targetDateLabelZh : research.targetDateLabelEn}
                    {targetDay?.date ? ` · ${targetDay.date}` : ""}
                    {isZh && targetDay?.weekdayZh ? ` ${targetDay.weekdayZh}` : ""}
                    {!isZh && targetDay?.weekdayEn ? ` ${targetDay.weekdayEn}` : ""}
                  </span>
                )}
              </strong>
              {takeaway && <p className="cabTakeaway">{takeaway}</p>}
            </div>

            {weather && targetDay && (
              <div className="cabWeatherPill">
                <CloudSun size={24} color="#11816a" />
                <div style={{ display: "grid", gap: 2 }}>
                  <span className="cabTempRange">
                    {targetDay.tempMin}°–{targetDay.tempMax}°{weather.unit}
                  </span>
                  <span style={{ fontSize: 12.5, color: "var(--sub)" }}>
                    {isZh
                      ? targetDay.conditionZh || targetDay.condition
                      : targetDay.conditionEn || targetDay.condition}
                  </span>
                </div>
              </div>
            )}
          </div>

          {weather && targetDay && (
            <div className="cabWeatherMeta">
              {typeof targetDay.precipitationProb === "number" && (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <Droplets size={14} />
                  {local("Precipitation", "降水概率")} {targetDay.precipitationProb}%
                </span>
              )}
              {typeof targetDay.windSpeedMax === "number" && (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <Wind size={14} />
                  {local("Max wind", "最大风速")} {targetDay.windSpeedMax} km/h
                </span>
              )}
              {typeof weather.current?.temperature === "number" && (
                <span>
                  {local("Now", "当前")} {weather.current.temperature}°{weather.unit}
                </span>
              )}
            </div>
          )}

          {(isZh ? targetDay?.comfortHintZh : targetDay?.comfortHintEn) && (
            <div className="cabComfortTip">
              {isZh ? targetDay!.comfortHintZh : targetDay!.comfortHintEn}
            </div>
          )}
        </div>
      )}

      {/* 2. Fused Recommendation Cards */}
      {research.recommendations.length > 0 && (
        <div style={{ display: "grid", gap: 10 }}>
          <div className="cabSectionHead">
            <h2>
              <Compass size={16} color="#11816a" />
              {local("Curated Recommendations", "精选推荐去处")}
              <small style={{ color: "var(--sub)", fontWeight: 400 }}>
                ({research.recommendations.length})
              </small>
            </h2>
          </div>
          <div className="cabRecGrid" data-cross-app-recommendations="">
            {research.recommendations.map((rec) => {
              const isSelected = rec.id === selectedVenueId;
              const distLabel = isZh ? rec.proximityLabelZh : rec.proximityLabelEn;
              const fitLabel = isZh ? rec.weatherFitZh : rec.weatherFitEn;
              const hasCoord = typeof rec.lat === "number" && typeof rec.lng === "number";
              return (
                <article
                  key={rec.id}
                  className={"cabRecCard" + (isSelected ? " active" : "")}
                  data-rec-id={rec.id}
                >
                  <div style={{ display: "grid", gap: 8 }}>
                    <div className="cabRecTitleRow">
                      <h3>{rec.name}</h3>
                      <span className="cabBadge cat">{rec.category}</span>
                    </div>
                    <div className="cabBadgeRow">
                      {distLabel && (
                        <span className="cabBadge dist">
                          <MapPin size={12} />
                          {distLabel}
                        </span>
                      )}
                      {fitLabel && <span className="cabBadge">{fitLabel}</span>}
                    </div>
                    <p className="cabRecBody">{rec.highlights}</p>
                  </div>

                  <div className="cabRecActions">
                    {hasCoord && research.anchor && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => void computeRoute(rec, travelMode)}
                      >
                        <Route size={13} />
                        {local("Route on map", "地图路线")}
                      </button>
                    )}
                    {rec.sourceUrl && isSafeExternalHref(rec.sourceUrl) && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void openGuideReader(rec.sourceUrl!, rec.sourceTitle || rec.name)
                        }
                      >
                        <BookOpen size={13} />
                        {local("Read guide", "读攻略")}
                      </button>
                    )}
                    {rec.sourceUrl && isSafeExternalHref(rec.sourceUrl) && (
                      <a
                        href={rec.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="secondary"
                        style={{ textDecoration: "none" }}
                      >
                        <ExternalLink size={13} />
                        {local("Source", "原文")}
                      </a>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* 2b. Inline 0-Token Ad-Free Guide Reader */}
      {readerOpenUrl && (
        <div className="cabReaderPanel" data-cross-app-reader="">
          <div className="cabSectionHead">
            <strong style={{ fontSize: 15 }}>
              {activeArticle?.title || readerTitle}
            </strong>
            <div style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
              {isSafeExternalHref(readerOpenUrl) && (
                <a
                  href={readerOpenUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 4 }}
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
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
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

      {/* 3. Interactive Map with Anchor + Recommended Venues & 0-Token Route Drilldown */}
      {research.anchor && geocodedVenues.length > 0 && (
        <div className="cabMapPanel">
          <div className="cabSectionHead">
            <h2>
              <MapPin size={16} color="#11816a" />
              {local("Locations & Route Around ", "周边位置与路线 · ")}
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
            venues={geocodedVenues}
            selectedId={selectedVenueId}
            route={route}
            onSelectVenue={(v) => void computeRoute(v, travelMode)}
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
                  {research.anchor.label} → {selectedVenue.name}
                </strong>
                {" · "}
                {formatDistanceLabel(route.distanceMeters)} ·{" "}
                {formatDurationLabel(route.durationSeconds)}
              </span>
            ) : (
              <span style={{ color: "var(--sub)" }}>
                {local(
                  "Click any map pin or “Route on map” to view route distance & duration.",
                  "点击地图标记或卡片中的「地图路线」即可查看真实距离与路线。",
                )}
              </span>
            )}
            {selectedVenue &&
              typeof selectedVenue.lat === "number" &&
              typeof selectedVenue.lng === "number" && (
                <a
                  href={`https://uri.amap.com/marker?position=${selectedVenue.lng},${selectedVenue.lat}&name=${encodeURIComponent(selectedVenue.name)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 4 }}
                >
                  {local("Open in AMap", "高德地图查看")}
                  <ExternalLink size={12} />
                </a>
              )}
          </div>
        </div>
      )}

      {/* 4. Lightweight Provenance Footer */}
      {(activeSources.length > 0 || research.guides.length > 0) && (
        <footer className="cabProvenance" data-cross-app-provenance="">
          <span>
            {local("Sources:", "数据来源：")}{" "}
            {activeSources.map((s) => (isZh ? s.labelZh : s.label)).join(" · ")}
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
