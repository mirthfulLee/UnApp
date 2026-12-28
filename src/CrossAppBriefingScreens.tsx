import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Bike,
  BookOpen,
  Car,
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
          <div className="cabBadgeRow">
            {distLabel && (
              <span className="cabBadge dist">
                <MapPin size={12} />
                {distLabel}
              </span>
            )}
            {envLabel && <span className="cabBadge env">{envLabel}</span>}
            {fitLabel && <span className="cabBadge fit">{fitLabel}</span>}
          </div>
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
                isZh
                  ? `围绕「${title}」帮我继续安排前后衔接的玩法、用餐或交通建议`
                  : `Build a detailed mini-plan around "${title}" with timing, food, and transit tips`,
              )
            }
          >
            <Sparkles size={14} />
            {local("Ask PA to plan around this", "让 PA 围绕此项继续安排")}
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
            {local(
              "Compare distance, setting, context suitability, and highlights side by side.",
              "从距离耗时、室内外场景、适配度与核心亮点横向对比，点击即可进入详情或路线。",
            )}
          </p>
        </div>
        {onAskPa && items.length >= 2 && (
          <button
            type="button"
            className="primary cabActionBtn"
            onClick={() =>
              onAskPa(
                isZh
                  ? `请对比我选中的 ${items.map((x) => x.title || x.name).join("、")}，给出推荐顺序和顺路安排`
                  : `Compare my selected picks (${items.map((x) => x.title || x.name).join(", ")}) and recommend the best order`,
              )
            }
          >
            <Send size={13.5} />
            {local("Ask PA to rank & plan", "让 PA 综合排序并编排")}
          </button>
        )}
      </header>

      {items.length === 0 ? (
        <div className="cabEmptyState">
          <Compass size={20} color="var(--sub)" />
          <p>
            {local(
              "Star at least 2 items to compare them side by side.",
              "请至少收藏 2 个候选项以进行横向对比。",
            )}
          </p>
        </div>
      ) : (
        <div className="cabCompareGrid">
          {items.map((item) => {
            const title = item.title || item.name;
            const distLabel = isZh ? item.proximityLabelZh : item.proximityLabelEn;
            const fitLabel =
              item.contextFit || (isZh ? item.weatherFitZh : item.weatherFitEn);
            const envLabel = envLabelOf(item) ?? local("General", "通用");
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
                  <div>
                    <dt>{local("Distance & travel", "距离与耗时")}</dt>
                    <dd>
                      {distLabel ||
                        (typeof item.distanceKm === "number"
                          ? `${item.distanceKm} km`
                          : "—")}
                    </dd>
                  </div>
                  <div>
                    <dt>{local("Setting", "室内外场景")}</dt>
                    <dd>{envLabel}</dd>
                  </div>
                  <div>
                    <dt>{local("Context fit", "天气 / 场景适配")}</dt>
                    <dd>{fitLabel || "—"}</dd>
                  </div>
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
