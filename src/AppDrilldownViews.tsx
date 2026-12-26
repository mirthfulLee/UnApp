import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Columns2,
  ExternalLink,
  LoaderCircle,
  Mail,
  RefreshCw,
  Search,
  ShoppingBag,
  Star,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { local } from "./i18n.ts";
import { SubSurfaceStream } from "./SubSurfaceStream.tsx";
import { PAppRouteBar } from "./PAppRouteBar.tsx";
import type { PAppRouteHandle } from "./pappRouter.ts";
import type {
  ArticleDetailResult,
  MailMessageDetail,
  MailMessageSummary,
  ProductDetailResult,
  ProductSearchItem,
  SearchResultItem,
} from "./servicePluginTypes.ts";
import {
  createDrilldownHistory,
  fetchProductDetailZeroToken,
  goBackDrilldownHistory,
  goForwardDrilldownHistory,
  isSafeExternalHref,
  isSafeInlineImageSrc,
  jumpDrilldownHistory,
  listMailMessagesZeroToken,
  peekDrilldown,
  pushDrilldownHistory,
  readArticleZeroToken,
  readMailMessageZeroToken,
  searchArticlesZeroToken,
  searchProductsZeroToken,
  type DrilldownHistory,
} from "./pluginClient.ts";
import type { Field, Row } from "./studio.ts";
import "./drilldown.css";

// ============================================================================
// 1. Taobao-style Multi-Level Shopping View:
//    Level 1: Product Cards Wall / List (search, filter, sort, compare select)
//    Level 2: Product Detail Page (instant skeleton + 0-Token specs/pros/cons + on-demand AI advice)
//    Level 3: Side-by-Side Spec Comparison Matrix (2-4 products)
// ============================================================================

type ShopPluginId = "shopping-compare" | "cn-shopping" | "amazon-shopping";
type ShopLevel = "list" | "detail" | "compare";

type ShopSort = "default" | "price_asc" | "price_desc" | "rating_desc";

function formatProductPrice(item: {
  price?: number;
  priceText?: string;
  currency?: string;
}): string {
  if (item.priceText) return item.priceText;
  if (typeof item.price === "number" && Number.isFinite(item.price)) {
    const sym = item.currency === "USD" ? "$" : item.currency === "EUR" ? "€" : "¥";
    return `${sym}${item.price}`;
  }
  return local("Check price", "查看实时价");
}

function getScrollerElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".scroller");
}

