import { useEffect, useMemo, useState } from "react";
import { Check, Scale } from "lucide-react";
import { local } from "../../i18n.ts";
import { isAcceptableLoadedImage, resolvePAppMediaUrl } from "../../pappMedia.ts";
import {
  useOpenUICanvas,
  type OpenUIDrilldownItem,
  type OpenUIDrilldownRating,
  type OpenUIDrilldownSpec,
} from "../context.tsx";

export interface CompareItemData {
  id: string;
  name: string;
  badge?: string;
  summary?: string;
  specs: OpenUIDrilldownSpec[];
  ratings: OpenUIDrilldownRating[];
  pros: string[];
  tradeoffs: string[];
  imageUrl?: string;
  detailMarkdown?: string;
  sourceUrl?: string;
}

function normStr(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

function dedupeStrings(list: readonly string[], refs: readonly string[], max = 4): string[] {
  const refNorms = refs.map(normStr).filter(Boolean);
  const out: string[] = [];
  const seen: string[] = [];
  for (const raw of list) {
    const clean = String(raw ?? "").trim();
    const n = normStr(clean);
    if (n.length < 2) continue;
    if (seen.some((p) => p === n || p.includes(n) || n.includes(p))) continue;
    if (refNorms.some((r) => r === n)) continue;
    out.push(clean);
    seen.push(n);
    if (out.length >= max) break;
  }
  return out;
}

export function SafeCardImage({
  url,
  alt,
  className = "ouiCardImg",
}: {
  url?: string;
  alt: string;
  className?: string;
}) {
  const resolved = useMemo(() => resolvePAppMediaUrl(url), [url]);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    setHidden(false);
  }, [resolved]);

  if (!resolved || hidden) return null;

  return (
    <div className="ouiCardImgWrap">
      <img
        src={resolved}
        alt={alt}
        className={className}
        loading="lazy"
        decoding="async"
        onError={() => setHidden(true)}
        onLoad={(e) => {
          if (!isAcceptableLoadedImage(e.currentTarget)) {
            setHidden(true);
          }
        }}
      />
    </div>
  );
}

