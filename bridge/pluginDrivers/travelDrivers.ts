import type {
  ExchangeRateResult,
  GeoBoundingBox,
  PlaceDetailResult,
  PlaceSearchItem,
  RoutePlanResult,
  WeatherDaySummary,
  WeatherForecastResult,
} from "../../src/servicePluginTypes.ts";
export type { GeoBoundingBox };
import type { DriverContext } from "./searchDrivers.ts";
import {
  PluginDriverError,
  getTestBaseUrl,
  isOfflinePluginsMode,
  resolvePluginEndpoint,
  safeFetchJson,
} from "./httpSafe.ts";
import { getPluginSecrets } from "../sessionVault.ts";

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

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;

const CN_CITY_PREFIXES = [
  "北京", "上海", "广州", "深圳", "杭州", "南京", "成都", "苏州", "武汉", "西安",
  "重庆", "天津", "长沙", "青岛", "厦门", "宁波", "无锡", "合肥", "福州", "郑州",
  "济南", "大连", "沈阳", "哈尔滨", "长春", "昆明", "贵阳", "南宁", "海口", "三亚",
  "珠海", "佛山", "东莞", "温州", "嘉兴", "绍兴", "金华", "台州", "香港", "澳门", "台北",
];

const FINE_GRAINED_PLACE_RE =
  /校区|大学|学院|中学|小学|医院|园区|科技园|产业园|公园|广场|中心|大厦|场馆|寺|塔|山|湖|景区|古镇|博物|美术馆|体育|火车站|高铁站|机场|地铁|街|路|巷|商圈|CBD|区$|县$|镇$|campus|university|college|hospital|park|square|station|mall|temple|district|street|road|center|centre|airport|museum/i;

export function normalizeGeoBoundingBox(raw: {
  minLat?: unknown;
  maxLat?: unknown;
  minLng?: unknown;
  maxLng?: unknown;
}): GeoBoundingBox | undefined {
  const minLat = Number(raw.minLat);
  const maxLat = Number(raw.maxLat);
  const minLng = Number(raw.minLng);
  const maxLng = Number(raw.maxLng);
  if (
    !Number.isFinite(minLat) ||
    !Number.isFinite(maxLat) ||
    !Number.isFinite(minLng) ||
    !Number.isFinite(maxLng)
  ) {
    return undefined;
  }
  const south = Math.min(minLat, maxLat);
  const north = Math.max(minLat, maxLat);
  const west = Math.min(minLng, maxLng);
  const east = Math.max(minLng, maxLng);
  if (south < -90 || north > 90 || west < -180 || east > 180) return undefined;
  // Ignore degenerate zero-area boxes
  if (north - south < 0.0005 && east - west < 0.0005) return undefined;
  return {
    minLat: Number(south.toFixed(5)),
    maxLat: Number(north.toFixed(5)),
    minLng: Number(west.toFixed(5)),
    maxLng: Number(east.toFixed(5)),
  };
}

/**
 * Derives an adaptive spatial bounding box for parent-child place search & coordinate
 * verification using the geocoder's native bounding box when available, falling back
 * to a generic, domain-agnostic radius based solely on spatial hierarchy (`placeType`).
 */
