import { SaxesParser } from "saxes";
import type {
  ArticleDetailResult,
  ProductDetailResult,
  SearchResultItem,
} from "../../src/servicePluginTypes.ts";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  yen: "¥",
  copy: "©",
};

export function decodeHtmlEntities(input: string): string {
  if (!input) return "";
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&([a-zA-Z]+);/g, (full, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? full);
}

export function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function stripNoiseBlocks(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|iframe|svg|canvas|template|form|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+(?:class|id)\s*=\s*["'][^"']*(?:ad-|ads|advert|banner|cookie|popup|modal|sidebar|comment-list|promo)[^"']*["'][^>]*>[\s\S]*?<\/(?:div|section|aside)>/gi, " ");
}

export function extractOpenGraphMeta(html: string): Record<string, string> {
  const meta: Record<string, string> = {};
  const metaRe = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(html)) !== null) {
    const tag = m[0];
    const keyMatch = tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i);
    const valMatch = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i);
    if (keyMatch && valMatch) {
      const key = keyMatch[1].trim().toLowerCase();
      const val = decodeHtmlEntities(valMatch[1].trim());
      if (val && !(key in meta)) meta[key] = val;
    }
  }
  return meta;
}

export function extractJsonLdObjects(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const re =
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const raw = m[1].trim();
    if (!raw || raw.length > 200_000) continue;
    try {
      const parsed = JSON.parse(raw);
      const pushObj = (val: unknown) => {
        if (!val || typeof val !== "object") return;
        if (Array.isArray(val)) {
          for (const item of val) pushObj(item);
          return;
        }
        const rec = val as Record<string, unknown>;
        if (Array.isArray(rec["@graph"])) {
          for (const g of rec["@graph"]) pushObj(g);
        }
        out.push(rec);
      };
      pushObj(parsed);
    } catch {
      /* ignore malformed JSON-LD block */
    }
  }
  return out;
}

export function extractSpecTable(html: string): Record<string, string> {
  const specs: Record<string, string> = {};
  const addPair = (rawKey: string, rawVal: string) => {
    const k = stripTags(rawKey).replace(/[:：]\s*$/, "").slice(0, 60);
    const v = stripTags(rawVal).slice(0, 180);
    if (k && v && Object.keys(specs).length < 24 && !(k in specs)) {
      specs[k] = v;
    }
  };
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let m: RegExpExecArray | null;
  while ((m = trRe.exec(html)) !== null) {
    const row = m[1];
    const thTd = row.match(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>[\s\S]*?<td\b[^>]*>([\s\S]*?)<\/td>/i);
    if (thTd) addPair(thTd[1], thTd[2]);
  }
  const dlRe = /<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/gi;
  while ((m = dlRe.exec(html)) !== null) {
    addPair(m[1], m[2]);
  }
  return specs;
}

const SEO_PIPE_RE = /[|｜]/g;

const LEAD_GEN_EXACT_RE =
  /(?:长按复制微信|复制微信(?:号|搜索|添加)?|添加微信|加微信|微信同号|微信号[：:\s]*[A-Za-z0-9_-]{4,}|扫码咨询|扫码加微|私信领攻略|24小时热线|咨询热线|免费咨询|免费规划|金牌领队|金牌导游|本地(?:金牌)?领队|纯玩无购物|纯玩团|无强制购物|跟团游|跟团报价|跟团费用|人均只需|人均只要|人均仅需|旅行社|国际旅行|许可证号\s*[：:]?\s*[A-Za-z0-9-]*|L-[A-Z]{2,4}-\d{4,6}|趣哇旅游|宝国国际|品质纯玩|精品小团|私人定制游|管家式服务)/gi;

const HOTLINE_PHONE_RE =
  /(?:(?:☎️|📞|☎|📱|热线|电话|微信|咨询|联系|导游|领队)[^\n。！？!?]{0,16}(?:1[3-9]\d{9}|400[-\s]?\d{3,4}[-\s]?\d{3,4})|(?:1[3-9]\d{9})[^\n。！？!?]{0,16}(?:微信|同号|咨询|长按|复制|热线|领队|导游))/gi;

