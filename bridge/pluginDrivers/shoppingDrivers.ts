import type {
  ProductDetailResult,
  ProductSearchItem,
} from "../../src/servicePluginTypes.ts";
import { extractProductDetailFromHtml } from "./htmlExtract.ts";
import {
  PluginDriverError,
  isOfflinePluginsMode,
  safeFetchText,
} from "./httpSafe.ts";
import { searchWebRaw, type DriverContext } from "./searchDrivers.ts";

const reqStr = (args: Record<string, unknown>, key: string, max = 300): string => {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new PluginDriverError("invalid_input", `Missing required string "${key}".`, 400);
  }
  return v.trim().slice(0, max);
};

function parsePriceFromText(text: string): {
  price?: number;
  currency?: string;
  priceText?: string;
} {
  const m = text.match(/(?:¥|￥|RMB\s*|CNY\s*|\$|USD\s*|€|EUR\s*)(\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?)/i);
  if (!m) {
    const zh = text.match(/(\d{2,6}(?:\.\d{1,2})?)\s*元/);
    if (zh) {
      const price = Number(zh[1]);
      return { price, currency: "CNY", priceText: `¥${price}` };
    }
    return {};
  }
  const prefix = m[0].replace(m[1], "").trim().toUpperCase();
  const price = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(price)) return {};
  const currency =
    prefix.includes("¥") || prefix.includes("￥") || prefix.includes("RMB") || prefix.includes("CNY")
      ? "CNY"
      : prefix.includes("€") || prefix.includes("EUR")
        ? "EUR"
        : "USD";
  return { price, currency, priceText: `${currency === "CNY" ? "¥" : currency === "EUR" ? "€" : "$"}${price}` };
}

function extractHighlights(text: string): string[] {
  const tokens = text.match(
    /(?:\d+(?:\.\d+)?\s*(?:W|Wh|mAh|Hz|GB|TB|mm|英寸|寸|小时|克|g|kg)|ANC|降噪|蓝牙\s*5\.\d|USB[- ]?C|Type-C|无线|机械|防水|快充|OLED|MiniLED|4K|Pro|Max|Ultra)/gi,
  );
  if (!tokens) return [];
  return Array.from(new Set(tokens.map((t) => t.trim()))).slice(0, 6);
}

async function runProductSearch(
  query: string,
  scopedQuery: string,
  source: string,
  limit: number,
  ctx: DriverContext,
): Promise<{ query: string; items: ProductSearchItem[]; source: string }> {
  if (isOfflinePluginsMode(ctx.env)) {
    return {
      query,
      items: [
        {
          id: `${source}:0`,
          title: `${query} Pro (Offline Fixture)`,
          price: 299,
          priceText: "$299",
          currency: "USD",
          source,
          highlights: ["USB-C", "ANC"],
          url: `https://example.org/products/${encodeURIComponent(query)}`,
        },
      ],
      source,
    };
  }

  const rawItems = await searchWebRaw(scopedQuery, limit, ctx, source);
  const items: ProductSearchItem[] = rawItems.map((row, idx) => {
    const combined = `${row.title} ${row.snippet}`;
    const priceInfo = parsePriceFromText(combined);
    const highlights = extractHighlights(combined);
    let host = source;
    try {
      host = new URL(row.url).hostname.replace(/^www\./, "");
    } catch {
      /* keep source */
    }
    return {
      id: `${source}:${idx}`,
      title: row.title,
      ...(priceInfo.price !== undefined ? { price: priceInfo.price } : {}),
      ...(priceInfo.priceText ? { priceText: priceInfo.priceText } : {}),
      ...(priceInfo.currency ? { currency: priceInfo.currency } : {}),
      source: host,
      highlights: highlights.length ? highlights : row.snippet ? [row.snippet.slice(0, 80)] : [],
      url: row.url,
    };
  });
  return { query, items, source };
}

async function runProductDetail(
  url: string,
  source: string,
  ctx: DriverContext,
): Promise<ProductDetailResult> {
  if (isOfflinePluginsMode(ctx.env)) {
    return {
      url,
      title: `Offline Product Detail`,
      brand: "FixtureBrand",
      price: 299,
      priceText: "USD 299",
      currency: "USD",
      images: ["https://example.org/img/product.jpg"],
      description: "Deterministic offline product detail.",
      specs: { Weight: "250g", Battery: "30h" },
      pros: ["Lightweight"],
      cons: ["No carrying case"],
      source,
    };
  }
  const res = await safeFetchText(url, {
    signal: ctx.signal,
    env: ctx.env,
    headers: { Accept: "text/html,application/xhtml+xml" },
  });
  return extractProductDetailFromHtml(res.text, res.finalUrl, source);
}

export async function invokeShoppingCompare(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "search_products" || method === "search") {
    const query = reqStr(args, "query", 200);
    const limit =
      typeof args.limit === "number"
        ? Math.min(15, Math.max(1, Math.trunc(args.limit)))
        : 8;
    return await runProductSearch(
      query,
      `${query} price specs review`,
      "shopping-compare",
      limit,
      ctx,
    );
  }
  if (method === "product_detail" || method === "detail") {
    const url = reqStr(args, "url", 1024);
    return await runProductDetail(url, "shopping-compare", ctx);
  }
  throw new PluginDriverError(
    "invalid_input",
    `Unsupported method "${method}" on shopping-compare.`,
    400,
  );
}

export async function invokeCnShopping(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "search_products" || method === "search") {
    const query = reqStr(args, "query", 200);
    const limit =
      typeof args.limit === "number"
        ? Math.min(15, Math.max(1, Math.trunc(args.limit)))
        : 8;
    const res = await runProductSearch(
      query,
      `(site:smzdm.com OR site:jd.com OR site:taobao.com) ${query}`,
      "cn-shopping",
      limit,
      ctx,
    );
    return {
      ...res,
      directLinks: {
        jd: `https://search.jd.com/Search?keyword=${encodeURIComponent(query)}`,
        taobao: `https://s.taobao.com/search?q=${encodeURIComponent(query)}`,
        smzdm: `https://search.smzdm.com/?s=${encodeURIComponent(query)}`,
      },
    };
  }
  if (method === "product_detail" || method === "detail") {
    const url = reqStr(args, "url", 1024);
    return await runProductDetail(url, "cn-shopping", ctx);
  }
  throw new PluginDriverError(
    "invalid_input",
    `Unsupported method "${method}" on cn-shopping.`,
    400,
  );
}

export async function invokeAmazonShopping(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "search_products" || method === "search") {
    const query = reqStr(args, "query", 200);
    const limit =
      typeof args.limit === "number"
        ? Math.min(15, Math.max(1, Math.trunc(args.limit)))
        : 8;
    const res = await runProductSearch(
      query,
      `site:amazon.com ${query}`,
      "amazon-shopping",
      limit,
      ctx,
    );
    return {
      ...res,
      directLinks: {
        amazon: `https://www.amazon.com/s?k=${encodeURIComponent(query)}`,
      },
    };
  }
  if (method === "product_detail" || method === "detail") {
    const url = reqStr(args, "url", 1024);
    return await runProductDetail(url, "amazon-shopping", ctx);
  }
  throw new PluginDriverError(
    "invalid_input",
    `Unsupported method "${method}" on amazon-shopping.`,
    400,
  );
}