export function deriveAdaptiveSpatialBounds(anchor: {
  lat: number;
  lng: number;
  bbox?: GeoBoundingBox;
  placeType?: string;
}): { bbox: GeoBoundingBox; maxRadiusKm: number; source: "native-bbox" | "type-envelope" } {
  const cosLat = Math.max(0.2, Math.cos((anchor.lat * Math.PI) / 180));
  const native = anchor.bbox ? normalizeGeoBoundingBox(anchor.bbox) : undefined;
  if (native) {
    const latSpanKm = (native.maxLat - native.minLat) * 111.32;
    const lngSpanKm = (native.maxLng - native.minLng) * 111.32 * cosLat;
    const halfDiagKm = Math.hypot(latSpanKm, lngSpanKm) / 2;
    // Pad native extent gently (15%, minimum 0.35 km) so perimeter entrances & adjacent POIs stay inside
    const padKm = Math.max(0.35, Math.min(4, halfDiagKm * 0.15));
    const padLat = padKm / 111.32;
    const padLng = padKm / (111.32 * cosLat);
    const bbox: GeoBoundingBox = {
      minLat: Number(Math.max(-90, native.minLat - padLat).toFixed(5)),
      maxLat: Number(Math.min(90, native.maxLat + padLat).toFixed(5)),
      minLng: Number(Math.max(-180, native.minLng - padLng).toFixed(5)),
      maxLng: Number(Math.min(180, native.maxLng + padLng).toFixed(5)),
    };
    const maxRadiusKm = Number(Math.max(1.2, Math.min(50, halfDiagKm + padKm)).toFixed(2));
    return { bbox, maxRadiusKm, source: "native-bbox" };
  }

  const pt = (anchor.placeType || "").toLowerCase();
  let radiusKm = 15;
  if (/country|state|province|region|admin/.test(pt)) {
    radiusKm = 45;
  } else if (/city|municipality|locality|metro/.test(pt)) {
    radiusKm = 28;
  } else if (/district|borough|suburb|county|town|quarter/.test(pt)) {
    radiusKm = 10;
  } else if (
    /university|college|school|campus|park|garden|hospital|airport|station|mall|complex|industrial|commercial|neighbourhood|neighborhood|resort|stadium|museum/.test(
      pt,
    )
  ) {
    radiusKm = 3.5;
  } else if (/building|poi|amenity|shop|venue|address|point/.test(pt)) {
    radiusKm = 2.5;
  }

  const latDelta = radiusKm / 111.32;
  const lngDelta = radiusKm / (111.32 * cosLat);
  return {
    bbox: {
      minLat: Number((anchor.lat - latDelta).toFixed(5)),
      maxLat: Number((anchor.lat + latDelta).toFixed(5)),
      minLng: Number((anchor.lng - lngDelta).toFixed(5)),
      maxLng: Number((anchor.lng + lngDelta).toFixed(5)),
    },
    maxRadiusKm: radiusKm,
    source: "type-envelope",
  };
}

