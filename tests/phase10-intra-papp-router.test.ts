import assert from "node:assert/strict";
import test from "node:test";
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
  reconcilePAppRouteHistory,
  routeBreadcrumbs,
  summarizeActiveRoute,
} from "../src/pappRouter.ts";
import {
  applyUiAction,
  canNavigateBack,
  canNavigateForward,
  createNavigationState,
  currentNavEntry,
  defaultNavigationForArchetype,
  navigateForward,
  navigateToBreadcrumb,
} from "../src/ui/navigation.ts";
import {
  createDrilldownHistory,
  goBackDrilldownHistory,
  goForwardDrilldownHistory,
  jumpDrilldownHistory,
  peekDrilldown,
  pushDrilldownHistory,
} from "../src/pluginClient.ts";
import {
  applyPAppActions,
  parsePAppActions,
} from "../src/pappContract.ts";
import {
  MAX_SURFACE_CONTEXT_BYTES,
  assertSafeSurfaceContext,
  buildActiveSurfaceContext,
} from "../src/surfaceContext.ts";
import { active, blankWorkspace } from "../src/model.ts";
import { install } from "../src/studio.ts";
import { hydrateMiniWithResearch } from "../src/crossAppHydrate.ts";
import { buildCrossAppRecommendationSpec } from "../bridge/crossAppResearch.ts";
import { STATIC_STREAM_PREFIX } from "../bridge/promptOptimizer.ts";
import type { CrossAppPrefetchedData } from "../src/crossAppResearchTypes.ts";

function makeSampleResearch(): CrossAppPrefetchedData {
  return {
    version: 1,
    query: "杭州嘉里中心附近明天去哪逛",
    queriedAt: "2026-12-26T10:00:00.000Z",
    headline: "杭州精选推荐",
    curatedByLlm: true,
    suggestedViewMode: "cards",
    suggestedSortBy: "recommended",
    anchor: {
      label: "杭州嘉里中心",
      displayName: "杭州嘉里中心",
      lat: 30.2588,
      lng: 120.1636,
      city: "杭州",
    },
    recommendations: [
      {
        id: "kerry-center",
        title: "杭州嘉里中心",
        name: "杭州嘉里中心",
        category: "商业综合体",
        environment: "indoor",
        indoorOutdoor: "indoor",
        summary: "室内动线舒适，餐饮与展览集中，雨雪天也适合慢逛。",
        highlights: "室内动线舒适，餐饮与展览集中。",
        detailHighlights: ["B1 美食与咖啡集中", "中庭常设艺术装置"],
        lat: 30.2588,
        lng: 120.1636,
        distanceKm: 0.1,
        proximityLabelZh: "距起点 0.1 km",
        sourceUrl: "https://example.com/guides/kerry",
        sourceTitle: "嘉里中心冬日攻略",
      },
      {
        id: "hubin-in77",
        title: "湖滨银泰 in77",
        name: "湖滨银泰 in77",
        category: "商业综合体",
        environment: "mixed",
        indoorOutdoor: "mixed",
        summary: "紧邻西湖步行街，适合傍晚看夜景顺路用餐。",
        highlights: "紧邻西湖步行街，适合傍晚看夜景顺路用餐。",
        detailHighlights: ["紧邻西湖音乐喷泉", "室内外街区串联"],
        lat: 30.2549,
        lng: 120.1635,
        distanceKm: 0.5,
        proximityLabelZh: "距起点 0.5 km",
      },
      {
        id: "zhejiang-art-museum",
        title: "浙江美术馆",
        name: "浙江美术馆",
        category: "展馆",
        environment: "indoor",
        indoorOutdoor: "indoor",
        summary: "免费预约入馆，安静适合看展躲风避雨。",
        highlights: "免费预约入馆，安静适合看展。",
        lat: 30.2286,
        lng: 120.1558,
        distanceKm: 3.4,
        proximityLabelZh: "距起点 3.4 km",
      },
    ],
    guides: [
      {
        title: "嘉里中心冬日攻略",
        url: "https://example.com/guides/kerry",
        snippet: "吃喝逛一站式攻略",
        source: "Guide",
      },
    ],
    sources: [],
  };
}