export function ComparisonArenaView({
  items,
  defaultSortDimension,
}: {
  items: readonly CompareItemData[];
  defaultSortDimension?: string;
}) {
  const canvas = useOpenUICanvas();
  const [activeDim, setActiveDim] = useState<string>(
    defaultSortDimension?.trim() || "__overall__",
  );
  const [selectedCompareIds, setSelectedCompareIds] = useState<string[]>([]);

  // Register items for detail / compare / map sync
  useEffect(() => {
    for (const item of items) {
      const drill: OpenUIDrilldownItem = {
        id: item.id,
        name: item.name,
        badge: item.badge,
        summary: item.summary,
        specs: item.specs,
        ratings: item.ratings,
        pros: item.pros,
        tradeoffs: item.tradeoffs,
        imageUrl: item.imageUrl,
        detailMarkdown: item.detailMarkdown,
        sourceUrl: item.sourceUrl,
      };
      canvas.registerItem(drill);
    }
  }, [items, canvas]);

  const dimensions = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      for (const r of item.ratings) {
        if (r.dimension?.trim()) set.add(r.dimension.trim());
      }
    }
    return Array.from(set);
  }, [items]);

  const sortedItems = useMemo(() => {
    const scoreFor = (item: CompareItemData): number => {
      if (activeDim === "__overall__") {
        if (item.ratings.length === 0) return 0;
        const avg =
          item.ratings.reduce(
            (sum, r) => sum + (r.maxScore > 0 ? r.score / r.maxScore : 0),
            0,
          ) / item.ratings.length;
        return avg;
      }
      const match = item.ratings.find((r) => r.dimension === activeDim);
      return match && match.maxScore > 0 ? match.score / match.maxScore : -1;
    };

    const focusId = canvas.focusedScenario?.targetId;
    return items
      .map((item, idx) => ({ item, idx, score: scoreFor(item) }))
      .sort((a, b) => {
        if (focusId) {
          const af = a.item.id === focusId ? 1 : 0;
          const bf = b.item.id === focusId ? 1 : 0;
          if (af !== bf) return bf - af;
        }
        if (b.score !== a.score) return b.score - a.score;
        return a.idx - b.idx;
      })
      .map((x) => x.item);
  }, [items, activeDim, canvas.focusedScenario]);

  const toggleCompare = (id: string) => {
    setSelectedCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 3) return [...prev.slice(1), id];
      return [...prev, id];
    });
  };

  if (items.length === 0) return null;

  return (
    <section className="ouiArena" data-openui-comparison-arena="true">
      {(dimensions.length > 0 || items.length >= 2) && (
        <div className="ouiArenaControls">
          {dimensions.length > 0 && (
            <div className="ouiDimPills" role="tablist" aria-label={local("Sort by dimension", "按维度排序")}>
              <button
                type="button"
                className={activeDim === "__overall__" ? "ouiDimPill on" : "ouiDimPill"}
                onClick={() => setActiveDim("__overall__")}
              >
                {local("Overall", "综合推荐")}
              </button>
              {dimensions.map((dim) => (
                <button
                  key={dim}
                  type="button"
                  className={activeDim === dim ? "ouiDimPill on" : "ouiDimPill"}
                  onClick={() => setActiveDim(dim)}
                >
                  {dim}
                </button>
              ))}
            </div>
          )}
          {selectedCompareIds.length >= 2 && (
            <button
              type="button"
              className="ouiCompareLaunchBtn"
              onClick={() => canvas.openCompare(selectedCompareIds)}
            >
              <Scale size={14} />
              {local(
                `Compare (${selectedCompareIds.length})`,
                `横向对比 (${selectedCompareIds.length})`,
              )}
            </button>
          )}
        </div>
      )}

      <div className="ouiArenaGrid">
        {sortedItems.map((item) => {
          const isFocused = canvas.focusedScenario?.targetId === item.id;
          const isCompared = selectedCompareIds.includes(item.id);
          const isHovered = canvas.hoveredItemId === item.id;
          const cleanPros = dedupeStrings(item.pros, [item.name, item.summary || ""], 4);
          const cleanTradeoffs = dedupeStrings(
            item.tradeoffs,
            [item.name, item.summary || "", ...cleanPros],
            3,
          );

          return (
            <article
              key={item.id}
              className={
                "ouiCompareCard" +
                (isFocused ? " focused" : "") +
                (isHovered ? " hovered" : "")
              }
              data-compare-item-id={item.id}
              onClick={() =>
                canvas.openDetail({
                  id: item.id,
                  name: item.name,
                  badge: item.badge,
                  summary: item.summary,
                  specs: item.specs,
                  ratings: item.ratings,
                  pros: cleanPros,
                  tradeoffs: cleanTradeoffs,
                  imageUrl: item.imageUrl,
                  detailMarkdown: item.detailMarkdown,
                  sourceUrl: item.sourceUrl,
                })
              }
              onMouseEnter={() => canvas.setHoveredItemId(item.id)}
              onMouseLeave={() => canvas.setHoveredItemId(undefined)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  canvas.openDetail({
                    id: item.id,
                    name: item.name,
                    badge: item.badge,
                    summary: item.summary,
                    specs: item.specs,
                    ratings: item.ratings,
                    pros: cleanPros,
                    tradeoffs: cleanTradeoffs,
                    imageUrl: item.imageUrl,
                    detailMarkdown: item.detailMarkdown,
                    sourceUrl: item.sourceUrl,
                  });
                }
              }}
            >
              <SafeCardImage url={item.imageUrl} alt={item.name} />
              <div className="ouiCompareCardBody">
                <header className="ouiCompareHead">
                  <div className="ouiCompareTitleWrap">
                    <h3 className="ouiCompareTitle">{item.name}</h3>
                    {item.badge && <span className="ouiBadge">{item.badge}</span>}
                  </div>
                  {items.length >= 2 && (
                    <button
                      type="button"
                      className={isCompared ? "ouiCompareCheck on" : "ouiCompareCheck"}
                      aria-pressed={isCompared}
                      title={local("Add to side-by-side compare", "加入横向对比")}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleCompare(item.id);
                      }}
                    >
                      {isCompared ? <Check size={13} /> : <Scale size={13} />}
                    </button>
                  )}
                </header>

                {item.summary && <p className="ouiCompareSummary">{item.summary}</p>}

                {item.specs.length > 0 && (
                  <dl className="ouiSpecChips">
                    {item.specs.slice(0, 6).map((sp, i) => (
                      <div key={i} className="ouiSpecChip">
                        <dt>{sp.label}</dt>
                        <dd>{sp.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}

                {item.ratings.length > 0 && (
                  <div className="ouiRatingList">
                    {item.ratings.slice(0, 5).map((r, i) => {
                      const max = r.maxScore > 0 ? r.maxScore : 10;
                      const pct = Math.max(0, Math.min(100, (r.score / max) * 100));
                      const emphasized = activeDim === r.dimension;
                      return (
                        <div
                          key={i}
                          className={emphasized ? "ouiRatingRow emphasized" : "ouiRatingRow"}
                        >
                          <div className="ouiRatingMeta">
                            <span>{r.dimension}</span>
                            <strong>
                              {Number.isInteger(r.score) ? r.score : r.score.toFixed(1)}
                              <small>/{max}</small>
                            </strong>
                          </div>
                          <div className="ouiRatingTrack">
                            <div
                              className="ouiRatingFill"
                              style={{ width: `${pct.toFixed(1)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {(cleanPros.length > 0 || cleanTradeoffs.length > 0) && (
                  <div className="ouiProConList">
                    {cleanPros.map((pro, i) => (
                      <div key={`p-${i}`} className="ouiProItem">
                        <span className="ouiProMark" aria-hidden="true">✓</span>
                        <span>{pro}</span>
                      </div>
                    ))}
                    {cleanTradeoffs.map((con, i) => (
                      <div key={`c-${i}`} className="ouiTradeoffItem">
                        <span className="ouiTradeoffMark" aria-hidden="true">•</span>
                        <span>{con}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
