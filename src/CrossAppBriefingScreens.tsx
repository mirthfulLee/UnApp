import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Award,
  Bike,
  BookOpen,
  Car,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns2,
  Compass,
  ExternalLink,
  Footprints,
  Lightbulb,
  LoaderCircle,
  MapPin,
  Route,
  Send,
  Sparkles,
  Star,
} from "lucide-react";
import { local } from "./i18n.ts";
import type {
  PAppTravelMode,
  ResearchAnchor,
  ResearchVenueRecommendation,
} from "./crossAppResearchTypes.ts";
import { sanitizeCardMicroCopy } from "./pappContract.ts";
import { smartTruncate } from "./smartTruncate.ts";
import { isAcceptableLoadedImage, resolvePAppMediaUrl } from "./pappMedia.ts";
import type {
  ArticleDetailResult,
  RoutePlanResult,
} from "./servicePluginTypes.ts";
import {
  formatDistanceLabel,
  formatDurationLabel,
  isSafeExternalHref,
} from "./pluginClient.ts";

function envLabelOf(item: ResearchVenueRecommendation): string | null {
  const env = item.environment ?? item.indoorOutdoor;
  if (env === "indoor") return local("Indoor", "室内");
  if (env === "outdoor") return local("Outdoor", "户外");
  if (env === "mixed") return local("Mixed", "室内外");
  return null;
}

type ScreenRatingRow = {
  dimension: string;
  score: number;
  maxScore: number;
  pct: number;
  displayScore: string;
  note?: string;
};

