---
id: shopping-checkout-guard
title: E-Commerce Price Comparison & Checkout Guard
match:
  appNames:
    - Taobao
    - Tmall
    - JD
    - Jingdong
    - Pinduoduo
    - Amazon
    - 淘宝
    - 天猫
    - 京东
    - 拼多多
  bundleIds: []
  processNames: []
  domains:
    - taobao.com
    - tmall.com
    - jd.com
    - pinduoduo.com
    - yangkeduo.com
    - amazon.com
    - amazon.cn
    - amazon.co.jp
preferredStrategy: browser-bridge
shortcuts:
  focusSearch: Click search bar or press /
  openCart: Navigate to cart / 购物车
verificationInvariants:
  - Before adding any item to cart, verify product title, exact SKU selection (color, size, capacity, edition), quantity, final price, and seller/store name via DOM or OCR read-back.
  - Strictly stop at the cart or order confirmation preview page (购物车 / 确认订单页) so the human can inspect address, shipping fee, coupons, and final total.
  - Never click payment submission buttons, enter payment passwords, or touch biometric/bank payment controls.
confirmRequiredActions:
  - add_to_cart
  - update_cart_quantity
  - remove_cart_item
  - proceed_to_order_confirmation_preview
blockedActions:
  - submit_order
  - click_pay_now
  - enter_payment_password
  - authorize_alipay_wechat_or_card_payment
  - change_default_payment_method
---

# E-Commerce Comparison & Add-to-Cart Safety Guard

This skill governs all shopping research, SKU verification, and cart preparation workflows across major retail platforms.

## 1. Price Comparison & SKU Verification

1. Prefer `browser-bridge` or structured shopping plugins for reading product listings, prices, promotions, and reviews.
2. When selecting a specific product variant, explicitly verify every required SKU dimension (model, color, size, storage/capacity, bundle option, quantity) and read back the updated SKU price before taking any cart action.
3. Surface a concise side-by-side comparison (price, shipping, seller rating, delivery estimate, active coupons) before recommending a cart addition.

## 2. Hard Stop Before Checkout & Payment

1. Adding an item to the cart or navigating to the order confirmation preview page requires clear user intent and `ActionConfirmCard` confirmation when modifying cart state.
2. **Hard Redline**: Stop strictly at the cart or order confirmation preview page (`确认订单` / `Review your order`).
3. **Never** click `提交订单` / `Place your order` / `立即支付` / `Pay now`, and **never** interact with payment password dialogs, Alipay/WeChat Pay prompts, or saved card authorization dialogs. Hand control to the user (`takeover`) to complete checkout manually.
