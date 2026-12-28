import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ChevronDown,
  ChevronUp,
  CloudSun,
  Columns2,
  Compass,
  Droplets,
  ExternalLink,
  MapPin,
  Send,
  Sparkles,
  Star,
  Wind,
  X,
} from "lucide-react";
import { lang, local } from "./i18n.ts";
import type {
  CrossAppPrefetchedData,
  PAppComposition,
  PAppInteractionState,
  PAppScenarioPick,
  PAppTravelMode,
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
  isSafeExternalHref,
  planRouteZeroToken,
  readArticleZeroToken,
} from "./pluginClient.ts";
import { readChoices, resolveDefaults } from "./uiChoices.ts";
import { smartTruncate } from "./smartTruncate.ts";
import { dedupeCardTags, isPromptEchoText } from "./pappMedia.ts";
import { PAppRouteBar } from "./PAppRouteBar.tsx";
import { CrossAppMapCanvas } from "./CrossAppMapCanvas.tsx";
import {
  CrossAppCompareScreen,
  CrossAppDetailScreen,
  CrossAppReaderScreen,
  CrossAppRouteScreen,
} from "./CrossAppBriefingScreens.tsx";
import "./crossAppBriefing.css";

const PAppCompositionView = lazy(() =>
  import("./PAppComponentBlocks.tsx").then((m) => ({
    default: m.PAppCompositionView,
  })),
);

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

  // R67 Answer-First: always present 100% of curated answer items on initial delivery
  // (zero auto-filtering or portal filter chrome hiding valid answers).
  const visibleItems = useMemo(() => {
    if (interaction.sortBy === "distance" && hasDistances) {
      return allItems.slice().sort((a, b) => {
        const da = typeof a.distanceKm === "number" ? a.distanceKm : 9999;
        const db = typeof b.distanceKm === "number" ? b.distanceKm : 9999;
        return da - db;
      });
    }
    return allItems;
  }, [allItems, interaction.sortBy, hasDistances]);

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

  const openCompareScreen = useCallback(
    (explicitIds?: string[]) => {
      const ids =
        explicitIds && explicitIds.length >= 2
          ? explicitIds
          : interactionRef.current.shortlistedIds.length >= 2
            ? interactionRef.current.shortlistedIds
            : visibleItems.slice(0, 4).map((x) => x.id);
      if (ids.length < 2) return;
      pushScreen({
        kind: "compare",
        itemIds: ids,
        title: local(`Compare (${ids.length})`, `方案对比 (${ids.length})`),
      });
    },
    [pushScreen, visibleItems],
  );

  const handleSelectScenario = useCallback(
    (pick: PAppScenarioPick | null) => {
      updateInteraction((prev) => ({
        ...prev,
        activeScenarioLabel: pick ? pick.scenarioLabel : null,
        activeScenarioItemId: pick ? pick.entityId : null,
      }));
    },
    [updateInteraction],
  );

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

  const dismissPaFeedback = () => {
    updateInteraction((prev) => {
      const next = { ...prev };
      delete next.lastPaActionSummary;
      return next;
    });
  };

  const rawTakeaway = isZh ? research.takeawayZh : research.takeawayEn;
  const takeaway =
    rawTakeaway && !isPromptEchoText(rawTakeaway, research.query)
      ? rawTakeaway
      : undefined;
  const headline =
    research.headline ||
    research.anchor?.displayName ||
    weather?.city ||
    local("Interactive Picks", "实时综合推荐");
  const activeSources = research.sources.filter((s) => s.status !== "skipped");
  const shortlistCount = interaction.shortlistedIds.length;
  const hasExplicitComposition = Boolean(
    research.composition && research.composition.blocks.length > 0,
  );
  const effectiveComposition: PAppComposition | undefined = useMemo(() => {
    if (!hasExplicitComposition || !research.composition) return undefined;
    const base = research.composition;
    const hasMapBlock = base.blocks.some((b) => b.type === "spatial-map");
    if (research.anchor && geocodedAll.length > 0 && !hasMapBlock) {
      return {
        ...base,
        layoutTopology: "split-explorer",
        blocks: [...base.blocks, { type: "spatial-map", id: "map-auto" }],
      };
    }
    return base;
  }, [
    hasExplicitComposition,
    research.composition,
    research.anchor,
    geocodedAll.length,
  ]);
  const showSplitMap = Boolean(research.anchor) && geocodedAll.length > 0;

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

    return (
      <article
        key={rec.id}
        className={
          "cabRecCard" +
          (isSelected ? " active" : "") +
          (isStarred ? " starred" : "")
        }
        data-rec-id={rec.id}
        tabIndex={0}
        onMouseEnter={() => setHoveredId(rec.id)}
        onMouseLeave={() =>
          setHoveredId((cur) => (cur === rec.id ? undefined : cur))
        }
        onFocus={() => setHoveredId(rec.id)}
        onBlur={() => setHoveredId((cur) => (cur === rec.id ? undefined : cur))}
        onClick={() => openDetailScreen(rec)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openDetailScreen(rec);
          }
        }}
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
                <Star size={14} fill={isStarred ? "currentColor" : "none"} />
              </button>
            </div>
          </div>

          {(distLabel || fitLabel) && (
            <div className="cabBadgeRow">
              {distLabel && (
                <span className="cabBadge dist">
                  <MapPin size={11.5} />
                  {distLabel}
                </span>
              )}
              {fitLabel && <span className="cabBadge fit">{fitLabel}</span>}
            </div>
          )}

          <p className="cabRecSummary">{cardSummary}</p>

          {(() => {
            const cleanTags = dedupeCardTags(rec, 2);
            return cleanTags.length > 0 ? (
              <div className="cabTagRow">
                {cleanTags.map((tag) => (
                  <span key={tag} className="cabMicroTag">
                    #{tag}
                  </span>
                ))}
              </div>
            ) : null;
          })()}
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
            {local("Map · ", "位置分布 · ")}
            {research.anchor.label}
          </h2>
        </div>

        <CrossAppMapCanvas
          anchor={research.anchor}
          venues={mapVenues}
          selectedId={activeRouteItemId}
          hoveredId={hoveredId}
          shortlistedIds={interaction.shortlistedIds}
          onSelectVenue={(v) => openDetailScreen(v)}
          onHoverVenue={setHoveredId}
        />
      </div>
    );
  };

  // Only surface compact shortlist actions when the user has explicitly starred >= 2 items
  const shortlistBarNode =
    shortlistCount >= 2 ? (
      <div className="cabShortlistBar" data-papp-shortlist-bar="true">
        <span>
          <Compass size={14} color="#11816a" />
          {isZh
            ? `已收藏 ${shortlistCount} 项，可并排对比或让 PA 进一步编排`
            : `${shortlistCount} shortlisted — compare side by side or ask PA to plan`}
        </span>
        <div className="cabShortlistBarBtns">
          <button
            type="button"
            className="primary cabActionBtn"
            data-papp-open-compare=""
            onClick={() => openCompareScreen()}
          >
            <Columns2 size={13} />
            {local(
              `Compare (${shortlistCount}) →`,
              `并排对比 (${shortlistCount}) →`,
            )}
          </button>
          {onAskPa && (
            <button
              type="button"
              className="secondary cabActionBtn"
              onClick={() =>
                onAskPa(
                  isZh
                    ? "按我已选的候选项目，帮我规划一个顺路的安排并更新顶部建议"
                    : "Plan an efficient arrangement from my shortlisted picks and update the summary",
                )
              }
            >
              <Send size={12.5} />
              {local("Ask PA to plan", "让 PA 按已选安排")}
            </button>
          )}
        </div>
      </div>
    ) : null;

  return (
    <section
      className={"cabRoot" + (effectiveDensity === "compact" ? " compact" : "")}
      data-cross-app-briefing="true"
      data-papp-view-mode={interaction.viewMode}
      data-papp-density={effectiveDensity}
      data-papp-active-screen={activeRouteEntry.kind}
      data-papp-mood={effectiveComposition?.moodPalette ?? "forest-sage"}
      data-papp-topology={effectiveComposition?.layoutTopology ?? "bento-mosaic"}
      aria-label={local(
        "Interactive PApp summary & recommendations",
        "互动轻应用实时概览与推荐",
      )}
    >
      {/* Sleek Intra-PApp Route Bar (hidden on Home when neither Back nor Forward is available) */}
      {(activeRouteEntry.kind !== "home" || canBack || canForward) && (
        <PAppRouteBar
          breadcrumbs={crumbs}
          canGoBack={canBack}
          canGoForward={canForward}
          onBack={() => {
            handleGoBack();
          }}
          onForward={() => {
            handleGoForward();
          }}
          onBreadcrumb={handleJumpBreadcrumb}
        />
      )}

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
        /* Screen 1: Composable PApp Home Screen (8 Block Templates + 5 Moods + 5 Topologies) */
        <div className="cabHomeScreen" data-papp-screen="home">
          {effectiveComposition ? (
            <Suspense fallback={null}>
              <PAppCompositionView
                composition={effectiveComposition}
                research={research}
                headline={headline}
                isZh={isZh}
                weatherDayKey={weatherDayKey}
                onWeatherDayKeyChange={setWeatherDayKey}
                allItems={allItems}
                visibleItems={visibleItems}
                geocodedAll={geocodedAll}
                visibleGeocoded={visibleGeocoded}
                activeRouteItemId={activeRouteItemId}
                detailItemId={detailItem?.id}
                hoveredId={hoveredId}
                shortlistedIds={interaction.shortlistedIds}
                activeScenarioLabel={interaction.activeScenarioLabel ?? null}
                activeScenarioItemId={interaction.activeScenarioItemId ?? null}
                shortlistBarNode={shortlistBarNode}
                onHover={setHoveredId}
                onToggleShortlist={toggleShortlist}
                onOpenDetail={openDetailScreen}
                onSelectScenario={handleSelectScenario}
                onOpenCompare={openCompareScreen}
              />
            </Suspense>
          ) : (
            <>
              {(weather || takeaway || research.anchor) && (
                <div
                  className="cabHeroCard"
                  {...(weather ? { "data-cross-app-weather": "" } : {})}
                >
                  <div className="cabHeroTop">
                    <div className="cabHeroLead">
                      <div className="cabHeroTitleRow">
                        <strong className="cabHeroTitle">
                          <Sparkles size={15} color="#11816a" />
                          {headline}
                        </strong>
                        {!weather && research.anchor && (
                          <span className="cabBadge dist">
                            <MapPin size={11.5} />
                            {research.anchor.displayName}
                          </span>
                        )}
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

              {shortlistBarNode}

              {allItems.length > 0 && (
                <div className={showSplitMap ? "cabSplitLayout" : "cabMainStack"}>
                  <div className="cabCardsPane">
                    <div
                      className={
                        "cabRecGrid" + (showSplitMap ? " singleCol" : "")
                      }
                      data-cross-app-recommendations=""
                    >
                      {visibleItems.map((rec, idx) => renderCard(rec, idx))}
                    </div>
                  </div>

                  {showSplitMap && (
                    <div className="cabMapStickyPane">{renderSplitMapPanel()}</div>
                  )}
                </div>
              )}
            </>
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
                        {smartTruncate(g.title, 32)}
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
