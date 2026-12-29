// UnApp Browser Bridge — Manifest V3 Content Script
// DOM extractor + humanized form filler with built-in Hard Payment Blocker and Login/CAPTCHA Human Handoff detector.
// NEVER attempts to solve or bypass any CAPTCHA, slider, or login wall.

(() => {
  if (globalThis.__UNAPP_BROWSER_BRIDGE_LOADED__) return;
  globalThis.__UNAPP_BROWSER_BRIDGE_LOADED__ = true;

  const PAYMENT_CONTROL_RE =
    /立即支付|确认支付|提交付款|立即付款|确认付款|去付款|免密支付|小额免密|指纹支付|刷脸支付|输入支付密码|支付密码|付款密码|交易密码|支付宝(?:立即)?(?:付款|支付)|微信(?:立即)?支付|京东支付|pay\s*now|confirm\s+payment|submit\s+payment|one[- ]?click\s+pay|passwordless\s+pay|enter\s+payment\s+password/i;

  const PAYMENT_CASHIER_URL_RE =
    /^https?:\/\/(?:cashier[\w.-]*\.alipay\.com|excashier\.alipay\.com|mclient\.alipay\.com|pay\.weixin\.qq\.com|cashier\.jd\.com|pcashier\.jd\.com|pay\.jd\.com)/i;

  const HANDOFF_PATTERNS = [
    {
      reason: "slider_verify",
      signal: "dom_slider_verify",
      regex:
        /向右滑动(?:完成)?验证|拖动滑块|滑动拼图|完成拼图验证|请按住滑块|slide\s+to\s+verify|nc_1_n1z|geetest/i,
    },
    {
      reason: "captcha",
      signal: "dom_captcha",
      regex:
        /人机验证|安全验证|图形验证码|点击验证|\bcaptcha\b|\brecaptcha\b|\bhcaptcha\b|\bturnstile\b|verify\s+(?:that\s+)?you\s+are\s+(?:a\s+)?human/i,
    },
    {
      reason: "qr_login",
      signal: "dom_qr_login",
      regex:
        /扫码登录|扫描二维码登录|请使用小红书\s*app\s*扫码|手机淘宝扫码|京东\s*app\s*扫码|scan\s+qr\s+code\s+to\s+log\s*in/i,
    },
    {
      reason: "login_wall",
      signal: "dom_login_wall",
      regex:
        /登录后查看更多|请先登录|登录\s*\/\s*注册|sign\s+in\s+to\s+continue/i,
    },
  ];

  function inferPlatform(url) {
    const u = String(url || "").toLowerCase();
    if (u.includes("xiaohongshu.com")) return "xiaohongshu";
    if (u.includes("taobao.com") || u.includes("tmall.com")) return "taobao";
    if (u.includes("jd.com")) return "jd";
    if (u.includes("bilibili.com")) return "bilibili";
    if (u.includes("x.com") || u.includes("twitter.com")) return "x";
    if (u.includes("weibo.com")) return "weibo";
    if (u.includes("v2ex.com")) return "v2ex";
    if (u.includes("reddit.com")) return "reddit";
    if (u.includes("youtube.com")) return "youtube";
    if (u.includes("github.com")) return "github";
    return "web";
  }

  function detectHandoffInDocument() {
    const url = location.href;
    const platform = inferPlatform(url);
    const bodyText = (document.body?.innerText || "").slice(0, 6000);
    const title = document.title || "";
    const combined = `${title}\n${bodyText}`;

    if (
      /login\.(?:m\.)?(?:taobao|tmall)\.com|passport\.jd\.com|xiaohongshu\.com\/login|punish|baxia|captcha\.jd\.com/i.test(
        url,
      )
    ) {
      const isSlider = /punish|baxia|captcha/i.test(url);
      return {
        status: "human_handoff_required",
        reason: isSlider ? "slider_verify" : "login_wall",
        platform,
        loginOrVerifyUrl: url,
        message: `Manual ${isSlider ? "verification" : "login"} required on ${platform}. Automation stopped immediately.`,
        messageZh: `检测到 ${platform} 需要人工${isSlider ? "安全验证" : "登录"}，已立即中止自动化（绝不绕过验证码）。`,
        detectedSignals: [isSlider ? "url_antibot" : "url_login"],
      };
    }

    for (const rule of HANDOFF_PATTERNS) {
      if (rule.regex.test(combined)) {
        return {
          status: "human_handoff_required",
          reason: rule.reason,
          platform,
          loginOrVerifyUrl: url,
          message: `Detected ${rule.reason} on ${platform}. Automation stopped for human handoff.`,
          messageZh: `检测到 ${platform} 出现 ${rule.reason}，已立即交由用户人工处理。`,
          detectedSignals: [rule.signal],
        };
      }
    }
    return null;
  }

  function isElementPaymentForbidden(el, extraLabel = "") {
    if (PAYMENT_CASHIER_URL_RE.test(location.href)) return true;
    const text = [
      extraLabel,
      el?.innerText,
      el?.textContent,
      el?.getAttribute?.("aria-label"),
      el?.getAttribute?.("title"),
      el?.getAttribute?.("id"),
      el?.getAttribute?.("name"),
      el?.getAttribute?.("class"),
    ]
      .filter(Boolean)
      .join(" ");
    if (PAYMENT_CONTROL_RE.test(text)) return true;
    if (el?.tagName === "INPUT" && el.type === "password") return true;
    return false;
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  /**
   * Humanized React/Vue-compatible input filler that dispatches native value
   * setter + input/change/blur events without clobbering framework state.
   */
  async function fillInputHumanized(el, value) {
    if (!el) throw new Error("Target input element not found.");
    if (isElementPaymentForbidden(el)) {
      throw new Error(
        "Hard Payment Blocker: refusing to fill password or payment input.",
      );
    }
    el.focus();
    const str = String(value ?? "");
    if (el.isContentEditable) {
      el.textContent = str;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: str }));
    } else {
      const proto =
        el.tagName === "TEXTAREA"
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
      if (descriptor && typeof descriptor.set === "function") {
        descriptor.set.call(el, str);
      } else {
        el.value = str;
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await sleep(60 + Math.floor(Math.random() * 60));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  function extractPageSnapshot() {
    return {
      url: location.href,
      title: document.title || "",
      platform: inferPlatform(location.href),
      text: (document.body?.innerText || "").slice(0, 12000),
    };
  }

  function extractXiaohongshuSearch(limit = 8) {
    const cards = Array.from(
      document.querySelectorAll("section.note-item, a[href*='/explore/'], .note-item"),
    );
    const notes = [];
    const seen = new Set();
    for (const card of cards) {
      if (notes.length >= limit) break;
      const linkEl = card.matches("a[href]")
        ? card
        : card.querySelector("a[href*='/explore/'], a[href]");
      const href = linkEl?.href || "";
      if (!href || seen.has(href)) continue;
      seen.add(href);
      const title =
        card.querySelector(".title, .note-title, span")?.textContent?.trim() ||
        card.textContent?.trim()?.slice(0, 80) ||
        "小红书笔记";
      const author =
        card.querySelector(".author-wrapper .name, .author, .nickname")?.textContent?.trim() ||
        "未知作者";
      const img = card.querySelector("img")?.src || undefined;
      const likesText =
        card.querySelector(".like-wrapper .count, .count")?.textContent?.trim() || "0";
      const likes = Number(likesText.replace(/[^\d]/g, "")) || 0;
      notes.push({
        noteId: href.split("/").pop() || `xhs-${notes.length}`,
        title,
        author,
        summary: title,
        coverUrl: img,
        metrics: { likes, collects: 0, comments: 0 },
        hotComments: [],
        url: href,
      });
    }
    return { notes };
  }

  async function fillXiaohongshuDraft(payload) {
    const titleInput = document.querySelector(
      "input[placeholder*='标题'], input.d-text, input[maxlength='20'], input[maxlength='100']",
    );
    const bodyInput = document.querySelector(
      "[contenteditable='true'], textarea[placeholder*='正文'], .ql-editor, #post-textarea",
    );
    if (titleInput && payload.title) {
      await fillInputHumanized(titleInput, payload.title);
    }
    if (bodyInput && payload.body) {
      const tagsSuffix =
        Array.isArray(payload.tags) && payload.tags.length > 0
          ? `\n\n${payload.tags.map((t) => `#${t}`).join(" ")}`
          : "";
      await fillInputHumanized(bodyInput, `${payload.body}${tagsSuffix}`);
    }
    // Look strictly for "存草稿 / 暂存离开" button — NEVER click "发布" here!
    const draftBtn = Array.from(document.querySelectorAll("button")).find((btn) =>
      /暂存离开|存草稿|保存草稿/.test(btn.textContent || ""),
    );
    if (draftBtn && payload.saveAsDraft !== false) {
      draftBtn.click();
    }
    return {
      draftSaved: true,
      titleFilled: Boolean(titleInput),
      bodyFilled: Boolean(bodyInput),
      url: location.href,
    };
  }

  function extractEcommerceProduct() {
    const platform = inferPlatform(location.href);
    const title =
      document.querySelector("h1, .sku-name, [class*='MainTitle'], [class*='ItemTitle']")?.textContent?.trim() ||
      document.title;
    const priceText =
      document.querySelector(".p-price .price, [class*='Price--priceText'], [class*='priceText']")?.textContent?.trim() ||
      "";
    const priceMatch = /(\d+(?:\.\d{1,2})?)/.exec(priceText.replace(/,/g, ""));
    const price = priceMatch ? Number(priceMatch[1]) : 0;
    const skus = Array.from(
      document.querySelectorAll("[class*='valueItem'], #choose-attrs .item, [data-sku]"),
    )
      .slice(0, 20)
      .map((el, idx) => ({
        skuId: el.getAttribute("data-sku") || el.getAttribute("data-vid") || `sku-${idx}`,
        label: el.textContent?.trim() || `规格 ${idx + 1}`,
        attributes: {},
        inStock: !/disabled|out-of-stock|无货/.test(el.className || ""),
      }));
    return {
      platform,
      itemId: location.pathname,
      url: location.href,
      title,
      price,
      priceText: price ? `¥${price}` : priceText,
      skus,
      reviewSummary: { highlights: [], warnings: [], sampleReviews: [] },
    };
  }

  async function handleCommand(command) {
    const handoff = detectHandoffInDocument();
    if (handoff) {
      return { ok: false, handoff, pageSnapshot: extractPageSnapshot() };
    }

    switch (command.type) {
      case "extract_page":
        return {
          ok: true,
          data: {
            url: location.href,
            title: document.title,
            content: (document.body?.innerText || "").slice(0, 12000),
          },
          pageSnapshot: extractPageSnapshot(),
        };

      case "xhs_search_notes":
        return {
          ok: true,
          data: extractXiaohongshuSearch(Number(command.payload?.limit) || 8),
          pageSnapshot: extractPageSnapshot(),
        };

      case "xhs_fill_draft":
        return {
          ok: true,
          data: await fillXiaohongshuDraft(command.payload || {}),
          pageSnapshot: extractPageSnapshot(),
        };

      case "xhs_click_publish": {
        if (command.payload?.confirmedByUser !== true) {
          return {
            ok: false,
            error: "Refused unconfirmed publish command in content script.",
          };
        }
        const pubBtn = Array.from(document.querySelectorAll("button")).find((btn) =>
          /^发布$|^发布笔记$/.test((btn.textContent || "").trim()),
        );
        if (!pubBtn) {
          return {
            ok: false,
            error: "Publish button not found on Creator Center page.",
          };
        }
        pubBtn.click();
        return {
          ok: true,
          data: { published: true, noteUrl: location.href },
          pageSnapshot: extractPageSnapshot(),
        };
      }

      case "ecommerce_extract_product":
        return {
          ok: true,
          data: extractEcommerceProduct(),
          pageSnapshot: extractPageSnapshot(),
        };

      case "ecommerce_add_to_cart": {
        const cartBtn = Array.from(document.querySelectorAll("button, a")).find((el) =>
          /加入购物车|Add to Cart/i.test(el.textContent || ""),
        );
        if (cartBtn && isElementPaymentForbidden(cartBtn)) {
          return {
            ok: false,
            error: "Hard Payment Blocker: blocked unsafe button.",
          };
        }
        if (cartBtn) cartBtn.click();
        return {
          ok: true,
          data: {
            url: location.href,
            itemTitle: document.title,
            cartClicked: Boolean(cartBtn),
          },
          pageSnapshot: extractPageSnapshot(),
        };
      }

      case "ecommerce_checkout_preview": {
        if (PAYMENT_CASHIER_URL_RE.test(location.href)) {
          return {
            ok: false,
            error:
              "Hard Payment Blocker: stopped at cashier page; manual payment required.",
          };
        }
        // Read-only summary of Order Confirmation page — NEVER clicks Pay!
        return {
          ok: true,
          data: {
            url: location.href,
            itemTitle: document.title,
            payableAmountText:
              document.querySelector("[class*='realPay'], #sumPayPriceId")?.textContent?.trim() ||
              undefined,
            shippingAddressMasked:
              document.querySelector("[class*='address'], .consignee-item.item-selected")?.textContent?.trim()?.slice(0, 80) ||
              undefined,
          },
          pageSnapshot: extractPageSnapshot(),
        };
      }

      case "click_element": {
        const sel = command.payload?.selector;
        const el = sel ? document.querySelector(sel) : null;
        if (!el) return { ok: false, error: `Element not found: ${sel}` };
        if (isElementPaymentForbidden(el, String(command.payload?.label || ""))) {
          return {
            ok: false,
            error:
              "Hard Payment Blocker: clicking payment controls is permanently forbidden.",
          };
        }
        el.click();
        return { ok: true, data: { clicked: sel }, pageSnapshot: extractPageSnapshot() };
      }

      case "fill_form": {
        const sel = command.payload?.selector;
        const el = sel ? document.querySelector(sel) : null;
        if (!el) return { ok: false, error: `Element not found: ${sel}` };
        await fillInputHumanized(el, command.payload?.text ?? "");
        return { ok: true, data: { filled: sel }, pageSnapshot: extractPageSnapshot() };
      }

      default:
        return {
          ok: false,
          error: `Unsupported extension command: ${command.type}`,
        };
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.source !== "unapp-bridge-bg" || !msg.command) return false;
    handleCommand(msg.command)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    return true;
  });
})();