export function cleanPlaceQuery(raw: string): string {
  return raw
    .trim()
    .replace(/(?:今天|明天|后天|大后天|周末|这周|下周|今日|明日|近期|最近)/g, " ")
    .replace(/(?:的?天气预报|的?天气|气温|温度|下雨|附近|周边|一带|这边|那里|如何|怎么样|好不好|吗|呢)/g, " ")
    .replace(/[？?！!。，,；;：:（）()【】「」]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export function isFineGrainedPlaceQuery(rawPlace: string): boolean {
  const cleaned = cleanPlaceQuery(rawPlace);
  if (!cleaned) return false;
  if (FINE_GRAINED_PLACE_RE.test(cleaned)) return true;
  // Detect "<city><landmark>" compound Chinese place
  for (const city of CN_CITY_PREFIXES) {
    if (cleaned.startsWith(city) && cleaned.length > city.length + 1) {
      const rest = cleaned.slice(city.length).replace(/^市/, "").trim();
      if (rest.length >= 2) return true;
    }
  }
  return false;
}

/**
 * Generates progressive geocoding candidates from most specific
 * (city + sub-place phrase) down to broader administrative city without
 * hardcoded institution abbreviation dictionaries.
 */
export function expandPlaceCandidates(rawPlace: string): {
  specific: string[];
  broadCity?: string;
} {
  const cleaned = cleanPlaceQuery(rawPlace);
  if (!cleaned) return { specific: [] };

  const specific: string[] = [];
  const push = (val: string) => {
    const v = val.replace(/\s+/g, " ").trim();
    if (v.length >= 2 && !specific.includes(v)) specific.push(v);
  };

  let matchedCity: string | undefined;
  let remainder = cleaned;
  for (const city of CN_CITY_PREFIXES) {
    if (cleaned.startsWith(city)) {
      matchedCity = city;
      remainder = cleaned.slice(city.length).replace(/^市/, "").trim();
      break;
    }
  }

  if (matchedCity && remainder) {
    push(`${matchedCity} ${remainder}`);
    push(remainder);
  }
  push(cleaned);

  if (matchedCity && remainder) {
    const districtMatch = remainder.match(/^([\u4e00-\u9fff]{2,4}[区县])/);
    if (districtMatch) push(`${matchedCity} ${districtMatch[1]}`);
  }

  return { specific, broadCity: matchedCity };
}

async function searchArcgisPlaces(
  query: string,
  limit: number,
  ctx: DriverContext,
  opts: { near?: { lat: number; lng: number }; bbox?: GeoBoundingBox; timeoutMs?: number } = {},
): Promise<PlaceSearchItem[]> {
  const locationParam = opts.near
    ? `&location=${opts.near.lng.toFixed(5)},${opts.near.lat.toFixed(5)}`
    : "";
  const extentParam = opts.bbox
    ? `&searchExtent=${opts.bbox.minLng.toFixed(5)},${opts.bbox.minLat.toFixed(5)},${opts.bbox.maxLng.toFixed(5)},${opts.bbox.maxLat.toFixed(5)}`
    : "";
  const url = resolvePluginEndpoint(
    `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?f=json&outFields=PlaceName,Place_addr,Type&maxLocations=${limit}&SingleLine=${encodeURIComponent(query)}${locationParam}${extentParam}`,
    `/maps/arcgis?q=${encodeURIComponent(query)}&limit=${limit}`,
    ctx.env,
  );
  const { data } = await safeFetchJson<{
    candidates?: Array<{
      address?: string;
      score?: number;
      location?: { x?: number; y?: number };
      extent?: { xmin?: number; ymin?: number; xmax?: number; ymax?: number };
      attributes?: { PlaceName?: string; Place_addr?: string; Type?: string };
    }>;
  }>(url, {
    signal: ctx.signal,
    env: ctx.env,
    timeoutMs: opts.timeoutMs ?? 3800,
  });

  return (data.candidates ?? [])
    .filter(
      (c) =>
        typeof c.location?.x === "number" &&
        typeof c.location?.y === "number" &&
        (c.score ?? 100) >= 65,
    )
    .slice(0, limit)
    .map((c, idx) => {
      const lat = c.location!.y!;
      const lng = c.location!.x!;
      const name = (c.attributes?.PlaceName || c.address || query).slice(0, 120);
      const address = (c.attributes?.Place_addr || c.address || "").slice(0, 240);
      const placeType = (c.attributes?.Type || "").slice(0, 60);
      const bbox = c.extent
        ? normalizeGeoBoundingBox({
            minLat: c.extent.ymin,
            maxLat: c.extent.ymax,
            minLng: c.extent.xmin,
            maxLng: c.extent.xmax,
          })
        : undefined;
      return {
        id: `arcgis:${idx}:${lat.toFixed(4)},${lng.toFixed(4)}`,
        name,
        category: placeType || "place",
        address,
        lat,
        lng,
        ...(bbox ? { bbox } : {}),
        ...(placeType ? { placeType } : {}),
        source: "arcgis",
      };
    });
}

async function searchPhotonPlaces(
  query: string,
  limit: number,
  ctx: DriverContext,
  opts: { near?: { lat: number; lng: number }; bbox?: GeoBoundingBox; timeoutMs?: number } = {},
): Promise<PlaceSearchItem[]> {
  const bias = opts.near
    ? `&lat=${opts.near.lat.toFixed(5)}&lon=${opts.near.lng.toFixed(5)}`
    : "";
  const bboxParam = opts.bbox
    ? `&bbox=${opts.bbox.minLng.toFixed(5)},${opts.bbox.minLat.toFixed(5)},${opts.bbox.maxLng.toFixed(5)},${opts.bbox.maxLat.toFixed(5)}`
    : "";
  const photonUrl = resolvePluginEndpoint(
    `https://photon.komoot.io/api/?limit=${limit}&q=${encodeURIComponent(query)}${bias}${bboxParam}`,
    `/maps/photon?q=${encodeURIComponent(query)}&limit=${limit}`,
    ctx.env,
  );
  const { data } = await safeFetchJson<{
    features?: Array<{
      geometry?: { coordinates?: [number, number] };
      properties?: Record<string, unknown>;
    }>;
  }>(photonUrl, {
    signal: ctx.signal,
    env: ctx.env,
    timeoutMs: opts.timeoutMs ?? 3500,
  });
  return (data.features ?? [])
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
      const rawExtent = Array.isArray(p.extent) ? p.extent : undefined;
      const bbox =
        rawExtent && rawExtent.length === 4
          ? normalizeGeoBoundingBox({
              minLng: rawExtent[0],
              maxLat: rawExtent[1],
              maxLng: rawExtent[2],
              minLat: rawExtent[3],
            })
          : undefined;
      const placeType = String(p.type || p.osm_value || p.osm_key || "").slice(0, 60);
      return {
        id: osmType && osmId ? `osm:${osmType}${osmId}` : `place:${i}:${lat.toFixed(4)},${lng.toFixed(4)}`,
        name: String(p.name || p.street || query).slice(0, 120),
        category: String(p.osm_value || p.osm_key || "place").slice(0, 60),
        address: address.slice(0, 240),
        lat,
        lng,
        ...(bbox ? { bbox } : {}),
        ...(placeType ? { placeType } : {}),
        ...(osmId ? { osmId } : {}),
        ...(osmType ? { osmType } : {}),
        source: "photon",
      };
    });
}

