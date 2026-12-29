import { randomUUID } from "node:crypto";
import type { BrowserBridgeManager } from "./browserBridgeManager.ts";
import {
  assertNotPaymentAction,
  detectHumanHandoff,
  inferPlatformFromUrl,
} from "./safetyGuards.ts";
import type {
  EcommerceCartOrCheckoutInput,
  EcommerceCartOrCheckoutResult,
  EcommerceCompareResult,
  EcommercePlatform,
  EcommerceProductDetail,
  EcommerceReviewSummary,
  EcommerceSkuOption,
  HumanHandoffRequired,
} from "./types.ts";

const PAYMENT_BLOCKED_NOTICE_EN =
  "Stopped strictly before payment. UnApp's Hard Payment Blocker permanently forbids clicking Pay, passwordless payment, or entering payment passwords. Please verify the order and complete payment yourself in the browser.";

const PAYMENT_BLOCKED_NOTICE_ZH =
  "已严格止步于收银台前。UnApp 代码层支付红线永久禁止点击「立即支付 / 免密支付 / 输入支付密码」，请由您本人在浏览器中核对收货信息与实付金额并亲自完成付款。";

const REVIEW_WARNING_RE =
  /差评|避坑|排雷|退货|质量差|异味|翻车|不值|货不对板|发错|破损|划痕|掉漆|虚假|售后差/;

function resolveEcommercePlatform(
  url: string,
  explicit?: EcommercePlatform,
): EcommercePlatform {
  if (explicit === "taobao" || explicit === "jd") return explicit;
  const inferred = inferPlatformFromUrl(url);
  if (inferred === "taobao" || inferred === "jd") return inferred;
  throw new Error(
    `Unsupported e-commerce URL "${url}". Supported authenticated platforms: Taobao/Tmall and JD.`,
  );
}

function parseNumericPrice(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return raw;
  }
  if (typeof raw === "string") {
    const cleaned = raw.replace(/[¥￥,元\s]/g, "");
    const num = Number(cleaned);
    if (Number.isFinite(num) && num >= 0) return num;
  }
  return undefined;
}

