import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  CrossAppPrefetchedData,
  ResearchVenueRecommendation,
} from "../src/crossAppResearchTypes.ts";
import { inferVisualMotif } from "./pappLlmSchemas.ts";
import { normalizeCandidateImageUrl } from "./pluginDrivers/htmlExtract.ts";
import {
  PluginDriverError,
  assertSafeExternalUrl,
  isOfflinePluginsMode,
  resolvePluginEndpoint,
  safeFetchJson,
} from "./pluginDrivers/httpSafe.ts";

export const MEDIA_PROXY_PATH = "/api/media/image";
export const MEDIA_PROXY_MAX_BYTES = 4 * 1024 * 1024; // 4 MB
export const MEDIA_PROXY_TIMEOUT_MS = 6_000;
export const MEDIA_PROXY_MAX_CACHE_BYTES = 24 * 1024 * 1024; // 24 MB
export const MEDIA_PROXY_CACHE_TTL_MS = 3_600_000; // 1 hour

const ALLOWED_RASTER_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

const PROCESS_MEDIA_SECRET = randomBytes(32).toString("hex");

function resolveMediaSecret(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.UNAPP_MEDIA_PROXY_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : PROCESS_MEDIA_SECRET;
}

function computeImageHmac(url: string, secret: string): string {
  return createHmac("sha256", secret).update(url, "utf8").digest("hex").slice(0, 24);
}

/**
 * Creates a server-signed same-origin proxy URL `/api/media/image?u=<url>&sig=<hmac>`
 * so both desktop same-origin and cross-origin mobile `<img>` elements can load verified
 * raster images reliably without opening an arbitrary proxy to unauthenticated callers.
 */
export function signMediaImageUrl(
  rawUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (!rawUrl || typeof rawUrl !== "string") return undefined;
  if (rawUrl.startsWith(`${MEDIA_PROXY_PATH}?`)) return rawUrl;
  const clean = normalizeCandidateImageUrl(rawUrl);
  if (!clean) return undefined;
  const sig = computeImageHmac(clean, resolveMediaSecret(env));
  return `${MEDIA_PROXY_PATH}?u=${encodeURIComponent(clean)}&sig=${sig}`;
}

export function verifyMediaImageSignature(
  rawUrl: string,
  sig: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!rawUrl || !sig || !/^[0-9a-f]{24}$/i.test(sig)) return false;
  const expected = computeImageHmac(rawUrl, resolveMediaSecret(env));
  const a = Buffer.from(sig.toLowerCase(), "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

type CachedImageEntry = {
  body: Buffer;
  contentType: string;
  cachedAt: number;
};

const imageCache = new Map<string, CachedImageEntry>();
let imageCacheBytes = 0;

export function clearMediaProxyCache(): void {
  imageCache.clear();
  imageCacheBytes = 0;
}

export function getMediaProxyCacheStats(): { entries: number; bytes: number } {
  return { entries: imageCache.size, bytes: imageCacheBytes };
}

function getCachedImage(url: string, now = Date.now()): CachedImageEntry | undefined {
  const hit = imageCache.get(url);
  if (!hit) return undefined;
  if (now - hit.cachedAt > MEDIA_PROXY_CACHE_TTL_MS) {
    imageCache.delete(url);
    imageCacheBytes = Math.max(0, imageCacheBytes - hit.body.length);
    return undefined;
  }
  // Refresh LRU order
  imageCache.delete(url);
  imageCache.set(url, hit);
  return hit;
}

function putCachedImage(url: string, body: Buffer, contentType: string, now = Date.now()): void {
  if (body.length === 0 || body.length > MEDIA_PROXY_MAX_BYTES) return;
  const existing = imageCache.get(url);
  if (existing) {
    imageCacheBytes = Math.max(0, imageCacheBytes - existing.body.length);
    imageCache.delete(url);
  }
  while (imageCacheBytes + body.length > MEDIA_PROXY_MAX_CACHE_BYTES && imageCache.size > 0) {
    const oldestKey = imageCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = imageCache.get(oldestKey);
    imageCache.delete(oldestKey);
    if (oldest) imageCacheBytes = Math.max(0, imageCacheBytes - oldest.body.length);
  }
  if (imageCacheBytes + body.length <= MEDIA_PROXY_MAX_CACHE_BYTES) {
    imageCache.set(url, { body, contentType, cachedAt: now });
    imageCacheBytes += body.length;
  }
}

function normalizeRasterMime(rawContentType: string | null): string | null {
  if (!rawContentType) return null;
  const base = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ALLOWED_RASTER_MIMES.has(base)) return null;
  return base === "image/jpg" ? "image/jpeg" : base;
}

