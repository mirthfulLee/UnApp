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
    const slug = encodeURIComponent(query);
    const items: ProductSearchItem[] = [
      {
        id: `${source}:0`,
        title: `${query} Air 轻享版`,
        brand: "SoundCraft",
        price: 699,
        priceText: "¥699",
        currency: "CNY",
        rating: 4.6,
        source,
        highlights: ["轻量 195g", "蓝牙 5.3", "35小时续航", "USB-C"],
        url: `https://example.org/products/${slug}/air`,
      },
      {
        id: `${source}:1`,
        title: `${query} Pro 旗舰降噪版`,
        brand: "AcoustiX",
        price: 1299,
        priceText: "¥1299",
        currency: "CNY",
        rating: 4.9,
        source,
        highlights: ["深度 ANC 降噪", "40小时续航", "双设备连接", "快充"],
        url: `https://example.org/products/${slug}/pro`,
      },
      {
        id: `${source}:2`,
        title: `${query} Ultra 专业监听版`,
        brand: "StudioLab",
        price: 1899,
        priceText: "¥1899",
        currency: "CNY",
        rating: 4.8,
        source,
        highlights: ["Hi-Res 无损", "50小时续航", "空间音频", "金属头梁"],
        url: `https://example.org/products/${slug}/ultra`,
      },
      {
        id: `${source}:3`,
        title: `${query} Lite 入门款`,
        brand: "DailyGear",
        price: 399,
        priceText: "¥399",
        currency: "CNY",
        rating: 4.4,
        source,
        highlights: ["性价比高", "28小时续航", "USB-C"],
        url: `https://example.org/products/${slug}/lite`,
      },
    ];
    return {
      query,
      items: items.slice(0, limit),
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
      ...(row.imageUrl ? { image: row.imageUrl } : {}),
    };
  });
  return { query, items, source };
}

async function runProductDetail(
  url: string,
  source: string,
  ctx: DriverContext,
  titleHint?: string,
): Promise<ProductDetailResult> {
  if (isOfflinePluginsMode(ctx.env)) {
    const lower = url.toLowerCase();
    const isUltra = lower.includes("/ultra");
    const isAir = lower.includes("/air");
    const isLite = lower.includes("/lite");
    const tier = isUltra
      ? {
          title: titleHint || "Ultra 专业监听版",
          brand: "StudioLab",
          price: 1899,
          priceText: "¥1899",
          currency: "CNY",
          rating: 4.8,
          reviewCount: 1640,
          description: "旗舰级声学架构，支持高解析无损音频与全金属转轴，适合对音质与细节有高要求的用户。",
          specs: {
            重量: "268g",
            续航时间: "50 小时",
            降噪深度: "-48dB 自适应降噪",
            无线连接: "蓝牙 5.4 / LDAC / 有线 USB-C",
            充电速度: "充电 10 分钟听歌 5 小时",
            保修服务: "2 年官方质保",
          },
          pros: ["解析力与声场表现突出", "50 小时超长续航", "金属头梁质感扎实"],
          cons: ["机身略重，长时间佩戴压迫感稍明显", "定价偏高"],
        }
      : isAir
        ? {
            title: titleHint || "Air 轻享版",
            brand: "SoundCraft",
            price: 699,
            priceText: "¥699",
            currency: "CNY",
            rating: 4.6,
            reviewCount: 3210,
            description: "主打超轻无感佩戴与均衡通透音质，适合日常通勤、办公会议与长时间学习使用。",
            specs: {
              重量: "195g",
              续航时间: "35 小时",
              降噪深度: "-38dB 通勤降噪",
              无线连接: "蓝牙 5.3 / AAC / USB-C",
              充电速度: "充电 15 分钟听歌 4 小时",
              保修服务: "1 年官方质保",
            },
            pros: ["195g 极轻机身，佩戴舒适不夹头", "性价比均衡", "通透模式自然"],
            cons: ["不支持无损音频编码", "未附赠硬质收纳盒"],
          }
        : isLite
          ? {
              title: titleHint || "Lite 入门款",
              brand: "DailyGear",
              price: 399,
              priceText: "¥399",
              currency: "CNY",
              rating: 4.4,
              reviewCount: 5120,
              description: "高性价比入门之选，满足基础日常影音、网课与通话需求。",
              specs: {
                重量: "210g",
                续航时间: "28 小时",
                降噪深度: "基础环境降噪",
                无线连接: "蓝牙 5.3 / USB-C",
                充电速度: "2 小时充满",
                保修服务: "1 年质保",
              },
              pros: ["价格亲民易入手", "续航稳定够用"],
              cons: ["低频下潜一般", "降噪效果有限"],
            }
          : {
              title: titleHint || "Pro 旗舰降噪版",
              brand: "AcoustiX",
              price: 1299,
              priceText: "¥1299",
              currency: "CNY",
              rating: 4.9,
              reviewCount: 4820,
              description: "综合实力均衡的主力旗舰，兼顾深度主动降噪、双设备无缝切换与舒适耳罩。",
              specs: {
                重量: "242g",
                续航时间: "40 小时",
                降噪深度: "-45dB 混合主动降噪",
                无线连接: "蓝牙 5.3 / 多点连接 / USB-C",
                充电速度: "充电 10 分钟听歌 4 小时",
                保修服务: "2 年官方质保",
              },
              pros: ["主动降噪与通话清晰度表现出色", "支持手机电脑双设备秒切", "佩戴包裹感舒适"],
              cons: ["折叠后体积略大于入耳式", "高音亮泽度略逊 Ultra 版"],
            };
    return {
      url,
      title: tier.title,
      brand: tier.brand,
      price: tier.price,
      priceText: tier.priceText,
      currency: tier.currency,
      availability: "现货",
      rating: tier.rating,
      reviewCount: tier.reviewCount,
      images: [],
      description: tier.description,
      specs: tier.specs,
      pros: tier.pros,
      cons: tier.cons,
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
    const title = typeof args.title === "string" ? args.title.trim().slice(0, 180) : undefined;
    return await runProductDetail(url, "shopping-compare", ctx, title);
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
    const title = typeof args.title === "string" ? args.title.trim().slice(0, 180) : undefined;
    return await runProductDetail(url, "cn-shopping", ctx, title);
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
    const title = typeof args.title === "string" ? args.title.trim().slice(0, 180) : undefined;
    return await runProductDetail(url, "amazon-shopping", ctx, title);
  }
  throw new PluginDriverError(
    "invalid_input",
    `Unsupported method "${method}" on amazon-shopping.`,
    400,
  );
}
