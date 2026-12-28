import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Award,
  BookOpen,
  Calculator,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CloudSun,
  Columns2,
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
  PAppScenarioPick,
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

export type NormalizedEntityRating = {
  dimension: string;
  score: number;
  maxScore: number;
  pct: number;
  displayScore: string;
  note?: string;
};

export function normalizeEntityRatings(
  item: ResearchVenueRecommendation,
): NormalizedEntityRating[] {
  if (Array.isArray(item.ratings) && item.ratings.length > 0) {
    return item.ratings
      .filter((r) => r && r.dimension && typeof r.score === "number" && r.score > 0)
      .slice(0, 5)
      .map((r) => {
        const max =
          typeof r.maxScore === "number" && Number.isFinite(r.maxScore) && r.maxScore > 0
            ? r.maxScore
            : r.score <= 5
              ? 5
              : r.score <= 10
                ? 10
                : 100;
        const pct = Math.max(6, Math.min(100, Math.round((r.score / max) * 100)));
        const scoreStr = Number.isInteger(r.score) ? String(r.score) : r.score.toFixed(1);
        const displayScore =
          max === 100 ? `${Math.round(r.score)}` : max === 5 ? `${scoreStr}/5` : scoreStr;
        return {
          dimension: r.dimension,
          score: r.score,
          maxScore: max,
          pct,
          displayScore,
          ...(r.note ? { note: r.note } : {}),
        };
      });
  }
  if (Array.isArray(item.scoreMetrics) && item.scoreMetrics.length > 0) {
    return item.scoreMetrics
      .filter((m) => m && m.label && typeof m.score === "number" && m.score > 0)
      .slice(0, 5)
      .map((m) => {
        const max =
          typeof m.maxScore === "number" && Number.isFinite(m.maxScore) && m.maxScore > 0
            ? m.maxScore
            : m.score <= 5
              ? 5
              : m.score <= 10
                ? 10
                : 100;
        const pct = Math.max(6, Math.min(100, Math.round((m.score / max) * 100)));
        const scoreStr = Number.isInteger(m.score) ? String(m.score) : m.score.toFixed(1);
        const displayScore =
          m.valueLabel ||
          (max === 100 ? `${Math.round(m.score)}` : max === 5 ? `${scoreStr}/5` : scoreStr);
        return {
          dimension: m.label,
          score: m.score,
          maxScore: max,
          pct,
          displayScore,
        };
      });
  }
  return [];
}

