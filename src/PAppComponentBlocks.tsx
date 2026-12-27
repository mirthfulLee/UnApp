import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BookOpen,
  Calculator,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CloudSun,
  Compass,
  Droplets,
  Filter,
  ListChecks,
  MapPin,
  Minus,
  Plus,
  Scale,
  Sparkles,
  Star,
  Wind,
} from "lucide-react";
import { local } from "./i18n.ts";
import type {
  CrossAppPrefetchedData,
  PAppAccordionGuideBlock,
  PAppComparisonArenaBlock,
  PAppComponentBlock,
  PAppComposition,
  PAppHeroSpotlightBlock,
  PAppInteractiveChecklistBlock,
  PAppMetricBentoBlock,
  PAppSpatialMapBlock,
  PAppStepTimelineBlock,
  PAppVisualCardCatalogBlock,
  ResearchAnchor,
  ResearchVenueRecommendation,
} from "./crossAppResearchTypes.ts";
import type { WeatherForecastResult } from "./servicePluginTypes.ts";
import { sanitizeCardMicroCopy } from "./pappContract.ts";
import {
  dedupeCardTags,
  isAcceptableLoadedImage,
  isPromptEchoText,
  resolvePAppMediaUrl,
} from "./pappMedia.ts";
import { renderRichInlineMarkdown } from "./SafeMarkdown.tsx";
import { CrossAppMapCanvas } from "./CrossAppMapCanvas.tsx";
import "./pappComponentBlocks.css";

function useOptionalPhoto(imageUrl?: string) {
  const resolved = useMemo(() => resolvePAppMediaUrl(imageUrl), [imageUrl]);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setDismissed(false);
  }, [resolved]);

  return {
    resolved,
    visible: Boolean(resolved && !dismissed),
    dismiss: () => setDismissed(true),
  };
}

