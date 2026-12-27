import { useMemo, useState, type ReactNode } from "react";
import {
  Bike,
  BookOpen,
  Calculator,
  Car,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CloudSun,
  Compass,
  Droplets,
  Filter,
  Footprints,
  Info,
  ListChecks,
  LoaderCircle,
  MapPin,
  Minus,
  Plus,
  Route,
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
  PAppTravelMode,
  PAppVisualCardCatalogBlock,
  PAppVisualMotif,
  ResearchAnchor,
  ResearchVenueRecommendation,
} from "./crossAppResearchTypes.ts";
import type { RoutePlanResult, WeatherForecastResult } from "./servicePluginTypes.ts";
import { sanitizeCardMicroCopy } from "./pappContract.ts";
import {
  formatDistanceLabel,
  formatDurationLabel,
  isSafeExternalHref,
} from "./pluginClient.ts";
import { dedupeCardTags, isPromptEchoText, resolvePAppMediaUrl } from "./pappMedia.ts";
import { renderRichInlineMarkdown } from "./SafeMarkdown.tsx";
import { CrossAppMapCanvas } from "./CrossAppMapCanvas.tsx";
import "./pappComponentBlocks.css";

type MotifTheme = {
  bgA: string;
  bgB: string;
  accent: string;
  soft: string;
  ink: string;
};

const MOTIF_THEMES: Record<PAppVisualMotif, MotifTheme> = {
  dining: {
    bgA: "#fff3e4",
    bgB: "#fbd9b6",
    accent: "#c46218",
    soft: "#f59e42",
    ink: "#7c3409",
  },
  architecture: {
    bgA: "#eef2ff",
    bgB: "#d6e0fb",
    accent: "#3955c6",
    soft: "#6b84e6",
    ink: "#1f3278",
  },
  nature: {
    bgA: "#eaf7f0",
    bgB: "#c5ead7",
    accent: "#12785e",
    soft: "#34a886",
    ink: "#0b4b3a",
  },
  tech: {
    bgA: "#eaf1ff",
    bgB: "#cdddf9",
    accent: "#2d52c9",
    soft: "#4996e8",
    ink: "#192d6e",
  },
  transit: {
    bgA: "#e8f6f7",
    bgB: "#c6e7eb",
    accent: "#16768a",
    soft: "#3ca6ba",
    ink: "#0e4957",
  },
  health: {
    bgA: "#ecf8f5",
    bgB: "#cdebe3",
    accent: "#1a8474",
    soft: "#48b6a3",
    ink: "#0f5247",
  },
  culture: {
    bgA: "#fff0f3",
    bgB: "#fad1dc",
    accent: "#c94362",
    soft: "#e57690",
    ink: "#7e2137",
  },
  commerce: {
    bgA: "#fdf2ee",
    bgB: "#f8d8cb",
    accent: "#c85634",
    soft: "#e88a68",
    ink: "#7b2f19",
  },
};

export function inferClientVisualMotif(text: string): PAppVisualMotif {
  const s = text.toLowerCase();
  if (/餐饮|美食|餐厅|食堂|咖啡|茶|火锅|小吃|甜品|food|dining|restaurant|cafe|coffee/.test(s)) {
    return "dining";
  }
  if (/公园|自然|湿地|山|湖|森林|海滩|户外|露营|徒步|nature|park|mountain|lake|forest|garden/.test(s)) {
    return "nature";
  }
  if (/医院|医疗|诊所|健康|体检|康复|药|health|hospital|clinic|medical|fitness/.test(s)) {
    return "health";
  }
  if (/地铁|高铁|机场|路线|交通|航班|出行|transit|train|flight|airport|station|route/.test(s)) {
    return "transit";
  }
  if (/商品|购物|比价|好价|评测|耳机|键盘|手机|电脑|commerce|shop|product|price|deal/.test(s)) {
    return "commerce";
  }
  if (/代码|架构|模型|数据库|框架|开源|算法|科技|软件|tech|code|software|database|api|cloud|ai/.test(s)) {
    return "tech";
  }
  if (/展|博物馆|美术馆|演出|市集|音乐|书店|文化|艺术|剧场|culture|museum|gallery|art|festival/.test(s)) {
    return "culture";
  }
  return "architecture";
}