test("Intra-PApp router: pushRoute, goBack, goForward, forward-tail truncation, jumpToBreadcrumb & scrollTop preservation", () => {
  let h = createPAppRouteHistory("精选推荐");
  assert.equal(currentPAppRoute(h).kind, "home");
  assert.equal(canGoBackRoute(h), false);
  assert.equal(canGoForwardRoute(h), false);

  // Push Level 2: Detail screen, saving home scrollTop = 280
  h = pushPAppRoute(
    h,
    { kind: "detail", itemId: "kerry-center", title: "杭州嘉里中心" },
    { outgoingScrollTop: 280 },
  );
  assert.equal(currentPAppRoute(h).kind, "detail");
  assert.equal(h.entries[0].scrollTop, 280);
  assert.equal(canGoBackRoute(h), true);
  assert.equal(canGoForwardRoute(h), false);

  // Pushing exact active route deduplicates instead of creating duplicate history frame
  const deduped = pushPAppRoute(
    h,
    { kind: "detail", itemId: "kerry-center", title: "杭州嘉里中心" },
    { outgoingScrollTop: 50 },
  );
  assert.equal(deduped.entries.length, 2);
  assert.equal(deduped.index, 1);

  // Push Level 3: Route screen, saving detail scrollTop = 140
  h = pushPAppRoute(
    h,
    {
      kind: "route",
      itemId: "kerry-center",
      travelMode: "walking",
      title: "路线规划",
    },
    { outgoingScrollTop: 140 },
  );
  assert.equal(currentPAppRoute(h).kind, "route");
  assert.deepEqual(
    routeBreadcrumbs(h).map((c) => c.entry.title),
    ["精选推荐", "杭州嘉里中心", "路线规划"],
  );

  // Go Back to detail -> preserves forward history to route!
  const back1 = goBackPAppRoute(h, { outgoingScrollTop: 90 });
  assert.equal(back1.changed, true);
  h = back1.history;
  assert.equal(currentPAppRoute(h).kind, "detail");
  assert.equal(back1.entry.scrollTop, 140);
  assert.equal(canGoBackRoute(h), true);
  assert.equal(canGoForwardRoute(h), true);

  // Go Back to home -> preserves both detail & route in forward history, restores scrollTop 280
  const back2 = goBackPAppRoute(h, { outgoingScrollTop: 165 });
  assert.equal(back2.changed, true);
  h = back2.history;
  assert.equal(currentPAppRoute(h).kind, "home");
  assert.equal(back2.entry.scrollTop, 280);
  assert.equal(canGoBackRoute(h), false);
  assert.equal(canGoForwardRoute(h), true);

  // Go Forward -> returns to detail with saved scrollTop 165
  const fwd1 = goForwardPAppRoute(h, { outgoingScrollTop: 310 });
  assert.equal(fwd1.changed, true);
  h = fwd1.history;
  assert.equal(currentPAppRoute(h).kind, "detail");
  assert.equal(fwd1.entry.scrollTop, 165);
  assert.equal(canGoForwardRoute(h), true);

  // Go Forward again -> returns to route with saved scrollTop 90
  const fwd2 = goForwardPAppRoute(h);
  assert.equal(fwd2.changed, true);
  h = fwd2.history;
  assert.equal(currentPAppRoute(h).kind, "route");
  assert.equal(fwd2.entry.scrollTop, 90);
  assert.equal(canGoForwardRoute(h), false);

  // Jump directly to breadcrumb index 0 -> preserves forward history so goForward works
  const jumped = jumpToPAppBreadcrumb(h, 0);
  assert.equal(jumped.changed, true);
  h = jumped.history;
  assert.equal(currentPAppRoute(h).kind, "home");
  assert.equal(canGoForwardRoute(h), true);

  // Pushing a new branch from home truncates the old forward tail
  h = pushPAppRoute(h, {
    kind: "compare",
    itemIds: ["kerry-center", "hubin-in77"],
    title: "方案对比 (2)",
  });
  assert.equal(h.entries.length, 2);
  assert.equal(currentPAppRoute(h).kind, "compare");
  assert.equal(canGoForwardRoute(h), false);

  // Reconciling removed items drops stale compare/detail routes cleanly
  const reconciled = reconcilePAppRouteHistory(h, new Set(["kerry-center"]));
  assert.equal(currentPAppRoute(reconciled).kind, "home");
  assert.equal(reconciled.entries.length, 1);

  // Normalizing malformed raw state falls back safely
  const safe = normalizePAppRouteHistory({ entries: [{ kind: "bad!kind", title: "<script>" }], index: 99 }, "Home");
  assert.equal(currentPAppRoute(safe).kind, "home");
});