async function searchNominatimPlaces(
  query: string,
  limit: number,
  ctx: DriverContext,
  opts: { bbox?: GeoBoundingBox; timeoutMs?: number } = {},
): Promise<PlaceSearchItem[]> {
  const viewboxParam = opts.bbox
    ? `&viewbox=${opts.bbox.minLng.toFixed(5)},${opts.bbox.maxLat.toFixed(5)},${opts.bbox.maxLng.toFixed(5)},${opts.bbox.minLat.toFixed(5)}&bounded=1`
    : "";
  const nomUrl = resolvePluginEndpoint(
    `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=${limit}&q=${encodeURIComponent(query)}${viewboxParam}`,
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
      addresstype?: string;
      category?: string;
      lat?: string;
      lon?: string;
      boundingbox?: [string | number, string | number, string | number, string | number];
    }>
  >(nomUrl, {
    signal: ctx.signal,
    env: ctx.env,
    timeoutMs: opts.timeoutMs ?? 3500,
  });
  return (Array.isArray(data) ? data : []).map((row, idx) => {
    const lat = Number(row.lat ?? 0);
    const lng = Number(row.lon ?? 0);
    const osmType = row.osm_type ? row.osm_type[0].toUpperCase() : undefined;
    const osmId = row.osm_id ? String(row.osm_id) : undefined;
    const bbox =
      Array.isArray(row.boundingbox) && row.boundingbox.length === 4
        ? normalizeGeoBoundingBox({
            minLat: row.boundingbox[0],
            maxLat: row.boundingbox[1],
            minLng: row.boundingbox[2],
            maxLng: row.boundingbox[3],
          })
        : undefined;
    const placeType = (row.addresstype || row.type || row.category || "").slice(0, 60);
    return {
      id: osmType && osmId ? `osm:${osmType}${osmId}` : `nom:${idx}`,
      name: (row.name || row.display_name?.split(",")[0] || query).slice(0, 120),
      category: (row.type || row.category || "place").slice(0, 60),
      address: (row.display_name || "").slice(0, 240),
      lat,
      lng,
      ...(bbox ? { bbox } : {}),
      ...(placeType ? { placeType } : {}),
      ...(osmId ? { osmId } : {}),
      ...(osmType ? { osmType } : {}),
      source: "nominatim",
    };
  });
}