function looksLikeMarkupOrSvg(buf: Buffer): boolean {
  const head = buf.subarray(0, 256).toString("utf8").trimStart().toLowerCase();
  return (
    head.startsWith("<svg") ||
    head.startsWith("<?xml") ||
    head.startsWith("<!doctype") ||
    head.startsWith("<html") ||
    head.startsWith("<script")
  );
}

async function readResponseBufferLimited(
  res: Response,
  maxBytes: number,
): Promise<Buffer> {
  const declaredLen = Number(res.headers.get("content-length"));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new PluginDriverError("payload_too_large", "Image exceeds size limit.", 413);
  }
  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new PluginDriverError("payload_too_large", "Image exceeds size limit.", 413);
    }
    return Buffer.from(ab);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new PluginDriverError("payload_too_large", "Image exceeds size limit.", 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

export async function fetchProxiedRasterImage(
  rawUrl: string,
  opts: {
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
  } = {},
): Promise<{ body: Buffer; contentType: string; fromCache: boolean }> {
  const env = opts.env ?? process.env;
  const cached = getCachedImage(rawUrl);
  if (cached) {
    return { body: cached.body, contentType: cached.contentType, fromCache: true };
  }

  const timeoutMs = opts.timeoutMs ?? MEDIA_PROXY_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? MEDIA_PROXY_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? 2;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal
    ? AbortSignal.any([opts.signal, timeoutSignal])
    : timeoutSignal;

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const safeUrl = await assertSafeExternalUrl(currentUrl, { env });
    let res: Response;
    try {
      res = await fetch(safeUrl.href, {
        method: "GET",
        headers: {
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
        redirect: "manual",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal,
      });
    } catch {
      if (signal.aborted) {
        throw new PluginDriverError("timeout", "Image proxy timed out.", 504);
      }
      throw new PluginDriverError("upstream_failed", "Failed to fetch upstream image.", 502);
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc || hop === maxRedirects) {
        throw new PluginDriverError(
          "ssrf_blocked",
          "Blocked: excessive or invalid redirect.",
          403,
        );
      }
      currentUrl = new URL(loc, safeUrl).href;
      continue;
    }

    if (!res.ok) {
      throw new PluginDriverError(
        "upstream_failed",
        `Upstream image returned HTTP ${res.status}.`,
        res.status >= 400 && res.status < 500 ? 404 : 502,
      );
    }

    const mime = normalizeRasterMime(res.headers.get("content-type"));
    if (!mime) {
      await res.body?.cancel?.();
      throw new PluginDriverError(
        "invalid_input",
        "Blocked: upstream media type is not an allowed raster image.",
        415,
      );
    }

    const body = await readResponseBufferLimited(res, maxBytes);
    if (body.length === 0 || looksLikeMarkupOrSvg(body)) {
      throw new PluginDriverError(
        "invalid_input",
        "Blocked: image payload failed raster validation.",
        415,
      );
    }

    putCachedImage(rawUrl, body, mime);
    return { body, contentType: mime, fromCache: false };
  }

  throw new PluginDriverError("ssrf_blocked", "Blocked: redirect limit exceeded.", 403);
}

/**
 * HTTP handler for `GET /api/media/image?u=<encodedUrl>&sig=<hmac>`.
 */
export async function handleMediaImageRoute(
  req: IncomingMessage,
  res: ServerResponse,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (req.method !== "GET") {
    res.writeHead(405, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error: "method_not_allowed" }));
    return;
  }

  let targetUrl = "";
  let sig = "";
  try {
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    targetUrl = (parsed.searchParams.get("u") || "").trim();
    sig = (parsed.searchParams.get("sig") || "").trim();
  } catch {
    res.writeHead(400, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error: "invalid_url" }));
    return;
  }

  if (!verifyMediaImageSignature(targetUrl, sig, env)) {
    res.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error: "invalid_signature" }));
    return;
  }

  const controller = new AbortController();
  res.once("close", () => controller.abort());

  try {
    const { body, contentType, fromCache } = await fetchProxiedRasterImage(targetUrl, {
      signal: controller.signal,
      env,
    });
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": String(body.length),
      "Cache-Control": "public, max-age=3600",
      "Content-Security-Policy": "default-src 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "X-Unapp-Media-Cache": fromCache ? "HIT" : "MISS",
    });
    res.end(body);
  } catch (err) {
    if (res.destroyed || res.writableEnded) return;
    const status = err instanceof PluginDriverError ? err.status : 502;
    const code = err instanceof PluginDriverError ? err.code : "upstream_failed";
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify({ error: code }));
  }
}