const INLINE_PROMO_CLAUSE_RE =
  /(?:【[^】]*(?:复制|微信|热线|咨询|扫码|添加)[^】]*】|☎️[^，。！？!?\n]{0,40}|📞[^，。！？!?\n]{0,40}|许可证号[：:\s]*[A-Za-z0-9-]+)/gi;

export function isSeoMultiPipeTitle(title: string): boolean {
  if (!title) return false;
  const pipes = title.match(SEO_PIPE_RE);
  if (!pipes) return false;
  if (pipes.length >= 3) return true;
  // Two pipes packed with generic hotel/tour agency keyword stuffing
  if (
    pipes.length >= 2 &&
    /(?:旅行社|跟团|自由行|酒店预订|门票价格|报价|旅游攻略大全|几日游|纯玩)/.test(title)
  ) {
    return true;
  }
  return false;
}

export function countLeadGenSpamSignals(text: string): number {
  if (!text) return 0;
  let count = 0;
  const exactMatches = text.match(LEAD_GEN_EXACT_RE);
  if (exactMatches) count += exactMatches.length;
  const phoneMatches = text.match(HOTLINE_PHONE_RE);
  if (phoneMatches) count += phoneMatches.length * 2;
  return count;
}

export function isLeadGenSpamText(text: string): boolean {
  if (!text) return false;
  if (HOTLINE_PHONE_RE.test(text)) {
    HOTLINE_PHONE_RE.lastIndex = 0;
    return true;
  }
  HOTLINE_PHONE_RE.lastIndex = 0;
  if (LEAD_GEN_EXACT_RE.test(text)) {
    LEAD_GEN_EXACT_RE.lastIndex = 0;
    return true;
  }
  LEAD_GEN_EXACT_RE.lastIndex = 0;
  return false;
}