/**
 * 8 carefully designed geometric vector art covers used seamlessly whenever a
 * recommendation has no image URL or an external image fails to load.
 */
export function VisualMotifCover({
  motif,
  title,
  compact,
}: {
  motif: PAppVisualMotif;
  title?: string;
  compact?: boolean;
}) {
  const palette = MOTIF_THEMES[motif] ?? MOTIF_THEMES.architecture;
  const gradId = `motif-grad-${motif}-${compact ? "sm" : "lg"}`;

  return (
    <div
      className={"pappMotifCover" + (compact ? " compact" : "")}
      data-visual-motif-cover={motif}
      aria-label={title ? `${title} · ${motif}` : motif}
      role="img"
    >
      <svg
        viewBox="0 0 320 180"
        preserveAspectRatio="xMidYMid slice"
        className="pappMotifSvg"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={palette.bgA} />
            <stop offset="100%" stopColor={palette.bgB} />
          </linearGradient>
        </defs>
        <rect width="320" height="180" fill={`url(#${gradId})`} />
        <circle cx="272" cy="34" r="70" fill={palette.soft} opacity="0.18" />
        <circle cx="48" cy="154" r="62" fill={palette.accent} opacity="0.11" />

        {motif === "dining" && (
          <g fill="none" stroke={palette.accent} strokeLinecap="round" strokeLinejoin="round">
            <path d="M96 120 H224" strokeWidth="3.5" opacity="0.7" />
            <path d="M114 120 A46 46 0 0 1 206 120" fill={palette.accent} fillOpacity="0.14" strokeWidth="3" />
            <circle cx="160" cy="68" r="5" fill={palette.accent} stroke="none" />
            <path d="M140 58 C136 48, 144 42, 140 32" strokeWidth="2.4" opacity="0.65" />
            <path d="M160 54 C156 44, 164 38, 160 28" strokeWidth="2.4" opacity="0.8" />
            <path d="M180 58 C176 48, 184 42, 180 32" strokeWidth="2.4" opacity="0.65" />
            <path d="M88 134 Q160 148 232 134" strokeWidth="2" opacity="0.35" />
          </g>
        )}

        {motif === "nature" && (
          <g>
            <circle cx="222" cy="52" r="18" fill={palette.soft} opacity="0.55" />
            <path d="M0 144 Q88 94 176 138 T320 124 L320 180 L0 180 Z" fill={palette.accent} opacity="0.22" />
            <path d="M0 158 Q112 118 214 150 T320 144 L320 180 L0 180 Z" fill={palette.accent} opacity="0.34" />
            <path
              d="M126 112 C126 84, 152 68, 174 68 C174 96, 150 112, 126 112 Z"
              fill={palette.accent}
              opacity="0.75"
            />
            <path d="M126 112 L158 84" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" opacity="0.85" />
          </g>
        )}

        {motif === "architecture" && (
          <g fill="none" stroke={palette.accent} strokeLinecap="round" strokeLinejoin="round">
            <rect x="98" y="64" width="44" height="72" rx="6" fill={palette.accent} fillOpacity="0.14" strokeWidth="2.4" />
            <path d="M148 136 V50 L188 38 V136" fill={palette.accent} fillOpacity="0.22" strokeWidth="2.6" />
            <rect x="194" y="76" width="34" height="60" rx="5" fill={palette.soft} fillOpacity="0.22" strokeWidth="2.2" />
            <path d="M160 66 H176 M160 82 H176 M160 98 H176 M110 82 H130 M110 98 H130" strokeWidth="2" opacity="0.7" />
            <path d="M74 136 H246" strokeWidth="2.6" opacity="0.55" />
          </g>
        )}

        {motif === "tech" && (
          <g fill="none" stroke={palette.accent} strokeLinecap="round">
            <circle cx="160" cy="90" r="44" strokeWidth="1.6" strokeDasharray="5 5" opacity="0.45" />
            <circle cx="160" cy="90" r="26" fill={palette.accent} fillOpacity="0.16" strokeWidth="2.4" />
            <path d="M116 90 H90 M230 90 H204 M160 46 V28 M160 152 V134" strokeWidth="2.2" opacity="0.7" />
            <circle cx="90" cy="90" r="4.5" fill={palette.accent} stroke="none" />
            <circle cx="230" cy="90" r="4.5" fill={palette.accent} stroke="none" />
            <circle cx="160" cy="28" r="4.5" fill={palette.soft} stroke="none" />
            <circle cx="160" cy="152" r="4.5" fill={palette.soft} stroke="none" />
            <polygon points="160,74 174,90 160,106 146,90" fill={palette.accent} fillOpacity="0.75" stroke="none" />
          </g>
        )}

        {motif === "transit" && (
          <g fill="none" stroke={palette.accent} strokeLinecap="round" strokeLinejoin="round">
            <path d="M44 132 C98 132, 108 60, 162 60 C216 60, 224 120, 276 112" strokeWidth="3.5" opacity="0.8" />
            <path d="M44 132 C98 132, 108 60, 162 60 C216 60, 224 120, 276 112" stroke="#ffffff" strokeWidth="1.5" strokeDasharray="6 7" opacity="0.85" />
            <circle cx="96" cy="108" r="7" fill="#ffffff" strokeWidth="3" />
            <circle cx="162" cy="60" r="9" fill={palette.accent} stroke="#ffffff" strokeWidth="3" />
            <circle cx="234" cy="112" r="7" fill="#ffffff" strokeWidth="3" />
          </g>
        )}

        {motif === "health" && (
          <g fill="none" stroke={palette.accent} strokeLinecap="round" strokeLinejoin="round">
            <circle cx="160" cy="90" r="40" fill={palette.accent} fillOpacity="0.14" strokeWidth="2.4" />
            <path d="M160 66 V114 M136 90 H184" strokeWidth="7" opacity="0.82" />
            <path d="M72 128 L104 128 L116 108 L130 142 L144 124 L248 124" strokeWidth="2.2" opacity="0.48" />
          </g>
        )}

        {motif === "culture" && (
          <g fill="none" stroke={palette.accent} strokeLinecap="round" strokeLinejoin="round">
            <rect x="106" y="42" width="64" height="84" rx="32" fill={palette.accent} fillOpacity="0.18" strokeWidth="2.6" />
            <rect x="150" y="54" width="64" height="84" rx="10" fill={palette.soft} fillOpacity="0.22" strokeWidth="2.4" />
            <circle cx="138" cy="76" r="10" fill={palette.accent} opacity="0.7" stroke="none" />
            <path d="M162 114 L180 92 L198 114 Z" fill={palette.accent} opacity="0.42" stroke="none" />
          </g>
        )}

        {motif === "commerce" && (
          <g fill="none" stroke={palette.accent} strokeLinecap="round" strokeLinejoin="round">
            <rect x="108" y="64" width="104" height="72" rx="14" fill={palette.accent} fillOpacity="0.16" strokeWidth="2.6" />
            <path d="M136 64 C136 44, 184 44, 184 64" strokeWidth="3" />
            <circle cx="144" cy="96" r="6" fill={palette.accent} stroke="none" opacity="0.75" />
            <path d="M158 96 H192 M138 114 H182" strokeWidth="2.6" opacity="0.6" />
          </g>
        )}
      </svg>
    </div>
  );
}

