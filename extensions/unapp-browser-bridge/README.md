# UnApp Browser Bridge (Chrome / Edge Manifest V3 Companion Extension)

Lightweight, zero-dependency Chrome & Microsoft Edge Manifest V3 companion extension for UnApp's **Authenticated Browser Bridge** (Mode A).

## Features
- **Zero third-party bundle bloat**: plain MV3 JavaScript with no build step or external dependencies.
- **Strict loopback security**: connects only to `http://127.0.0.1:<port>` with a cryptographically random `Authorization: Bearer <token>` pairing token.
- **Zero QR re-login**: reuses the authenticated sessions already logged in inside your daily Chrome / Edge browser (Xiaohongshu, Taobao/Tmall, JD, Bilibili, X, Weibo, etc.).
- **Built-in safety guardrails**:
  - **Hard Payment Blocker**: permanently refuses clicking any Pay / Passwordless Pay / Payment Password control or interacting with cashier payment pages.
  - **Human Handoff on Login / CAPTCHA**: never attempts to solve or bypass CAPTCHAs, sliders, or login walls; immediately hands control back to the user.
  - **Publish Confirmation Guard**: refuses unconfirmed Xiaohongshu publish actions.
- **Compatible with Apache-2.0 `@playwright/mcp --extension`**: works alongside UnApp's generated `@playwright/mcp` configuration.

## Load Unpacked (Chrome / Edge)
1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this `extensions/unapp-browser-bridge/` directory.
4. Click the **UnApp Browser Bridge** toolbar icon, paste the local `http://127.0.0.1:<port>` URL and random `Bearer` pairing token shown by UnApp, and click **Save & Connect**.
