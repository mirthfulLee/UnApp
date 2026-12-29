import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bike,
  Car,
  ExternalLink,
  Footprints,
  MapPin,
  Route as RouteIcon,
} from "lucide-react";
import { local } from "../../i18n.ts";
import { SafeMarkdown } from "../../SafeMarkdown.tsx";
import { invokeZeroTokenPlugin } from "../../pluginClient.ts";
import type { RoutePlanResult } from "../../servicePluginTypes.ts";
import type { PAppRouteTravelMode } from "../../pappRouter.ts";
import { useOpenUICanvas } from "../context.tsx";
import { SafeCardImage } from "./ComparisonArenaView.tsx";
import { SpatialMapView } from "./SpatialMapView.tsx";

function safeExternalUrl(raw?: string): string | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
  } catch {
    return undefined;
  }
  return undefined;
}

export function OpenUIRouteBar() {
  const canvas = useOpenUICanvas();
  // STRICT: completely hidden on home view when !canGoBack && !canGoForward
  if (canvas.activeRoute.kind === "home" && !canvas.canGoBack && !canvas.canGoForward) {
    return null;
  }

  return (
    <nav
      className="ouiRouteBar"
      data-openui-route-bar="true"
      aria-label={local("Canvas navigation", "画布导航")}
    >
      <div className="ouiRouteNavBtns">
        <button
          type="button"
          className="ouiRouteNavBtn"
          disabled={!canvas.canGoBack}
          onClick={canvas.goBack}
          aria-label={local("Back", "返回")}
        >
          <ArrowLeft size={14} />
        </button>
        <button
          type="button"
          className="ouiRouteNavBtn"
          disabled={!canvas.canGoForward}
          onClick={canvas.goForward}
          aria-label={local("Forward", "前进")}
        >
          <ArrowRight size={14} />
        </button>
      </div>
      <ol className="ouiBreadcrumbs">
        {canvas.breadcrumbs.map(({ entry, index, isCurrent }) => (
          <li key={entry.key + ":" + index}>
            {index > 0 && <span className="ouiBreadcrumbSep">/</span>}
            {isCurrent ? (
              <span className="ouiBreadcrumbCur">{entry.title}</span>
            ) : (
              <button
                type="button"
                className="ouiBreadcrumbBtn"
                onClick={() => canvas.jumpBreadcrumb(index)}
              >
                {entry.title}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function DetailSecondaryScreen({ itemId }: { itemId?: string }) {
  const canvas = useOpenUICanvas();
  const item = itemId ? canvas.getItem(itemId) : undefined;
  if (!item) {
    return (
      <div className="ouiSecondaryEmpty">
        <p>{local("Item details are unavailable.", "暂无详情数据。")}</p>
        <button type="button" className="ouiBtn secondary" onClick={canvas.goBack}>
          {local("Back to overview", "返回总览")}
        </button>
      </div>
    );
  }

  const safeUrl = safeExternalUrl(item.sourceUrl);
  const hasCoords = typeof item.lat === "number" && typeof item.lng === "number";

  return (
    <article className="ouiDetailScreen" data-openui-screen="detail">
      <SafeCardImage url={item.imageUrl} alt={item.name} className="ouiDetailImg" />
      <header className="ouiDetailHead">
        <div>
          <h2>{item.name}</h2>
          {item.badge && <span className="ouiBadge">{item.badge}</span>}
        </div>
        <div className="ouiDetailActions">
          {hasCoords && (
            <button
              type="button"
              className="ouiBtn secondary"
              onClick={() => canvas.openRoute(item, "driving")}
            >
              <RouteIcon size={14} />
              {local("Plan Route", "规划路线")}
            </button>
          )}
          {safeUrl && (
            <a
              className="ouiBtn ghost"
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink size={14} />
              {local("Source", "来源")}
            </a>
          )}
        </div>
      </header>

      {item.address && (
        <p className="ouiDetailAddr">
          <MapPin size={14} /> {item.address}
        </p>
      )}
      {item.summary && <p className="ouiDetailSummary">{item.summary}</p>}

      {item.specs && item.specs.length > 0 && (
        <dl className="ouiSpecChips">
          {item.specs.map((sp, i) => (
            <div key={i} className="ouiSpecChip">
              <dt>{sp.label}</dt>
              <dd>{sp.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {item.ratings && item.ratings.length > 0 && (
        <div className="ouiRatingList">
          {item.ratings.map((r, i) => {
            const max = r.maxScore > 0 ? r.maxScore : 10;
            const pct = Math.max(0, Math.min(100, (r.score / max) * 100));
            return (
              <div key={i} className="ouiRatingRow">
                <div className="ouiRatingMeta">
                  <span>{r.dimension}</span>
                  <strong>
                    {Number.isInteger(r.score) ? r.score : r.score.toFixed(1)}
                    <small>/{max}</small>
                  </strong>
                </div>
                <div className="ouiRatingTrack">
                  <div className="ouiRatingFill" style={{ width: `${pct.toFixed(1)}%` }} />
                </div>
                {r.note && <small className="ouiRatingNote">{r.note}</small>}
              </div>
            );
          })}
        </div>
      )}

      {((item.pros && item.pros.length > 0) ||
        (item.tradeoffs && item.tradeoffs.length > 0)) && (
        <div className="ouiProConList">
          {item.pros?.map((p, i) => (
            <div key={`p-${i}`} className="ouiProItem">
              <span className="ouiProMark">✓</span>
              <span>{p}</span>
            </div>
          ))}
          {item.tradeoffs?.map((c, i) => (
            <div key={`c-${i}`} className="ouiTradeoffItem">
              <span className="ouiTradeoffMark">•</span>
              <span>{c}</span>
            </div>
          ))}
        </div>
      )}

      {item.detailMarkdown && (
        <div className="ouiDetailMarkdown">
          <SafeMarkdown text={item.detailMarkdown} />
        </div>
      )}
    </article>
  );
}

function CompareSecondaryScreen({ itemIds }: { itemIds?: string[] }) {
  const canvas = useOpenUICanvas();
  const items = (itemIds ?? [])
    .map((id) => canvas.getItem(id))
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  if (items.length < 2) {
    return (
      <div className="ouiSecondaryEmpty">
        <p>{local("Select at least 2 items to compare.", "请至少选择 2 个候选项进行对比。")}</p>
        <button type="button" className="ouiBtn secondary" onClick={canvas.goBack}>
          {local("Back to overview", "返回总览")}
        </button>
      </div>
    );
  }

  const allSpecLabels = Array.from(
    new Set(items.flatMap((it) => (it.specs ?? []).map((s) => s.label))),
  );
  const allRatingDims = Array.from(
    new Set(items.flatMap((it) => (it.ratings ?? []).map((r) => r.dimension))),
  );

  return (
    <section className="ouiCompareScreen" data-openui-screen="compare">
      <h2>{local("Head-to-Head Comparison", "横向对比")}</h2>
      <div className="ouiCompareTableWrap">
        <table className="ouiCompareTable">
          <thead>
            <tr>
              <th>{local("Dimension", "维度")}</th>
              {items.map((it) => (
                <th key={it.id}>
                  <button
                    type="button"
                    className="ouiLinkBtn"
                    onClick={() => canvas.openDetail(it)}
                  >
                    {it.name}
                  </button>
                  {it.badge && <span className="ouiBadge">{it.badge}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {allSpecLabels.map((lbl) => (
              <tr key={`spec-${lbl}`}>
                <th>{lbl}</th>
                {items.map((it) => {
                  const found = it.specs?.find((s) => s.label === lbl);
                  return <td key={it.id}>{found?.value ?? "—"}</td>;
                })}
              </tr>
            ))}
            {allRatingDims.map((dim) => (
              <tr key={`rat-${dim}`}>
                <th>{dim}</th>
                {items.map((it) => {
                  const r = it.ratings?.find((x) => x.dimension === dim);
                  return (
                    <td key={it.id}>
                      {r ? (
                        <strong>
                          {Number.isInteger(r.score) ? r.score : r.score.toFixed(1)}/
                          {r.maxScore}
                        </strong>
                      ) : (
                        "—"
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr>
              <th>{local("Strengths", "优势")}</th>
              {items.map((it) => (
                <td key={it.id}>
                  {(it.pros ?? []).map((p, i) => (
                    <div key={i} className="ouiProItem">
                      <span className="ouiProMark">✓</span>
                      <span>{p}</span>
                    </div>
                  ))}
                </td>
              ))}
            </tr>
            <tr>
              <th>{local("Trade-offs", "取舍")}</th>
              {items.map((it) => (
                <td key={it.id}>
                  {(it.tradeoffs ?? []).map((c, i) => (
                    <div key={i} className="ouiTradeoffItem">
                      <span className="ouiTradeoffMark">•</span>
                      <span>{c}</span>
                    </div>
                  ))}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RouteSecondaryScreen({
  itemId,
  travelMode = "driving",
}: {
  itemId?: string;
  travelMode?: PAppRouteTravelMode;
}) {
  const canvas = useOpenUICanvas();
  const target = itemId ? canvas.getItem(itemId) : undefined;
  const allPins = canvas
    .getAllItems()
    .filter((i) => typeof i.lat === "number" && typeof i.lng === "number");
  const origin = allPins.find((p) => p.id !== target?.id) ?? target;

  const [routeResult, setRouteResult] = useState<RoutePlanResult | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!target || !origin || typeof target.lat !== "number" || typeof target.lng !== "number") {
      return;
    }
    if (origin.id === target.id) return;
    let cancelled = false;
    setLoading(true);
    invokeZeroTokenPlugin<RoutePlanResult>("maps-routing", "plan_route", {
      fromLat: origin.lat,
      fromLng: origin.lng,
      toLat: target.lat,
      toLng: target.lng,
      mode: travelMode,
    })
      .then((res) => {
        if (!cancelled) {
          setRouteResult(res.ok ? res.data : null);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRouteResult(null);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [origin, target, travelMode]);

  if (!target || typeof target.lat !== "number" || typeof target.lng !== "number") {
    return (
      <div className="ouiSecondaryEmpty">
        <p>{local("Coordinates are required for route planning.", "路线规划需要有效坐标。")}</p>
      </div>
    );
  }

  const mapPins = [
    ...(origin && origin.id !== target.id && typeof origin.lat === "number" && typeof origin.lng === "number"
      ? [
          {
            id: origin.id,
            name: origin.name,
            lat: origin.lat,
            lng: origin.lng,
            badge: origin.badge,
          },
        ]
      : []),
    {
      id: target.id,
      name: target.name,
      lat: target.lat,
      lng: target.lng,
      badge: target.badge,
    },
  ];

  const modes: Array<{ id: PAppRouteTravelMode; label: string; Icon: typeof Car }> = [
    { id: "driving", label: local("Driving", "驾车"), Icon: Car },
    { id: "cycling", label: local("Cycling", "骑行"), Icon: Bike },
    { id: "walking", label: local("Walking", "步行"), Icon: Footprints },
  ];

  return (
    <section className="ouiRouteScreen" data-openui-screen="route">
      <header className="ouiRouteScreenHead">
        <h2>{target.name}</h2>
        <div className="ouiTravelModeGroup" role="radiogroup" aria-label={local("Travel mode", "出行方式")}>
          {modes.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={travelMode === id}
              className={travelMode === id ? "ouiModeBtn on" : "ouiModeBtn"}
              onClick={() => canvas.setRouteTravelMode(id)}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
        </div>
      </header>
      {target.address && <p className="ouiDetailAddr">{target.address}</p>}
      {loading && (
        <p className="ouiRouteMeta">{local("Calculating route…", "正在计算路线…")}</p>
      )}
      {!loading && routeResult && (
        <div className="ouiRouteMeta">
          <strong>{(routeResult.distanceMeters / 1000).toFixed(1)} km</strong>
          <span>·</span>
          <span>
            {Math.max(1, Math.round(routeResult.durationSeconds / 60))}{" "}
            {local("min", "分钟")}
          </span>
        </div>
      )}
      <SpatialMapView
        pins={mapPins}
        route={routeResult}
        selectedId={target.id}
        tall
        disablePinNavigation
      />
    </section>
  );
}

function ReaderSecondaryScreen({
  title,
  url,
  excerpt,
}: {
  title: string;
  url?: string;
  excerpt?: string;
}) {
  const safeUrl = safeExternalUrl(url);
  return (
    <article className="ouiDetailScreen" data-openui-screen="reader">
      <header className="ouiDetailHead">
        <h2>{title}</h2>
        {safeUrl && (
          <a
            className="ouiBtn secondary"
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={14} />
            {local("Open original", "打开原文")}
          </a>
        )}
      </header>
      {excerpt && <SafeMarkdown text={excerpt} />}
    </article>
  );
}

export function OpenUISecondaryScreenView() {
  const canvas = useOpenUICanvas();
  const route = canvas.activeRoute;
  if (route.kind === "home") return null;

  if (route.kind === "detail") {
    return <DetailSecondaryScreen itemId={route.itemId} />;
  }
  if (route.kind === "compare") {
    return <CompareSecondaryScreen itemIds={route.itemIds} />;
  }
  if (route.kind === "route") {
    return (
      <RouteSecondaryScreen
        itemId={route.itemId}
        travelMode={route.travelMode ?? "driving"}
      />
    );
  }
  if (route.kind === "reader") {
    return (
      <ReaderSecondaryScreen
        title={route.title}
        url={route.url}
        excerpt={route.excerpt}
      />
    );
  }
  return null;
}