export function PAppCardMedia({
  imageUrl,
  title,
  category,
  pinIndex,
  isStarred,
  compact,
  onToggleShortlist,
  recId,
  onVisibilityChange,
}: {
  imageUrl?: string;
  title: string;
  category?: string;
  pinIndex?: number;
  isStarred?: boolean;
  compact?: boolean;
  onToggleShortlist?: () => void;
  recId?: string;
  onVisibilityChange?: (visible: boolean) => void;
}) {
  const { resolved, visible, dismiss } = useOptionalPhoto(imageUrl);

  useEffect(() => {
    onVisibilityChange?.(visible);
  }, [visible, onVisibilityChange]);

  if (!visible || !resolved) return null;

  return (
    <div className={"pappCardMedia" + (compact ? " compact" : "")}>
      <img
        src={resolved}
        alt={title}
        loading="lazy"
        decoding="async"
        className="pappCardImg"
        data-papp-card-img="true"
        onError={dismiss}
        onLoad={(e) => {
          if (!isAcceptableLoadedImage(e.currentTarget)) {
            dismiss();
          }
        }}
      />

      {!compact && (
        <div className="pappMediaOverlay">
          <div className="pappMediaTopLeft">
            {typeof pinIndex === "number" && (
              <span className="pappMediaPinBadge">{pinIndex}</span>
            )}
          </div>
          <div className="pappMediaTopRight">
            {category && <span className="pappMediaCatPill">{category}</span>}
            {onToggleShortlist && recId && (
              <button
                type="button"
                className={"pappMediaStarBtn" + (isStarred ? " on" : "")}
                data-papp-shortlist-toggle={recId}
                aria-pressed={Boolean(isStarred)}
                aria-label={
                  isStarred
                    ? local("Remove from shortlist", "移出候选")
                    : local("Add to shortlist", "加入候选")
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleShortlist();
                }}
              >
                <Star size={14} fill={isStarred ? "currentColor" : "none"} />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function PAppVisualCard({
  rec,
  idx,
  isZh,
  isSelected,
  isStarred,
  featured,
  gallery,
  onHover,
  onToggleShortlist,
  onOpenDetail,
}: {
  rec: ResearchVenueRecommendation;
  idx: number;
  isZh: boolean;
  isSelected: boolean;
  isStarred: boolean;
  featured?: boolean;
  gallery?: boolean;
  onHover: (id: string | undefined) => void;
  onToggleShortlist: (itemId: string) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
}) {
  const title = rec.title || rec.name;
  const distLabel = isZh ? rec.proximityLabelZh : rec.proximityLabelEn;
  const fitLabel = rec.contextFit || (isZh ? rec.weatherFitZh : rec.weatherFitEn);
  const hasCoord = typeof rec.lat === "number" && typeof rec.lng === "number";
  const cardSummary = sanitizeCardMicroCopy(rec.summary || rec.highlights || "", title);
  const cleanTags = useMemo(() => dedupeCardTags(rec, 2), [rec]);
  const [hasVisiblePhoto, setHasVisiblePhoto] = useState(() =>
    Boolean(resolvePAppMediaUrl(rec.imageUrl)),
  );

  return (
    <article
      className={
        "cabRecCard pappVisualCard" +
        (hasVisiblePhoto ? " hasMedia" : " noMedia") +
        (featured && hasVisiblePhoto ? " featured" : "") +
        (gallery ? " gallery" : "") +
        (isSelected ? " active" : "") +
        (isStarred ? " starred" : "")
      }
      data-rec-id={rec.id}
      tabIndex={0}
      onMouseEnter={() => onHover(rec.id)}
      onMouseLeave={() => onHover(undefined)}
      onFocus={() => onHover(rec.id)}
      onBlur={() => onHover(undefined)}
      onClick={() => onOpenDetail(rec)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenDetail(rec);
        }
      }}
    >
      <PAppCardMedia
        imageUrl={rec.imageUrl}
        title={title}
        category={rec.category}
        pinIndex={hasCoord ? idx + 1 : undefined}
        isStarred={isStarred}
        recId={rec.id}
        onToggleShortlist={() => onToggleShortlist(rec.id)}
        onVisibilityChange={setHasVisiblePhoto}
      />

      <div className="pappVisualCardBody">
        <div className="cabRecContent">
          <div className="pappCardTitleRow">
            <div className="cabRecTitleMain">
              {!hasVisiblePhoto && hasCoord && (
                <span className="cabPinIndex">{idx + 1}</span>
              )}
              <h3>{title}</h3>
            </div>
            {!hasVisiblePhoto && (
              <div className="cabRecTitleRight">
                {rec.category && <span className="cabBadge cat">{rec.category}</span>}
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
                    onToggleShortlist(rec.id);
                  }}
                >
                  <Star size={14} fill={isStarred ? "currentColor" : "none"} />
                </button>
              </div>
            )}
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

          {cardSummary && <p className="cabRecSummary">{cardSummary}</p>}

          {rec.scoreMetrics && rec.scoreMetrics.length > 0 && (
            <div className="pappCardScoreBars">
              {rec.scoreMetrics.slice(0, 2).map((sm) => {
                const max = sm.maxScore && sm.maxScore > 0 ? sm.maxScore : 100;
                const pct = Math.max(4, Math.min(100, Math.round((sm.score / max) * 100)));
                return (
                  <div key={sm.label} className="pappMiniBarRow">
                    <span className="pappMiniBarLabel">{sm.label}</span>
                    <div className="pappMiniBarTrack">
                      <div className="pappMiniBarFill" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="pappMiniBarVal">
                      {sm.valueLabel || `${sm.score}`}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {cleanTags.length > 0 && (
            <div className="cabTagRow">
              {cleanTags.map((tag) => (
                <span key={tag} className="cabMicroTag">
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

function HeroSpotlightView({
  block,
  headline,
  rawQuery,
  anchor,
  weather,
  weatherDayKey,
  onWeatherDayKeyChange,
  isZh,
}: {
  block: PAppHeroSpotlightBlock;
  headline: string;
  rawQuery: string;
  anchor?: ResearchAnchor;
  weather?: WeatherForecastResult;
  weatherDayKey: "today" | "tomorrow";
  onWeatherDayKeyChange: (k: "today" | "tomorrow") => void;
  isZh: boolean;
}) {
  const [weatherExpanded, setWeatherExpanded] = useState(false);
  const {
    resolved: resolvedCover,
    visible: showPhotoBackdrop,
    dismiss: dismissCover,
  } = useOptionalPhoto(block.coverImageUrl);
  const targetDay = useMemo(() => {
    if (!weather) return undefined;
    return weatherDayKey === "tomorrow"
      ? weather.tomorrow ?? weather.daily[1] ?? weather.today ?? weather.daily[0]
      : weather.today ?? weather.daily[0];
  }, [weather, weatherDayKey]);

  const title = block.title || headline;
  const insight = !isPromptEchoText(block.insight, rawQuery) ? block.insight : "";

  return (
    <section
      className={"pappHeroSpotlight" + (showPhotoBackdrop ? " hasBackdrop" : "")}
      data-papp-block="hero-spotlight"
      {...(weather ? { "data-cross-app-weather": "" } : {})}
    >
      {showPhotoBackdrop && resolvedCover && (
        <div className="pappHeroBackdrop" aria-hidden="true">
          <img
            src={resolvedCover}
            alt=""
            onError={dismissCover}
            onLoad={(e) => {
              if (!isAcceptableLoadedImage(e.currentTarget)) {
                dismissCover();
              }
            }}
          />
          <div className="pappHeroScrim" />
        </div>
      )}

      <div className="pappHeroInner">
        <div className="pappHeroMain">
          <div className="pappHeroHeaderRow">
            <h2 className="pappHeroHeading">
              <Sparkles size={16} className="pappAccentIcon" />
              <span>{title}</span>
            </h2>
            {!weather && anchor && (
              <span className="pappHeroAnchorPill">
                <MapPin size={11.5} />
                {anchor.displayName}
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
                  className={"cabDayBtn" + (weatherDayKey === "today" ? " on" : "")}
                  onClick={() => onWeatherDayKeyChange("today")}
                >
                  {local("Today", "今日")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={weatherDayKey === "tomorrow"}
                  className={"cabDayBtn" + (weatherDayKey === "tomorrow" ? " on" : "")}
                  onClick={() => onWeatherDayKeyChange("tomorrow")}
                >
                  {local("Tomorrow", "明日")}
                </button>
              </div>
            )}
          </div>

          {insight && <p className="pappHeroInsight">{insight}</p>}

          {block.chips && block.chips.length > 0 && (
            <div className="pappHeroChips">
              {block.chips.slice(0, 3).map((chip, i) => (
                <span
                  key={`${chip.label}-${i}`}
                  className={`pappHeroChip tone-${chip.tone ?? "neutral"}`}
                >
                  <small>{chip.label}</small>
                  <strong>{chip.value}</strong>
                </span>
              ))}
            </div>
          )}
        </div>

        {weather && targetDay && (
          <div className="cabWeatherPill pappHeroWeather">
            <CloudSun size={21} className="pappAccentIcon" />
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
              {weatherExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
          </div>
        )}
      </div>

      {weather && targetDay && (
        <div className="cabWeatherMeta pappHeroWeatherMeta">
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
          {(isZh ? targetDay.comfortHintZh : targetDay.comfortHintEn) && (
            <span className="cabComfortInline">
              {isZh ? targetDay.comfortHintZh : targetDay.comfortHintEn}
            </span>
          )}
        </div>
      )}

      {weatherExpanded && weather?.daily && weather.daily.length > 0 && (
        <div className="cabWeatherForecastStrip pappHeroForecast">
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
    </section>
  );
}

function MetricBentoView({ block }: { block: PAppMetricBentoBlock }) {
  return (
    <section className="pappBlockSection pappMetricBento" data-papp-block="metric-bento">
      {block.title && (
        <header className="pappBlockHeader">
          <h3>{block.title}</h3>
        </header>
      )}
      <div className="pappMetricGrid">
        {block.metrics.slice(0, 4).map((m, idx) => {
          const hasRatio = typeof m.ratio === "number" && Number.isFinite(m.ratio);
          const pct = hasRatio
            ? Math.max(0, Math.min(100, Math.round((m.ratio ?? 0) * 100)))
            : 0;
          const radius = 16;
          const circ = 2 * Math.PI * radius;
          const dashOffset = circ * (1 - pct / 100);

          return (
            <div
              key={`${m.label}-${idx}`}
              className={`pappMetricTile tone-${m.tone ?? "neutral"}`}
              data-metric-tile=""
            >
              <div className="pappMetricTop">
                <div className="pappMetricText">
                  <span className="pappMetricLabel">{m.label}</span>
                  <strong className="pappMetricValue">{m.value}</strong>
                  {m.rangeLabel && (
                    <small className="pappMetricRange">{m.rangeLabel}</small>
                  )}
                </div>
                {hasRatio && (
                  <svg
                    className="pappMetricRing"
                    viewBox="0 0 42 42"
                    aria-hidden="true"
                  >
                    <circle
                      cx="21"
                      cy="21"
                      r={radius}
                      className="pappRingTrack"
                    />
                    <circle
                      cx="21"
                      cy="21"
                      r={radius}
                      className="pappRingFill"
                      strokeDasharray={circ}
                      strokeDashoffset={dashOffset}
                      transform="rotate(-90 21 21)"
                    />
                    <text x="21" y="24" textAnchor="middle" className="pappRingPct">
                      {pct}%
                    </text>
                  </svg>
                )}
              </div>
              {hasRatio && (
                <div className="pappMetricBarTrack" aria-hidden="true">
                  <div
                    className="pappMetricBarFill"
                    style={{ width: `${Math.max(4, pct)}%` }}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ComparisonArenaView({
  block,
  allItems,
  shortlistedIds,
  onToggleShortlist,
  onOpenDetail,
}: {
  block: PAppComparisonArenaBlock;
  allItems: readonly ResearchVenueRecommendation[];
  shortlistedIds: readonly string[];
  onToggleShortlist: (itemId: string) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
}) {
  const candidates = useMemo(() => {
    if (block.itemIds?.length) {
      const matched = block.itemIds
        .map((id) => allItems.find((x) => x.id === id))
        .filter((x): x is ResearchVenueRecommendation => Boolean(x));
      if (matched.length >= 2) return matched;
    }
    return allItems.slice(0, 4);
  }, [block.itemIds, allItems]);

  const metricLabels = useMemo(() => {
    const names = new Set<string>();
    for (const c of candidates) {
      for (const sm of c.scoreMetrics ?? []) {
        if (sm.label) names.add(sm.label);
      }
    }
    return Array.from(names).slice(0, 4);
  }, [candidates]);

  if (candidates.length === 0) return null;

  return (
    <section
      className="pappBlockSection pappArenaBlock"
      data-papp-block="comparison-arena"
    >
      <header className="pappBlockHeader">
        <h3>
          <Scale size={15} className="pappAccentIcon" />
          <span>{block.title || local("Head-to-Head Comparison", "多维横向对比")}</span>
        </h3>
      </header>

      <div className="pappArenaScroll">
        <table className="pappArenaTable">
          <thead>
            <tr>
              <th className="pappArenaDimCol">
                {local("Dimension", "对比维度")}
              </th>
              {candidates.map((cand) => {
                const title = cand.title || cand.name;
                const isStarred = shortlistedIds.includes(cand.id);
                return (
                  <th key={cand.id} className="pappArenaCandCol">
                    <div
                      className="pappArenaCandHead"
                      data-arena-candidate={cand.id}
                      onClick={() => onOpenDetail(cand)}
                    >
                      <PAppCardMedia
                        imageUrl={cand.imageUrl}
                        title={title}
                        compact
                      />
                      <div className="pappArenaCandInfo">
                        <div className="pappArenaCandTop">
                          <strong>{title}</strong>
                          <button
                            type="button"
                            className={"cabStarBtn" + (isStarred ? " on" : "")}
                            data-papp-shortlist-toggle={cand.id}
                            aria-pressed={isStarred}
                            aria-label={
                              isStarred
                                ? local("Remove from shortlist", "移出候选")
                                : local("Add to shortlist", "加入候选")
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleShortlist(cand.id);
                            }}
                          >
                            <Star
                              size={13.5}
                              fill={isStarred ? "currentColor" : "none"}
                            />
                          </button>
                        </div>
                        <span className="pappArenaCandCat">{cand.category}</span>
                      </div>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {block.dimensions.map((dim, rIdx) => (
              <tr key={`${dim.label}-${rIdx}`}>
                <th scope="row" className="pappArenaDimLabel">
                  {dim.label}
                </th>
                {candidates.map((cand) => (
                  <td key={cand.id} className="pappArenaCell">
                    {dim.valuesByItemId[cand.id] || "—"}
                  </td>
                ))}
              </tr>
            ))}

            {metricLabels.map((mLabel) => (
              <tr key={`score-${mLabel}`} className="pappArenaScoreRow">
                <th scope="row" className="pappArenaDimLabel">
                  {mLabel}
                </th>
                {candidates.map((cand) => {
                  const found = cand.scoreMetrics?.find((s) => s.label === mLabel);
                  if (!found) {
                    return (
                      <td key={cand.id} className="pappArenaCell">
                        —
                      </td>
                    );
                  }
                  const max =
                    found.maxScore && found.maxScore > 0 ? found.maxScore : 100;
                  const pct = Math.max(
                    6,
                    Math.min(100, Math.round((found.score / max) * 100)),
                  );
                  return (
                    <td key={cand.id} className="pappArenaCell">
                      <div className="pappArenaScoreBar">
                        <div className="pappMiniBarTrack">
                          <div
                            className="pappMiniBarFill"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <strong>{found.valueLabel || `${found.score}`}</strong>
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {block.verdict && (
        <div className="pappArenaVerdict" data-arena-verdict="">
          <Sparkles size={14} className="pappAccentIcon" />
          <span>{block.verdict}</span>
        </div>
      )}
    </section>
  );
}

function StepTimelineView({
  block,
  allItems,
  onFocusItem,
  onOpenDetail,
}: {
  block: PAppStepTimelineBlock;
  allItems: readonly ResearchVenueRecommendation[];
  onFocusItem: (itemId: string) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
}) {
  const itemById = useMemo(
    () => new Map(allItems.map((it) => [it.id, it])),
    [allItems],
  );

  return (
    <section
      className="pappBlockSection pappTimelineBlock"
      data-papp-block="step-timeline"
    >
      {block.title && (
        <header className="pappBlockHeader">
          <h3>
            <Compass size={15} className="pappAccentIcon" />
            <span>{block.title}</span>
          </h3>
        </header>
      )}
      <ol className="pappTimelineList">
        {block.steps.map((step, idx) => {
          const linked = step.linkedItemId
            ? itemById.get(step.linkedItemId)
            : undefined;
          return (
            <li
              key={`${step.stepLabel}-${idx}`}
              className={"pappTimelineStep" + (linked ? " linked" : "")}
              data-timeline-step={idx}
              onClick={() => {
                if (linked) onFocusItem(linked.id);
              }}
            >
              <div className="pappTimelineRail" aria-hidden="true">
                <span className="pappTimelineNode">{idx + 1}</span>
                {idx < block.steps.length - 1 && <span className="pappTimelineLine" />}
              </div>
              <div className="pappTimelineBody">
                <div className="pappTimelineTop">
                  <span className="pappTimelineStepLabel">{step.stepLabel}</span>
                  <h4>{step.title}</h4>
                </div>
                <p>{step.detail}</p>
                {linked && (
                  <button
                    type="button"
                    className="pappTimelineLinkBtn"
                    data-timeline-open-item={linked.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenDetail(linked);
                    }}
                  >
                    <span>{linked.title || linked.name}</span>
                    <ChevronRight size={13} />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function InteractiveChecklistView({
  block,
  activeFilterLabels,
  onToggleFilterLabel,
  onResetFilters,
}: {
  block: PAppInteractiveChecklistBlock;
  activeFilterLabels: readonly string[];
  onToggleFilterLabel: (label: string) => void;
  onResetFilters: () => void;
}) {
  const [checkedIds, setCheckedIds] = useState<string[]>(() =>
    block.items.filter((it) => it.defaultChecked).map((it) => it.id),
  );
  const [multiplier, setMultiplier] = useState(1);

  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  const toggleItem = (id: string) => {
    setCheckedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  if (block.mode === "filter-toggles") {
    const activeSet = new Set(activeFilterLabels);
    return (
      <section
        className="pappBlockSection pappChecklistBlock"
        data-papp-block="interactive-checklist"
        data-checklist-mode="filter-toggles"
      >
        <header className="pappBlockHeader">
          <h3>
            <Filter size={14.5} className="pappAccentIcon" />
            <span>{block.title || local("Quick Filters", "快捷筛选")}</span>
          </h3>
          {activeFilterLabels.length > 0 && (
            <button
              type="button"
              className="pappSubtleResetBtn"
              onClick={onResetFilters}
            >
              {local("Reset", "清空")}
            </button>
          )}
        </header>
        <div className="pappFilterToggleRow">
          {block.items.map((item) => {
            const on = activeSet.has(item.label);
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={on}
                data-checklist-filter={item.id}
                className={"pappFilterPill" + (on ? " on" : "")}
                onClick={() => onToggleFilterLabel(item.label)}
              >
                {on && <Check size={12.5} />}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  if (block.mode === "calculator") {
    const baseSum = block.items.reduce(
      (sum, it) => (checkedSet.has(it.id) ? sum + (it.weight ?? 1) : sum),
      0,
    );
    const total = Math.round(baseSum * multiplier * 100) / 100;

    return (
      <section
        className="pappBlockSection pappChecklistBlock"
        data-papp-block="interactive-checklist"
        data-checklist-mode="calculator"
      >
        <header className="pappBlockHeader">
          <h3>
            <Calculator size={15} className="pappAccentIcon" />
            <span>{block.title || local("Quick Estimator", "实时测算器")}</span>
          </h3>
          <div className="pappCalcStepper" aria-label={local("Multiplier", "数量调节")}>
            <button
              type="button"
              className="pappStepIconBtn"
              data-calc-dec=""
              aria-label={local("Decrease", "减少")}
              disabled={multiplier <= 1}
              onClick={() => setMultiplier((m) => Math.max(1, m - 1))}
            >
              <Minus size={13} />
            </button>
            <span className="pappCalcCount" data-calc-multiplier="">
              ×{multiplier}
            </span>
            <button
              type="button"
              className="pappStepIconBtn"
              data-calc-inc=""
              aria-label={local("Increase", "增加")}
              disabled={multiplier >= 50}
              onClick={() => setMultiplier((m) => Math.min(50, m + 1))}
            >
              <Plus size={13} />
            </button>
          </div>
        </header>

        <div className="pappChecklistItems">
          {block.items.map((item) => {
            const on = checkedSet.has(item.id);
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={on}
                data-checklist-item={item.id}
                className={"pappCheckItem" + (on ? " checked" : "")}
                onClick={() => toggleItem(item.id)}
              >
                <span className={"pappCheckBox" + (on ? " on" : "")} aria-hidden="true">
                  {on && <Check size={11.5} strokeWidth={3} />}
                </span>
                <span className="pappCheckText">
                  <strong>{item.label}</strong>
                  {item.hint && <small>{item.hint}</small>}
                </span>
                {typeof item.weight === "number" && (
                  <span className="pappCalcWeight">{item.weight}</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="pappCalcTotalBar" data-calc-total={String(total)}>
          <span>{local("Estimated total", "实时测算合计")}</span>
          <strong>{total.toLocaleString()}</strong>
        </div>
      </section>
    );
  }

  // Default: interactive checklist with live progress bar
  const doneCount = checkedIds.length;
  const totalCount = block.items.length;
  const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  return (
    <section
      className="pappBlockSection pappChecklistBlock"
      data-papp-block="interactive-checklist"
      data-checklist-mode="checklist"
    >
      <header className="pappBlockHeader">
        <h3>
          <ListChecks size={15} className="pappAccentIcon" />
          <span>{block.title || local("Checklist", "行前清单")}</span>
        </h3>
        <span className="pappProgressPill" data-checklist-progress="">
          {doneCount}/{totalCount} · {pct}%
        </span>
      </header>

      <div className="pappChecklistTrack" aria-hidden="true">
        <div className="pappChecklistFill" style={{ width: `${pct}%` }} />
      </div>

      <div className="pappChecklistItems">
        {block.items.map((item) => {
          const on = checkedSet.has(item.id);
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={on}
              data-checklist-item={item.id}
              className={"pappCheckItem" + (on ? " checked" : "")}
              onClick={() => toggleItem(item.id)}
            >
              <span className={"pappCheckBox" + (on ? " on" : "")} aria-hidden="true">
                {on && <Check size={11.5} strokeWidth={3} />}
              </span>
              <span className="pappCheckText">
                <strong>{item.label}</strong>
                {item.hint && <small>{item.hint}</small>}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function AccordionGuideView({ block }: { block: PAppAccordionGuideBlock }) {
  const [openIds, setOpenIds] = useState<string[]>(() =>
    block.sections
      .filter((s, idx) => s.defaultOpen ?? idx === 0)
      .map((s) => s.id),
  );
  const toggle = (id: string) => {
    setOpenIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <section
      className="pappBlockSection pappAccordionBlock"
      data-papp-block="accordion-guide"
    >
      {block.title && (
        <header className="pappBlockHeader">
          <h3>
            <BookOpen size={15} className="pappAccentIcon" />
            <span>{block.title}</span>
          </h3>
        </header>
      )}
      <div className="pappAccordionList">
        {block.sections.map((sec) => {
          const isOpen = openIds.includes(sec.id);
          return (
            <div
              key={sec.id}
              className={"pappAccordionItem" + (isOpen ? " open" : "")}
              data-accordion-section={sec.id}
            >
              <button
                type="button"
                className="pappAccordionTrigger"
                aria-expanded={isOpen}
                onClick={() => toggle(sec.id)}
              >
                <div className="pappAccordionHeadText">
                  <strong>{sec.heading}</strong>
                  {sec.summary && <small>{sec.summary}</small>}
                </div>
                {isOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
              {isOpen && (
                <ul className="pappAccordionBullets">
                  {sec.bullets.map((b, i) => (
                    <li key={i}>{renderRichInlineMarkdown(b)}</li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function PAppCompositionView({
  composition,
  research,
  headline,
  isZh,
  weatherDayKey,
  onWeatherDayKeyChange,
  allItems,
  visibleItems,
  geocodedAll,
  visibleGeocoded,
  activeRouteItemId,
  detailItemId,
  hoveredId,
  shortlistedIds,
  shortlistBarNode,
  onHover,
  onToggleShortlist,
  onOpenDetail,
}: {
  composition: PAppComposition;
  research: CrossAppPrefetchedData;
  headline: string;
  isZh: boolean;
  weatherDayKey: "today" | "tomorrow";
  onWeatherDayKeyChange: (k: "today" | "tomorrow") => void;
  allItems: readonly ResearchVenueRecommendation[];
  visibleItems: readonly ResearchVenueRecommendation[];
  geocodedAll: readonly ResearchVenueRecommendation[];
  visibleGeocoded: readonly ResearchVenueRecommendation[];
  activeRouteItemId?: string;
  detailItemId?: string | null;
  hoveredId?: string;
  shortlistedIds: readonly string[];
  shortlistBarNode?: ReactNode;
  onHover: (id: string | undefined) => void;
  onToggleShortlist: (itemId: string) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
}) {
  const [checklistFilters, setChecklistFilters] = useState<string[]>([]);
  const [focusedItemId, setFocusedItemId] = useState<string | undefined>();

  const toggleChecklistFilter = (label: string) => {
    setChecklistFilters((prev) =>
      prev.includes(label) ? prev.filter((x) => x !== label) : [...prev, label],
    );
  };

  const catalogFilteredItems = useMemo(() => {
    if (checklistFilters.length === 0) return visibleItems;
    const needles = checklistFilters.map((f) => f.toLowerCase());
    const matched = visibleItems.filter((item) => {
      const hay = [
        item.title,
        item.name,
        item.category,
        item.summary,
        item.highlights,
        item.contextFit,
        ...(item.tags ?? []),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return needles.some((n) => hay.includes(n));
    });
    return matched;
  }, [visibleItems, checklistFilters]);

  const effectiveSelectedId = focusedItemId ?? activeRouteItemId;

  const renderSpatialMapBlock = (block: PAppSpatialMapBlock, sticky?: boolean) => {
    if (!research.anchor || geocodedAll.length === 0) return null;
    const baseVenues = visibleGeocoded.length > 0 ? visibleGeocoded : geocodedAll;
    const mapVenues = block.itemIds?.length
      ? baseVenues.filter((v) => block.itemIds!.includes(v.id))
      : baseVenues;
    const finalVenues = mapVenues.length > 0 ? mapVenues : baseVenues;

    return (
      <section
        key={block.id}
        className={"cabMapPanel pappSpatialMapBlock" + (sticky ? " split" : "")}
        data-papp-block="spatial-map"
      >
        <div className="cabSectionHead">
          <h2>
            <MapPin size={15} className="pappAccentIcon" />
            {block.title || `${local("Map · ", "位置分布 · ")}${research.anchor.label}`}
          </h2>
        </div>

        <CrossAppMapCanvas
          anchor={research.anchor}
          venues={finalVenues}
          selectedId={effectiveSelectedId}
          hoveredId={hoveredId}
          shortlistedIds={shortlistedIds}
          defaultZoom={block.defaultZoom}
          onSelectVenue={onOpenDetail}
          onHoverVenue={onHover}
        />
      </section>
    );
  };

  const renderCatalogBlock = (
    block: PAppVisualCardCatalogBlock,
    opts?: { singleCol?: boolean; gallery?: boolean },
  ) => {
    const pool = block.itemIds?.length
      ? catalogFilteredItems.filter((it) => block.itemIds!.includes(it.id))
      : catalogFilteredItems;
    const isBentoFeatured =
      block.variant === "bento-featured" && !opts?.singleCol;
    const isShelf = block.variant === "shelf";

    return (
      <section
        key={block.id}
        className="pappCatalogSection"
        data-papp-block="visual-card-catalog"
        data-catalog-variant={block.variant}
      >
        {block.title && (
          <header className="pappBlockHeader">
            <h3>{block.title}</h3>
          </header>
        )}
        {pool.length > 0 ? (
          <div
            className={
              "cabRecGrid pappCatalogGrid" +
              (opts?.singleCol ? " singleCol" : "") +
              (isBentoFeatured ? " variant-bento" : "") +
              (isShelf ? " variant-shelf" : "") +
              (opts?.gallery ? " variant-gallery" : "")
            }
            data-cross-app-recommendations=""
          >
            {pool.map((rec, idx) => (
              <PAppVisualCard
                key={rec.id}
                rec={rec}
                idx={idx}
                isZh={isZh}
                isSelected={rec.id === effectiveSelectedId || rec.id === detailItemId}
                isStarred={shortlistedIds.includes(rec.id)}
                featured={isBentoFeatured && idx === 0 && pool.length >= 2}
                gallery={opts?.gallery}
                onHover={onHover}
                onToggleShortlist={onToggleShortlist}
                onOpenDetail={onOpenDetail}
              />
            ))}
          </div>
        ) : (
          <div className="cabEmptyState">
            <p>
              {local(
                "No items match the current selection.",
                "当前选择下暂无匹配项。",
              )}
            </p>
            <button
              type="button"
              className="secondary"
              onClick={() => setChecklistFilters([])}
            >
              {local("Show all", "显示全部")}
            </button>
          </div>
        )}
      </section>
    );
  };

  const renderGenericBlock = (
    block: PAppComponentBlock,
    opts?: { singleCol?: boolean; gallery?: boolean },
  ) => {
    switch (block.type) {
      case "hero-spotlight":
        return (
          <HeroSpotlightView
            key={block.id}
            block={block}
            headline={headline}
            rawQuery={research.query}
            anchor={research.anchor}
            weather={research.weather}
            weatherDayKey={weatherDayKey}
            onWeatherDayKeyChange={onWeatherDayKeyChange}
            isZh={isZh}
          />
        );
      case "visual-card-catalog":
        return renderCatalogBlock(block, opts);
      case "spatial-map":
        return renderSpatialMapBlock(block, false);
      case "comparison-arena":
        return (
          <ComparisonArenaView
            key={block.id}
            block={block}
            allItems={allItems}
            shortlistedIds={shortlistedIds}
            onToggleShortlist={onToggleShortlist}
            onOpenDetail={onOpenDetail}
          />
        );
      case "metric-bento":
        return <MetricBentoView key={block.id} block={block} />;
      case "step-timeline":
        return (
          <StepTimelineView
            key={block.id}
            block={block}
            allItems={allItems}
            onFocusItem={(id) => {
              setFocusedItemId(id);
              onHover(id);
            }}
            onOpenDetail={onOpenDetail}
          />
        );
      case "interactive-checklist":
        // R66/R67: suppress filter-toggles chrome on compact answer sets (<= 6 items)
        if (block.mode === "filter-toggles" && allItems.length <= 6) {
          return null;
        }
        return (
          <InteractiveChecklistView
            key={block.id}
            block={block}
            activeFilterLabels={checklistFilters}
            onToggleFilterLabel={toggleChecklistFilter}
            onResetFilters={() => setChecklistFilters([])}
          />
        );
      case "accordion-guide":
        return <AccordionGuideView key={block.id} block={block} />;
    }
  };

  const heroBlock = composition.blocks.find(
    (b): b is PAppHeroSpotlightBlock => b.type === "hero-spotlight",
  );
  const mapBlock = composition.blocks.find(
    (b): b is PAppSpatialMapBlock => b.type === "spatial-map",
  );
  const nonHeroBlocks = composition.blocks.filter(
    (b) => b.type !== "hero-spotlight",
  );

  // Topology 1: split-explorer (wide-screen left component stream + right sticky synced map)
  if (
    composition.layoutTopology === "split-explorer" &&
    mapBlock &&
    research.anchor &&
    geocodedAll.length > 0
  ) {
    const leftBlocks = nonHeroBlocks.filter((b) => b.type !== "spatial-map");
    return (
      <div className="pappTopoContainer pappTopoSplit">
        {heroBlock && renderGenericBlock(heroBlock)}
        {shortlistBarNode}
        <div className="cabSplitLayout pappSplitWorkbench">
          <div className="cabCardsPane pappSplitLeft">
            {leftBlocks.map((b) =>
              renderGenericBlock(b, { singleCol: b.type === "visual-card-catalog" }),
            )}
          </div>
          <div className="cabMapStickyPane pappSplitRight">
            {renderSpatialMapBlock(mapBlock, true)}
          </div>
        </div>
      </div>
    );
  }

  // Topology 2: bento-mosaic (asymmetric modern Bento grid)
  if (composition.layoutTopology === "bento-mosaic") {
    const topAuxBlocks = nonHeroBlocks.filter(
      (b) => b.type === "metric-bento" || b.type === "interactive-checklist",
    );
    const remainingBlocks = nonHeroBlocks.filter(
      (b) => b.type !== "metric-bento" && b.type !== "interactive-checklist",
    );
    return (
      <div className="pappTopoContainer pappTopoBento">
        {heroBlock && renderGenericBlock(heroBlock)}
        {topAuxBlocks.length > 0 && (
          <div
            className={
              "pappBentoAuxRow" + (topAuxBlocks.length >= 2 ? " twoCol" : "")
            }
          >
            {topAuxBlocks.map((b) => renderGenericBlock(b))}
          </div>
        )}
        {shortlistBarNode}
        {remainingBlocks.map((b) => renderGenericBlock(b))}
      </div>
    );
  }

  // Topology 3: comparison-arena (PK arena promoted to main stage)
  if (composition.layoutTopology === "comparison-arena") {
    const arenaBlocks = nonHeroBlocks.filter((b) => b.type === "comparison-arena");
    const metricBlocks = nonHeroBlocks.filter((b) => b.type === "metric-bento");
    const restBlocks = nonHeroBlocks.filter(
      (b) => b.type !== "comparison-arena" && b.type !== "metric-bento",
    );
    return (
      <div className="pappTopoContainer pappTopoArena">
        {heroBlock && renderGenericBlock(heroBlock)}
        {arenaBlocks.map((b) => renderGenericBlock(b))}
        {metricBlocks.map((b) => renderGenericBlock(b))}
        {shortlistBarNode}
        {restBlocks.map((b) => renderGenericBlock(b))}
      </div>
    );
  }

  // Topology 4: magazine-gallery (spacious editorial visual gallery)
  if (composition.layoutTopology === "magazine-gallery") {
    return (
      <div className="pappTopoContainer pappTopoGallery">
        {heroBlock && renderGenericBlock(heroBlock)}
        {shortlistBarNode}
        {nonHeroBlocks.map((b) => renderGenericBlock(b, { gallery: true }))}
      </div>
    );
  }

  // Topology 5: journey-timeline (route/step narrative paired with map or checklist)
  const timelineBlocks = nonHeroBlocks.filter((b) => b.type === "step-timeline");
  const companionBlock =
    mapBlock && research.anchor && geocodedAll.length > 0
      ? mapBlock
      : nonHeroBlocks.find((b) => b.type === "interactive-checklist");
  const restJourneyBlocks = nonHeroBlocks.filter(
    (b) => b.type !== "step-timeline" && b !== companionBlock,
  );

  return (
    <div className="pappTopoContainer pappTopoJourney">
      {heroBlock && renderGenericBlock(heroBlock)}
      {(timelineBlocks.length > 0 || companionBlock) && (
        <div
          className={
            "pappJourneyStage" +
            (timelineBlocks.length > 0 && companionBlock ? " paired" : "")
          }
        >
          <div className="pappJourneyMain">
            {timelineBlocks.map((b) => renderGenericBlock(b))}
          </div>
          {companionBlock && (
            <div className="pappJourneySide">
              {companionBlock.type === "spatial-map"
                ? renderSpatialMapBlock(companionBlock, true)
                : renderGenericBlock(companionBlock)}
            </div>
          )}
        </div>
      )}
      {shortlistBarNode}
      {restJourneyBlocks.map((b) => renderGenericBlock(b))}
    </div>
  );
}