export function PAppCardMedia({
  imageUrl,
  motif,
  title,
  category,
  pinIndex,
  isStarred,
  compact,
  onToggleShortlist,
  recId,
}: {
  imageUrl?: string;
  motif: PAppVisualMotif;
  title: string;
  category?: string;
  pinIndex?: number;
  isStarred?: boolean;
  compact?: boolean;
  onToggleShortlist?: () => void;
  recId?: string;
}) {
  const resolved = useMemo(() => resolvePAppMediaUrl(imageUrl), [imageUrl]);
  const [failed, setFailed] = useState(false);

  const showImg = Boolean(resolved && !failed);

  return (
    <div className={"pappCardMedia" + (compact ? " compact" : "")}>
      {showImg ? (
        <img
          src={resolved}
          alt={title}
          loading="lazy"
          decoding="async"
          className="pappCardImg"
          data-papp-card-img="true"
          onError={() => setFailed(true)}
        />
      ) : (
        <VisualMotifCover motif={motif} title={title} compact={compact} />
      )}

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
  hasAnchor,
  isSelected,
  isStarred,
  featured,
  gallery,
  travelMode,
  onHover,
  onToggleShortlist,
  onOpenDetail,
  onOpenRoute,
  onOpenReader,
}: {
  rec: ResearchVenueRecommendation;
  idx: number;
  isZh: boolean;
  hasAnchor: boolean;
  isSelected: boolean;
  isStarred: boolean;
  featured?: boolean;
  gallery?: boolean;
  travelMode: PAppTravelMode;
  onHover: (id: string | undefined) => void;
  onToggleShortlist: (itemId: string) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
  onOpenRoute: (item: ResearchVenueRecommendation, mode: PAppTravelMode) => void;
  onOpenReader: (url: string, title: string, excerpt?: string, itemId?: string) => void;
}) {
  const title = rec.title || rec.name;
  const distLabel = isZh ? rec.proximityLabelZh : rec.proximityLabelEn;
  const fitLabel = rec.contextFit || (isZh ? rec.weatherFitZh : rec.weatherFitEn);
  const hasCoord = typeof rec.lat === "number" && typeof rec.lng === "number";
  const cardSummary = sanitizeCardMicroCopy(rec.summary || rec.highlights || "", title);
  const cleanTags = useMemo(() => dedupeCardTags(rec, 2), [rec]);
  const motif: PAppVisualMotif =
    rec.visualMotif ?? inferClientVisualMotif(`${title} ${rec.category} ${cardSummary}`);
  const primarySourceUrl = rec.sources?.[0]?.url || rec.sourceUrl;
  const primarySourceTitle = rec.sources?.[0]?.title || rec.sourceTitle || title;

  return (
    <article
      className={
        "cabRecCard pappVisualCard" +
        (featured ? " featured" : "") +
        (gallery ? " gallery" : "") +
        (isSelected ? " active" : "") +
        (isStarred ? " starred" : "")
      }
      data-rec-id={rec.id}
      onMouseEnter={() => onHover(rec.id)}
      onMouseLeave={() => onHover(undefined)}
      onClick={() => onOpenDetail(rec)}
    >
      <PAppCardMedia
        imageUrl={rec.imageUrl}
        motif={motif}
        title={title}
        category={rec.category}
        pinIndex={hasCoord ? idx + 1 : undefined}
        isStarred={isStarred}
        recId={rec.id}
        onToggleShortlist={() => onToggleShortlist(rec.id)}
      />

      <div className="pappVisualCardBody">
        <div className="cabRecContent">
          <div className="pappCardTitleRow">
            <h3>{title}</h3>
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

        <div className="cabRecActions" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="secondary cabActionBtn"
            data-papp-open-detail={rec.id}
            onClick={() => onOpenDetail(rec)}
          >
            <Info size={13} />
            {local("Details", "详情")}
          </button>
          {hasCoord && hasAnchor && (
            <button
              type="button"
              className="secondary cabActionBtn"
              data-papp-open-route={rec.id}
              onClick={() => onOpenRoute(rec, travelMode)}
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
                onOpenReader(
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
  const [coverFailed, setCoverFailed] = useState(false);
  const resolvedCover = useMemo(
    () => resolvePAppMediaUrl(block.coverImageUrl),
    [block.coverImageUrl],
  );
  const targetDay = useMemo(() => {
    if (!weather) return undefined;
    return weatherDayKey === "tomorrow"
      ? weather.tomorrow ?? weather.daily[1] ?? weather.today ?? weather.daily[0]
      : weather.today ?? weather.daily[0];
  }, [weather, weatherDayKey]);

  const title = block.title || headline;
  const insight = !isPromptEchoText(block.insight, rawQuery) ? block.insight : "";
  const showPhotoBackdrop = Boolean(resolvedCover && !coverFailed);

  return (
    <section
      className={"pappHeroSpotlight" + (showPhotoBackdrop ? " hasBackdrop" : "")}
      data-papp-block="hero-spotlight"
      {...(weather ? { "data-cross-app-weather": "" } : {})}
    >
      {showPhotoBackdrop && (
        <div className="pappHeroBackdrop" aria-hidden="true">
          <img
            src={resolvedCover}
            alt=""
            onError={() => setCoverFailed(true)}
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
                const motif =
                  cand.visualMotif ??
                  inferClientVisualMotif(`${title} ${cand.category}`);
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
                        motif={motif}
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
  travelMode,
  route,
  routeLoading,
  selectedVenue,
  controlsNode,
  shortlistBarNode,
  onHover,
  onToggleShortlist,
  onOpenDetail,
  onOpenRoute,
  onOpenReader,
  onComputeRoute,
  onResetAllFilters,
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
  travelMode: PAppTravelMode;
  route: RoutePlanResult | null;
  routeLoading: boolean;
  selectedVenue?: ResearchVenueRecommendation;
  controlsNode?: ReactNode;
  shortlistBarNode?: ReactNode;
  onHover: (id: string | undefined) => void;
  onToggleShortlist: (itemId: string) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
  onOpenRoute: (item: ResearchVenueRecommendation, mode: PAppTravelMode) => void;
  onOpenReader: (url: string, title: string, excerpt?: string, itemId?: string) => void;
  onComputeRoute: (venue: ResearchVenueRecommendation, mode: PAppTravelMode) => void;
  onResetAllFilters: () => void;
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
            {block.title || `${local("Map · ", "地图联动 · ")}${research.anchor.label}`}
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
                  onClick={() => onComputeRoute(selectedVenue, m)}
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
          venues={finalVenues}
          selectedId={effectiveSelectedId}
          hoveredId={hoveredId}
          shortlistedIds={shortlistedIds}
          route={route}
          defaultZoom={block.defaultZoom}
          onSelectVenue={onOpenDetail}
          onHoverVenue={onHover}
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
                {research.anchor.label} → {selectedVenue.title || selectedVenue.name}
              </strong>
              {" · "}
              {formatDistanceLabel(route.distanceMeters)} ·{" "}
              {formatDurationLabel(route.durationSeconds)}
            </span>
          ) : (
            <span style={{ color: "var(--sub)" }}>
              {local(
                "Hover pins to peek labels, pinch or scroll to zoom, click for details.",
                "悬停标点可浮现地名，双指捏合或滑动放缩，点击查看详情。",
              )}
            </span>
          )}
          {selectedVenue && (
            <button
              type="button"
              className="secondary cabActionBtn"
              onClick={() => onOpenRoute(selectedVenue, travelMode)}
            >
              <Route size={13} />
              {local("Full route →", "全屏路线 →")}
            </button>
          )}
        </div>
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
                hasAnchor={Boolean(research.anchor)}
                isSelected={rec.id === effectiveSelectedId || rec.id === detailItemId}
                isStarred={shortlistedIds.includes(rec.id)}
                featured={isBentoFeatured && idx === 0 && pool.length >= 2}
                gallery={opts?.gallery}
                travelMode={travelMode}
                onHover={onHover}
                onToggleShortlist={onToggleShortlist}
                onOpenDetail={onOpenDetail}
                onOpenRoute={onOpenRoute}
                onOpenReader={onOpenReader}
              />
            ))}
          </div>
        ) : (
          <div className="cabEmptyState">
            <p>
              {local(
                "No items match the current filters.",
                "当前筛选条件下暂无匹配项。",
              )}
            </p>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setChecklistFilters([]);
                onResetAllFilters();
              }}
            >
              {local("Reset filters", "重置筛选")}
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
        {controlsNode}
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
        {controlsNode}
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
        {controlsNode}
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
        {controlsNode}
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
      {controlsNode}
      {shortlistBarNode}
      {restJourneyBlocks.map((b) => renderGenericBlock(b))}
    </div>
  );
}