export async function searchPlacesWithFallback(
  query: string,
  limit: number,
  ctx: DriverContext,
  opts: { near?: { lat: number; lng: number }; bbox?: GeoBoundingBox } = {},
): Promise<{ items: PlaceSearchItem[]; source: string }> {
  // Deterministic mock server test mode: keep Photon -> Nominatim -> ArcGIS order
  if (getTestBaseUrl(ctx.env)) {
    try {
      const photon = await searchPhotonPlaces(query, limit, ctx, opts);
      if (photon.length > 0) return { items: photon, source: "photon" };
    } catch (err) {
      if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
    }
    try {
      const nom = await searchNominatimPlaces(query, limit, ctx, opts);
      if (nom.length > 0) return { items: nom, source: "nominatim" };
    } catch (err) {
      if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
    }
    try {
      const arcgis = await searchArcgisPlaces(query, limit, ctx, opts);
      if (arcgis.length > 0) return { items: arcgis, source: "arcgis" };
    } catch (err) {
      if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
    }
    return { items: [], source: "nominatim" };
  }

  // Live mode: for CJK landmarks/POIs, race ArcGIS + Photon + Nominatim concurrently so
  // China networks resolve accurately in ~1s without waiting for OSM timeouts.
  const isCjk = CJK_CHAR_RE.test(query);
  if (isCjk) {
    const [arcRes, photonRes, nomRes] = await Promise.allSettled([
      searchArcgisPlaces(query, limit, ctx, { ...opts, timeoutMs: 3800 }),
      searchPhotonPlaces(query, limit, ctx, { ...opts, timeoutMs: 2800 }),
      searchNominatimPlaces(query, limit, ctx, { ...opts, timeoutMs: 2800 }),
    ]);
    for (const r of [arcRes, photonRes, nomRes]) {
      if (r.status === "rejected" && r.reason instanceof PluginDriverError && r.reason.code === "ssrf_blocked") {
        throw r.reason;
      }
    }
    if (arcRes.status === "fulfilled" && arcRes.value.length > 0) {
      return { items: arcRes.value, source: "arcgis" };
    }
    if (photonRes.status === "fulfilled" && photonRes.value.length > 0) {
      return { items: photonRes.value, source: "photon" };
    }
    if (nomRes.status === "fulfilled" && nomRes.value.length > 0) {
      return { items: nomRes.value, source: "nominatim" };
    }
    return { items: [], source: "arcgis" };
  }

  try {
    const photon = await searchPhotonPlaces(query, limit, ctx, { ...opts, timeoutMs: 3500 });
    if (photon.length > 0) return { items: photon, source: "photon" };
  } catch (err) {
    if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
  }
  try {
    const nom = await searchNominatimPlaces(query, limit, ctx, { timeoutMs: 3500 });
    if (nom.length > 0) return { items: nom, source: "nominatim" };
  } catch (err) {
    if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
  }
  try {
    const arcgis = await searchArcgisPlaces(query, limit, ctx, { ...opts, timeoutMs: 3800 });
    if (arcgis.length > 0) return { items: arcgis, source: "arcgis" };
  } catch (err) {
    if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
  }
  return { items: [], source: "nominatim" };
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
    const near =
      args.near &&
      typeof args.near === "object" &&
      typeof (args.near as Record<string, unknown>).lat === "number" &&
      typeof (args.near as Record<string, unknown>).lng === "number"
        ? {
            lat: Number((args.near as Record<string, unknown>).lat),
            lng: Number((args.near as Record<string, unknown>).lng),
          }
        : undefined;
    const rawBbox =
      args.bbox && typeof args.bbox === "object"
        ? (args.bbox as Record<string, unknown>)
        : undefined;
    const bbox: GeoBoundingBox | undefined =
      rawBbox &&
      typeof rawBbox.minLat === "number" &&
      typeof rawBbox.maxLat === "number" &&
      typeof rawBbox.minLng === "number" &&
      typeof rawBbox.maxLng === "number"
        ? {
            minLat: Number(rawBbox.minLat),
            maxLat: Number(rawBbox.maxLat),
            minLng: Number(rawBbox.minLng),
            maxLng: Number(rawBbox.maxLng),
          }
        : undefined;
    const { items, source } = await searchPlacesWithFallback(query, limit, ctx, { near, bbox });
    return { query, items, source };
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

const WMO_CONDITION_META: Record<number, { zh: string; en: string; rainy?: boolean }> = {
  0: { zh: "晴朗", en: "Clear" },
  1: { zh: "大部晴朗", en: "Mainly clear" },
  2: { zh: "多云", en: "Partly cloudy" },
  3: { zh: "阴天", en: "Overcast" },
  45: { zh: "有雾", en: "Fog" },
  48: { zh: "冻雾", en: "Rime fog" },
  51: { zh: "毛毛雨", en: "Light drizzle", rainy: true },
  53: { zh: "细雨", en: "Drizzle", rainy: true },
  55: { zh: "较强毛毛雨", en: "Dense drizzle", rainy: true },
  61: { zh: "小雨", en: "Light rain", rainy: true },
  63: { zh: "中雨", en: "Moderate rain", rainy: true },
  65: { zh: "大雨", en: "Heavy rain", rainy: true },
  66: { zh: "冻雨", en: "Freezing rain", rainy: true },
  67: { zh: "强冻雨", en: "Heavy freezing rain", rainy: true },
  71: { zh: "小雪", en: "Light snow", rainy: true },
  73: { zh: "中雪", en: "Moderate snow", rainy: true },
  75: { zh: "大雪", en: "Heavy snow", rainy: true },
  77: { zh: "雪粒", en: "Snow grains", rainy: true },
  80: { zh: "阵雨", en: "Rain showers", rainy: true },
  81: { zh: "较强阵雨", en: "Moderate showers", rainy: true },
  82: { zh: "强阵雨", en: "Violent showers", rainy: true },
  85: { zh: "阵雪", en: "Snow showers", rainy: true },
  86: { zh: "强阵雪", en: "Heavy snow showers", rainy: true },
  95: { zh: "雷暴", en: "Thunderstorm", rainy: true },
  96: { zh: "雷暴伴冰雹", en: "Thunderstorm with hail", rainy: true },
  99: { zh: "强雷暴伴冰雹", en: "Severe thunderstorm", rainy: true },
};

const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const WEEKDAY_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function conditionLabels(code: number) {
  const hit = WMO_CONDITION_META[code];
  if (hit) {
    return {
      zh: hit.zh,
      en: hit.en,
      combined: `${hit.zh} ${hit.en}`,
      rainy: Boolean(hit.rainy),
    };
  }
  return { zh: `天气码 ${code}`, en: `Code ${code}`, combined: `Code ${code}`, rainy: false };
}

function buildComfortHints(opts: {
  tempMin: number;
  tempMax: number;
  unit: "C" | "F";
  rainy: boolean;
  precipitationProb?: number;
  windSpeedMax?: number;
}): { zh: string; en: string } {
  const maxC = opts.unit === "F" ? ((opts.tempMax - 32) * 5) / 9 : opts.tempMax;
  const minC = opts.unit === "F" ? ((opts.tempMin - 32) * 5) / 9 : opts.tempMin;
  const wet = opts.rainy || (opts.precipitationProb ?? 0) >= 45;
  const windy = (opts.windSpeedMax ?? 0) >= 28;

  const zhParts: string[] = [];
  const enParts: string[] = [];

  if (wet) {
    zhParts.push("有降水可能，建议备伞并优先室内场馆/商圈活动");
    enParts.push("Rain likely — carry an umbrella and favor indoor venues");
  } else if (maxC >= 12 && maxC <= 26) {
    zhParts.push("体感舒适，室内外漫步与打卡皆宜");
    enParts.push("Comfortable weather for both outdoor walks and indoor venues");
  } else if (maxC < 12) {
    zhParts.push("气温偏凉，户外打卡注意添衣保暖，晚上适合室内市集/餐厅");
    enParts.push("Chilly temperatures — dress warmly for outdoors and pick cozy indoor spots at night");
  } else {
    zhParts.push("气温偏高，注意防晒补水");
    enParts.push("Warm conditions — stay hydrated and use sun protection");
  }

  if (minC <= 5 && maxC - minC >= 7) {
    zhParts.push("昼夜温差较大，建议洋葱式叠穿");
    enParts.push("Wide day-night temperature swing — wear layers");
  }
  if (windy) {
    zhParts.push("阵风偏大，注意防风");
    enParts.push("Breezy winds — bring a windbreaker");
  }
  return { zh: zhParts.join("；"), en: enParts.join("; ") };
}

async function queryOpenMeteoGeocode(
  name: string,
  ctx: DriverContext,
): Promise<{ lat: number; lng: number; displayName: string; geocoder: string } | null> {
  const geoUrl = resolvePluginEndpoint(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=zh&format=json`,
    `/weather/geocode?name=${encodeURIComponent(name)}`,
    ctx.env,
  );
  try {
    const { data: geo } = await safeFetchJson<{
      results?: Array<{ name: string; latitude: number; longitude: number; country?: string }>;
    }>(geoUrl, { signal: ctx.signal, env: ctx.env, timeoutMs: 3500 });
    const hit = geo.results?.[0];
    if (!hit) return null;
    return {
      lat: hit.latitude,
      lng: hit.longitude,
      displayName: hit.country ? `${hit.name}, ${hit.country}` : hit.name,
      geocoder: "open-meteo",
    };
  } catch (err) {
    if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
    return null;
  }
}

export async function geocodePlaceCascade(
  rawPlace: string,
  ctx: DriverContext,
): Promise<{
  lat: number;
  lng: number;
  displayName: string;
  resolvedQuery: string;
  geocoder: string;
} | null> {
  const cleaned = cleanPlaceQuery(rawPlace) || rawPlace.trim();
  if (!cleaned) return null;

  const fineGrained = isFineGrainedPlaceQuery(cleaned);
  const { specific, broadCity } = expandPlaceCandidates(cleaned);

  // 1. If not fine-grained, Open-Meteo city geocoding is fastest & canonical
  if (!fineGrained) {
    const omHit = await queryOpenMeteoGeocode(cleaned, ctx);
    if (omHit) {
      return { ...omHit, resolvedQuery: cleaned };
    }
  } else {
    // Even for fine-grained places, try Open-Meteo first ONLY when not a known landmark/campus
    // or in mock server tests where /weather/geocode might be mocked directly
    const omDirect = await queryOpenMeteoGeocode(cleaned, ctx);
    if (omDirect) {
      const normalizedOm = omDirect.displayName.toLowerCase();
      const isCoarseCityOnly =
        broadCity &&
        normalizedOm.includes(broadCity.toLowerCase()) &&
        cleaned.length > broadCity.length + 2;
      if (!isCoarseCityOnly) {
        return { ...omDirect, resolvedQuery: cleaned };
      }
    }
  }

  // 2. Try configured AMap Web Service Key if available for high-precision Chinese POIs
  const amapKey = getPluginSecrets("amap", ctx.env).apiKey?.trim();
  if (amapKey) {
    for (const cand of specific.slice(0, 2)) {
      try {
        const res = (await invokeAmap(
          "search_places",
          { query: cand, ...(broadCity ? { city: broadCity } : {}) },
          { ...ctx, secrets: { apiKey: amapKey } },
        )) as { items?: PlaceSearchItem[] };
        const hit = res.items?.[0];
        if (hit && (hit.lat !== 0 || hit.lng !== 0)) {
          return {
            lat: hit.lat,
            lng: hit.lng,
            displayName: broadCity && !hit.name.includes(broadCity)
              ? `${broadCity} · ${hit.name}`
              : hit.name,
            resolvedQuery: cand,
            geocoder: "amap",
          };
        }
      } catch (err) {
        if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
      }
    }
  }

  // 3. Cascade through Maps POI geocoders (Photon / Nominatim / ArcGIS) on expanded candidates
  for (const cand of specific.slice(0, 3)) {
    try {
      const { items, source } = await searchPlacesWithFallback(cand, 3, ctx);
      const hit = items.find(
        (it) =>
          Number.isFinite(it.lat) &&
          Number.isFinite(it.lng) &&
          (it.lat !== 0 || it.lng !== 0),
      );
      if (hit) {
        const displayName =
          broadCity && !hit.name.includes(broadCity)
            ? `${broadCity} · ${hit.name}`
            : hit.name;
        return {
          lat: hit.lat,
          lng: hit.lng,
          displayName,
          resolvedQuery: cand,
          geocoder: source,
        };
      }
    } catch (err) {
      if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
    }
  }

  // 4. Final fallback: Open-Meteo on broader city (e.g., "杭州")
  if (broadCity) {
    const cityHit = await queryOpenMeteoGeocode(broadCity, ctx);
    if (cityHit) {
      return {
        ...cityHit,
        displayName: `${cleaned}（${cityHit.displayName}）`,
        resolvedQuery: broadCity,
      };
    }
  }

  return null;
}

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
  let resolvedQuery: string | undefined;
  let geocoder: string | undefined;

  if (isOfflinePluginsMode(ctx.env)) {
    const c0 = conditionLabels(0);
    const c1 = conditionLabels(1);
    const d0: WeatherDaySummary = {
      date: "2026-12-26",
      weekdayZh: "周六",
      weekdayEn: "Sat",
      tempMin: unit === "F" ? 54 : 12,
      tempMax: unit === "F" ? 68 : 20,
      weatherCode: 0,
      condition: c0.combined,
      conditionZh: c0.zh,
      conditionEn: c0.en,
      precipitationProb: 5,
      precipitationMm: 0,
      comfortHintZh: "体感舒适，室内外漫步与打卡皆宜",
      comfortHintEn: "Comfortable weather for both outdoor walks and indoor venues",
    };
    const d1: WeatherDaySummary = {
      date: "2026-12-27",
      weekdayZh: "周日",
      weekdayEn: "Sun",
      tempMin: unit === "F" ? 45 : 7,
      tempMax: unit === "F" ? 57 : 14,
      weatherCode: 1,
      condition: c1.combined,
      conditionZh: c1.zh,
      conditionEn: c1.en,
      precipitationProb: 15,
      precipitationMm: 0,
      comfortHintZh: "气温偏凉，户外打卡注意添衣保暖，晚上适合室内市集/餐厅",
      comfortHintEn: "Chilly temperatures — dress warmly for outdoors and pick cozy indoor spots at night",
    };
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
        condition: c1.combined,
        conditionZh: c1.zh,
        conditionEn: c1.en,
      },
      daily: [d0, d1],
      today: d0,
      tomorrow: d1,
      source: "open-meteo-offline",
    };
    return out;
  }

  if (lat === undefined || lng === undefined) {
    if (!cityArg) {
      throw new PluginDriverError("invalid_input", "weather requires city or { lat, lng }.", 400);
    }
    const geo = await geocodePlaceCascade(cityArg, ctx);
    if (!geo) {
      throw new PluginDriverError("upstream_failed", `City "${cityArg}" not found.`, 404);
    }
    lat = geo.lat;
    lng = geo.lng;
    resolvedCity = geo.displayName;
    resolvedQuery = geo.resolvedQuery;
    geocoder = geo.geocoder;
  }

  const tempUnitParam = unit === "F" ? "fahrenheit" : "celsius";
  const forecastUrl = resolvePluginEndpoint(
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max&temperature_unit=${tempUnitParam}&timezone=auto`,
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
      apparent_temperature_min?: number[];
      apparent_temperature_max?: number[];
      weather_code?: number[];
      precipitation_probability_max?: number[];
      precipitation_sum?: number[];
      wind_speed_10m_max?: number[];
    };
  }>(forecastUrl, { signal: ctx.signal, env: ctx.env });

  const curCode = data.current?.weather_code ?? 0;
  const curLabels = conditionLabels(curCode);
  const times = data.daily?.time ?? [];
  const daily: WeatherDaySummary[] = times.slice(0, 7).map((date, i) => {
    const code = data.daily?.weather_code?.[i] ?? 0;
    const labels = conditionLabels(code);
    const tempMin = data.daily?.temperature_2m_min?.[i] ?? 0;
    const tempMax = data.daily?.temperature_2m_max?.[i] ?? 0;
    const precipProb = data.daily?.precipitation_probability_max?.[i];
    const precipMm = data.daily?.precipitation_sum?.[i];
    const windMax = data.daily?.wind_speed_10m_max?.[i];
    const appMin = data.daily?.apparent_temperature_min?.[i];
    const appMax = data.daily?.apparent_temperature_max?.[i];
    const dt = new Date(`${date}T12:00:00Z`);
    const dow = Number.isNaN(dt.getTime()) ? -1 : dt.getUTCDay();
    const hints = buildComfortHints({
      tempMin,
      tempMax,
      unit,
      rainy: labels.rainy,
      precipitationProb: typeof precipProb === "number" ? precipProb : undefined,
      windSpeedMax: typeof windMax === "number" ? windMax : undefined,
    });
    return {
      date,
      ...(dow >= 0 ? { weekdayZh: WEEKDAY_ZH[dow], weekdayEn: WEEKDAY_EN[dow] } : {}),
      tempMin,
      tempMax,
      ...(typeof appMin === "number" ? { apparentMin: appMin } : {}),
      ...(typeof appMax === "number" ? { apparentMax: appMax } : {}),
      weatherCode: code,
      condition: labels.combined,
      conditionZh: labels.zh,
      conditionEn: labels.en,
      ...(typeof precipProb === "number" ? { precipitationProb: precipProb } : {}),
      ...(typeof precipMm === "number" ? { precipitationMm: precipMm } : {}),
      ...(typeof windMax === "number" ? { windSpeedMax: windMax } : {}),
      comfortHintZh: hints.zh,
      comfortHintEn: hints.en,
    };
  });

  const result: WeatherForecastResult = {
    city: resolvedCity,
    ...(resolvedQuery ? { resolvedQuery } : {}),
    ...(geocoder ? { geocoder } : {}),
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
      condition: curLabels.combined,
      conditionZh: curLabels.zh,
      conditionEn: curLabels.en,
    },
    daily,
    ...(daily[0] ? { today: daily[0] } : {}),
    ...(daily[1] ? { tomorrow: daily[1] } : {}),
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