export function cleanLeadGenText(text: string): string {
  if (!text) return "";
  return text
    .replace(INLINE_PROMO_CLAUSE_RE, " ")
    .replace(HOTLINE_PHONE_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripLeadGenParagraphs(paragraphs: readonly string[]): {
  clean: string[];
  removedCount: number;
  spamRatio: number;
} {
  if (paragraphs.length === 0) {
    return { clean: [], removedCount: 0, spamRatio: 0 };
  }
  const clean: string[] = [];
  let removedCount = 0;
  for (const raw of paragraphs) {
    const p = raw.trim();
    if (!p) continue;
    if (isLeadGenSpamText(p)) {
      removedCount += 1;
      continue;
    }
    const scrubbed = cleanLeadGenText(p);
    if (scrubbed.length >= 12) {
      clean.push(scrubbed);
    }
  }
  const total = clean.length + removedCount;
  return {
    clean,
    removedCount,
    spamRatio: total > 0 ? removedCount / total : 0,
  };
}

const BAD_IMAGE_URL_RE =
  /(?:\.svg(?:$|[?#]|\.(?:png|jpe?g|webp|gif))|\/favicon|favicon\.ico|apple-touch-icon|(?:^|[/._-])(?:logo|site[-_]?logo|brand[-_]?logo|avatar|default[-_]?avatar|icon|icons|sprite|placeholder|default[-_]?(?:img|image|cover|share|thumb)|no[-_]?(?:image|photo|pic)|nopic|missing[-_]?(?:img|image)|share[-_]?(?:img|image|card|banner|logo)|og[-_]?(?:default|share|logo)|social[-_]?(?:share|card)|brand[-_]?(?:mark|banner|cover)|qrcode|qr[-_]?code|wx[-_]?qr|watermark|emblem|seal|badge|crest|coat[-_]?of[-_]?arms|flag[-_]?of|locator[-_]?map|location[-_]?map|map[-_]?of|blank|spacer|pixel|tracking|analytics|beacon|doubleclick|googlesyndication|banner[-_]?ad|advert|loading|spinner)(?:[/._-]|$)|1x1|transparent\.png)/i;

const URL_DIM_PAIR_RE = /(?:^|[/._=-])(\d{2,4})x(\d{2,4})(?:[/._&-]|$)/i;
const URL_PX_THUMB_RE = /\/(\d{2,4})px-/i;

export function hasAcceptableImageDimensions(
  width?: number,
  height?: number,
  opts: { minWidth?: number; minHeight?: number; maxAspect?: number; minAspect?: number } = {},
): boolean {
  const minW = opts.minWidth ?? 200;
  const minH = opts.minHeight ?? 120;
  const maxAspect = opts.maxAspect ?? 3.5;
  const minAspect = opts.minAspect ?? 1 / 2.5;
  const hasW = typeof width === "number" && Number.isFinite(width) && width > 0;
  const hasH = typeof height === "number" && Number.isFinite(height) && height > 0;
  if (hasW && width < minW) return false;
  if (hasH && height < minH) return false;
  if (hasW && hasH) {
    const ratio = width / height;
    if (ratio > maxAspect || ratio < minAspect) return false;
  }
  return true;
}

/**
 * Domain-agnostic reference-value gate (R65): rejects generic site logos, icons,
 * favicons, avatars, QR codes, watermarks, vector emblems (.svg / .svg.png),
 * flags/seals/badges, default share banners, tiny images (< 200x120), and
 * extreme ribbon aspect ratios (> 3.5:1 or < 1:2.5).
 */
export function isLowReferenceValueImageUrl(href: string): boolean {
  if (!href || href.length > 1024) return true;
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return true;
  }
  const pathAndQuery = `${parsed.pathname}${parsed.search}`;
  if (BAD_IMAGE_URL_RE.test(pathAndQuery) || BAD_IMAGE_URL_RE.test(href)) {
    return true;
  }

  // Check explicit WxH hints in pathname or query params
  const pairMatch = pathAndQuery.match(URL_DIM_PAIR_RE);
  if (pairMatch) {
    const w = Number(pairMatch[1]);
    const h = Number(pairMatch[2]);
    if (!hasAcceptableImageDimensions(w, h)) return true;
  }
  const pxMatch = parsed.pathname.match(URL_PX_THUMB_RE);
  if (pxMatch) {
    const px = Number(pxMatch[1]);
    if (Number.isFinite(px) && px > 0 && px < 200) return true;
  }

  const qW = Number(parsed.searchParams.get("w") ?? parsed.searchParams.get("width"));
  const qH = Number(parsed.searchParams.get("h") ?? parsed.searchParams.get("height"));
  if (
    (Number.isFinite(qW) && qW > 0) ||
    (Number.isFinite(qH) && qH > 0)
  ) {
    if (
      !hasAcceptableImageDimensions(
        Number.isFinite(qW) && qW > 0 ? qW : undefined,
        Number.isFinite(qH) && qH > 0 ? qH : undefined,
      )
    ) {
      return true;
    }
  }
  return false;
}

export function normalizeCandidateImageUrl(
  rawUrl: unknown,
  baseUrl?: string,
): string | undefined {
  if (typeof rawUrl !== "string") return undefined;
  let trimmed = decodeHtmlEntities(rawUrl.trim());
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("javascript:")) {
    return undefined;
  }
  if (trimmed.startsWith("//")) trimmed = `https:${trimmed}`;
  let resolved: URL;
  try {
    resolved = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
  } catch {
    return undefined;
  }
  if (resolved.protocol !== "https:" && resolved.protocol !== "http:") {
    return undefined;
  }
  const href = resolved.href;
  if (isLowReferenceValueImageUrl(href)) return undefined;
  return href;
}

/**
 * Extracts a clean, high-reference-value raster cover image URL from an HTML document:
 * og:image / twitter:image -> JSON-LD image/thumbnailUrl -> first substantive body <img>.
 * Automatically resolves relative URLs and filters out SVG/vector emblems, favicons,
 * logos, avatars, seals/badges, tiny images (< 200x120), and ribbon banners.
 */
export function extractPrimaryImageUrl(
  html: string,
  baseUrl: string,
  precomputedMeta?: Record<string, string>,
  precomputedJsonLd?: readonly Record<string, unknown>[],
): string | undefined {
  const meta = precomputedMeta ?? extractOpenGraphMeta(html);
  const ogW = Number(meta["og:image:width"]);
  const ogH = Number(meta["og:image:height"]);
  const ogDimsOk = hasAcceptableImageDimensions(
    Number.isFinite(ogW) && ogW > 0 ? ogW : undefined,
    Number.isFinite(ogH) && ogH > 0 ? ogH : undefined,
  );
  if (ogDimsOk) {
    for (const key of [
      "og:image:secure_url",
      "og:image",
      "twitter:image:src",
      "twitter:image",
    ]) {
      const candidate = normalizeCandidateImageUrl(meta[key], baseUrl);
      if (candidate) return candidate;
    }
  }

  const jsonLds = precomputedJsonLd ?? extractJsonLdObjects(html);
  const pickFromLdVal = (val: unknown): string | undefined => {
    if (!val) return undefined;
    if (typeof val === "string") return normalizeCandidateImageUrl(val, baseUrl);
    if (Array.isArray(val)) {
      for (const item of val) {
        const hit = pickFromLdVal(item);
        if (hit) return hit;
      }
      return undefined;
    }
    if (typeof val === "object") {
      const rec = val as Record<string, unknown>;
      const w = asNumber(rec.width);
      const h = asNumber(rec.height);
      if (!hasAcceptableImageDimensions(w, h)) return undefined;
      return pickFromLdVal(rec.url ?? rec.contentUrl ?? rec.thumbnailUrl);
    }
    return undefined;
  };
  for (const ld of jsonLds) {
    const hit = pickFromLdVal(ld.image) ?? pickFromLdVal(ld.thumbnailUrl);
    if (hit) return hit;
  }

  const cleaned = stripNoiseBlocks(html);
  const scopeMatch =
    cleaned.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i) ??
    cleaned.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const bodyHtml = scopeMatch ? scopeMatch[1] : cleaned;

  const imgRe = /<img\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  let checked = 0;
  while ((m = imgRe.exec(bodyHtml)) !== null && checked < 20) {
    checked += 1;
    const attrs = m[1];
    const widthMatch = attrs.match(/\bwidth\s*=\s*["']?(\d{1,4})/i);
    const heightMatch = attrs.match(/\bheight\s*=\s*["']?(\d{1,4})/i);
    const w = widthMatch ? Number(widthMatch[1]) : undefined;
    const h = heightMatch ? Number(heightMatch[1]) : undefined;
    if (!hasAcceptableImageDimensions(w, h)) continue;
    const cls = attrs.match(/\b(?:class|id|alt)\s*=\s*["']([^"']*)["']/i)?.[1] ?? "";
    if (/avatar|logo|icon|emoji|badge|emblem|seal|brand|share|watermark|placeholder|qr|advert|banner/i.test(cls)) {
      continue;
    }
    const src =
      attrs.match(/\b(?:data-original|data-src|data-lazy-src|src)\s*=\s*["']([^"']+)["']/i)?.[1] ??
      "";
    const candidate = normalizeCandidateImageUrl(src, baseUrl);
    if (candidate) return candidate;
  }
  return undefined;
}

export function extractArticleFromHtml(
  html: string,
  url: string,
): ArticleDetailResult {
  const meta = extractOpenGraphMeta(html);
  const imageUrl = extractPrimaryImageUrl(html, url, meta);
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const h1Match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const title =
    meta["og:title"] ||
    (h1Match ? stripTags(h1Match[1]) : "") ||
    (titleMatch ? stripTags(titleMatch[1]) : "") ||
    url;

  const cleaned = stripNoiseBlocks(html);
  const articleBodyMatch =
    cleaned.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i) ??
    cleaned.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const bodyHtml = articleBodyMatch ? articleBodyMatch[1] : cleaned;

  const rawParagraphs: string[] = [];
  const pRe = /<(?:p|h2|h3|li|blockquote)\b[^>]*>([\s\S]*?)<\/(?:p|h2|h3|li|blockquote)>/gi;
  let m: RegExpExecArray | null;
  while ((m = pRe.exec(bodyHtml)) !== null && rawParagraphs.length < 48) {
    const text = stripTags(m[1]);
    if (text.length >= 16 && !rawParagraphs.includes(text)) {
      rawParagraphs.push(text.slice(0, 1200));
    }
  }
  if (rawParagraphs.length === 0) {
    const fallback = stripTags(bodyHtml);
    if (fallback) {
      for (const chunk of fallback.split(/(?<=[。！？.!?])\s+/).slice(0, 24)) {
        const trimmed = chunk.trim();
        if (trimmed.length >= 12) rawParagraphs.push(trimmed.slice(0, 1200));
      }
    }
  }

  const { clean: paragraphs } = stripLeadGenParagraphs(rawParagraphs);

  const rawExcerpt =
    meta["og:description"] ||
    meta.description ||
    paragraphs[0]?.slice(0, 280) ||
    "";
  const excerpt = isLeadGenSpamText(rawExcerpt)
    ? paragraphs[0]?.slice(0, 280) || ""
    : cleanLeadGenText(rawExcerpt);
  const wordCount = paragraphs.reduce((acc, p) => acc + p.length, 0);

  return {
    url,
    title: title.slice(0, 220),
    ...(meta.author ? { byline: meta.author.slice(0, 80) } : {}),
    ...(meta["og:site_name"] ? { siteName: meta["og:site_name"].slice(0, 80) } : {}),
    ...(meta["article:published_time"]
      ? { publishedAt: meta["article:published_time"].slice(0, 40) }
      : {}),
    excerpt: excerpt.slice(0, 320),
    paragraphs,
    wordCount,
    ...(imageUrl ? { imageUrl } : {}),
  };
}

function asNumber(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const cleaned = val.replace(/[,¥$€£\s]/g, "");
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export function extractProductDetailFromHtml(
  html: string,
  url: string,
  source: string,
): ProductDetailResult {
  const meta = extractOpenGraphMeta(html);
  const jsonLds = extractJsonLdObjects(html);
  const specs = extractSpecTable(html);

  const productLd = jsonLds.find((obj) => {
    const t = obj["@type"];
    if (typeof t === "string") return t.toLowerCase() === "product";
    if (Array.isArray(t)) {
      return t.some((x) => typeof x === "string" && x.toLowerCase() === "product");
    }
    return false;
  });

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title =
    (typeof productLd?.name === "string" ? productLd.name.trim() : "") ||
    meta["og:title"] ||
    (titleMatch ? stripTags(titleMatch[1]) : "") ||
    url;

  let brand: string | undefined;
  if (typeof productLd?.brand === "string") brand = productLd.brand.trim();
  else if (
    productLd?.brand &&
    typeof productLd.brand === "object" &&
    typeof (productLd.brand as Record<string, unknown>).name === "string"
  ) {
    brand = String((productLd.brand as Record<string, unknown>).name).trim();
  } else if (meta["product:brand"]) {
    brand = meta["product:brand"];
  }

  let price: number | undefined;
  let currency: string | undefined;
  let availability: string | undefined;
  const rawOffers = productLd?.offers;
  const offer = (Array.isArray(rawOffers) ? rawOffers[0] : rawOffers) as
    | Record<string, unknown>
    | undefined;
  if (offer && typeof offer === "object") {
    price = asNumber(offer.price) ?? asNumber(offer.lowPrice);
    if (typeof offer.priceCurrency === "string") currency = offer.priceCurrency.trim();
    if (typeof offer.availability === "string") {
      availability = offer.availability.replace(/^https?:\/\/schema\.org\//i, "");
    }
  }
  if (price === undefined) {
    price = asNumber(meta["product:price:amount"] ?? meta["og:price:amount"]);
  }
  if (!currency) {
    currency = meta["product:price:currency"] ?? meta["og:price:currency"];
  }

  let rating: number | undefined;
  let reviewCount: number | undefined;
  const agg = productLd?.aggregateRating as Record<string, unknown> | undefined;
  if (agg && typeof agg === "object") {
    rating = asNumber(agg.ratingValue);
    reviewCount = asNumber(agg.reviewCount ?? agg.ratingCount);
  }

  const images: string[] = [];
  const pushImg = (raw: unknown) => {
    const clean = normalizeCandidateImageUrl(raw, url);
    if (clean && !images.includes(clean) && images.length < 6) {
      images.push(clean.slice(0, 512));
    }
  };
  if (Array.isArray(productLd?.image)) {
    for (const img of productLd.image) pushImg(img);
  } else {
    pushImg(productLd?.image);
  }
  pushImg(meta["og:image"]);
  pushImg(meta["twitter:image"]);
  if (images.length === 0) {
    const fallbackImg = extractPrimaryImageUrl(html, url, meta, jsonLds);
    if (fallbackImg) pushImg(fallbackImg);
  }

  // Additional properties in JSON-LD
  if (Array.isArray(productLd?.additionalProperty)) {
    for (const prop of productLd.additionalProperty) {
      if (prop && typeof prop === "object") {
        const rec = prop as Record<string, unknown>;
        if (typeof rec.name === "string" && rec.value !== undefined) {
          const k = rec.name.trim().slice(0, 60);
          const v = String(rec.value).trim().slice(0, 180);
          if (k && v && !(k in specs)) specs[k] = v;
        }
      }
    }
  }
  if (typeof productLd?.sku === "string" && !("SKU" in specs)) {
    specs.SKU = productLd.sku.trim().slice(0, 80);
  }

  const description =
    (typeof productLd?.description === "string"
      ? stripTags(productLd.description)
      : "") ||
    meta["og:description"] ||
    meta.description ||
    "";

  const pros: string[] = [];
  const cons: string[] = [];
  const prosMatch = html.match(/(?:优点|Pros|亮点)[\s:：]*<\/[^>]+>\s*<ul[^>]*>([\s\S]*?)<\/ul>/i);
  if (prosMatch) {
    for (const li of prosMatch[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)) {
      const t = stripTags(li[1]);
      if (t && pros.length < 6) pros.push(t.slice(0, 140));
    }
  }
  const consMatch = html.match(/(?:缺点|Cons|不足)[\s:：]*<\/[^>]+>\s*<ul[^>]*>([\s\S]*?)<\/ul>/i);
  if (consMatch) {
    for (const li of consMatch[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)) {
      const t = stripTags(li[1]);
      if (t && cons.length < 6) cons.push(t.slice(0, 140));
    }
  }

  return {
    url,
    title: title.slice(0, 220),
    ...(brand ? { brand: brand.slice(0, 80) } : {}),
    ...(price !== undefined ? { price } : {}),
    ...(price !== undefined
      ? { priceText: `${currency ?? "USD"} ${price}` }
      : {}),
    ...(currency ? { currency: currency.slice(0, 12) } : {}),
    ...(availability ? { availability: availability.slice(0, 60) } : {}),
    ...(rating !== undefined ? { rating } : {}),
    ...(reviewCount !== undefined ? { reviewCount } : {}),
    images,
    description: description.slice(0, 600),
    specs,
    pros,
    cons,
    source,
  };
}

export function parseDuckDuckGoHtml(html: string): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  const linkRe =
    /<a\b[^>]*class\s*=\s*["'][^"']*result__a[^"']*["'][^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe =
    /<(?:a|div|span)\b[^>]*class\s*=\s*["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/gi;

  const links: Array<{ url: string; title: string; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    let href = decodeHtmlEntities(m[1].trim());
    if (href.startsWith("//")) href = "https:" + href;
    try {
      const parsed = new URL(href, "https://html.duckduckgo.com");
      const uddg = parsed.searchParams.get("uddg");
      if (uddg) href = uddg;
    } catch {
      /* keep raw */
    }
    if (!/^https?:\/\//i.test(href)) continue;
    const title = stripTags(m[2]);
    if (!title) continue;
    links.push({ url: href, title: title.slice(0, 240), index: m.index });
  }

  const snippets: Array<{ text: string; index: number }> = [];
  while ((m = snippetRe.exec(html)) !== null) {
    snippets.push({ text: stripTags(m[1]).slice(0, 500), index: m.index });
  }

  for (let i = 0; i < links.length && items.length < 15; i += 1) {
    const cur = links[i];
    const nextIdx = links[i + 1]?.index ?? Infinity;
    const snip = snippets.find((s) => s.index > cur.index && s.index < nextIdx);
    if (!items.some((x) => x.url === cur.url)) {
      items.push({
        title: cur.title,
        url: cur.url,
        snippet: snip?.text ?? "",
        source: "duckduckgo",
      });
    }
  }
  return items;
}

function decodeBingRedirectUrl(rawHref: string): string {
  let href = decodeHtmlEntities(rawHref.trim());
  if (href.startsWith("//")) href = "https:" + href;
  if (!/^https?:\/\//i.test(href)) return "";
  try {
    const parsed = new URL(href);
    if (
      parsed.hostname.endsWith(".bing.com") &&
      parsed.pathname.startsWith("/ck/")
    ) {
      const u = parsed.searchParams.get("u");
      if (u && u.startsWith("a1")) {
        const b64 = u.slice(2).replace(/-/g, "+").replace(/_/g, "/");
        const decoded = Buffer.from(b64, "base64").toString("utf8").trim();
        if (/^https?:\/\//i.test(decoded)) return decoded;
      }
    }
  } catch {
    /* keep raw */
  }
  return href;
}

export function parseBingHtml(
  html: string,
  sourceLabel = "bing",
): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  const blockRe = /<li\b[^>]*class\s*=\s*["'][^"']*\bb_algo\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(html)) !== null && items.length < 20) {
    const block = m[1];
    const h2Link = block.match(/<h2\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    if (!h2Link) continue;
    const rawHref = h2Link[1].match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] ?? "";
    const url = decodeBingRedirectUrl(rawHref);
    if (!/^https?:\/\//i.test(url)) continue;
    const title = stripTags(h2Link[2]).slice(0, 260);
    if (!title) continue;
    const capMatch =
      block.match(/<div\b[^>]*class\s*=\s*["'][^"']*\bb_caption\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) ??
      block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = capMatch ? stripTags(capMatch[1]).slice(0, 600) : "";
    if (!items.some((x) => x.url === url)) {
      items.push({
        title,
        url,
        snippet,
        source: sourceLabel,
      });
    }
  }
  return items;
}

export function parseSo360Html(
  html: string,
  sourceLabel = "so360",
): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  const blockRe = /<li\b[^>]*class\s*=\s*["'][^"']*\bres-list\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(html)) !== null && items.length < 20) {
    const block = m[1];
    const linkMatch =
      block.match(/<h3\b[^>]*class\s*=\s*["'][^"']*\bres-title\b[^"']*["'][^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i) ??
      block.match(/<h3\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const attrs = linkMatch[1];
    const mdUrl = attrs.match(/\bdata-mdurl\s*=\s*["']([^"']+)["']/i)?.[1];
    const dataUrl = attrs.match(/\bdata-url\s*=\s*["']([^"']+)["']/i)?.[1];
    const rawHref = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    let url = decodeHtmlEntities((mdUrl || dataUrl || rawHref || "").trim());
    if (url.startsWith("//")) url = "https:" + url;
    if (!/^https?:\/\//i.test(url)) continue;
    // Skip 360 internal jump redirects when no real destination URL is available
    if (/^https?:\/\/www\.so\.com\/link\b/i.test(url) && !mdUrl && !dataUrl) {
      const mParam = (() => {
        try {
          return new URL(url).searchParams.get("url");
        } catch {
          return null;
        }
      })();
      if (mParam && /^https?:\/\//i.test(mParam)) url = mParam;
    }
    const title = stripTags(linkMatch[2]).slice(0, 260);
    if (!title) continue;
    const descMatch =
      block.match(/<p\b[^>]*class\s*=\s*["'][^"']*\bres-desc\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i) ??
      block.match(/<span\b[^>]*class\s*=\s*["'][^"']*\bres-list-summary\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) ??
      block.match(/<div\b[^>]*class\s*=\s*["'][^"']*\bres-rich\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const snippet = descMatch ? stripTags(descMatch[1]).slice(0, 600) : "";
    if (!items.some((x) => x.url === url)) {
      items.push({
        title,
        url,
        snippet,
        source: sourceLabel,
      });
    }
  }
  return items;
}

export function parseRssOrAtomFeed(
  xml: string,
  sourceLabel = "rss",
): SearchResultItem[] {
  const parser = new SaxesParser();
  const items: SearchResultItem[] = [];
  let inEntry = false;
  let field = "";
  let current: {
    id?: string;
    title: string;
    url: string;
    snippet: string;
    publishedAt?: string;
    authors: string[];
  } | null = null;

  parser.on("doctype", () => {
    throw new Error("Blocked XML DOCTYPE declaration.");
  });

  parser.on("opentag", (tag) => {
    const name = tag.name.toLowerCase();
    if (name === "item" || name === "entry") {
      inEntry = true;
      current = { title: "", url: "", snippet: "", authors: [] };
      field = "";
      return;
    }
    if (!inEntry || !current) return;
    field = name;
    if (name === "link" && typeof tag.attributes.href === "string") {
      const rel = String(tag.attributes.rel ?? "alternate").toLowerCase();
      if (!current.url || rel === "alternate") {
        current.url = String(tag.attributes.href).trim();
      }
    }
  });

  const appendText = (text: string) => {
    if (!inEntry || !current) return;
    if (field === "title") current.title += text;
    else if (field === "link" && !current.url.startsWith("http")) current.url += text;
    else if (field === "description" || field === "summary" || field === "content") {
      if (current.snippet.length < 1200) current.snippet += text;
    } else if (field === "pubdate" || field === "published" || field === "updated") {
      current.publishedAt = (current.publishedAt ?? "") + text;
    } else if (field === "id" || field === "guid") {
      current.id = (current.id ?? "") + text;
    } else if (field === "name" || field === "author") {
      const clean = text.trim();
      if (clean) current.authors.push(clean);
    }
  };

  parser.on("text", appendText);
  parser.on("cdata", appendText);

  parser.on("closetag", (tag) => {
    const name = tag.name.toLowerCase();
    if ((name === "item" || name === "entry") && current) {
      const title = stripTags(current.title).slice(0, 260);
      const url = current.url.trim();
      if (title && /^https?:\/\//i.test(url)) {
        items.push({
          ...(current.id ? { id: current.id.trim().slice(0, 120) } : {}),
          title,
          url,
          snippet: stripTags(current.snippet).slice(0, 600),
          source: sourceLabel,
          ...(current.publishedAt
            ? { publishedAt: current.publishedAt.trim().slice(0, 40) }
            : {}),
          ...(current.authors.length
            ? { extra: { authors: current.authors.slice(0, 6).join(", ") } }
            : {}),
        });
      }
      inEntry = false;
      current = null;
      field = "";
      return;
    }
    if (field === name) field = "";
  });

  parser.write(xml).close();
  return items.slice(0, 30);
}