export function resolveScenarioPicks(
  research: CrossAppPrefetchedData,
  composition?: PAppComposition,
): PAppScenarioPick[] {
  const raw =
    composition?.scenarioPicks?.length
      ? composition.scenarioPicks
      : research.scenarioPicks?.length
        ? research.scenarioPicks
        : [];
  const seen = new Set<string>();
  const out: PAppScenarioPick[] = [];
  for (const sp of raw) {
    if (!sp?.scenarioLabel || !sp?.entityName) continue;
    const key = `${sp.scenarioLabel.toLowerCase()}::${(sp.entityId || sp.entityName).toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sp);
    if (out.length >= 4) break;
  }
  return out;
}

function dedupeProsAgainstContext(
  pros: readonly string[] | undefined,
  title: string,
  bestFor?: string,
  max = 2,
): string[] {
  if (!pros?.length) return [];
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
  const titleKey = norm(title);
  const bestForKey = bestFor ? norm(bestFor) : "";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of pros) {
    const clean = p.trim();
    if (!clean) continue;
    const key = norm(clean);
    if (!key || key === titleKey || (bestForKey && key === bestForKey) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

export function ScenarioPicksStrip({
  picks,
  allItems,
  activeScenarioLabel,
  activeScenarioItemId,
  onSelectScenario,
  onOpenDetail,
}: {
  picks: readonly PAppScenarioPick[];
  allItems: readonly ResearchVenueRecommendation[];
  activeScenarioLabel?: string | null;
  activeScenarioItemId?: string | null;
  onSelectScenario: (pick: PAppScenarioPick | null) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
}) {
  if (picks.length === 0) return null;

  const findEntity = (pick: PAppScenarioPick): ResearchVenueRecommendation | undefined => {
    const byId = allItems.find((it) => it.id === pick.entityId);
    if (byId) return byId;
    const lower = pick.entityName.trim().toLowerCase();
    return allItems.find(
      (it) => (it.title || it.name).trim().toLowerCase() === lower,
    );
  };

  return (
    <section
      className="pappScenarioSection"
      data-papp-scenario-picks=""
      aria-label={local("Top Picks by Scenario", "场景速选推荐")}
    >
      <header className="pappScenarioHeader">
        <h3 className="pappScenarioHeading">
          <Award size={15} className="pappAccentIcon" />
          <span>{local("Quick Picks by Scenario", "按场景直接选")}</span>
        </h3>
        {activeScenarioLabel && (
          <div className="pappScenarioActiveBar">
            <span className="pappScenarioActivePill">
              {local("Focused:", "当前聚焦：")} {activeScenarioLabel}
            </span>
            <button
              type="button"
              className="pappSubtleResetBtn"
              data-scenario-reset=""
              onClick={() => onSelectScenario(null)}
            >
              {local("Show all", "查看全部")}
            </button>
          </div>
        )}
      </header>

      <div className="pappScenarioGrid">
        {picks.map((pick, idx) => {
          const linked = findEntity(pick);
          const resolvedId = linked?.id ?? pick.entityId;
          const isActive =
            Boolean(activeScenarioLabel) &&
            activeScenarioLabel === pick.scenarioLabel &&
            (!activeScenarioItemId || activeScenarioItemId === resolvedId);

          return (
            <div
              key={`${pick.scenarioLabel}-${resolvedId}-${idx}`}
              role="button"
              tabIndex={0}
              aria-pressed={isActive}
              className={"pappScenarioCard" + (isActive ? " active" : "")}
              data-scenario-pick={resolvedId}
              data-scenario-label={pick.scenarioLabel}
              onClick={() => {
                if (isActive) {
                  onSelectScenario(null);
                  return;
                }
                onSelectScenario({ ...pick, entityId: resolvedId });
                requestAnimationFrame(() => {
                  const target =
                    document.querySelector(`[data-arena-candidate="${CSS.escape(resolvedId)}"]`) ??
                    document.querySelector(`[data-rec-id="${CSS.escape(resolvedId)}"]`);
                  target?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                });
              }}
              onDoubleClick={() => {
                if (linked) onOpenDetail(linked);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (isActive) onSelectScenario(null);
                  else onSelectScenario({ ...pick, entityId: resolvedId });
                }
              }}
            >
              <div className="pappScenarioCardTop">
                <span className="pappScenarioBadge">{pick.scenarioLabel}</span>
                {isActive && (
                  <span className="pappScenarioFocusedDot" aria-hidden="true">
                    <Check size={11} strokeWidth={3} />
                  </span>
                )}
              </div>

              <div className="pappScenarioWinnerRow">
                <strong className="pappScenarioEntity">{pick.entityName}</strong>
                {pick.winningMetric && (
                  <span className="pappScenarioMetric">{pick.winningMetric}</span>
                )}
              </div>

              <p className="pappScenarioVerdict">{pick.verdict}</p>

              {linked && (
                <div className="pappScenarioFooter">
                  <button
                    type="button"
                    className="pappScenarioDetailBtn"
                    data-scenario-open-detail={resolvedId}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenDetail(linked);
                    }}
                  >
                    <span>{local("View details", "查看详情")}</span>
                    <ChevronRight size={12.5} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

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
  scenarioFocusLabel,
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
  scenarioFocusLabel?: string | null;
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
  const ratings = useMemo(() => normalizeEntityRatings(rec), [rec]);
  const specs = rec.specs?.slice(0, 4) ?? [];
  const primarySpecBadge = !hasCoord && specs[0] ? specs[0].value : undefined;
  const displaySpecs = primarySpecBadge ? specs.slice(1, 4) : specs;
  const pros = useMemo(
    () => dedupeProsAgainstContext(rec.pros, title, rec.bestFor, 2),
    [rec.pros, title, rec.bestFor],
  );
  const primaryTradeoff = rec.tradeoffs?.[0]?.trim() || "";
  const isStructuredCard = Boolean(
    specs.length > 0 || pros.length > 0 || primaryTradeoff,
  );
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
        (scenarioFocusLabel ? " scenarioFocused" : "") +
        (isStarred ? " starred" : "")
      }
      data-rec-id={rec.id}
      data-scenario-focused={scenarioFocusLabel ? "true" : undefined}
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
        category={rec.bestFor || rec.category}
        pinIndex={hasCoord ? idx + 1 : undefined}
        isStarred={isStarred}
        recId={rec.id}
        onToggleShortlist={() => onToggleShortlist(rec.id)}
        onVisibilityChange={setHasVisiblePhoto}
      />

      <div className="pappVisualCardBody">
        <div className="cabRecContent">
          {scenarioFocusLabel && (
            <div className="pappScenarioFocusBanner">
              <Award size={12} />
              <span>{scenarioFocusLabel}</span>
            </div>
          )}

          <div className="pappCardTitleRow">
            <div className="cabRecTitleMain">
              {!hasVisiblePhoto && hasCoord && (
                <span className="cabPinIndex">{idx + 1}</span>
              )}
              <h3>{title}</h3>
            </div>
            {!hasVisiblePhoto && (
              <div className="cabRecTitleRight">
                {primarySpecBadge ? (
                  <span className="pappPrimaryMetricBadge">{primarySpecBadge}</span>
                ) : (
                  rec.category && <span className="cabBadge cat">{rec.category}</span>
                )}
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

          {(rec.bestFor || distLabel || fitLabel) && (
            <div className="cabBadgeRow">
              {rec.bestFor && (
                <span className="pappBestForPill">{rec.bestFor}</span>
              )}
              {distLabel && (
                <span className="cabBadge dist">
                  <MapPin size={11.5} />
                  {distLabel}
                </span>
              )}
              {fitLabel && fitLabel !== rec.bestFor && (
                <span className="cabBadge fit">{fitLabel}</span>
              )}
            </div>
          )}

          {cardSummary && <p className="cabRecSummary">{cardSummary}</p>}

          {displaySpecs.length > 0 && (
            <div className="pappSpecChips" data-card-specs="">
              {displaySpecs.map((sp, i) => (
                <span key={`${sp.label}-${i}`} className="pappSpecChip">
                  <small>{sp.label}</small>
                  <strong>{sp.value}</strong>
                </span>
              ))}
            </div>
          )}

          {ratings.length > 0 && (
            <div className="pappCardScoreBars" data-card-ratings="">
              {ratings.slice(0, 3).map((r) => (
                <div key={r.dimension} className="pappMiniBarRow">
                  <span className="pappMiniBarLabel">{r.dimension}</span>
                  <div className="pappMiniBarTrack">
                    <div className="pappMiniBarFill" style={{ width: `${r.pct}%` }} />
                  </div>
                  <span className="pappMiniBarVal">{r.displayScore}</span>
                </div>
              ))}
            </div>
          )}

          {(pros.length > 0 || primaryTradeoff) && (
            <div className="pappProsTradeoffs" data-card-pros-tradeoffs="">
              {pros.map((p, i) => (
                <div key={`pro-${i}`} className="pappProLine">
                  <Check size={12.5} strokeWidth={2.6} className="pappProIcon" />
                  <span>{p}</span>
                </div>
              ))}
              {primaryTradeoff && (
                <div className="pappTradeoffLine">
                  <AlertCircle size={12.5} className="pappTradeoffIcon" />
                  <span>{primaryTradeoff}</span>
                </div>
              )}
            </div>
          )}

          {!isStructuredCard && cleanTags.length > 0 && (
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
  activeScenarioLabel,
  activeScenarioItemId,
  onToggleShortlist,
  onOpenDetail,
  onOpenCompare,
}: {
  block: PAppComparisonArenaBlock;
  allItems: readonly ResearchVenueRecommendation[];
  shortlistedIds: readonly string[];
  activeScenarioLabel?: string | null;
  activeScenarioItemId?: string | null;
  onToggleShortlist: (itemId: string) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
  onOpenCompare?: (itemIds?: string[]) => void;
}) {
  const [activeSortDim, setActiveSortDim] = useState<string | null>(null);

  const baseCandidates = useMemo(() => {
    if (block.itemIds?.length) {
      const matched = block.itemIds
        .map((id) => allItems.find((x) => x.id === id))
        .filter((x): x is ResearchVenueRecommendation => Boolean(x));
      if (matched.length >= 2) return matched;
    }
    return allItems.slice(0, 4);
  }, [block.itemIds, allItems]);

  const ratingsByCandId = useMemo(() => {
    const map = new Map<string, NormalizedEntityRating[]>();
    for (const c of baseCandidates) {
      map.set(c.id, normalizeEntityRatings(c));
    }
    return map;
  }, [baseCandidates]);

  const ratingDimensions = useMemo(() => {
    const names = new Set<string>();
    for (const c of baseCandidates) {
      for (const r of ratingsByCandId.get(c.id) ?? []) {
        names.add(r.dimension);
      }
    }
    return Array.from(names).slice(0, 5);
  }, [baseCandidates, ratingsByCandId]);

  const topScoreByDim = useMemo(() => {
    const best = new Map<string, number>();
    for (const dim of ratingDimensions) {
      let hi = -1;
      for (const c of baseCandidates) {
        const found = ratingsByCandId.get(c.id)?.find((r) => r.dimension === dim);
        if (found && found.pct > hi) hi = found.pct;
      }
      if (hi > 0) best.set(dim, hi);
    }
    return best;
  }, [baseCandidates, ratingDimensions, ratingsByCandId]);

  const candidates = useMemo(() => {
    if (!activeSortDim) return baseCandidates;
    return baseCandidates
      .map((cand, index) => ({
        cand,
        index,
        pct:
          ratingsByCandId.get(cand.id)?.find((r) => r.dimension === activeSortDim)?.pct ??
          -1,
      }))
      .sort((a, b) => (b.pct !== a.pct ? b.pct - a.pct : a.index - b.index))
      .map((x) => x.cand);
  }, [baseCandidates, activeSortDim, ratingsByCandId]);

  if (candidates.length === 0) return null;

  const selectedCompareIds = shortlistedIds.filter((id) =>
    baseCandidates.some((c) => c.id === id),
  );
  const compareTargetIds =
    selectedCompareIds.length >= 2
      ? selectedCompareIds
      : candidates.slice(0, Math.min(3, candidates.length)).map((c) => c.id);

  const hasRichCardContent = candidates.some(
    (c) =>
      (c.specs && c.specs.length > 0) ||
      (ratingsByCandId.get(c.id)?.length ?? 0) > 0 ||
      Boolean(c.bestFor) ||
      (c.pros && c.pros.length > 0),
  );

  return (
    <section
      className="pappBlockSection pappArenaBlock"
      data-papp-block="comparison-arena"
    >
      <header className="pappBlockHeader pappArenaHeader">
        <h3>
          <Scale size={15} className="pappAccentIcon" />
          <span>{block.title || local("Head-to-Head Comparison", "多维横向对比")}</span>
        </h3>
        {onOpenCompare && compareTargetIds.length >= 2 && (
          <button
            type="button"
            className="secondary cabActionBtn pappArenaCompareBtn"
            data-arena-open-compare=""
            onClick={() => onOpenCompare(compareTargetIds)}
          >
            <Columns2 size={13.5} />
            {selectedCompareIds.length >= 2
              ? local(
                  `Compare Selected (${selectedCompareIds.length})`,
                  `深度对比已选 (${selectedCompareIds.length})`,
                )
              : local(
                  `Compare top ${compareTargetIds.length}`,
                  `并排深度对比 (${compareTargetIds.length})`,
                )}
          </button>
        )}
      </header>

      {ratingDimensions.length > 0 && (
        <div
          className="pappArenaDimPills"
          data-arena-dim-pills=""
          role="group"
          aria-label={local("Sort and highlight by dimension", "按维度排序并高亮领先项")}
        >
          <span className="pappArenaDimCaption">
            {local("Rank by:", "按维度聚焦：")}
          </span>
          <button
            type="button"
            aria-pressed={activeSortDim === null}
            data-arena-sort-dim="overall"
            className={"pappDimPill" + (activeSortDim === null ? " on" : "")}
            onClick={() => setActiveSortDim(null)}
          >
            {local("Overall", "综合推荐")}
          </button>
          {ratingDimensions.map((dim) => {
            const on = activeSortDim === dim;
            return (
              <button
                key={dim}
                type="button"
                aria-pressed={on}
                data-arena-sort-dim={dim}
                className={"pappDimPill" + (on ? " on" : "")}
                onClick={() => setActiveSortDim(on ? null : dim)}
              >
                {dim}
              </button>
            );
          })}
        </div>
      )}

      {/* Crafted Visual Candidate Cards Grid */}
      <div className="pappArenaCardGrid" data-arena-cards="">
        {candidates.map((cand, rankIdx) => {
          const title = cand.title || cand.name;
          const isStarred = shortlistedIds.includes(cand.id);
          const isScenarioFocused =
            Boolean(activeScenarioItemId) && activeScenarioItemId === cand.id;
          const candRatings = ratingsByCandId.get(cand.id) ?? [];
          const specs = cand.specs?.slice(0, 4) ?? [];
          const primaryMetric = specs[0]?.value;
          const specChips = primaryMetric ? specs.slice(1, 4) : specs;
          const pros = dedupeProsAgainstContext(cand.pros, title, cand.bestFor, 2);
          const primaryTradeoff = cand.tradeoffs?.[0]?.trim() || "";
          const summary = sanitizeCardMicroCopy(
            cand.summary || cand.highlights || "",
            title,
          );
          const isTopInSortedDim =
            Boolean(activeSortDim) &&
            rankIdx === 0 &&
            (candRatings.find((r) => r.dimension === activeSortDim)?.pct ?? 0) > 0;

          return (
            <article
              key={cand.id}
              className={
                "pappArenaCard" +
                (isScenarioFocused ? " scenarioFocused" : "") +
                (isTopInSortedDim ? " dimLeader" : "") +
                (isStarred ? " starred" : "")
              }
              data-arena-candidate={cand.id}
              data-scenario-focused={isScenarioFocused ? "true" : undefined}
              tabIndex={0}
              onClick={() => onOpenDetail(cand)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onOpenDetail(cand);
                }
              }}
            >
              <PAppCardMedia
                imageUrl={cand.imageUrl}
                title={title}
                compact
              />

              {(isScenarioFocused && activeScenarioLabel) || isTopInSortedDim ? (
                <div className="pappScenarioFocusBanner">
                  <Award size={12} />
                  <span>
                    {isScenarioFocused && activeScenarioLabel
                      ? activeScenarioLabel
                      : local(`#1 in ${activeSortDim}`, `${activeSortDim} 领先`)}
                  </span>
                </div>
              ) : null}

              <div className="pappArenaCardHead">
                <div className="pappArenaCardTitleBlock">
                  <h4>{title}</h4>
                  <div className="pappArenaCardBadges">
                    {cand.bestFor ? (
                      <span className="pappBestForPill">{cand.bestFor}</span>
                    ) : (
                      <span className="cabBadge cat">{cand.category}</span>
                    )}
                  </div>
                </div>
                <div className="pappArenaCardHeadRight">
                  {primaryMetric && (
                    <span className="pappPrimaryMetricBadge">{primaryMetric}</span>
                  )}
                  <button
                    type="button"
                    className={"cabStarBtn" + (isStarred ? " on" : "")}
                    data-papp-shortlist-toggle={cand.id}
                    aria-pressed={isStarred}
                    aria-label={
                      isStarred
                        ? local("Remove from compare shortlist", "移出对比候选")
                        : local("Add to compare shortlist", "加入对比候选")
                    }
                    title={
                      isStarred
                        ? local("Selected for compare", "已选入对比")
                        : local("Select for compare", "选入对比")
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleShortlist(cand.id);
                    }}
                  >
                    <Star size={14} fill={isStarred ? "currentColor" : "none"} />
                  </button>
                </div>
              </div>

              {specChips.length > 0 && (
                <div className="pappSpecChips" data-arena-specs="">
                  {specChips.map((sp, i) => (
                    <span key={`${sp.label}-${i}`} className="pappSpecChip">
                      <small>{sp.label}</small>
                      <strong>{sp.value}</strong>
                    </span>
                  ))}
                </div>
              )}

              {candRatings.length > 0 && (
                <div className="pappCardScoreBars pappArenaCardBars" data-arena-ratings="">
                  {candRatings.slice(0, 4).map((r) => {
                    const isFocusedDim = activeSortDim === r.dimension;
                    const isRowBest =
                      (topScoreByDim.get(r.dimension) ?? 0) === r.pct &&
                      baseCandidates.length >= 2;
                    return (
                      <div
                        key={r.dimension}
                        className={
                          "pappMiniBarRow" +
                          (isFocusedDim ? " focused" : "") +
                          (isFocusedDim && isRowBest ? " leader" : "")
                        }
                      >
                        <span className="pappMiniBarLabel">{r.dimension}</span>
                        <div className="pappMiniBarTrack">
                          <div
                            className="pappMiniBarFill"
                            style={{ width: `${r.pct}%` }}
                          />
                        </div>
                        <span className="pappMiniBarVal">{r.displayScore}</span>
                      </div>
                    );
                  })}
                </div>
              )}

              {pros.length > 0 || primaryTradeoff ? (
                <div className="pappProsTradeoffs" data-arena-pros-tradeoffs="">
                  {pros.map((p, i) => (
                    <div key={`p-${i}`} className="pappProLine">
                      <Check size={12.5} strokeWidth={2.6} className="pappProIcon" />
                      <span>{p}</span>
                    </div>
                  ))}
                  {primaryTradeoff && (
                    <div className="pappTradeoffLine">
                      <AlertCircle size={12.5} className="pappTradeoffIcon" />
                      <span>{primaryTradeoff}</span>
                    </div>
                  )}
                </div>
              ) : summary ? (
                <p className="cabRecSummary">{summary}</p>
              ) : null}

              <div className="pappArenaCardFoot">
                <button
                  type="button"
                  className={"pappArenaSelectPill" + (isStarred ? " on" : "")}
                  aria-pressed={isStarred}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleShortlist(cand.id);
                  }}
                >
                  {isStarred ? <Check size={11.5} /> : <Plus size={11.5} />}
                  <span>
                    {isStarred
                      ? local("In compare", "已选对比")
                      : local("Compare", "加入对比")}
                  </span>
                </button>
                <span className="pappArenaDetailCue">
                  {local("Details", "详情")}
                  <ChevronRight size={12.5} />
                </span>
              </div>
            </article>
          );
        })}
      </div>

      {/* Compact Spec Matrix for block.dimensions */}
      {block.dimensions.length > 0 && (
        <div className="pappArenaMatrixWrap">
          <div className="pappArenaScroll">
            <table className="pappArenaTable">
              <thead>
                <tr>
                  <th className="pappArenaDimCol">
                    {local("Key Specs", "核心维度")}
                  </th>
                  {candidates.map((cand) => {
                    const isFocused =
                      Boolean(activeScenarioItemId) && activeScenarioItemId === cand.id;
                    return (
                      <th
                        key={cand.id}
                        className={
                          "pappArenaCandCol" + (isFocused ? " scenarioCol" : "")
                        }
                      >
                        <button
                          type="button"
                          className="pappArenaMatrixHeadBtn"
                          onClick={() => onOpenDetail(cand)}
                        >
                          {cand.title || cand.name}
                        </button>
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
                    {candidates.map((cand) => {
                      const isFocused =
                        Boolean(activeScenarioItemId) &&
                        activeScenarioItemId === cand.id;
                      return (
                        <td
                          key={cand.id}
                          className={
                            "pappArenaCell" + (isFocused ? " scenarioCol" : "")
                          }
                        >
                          {dim.valuesByItemId[cand.id] || "—"}
                        </td>
                      );
                    })}
                  </tr>
                ))}

                {!hasRichCardContent &&
                  ratingDimensions.map((mLabel) => (
                    <tr key={`score-${mLabel}`} className="pappArenaScoreRow">
                      <th scope="row" className="pappArenaDimLabel">
                        {mLabel}
                      </th>
                      {candidates.map((cand) => {
                        const found = ratingsByCandId
                          .get(cand.id)
                          ?.find((s) => s.dimension === mLabel);
                        if (!found) {
                          return (
                            <td key={cand.id} className="pappArenaCell">
                              —
                            </td>
                          );
                        }
                        return (
                          <td key={cand.id} className="pappArenaCell">
                            <div className="pappArenaScoreBar">
                              <div className="pappMiniBarTrack">
                                <div
                                  className="pappMiniBarFill"
                                  style={{ width: `${found.pct}%` }}
                                />
                              </div>
                              <strong>{found.displayScore}</strong>
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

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
  activeScenarioLabel,
  activeScenarioItemId,
  shortlistBarNode,
  onHover,
  onToggleShortlist,
  onOpenDetail,
  onSelectScenario,
  onOpenCompare,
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
  activeScenarioLabel?: string | null;
  activeScenarioItemId?: string | null;
  shortlistBarNode?: ReactNode;
  onHover: (id: string | undefined) => void;
  onToggleShortlist: (itemId: string) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
  onSelectScenario?: (pick: PAppScenarioPick | null) => void;
  onOpenCompare?: (itemIds?: string[]) => void;
}) {
  const [checklistFilters, setChecklistFilters] = useState<string[]>([]);
  const [focusedItemId, setFocusedItemId] = useState<string | undefined>();
  const [localScenario, setLocalScenario] = useState<{
    label: string;
    itemId: string;
  } | null>(null);

  const effectiveScenarioLabel =
    onSelectScenario !== undefined ? activeScenarioLabel ?? null : localScenario?.label ?? null;
  const effectiveScenarioItemId =
    onSelectScenario !== undefined ? activeScenarioItemId ?? null : localScenario?.itemId ?? null;

  const handleSelectScenario = (pick: PAppScenarioPick | null) => {
    if (onSelectScenario) {
      onSelectScenario(pick);
    } else {
      setLocalScenario(
        pick ? { label: pick.scenarioLabel, itemId: pick.entityId } : null,
      );
    }
    setFocusedItemId(pick?.entityId);
    onHover(pick?.entityId);
  };

  const scenarioPicks = useMemo(
    () => resolveScenarioPicks(research, composition),
    [research, composition],
  );

  const scenarioPicksNode =
    scenarioPicks.length > 0 ? (
      <ScenarioPicksStrip
        picks={scenarioPicks}
        allItems={allItems}
        activeScenarioLabel={effectiveScenarioLabel}
        activeScenarioItemId={effectiveScenarioItemId}
        onSelectScenario={handleSelectScenario}
        onOpenDetail={onOpenDetail}
      />
    ) : null;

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
                scenarioFocusLabel={
                  effectiveScenarioItemId === rec.id ? effectiveScenarioLabel : null
                }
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
            activeScenarioLabel={effectiveScenarioLabel}
            activeScenarioItemId={effectiveScenarioItemId}
            onToggleShortlist={onToggleShortlist}
            onOpenDetail={onOpenDetail}
            onOpenCompare={onOpenCompare}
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

  const explicitHeroBlock = composition.blocks.find(
    (b): b is PAppHeroSpotlightBlock => b.type === "hero-spotlight",
  );
  const rawTakeaway = isZh
    ? research.takeawayZh || research.takeawayEn
    : research.takeawayEn || research.takeawayZh;
  const fallbackInsight =
    rawTakeaway && !isPromptEchoText(rawTakeaway, research.query)
      ? rawTakeaway
      : "";
  const heroBlock: PAppHeroSpotlightBlock | undefined =
    explicitHeroBlock ??
    (headline || research.weather || fallbackInsight
      ? {
          type: "hero-spotlight",
          id: "hero-auto",
          title: headline,
          insight: fallbackInsight,
        }
      : undefined);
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
        {scenarioPicksNode}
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
        {scenarioPicksNode}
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
    const arenaBlocks = nonHeroBlocks.filter(
      (b): b is PAppComparisonArenaBlock => b.type === "comparison-arena",
    );
    const arenaCoveredIds = new Set<string>();
    for (const ab of arenaBlocks) {
      const covered =
        ab.itemIds && ab.itemIds.length >= 2
          ? ab.itemIds
          : allItems.slice(0, 4).map((x) => x.id);
      for (const cid of covered) arenaCoveredIds.add(cid);
    }
    const metricBlocks = nonHeroBlocks.filter((b) => b.type === "metric-bento");
    const restBlocks = nonHeroBlocks
      .filter((b) => b.type !== "comparison-arena" && b.type !== "metric-bento")
      .map((b) => {
        if (b.type !== "visual-card-catalog" || arenaCoveredIds.size === 0) return b;
        const poolIds = b.itemIds?.length
          ? b.itemIds
          : visibleItems.map((it) => it.id);
        const remainingIds = poolIds.filter((id) => !arenaCoveredIds.has(id));
        if (remainingIds.length === 0) return null;
        return { ...b, itemIds: remainingIds };
      })
      .filter((b): b is NonNullable<typeof b> => b !== null);
    return (
      <div className="pappTopoContainer pappTopoArena">
        {heroBlock && renderGenericBlock(heroBlock)}
        {scenarioPicksNode}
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
        {scenarioPicksNode}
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
      {scenarioPicksNode}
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
