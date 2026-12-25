import type {
  ExchangeRateResult,
  PlaceDetailResult,
  PlaceSearchItem,
  RoutePlanResult,
  WeatherForecastResult,
} from "../../src/servicePluginTypes.ts";
import type { DriverContext } from "./searchDrivers.ts";
import {
  PluginDriverError,
  isOfflinePluginsMode,
  resolvePluginEndpoint,
  safeFetchJson,
} from "./httpSafe.ts";

const reqStr = (args: Record<string, unknown>, key: string, max = 200): string => {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new PluginDriverError("invalid_input", `Missing required string "${key}".`, 400);
  }
  return v.trim().slice(0, max);
};

function parseLatLng(raw: unknown, label: string): { lat: number; lng: number } {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.lat === "number" && typeof rec.lng === "number") {
      if (rec.lat >= -90 && rec.lat <= 90 && rec.lng >= -180 && rec.lng <= 180) {
        return { lat: rec.lat, lng: rec.lng };
      }
    }
  }
  if (Array.isArray(raw) && raw.length === 2 && typeof raw[0] === "number" && typeof raw[1] === "number") {
    // [lat, lng]
    if (raw[0] >= -90 && raw[0] <= 90 && raw[1] >= -180 && raw[1] <= 180) {
      return { lat: raw[0], lng: raw[1] };
    }
  }
  throw new PluginDriverError("invalid_input", `Invalid coordinates for "${label}". Expected {lat, lng}.`, 400);
}

function buildNavLinks(name: string, lat: number, lng: number) {
  const encoded = encodeURIComponent(name);
  return {
    amap: `https://uri.amap.com/marker?position=${lng},${lat}&name=${encoded}`,
    googleMaps: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`,
    osm: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`,
  };
}