async function fetchWikipediaThumbnail(
  query: string,
  lang: "zh" | "en",
  opts: { signal?: AbortSignal; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<string | undefined> {
  const clean = query.trim().slice(0, 80);
  if (clean.length < 2) return undefined;
  const url = resolvePluginEndpoint(
    `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(clean)}&gsrlimit=1&prop=pageimages&piprop=thumbnail&pithumbsize=640&format=json&utf8=1`,
    `/wiki/pageimages?lang=${lang}&q=${encodeURIComponent(clean)}`,
    opts.env,
  );
  try {
    const { data } = await safeFetchJson<{
      query?: {
        pages?: Record<string, { thumbnail?: { source?: string } }>;
      };
    }>(url, {
      signal: opts.signal,
      env: opts.env,
      timeoutMs: opts.timeoutMs ?? 2_200,
      maxBytes: 128 * 1024,
    });
    const pages = data.query?.pages ? Object.values(data.query.pages) : [];
    for (const p of pages) {
      const candidate = normalizeCandidateImageUrl(p.thumbnail?.source);
      if (candidate) return candidate;
    }
  } catch {
    /* non-fatal best-effort public thumbnail enrichment */
  }
  return undefined;
}

/**
 * Concurrently enriches items missing an `imageUrl` via keyless Wikipedia `pageimages`
 * API (<= 2.5s budget, never blocks main flow), guarantees every item has a semantic
 * `visualMotif`, and signs all external image URLs through `/api/media/image`.
 */
export async function enrichAndSignPAppImages(
  items: readonly ResearchVenueRecommendation[],
  opts: {
    lang: "en" | "zh";
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    maxLookup?: number;
  },
): Promise<ResearchVenueRecommendation[]> {
  const env = opts.env ?? process.env;
  const maxLookup = Math.min(6, opts.maxLookup ?? 5);
  const timeoutMs = Math.min(2_500, opts.timeoutMs ?? 2_200);
  const offline = isOfflinePluginsMode(env);

  const lookupSignal = opts.signal
    ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  let lookupsUsed = 0;
  return await Promise.all(
    items.map(async (item): Promise<ResearchVenueRecommendation> => {
      const visualMotif =
        item.visualMotif ??
        inferVisualMotif(`${item.title ?? item.name} ${item.category} ${item.summary ?? ""}`);

      let rawImg = item.imageUrl;
      if (!rawImg && !offline && lookupsUsed < maxLookup) {
        lookupsUsed += 1;
        const primaryLang: "zh" | "en" = /[\u4e00-\u9fff]/.test(item.title || item.name)
          ? "zh"
          : "en";
        const query = (item.title || item.name || "").trim();
        rawImg = await fetchWikipediaThumbnail(query, primaryLang, {
          signal: lookupSignal,
          env,
          timeoutMs,
        });
        if (!rawImg && primaryLang === "zh" && !lookupSignal.aborted) {
          rawImg = await fetchWikipediaThumbnail(query, "en", {
            signal: lookupSignal,
            env,
            timeoutMs: Math.min(1_200, timeoutMs),
          });
        }
      }

      const signedImg = rawImg ? signMediaImageUrl(rawImg, env) : undefined;
      return {
        ...item,
        visualMotif,
        ...(signedImg ? { imageUrl: signedImg } : {}),
      };
    }),
  );
}

/**
 * Signs all external image URLs inside a `CrossAppPrefetchedData` payload
 * (recommendations, guides, and hero-spotlight cover) for safe proxy loading.
 */
export function signResearchMediaUrls(
  prefetched: CrossAppPrefetchedData,
  env: NodeJS.ProcessEnv = process.env,
): CrossAppPrefetchedData {
  const recommendations = prefetched.recommendations.map((rec) => {
    const signed = rec.imageUrl ? signMediaImageUrl(rec.imageUrl, env) : undefined;
    return {
      ...rec,
      visualMotif:
        rec.visualMotif ??
        inferVisualMotif(`${rec.title ?? rec.name} ${rec.category} ${rec.summary ?? ""}`),
      ...(signed ? { imageUrl: signed } : {}),
    };
  });

  const guides = prefetched.guides.map((g) => {
    const signed = g.imageUrl ? signMediaImageUrl(g.imageUrl, env) : undefined;
    return signed ? { ...g, imageUrl: signed } : g;
  });

  const firstImg =
    recommendations.find((r) => r.imageUrl)?.imageUrl ??
    guides.find((g) => g.imageUrl)?.imageUrl;

  const composition = prefetched.composition
    ? {
        ...prefetched.composition,
        blocks: prefetched.composition.blocks.map((block) => {
          if (block.type !== "hero-spotlight") return block;
          const signedCover = block.coverImageUrl
            ? signMediaImageUrl(block.coverImageUrl, env)
            : firstImg;
          return signedCover ? { ...block, coverImageUrl: signedCover } : block;
        }),
      }
    : undefined;

  return {
    ...prefetched,
    recommendations,
    guides,
    ...(composition ? { composition } : {}),
  };
}