export function ShoppingDrilldownView({
  initialQuery = "",
  initialBudget = "",
  surfaceId = "discover-shop",
  onQueryChange,
  onBudgetChange,
  onRegisterRouteController,
}: {
  initialQuery?: string;
  initialBudget?: string;
  surfaceId?: string;
  onQueryChange?: (q: string) => void;
  onBudgetChange?: (b: string) => void;
  onRegisterRouteController?: (handle: PAppRouteHandle | null) => void;
}) {
  const [pluginId, setPluginId] = useState<ShopPluginId>("shopping-compare");
  const [query, setQuery] = useState(initialQuery);
  const [items, setItems] = useState<ProductSearchItem[]>([]);
  const [directLinks, setDirectLinks] = useState<Record<string, string>>({});
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [hasSearched, setHasSearched] = useState(false);

  // Level 1 local filter / sort / compare state (100% preserved across drilldown & back!)
  const [filterText, setFilterText] = useState("");
  const [budget, setBudget] = useState(initialBudget);
  const [sort, setSort] = useState<ShopSort>("default");
  const [compareIds, setCompareIds] = useState<string[]>([]);

  // Detail cache keyed by URL (0-Token deep fetch, never re-fetches unnecessarily)
  const [detailCache, setDetailCache] = useState<Record<string, ProductDetailResult>>({});
  const [detailLoadingUrl, setDetailLoadingUrl] = useState<string>("");
  const [detailError, setDetailError] = useState("");

  // Multi-level navigation history (Back + Forward)
  const [history, setHistory] = useState<
    DrilldownHistory<ShopLevel, { productId?: string }>
  >(() => createDrilldownHistory("list", local("Products", "商品列表")));
  const stack = history.stack;
  const activeEntry = peekDrilldown(stack);
  const canGoBack = stack.length > 1;
  const canGoForward = history.forward.length > 0;
  const historyRef = useRef(history);
  historyRef.current = history;
  const searchAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const didAutoSearchRef = useRef(false);

  const runSearch = async (targetQuery: string, targetPlugin: ShopPluginId = pluginId) => {
    const clean = targetQuery.trim();
    if (!clean) return;
    searchAbortRef.current?.abort();
    const ctrl = new AbortController();
    searchAbortRef.current = ctrl;
    setSearching(true);
    setSearchError("");
    setHasSearched(true);
    onQueryChange?.(clean);
    const res = await searchProductsZeroToken(targetPlugin, clean, 10, ctrl.signal);
    if (ctrl.signal.aborted) return;
    setSearching(false);
    if (!res.ok) {
      if (res.error) setSearchError(res.error);
      return;
    }
    setItems(res.data.items ?? []);
    setDirectLinks(res.data.directLinks ?? {});
  };

  useEffect(() => {
    if (didAutoSearchRef.current) return;
    didAutoSearchRef.current = true;
    if (initialQuery.trim()) {
      void runSearch(initialQuery.trim(), pluginId);
    }
    return () => {
      searchAbortRef.current?.abort();
      detailAbortRef.current?.abort();
    };
  }, []);

  const loadProductDetail = async (product: ProductSearchItem) => {
    if (detailCache[product.url]) return;
    detailAbortRef.current?.abort();
    const ctrl = new AbortController();
    detailAbortRef.current = ctrl;
    setDetailLoadingUrl(product.url);
    setDetailError("");
    const res = await fetchProductDetailZeroToken(
      pluginId,
      product.url,
      product.title,
      ctrl.signal,
    );
    if (ctrl.signal.aborted) return;
    setDetailLoadingUrl((cur) => (cur === product.url ? "" : cur));
    if (!res.ok) {
      if (res.error) setDetailError(res.error);
      return;
    }
    setDetailCache((prev) => ({ ...prev, [product.url]: res.data }));
  };

  const filteredItems = useMemo(() => {
    const kw = filterText.trim().toLowerCase();
    const maxPrice = budget.trim() ? Number(budget) : Infinity;
    const list = items.filter((item) => {
      if (Number.isFinite(maxPrice) && maxPrice > 0 && typeof item.price === "number") {
        if (item.price > maxPrice) return false;
      }
      if (!kw) return true;
      const hay = `${item.title} ${item.brand ?? ""} ${item.highlights.join(" ")}`.toLowerCase();
      return hay.includes(kw);
    });
    if (sort === "price_asc") {
      return [...list].sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
    }
    if (sort === "price_desc") {
      return [...list].sort((a, b) => (b.price ?? -Infinity) - (a.price ?? -Infinity));
    }
    if (sort === "rating_desc") {
      return [...list].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
    }
    return list;
  }, [items, filterText, budget, sort]);

  const toggleCompare = (productId: string) => {
    setCompareIds((prev) =>
      prev.includes(productId)
        ? prev.filter((id) => id !== productId)
        : prev.length < 4
          ? [...prev, productId]
          : prev,
    );
  };

  const openDetail = (product: ProductSearchItem) => {
    const scrollTop = getScrollerElement()?.scrollTop ?? 0;
    setHistory((prev) =>
      pushDrilldownHistory(
        prev,
        {
          level: "detail",
          title: product.title,
          payload: { productId: product.id },
        },
        {
          filterText,
          sort,
          budget,
          selectedIds: compareIds,
          scrollTop,
        },
      ),
    );
    requestAnimationFrame(() => getScrollerElement()?.scrollTo(0, 0));
    void loadProductDetail(product);
  };

  const openCompare = () => {
    const targets = items.filter((it) => compareIds.includes(it.id));
    if (targets.length < 2) return;
    const scrollTop = getScrollerElement()?.scrollTop ?? 0;
    setHistory((prev) =>
      pushDrilldownHistory(
        prev,
        {
          level: "compare",
          title: local(`Compare (${targets.length})`, `参数比价（${targets.length} 款）`),
        },
        {
          filterText,
          sort,
          budget,
          selectedIds: compareIds,
          scrollTop,
        },
      ),
    );
    requestAnimationFrame(() => getScrollerElement()?.scrollTo(0, 0));
    // 0-Token hydrate any missing product details in parallel
    for (const item of targets) {
      if (!detailCache[item.url]) {
        void fetchProductDetailZeroToken(pluginId, item.url, item.title).then((res) => {
          if (res.ok) {
            setDetailCache((prev) => ({ ...prev, [item.url]: res.data }));
          }
        });
      }
    }
  };

  const applyRestoredShopSnap = useCallback(
    (restoredSnapshot?: {
      filterText?: string;
      sort?: string;
      budget?: string;
      selectedIds?: string[];
      scrollTop: number;
    }) => {
      if (!restoredSnapshot) return;
      if (restoredSnapshot.filterText !== undefined)
        setFilterText(restoredSnapshot.filterText);
      if (restoredSnapshot.sort !== undefined)
        setSort(restoredSnapshot.sort as ShopSort);
      if (restoredSnapshot.budget !== undefined)
        setBudget(restoredSnapshot.budget);
      if (restoredSnapshot.selectedIds)
        setCompareIds(restoredSnapshot.selectedIds);
      requestAnimationFrame(() =>
        getScrollerElement()?.scrollTo(0, restoredSnapshot.scrollTop),
      );
    },
    [],
  );

  const handleBack = useCallback((): boolean => {
    const { history: nextHistory, restoredSnapshot, changed } =
      goBackDrilldownHistory(historyRef.current, {
        scrollTop: getScrollerElement()?.scrollTop ?? 0,
      });
    if (!changed) return false;
    setHistory(nextHistory);
    applyRestoredShopSnap(restoredSnapshot);
    return true;
  }, [applyRestoredShopSnap]);

  const handleForward = useCallback((): boolean => {
    const { history: nextHistory, restoredSnapshot, changed } =
      goForwardDrilldownHistory(historyRef.current, {
        filterText,
        sort,
        budget,
        selectedIds: compareIds,
        scrollTop: getScrollerElement()?.scrollTop ?? 0,
      });
    if (!changed) return false;
    setHistory(nextHistory);
    applyRestoredShopSnap(restoredSnapshot);
    return true;
  }, [filterText, sort, budget, compareIds, applyRestoredShopSnap]);

  const handleBreadcrumb = (idx: number) => {
    const { history: nextHistory, restoredSnapshot, changed } =
      jumpDrilldownHistory(historyRef.current, idx, {
        scrollTop: getScrollerElement()?.scrollTop ?? 0,
      });
    if (!changed) return;
    setHistory(nextHistory);
    applyRestoredShopSnap(restoredSnapshot);
  };

  useEffect(() => {
    if (!onRegisterRouteController) return;
    onRegisterRouteController({
      canGoBack,
      canGoForward,
      goBack: handleBack,
      goForward: handleForward,
      activeScreen: activeEntry.level,
      activeTitle: activeEntry.title,
    });
  }, [
    onRegisterRouteController,
    canGoBack,
    canGoForward,
    handleBack,
    handleForward,
    activeEntry.level,
    activeEntry.title,
  ]);
  useEffect(() => () => onRegisterRouteController?.(null), [onRegisterRouteController]);

  const currentProduct =
    activeEntry.level === "detail"
      ? items.find((it) => it.id === activeEntry.payload?.productId)
      : undefined;
  const currentDetail = currentProduct ? detailCache[currentProduct.url] : undefined;
  const comparedProducts = useMemo(
    () => items.filter((it) => compareIds.includes(it.id)),
    [items, compareIds],
  );

  // Build unified spec keys across compared products
  const compareSpecKeys = useMemo(() => {
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const p of comparedProducts) {
      const det = detailCache[p.url];
      if (!det?.specs) continue;
      for (const k of Object.keys(det.specs)) {
        if (!seen.has(k)) {
          seen.add(k);
          keys.push(k);
        }
      }
    }
    return keys;
  }, [comparedProducts, detailCache]);

  const lowestComparePrice = useMemo(() => {
    const prices = comparedProducts
      .map((p) => detailCache[p.url]?.price ?? p.price)
      .filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0);
    return prices.length ? Math.min(...prices) : null;
  }, [comparedProducts, detailCache]);

  // Compact single-product summary for on-demand AI buying advice (0-Token until clicked!)
  const adviceFields: Field[] = useMemo(
    () => [
      { id: "title", label: local("Product", "商品"), type: "text", required: true, options: [] },
      { id: "price", label: local("Price", "价格"), type: "number", required: false, options: [] },
      { id: "specs", label: local("Specs", "核心参数"), type: "text", required: false, options: [] },
    ],
    [],
  );

  const adviceRows: Row[] = useMemo(() => {
    if (!currentProduct) return [];
    const specSummary = currentDetail?.specs
      ? Object.entries(currentDetail.specs)
          .slice(0, 5)
          .map(([k, v]) => `${k}:${v}`)
          .join(" / ")
      : currentProduct.highlights.join(" / ");
    return [
      {
        id: currentProduct.id,
        values: {
          title: currentProduct.title,
          price: String(currentDetail?.price ?? currentProduct.price ?? ""),
          specs: specSummary,
        },
      },
    ];
  }, [currentProduct, currentDetail]);

  const advicePrompt = currentProduct
    ? local(
        `Buying advice for "${currentProduct.title}" (${formatProductPrice(currentDetail ?? currentProduct)}): evaluate value, ideal users, and watchouts.`,
        `选购建议：「${currentProduct.title}」（${formatProductPrice(currentDetail ?? currentProduct)}），结合参数与优缺点给出适用人群、性价比与避坑建议。`,
      )
    : "";

  const sources: ReadonlyArray<{ id: ShopPluginId; label: string }> = [
    { id: "shopping-compare", label: local("All-web Compare", "全网比价") },
    { id: "cn-shopping", label: local("JD / Taobao / SMZDM", "国内商城") },
    { id: "amazon-shopping", label: "Amazon" },
  ];

  const quickKeywords = [
    local("Noise-cancelling headphones", "降噪耳机"),
    local("Mechanical keyboard", "机械键盘"),
    local("GaN charger", "氮化镓充电器"),
    local("Commuter backpack", "通勤双肩包"),
  ];

  return (
    <div
      className="ddRoot"
      data-shopping-drilldown=""
      data-drilldown-level={activeEntry.level}
      data-drilldown-depth={stack.length}
    >
      {/* Multi-level breadcrumb & back/forward route bar */}
      <PAppRouteBar
        breadcrumbs={stack.map((entry, idx) => ({
          title: entry.title,
          index: idx,
          isCurrent: idx === stack.length - 1,
        }))}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        hasHistory={canGoBack || canGoForward}
        backClassName="ddBackBtn"
        crumbsClassName="ddBreadcrumbs"
        crumbBtnClassName="ddCrumbBtn"
        onBack={() => {
          handleBack();
        }}
        onForward={() => {
          handleForward();
        }}
        onBreadcrumb={handleBreadcrumb}
      />

      {/* ==================== LEVEL 1: PRODUCT CARDS WALL ==================== */}
      <div hidden={activeEntry.level !== "list"} data-shopping-list-view="">
        <div className="ddRoot">
          <div className="ddSourceTabs" role="tablist" aria-label={local("Shopping source", "比价来源")}>
            {sources.map((src) => (
              <button
                key={src.id}
                type="button"
                role="tab"
                aria-selected={pluginId === src.id}
                className={"ddPillBtn" + (pluginId === src.id ? " active" : "")}
                data-shop-source={src.id}
                onClick={() => {
                  setPluginId(src.id);
                  if (query.trim()) void runSearch(query, src.id);
                }}
              >
                <ShoppingBag size={14} />
                {src.label}
              </button>
            ))}
          </div>

          <form
            className="exForm"
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch(query);
            }}
          >
            <input
              className="field"
              aria-label={local("Product keyword", "商品关键词")}
              data-shop-search-input=""
              placeholder={local(
                "Search headphones, keyboards, laptops…",
                "搜降噪耳机、机械键盘、充电器、双肩包…",
              )}
              maxLength={140}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              type="submit"
              className="primary"
              data-shop-search-submit=""
              disabled={searching || !query.trim()}
            >
              {searching ? <LoaderCircle size={15} className="spin" /> : <Search size={15} />}
              {local("Search", "搜索商品")}
            </button>
          </form>

          {!items.length && !searching && (
            <div className="ddQuickPills">
              {quickKeywords.map((kw) => (
                <button
                  key={kw}
                  type="button"
                  className="ddPillBtn"
                  data-shop-quick={kw}
                  onClick={() => {
                    setQuery(kw);
                    void runSearch(kw);
                  }}
                >
                  {kw}
                </button>
              ))}
            </div>
          )}

          {searchError && (
            <p role="alert" className="error">
              {searchError}
            </p>
          )}

          {items.length > 0 && (
            <div className="ddFilterBar" data-shop-filter-bar="">
              <input
                type="search"
                className="field"
                aria-label={local("Filter results", "结果内筛选")}
                data-shop-filter-input=""
                placeholder={local("Filter by brand or feature…", "在结果中筛选型号/亮点…")}
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
              />
              <input
                type="number"
                className="field"
                min={0}
                step={10}
                aria-label={local("Max price", "最高价格")}
                data-shop-budget-input=""
                placeholder={local("Max price", "价格上限")}
                value={budget}
                onChange={(e) => {
                  setBudget(e.target.value);
                  onBudgetChange?.(e.target.value);
                }}
              />
              <select
                className="field"
                aria-label={local("Sort products", "商品排序")}
                data-shop-sort-select=""
                value={sort}
                onChange={(e) => setSort(e.target.value as ShopSort)}
              >
                <option value="default">{local("Default order", "综合排序")}</option>
                <option value="price_asc">{local("Price: low to high", "价格从低到高")}</option>
                <option value="price_desc">{local("Price: high to low", "价格从高到低")}</option>
                <option value="rating_desc">{local("Highest rated", "评分优先")}</option>
              </select>
            </div>
          )}

          {/* Sticky / floating compare bar when items are selected */}
          {compareIds.length > 0 && (
            <div className="ddCompareFloatBar" data-shop-compare-bar="">
              <div>
                <strong>
                  {local(
                    `Selected for comparison (${compareIds.length}/4)`,
                    `已勾选对比商品（${compareIds.length}/4）`,
                  )}
                </strong>
                {compareIds.length < 2 && (
                  <small style={{ marginLeft: 8 }}>
                    {local("Select at least 2 items to compare side by side", "再选 1 款即可开始横向对比")}
                  </small>
                )}
              </div>
              <div className="ddDetailActions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setCompareIds([])}
                >
                  {local("Clear", "清空")}
                </button>
                <button
                  type="button"
                  className="primary"
                  data-open-compare-btn=""
                  disabled={compareIds.length < 2}
                  onClick={openCompare}
                >
                  <Columns2 size={15} />
                  {local(`Compare selected (${compareIds.length})`, `对比已选 (${compareIds.length})`)}
                </button>
              </div>
            </div>
          )}

          {searching && !items.length && (
            <div className="ddSkeleton" role="status">
              <div className="ddSkeletonBar" style={{ width: "60%" }} />
              <div className="ddSkeletonBar" style={{ width: "85%" }} />
              <div className="ddSkeletonBar" style={{ width: "45%" }} />
            </div>
          )}

          {filteredItems.length > 0 ? (
            <div className="ddProductGrid" data-product-grid="">
              {filteredItems.map((item) => {
                const isSelected = compareIds.includes(item.id);
                return (
                  <article
                    key={item.id}
                    className={"ddProductCard" + (isSelected ? " selected" : "")}
                    data-product-card={item.id}
                    tabIndex={0}
                    onClick={() => openDetail(item)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openDetail(item);
                      }
                    }}
                  >
                    <div className="ddProductHero">
                      <span className="ddPriceTag">{formatProductPrice(item)}</span>
                      {typeof item.rating === "number" && (
                        <span className="ddRatingBadge">
                          <Star size={12} fill="currentColor" />
                          {item.rating.toFixed(1)}
                        </span>
                      )}
                    </div>
                    <h3 className="ddProductTitle">{item.title}</h3>
                    <div className="ddProductMeta">
                      {item.brand && <span>{item.brand}</span>}
                      <span>{item.source}</span>
                    </div>
                    {item.highlights.length > 0 && (
                      <div className="ddChipRow">
                        {item.highlights.slice(0, 4).map((hl) => (
                          <span key={hl} className="ddChip">
                            {hl}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="ddCardFoot" onClick={(e) => e.stopPropagation()}>
                      <label className="ddCheckLabel">
                        <input
                          type="checkbox"
                          data-compare-toggle={item.id}
                          checked={isSelected}
                          disabled={!isSelected && compareIds.length >= 4}
                          onChange={() => toggleCompare(item.id)}
                        />
                        {isSelected ? local("Comparing", "已选对比") : local("Compare", "加入对比")}
                      </label>
                      <button
                        type="button"
                        className="secondary"
                        style={{ minHeight: 30, padding: "4px 10px", fontSize: 12 }}
                        onClick={() => openDetail(item)}
                      >
                        {local("Details", "看详情")}
                        <ChevronRight size={13} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            hasSearched &&
            !searching && (
              <div className="ddEmptyState">
                {items.length > 0
                  ? local(
                      "No items match your current filter or price cap.",
                      "当前筛选或价格上限下暂无匹配商品，试试放宽条件。",
                    )
                  : local(
                      "No matching products found. Try another keyword.",
                      "暂未找到匹配商品，试试换个关键词。",
                    )}
              </div>
            )
          )}

          {Object.keys(directLinks).length > 0 && (
            <div className="ddQuickPills">
              {Object.entries(directLinks).map(([name, href]) =>
                isSafeExternalHref(href) ? (
                  <a
                    key={name}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ddExternalLinkBtn"
                  >
                    {local(`Open ${name.toUpperCase()}`, `前往 ${name.toUpperCase()} 搜索`)}
                    <ExternalLink size={13} />
                  </a>
                ) : null,
              )}
            </div>
          )}
        </div>
      </div>

      {/* ==================== LEVEL 2: TAOBAO-STYLE PRODUCT DETAIL ==================== */}
      {activeEntry.level === "detail" && currentProduct && (
        <section
          className="ddDetailPage"
          data-product-detail-view={currentProduct.id}
          aria-label={currentProduct.title}
        >
          <div className="ddDetailHeaderCard">
            {currentDetail?.images?.find(isSafeInlineImageSrc) && (
              <img
                src={currentDetail.images.find(isSafeInlineImageSrc)}
                alt={currentDetail.title || currentProduct.title}
                style={{
                  maxHeight: 220,
                  width: "100%",
                  objectFit: "contain",
                  borderRadius: 10,
                  background: "#f6f9f9",
                }}
              />
            )}
            <div className="ddDetailPriceRow">
              <span className="ddDetailPriceBig">
                {formatProductPrice(currentDetail ?? currentProduct)}
              </span>
              <div className="ddProductMeta">
                {(currentDetail?.brand || currentProduct.brand) && (
                  <span className="ddChip">{currentDetail?.brand || currentProduct.brand}</span>
                )}
                {currentDetail?.availability && (
                  <span className="ddChip">{currentDetail.availability}</span>
                )}
                {typeof (currentDetail?.rating ?? currentProduct.rating) === "number" && (
                  <span className="ddRatingBadge">
                    <Star size={12} fill="currentColor" />
                    {(currentDetail?.rating ?? currentProduct.rating)!.toFixed(1)}
                    {currentDetail?.reviewCount
                      ? ` (${currentDetail.reviewCount} ${local("reviews", "条评价")})`
                      : ""}
                  </span>
                )}
              </div>
            </div>

            <h2 style={{ margin: 0, fontSize: 20 }}>
              {currentDetail?.title || currentProduct.title}
            </h2>

            {currentProduct.highlights.length > 0 && (
              <div className="ddChipRow">
                {currentProduct.highlights.map((hl) => (
                  <span key={hl} className="ddChip">
                    {hl}
                  </span>
                ))}
              </div>
            )}

            {currentDetail?.description && (
              <p style={{ margin: 0, color: "var(--text)", lineHeight: 1.65 }}>
                {currentDetail.description}
              </p>
            )}

            <div className="ddDetailActions">
              {isSafeExternalHref(currentDetail?.url || currentProduct.url) && (
                <a
                  href={currentDetail?.url || currentProduct.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ddExternalLinkBtn"
                  data-product-external-link=""
                >
                  {local("Open product page", "前往原商品页")}
                  <ExternalLink size={14} />
                </a>
              )}
              <button
                type="button"
                className={compareIds.includes(currentProduct.id) ? "primary" : "secondary"}
                data-detail-compare-toggle=""
                disabled={!compareIds.includes(currentProduct.id) && compareIds.length >= 4}
                onClick={() => toggleCompare(currentProduct.id)}
              >
                <CheckCircle2 size={15} />
                {compareIds.includes(currentProduct.id)
                  ? local("Added to compare", "已加入比价")
                  : local("Add to compare", "加入比价")}
              </button>
              {compareIds.length >= 2 && (
                <button
                  type="button"
                  className="primary"
                  data-detail-open-compare=""
                  onClick={openCompare}
                >
                  <Columns2 size={15} />
                  {local(`Start comparing (${compareIds.length})`, `开始对比 (${compareIds.length} 款)`)}
                </button>
              )}
            </div>
          </div>

          {detailLoadingUrl === currentProduct.url && !currentDetail && (
            <div className="ddSectionCard" role="status" data-detail-skeleton="">
              <div className="ddTopBar">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <LoaderCircle size={15} className="spin" />
                  {local("Loading full specs & pros/cons…", "正在拉取完整规格参数与口碑拆解…")}
                </span>
              </div>
              <div className="ddSkeleton">
                <div className="ddSkeletonBar" style={{ width: "70%" }} />
                <div className="ddSkeletonBar" style={{ width: "92%" }} />
                <div className="ddSkeletonBar" style={{ width: "55%" }} />
              </div>
            </div>
          )}

          {detailError && !currentDetail && (
            <p role="alert" className="error">
              {detailError}
            </p>
          )}

          {/* Structured Specs Table */}
          {currentDetail && Object.keys(currentDetail.specs).length > 0 && (
            <div className="ddSectionCard" data-product-specs="">
              <h3>{local("Specifications", "规格参数")}</h3>
              <table className="ddSpecsTable">
                <tbody>
                  {Object.entries(currentDetail.specs).map(([k, v]) => (
                    <tr key={k}>
                      <th>{k}</th>
                      <td>{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Pros & Cons Breakdown */}
          {currentDetail &&
            (currentDetail.pros.length > 0 || currentDetail.cons.length > 0) && (
              <div className="ddProsConsGrid">
                {currentDetail.pros.length > 0 && (
                  <div className="ddProsBox" data-product-pros="">
                    <h4>
                      <ThumbsUp size={15} />
                      {local("Highlights & Pros", "核心优势")}
                    </h4>
                    <ul>
                      {currentDetail.pros.map((pro, idx) => (
                        <li key={idx}>{pro}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {currentDetail.cons.length > 0 && (
                  <div className="ddConsBox" data-product-cons="">
                    <h4>
                      <ThumbsDown size={15} />
                      {local("Tradeoffs & Cons", "需要注意")}
                    </h4>
                    <ul>
                      {currentDetail.cons.map((con, idx) => (
                        <li key={idx}>{con}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

          {/* On-Demand AI Buying Advice (autoStart=false -> ZERO model tokens unless clicked!) */}
          <SubSurfaceStream
            parentSurfaceId={surfaceId}
            slotId={`product-advice-${currentProduct.id}`}
            prompt={advicePrompt}
            rows={adviceRows}
            fields={adviceFields}
            autoStart={false}
            buttonLabel={local("AI Buying Advice", "AI 深度选购建议")}
          />
        </section>
      )}

      {/* ==================== LEVEL 3: SIDE-BY-SIDE SPEC COMPARISON MATRIX ==================== */}
      {activeEntry.level === "compare" && (
        <section
          className="ddDetailPage"
          data-product-compare-view=""
          aria-label={local("Product comparison", "商品参数比价")}
        >
          <div className="ddTopBar">
            <h2 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <Columns2 size={18} />
              {local(
                `Side-by-Side Comparison (${comparedProducts.length})`,
                `横向参数比价（${comparedProducts.length} 款）`,
              )}
            </h2>
          </div>

          {comparedProducts.length < 2 ? (
            <div className="ddEmptyState">
              {local(
                "Select 2 to 4 products from the list to compare specs side by side.",
                "请在商品列表中勾选 2–4 款商品进行横向对比。",
              )}
            </div>
          ) : (
            <div className="ddCompareScroll" data-product-compare-matrix="">
              <table className="ddCompareTable">
                <thead>
                  <tr>
                    <th className="ddCompareLabelCell">{local("Item", "对比项")}</th>
                    {comparedProducts.map((p) => {
                      const det = detailCache[p.url];
                      const pPrice = det?.price ?? p.price;
                      return (
                        <th key={p.id} data-compare-col={p.id}>
                          <div style={{ display: "grid", gap: 6 }}>
                            <span>{det?.title || p.title}</span>
                            <div className="ddChipRow">
                              {lowestComparePrice !== null && pPrice === lowestComparePrice && (
                                <span
                                  className="ddChip"
                                  style={{ background: "#dcf5e8", color: "#0d5f41" }}
                                >
                                  {local("Lowest price", "最低价")}
                                </span>
                              )}
                              <button
                                type="button"
                                className="secondary"
                                style={{ minHeight: 26, padding: "2px 8px", fontSize: 12 }}
                                onClick={() => openDetail(p)}
                              >
                                {local("Details", "看详情")}
                              </button>
                            </div>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="ddCompareLabelCell">{local("Price", "参考价格")}</td>
                    {comparedProducts.map((p) => (
                      <td key={p.id}>
                        <strong className="ddPriceTag" style={{ fontSize: 16 }}>
                          {formatProductPrice(detailCache[p.url] ?? p)}
                        </strong>
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="ddCompareLabelCell">{local("Brand", "品牌 / 来源")}</td>
                    {comparedProducts.map((p) => (
                      <td key={p.id}>
                        {detailCache[p.url]?.brand || p.brand || p.source}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="ddCompareLabelCell">{local("Highlights", "核心卖点")}</td>
                    {comparedProducts.map((p) => (
                      <td key={p.id}>
                        <div className="ddChipRow">
                          {p.highlights.slice(0, 4).map((h) => (
                            <span key={h} className="ddChip">
                              {h}
                            </span>
                          ))}
                        </div>
                      </td>
                    ))}
                  </tr>
                  {compareSpecKeys.map((specKey) => {
                    const vals = comparedProducts.map(
                      (p) => detailCache[p.url]?.specs?.[specKey] ?? "—",
                    );
                    const hasDiff = new Set(vals).size > 1;
                    return (
                      <tr
                        key={specKey}
                        className={hasDiff ? "ddCompareRowDiff" : undefined}
                        data-compare-spec-row={specKey}
                      >
                        <td className="ddCompareLabelCell">{specKey}</td>
                        {vals.map((val, i) => (
                          <td key={`${specKey}-${i}`}>{val}</td>
                        ))}
                      </tr>
                    );
                  })}
                  <tr>
                    <td className="ddCompareLabelCell">{local("Pros", "核心优势")}</td>
                    {comparedProducts.map((p) => (
                      <td key={p.id}>
                        {(detailCache[p.url]?.pros ?? []).length > 0 ? (
                          <ul style={{ margin: 0, paddingLeft: 16 }}>
                            {detailCache[p.url]!.pros.map((pro, i) => (
                              <li key={i}>{pro}</li>
                            ))}
                          </ul>
                        ) : (
                          "—"
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="ddCompareLabelCell">{local("Cons", "需要注意")}</td>
                    {comparedProducts.map((p) => (
                      <td key={p.id}>
                        {(detailCache[p.url]?.cons ?? []).length > 0 ? (
                          <ul style={{ margin: 0, paddingLeft: 16 }}>
                            {detailCache[p.url]!.cons.map((con, i) => (
                              <li key={i}>{con}</li>
                            ))}
                          </ul>
                        ) : (
                          "—"
                        )}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// ============================================================================
// 2. Search / Guides / Wiki / Paper Full-Article Reader Drilldown View:
//    Level 1: Search & Guide Results List
//    Level 2: Clean Ad-Free Article Reader Sub-View (0-Token read_article / detail)
// ============================================================================

type ArticlePluginId = "web-search" | "social-guides" | "wikipedia" | "arxiv";

type NormalizedArticleDetail = {
  title: string;
  url: string;
  meta: string;
  paragraphs: string[];
  wordCount?: number;
};

export function ArticleReaderDrilldownView({
  initialQuery = "",
  onQueryChange,
  onRegisterRouteController,
}: {
  initialQuery?: string;
  onQueryChange?: (q: string) => void;
  onRegisterRouteController?: (handle: PAppRouteHandle | null) => void;
}) {
  const [sourceId, setSourceId] = useState<ArticlePluginId>("web-search");
  const [query, setQuery] = useState(initialQuery);
  const [items, setItems] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [hasSearched, setHasSearched] = useState(false);

  const [readerCache, setReaderCache] = useState<Record<string, NormalizedArticleDetail>>({});
  const [loadingKey, setLoadingKey] = useState("");
  const [readerError, setReaderError] = useState("");

  const [history, setHistory] = useState<
    DrilldownHistory<"list" | "reader", { item: SearchResultItem }>
  >(() => createDrilldownHistory("list", local("Search Results", "搜索结果")));
  const stack = history.stack;
  const activeEntry = peekDrilldown(stack);
  const canGoBack = stack.length > 1;
  const canGoForward = history.forward.length > 0;
  const historyRef = useRef(history);
  historyRef.current = history;
  const didAutoRef = useRef(false);

  const runSearch = async (targetQuery: string, targetSource: ArticlePluginId = sourceId) => {
    const clean = targetQuery.trim();
    if (!clean) return;
    setSearching(true);
    setSearchError("");
    setHasSearched(true);
    onQueryChange?.(clean);
    const res = await searchArticlesZeroToken(targetSource, clean, 10);
    setSearching(false);
    if (!res.ok) {
      if (res.error) setSearchError(res.error);
      return;
    }
    setItems(res.data.items ?? []);
  };

  useEffect(() => {
    if (didAutoRef.current) return;
    didAutoRef.current = true;
    if (initialQuery.trim()) void runSearch(initialQuery.trim(), sourceId);
  }, []);

  const openArticle = async (item: SearchResultItem) => {
    const cacheKey = `${sourceId}:${item.url || item.id || item.title}`;
    const scrollTop = getScrollerElement()?.scrollTop ?? 0;
    setHistory((prev) =>
      pushDrilldownHistory(
        prev,
        { level: "reader", title: item.title, payload: { item } },
        { scrollTop },
      ),
    );
    requestAnimationFrame(() => getScrollerElement()?.scrollTo(0, 0));

    if (readerCache[cacheKey]) return;
    setLoadingKey(cacheKey);
    setReaderError("");
    const res = await readArticleZeroToken(sourceId, {
      url: item.url,
      title: item.title,
      id: item.id,
    });
    setLoadingKey("");
    if (!res.ok) {
      if (res.error) setReaderError(res.error);
      return;
    }

    const raw = res.data as ArticleDetailResult & {
      summary?: string;
      description?: string;
      authors?: string[];
      published?: string;
    };
    const paragraphs = Array.isArray(raw.paragraphs) && raw.paragraphs.length > 0
      ? raw.paragraphs
      : raw.summary
        ? raw.summary.split(/\n+/).filter(Boolean)
        : raw.excerpt
          ? [raw.excerpt]
          : [item.snippet].filter(Boolean);
    const meta = [
      raw.siteName,
      raw.byline || (Array.isArray(raw.authors) ? raw.authors.slice(0, 3).join(", ") : ""),
      raw.publishedAt || raw.published || item.publishedAt,
    ]
      .filter(Boolean)
      .join(" · ");
    setReaderCache((prev) => ({
      ...prev,
      [cacheKey]: {
        title: raw.title || item.title,
        url: raw.url || item.url,
        meta,
        paragraphs,
        wordCount: raw.wordCount,
      },
    }));
  };

  const handleBack = useCallback((): boolean => {
    const { history: next, restoredSnapshot, changed } = goBackDrilldownHistory(
      historyRef.current,
      { scrollTop: getScrollerElement()?.scrollTop ?? 0 },
    );
    if (!changed) return false;
    setHistory(next);
    if (restoredSnapshot) {
      requestAnimationFrame(() =>
        getScrollerElement()?.scrollTo(0, restoredSnapshot.scrollTop),
      );
    }
    return true;
  }, []);

  const handleForward = useCallback((): boolean => {
    const { history: next, restoredSnapshot, changed } =
      goForwardDrilldownHistory(historyRef.current, {
        scrollTop: getScrollerElement()?.scrollTop ?? 0,
      });
    if (!changed) return false;
    setHistory(next);
    if (restoredSnapshot) {
      requestAnimationFrame(() =>
        getScrollerElement()?.scrollTo(0, restoredSnapshot.scrollTop),
      );
    }
    return true;
  }, []);

  const handleBreadcrumb = (idx: number) => {
    const { history: next, restoredSnapshot, changed } = jumpDrilldownHistory(
      historyRef.current,
      idx,
      { scrollTop: getScrollerElement()?.scrollTop ?? 0 },
    );
    if (!changed) return;
    setHistory(next);
    if (restoredSnapshot) {
      requestAnimationFrame(() =>
        getScrollerElement()?.scrollTo(0, restoredSnapshot.scrollTop),
      );
    }
  };

  useEffect(() => {
    if (!onRegisterRouteController) return;
    onRegisterRouteController({
      canGoBack,
      canGoForward,
      goBack: handleBack,
      goForward: handleForward,
      activeScreen: activeEntry.level,
      activeTitle: activeEntry.title,
    });
  }, [
    onRegisterRouteController,
    canGoBack,
    canGoForward,
    handleBack,
    handleForward,
    activeEntry.level,
    activeEntry.title,
  ]);
  useEffect(() => () => onRegisterRouteController?.(null), [onRegisterRouteController]);

  const activeItem = activeEntry.payload?.item;
  const activeKey = activeItem
    ? `${sourceId}:${activeItem.url || activeItem.id || activeItem.title}`
    : "";
  const activeArticle = activeKey ? readerCache[activeKey] : undefined;

  const sources: ReadonlyArray<{ id: ArticlePluginId; label: string }> = [
    { id: "web-search", label: local("Web Search", "全网搜索") },
    { id: "social-guides", label: local("Guides", "社区攻略") },
    { id: "wikipedia", label: local("Encyclopedia", "维基百科") },
    { id: "arxiv", label: local("Papers", "学术论文") },
  ];

  return (
    <div
      className="ddRoot"
      data-article-drilldown=""
      data-drilldown-level={activeEntry.level}
    >
      <PAppRouteBar
        breadcrumbs={stack.map((entry, idx) => ({
          title: entry.title,
          index: idx,
          isCurrent: idx === stack.length - 1,
        }))}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        hasHistory={canGoBack || canGoForward}
        backClassName="ddBackBtn"
        crumbsClassName="ddBreadcrumbs"
        crumbBtnClassName="ddCrumbBtn"
        onBack={() => {
          handleBack();
        }}
        onForward={() => {
          handleForward();
        }}
        onBreadcrumb={handleBreadcrumb}
      />

      <div hidden={activeEntry.level !== "list"}>
        <div className="ddRoot">
          <div className="ddSourceTabs" role="tablist">
            {sources.map((src) => (
              <button
                key={src.id}
                type="button"
                role="tab"
                aria-selected={sourceId === src.id}
                className={"ddPillBtn" + (sourceId === src.id ? " active" : "")}
                data-article-source={src.id}
                onClick={() => {
                  setSourceId(src.id);
                  if (query.trim()) void runSearch(query, src.id);
                }}
              >
                <BookOpen size={14} />
                {src.label}
              </button>
            ))}
          </div>

          <form
            className="exForm"
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch(query);
            }}
          >
            <input
              className="field"
              aria-label={local("Search keyword", "网页关键词")}
              data-article-search-input=""
              placeholder={local("Search guides, articles, or topics…", "搜索攻略、百科或资讯主题…")}
              maxLength={140}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              type="submit"
              className="primary"
              data-article-search-submit=""
              disabled={searching || !query.trim()}
            >
              {searching ? <LoaderCircle size={15} className="spin" /> : <Search size={15} />}
              {local("Search", "搜索")}
            </button>
          </form>

          {!items.length && !searching && (
            <div className="ddQuickPills">
              {[
                local("Shanghai weekend guide", "上海周末攻略"),
                local("Kyoto coffee spots", "京都咖啡探店"),
                "TypeScript",
              ].map((kw) => (
                <button
                  key={kw}
                  type="button"
                  className="ddPillBtn"
                  onClick={() => {
                    setQuery(kw);
                    void runSearch(kw);
                  }}
                >
                  {kw}
                </button>
              ))}
            </div>
          )}

          {searchError && (
            <p role="alert" className="error">
              {searchError}
            </p>
          )}

          {items.length > 0 ? (
            <div className="ddArticleList" data-article-list="">
              {items.map((item, idx) => (
                <article
                  key={item.url || item.id || idx}
                  className="ddArticleCard"
                  data-article-card={idx}
                  tabIndex={0}
                  onClick={() => void openArticle(item)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void openArticle(item);
                    }
                  }}
                >
                  <div className="ddTopBar">
                    <h3 style={{ margin: 0, fontSize: 16 }}>{item.title}</h3>
                    <ChevronRight size={16} color="var(--sub)" />
                  </div>
                  {item.snippet && <p style={{ margin: 0 }}>{item.snippet}</p>}
                  <small style={{ margin: 0 }}>
                    {[item.source, item.publishedAt].filter(Boolean).join(" · ")}
                  </small>
                </article>
              ))}
            </div>
          ) : (
            hasSearched &&
            !searching && (
              <div className="ddEmptyState">
                {local("No matching articles found.", "未找到相关文章，请更换关键词。")}
              </div>
            )
          )}
        </div>
      </div>

      {activeEntry.level === "reader" && activeItem && (
        <article className="ddSectionCard" data-article-reader="">
          <div className="ddTopBar" style={{ marginBottom: 12 }}>
            <div>
              <h2 style={{ margin: "0 0 6px" }}>{activeArticle?.title || activeItem.title}</h2>
              {activeArticle?.meta && <small>{activeArticle.meta}</small>}
            </div>
            {isSafeExternalHref(activeArticle?.url || activeItem.url) && (
              <a
                href={activeArticle?.url || activeItem.url}
                target="_blank"
                rel="noopener noreferrer"
                className="ddExternalLinkBtn"
                data-article-external-link=""
              >
                {local("Open original page", "打开原网页")}
                <ExternalLink size={14} />
              </a>
            )}
          </div>

          {loadingKey === activeKey && !activeArticle ? (
            <div className="ddSkeleton" role="status">
              <div className="ddSkeletonBar" style={{ width: "80%" }} />
              <div className="ddSkeletonBar" style={{ width: "95%" }} />
              <div className="ddSkeletonBar" style={{ width: "68%" }} />
            </div>
          ) : readerError && !activeArticle ? (
            <p role="alert" className="error">
              {readerError}
            </p>
          ) : (
            <div className="ddReaderBody" data-article-reader-body="">
              {(activeArticle?.paragraphs ?? [activeItem.snippet]).map((para, i) => (
                <p key={i}>{para}</p>
              ))}
            </div>
          )}
        </article>
      )}
    </div>
  );
}

// ============================================================================
// 3. Mail Inbox -> Single Email Detail Drilldown View (0-Token list_messages + read_message)
// ============================================================================

export function MailInboxDrilldownView({
  onRegisterRouteController,
}: {
  onRegisterRouteController?: (handle: PAppRouteHandle | null) => void;
} = {}) {
  const [pluginId, setPluginId] = useState<"imap-mail" | "apple-mail-calendar">("imap-mail");
  const [messages, setMessages] = useState<MailMessageSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [filterText, setFilterText] = useState("");

  const [detailCache, setDetailCache] = useState<Record<string, MailMessageDetail>>({});
  const [readingId, setReadingId] = useState("");
  const [readError, setReadError] = useState("");

  const [history, setHistory] = useState<
    DrilldownHistory<"inbox" | "message", { msg: MailMessageSummary }>
  >(() => createDrilldownHistory("inbox", local("Inbox", "收件箱")));
  const stack = history.stack;
  const activeEntry = peekDrilldown(stack);
  const canGoBack = stack.length > 1;
  const canGoForward = history.forward.length > 0;
  const historyRef = useRef(history);
  historyRef.current = history;

  const loadInbox = async (targetPlugin: "imap-mail" | "apple-mail-calendar" = pluginId) => {
    setLoading(true);
    setError("");
    const res = await listMailMessagesZeroToken(targetPlugin, 15);
    setLoading(false);
    if (!res.ok) {
      if (res.error) setError(res.error);
      setMessages([]);
      return;
    }
    setMessages(res.data.items ?? []);
  };

  useEffect(() => {
    void loadInbox(pluginId);
  }, [pluginId]);

  const openMessage = async (msg: MailMessageSummary) => {
    const scrollTop = getScrollerElement()?.scrollTop ?? 0;
    setHistory((prev) =>
      pushDrilldownHistory(
        prev,
        { level: "message", title: msg.subject, payload: { msg } },
        { filterText, scrollTop },
      ),
    );
    requestAnimationFrame(() => getScrollerElement()?.scrollTo(0, 0));

    const cacheKey = `${pluginId}:${msg.id}`;
    if (detailCache[cacheKey]) return;
    setReadingId(cacheKey);
    setReadError("");
    const res = await readMailMessageZeroToken(pluginId, { id: msg.id, uid: msg.uid });
    setReadingId("");
    if (!res.ok) {
      if (res.error) setReadError(res.error);
      return;
    }
    setDetailCache((prev) => ({ ...prev, [cacheKey]: res.data }));
  };

  const handleBack = useCallback((): boolean => {
    const { history: next, restoredSnapshot, changed } = goBackDrilldownHistory(
      historyRef.current,
      { scrollTop: getScrollerElement()?.scrollTop ?? 0 },
    );
    if (!changed) return false;
    setHistory(next);
    if (restoredSnapshot) {
      if (restoredSnapshot.filterText !== undefined)
        setFilterText(restoredSnapshot.filterText);
      requestAnimationFrame(() =>
        getScrollerElement()?.scrollTo(0, restoredSnapshot.scrollTop),
      );
    }
    return true;
  }, []);

  const handleForward = useCallback((): boolean => {
    const { history: next, restoredSnapshot, changed } =
      goForwardDrilldownHistory(historyRef.current, {
        filterText,
        scrollTop: getScrollerElement()?.scrollTop ?? 0,
      });
    if (!changed) return false;
    setHistory(next);
    if (restoredSnapshot) {
      requestAnimationFrame(() =>
        getScrollerElement()?.scrollTo(0, restoredSnapshot.scrollTop),
      );
    }
    return true;
  }, [filterText]);

  const handleBreadcrumb = (idx: number) => {
    const { history: next, restoredSnapshot, changed } = jumpDrilldownHistory(
      historyRef.current,
      idx,
      { scrollTop: getScrollerElement()?.scrollTop ?? 0 },
    );
    if (!changed) return;
    setHistory(next);
    if (restoredSnapshot) {
      if (restoredSnapshot.filterText !== undefined)
        setFilterText(restoredSnapshot.filterText);
      requestAnimationFrame(() =>
        getScrollerElement()?.scrollTo(0, restoredSnapshot.scrollTop),
      );
    }
  };

  useEffect(() => {
    if (!onRegisterRouteController) return;
    onRegisterRouteController({
      canGoBack,
      canGoForward,
      goBack: handleBack,
      goForward: handleForward,
      activeScreen: activeEntry.level,
      activeTitle: activeEntry.title,
    });
  }, [
    onRegisterRouteController,
    canGoBack,
    canGoForward,
    handleBack,
    handleForward,
    activeEntry.level,
    activeEntry.title,
  ]);
  useEffect(() => () => onRegisterRouteController?.(null), [onRegisterRouteController]);

  const visibleMessages = useMemo(() => {
    const kw = filterText.trim().toLowerCase();
    if (!kw) return messages;
    return messages.filter((m) =>
      `${m.subject} ${m.from} ${m.snippet ?? ""}`.toLowerCase().includes(kw),
    );
  }, [messages, filterText]);

  const activeMsg = activeEntry.payload?.msg;
  const activeKey = activeMsg ? `${pluginId}:${activeMsg.id}` : "";
  const activeDetail = activeKey ? detailCache[activeKey] : undefined;

  return (
    <div
      className="ddRoot"
      data-mail-drilldown=""
      data-drilldown-level={activeEntry.level}
    >
      <PAppRouteBar
        breadcrumbs={stack.map((entry, idx) => ({
          title: entry.title,
          index: idx,
          isCurrent: idx === stack.length - 1,
        }))}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        hasHistory={canGoBack || canGoForward}
        backClassName="ddBackBtn"
        crumbsClassName="ddBreadcrumbs"
        crumbBtnClassName="ddCrumbBtn"
        onBack={() => {
          handleBack();
        }}
        onForward={() => {
          handleForward();
        }}
        onBreadcrumb={handleBreadcrumb}
      />

      <div hidden={activeEntry.level !== "inbox"}>
        <div className="ddRoot">
          <div className="ddTopBar">
            <div className="ddSourceTabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={pluginId === "imap-mail"}
                className={"ddPillBtn" + (pluginId === "imap-mail" ? " active" : "")}
                onClick={() => setPluginId("imap-mail")}
              >
                <Mail size={14} />
                {local("Email Inbox", "通用邮箱")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={pluginId === "apple-mail-calendar"}
                className={"ddPillBtn" + (pluginId === "apple-mail-calendar" ? " active" : "")}
                onClick={() => setPluginId("apple-mail-calendar")}
              >
                <Mail size={14} />
                {local("Apple Mail", "Apple 邮件")}
              </button>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={loading}
              onClick={() => void loadInbox(pluginId)}
            >
              <RefreshCw size={14} className={loading ? "spin" : ""} />
              {local("Refresh", "刷新")}
            </button>
          </div>

          <div className="ddFilterBar">
            <input
              type="search"
              className="field"
              aria-label={local("Search emails", "搜索邮件")}
              placeholder={local("Filter by subject or sender…", "按主题或发件人筛选…")}
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
          </div>

          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}

          {loading && !messages.length ? (
            <div className="ddSkeleton" role="status">
              <div className="ddSkeletonBar" style={{ width: "75%" }} />
              <div className="ddSkeletonBar" style={{ width: "90%" }} />
            </div>
          ) : visibleMessages.length > 0 ? (
            <div className="ddMailList" data-mail-list="">
              {visibleMessages.map((msg) => (
                <article
                  key={msg.id}
                  className="ddMailRow"
                  data-mail-row={msg.id}
                  tabIndex={0}
                  onClick={() => void openMessage(msg)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void openMessage(msg);
                    }
                  }}
                >
                  <div className="ddTopBar">
                    <strong>{msg.subject}</strong>
                    <small style={{ margin: 0 }}>{msg.date}</small>
                  </div>
                  <small style={{ margin: 0 }}>{msg.from}</small>
                  {msg.snippet && <p style={{ margin: 0 }}>{msg.snippet}</p>}
                </article>
              ))}
            </div>
          ) : (
            !loading &&
            !error && (
              <div className="ddEmptyState">
                {local("No messages to display.", "当前没有可显示的邮件。")}
              </div>
            )
          )}
        </div>
      </div>

      {activeEntry.level === "message" && activeMsg && (
        <article className="ddSectionCard" data-mail-detail={activeMsg.id}>
          <h2 style={{ margin: "0 0 8px" }}>{activeDetail?.subject || activeMsg.subject}</h2>
          <div className="ddProductMeta" style={{ marginBottom: 12 }}>
            <span>
              {local("From:", "发件人：")} {activeDetail?.from || activeMsg.from}
            </span>
            {activeDetail?.to && (
              <span>
                {local("To:", "收件人：")} {activeDetail.to}
              </span>
            )}
            <span>{activeDetail?.date || activeMsg.date}</span>
          </div>

          {readingId === activeKey && !activeDetail ? (
            <div className="ddSkeleton" role="status">
              <div className="ddSkeletonBar" style={{ width: "85%" }} />
              <div className="ddSkeletonBar" style={{ width: "92%" }} />
              <div className="ddSkeletonBar" style={{ width: "60%" }} />
            </div>
          ) : readError && !activeDetail ? (
            <p role="alert" className="error">
              {readError}
            </p>
          ) : (
            <div className="ddMailBody" data-mail-detail-body="">
              {activeDetail?.bodyText || activeMsg.snippet || local("Empty message body.", "邮件正文为空。")}
            </div>
          )}
        </article>
      )}
    </div>
  );
}