export async function invokeMapsRouting(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "search_places" || method === "search") {
    const query = reqStr(args, "query", 160);
    const limit =
      typeof args.limit === "number"
        ? Math.min(15, Math.max(1, Math.trunc(args.limit)))
        : 8;
    if (isOfflinePluginsMode(ctx.env)) {
      const items: PlaceSearchItem[] = [
        {
          id: "osm:N1001",
          name: `${query} · 中心旗舰店`,
          category: "咖啡甜品",
          address: "静安区南京西路 1601 号",
          lat: 31.2244,
          lng: 121.4465,
          osmId: "1001",
          osmType: "N",
          rating: 4.8,
          source: "maps-routing-offline",
        },
        {
          id: "osm:N1002",
          name: `${query} · 滨江观景馆`,
          category: "特色门店",
          address: "黄浦区中山东一路 18 号",
          lat: 31.2397,
          lng: 121.4903,
          osmId: "1002",
          osmType: "N",
          rating: 4.7,
          source: "maps-routing-offline",
        },
        {
          id: "osm:N1003",
          name: `${query} · 淮海路精选店`,
          category: "生活休闲",
          address: "徐汇区淮海中路 999 号",
          lat: 31.2165,
          lng: 121.4589,
          osmId: "1003",
          osmType: "N",
          rating: 4.6,
          source: "maps-routing-offline",
        },
      ];
      return { query, items: items.slice(0, limit), source: "maps-routing-offline" };
    }
    const photonUrl = resolvePluginEndpoint(
      `https://photon.komoot.io/api/?limit=${limit}&q=${encodeURIComponent(query)}`,
      `/maps/photon?q=${encodeURIComponent(query)}&limit=${limit}`,
      ctx.env,
    );
    try {
      const { data } = await safeFetchJson<{
        features?: Array<{
          geometry?: { coordinates?: [number, number] };
          properties?: Record<string, unknown>;
        }>;
      }>(photonUrl, { signal: ctx.signal, env: ctx.env });
      const items: PlaceSearchItem[] = (data.features ?? [])
        .filter(
          (f) =>
            Array.isArray(f.geometry?.coordinates) &&
            f.geometry!.coordinates!.length === 2,
        )
        .map((f, i) => {
          const [lng, lat] = f.geometry!.coordinates!;
          const p = f.properties ?? {};
          const osmType = typeof p.osm_type === "string" ? p.osm_type.toUpperCase() : undefined;
          const osmId = p.osm_id !== undefined ? String(p.osm_id) : undefined;
          const address = [
            p.country,
            p.state,
            p.city,
            p.district,
            p.street,
            p.housenumber,
          ]
            .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
            .join(" · ");
          return {
            id: osmType && osmId ? `osm:${osmType}${osmId}` : `place:${i}:${lat.toFixed(4)},${lng.toFixed(4)}`,
            name: String(p.name || p.street || query).slice(0, 120),
            category: String(p.osm_value || p.osm_key || "place").slice(0, 60),
            address: address.slice(0, 240),
            lat,
            lng,
            ...(osmId ? { osmId } : {}),
            ...(osmType ? { osmType } : {}),
            source: "photon",
          };
        });
      if (items.length > 0) return { query, items, source: "photon" };
    } catch (err) {
      if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
      /* fallback to Nominatim */
    }

    const nomUrl = resolvePluginEndpoint(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=${limit}&q=${encodeURIComponent(query)}`,
      `/maps/nominatim?q=${encodeURIComponent(query)}&limit=${limit}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<
      Array<{
        osm_id?: number;
        osm_type?: string;
        display_name?: string;
        name?: string;
        type?: string;
        category?: string;
        lat?: string;
        lon?: string;
      }>
    >(nomUrl, { signal: ctx.signal, env: ctx.env });
    const items: PlaceSearchItem[] = (Array.isArray(data) ? data : []).map((row, idx) => {
      const lat = Number(row.lat ?? 0);
      const lng = Number(row.lon ?? 0);
      const osmType = row.osm_type ? row.osm_type[0].toUpperCase() : undefined;
      const osmId = row.osm_id ? String(row.osm_id) : undefined;
      return {
        id: osmType && osmId ? `osm:${osmType}${osmId}` : `nom:${idx}`,
        name: (row.name || row.display_name?.split(",")[0] || query).slice(0, 120),
        category: (row.type || row.category || "place").slice(0, 60),
        address: (row.display_name || "").slice(0, 240),
        lat,
        lng,
        ...(osmId ? { osmId } : {}),
        ...(osmType ? { osmType } : {}),
        source: "nominatim",
      };
    });
    return { query, items, source: "nominatim" };
  }

  if (method === "place_detail" || method === "detail") {
    const lat = typeof args.lat === "number" ? args.lat : undefined;
    const lng = typeof args.lng === "number" ? args.lng : undefined;
    const osmId = typeof args.osmId === "string" ? args.osmId.trim() : undefined;
    const osmType = typeof args.osmType === "string" ? args.osmType.trim().toUpperCase() : "N";
    const nameHint = typeof args.name === "string" ? args.name.trim() : "Location";

    if (isOfflinePluginsMode(ctx.env)) {
      const fLat = lat ?? 31.2244;
      const fLng = lng ?? 121.4465;
      const catalog: Record<
        string,
        { category: string; address: string; hours: string; phone: string; website: string }
      > = {
        "1001": {
          category: "咖啡甜品",
          address: "静安区南京西路 1601 号（地铁静安寺站 2 号口步行 3 分钟）",
          hours: "周一至周日 08:00 - 21:30",
          phone: "021-6248-1001",
          website: "https://example.org/places/1001",
        },
        "1002": {
          category: "特色门店",
          address: "黄浦区中山东一路 18 号（临江观景露台）",
          hours: "周一至周日 09:30 - 22:00",
          phone: "021-6321-1002",
          website: "https://example.org/places/1002",
        },
        "1003": {
          category: "生活休闲",
          address: "徐汇区淮海中路 999 号（环贸广场 L2）",
          hours: "周一至周日 10:00 - 22:00",
          phone: "021-5466-1003",
          website: "https://example.org/places/1003",
        },
      };
      const meta = (osmId && catalog[osmId]) || {
        category: "热门地点",
        address: `城市中心区 · 坐标 (${fLat.toFixed(4)}, ${fLng.toFixed(4)})`,
        hours: "09:00 - 21:00",
        phone: "021-6000-0100",
        website: "https://example.org/places/default",
      };
      const detail: PlaceDetailResult = {
        id: osmId ? `osm:${osmType}${osmId}` : `coord:${fLat},${fLng}`,
        name: nameHint,
        category: meta.category,
        address: meta.address,
        lat: fLat,
        lng: fLng,
        openingHours: meta.hours,
        phone: meta.phone,
        website: meta.website,
        navigationLinks: buildNavLinks(nameHint, fLat, fLng),
        source: "maps-routing-offline",
      };
      return detail;
    }

    let url: string;
    if (osmId && /^[NWR]$/.test(osmType)) {
      url = resolvePluginEndpoint(
        `https://nominatim.openstreetmap.org/lookup?osm_ids=${osmType}${encodeURIComponent(osmId)}&format=jsonv2&addressdetails=1&extratags=1`,
        `/maps/detail?osm=${osmType}${encodeURIComponent(osmId)}`,
        ctx.env,
      );
    } else if (lat !== undefined && lng !== undefined) {
      url = resolvePluginEndpoint(
        `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=jsonv2&addressdetails=1&extratags=1`,
        `/maps/detail?lat=${lat}&lng=${lng}`,
        ctx.env,
      );
    } else {
      throw new PluginDriverError(
        "invalid_input",
        "place_detail requires either { osmId, osmType } or { lat, lng }.",
        400,
      );
    }

    const { data } = await safeFetchJson<unknown>(url, {
      signal: ctx.signal,
      env: ctx.env,
    });
    const rec = (Array.isArray(data) ? data[0] : data) as
      | {
          osm_id?: number;
          osm_type?: string;
          name?: string;
          display_name?: string;
          type?: string;
          category?: string;
          lat?: string;
          lon?: string;
          address?: Record<string, string>;
          extratags?: Record<string, string>;
        }
      | undefined;
    if (!rec) {
      throw new PluginDriverError("upstream_failed", "Place detail not found.", 404);
    }
    const rLat = Number(rec.lat ?? lat ?? 0);
    const rLng = Number(rec.lon ?? lng ?? 0);
    const resolvedName = (rec.name || nameHint || rec.display_name?.split(",")[0] || "Place").slice(0, 120);
    const extra = rec.extratags ?? {};
    const detail: PlaceDetailResult = {
      id:
        rec.osm_type && rec.osm_id
          ? `osm:${rec.osm_type[0].toUpperCase()}${rec.osm_id}`
          : `coord:${rLat.toFixed(5)},${rLng.toFixed(5)}`,
      name: resolvedName,
      category: (rec.type || rec.category || "place").slice(0, 60),
      address: (rec.display_name || "").slice(0, 300),
      lat: rLat,
      lng: rLng,
      ...(rec.address ? { addressParts: rec.address } : {}),
      ...(extra.opening_hours ? { openingHours: extra.opening_hours.slice(0, 120) } : {}),
      ...(extra.phone || extra["contact:phone"]
        ? { phone: (extra.phone || extra["contact:phone"]).slice(0, 60) }
        : {}),
      ...(extra.website || extra["contact:website"]
        ? { website: (extra.website || extra["contact:website"]).slice(0, 240) }
        : {}),
      navigationLinks: buildNavLinks(resolvedName, rLat, rLng),
      source: "nominatim",
    };
    return detail;
  }

  if (method === "plan_route" || method === "route") {
    const from = parseLatLng(args.from, "from");
    const to = parseLatLng(args.to, "to");
    const rawMode = typeof args.mode === "string" ? args.mode.toLowerCase() : "driving";
    const mode: "driving" | "walking" | "cycling" =
      rawMode === "walking" || rawMode === "foot"
        ? "walking"
        : rawMode === "cycling" || rawMode === "bike"
          ? "cycling"
          : "driving";
    const osrmProfile =
      mode === "walking" ? "foot" : mode === "cycling" ? "bike" : "driving";

    if (isOfflinePluginsMode(ctx.env)) {
      const dLat = to.lat - from.lat;
      const dLng = to.lng - from.lng;
      const approxMeters = Math.max(
        850,
        Math.round(Math.hypot(dLat * 111_000, dLng * 95_000) * 1.25),
      );
      const modeFactor =
        mode === "walking"
          ? { dist: 0.94, speedMps: 1.35, curve: 0.0018 }
          : mode === "cycling"
            ? { dist: 0.98, speedMps: 4.2, curve: -0.0022 }
            : { dist: 1.08, speedMps: 8.6, curve: 0.0032 };
      const distanceMeters = Math.round(approxMeters * modeFactor.dist);
      const durationSeconds = Math.max(120, Math.round(distanceMeters / modeFactor.speedMps));
      const p1: [number, number] = [
        from.lat + dLat * 0.25 + modeFactor.curve,
        from.lng + dLng * 0.22 - modeFactor.curve * 0.6,
      ];
      const p2: [number, number] = [
        from.lat + dLat * 0.55 + modeFactor.curve * 0.7,
        from.lng + dLng * 0.52 + modeFactor.curve * 0.4,
      ];
      const p3: [number, number] = [
        from.lat + dLat * 0.82 - modeFactor.curve * 0.4,
        from.lng + dLng * 0.84 + modeFactor.curve * 0.5,
      ];
      const result: RoutePlanResult = {
        mode,
        distanceMeters,
        durationSeconds,
        from,
        to,
        geometry: [[from.lat, from.lng], p1, p2, p3, [to.lat, to.lng]],
        steps:
          mode === "walking"
            ? [
                { instruction: "沿主干道人行道出发直行", distanceMeters: Math.round(distanceMeters * 0.35), roadName: "南京西路" },
                { instruction: "经路口人行横道右转进入支路", distanceMeters: Math.round(distanceMeters * 0.4), roadName: "延安中路" },
                { instruction: "直行抵达目的地入口", distanceMeters: Math.round(distanceMeters * 0.25), roadName: "目的路段" },
              ]
            : mode === "cycling"
              ? [
                  { instruction: "沿非机动车道向前骑行", distanceMeters: Math.round(distanceMeters * 0.4), roadName: "南京西路绿道" },
                  { instruction: "左转进入滨江骑行道", distanceMeters: Math.round(distanceMeters * 0.42), roadName: "中山东一路" },
                  { instruction: "靠右停靠到达目的地", distanceMeters: Math.round(distanceMeters * 0.18), roadName: "目的路段" },
                ]
              : [
                  { instruction: "出发驶入城市主干道", distanceMeters: Math.round(distanceMeters * 0.32), roadName: "延安高架辅道" },
                  { instruction: "向右前方并道行驶", distanceMeters: Math.round(distanceMeters * 0.48), roadName: "南京东路" },
                  { instruction: "靠右减速抵达目的地", distanceMeters: Math.round(distanceMeters * 0.2), roadName: "目的路段" },
                ],
        source: "maps-routing-offline",
      };
      return result;
    }

    const url = resolvePluginEndpoint(
      `https://router.project-osrm.org/route/v1/${osrmProfile}/${from.lng},${from.lat};${to.lng},${to.lat}?steps=true&geometries=geojson&overview=full`,
      `/maps/osrm/${osrmProfile}?from=${from.lat},${from.lng}&to=${to.lat},${to.lng}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      routes?: Array<{
        distance: number;
        duration: number;
        geometry?: { coordinates?: [number, number][] };
        legs?: Array<{
          steps?: Array<{
            distance: number;
            duration?: number;
            name?: string;
            maneuver?: { type?: string; modifier?: string };
          }>;
        }>;
      }>;
    }>(url, { signal: ctx.signal, env: ctx.env });

    const route = data.routes?.[0];
    if (!route) {
      throw new PluginDriverError("upstream_failed", "No route found between the specified points.", 404);
    }
    const rawCoords = route.geometry?.coordinates ?? [];
    // Convert GeoJSON [lng, lat] -> Leaflet-native [lat, lng]
    const stride = Math.max(1, Math.ceil(rawCoords.length / 1500));
    const geometry: [number, number][] = [];
    for (let i = 0; i < rawCoords.length; i += 1) {
      if (i % stride === 0 || i === rawCoords.length - 1) {
        const [lng, lat] = rawCoords[i];
        geometry.push([lat, lng]);
      }
    }
    if (geometry.length < 2) {
      geometry.push([from.lat, from.lng], [to.lat, to.lng]);
    }

    const steps = (route.legs ?? []).flatMap((leg) =>
      (leg.steps ?? []).map((s) => {
        const action = [s.maneuver?.type, s.maneuver?.modifier]
          .filter(Boolean)
          .join(" ");
        return {
          instruction: s.name ? `${action || "continue"} · ${s.name}` : action || "continue",
          distanceMeters: Math.round(s.distance),
          ...(typeof s.duration === "number" ? { durationSeconds: Math.round(s.duration) } : {}),
          ...(s.name ? { roadName: s.name } : {}),
        };
      }),
    );

    const result: RoutePlanResult = {
      mode,
      distanceMeters: Math.round(route.distance),
      durationSeconds: Math.round(route.duration),
      from,
      to,
      geometry,
      steps: steps.slice(0, 80),
      source: "osrm",
    };
    return result;
  }

  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on maps-routing.`, 400);
}

export async function invokeAmap(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  const apiKey = ctx.secrets.apiKey?.trim();
  if (method === "deep_link" || (!apiKey && (method === "search_places" || method === "plan_route"))) {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    const toName = typeof args.toName === "string" ? args.toName.trim() : query || "目的地";
    const fromName = typeof args.fromName === "string" ? args.fromName.trim() : "当前位置";
    const mode = typeof args.mode === "string" ? args.mode : "car";
    return {
      mode: "deep_link",
      configuredApiKey: false,
      searchUrl: query
        ? `https://uri.amap.com/search?keyword=${encodeURIComponent(query)}`
        : undefined,
      navigationUrl: `https://uri.amap.com/navigation?from=,,${encodeURIComponent(fromName)}&to=,,${encodeURIComponent(toName)}&mode=${encodeURIComponent(mode)}&callnative=1`,
      source: "amap",
    };
  }
  if (!apiKey) {
    throw new PluginDriverError(
      "not_configured",
      "Configure AMap Web Service API Key to query live AMap POI/route details, or use deep_link.",
      400,
    );
  }
  if (method === "search_places") {
    const query = reqStr(args, "query", 120);
    const city = typeof args.city === "string" ? args.city.trim() : "";
    const url = resolvePluginEndpoint(
      `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(apiKey)}&keywords=${encodeURIComponent(query)}&city=${encodeURIComponent(city)}&offset=10`,
      `/amap/place?q=${encodeURIComponent(query)}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      pois?: Array<{
        id?: string;
        name?: string;
        type?: string;
        address?: string;
        location?: string;
      }>;
    }>(url, { signal: ctx.signal, env: ctx.env });
    const items: PlaceSearchItem[] = (data.pois ?? []).map((p, i) => {
      const [lngStr, latStr] = (p.location ?? "0,0").split(",");
      return {
        id: p.id || `amap:${i}`,
        name: p.name || query,
        category: p.type || "poi",
        address: typeof p.address === "string" ? p.address : "",
        lat: Number(latStr || 0),
        lng: Number(lngStr || 0),
        source: "amap",
      };
    });
    return { query, items, source: "amap" };
  }
  if (method === "place_detail" || method === "detail") {
    const id = reqStr(args, "id", 64);
    const url = resolvePluginEndpoint(
      `https://restapi.amap.com/v3/place/detail?key=${encodeURIComponent(apiKey)}&id=${encodeURIComponent(id)}`,
      `/amap/detail?id=${encodeURIComponent(id)}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      pois?: Array<{
        id?: string;
        name?: string;
        type?: string;
        address?: string;
        tel?: string;
        location?: string;
        biz_ext?: { open_time?: string; rating?: string };
      }>;
    }>(url, { signal: ctx.signal, env: ctx.env });
    const p = data.pois?.[0];
    if (!p) throw new PluginDriverError("upstream_failed", "AMap POI not found.", 404);
    const [lngStr, latStr] = (p.location ?? "0,0").split(",");
    const lat = Number(latStr || 0);
    const lng = Number(lngStr || 0);
    return {
      id: p.id || id,
      name: p.name || id,
      category: p.type || "poi",
      address: typeof p.address === "string" ? p.address : "",
      lat,
      lng,
      ...(p.tel ? { phone: p.tel } : {}),
      ...(p.biz_ext?.open_time ? { openingHours: p.biz_ext.open_time } : {}),
      navigationLinks: buildNavLinks(p.name || id, lat, lng),
      source: "amap",
    };
  }
  if (method === "plan_route") {
    const from = parseLatLng(args.from, "from");
    const to = parseLatLng(args.to, "to");
    const rawMode = typeof args.mode === "string" ? args.mode.toLowerCase() : "driving";
    const endpoint =
      rawMode === "walking"
        ? "walking"
        : rawMode === "transit"
          ? "transit/integrated"
          : "driving";
    const url = resolvePluginEndpoint(
      `https://restapi.amap.com/v3/direction/${endpoint}?key=${encodeURIComponent(apiKey)}&origin=${from.lng},${from.lat}&destination=${to.lng},${to.lat}`,
      `/amap/route/${endpoint}?from=${from.lat},${from.lng}&to=${to.lat},${to.lng}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      route?: {
        paths?: Array<{
          distance?: string;
          duration?: string;
          steps?: Array<{ instruction?: string; distance?: string; polyline?: string }>;
        }>;
      };
    }>(url, { signal: ctx.signal, env: ctx.env });
    const path = data.route?.paths?.[0];
    if (!path) throw new PluginDriverError("upstream_failed", "AMap route unavailable.", 404);
    const geometry: [number, number][] = [];
    for (const step of path.steps ?? []) {
      for (const pair of (step.polyline ?? "").split(";")) {
        const [lngS, latS] = pair.split(",");
        const lat = Number(latS);
        const lng = Number(lngS);
        if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
          geometry.push([lat, lng]);
        }
      }
    }
    if (geometry.length < 2) geometry.push([from.lat, from.lng], [to.lat, to.lng]);
    return {
      mode: rawMode === "walking" ? "walking" : rawMode === "transit" ? "transit" : "driving",
      distanceMeters: Number(path.distance ?? 0),
      durationSeconds: Number(path.duration ?? 0),
      from,
      to,
      geometry,
      steps: (path.steps ?? []).map((s) => ({
        instruction: s.instruction ?? "",
        distanceMeters: Number(s.distance ?? 0),
      })),
      source: "amap",
    };
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on amap.`, 400);
}

export async function invokeGoogleMaps(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  const apiKey = ctx.secrets.apiKey?.trim();
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (method === "deep_link" || !apiKey) {
    const origin = typeof args.origin === "string" ? args.origin.trim() : "";
    const destination = typeof args.destination === "string" ? args.destination.trim() : query;
    return {
      mode: "deep_link",
      configuredApiKey: Boolean(apiKey),
      searchUrl: query
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
        : undefined,
      navigationUrl: destination
        ? `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}`
        : undefined,
      source: "google-maps",
    };
  }
  if (method === "search_places") {
    const q = reqStr(args, "query", 160);
    const url = resolvePluginEndpoint(
      `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${encodeURIComponent(q)}&key=${encodeURIComponent(apiKey)}`,
      `/gmaps/search?q=${encodeURIComponent(q)}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      results?: Array<{
        place_id?: string;
        name?: string;
        formatted_address?: string;
        rating?: number;
        types?: string[];
        geometry?: { location?: { lat: number; lng: number } };
      }>;
    }>(url, { signal: ctx.signal, env: ctx.env });
    return {
      query: q,
      items: (data.results ?? []).slice(0, 10).map((r, i) => ({
        id: r.place_id || `gmaps:${i}`,
        name: r.name || q,
        category: r.types?.[0] || "place",
        address: r.formatted_address || "",
        lat: r.geometry?.location?.lat ?? 0,
        lng: r.geometry?.location?.lng ?? 0,
        ...(typeof r.rating === "number" ? { rating: r.rating } : {}),
        source: "google-maps",
      })),
      source: "google-maps",
    };
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on google-maps.`, 400);
}

const WMO_LABELS: Record<number, string> = {
  0: "晴朗 Clear",
  1: "大部晴朗 Mainly clear",
  2: "多云 Partly cloudy",
  3: "阴天 Overcast",
  45: "有雾 Fog",
  51: "毛毛雨 Drizzle",
  61: "小雨 Rain",
  63: "中雨 Moderate rain",
  65: "大雨 Heavy rain",
  71: "小雪 Snow",
  80: "阵雨 Rain showers",
  95: "雷暴 Thunderstorm",
};

export async function invokeWeather(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method !== "forecast" && method !== "current") {
    throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on weather.`, 400);
  }
  const unit: "C" | "F" =
    args.unit === "F" || ctx.prefs.tempUnit === "F" ? "F" : "C";
  const cityArg =
    typeof args.city === "string" && args.city.trim()
      ? args.city.trim()
      : typeof ctx.prefs.defaultCity === "string" && ctx.prefs.defaultCity.trim()
        ? ctx.prefs.defaultCity.trim()
        : "";
  let lat = typeof args.lat === "number" ? args.lat : undefined;
  let lng = typeof args.lng === "number" ? args.lng : undefined;
  let resolvedCity = cityArg || "Location";

  if (isOfflinePluginsMode(ctx.env)) {
    const out: WeatherForecastResult = {
      city: resolvedCity,
      lat: lat ?? 39.9042,
      lng: lng ?? 116.4074,
      unit,
      current: {
        temperature: unit === "F" ? 72 : 22,
        apparentTemperature: unit === "F" ? 71 : 21,
        humidity: 55,
        windSpeed: 12,
        weatherCode: 1,
        condition: WMO_LABELS[1],
      },
      daily: [
        { date: "2026-12-26", tempMin: 16, tempMax: 24, weatherCode: 0, condition: WMO_LABELS[0], precipitationProb: 5 },
      ],
      source: "open-meteo-offline",
    };
    return out;
  }

  if (lat === undefined || lng === undefined) {
    if (!cityArg) {
      throw new PluginDriverError("invalid_input", "weather requires city or { lat, lng }.", 400);
    }
    const geoUrl = resolvePluginEndpoint(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cityArg)}&count=1&language=zh&format=json`,
      `/weather/geocode?name=${encodeURIComponent(cityArg)}`,
      ctx.env,
    );
    const { data: geo } = await safeFetchJson<{
      results?: Array<{ name: string; latitude: number; longitude: number; country?: string }>;
    }>(geoUrl, { signal: ctx.signal, env: ctx.env });
    const hit = geo.results?.[0];
    if (!hit) {
      throw new PluginDriverError("upstream_failed", `City "${cityArg}" not found.`, 404);
    }
    lat = hit.latitude;
    lng = hit.longitude;
    resolvedCity = hit.country ? `${hit.name}, ${hit.country}` : hit.name;
  }

  const tempUnitParam = unit === "F" ? "fahrenheit" : "celsius";
  const forecastUrl = resolvePluginEndpoint(
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=${tempUnitParam}&timezone=auto`,
    `/weather/forecast?lat=${lat}&lng=${lng}&unit=${unit}`,
    ctx.env,
  );
  const { data } = await safeFetchJson<{
    current?: {
      temperature_2m?: number;
      apparent_temperature?: number;
      relative_humidity_2m?: number;
      wind_speed_10m?: number;
      weather_code?: number;
    };
    daily?: {
      time?: string[];
      temperature_2m_min?: number[];
      temperature_2m_max?: number[];
      weather_code?: number[];
      precipitation_probability_max?: number[];
    };
  }>(forecastUrl, { signal: ctx.signal, env: ctx.env });

  const curCode = data.current?.weather_code ?? 0;
  const times = data.daily?.time ?? [];
  const daily = times.slice(0, 7).map((date, i) => {
    const code = data.daily?.weather_code?.[i] ?? 0;
    return {
      date,
      tempMin: data.daily?.temperature_2m_min?.[i] ?? 0,
      tempMax: data.daily?.temperature_2m_max?.[i] ?? 0,
      weatherCode: code,
      condition: WMO_LABELS[code] ?? `Code ${code}`,
      ...(typeof data.daily?.precipitation_probability_max?.[i] === "number"
        ? { precipitationProb: data.daily.precipitation_probability_max[i] }
        : {}),
    };
  });

  const result: WeatherForecastResult = {
    city: resolvedCity,
    lat,
    lng,
    unit,
    current: {
      temperature: data.current?.temperature_2m ?? 0,
      ...(typeof data.current?.apparent_temperature === "number"
        ? { apparentTemperature: data.current.apparent_temperature }
        : {}),
      ...(typeof data.current?.relative_humidity_2m === "number"
        ? { humidity: data.current.relative_humidity_2m }
        : {}),
      ...(typeof data.current?.wind_speed_10m === "number"
        ? { windSpeed: data.current.wind_speed_10m }
        : {}),
      weatherCode: curCode,
      condition: WMO_LABELS[curCode] ?? `Code ${curCode}`,
    },
    daily,
    source: "open-meteo",
  };
  return result;
}

export async function invokeExchangeRates(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method !== "convert" && method !== "rates") {
    throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on exchange-rates.`, 400);
  }
  const base = (
    typeof args.base === "string" && /^[A-Za-z]{3}$/.test(args.base.trim())
      ? args.base.trim()
      : typeof ctx.prefs.baseCurrency === "string" && /^[A-Za-z]{3}$/.test(ctx.prefs.baseCurrency)
        ? ctx.prefs.baseCurrency
        : "USD"
  ).toUpperCase();
  const target =
    typeof args.target === "string" && /^[A-Za-z]{3}$/.test(args.target.trim())
      ? args.target.trim().toUpperCase()
      : undefined;
  const amount =
    typeof args.amount === "number" && Number.isFinite(args.amount) && args.amount >= 0
      ? args.amount
      : 1;

  if (isOfflinePluginsMode(ctx.env)) {
    const rates: Record<string, number> = { USD: 1, CNY: 7.2, EUR: 0.92, JPY: 154, HKD: 7.78, GBP: 0.79 };
    const rate = target ? (rates[target] ?? 1) : undefined;
    const out: ExchangeRateResult = {
      base,
      amount,
      updatedAt: "2026-12-26T00:00:00Z",
      rates,
      ...(target && rate !== undefined
        ? { converted: { target, rate, result: Number((amount * rate).toFixed(4)) } }
        : {}),
      source: "exchange-rates-offline",
    };
    return out;
  }

  const url = resolvePluginEndpoint(
    `https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`,
    `/fx/latest/${encodeURIComponent(base)}`,
    ctx.env,
  );
  const { data } = await safeFetchJson<{
    base_code?: string;
    time_last_update_utc?: string;
    rates?: Record<string, number>;
  }>(url, { signal: ctx.signal, env: ctx.env });

  const allRates = data.rates ?? {};
  const majorCodes = ["CNY", "USD", "EUR", "JPY", "HKD", "GBP", "AUD", "CAD", "SGD", "KRW"];
  const picked: Record<string, number> = {};
  for (const code of majorCodes) {
    if (typeof allRates[code] === "number") picked[code] = allRates[code];
  }
  if (target && typeof allRates[target] === "number") {
    picked[target] = allRates[target];
  }
  const targetRate = target ? allRates[target] : undefined;
  const result: ExchangeRateResult = {
    base: data.base_code ?? base,
    amount,
    updatedAt: data.time_last_update_utc ?? new Date().toISOString(),
    rates: picked,
    ...(target && typeof targetRate === "number"
      ? {
          converted: {
            target,
            rate: targetRate,
            result: Number((amount * targetRate).toFixed(4)),
          },
        }
      : {}),
    source: "open.er-api.com",
  };
  return result;
}
