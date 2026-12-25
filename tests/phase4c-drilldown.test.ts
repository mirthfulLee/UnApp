import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createDrilldownStack,
  formatDistanceLabel,
  formatDurationLabel,
  isSafeExternalHref,
  isSafeInlineImageSrc,
  peekDrilldown,
  popDrilldown,
  popDrilldownTo,
  pushDrilldown,
} from "../src/pluginClient.ts";
import {
  defaultNavigationForArchetype,
  ensureDefaultDetailView,
  parseNavigationConfig,
} from "../src/ui/navigation.ts";
import { localDiscovery } from "../src/discover.ts";
import {
  invokeServicePlugin,
  updateServicePlugins,
} from "../bridge/servicePlugins.ts";
import { STATIC_STREAM_PREFIX } from "../bridge/promptOptimizer.ts";
import type {
  ArticleDetailResult,
  MailMessageDetail,
  PlaceDetailResult,
  ProductDetailResult,
  RoutePlanResult,
  WeatherForecastResult,
} from "../src/servicePluginTypes.ts";

function makeOfflineEnv() {
  const dir = mkdtempSync(join(tmpdir(), "unapp-p4c-unit-"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_RUNTIME_CONFIG: join(dir, "runtime.json"),
    UNAPP_VAULT_DISABLE: "1",
    UNAPP_OFFLINE_PLUGINS: "1",
  };
  return {
    env,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("Phase 4C: Multi-level drilldown stack preserves ViewState snapshots across push, pop, and breadcrumb jumps", () => {
  let stack = createDrilldownStack<"list" | "detail" | "compare", { id?: string }>(
    "list",
    "商品列表",
  );
  assert.equal(stack.length, 1);
  assert.equal(peekDrilldown(stack).level, "list");

  // Push Level 2 saving filter, sort, budget, selectedIds, and scrollTop
  const selected = ["p1", "p2"];
  stack = pushDrilldown(
    stack,
    { level: "detail", title: "Pro 降噪耳机", payload: { id: "p1" } },
    {
      filterText: "降噪",
      sort: "price_asc",
      budget: "1500",
      selectedIds: selected,
      scrollTop: 340,
    },
  );
  // Mutating original array must not mutate stored snapshot
  selected.push("mutated");
  assert.equal(stack.length, 2);
  assert.equal(peekDrilldown(stack).level, "detail");

  // Push Level 3 (compare)
  stack = pushDrilldown(
    stack,
    { level: "compare", title: "参数比价（2 款）" },
    { scrollTop: 120 },
  );
  assert.equal(stack.length, 3);
  assert.equal(peekDrilldown(stack).level, "compare");

  // Pop back to detail -> restores detail scrollTop
  const pop1 = popDrilldown(stack);
  stack = pop1.stack;
  assert.equal(stack.length, 2);
  assert.equal(peekDrilldown(stack).level, "detail");
  assert.equal(pop1.restoredSnapshot?.scrollTop, 120);

  // Pop back to list -> restores full list filter, sort, budget, selectedIds & scrollTop
  const pop2 = popDrilldown(stack);
  stack = pop2.stack;
  assert.equal(stack.length, 1);
  assert.equal(peekDrilldown(stack).level, "list");
  assert.equal(pop2.restoredSnapshot?.filterText, "降噪");
  assert.equal(pop2.restoredSnapshot?.sort, "price_asc");
  assert.equal(pop2.restoredSnapshot?.budget, "1500");
  assert.deepEqual(pop2.restoredSnapshot?.selectedIds, ["p1", "p2"]);
  assert.equal(pop2.restoredSnapshot?.scrollTop, 340);

  // Pop at root is a safe no-op
  const popRoot = popDrilldown(stack);
  assert.equal(popRoot.stack.length, 1);

  // Breadcrumb jump directly from depth 3 -> index 0
  let deep = pushDrilldown(stack, { level: "detail", title: "D" }, { scrollTop: 222, filterText: "Air" });
  deep = pushDrilldown(deep, { level: "compare", title: "C" }, { scrollTop: 50 });
  const jumped = popDrilldownTo(deep, 0);
  assert.equal(jumped.stack.length, 1);
  assert.equal(jumped.restoredSnapshot?.filterText, "Air");
  assert.equal(jumped.restoredSnapshot?.scrollTop, 222);
});

test("Phase 4C: URL, inline image safety guards, and distance/duration formatters", () => {
  assert.equal(isSafeInlineImageSrc("data:image/svg+xml;utf8,<svg/>"), true);
  assert.equal(isSafeInlineImageSrc("blob:http://127.0.0.1/123"), true);
  assert.equal(isSafeInlineImageSrc("/mark.svg"), true);
  assert.equal(isSafeInlineImageSrc("https://example.org/pic.jpg"), false);
  assert.equal(isSafeInlineImageSrc("javascript:alert(1)"), false);

  assert.equal(isSafeExternalHref("https://uri.amap.com/marker?position=121.47,31.23"), true);
  assert.equal(isSafeExternalHref("http://example.org/p/1"), true);
  assert.equal(isSafeExternalHref("javascript:alert(1)"), false);
  assert.equal(isSafeExternalHref("data:text/html,<script>"), false);

  assert.match(formatDistanceLabel(650), /650/);
  assert.match(formatDistanceLabel(4250), /4\.3/);
  assert.match(formatDurationLabel(540), /9/);
  assert.match(formatDurationLabel(4500), /1.*15/);
});

test("Phase 4C: 0-Token offline plugin drivers return multi-item shopping, map/route polylines, weather, reader, and mail details", async () => {
  const { env, cleanup } = makeOfflineEnv();
  try {
    const signal = AbortSignal.timeout(10_000);

    // 1. Shopping: search_products + product_detail
    const prodSearch = (await invokeServicePlugin(
      { pluginId: "shopping-compare", method: "search_products", args: { query: "降噪耳机" } },
      signal,
      env,
    )) as { items: Array<{ id: string; title: string; url: string; price?: number }> };
    assert.ok(prodSearch.items.length >= 3, "Offline shopping should return multiple items for comparison");

    const prodDetail = (await invokeServicePlugin(
      {
        pluginId: "shopping-compare",
        method: "product_detail",
        args: { url: prodSearch.items[1].url, title: prodSearch.items[1].title },
      },
      signal,
      env,
    )) as ProductDetailResult;
    assert.ok(Object.keys(prodDetail.specs).length >= 4);
    assert.ok(prodDetail.pros.length >= 2);
    assert.ok(prodDetail.cons.length >= 1);
    assert.equal(
      prodDetail.images.every((img) => isSafeInlineImageSrc(img)),
      true,
      "Offline product detail must not emit external CSP-blocked image URLs",
    );

    // 2. Maps & Routing: search_places + place_detail + plan_route (driving/cycling/walking) + weather
    const placesRes = (await invokeServicePlugin(
      { pluginId: "maps-routing", method: "search_places", args: { query: "咖啡馆" } },
      signal,
      env,
    )) as { items: Array<{ id: string; name: string; lat: number; lng: number; osmId?: string; osmType?: string }> };
    assert.ok(placesRes.items.length >= 3);

    const target = placesRes.items[0];
    const placeDetail = (await invokeServicePlugin(
      {
        pluginId: "maps-routing",
        method: "place_detail",
        args: { lat: target.lat, lng: target.lng, osmId: target.osmId, osmType: target.osmType, name: target.name },
      },
      signal,
      env,
    )) as PlaceDetailResult;
    assert.ok(placeDetail.openingHours);
    assert.ok(placeDetail.navigationLinks.amap.startsWith("https://uri.amap.com/"));
    assert.ok(placeDetail.navigationLinks.googleMaps.startsWith("https://www.google.com/maps/"));

    const weather = (await invokeServicePlugin(
      { pluginId: "weather", method: "forecast", args: { lat: target.lat, lng: target.lng, city: target.name } },
      signal,
      env,
    )) as WeatherForecastResult;
    assert.equal(typeof weather.current.temperature, "number");
    assert.ok(weather.daily.length >= 1);

    const origin = placesRes.items[1];
    const driveRoute = (await invokeServicePlugin(
      {
        pluginId: "maps-routing",
        method: "plan_route",
        args: {
          from: { lat: origin.lat, lng: origin.lng },
          to: { lat: target.lat, lng: target.lng },
          mode: "driving",
        },
      },
      signal,
      env,
    )) as RoutePlanResult;
    const walkRoute = (await invokeServicePlugin(
      {
        pluginId: "maps-routing",
        method: "plan_route",
        args: {
          from: { lat: origin.lat, lng: origin.lng },
          to: { lat: target.lat, lng: target.lng },
          mode: "walking",
        },
      },
      signal,
      env,
    )) as RoutePlanResult;

    assert.equal(driveRoute.mode, "driving");
    assert.equal(walkRoute.mode, "walking");
    assert.ok(driveRoute.geometry.length >= 4);
    assert.ok(walkRoute.geometry.length >= 4);
    assert.ok(walkRoute.durationSeconds > driveRoute.durationSeconds);

    // 3. Article reader: search + read_article
    const webRes = (await invokeServicePlugin(
      { pluginId: "web-search", method: "search", args: { query: "上海周末攻略" } },
      signal,
      env,
    )) as { items: Array<{ url: string }> };
    assert.ok(webRes.items.length >= 2);
    const article = (await invokeServicePlugin(
      { pluginId: "web-search", method: "read_article", args: { url: webRes.items[0].url } },
      signal,
      env,
    )) as ArticleDetailResult;
    assert.ok(article.paragraphs.length >= 2);

    // 4. Mail inbox: enable imap-mail -> list_messages + read_message
    await updateServicePlugins({ toggle: { pluginId: "imap-mail", enabled: true } }, env);
    const mailList = (await invokeServicePlugin(
      { pluginId: "imap-mail", method: "list_messages", args: { limit: 10 } },
      signal,
      env,
    )) as { items: Array<{ id: string; uid?: number }> };
    assert.ok(mailList.items.length >= 2);
    const mailDetail = (await invokeServicePlugin(
      { pluginId: "imap-mail", method: "read_message", args: { id: mailList.items[0].id, uid: mailList.items[0].uid } },
      signal,
      env,
    )) as MailMessageDetail;
    assert.ok(mailDetail.bodyText.length > 20);
  } finally {
    cleanup();
  }
});

test("Phase 4C: Universal default detail drill-down contract covers all archetypes, custom surfaces, mail routing & prompt prefix", () => {
  // All archetypes + generic undefined surface have a detail view with on-demand dynamicPrompt
  for (const arch of [undefined, "budget", "progress", "explore", "inbox", "board", "schedule", "doc", "chart"] as const) {
    const cfg = defaultNavigationForArchetype(arch, { title: "Test App", layout: "cards" }, "zh");
    const detailView = cfg.views.find((v) => v.id === "detail");
    assert.ok(detailView, `Archetype ${String(arch)} must have a detail view`);
    assert.ok(
      detailView.components.includes("dynamicSlot"),
      `Archetype ${String(arch)} detail view must include dynamicSlot`,
    );
    assert.ok(
      detailView.dynamicPrompt && detailView.dynamicPrompt.length > 5,
      `Archetype ${String(arch)} detail view must provide an on-demand dynamicPrompt`,
    );
  }

  // Custom navigation config missing a detail view gets auto-upgraded by ensureDefaultDetailView
  const minimalCustom = parseNavigationConfig({
    version: 1,
    initialViewId: "main",
    views: [
      {
        id: "main",
        kind: "main",
        title: "Custom List",
        layout: "cards",
        components: ["records"],
      },
    ],
  });
  const upgraded = ensureDefaultDetailView(minimalCustom, "zh");
  assert.ok(upgraded.views.some((v) => v.id === "detail" && Boolean(v.dynamicPrompt)));

  // Mail intent routing without hijacking Studio Inbox archetype creation
  assert.equal(localDiscovery("查看邮件")?.view, "mail");
  assert.equal(localDiscovery("check my mail")?.view, "mail");
  assert.equal(localDiscovery("Create a GitHub notifications inbox"), undefined);
  assert.equal(localDiscovery("创建一个邮件分诊收件箱"), undefined);

  // Compact static prompt includes native multi-level drill-down awareness
  assert.match(STATIC_STREAM_PREFIX, /multi-level detail drill-down/i);
});