function formatCny(amount: number): string {
  return `¥${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}

function normalizeSkus(raw: unknown): EcommerceSkuOption[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry, idx): EcommerceSkuOption | null => {
      if (!entry || typeof entry !== "object") return null;
      const rec = entry as Record<string, unknown>;
      const price = parseNumericPrice(rec.price ?? rec.priceText);
      const attrs: Record<string, string> = {};
      if (rec.attributes && typeof rec.attributes === "object") {
        for (const [k, v] of Object.entries(
          rec.attributes as Record<string, unknown>,
        )) {
          if (typeof v === "string" && v.trim()) attrs[k] = v.trim();
        }
      }
      const label =
        String(rec.label ?? rec.name ?? Object.values(attrs).join(" / ")).trim() ||
        `规格 ${idx + 1}`;
      return {
        skuId: String(rec.skuId ?? rec.id ?? `sku-${idx}`),
        label,
        attributes: attrs,
        ...(price !== undefined ? { price, priceText: formatCny(price) } : {}),
        inStock: rec.inStock !== false,
      };
    })
    .filter((s): s is EcommerceSkuOption => s !== null);
}

function normalizeReviews(raw: unknown): EcommerceReviewSummary {
  const rec =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const sampleRaw = Array.isArray(rec.sampleReviews)
    ? rec.sampleReviews
    : Array.isArray(rec.reviews)
      ? rec.reviews
      : [];
  const sampleReviews = sampleRaw
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const r = item as Record<string, unknown>;
      const content = String(r.content ?? r.text ?? "").trim();
      if (!content) return null;
      const rating = Number(r.rating);
      return {
        ...(typeof r.author === "string" ? { author: r.author } : {}),
        ...(Number.isFinite(rating) ? { rating } : {}),
        content,
        isWarning:
          typeof r.isWarning === "boolean"
            ? r.isWarning
            : REVIEW_WARNING_RE.test(content),
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);

  const highlights = Array.isArray(rec.highlights)
    ? rec.highlights.filter((s): s is string => typeof s === "string")
    : [];
  const warnings = Array.isArray(rec.warnings)
    ? rec.warnings.filter((s): s is string => typeof s === "string")
    : sampleReviews
        .filter((r) => r.isWarning)
        .map((r) => r.content.slice(0, 120))
        .slice(0, 5);

  const totalCount = Number(rec.totalCount);
  return {
    ...(typeof rec.positiveRate === "string"
      ? { positiveRate: rec.positiveRate }
      : {}),
    ...(Number.isFinite(totalCount) ? { totalCount } : {}),
    highlights,
    warnings,
    sampleReviews,
  };
}

function normalizeProductDetail(
  platform: EcommercePlatform,
  url: string,
  data: Record<string, unknown>,
  fallbackTitle?: string,
): EcommerceProductDetail {
  const price = parseNumericPrice(data.price ?? data.priceText) ?? 0;
  const couponPrice = parseNumericPrice(data.couponPrice ?? data.couponPriceText);
  const originalPrice = parseNumericPrice(
    data.originalPrice ?? data.originalPriceText,
  );
  const effectivePrice =
    couponPrice !== undefined && couponPrice > 0 ? couponPrice : price;

  return {
    platform,
    itemId: String(data.itemId ?? data.id ?? url),
    url: String(data.url ?? url),
    title: String(data.title ?? fallbackTitle ?? "未知商品").trim(),
    ...(typeof data.shopName === "string" && data.shopName.trim()
      ? { shopName: data.shopName.trim() }
      : {}),
    price,
    ...(couponPrice !== undefined
      ? { couponPrice, couponPriceText: formatCny(couponPrice) }
      : {}),
    ...(originalPrice !== undefined ? { originalPrice } : {}),
    currency: "CNY",
    priceText: formatCny(price),
    effectivePrice,
    skus: normalizeSkus(data.skus),
    reviewSummary: normalizeReviews(data.reviewSummary ?? data.reviews),
  };
}

export class EcommerceWorkflow {
  private readonly browserBridge: BrowserBridgeManager;

  constructor(opts: { browserBridge: BrowserBridgeManager }) {
    this.browserBridge = opts.browserBridge;
  }

  /**
   * Extracts authenticated Taobao/Tmall or JD product details (real title,
   * base price, post-coupon price, SKU list, and real review summary).
   */
  async inspectProduct(opts: {
    url: string;
    platform?: EcommercePlatform;
    signal?: AbortSignal;
  }): Promise<EcommerceProductDetail | HumanHandoffRequired> {
    const url = opts.url.trim();
    const platform = resolveEcommercePlatform(url, opts.platform);

    const resp = await this.browserBridge.execute(
      {
        id: randomUUID(),
        type: "ecommerce_extract_product",
        platform,
        url,
        payload: { url, platform },
        createdAt: new Date().toISOString(),
      },
      opts.signal,
    );

    if (resp.handoff) return resp.handoff;
    if (resp.pageSnapshot) {
      const handoff = detectHumanHandoff(resp.pageSnapshot, platform);
      if (handoff) return handoff;
    }
    if (!resp.ok) {
      throw new Error(
        resp.error || `Failed to inspect ${platform} product at ${url}.`,
      );
    }

    const rawData =
      resp.data ?? resp.pageSnapshot?.structuredData ?? {};
    return normalizeProductDetail(
      platform,
      url,
      rawData,
      resp.pageSnapshot?.title,
    );
  }

  /**
   * Compares one or more Taobao/JD product URLs and ranks them by real
   * effective price (post-coupon price when available).
   */
  async compareProducts(opts: {
    items: Array<{ url: string; platform?: EcommercePlatform }>;
    signal?: AbortSignal;
  }): Promise<EcommerceCompareResult> {
    if (!opts.items.length) {
      throw new Error("At least one Taobao or JD product URL is required.");
    }
    const products: EcommerceProductDetail[] = [];
    const handoffs: HumanHandoffRequired[] = [];

    for (const item of opts.items.slice(0, 10)) {
      const result = await this.inspectProduct({
        url: item.url,
        platform: item.platform,
        signal: opts.signal,
      });
      if ("status" in result) {
        handoffs.push(result);
      } else {
        products.push(result);
      }
    }

    if (products.length === 0 && handoffs.length > 0) {
      return handoffs[0];
    }

    products.sort((a, b) => a.effectivePrice - b.effectivePrice);
    const best = products[0];

    return {
      status: "ok",
      products,
      ...(best
        ? {
            bestDeal: {
              platform: best.platform,
              title: best.title,
              effectivePrice: best.effectivePrice,
              priceText: best.couponPriceText ?? best.priceText,
              url: best.url,
            },
          }
        : {}),
      ...(handoffs.length > 0 ? { handoffs } : {}),
    };
  }

  /**
   * Adds a selected SKU to cart OR advances strictly to the "确认订单页"
   * (Order Confirmation Preview) and returns masked shipping & payable summary.
   *
   * HARD PAYMENT REDLINE:
   * Any attempt to pass payment actions, payment selectors, cashier URLs, or
   * payment control labels throws `HardPaymentBlockerError` immediately.
   */
  async addToCartOrCheckoutPreview(
    input: EcommerceCartOrCheckoutInput,
    signal?: AbortSignal,
  ): Promise<EcommerceCartOrCheckoutResult> {
    // Unbypassable payment redline check BEFORE any browser command is constructed
    assertNotPaymentAction({
      action: input.actionHint ?? input.stage,
      stage: input.stage,
      label: input.targetLabel,
      selector: input.targetSelector,
      url: input.url,
      payload: input as unknown as Record<string, unknown>,
      isMutating: true,
    });

    const platform = resolveEcommercePlatform(input.url, input.platform);
    const quantity = Math.max(1, Math.min(99, Math.floor(input.quantity ?? 1)));
    const commandType =
      input.stage === "checkout_preview"
        ? "ecommerce_checkout_preview"
        : "ecommerce_add_to_cart";

    const resp = await this.browserBridge.execute(
      {
        id: randomUUID(),
        type: commandType,
        platform,
        url: input.url,
        payload: {
          platform,
          url: input.url,
          itemId: input.itemId,
          skuId: input.skuId,
          skuLabel: input.skuLabel,
          quantity,
          stage: input.stage,
          stopBeforePayment: true,
          forbidPaymentClick: true,
        },
        createdAt: new Date().toISOString(),
      },
      signal,
    );

    if (resp.handoff) return resp.handoff;
    if (resp.pageSnapshot) {
      const handoff = detectHumanHandoff(resp.pageSnapshot, platform);
      if (handoff) return handoff;
    }
    if (!resp.ok) {
      throw new Error(
        resp.error || `Failed to execute ${input.stage} on ${platform}.`,
      );
    }

    const data = resp.data ?? {};
    return {
      status:
        input.stage === "checkout_preview"
          ? "checkout_preview_ready"
          : "cart_added",
      platform,
      url: String(data.url ?? resp.pageSnapshot?.url ?? input.url),
      itemTitle: String(data.itemTitle ?? data.title ?? "已选商品"),
      ...(typeof data.selectedSku === "string" || input.skuLabel
        ? { selectedSku: String(data.selectedSku ?? input.skuLabel) }
        : {}),
      quantity,
      ...(typeof data.shippingAddressMasked === "string"
        ? { shippingAddressMasked: data.shippingAddressMasked }
        : {}),
      ...(typeof data.subtotalText === "string"
        ? { subtotalText: data.subtotalText }
        : {}),
      ...(typeof data.discountText === "string"
        ? { discountText: data.discountText }
        : {}),
      ...(typeof data.payableAmountText === "string"
        ? { payableAmountText: data.payableAmountText }
        : {}),
      paymentStoppedAtCheckout: true,
      paymentBlockedNotice: PAYMENT_BLOCKED_NOTICE_EN,
      paymentBlockedNoticeZh: PAYMENT_BLOCKED_NOTICE_ZH,
    };
  }

  /**
   * Low-level guarded click/fill helper for e-commerce pages. Always enforces
   * the Hard Payment Blocker so no caller can click Pay or enter payment PINs.
   */
  async executeGuardedPageAction(
    opts: {
      platform: EcommercePlatform;
      url: string;
      action: "click_element" | "fill_form";
      targetSelector?: string;
      targetLabel?: string;
      text?: string;
    },
    signal?: AbortSignal,
  ) {
    assertNotPaymentAction({
      action: opts.action,
      url: opts.url,
      selector: opts.targetSelector,
      label: opts.targetLabel,
      text: opts.text,
      isMutating: true,
    });

    const resp = await this.browserBridge.execute(
      {
        id: randomUUID(),
        type: opts.action,
        platform: opts.platform,
        url: opts.url,
        payload: {
          selector: opts.targetSelector,
          label: opts.targetLabel,
          text: opts.text,
        },
        createdAt: new Date().toISOString(),
      },
      signal,
    );

    if (resp.handoff) return resp.handoff;
    if (resp.pageSnapshot) {
      const handoff = detectHumanHandoff(resp.pageSnapshot, opts.platform);
      if (handoff) return handoff;
    }
    return resp;
  }
}