test("StudioView NavigationState and DrilldownHistory support full Back + Forward parity and branch truncation", () => {
  const cfg = defaultNavigationForArchetype(
    "explore",
    { title: "Shopping Picks", layout: "cards" },
    "en",
  );
  let nav = createNavigationState(cfg, "Shopping Picks");
  assert.equal(canNavigateBack(nav), false);
  assert.equal(canNavigateForward(nav), false);

  // Push detail view
  nav = applyUiAction(
    nav,
    { type: "navigate", viewId: "detail", label: "Sony WH-1000XM5", params: { rowId: "r1" } },
    {
      config: cfg,
      currentViewState: {
        search: "ANC",
        filter: { category: "Headphones" },
        month: "",
        scrollTop: 220,
      },
    },
  ).state;
  assert.equal(canNavigateBack(nav), true);
  assert.equal(canNavigateForward(nav), false);

  // Back restores main ViewState and populates forwardStack
  const backRes = applyUiAction(nav, { type: "back" }, {
    config: cfg,
    currentViewState: { search: "ANC", filter: {}, month: "", scrollTop: 75 },
  });
  nav = backRes.state;
  assert.equal(currentNavEntry(nav).viewId, "main");
  assert.equal(backRes.restoredState?.scrollTop, 220);
  assert.equal(canNavigateBack(nav), false);
  assert.equal(canNavigateForward(nav), true);

  // Forward restores detail screen & scrollTop 75
  const fwdRes = navigateForward(nav, { search: "ANC", filter: {}, month: "", scrollTop: 240 });
  nav = fwdRes.state;
  assert.equal(currentNavEntry(nav).viewId, "detail");
  assert.equal(fwdRes.restoredState?.scrollTop, 75);
  assert.equal(canNavigateForward(nav), false);

  // Breadcrumb back to 0 + pushing compare clears forward history
  nav = navigateToBreadcrumb(nav, 0).state;
  assert.equal(canNavigateForward(nav), true);
  nav = applyUiAction(
    nav,
    { type: "navigate", viewId: "compare", label: "Compare" },
    { config: cfg },
  ).state;
  assert.equal(currentNavEntry(nav).viewId, "compare");
  assert.equal(canNavigateForward(nav), false);

  // DrilldownHistory parity
  let dh = createDrilldownHistory<"list" | "detail" | "compare", { id?: string }>("list", "Products");
  dh = pushDrilldownHistory(dh, { level: "detail", title: "Item A", payload: { id: "a" } }, { filterText: "pro", scrollTop: 180 });
  const dhBack = goBackDrilldownHistory(dh, { scrollTop: 40 });
  assert.equal(dhBack.changed, true);
  assert.equal(dhBack.restoredSnapshot?.filterText, "pro");
  assert.equal(dhBack.restoredSnapshot?.scrollTop, 180);
  dh = dhBack.history;
  assert.equal(peekDrilldown(dh.stack).level, "list");
  assert.equal(dh.forward.length, 1);

  const dhFwd = goForwardDrilldownHistory(dh, { filterText: "pro", scrollTop: 180 });
  assert.equal(dhFwd.changed, true);
  dh = dhFwd.history;
  assert.equal(peekDrilldown(dh.stack).level, "detail");
  assert.equal(dhFwd.restoredSnapshot?.scrollTop, 40);

  dh = pushDrilldownHistory(dh, { level: "compare", title: "Compare" }, { scrollTop: 10 });
  const dhJump = jumpDrilldownHistory(dh, 0);
  assert.equal(dhJump.changed, true);
  assert.equal(peekDrilldown(dhJump.history.stack).level, "list");
  assert.equal(dhJump.history.forward.length, 2);
});