function screenRatingsOf(item: ResearchVenueRecommendation): ScreenRatingRow[] {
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
          max === 100 ? `${Math.round(r.score)}` : `${scoreStr}/${max}`;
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
          m.valueLabel || (max === 100 ? `${Math.round(m.score)}` : `${scoreStr}/${max}`);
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

export function CrossAppDetailScreen({
  item,
  isZh,
  hasAnchor,
  isStarred,
  shortlistCount,
  prevItem,
  nextItem,
  onToggleShortlist,
  onStepItem,
  onPushRoute,
  onPushReader,
  onOpenCompare,
  onAskPa,
}: {
  item: ResearchVenueRecommendation;
  isZh: boolean;
  hasAnchor: boolean;
  isStarred: boolean;
  shortlistCount: number;
  prevItem?: ResearchVenueRecommendation;
  nextItem?: ResearchVenueRecommendation;
  onToggleShortlist: (itemId: string) => void;
  onStepItem: (item: ResearchVenueRecommendation) => void;
  onPushRoute: (item: ResearchVenueRecommendation) => void;
  onPushReader: (url: string, title: string, excerpt?: string, itemId?: string) => void;
  onOpenCompare: () => void;
  onAskPa?: (prompt: string) => void;
}) {
  const title = item.title || item.name;
  const distLabel = isZh ? item.proximityLabelZh : item.proximityLabelEn;
  const fitLabel = item.contextFit || (isZh ? item.weatherFitZh : item.weatherFitEn);
  const envLabel = envLabelOf(item);
  const hasCoord = typeof item.lat === "number" && typeof item.lng === "number";
  const summary = sanitizeCardMicroCopy(item.summary || item.highlights || "", title);
  const sources = item.sources?.length
    ? item.sources
    : item.sourceUrl
      ? [{ title: item.sourceTitle || title, url: item.sourceUrl }]
      : [];
  const resolvedPhoto = useMemo(
    () => resolvePAppMediaUrl(item.imageUrl),
    [item.imageUrl],
  );
  const [photoDismissed, setPhotoDismissed] = useState(false);
  useEffect(() => {
    setPhotoDismissed(false);
  }, [resolvedPhoto]);
  const showDetailPhoto = Boolean(resolvedPhoto && !photoDismissed);
  const ratings = useMemo(() => screenRatingsOf(item), [item]);
  const specs = item.specs?.slice(0, 4) ?? [];
  const pros = item.pros?.filter((p) => p.trim().length > 0) ?? [];
  const tradeoffs = item.tradeoffs?.filter((t) => t.trim().length > 0) ?? [];

  return (
    <article
      className="cabScreen cabDetailScreen"
      data-papp-screen="detail"
      data-papp-detail-id={item.id}
      aria-label={title}
    >
      <header className="cabScreenHeader">
        <div className="cabScreenTitleBlock">
          <div className="cabDetailTitleRow">
            <h2>{title}</h2>
            <span className="cabBadge cat">{item.category}</span>
          </div>
          {(item.bestFor || distLabel || envLabel || fitLabel) && (
            <div className="cabBadgeRow">
              {item.bestFor && (
                <span className="cabBadge bestFor">
                  <Award size={12} />
                  {item.bestFor}
                </span>
              )}
              {distLabel && (
                <span className="cabBadge dist">
                  <MapPin size={12} />
                  {distLabel}
                </span>
              )}
              {envLabel && <span className="cabBadge env">{envLabel}</span>}
              {fitLabel && fitLabel !== item.bestFor && (
                <span className="cabBadge fit">{fitLabel}</span>
              )}
            </div>
          )}
        </div>

        <div className="cabScreenHeaderActions">
          {(prevItem || nextItem) && (
            <div className="cabStepper" aria-label={local("Switch item", "切换推荐项")}>
              <button
                type="button"
                className="secondary cabStepBtn"
                data-papp-detail-prev=""
                disabled={!prevItem}
                title={
                  prevItem
                    ? `${local("Previous", "上一项")}: ${prevItem.title || prevItem.name}`
                    : local("First item", "已是第一项")
                }
                aria-label={local("Previous item", "上一项")}
                onClick={() => prevItem && onStepItem(prevItem)}
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                className="secondary cabStepBtn"
                data-papp-detail-next=""
                disabled={!nextItem}
                title={
                  nextItem
                    ? `${local("Next", "下一项")}: ${nextItem.title || nextItem.name}`
                    : local("Last item", "已是最后一项")
                }
                aria-label={local("Next item", "下一项")}
                onClick={() => nextItem && onStepItem(nextItem)}
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}
          <button
            type="button"
            className={"secondary cabActionBtn" + (isStarred ? " starred" : "")}
            data-papp-shortlist-toggle={item.id}
            aria-pressed={isStarred}
            onClick={() => onToggleShortlist(item.id)}
          >
            <Star size={14} fill={isStarred ? "currentColor" : "none"} />
            {isStarred ? local("Shortlisted", "已加候选") : local("Shortlist", "加入候选")}
          </button>
        </div>
      </header>

      <div className="cabDetailBody">
        {showDetailPhoto && (
          <div className="cabDetailMedia" data-papp-detail-media="true">
            <img
              src={resolvedPhoto}
              alt={title}
              loading="lazy"
              decoding="async"
              className="cabDetailImg"
              onError={() => setPhotoDismissed(true)}
              onLoad={(e) => {
                if (!isAcceptableLoadedImage(e.currentTarget)) {
                  setPhotoDismissed(true);
                }
              }}
            />
          </div>
        )}
        <p className="cabDetailLead">{summary}</p>

        {specs.length > 0 && (
          <div className="cabDetailSection" data-detail-specs="">
            <h3>{local("Key Specifications", "核心参数")}</h3>
            <div className="cabDetailSpecsGrid">
              {specs.map((sp, i) => (
                <div key={`${sp.label}-${i}`} className="cabDetailSpecCard">
                  <span className="cabDetailSpecLabel">{sp.label}</span>
                  <strong className="cabDetailSpecValue">{sp.value}</strong>
                </div>
              ))}
            </div>
          </div>
        )}

        {ratings.length > 0 && (
          <div className="cabDetailSection" data-detail-ratings="">
            <h3>{local("Dimension Scores", "多维度评分")}</h3>
            <div className="cabDetailRatingsList">
              {ratings.map((r) => (
                <div key={r.dimension} className="cabDetailRatingRow">
                  <div className="cabDetailRatingTop">
                    <span className="cabDetailRatingDim">{r.dimension}</span>
                    <strong className="cabDetailRatingScore">{r.displayScore}</strong>
                  </div>
                  <div className="cabDetailRatingTrack">
                    <div
                      className="cabDetailRatingFill"
                      style={{ width: `${r.pct}%` }}
                    />
                  </div>
                  {r.note && <small className="cabDetailRatingNote">{r.note}</small>}
                </div>
              ))}
            </div>
          </div>
        )}

        {(pros.length > 0 || tradeoffs.length > 0) && (
          <div className="cabDetailProsGrid" data-detail-pros-tradeoffs="">
            {pros.length > 0 && (
              <div className="cabDetailProBox">
                <h4>{local("Strengths", "核心优势")}</h4>
                <ul>
                  {pros.map((p, i) => (
                    <li key={i}>
                      <Check size={13.5} strokeWidth={2.5} className="cabProIcon" />
                      <span>{p}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {tradeoffs.length > 0 && (
              <div className="cabDetailTradeoffBox">
                <h4>{local("Trade-offs to Note", "需要注意的取舍")}</h4>
                <ul>
                  {tradeoffs.map((t, i) => (
                    <li key={i}>
                      <AlertCircle size={13.5} className="cabTradeoffIcon" />
                      <span>{t}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {item.tags && item.tags.length > 0 && (
          <div className="cabTagRow">
            {item.tags.map((tag) => (
              <span key={tag} className="cabMicroTag">
                #{tag}
              </span>
            ))}
          </div>
        )}

        {item.detailHighlights && item.detailHighlights.length > 0 && (
          <div className="cabDetailSection">
            <h3>{local("Key highlights", "核心亮点")}</h3>
            <ul className="cabDetailBullets">
              {item.detailHighlights.map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
          </div>
        )}

        {(item.bestTime || item.tips || item.address) && (
          <div className="cabDetailMetaGrid">
            {item.bestTime && (
              <div className="cabDetailMetaItem">
                <Clock size={14} color="#11816a" />
                <span>
                  <strong>{local("Best time: ", "建议时段：")}</strong>
                  {item.bestTime}
                </span>
              </div>
            )}
            {item.tips && (
              <div className="cabDetailMetaItem">
                <Lightbulb size={14} color="#c97706" />
                <span>
                  <strong>{local("Tips: ", "实用贴士：")}</strong>
                  {item.tips}
                </span>
              </div>
            )}
            {item.address && (
              <div className="cabDetailMetaItem">
                <MapPin size={14} color="#24529a" />
                <span>
                  <strong>{local("Location: ", "参考地址：")}</strong>
                  {item.address}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="cabDetailActionStrip">
        {onAskPa && (
          <button
            type="button"
            className="primary cabActionBtn"
            data-papp-ask-pa={item.id}
            onClick={() =>
              onAskPa(
                hasCoord && hasAnchor
                  ? isZh
                    ? `围绕「${title}」帮我继续安排前后衔接的玩法、用餐或交通建议`
                    : `Build a detailed mini-plan around "${title}" with timing, nearby stops, and transit tips`
                  : isZh
                    ? `围绕「${title}」帮我做更深入的细节分析、选购/使用建议或替代方案对比`
                    : `Dive deeper into "${title}" with practical setup advice, caveats, and closest alternatives`,
              )
            }
          >
            <Sparkles size={14} />
            {hasCoord && hasAnchor
              ? local("Ask PA to plan around this", "让 PA 围绕此项继续安排")
              : local("Ask PA to dive deeper", "让 PA 深入分析此项")}
          </button>
        )}
        {hasCoord && hasAnchor && (
          <button
            type="button"
            className="secondary cabActionBtn"
            data-papp-push-route={item.id}
            onClick={() => onPushRoute(item)}
          >
            <Route size={14} />
            {local("View Map & Route →", "查看地图与路线 →")}
          </button>
        )}
        {shortlistCount >= 2 && (
          <button
            type="button"
            className="secondary cabActionBtn"
            data-papp-open-compare=""
            onClick={onOpenCompare}
          >
            <Columns2 size={14} />
            {local(`Compare Selected (${shortlistCount}) →`, `对比已选 (${shortlistCount}) →`)}
          </button>
        )}
      </div>

      {sources.length > 0 && (
        <div className="cabDetailSourcesBlock">
          <h3>{local("Source guides & references", "攻略来源与参考")}</h3>
          <div className="cabDetailSourceCards">
            {sources.map((src) =>
              isSafeExternalHref(src.url) ? (
                <div key={src.url} className="cabSourceCardRow">
                  <button
                    type="button"
                    className="secondary cabActionBtn cabReadGuideBtn"
                    data-papp-push-reader={src.url}
                    onClick={() =>
                      onPushReader(
                        src.url,
                        src.title,
                        item.detailHighlights?.join(" ") || summary,
                        item.id,
                      )
                    }
                  >
                    <BookOpen size={13.5} />
                    <span>{local("Read Source Guide →", "阅读攻略原文 →")}</span>
                    <small>{smartTruncate(src.title, 32)}</small>
                  </button>
                  <a
                    className="cabExtLinkIcon"
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={local("Open original website", "在浏览器打开原网页")}
                    title={local("Open original website", "在浏览器打开原网页")}
                  >
                    <ExternalLink size={13.5} />
                  </a>
                </div>
              ) : null,
            )}
          </div>
        </div>
      )}
    </article>
  );
}

export function CrossAppRouteScreen({
  anchor,
  venue,
  travelMode,
  route,
  routeLoading,
  isZh,
  mapCanvas,
  onSelectMode,
  onOpenDetail,
}: {
  anchor: ResearchAnchor;
  venue: ResearchVenueRecommendation;
  travelMode: PAppTravelMode;
  route: RoutePlanResult | null;
  routeLoading: boolean;
  isZh: boolean;
  mapCanvas: ReactNode;
  onSelectMode: (mode: PAppTravelMode) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
}) {
  const title = venue.title || venue.name;
  const distLabel = isZh ? venue.proximityLabelZh : venue.proximityLabelEn;
  const hasCoord = typeof venue.lat === "number" && typeof venue.lng === "number";
  const modeLabel =
    travelMode === "walking"
      ? local("Walking", "步行")
      : travelMode === "cycling"
        ? local("Cycling", "骑行")
        : local("Driving", "驾车");

  return (
    <section
      className="cabScreen cabRouteScreen"
      data-papp-screen="route"
      data-papp-route-item={venue.id}
      aria-label={local(`Route to ${title}`, `路线规划 · ${title}`)}
    >
      <header className="cabScreenHeader">
        <div className="cabScreenTitleBlock">
          <div className="cabDetailTitleRow">
            <h2>
              <Route size={17} color="#11816a" />
              {anchor.label} → {title}
            </h2>
            <span className="cabBadge cat">{venue.category}</span>
          </div>
          {distLabel && (
            <div className="cabBadgeRow">
              <span className="cabBadge dist">
                <MapPin size={12} />
                {distLabel}
              </span>
            </div>
          )}
        </div>

        <div className="cabModeGroup" role="tablist" aria-label={local("Travel mode", "出行方式")}>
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
              role="tab"
              aria-selected={travelMode === m}
              data-papp-route-mode={m}
              className={travelMode === m ? "primary" : "secondary"}
              style={{ minHeight: 30, padding: "4px 11px", fontSize: 12.5 }}
              onClick={() => onSelectMode(m)}
            >
              <Icon size={13.5} />
              {lbl}
            </button>
          ))}
        </div>
      </header>

      <div className="cabRouteStatsGrid">
        <div className="cabRouteStatCard">
          <span>{local("Travel mode", "出行方式")}</span>
          <strong>{modeLabel}</strong>
        </div>
        <div className="cabRouteStatCard">
          <span>{local("Route distance", "路线距离")}</span>
          <strong>
            {routeLoading
              ? local("Calculating…", "规划中…")
              : route
                ? formatDistanceLabel(route.distanceMeters)
                : typeof venue.distanceKm === "number"
                  ? `${venue.distanceKm} km`
                  : "—"}
          </strong>
        </div>
        <div className="cabRouteStatCard">
          <span>{local("Estimated time", "预计耗时")}</span>
          <strong>
            {routeLoading
              ? "…"
              : route
                ? formatDurationLabel(route.durationSeconds)
                : "—"}
          </strong>
        </div>
      </div>

      <div className="cabMapPanel cabRouteMapWrap">{mapCanvas}</div>

      <div className="cabRouteBar">
        {routeLoading ? (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <LoaderCircle size={14} className="spin" />
            {local("Calculating route…", "正在规划路线…")}
          </span>
        ) : route ? (
          <span>
            <strong>
              {anchor.label} → {title}
            </strong>
            {" · "}
            {formatDistanceLabel(route.distanceMeters)} ·{" "}
            {formatDurationLabel(route.durationSeconds)}
          </span>
        ) : (
          <span style={{ color: "var(--sub)" }}>
            {local(
              "Switch travel modes above to recalculate live distance and route.",
              "切换上方出行方式即可实时刷新距离与路径。",
            )}
          </span>
        )}

        <div className="cabRouteExternalLinks">
          <button
            type="button"
            className="secondary cabActionBtn"
            onClick={() => onOpenDetail(venue)}
          >
            {local("Item details", "查看地点详情")}
          </button>
          {hasCoord && (
            <>
              <a
                href={`https://uri.amap.com/navigation?from=${anchor.lng},${anchor.lat},${encodeURIComponent(anchor.label)}&to=${venue.lng},${venue.lat},${encodeURIComponent(title)}&mode=${travelMode === "walking" ? "walk" : travelMode === "cycling" ? "ride" : "car"}`}
                target="_blank"
                rel="noopener noreferrer"
                className="cabExtAnchor"
              >
                {local("Open in AMap", "高德导航")}
                <ExternalLink size={12} />
              </a>
              <a
                href={`https://www.google.com/maps/dir/?api=1&origin=${anchor.lat},${anchor.lng}&destination=${venue.lat},${venue.lng}&travelmode=${travelMode === "cycling" ? "bicycling" : travelMode}`}
                target="_blank"
                rel="noopener noreferrer"
                className="cabExtAnchor"
              >
                {local("Google Maps", "Google 地图")}
                <ExternalLink size={12} />
              </a>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export function CrossAppReaderScreen({
  url,
  title,
  excerpt,
  article,
  loading,
}: {
  url: string;
  title: string;
  excerpt?: string;
  article?: ArticleDetailResult;
  loading: boolean;
}) {
  const displayTitle = article?.title || title;
  const paragraphs = article?.paragraphs?.length
    ? article.paragraphs.slice(0, 16)
    : excerpt
      ? [excerpt]
      : [];

  return (
    <article
      className="cabScreen cabReaderScreen"
      data-papp-screen="reader"
      data-cross-app-reader=""
      aria-label={displayTitle}
    >
      <header className="cabScreenHeader">
        <div className="cabScreenTitleBlock">
          <div className="cabDetailTitleRow">
            <h2>
              <BookOpen size={17} color="#11816a" />
              {displayTitle}
            </h2>
          </div>
          {article?.siteName && (
            <span className="cabBadge cat">{article.siteName}</span>
          )}
        </div>
        {isSafeExternalHref(url) && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="secondary cabActionBtn cabExtBtnLink"
          >
            {local("Open original", "打开原网页")}
            <ExternalLink size={13} />
          </a>
        )}
      </header>

      {loading && !article ? (
        <div className="cabReaderLoading">
          <LoaderCircle size={15} className="spin" />
          <span>{local("Extracting clean guide text…", "正在提取干净正文…")}</span>
        </div>
      ) : (
        <div className="cabReaderBody cabReaderProse">
          {paragraphs.length > 0 ? (
            paragraphs.map((p, i) => <p key={i}>{p}</p>)
          ) : (
            <p>
              {local(
                "Preview excerpt unavailable for this site; open the original page above.",
                "该站点暂不支持正文提取，可点击上方按钮打开原网页查看。",
              )}
            </p>
          )}
        </div>
      )}
    </article>
  );
}

export function CrossAppCompareScreen({
  items,
  isZh,
  hasAnchor,
  shortlistedIds,
  onToggleShortlist,
  onOpenDetail,
  onOpenRoute,
  onAskPa,
}: {
  items: readonly ResearchVenueRecommendation[];
  isZh: boolean;
  hasAnchor: boolean;
  shortlistedIds: readonly string[];
  onToggleShortlist: (itemId: string) => void;
  onOpenDetail: (item: ResearchVenueRecommendation) => void;
  onOpenRoute: (item: ResearchVenueRecommendation) => void;
  onAskPa?: (prompt: string) => void;
}) {
  const distances = items
    .map((x) => x.distanceKm)
    .filter((d): d is number => typeof d === "number" && Number.isFinite(d));
  const minDist = distances.length ? Math.min(...distances) : null;

  const hasSpatial = useMemo(
    () =>
      items.some(
        (x) =>
          typeof x.distanceKm === "number" ||
          typeof x.lat === "number" ||
          Boolean(x.proximityLabelZh || x.proximityLabelEn) ||
          Boolean(x.indoorOutdoor) ||
          Boolean(x.weatherFitZh || x.weatherFitEn),
      ),
    [items],
  );

  const ratingsMap = useMemo(() => {
    const map = new Map<string, ScreenRatingRow[]>();
    for (const item of items) {
      map.set(item.id, screenRatingsOf(item));
    }
    return map;
  }, [items]);

  const specLabels = useMemo(() => {
    const names = new Set<string>();
    for (const item of items) {
      for (const sp of item.specs ?? []) {
        if (sp.label) names.add(sp.label);
      }
    }
    return Array.from(names).slice(0, 6);
  }, [items]);

  const ratingDims = useMemo(() => {
    const names = new Set<string>();
    for (const item of items) {
      for (const r of ratingsMap.get(item.id) ?? []) {
        names.add(r.dimension);
      }
    }
    return Array.from(names).slice(0, 6);
  }, [items, ratingsMap]);

  const hasProsOrTradeoffs = useMemo(
    () =>
      items.some(
        (x) => (x.pros && x.pros.length > 0) || (x.tradeoffs && x.tradeoffs.length > 0),
      ),
    [items],
  );

  const useStructuredMatrix =
    specLabels.length > 0 || ratingDims.length > 0 || hasProsOrTradeoffs;

  return (
    <section
      className="cabScreen cabCompareScreen"
      data-papp-screen="compare"
      data-compare-count={items.length}
      aria-label={local("Compare selected items", "已选方案对比")}
    >
      <header className="cabScreenHeader">
        <div className="cabScreenTitleBlock">
          <div className="cabDetailTitleRow">
            <h2>
              <Columns2 size={17} color="#11816a" />
              {local(
                `Side-by-Side Comparison (${items.length})`,
                `方案并排对比（${items.length} 项）`,
              )}
            </h2>
          </div>
          <p className="cabScreenSubtitle">
            {useStructuredMatrix && !hasSpatial
              ? local(
                  "Compare specs, dimension scores, strengths, and trade-offs side by side.",
                  "从核心参数、维度评分、优势与取舍并排对比，点击可进入详情页。",
                )
              : local(
                  "Compare key metrics, suitability, and highlights side by side.",
                  "从关键指标、场景适配与核心亮点横向对比，点击即可进入详情。",
                )}
          </p>
        </div>
        {onAskPa && items.length >= 2 && (
          <button
            type="button"
            className="primary cabActionBtn"
            onClick={() =>
              onAskPa(
                hasSpatial
                  ? isZh
                    ? `请对比我选中的 ${items.map((x) => x.title || x.name).join("、")}，给出推荐顺序和顺路安排`
                    : `Compare my selected picks (${items.map((x) => x.title || x.name).join(", ")}) and recommend the best order`
                  : isZh
                    ? `请深度对比我选中的 ${items.map((x) => x.title || x.name).join("、")}，帮我做出最终取舍建议`
                    : `Compare my selected picks (${items.map((x) => x.title || x.name).join(", ")}) and recommend the best final choice`,
              )
            }
          >
            <Send size={13.5} />
            {local("Ask PA to rank & advise", "让 PA 综合排序并建议")}
          </button>
        )}
      </header>

      {items.length === 0 ? (
        <div className="cabEmptyState">
          <Compass size={20} color="var(--sub)" />
          <p>
            {local(
              "Select at least 2 items to compare them side by side.",
              "请至少选择 2 个候选项以进行横向对比。",
            )}
          </p>
        </div>
      ) : useStructuredMatrix ? (
        <div className="cabCompareMatrixWrap" data-compare-matrix="">
          <table className="cabCompareTable">
            <thead>
              <tr>
                <th className="cabCompareDimCol">
                  {local("Criteria", "对比维度")}
                </th>
                {items.map((item) => {
                  const title = item.title || item.name;
                  const isStarred = shortlistedIds.includes(item.id);
                  const hasCoord =
                    typeof item.lat === "number" && typeof item.lng === "number";
                  return (
                    <th
                      key={item.id}
                      className="cabCompareItemCol"
                      data-compare-item={item.id}
                    >
                      <div className="cabCompareColHead">
                        <div>
                          <h3>{title}</h3>
                          <div className="cabBadgeRow">
                            {item.bestFor ? (
                              <span className="cabBadge bestFor">{item.bestFor}</span>
                            ) : (
                              <span className="cabBadge cat">{item.category}</span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={"cabStarBtn" + (isStarred ? " on" : "")}
                          aria-label={
                            isStarred
                              ? local("Remove from shortlist", "移出候选")
                              : local("Add to shortlist", "加入候选")
                          }
                          onClick={() => onToggleShortlist(item.id)}
                        >
                          <Star size={14.5} fill={isStarred ? "currentColor" : "none"} />
                        </button>
                      </div>
                      <div className="cabCompareHeadActions">
                        <button
                          type="button"
                          className="secondary cabActionBtn"
                          data-papp-compare-detail={item.id}
                          onClick={() => onOpenDetail(item)}
                        >
                          {local("Details →", "详情 →")}
                        </button>
                        {hasCoord && hasAnchor && (
                          <button
                            type="button"
                            className="secondary cabActionBtn"
                            data-papp-compare-route={item.id}
                            onClick={() => onOpenRoute(item)}
                          >
                            <Route size={13} />
                            {local("Route →", "路线 →")}
                          </button>
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {specLabels.map((label) => (
                <tr key={`spec-${label}`}>
                  <th scope="row" className="cabCompareDimLabel">
                    {label}
                  </th>
                  {items.map((item) => {
                    const found = item.specs?.find((s) => s.label === label);
                    return (
                      <td key={item.id} className="cabCompareValCell">
                        <strong>{found?.value || "—"}</strong>
                      </td>
                    );
                  })}
                </tr>
              ))}

              {ratingDims.map((dim) => {
                let bestPct = -1;
                for (const item of items) {
                  const found = ratingsMap.get(item.id)?.find((r) => r.dimension === dim);
                  if (found && found.pct > bestPct) bestPct = found.pct;
                }
                return (
                  <tr key={`rating-${dim}`} className="cabCompareRatingRow">
                    <th scope="row" className="cabCompareDimLabel">
                      {dim}
                    </th>
                    {items.map((item) => {
                      const found = ratingsMap
                        .get(item.id)
                        ?.find((r) => r.dimension === dim);
                      if (!found) {
                        return (
                          <td key={item.id} className="cabCompareValCell">
                            —
                          </td>
                        );
                      }
                      const isWinner = bestPct > 0 && found.pct === bestPct;
                      return (
                        <td
                          key={item.id}
                          className={
                            "cabCompareValCell" + (isWinner ? " winner" : "")
                          }
                          data-compare-winner={isWinner ? "true" : undefined}
                        >
                          <div className="cabCompareBarCell">
                            <div className="cabCompareBarTop">
                              <strong>{found.displayScore}</strong>
                              {isWinner && (
                                <span className="cabWinnerChip">
                                  <Award size={11} />
                                  {local("Best", "领先")}
                                </span>
                              )}
                            </div>
                            <div className="cabDetailRatingTrack">
                              <div
                                className="cabDetailRatingFill"
                                style={{ width: `${found.pct}%` }}
                              />
                            </div>
                            {found.note && (
                              <small className="cabCompareBarNote">{found.note}</small>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}

              {hasProsOrTradeoffs && (
                <>
                  <tr>
                    <th scope="row" className="cabCompareDimLabel">
                      {local("Strengths", "核心优势")}
                    </th>
                    {items.map((item) => (
                      <td key={item.id} className="cabCompareValCell">
                        {item.pros && item.pros.length > 0 ? (
                          <ul className="cabCompareProList">
                            {item.pros.slice(0, 3).map((p, i) => (
                              <li key={i}>
                                <Check size={12.5} strokeWidth={2.6} className="cabProIcon" />
                                <span>{p}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          "—"
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <th scope="row" className="cabCompareDimLabel">
                      {local("Trade-offs", "主要取舍")}
                    </th>
                    {items.map((item) => (
                      <td key={item.id} className="cabCompareValCell">
                        {item.tradeoffs && item.tradeoffs.length > 0 ? (
                          <ul className="cabCompareTradeoffList">
                            {item.tradeoffs.slice(0, 2).map((t, i) => (
                              <li key={i}>
                                <AlertCircle size={12.5} className="cabTradeoffIcon" />
                                <span>{t}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          "—"
                        )}
                      </td>
                    ))}
                  </tr>
                </>
              )}

              {hasSpatial && (
                <tr>
                  <th scope="row" className="cabCompareDimLabel">
                    {local("Distance & travel", "距离与耗时")}
                  </th>
                  {items.map((item) => {
                    const distLabel = isZh
                      ? item.proximityLabelZh
                      : item.proximityLabelEn;
                    const isNearest =
                      minDist !== null &&
                      typeof item.distanceKm === "number" &&
                      item.distanceKm === minDist;
                    return (
                      <td key={item.id} className="cabCompareValCell">
                        <span>
                          {distLabel ||
                            (typeof item.distanceKm === "number"
                              ? `${item.distanceKm} km`
                              : "—")}
                        </span>
                        {isNearest && (
                          <span className="cabBadge fit" style={{ marginLeft: 6 }}>
                            {local("Nearest", "最近")}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="cabCompareGrid">
          {items.map((item) => {
            const title = item.title || item.name;
            const distLabel = isZh ? item.proximityLabelZh : item.proximityLabelEn;
            const fitLabel =
              item.contextFit || (isZh ? item.weatherFitZh : item.weatherFitEn);
            const envLabel = envLabelOf(item);
            const isNearest =
              minDist !== null &&
              typeof item.distanceKm === "number" &&
              item.distanceKm === minDist;
            const isStarred = shortlistedIds.includes(item.id);
            const hasCoord =
              typeof item.lat === "number" && typeof item.lng === "number";

            return (
              <article
                key={item.id}
                className="cabCompareCol"
                data-compare-item={item.id}
              >
                <div className="cabCompareColHead">
                  <div>
                    <h3>{title}</h3>
                    <div className="cabBadgeRow">
                      <span className="cabBadge cat">{item.category}</span>
                      {isNearest && (
                        <span className="cabBadge fit">
                          {local("Nearest", "距离最近")}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={"cabStarBtn" + (isStarred ? " on" : "")}
                    aria-label={
                      isStarred
                        ? local("Remove from shortlist", "移出候选")
                        : local("Add to shortlist", "加入候选")
                    }
                    onClick={() => onToggleShortlist(item.id)}
                  >
                    <Star size={15} fill={isStarred ? "currentColor" : "none"} />
                  </button>
                </div>

                <dl className="cabCompareMatrix">
                  {hasSpatial && (
                    <div>
                      <dt>{local("Distance & travel", "距离与耗时")}</dt>
                      <dd>
                        {distLabel ||
                          (typeof item.distanceKm === "number"
                            ? `${item.distanceKm} km`
                            : "—")}
                      </dd>
                    </div>
                  )}
                  {envLabel && (
                    <div>
                      <dt>{local("Setting", "室内外场景")}</dt>
                      <dd>{envLabel}</dd>
                    </div>
                  )}
                  {fitLabel && (
                    <div>
                      <dt>{local("Context fit", "场景适配")}</dt>
                      <dd>{fitLabel}</dd>
                    </div>
                  )}
                  {item.bestTime && (
                    <div>
                      <dt>{local("Best time", "建议时段")}</dt>
                      <dd>{item.bestTime}</dd>
                    </div>
                  )}
                  <div>
                    <dt>{local("Highlights", "核心亮点")}</dt>
                    <dd>
                      <p className="cabCompareSummary">
                        {sanitizeCardMicroCopy(
                          item.summary || item.highlights || "",
                          title,
                        )}
                      </p>
                      {item.detailHighlights && item.detailHighlights.length > 0 && (
                        <ul className="cabCompareBullets">
                          {item.detailHighlights.slice(0, 3).map((h, i) => (
                            <li key={i}>{h}</li>
                          ))}
                        </ul>
                      )}
                    </dd>
                  </div>
                  {item.tags && item.tags.length > 0 && (
                    <div>
                      <dt>{local("Tags", "标签")}</dt>
                      <dd className="cabTagRow">
                        {item.tags.slice(0, 3).map((t) => (
                          <span key={t} className="cabMicroTag">
                            #{t}
                          </span>
                        ))}
                      </dd>
                    </div>
                  )}
                </dl>

                <div className="cabCompareColActions">
                  <button
                    type="button"
                    className="secondary cabActionBtn"
                    data-papp-compare-detail={item.id}
                    onClick={() => onOpenDetail(item)}
                  >
                    {local("Details →", "详情 →")}
                  </button>
                  {hasCoord && hasAnchor && (
                    <button
                      type="button"
                      className="secondary cabActionBtn"
                      data-papp-compare-route={item.id}
                      onClick={() => onOpenRoute(item)}
                    >
                      <Route size={13} />
                      {local("Route →", "路线 →")}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