test("Dual-Actor pappState.activeRoute & pappActions route actuation push/back/forward cleanly", () => {
  const research = makeSampleResearch();

  // 1. PA routes: open_detail -> plan_route -> open_compare -> go_back -> go_forward
  const step1 = applyPAppActions(
    research,
    undefined,
    parsePAppActions([
      { type: "update_shortlist", itemIds: ["kerry-center", "hubin-in77"], mode: "replace" },
      { type: "open_detail", itemId: "kerry-center" },
    ]),
    { lang: "zh" },
  );
  const sum1 = summarizeActiveRoute(step1.state.routeHistory!, step1.state.activeRoute);
  assert.equal(sum1.screen, "detail");
  assert.equal(sum1.itemId, "kerry-center");
  assert.equal(sum1.canGoBack, true);
  assert.equal(sum1.canGoForward, false);
  assert.deepEqual(sum1.breadcrumbs, ["杭州精选推荐", "杭州嘉里中心"]);

  const step2 = applyPAppActions(
    step1.research,
    step1.state,
    parsePAppActions([{ type: "plan_route", itemId: "kerry-center", travelMode: "walking" }]),
    { lang: "zh" },
  );
  const sum2 = summarizeActiveRoute(step2.state.routeHistory!, step2.state.activeRoute);
  assert.equal(sum2.screen, "route");
  assert.equal(sum2.mode, "walking");
  assert.equal(sum2.breadcrumbs.length, 3);

  const step3 = applyPAppActions(
    step2.research,
    step2.state,
    parsePAppActions([{ type: "open_compare" }]),
    { lang: "zh" },
  );
  const sum3 = summarizeActiveRoute(step3.state.routeHistory!, step3.state.activeRoute);
  assert.equal(sum3.screen, "compare");
  assert.equal(sum3.breadcrumbs.length, 4);

  // PA go_back returns to route while enabling forward
  const step4 = applyPAppActions(
    step3.research,
    step3.state,
    parsePAppActions([{ type: "go_back" }]),
    { lang: "zh" },
  );
  const sum4 = summarizeActiveRoute(step4.state.routeHistory!, step4.state.activeRoute);
  assert.equal(sum4.screen, "route");
  assert.equal(sum4.canGoBack, true);
  assert.equal(sum4.canGoForward, true);

  // PA go_forward returns to compare
  const step5 = applyPAppActions(
    step4.research,
    step4.state,
    parsePAppActions([{ type: "go_forward" }]),
    { lang: "zh" },
  );
  const sum5 = summarizeActiveRoute(step5.state.routeHistory!, step5.state.activeRoute);
  assert.equal(sum5.screen, "compare");
  assert.equal(sum5.canGoForward, false);

  // PA navigate_route back to home
  const step6 = applyPAppActions(
    step5.research,
    step5.state,
    parsePAppActions([{ type: "navigate_route", screen: "home" }]),
    { lang: "zh" },
  );
  const sum6 = summarizeActiveRoute(step6.state.routeHistory!, step6.state.activeRoute);
  assert.equal(sum6.screen, "home");
  assert.equal(sum6.canGoBack, false);
  assert.equal(sum6.canGoForward, true);

  // 2. surfaceContext.pappState.activeRoute exposes full active screen + breadcrumbs within strict byte budget
  const ws = blankWorkspace();
  const spec = buildCrossAppRecommendationSpec(step4.research, "zh");
  install(ws, spec, "Codex", undefined, step4.research.query);
  const task = active(ws);
  assert.equal(task.kind, "mini");
  hydrateMiniWithResearch(task, step4.research, "zh");

  const ctx = buildActiveSurfaceContext(ws, { viewport: "desktop" });
  assert.ok(ctx?.pappState?.activeRoute);
  assert.equal(ctx.pappState.activeRoute.screen, "route");
  assert.equal(ctx.pappState.activeRoute.itemId, "kerry-center");
  assert.equal(ctx.pappState.activeRoute.mode, "walking");
  assert.equal(ctx.pappState.activeRoute.canGoBack, true);
  assert.equal(ctx.pappState.activeRoute.canGoForward, true);
  assert.equal(ctx.pappState.activeRoute.breadcrumbs.length, 3);
  assert.ok(ctx.pappState.supportedPAppActions.includes("navigate_route"));
  assert.ok(ctx.pappState.supportedPAppActions.includes("open_compare"));
  assert.ok(ctx.pappState.supportedPAppActions.includes("go_back"));
  assert.ok(ctx.pappState.supportedPAppActions.includes("go_forward"));
  assert.doesNotThrow(() => assertSafeSurfaceContext(ctx));
  assert.ok(Buffer.byteLength(JSON.stringify(ctx), "utf8") <= MAX_SURFACE_CONTEXT_BYTES);

  // 3. promptOptimizer encourages multi-screen PApp views + navigate transitions
  assert.match(STATIC_STREAM_PREFIX, /multi-screen views \+ navigate transitions/i);
  assert.match(STATIC_STREAM_PREFIX, /multi-level detail drill-down/i);
});
