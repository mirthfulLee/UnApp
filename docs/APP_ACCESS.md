# Cross-App Access Architecture & Safety Guide

[README](../README.md) · [Docs Index](README.md) · [简体中文](APP_ACCESS.zh-CN.md)

UnApp breaks personal workflow silos across web apps, office IMs, macOS native apps, and desktop-only GUI apps through a **Four-Layer Cross-App Access Architecture** designed to stay local-first, MIT/Apache-2.0 license clean, and strictly human-confirmed on every high-impact action.

---

## 1. Four-Layer Cross-App Routing Principle

Whenever your Personal Agent (`PA`) needs to read from or act across external applications, it routes from the lightest, fastest, most structured channel downward:

| Layer | Channel | Best For | Default Mode |
| --- | --- | --- | --- |
| **L1 · Fast CLI, IM & Native API** | `Agent-Reach` (MIT), Service Market plugins, Feishu/Lark (`@larksuiteoapi/lark-mcp` + OpenAPI), Slack, Telegram, macOS native apps (`iMessage`, Notes, Reminders, Calendar, Mail) & Apple Shortcuts | High-speed read-only content retrieval, team chat search/threads, local notes/reminders/calendar/mail drafts, installed Shortcuts | Read & local draft automatic (`Tier 0/1`); outbound sends & risky Shortcuts strictly gated (`Tier 2`) |
| **L2 · Authenticated Browser Bridge** | Chrome/Edge MV3 companion extension (`extensions/unapp-browser-bridge`), managed persistent Chromium profile, or loopback CDP attach — compatible with `@playwright/mcp` (Apache-2.0) | Login-gated web apps (Xiaohongshu search & Creator drafts, Taobao/Tmall/JD post-coupon price & SKU comparison, add-to-cart / order preview) | Draft-first (`Tier 1`); publishing strictly gated (`Tier 2`); payment permanently blocked (`HardPaymentBlocker`) |
| **L3 · Hybrid AX + Offline OCR Computer Use** | Accessibility Tree fused with zero-cloud-upload local offline OCR (macOS Vision / Windows WinRT) + declarative `skills/apps/<id>/SKILL.md` | Desktop-only or self-drawn GUI apps without APIs (e.g., WeChat desktop) | Default OFF in Settings; auto-matches App Skills; pauses on `ActionConfirmCard` before terminal send/submit |
| **L4 · Unified Governance & Canvas Loop** | `TaskExecutionRegistry`, `OutboundConfirmationGate`, `ActionConfirmCard`, `ComputerUseViewport`, `human_handoff_required` | Co-editable drafts on the canvas, verified recipient/title review before sending/publishing, one-click human login/verification takeover | Immutable across every HTTP route, Service Market plugin, and MCP tool |

---

## 2. Authenticated Browser Bridge, Companion Extension & Open-Source Reuse

### 2.1 Three Connection Modes (`authenticated-browser-bridge`)
Configure your preferred mode anytime under **Service Market → Logged-In Browser Bridge**:

1. **Companion Extension (`extension`)**: Load the zero-dependency Chrome/Edge Manifest V3 extension from `extensions/unapp-browser-bridge/` (Developer Mode → Load unpacked). Pairs over loopback (`127.0.0.1`) using a per-session Bearer token and rejects untrusted web origins.
2. **Managed Persistent Profile (`persistent-profile`, default)**: Launches a real visible Chrome/Edge/Chromium window backed by a dedicated persistent `user-data-dir` inside UnApp's OS user data directory (strictly enforced *outside* any git repository). Click **Sign in to Xiaohongshu / Taobao / JD** once to scan QR and reuse your session across tasks with zero repeated logins.
3. **Loopback CDP Attach (`cdp-attach`)**: Connects to an existing local debugging port (strictly restricted to loopback `127.0.0.1` / `localhost`).

### 2.2 Reusing `Agent-Reach` (MIT) & `@playwright/mcp` (Apache-2.0)
- **`Agent-Reach` Fast Reader (`agent-reach-cli`)**: UnApp detects a locally installed MIT `agent-reach` CLI and exposes per-platform readiness checks (`agent_reach_doctor` / Service Market health check) across Xiaohongshu, Bilibili, YouTube, Reddit, X, Weibo, V2EX, GitHub, and RSS. When `agent-reach` is absent or a channel is unavailable, `AppContentRouter` falls back transparently to the Authenticated Browser Bridge.
- **`@playwright/mcp` Config Generation (`app_browser_mcp_config`)**: Generates ready-to-mount Apache-2.0 `@playwright/mcp` stdio configs (`--extension`, `--user-data-dir <managedDir>` without `--isolated`, or `--cdp-endpoint <loopback>`) so external MCP hosts can share the exact same authenticated session.

---

## 3. Office IM Connectors & macOS Native Ecosystem

### 3.1 Office IM Connectors (`bridge/im-connectors/`)
All credentials are stored encrypted in UnApp's AES-256-GCM Session Vault (`~/.config/unapp/vault.enc.json`, `0600`) and never echoed back to the browser:

- **Feishu / Lark (`feishu-lark-connector`)**: Supports both official `@larksuiteoapi/lark-mcp` configuration generation and a lightweight pure-TypeScript OpenAPI client (`feishu.cn` and international `larksuite.com`) for listing chats, reading history, keyword search, local drafts, and confirmation-gated messaging.
- **Slack (`slack-connector`)**: Lists channels/DMs, searches history, fetches Thread replies, drafts messages locally, and gates every outbound send/reply behind `ActionConfirmCard`.
- **Telegram (`telegram-connector`)**: Syncs recent Bot API updates into a local authorized chat index, searches by chat or keyword, and strictly refuses sending to unverified `chatId` targets.

### 3.2 macOS Native Apps & Apple Shortcuts (`bridge/native-apps/`)
Zero heavy native dependencies — runs cleanly on macOS and degrades gracefully to `platform_not_supported` on Windows/Linux without crashing:

- **Apple Messages (`apple-imessage`)**: Probes read-only access to `~/Library/Messages/chat.db` (returning step-by-step Full Disk Access guidance if not yet granted), searches recent messages safely, drafts replies locally, and sends via stdin-safe automation only after recipient confirmation.
- **Apple Notes, Reminders, Calendar & Mail (`apple-productivity`)**: Searches and creates local Notes and Reminders (with optional ISO due dates), queries upcoming Calendar events, searches Mail inbox, opens editable local Mail drafts, and gates actual Mail sending behind `ActionConfirmCard`.
- **Apple Shortcuts (`apple-shortcuts`)**: Discovers installed macOS Shortcuts via `shortcuts list` and gates `shortcuts run` behind confirmation whenever a shortcut is outbound or unverified.

---

## 4. Hybrid Offline OCR & Declarative App Skills (`skills/apps/<id>/SKILL.md`)

For desktop-only or self-drawn GUI apps where the OS Accessibility Tree is sparse, UnApp fuses Accessibility nodes with **100% local offline OCR** (macOS Vision framework / Windows WinRT `Windows.Media.Ocr` — zero external cloud OCR calls, immutable password-manager blacklist, automatic skip on password/CAPTCHA gates). See [Cross-Platform Computer Use](COMPUTER_USE.md) for deep details.

### Declarative App Skills Specification
Built-in skills live in `skills/apps/<skill-id>/SKILL.md`:
- `skills/apps/wechat-desktop/SKILL.md`
- `skills/apps/xiaohongshu-creator/SKILL.md`
- `skills/apps/shopping-checkout-guard/SKILL.md`

Users can add custom or override skills in `~/.config/unapp/skills/apps/<skill-id>/SKILL.md` (or via `UNAPP_APP_SKILLS_DIRS`). Each `SKILL.md` uses clean YAML frontmatter + concise Markdown instructions:

```markdown
---
id: my-custom-app
title: My Desktop App
preferred_strategy: hybrid-ax-ocr
match:
  apps: ["MyApp"]
  bundle_ids: ["com.example.myapp"]
  domains: ["app.example.com"]
shortcuts:
  search: "Cmd+K"
verification_invariants:
  - "Verify active chat or document header matches target before typing"
confirm_required_actions:
  - "Send"
  - "Publish"
blocked_actions:
  - "Pay Now"
  - "Transfer"
---

## Operating Guidance
1. Match target window via `computer_use_match_skill`.
2. Inspect via hybrid AX + offline OCR before clicking.
```

Both `computer_use_match_skill` (MCP tool) and `POST /api/app-access/skills/match` resolve matching skills automatically and inject their invariants during `computer_inspect_window`.

---

## 5. Three-Tier Security Boundaries & Hard Redlines

| Tier | Policy | Examples |
| --- | --- | --- |
| **Tier 0 (`auto`)** | Runs automatically | `agent_reach_doctor`, search/read/compare, IM history/threads, iMessage/Notes/Reminders/Calendar/Mail search, `shortcuts list`, `computer_use_match_skill` |
| **Tier 1 (`scoped`)** | Scoped local/non-terminal action | Local IM/Mail/Xiaohongshu drafts, opening a visible login window, local Note/Reminder creation, e-commerce Add-to-Cart / Order Confirmation Preview |
| **Tier 2 (`confirm`)** | **Mandatory `ActionConfirmCard`** with verified target + single-use bound token | Publishing a Xiaohongshu note, sending Feishu/Slack/Telegram/iMessage/Mail, running outbound/unverified Shortcuts, desktop GUI Send/Submit/Delete |
| **Hard Block (`deny`)** | **Permanently forbidden in code** (cannot be bypassed by prompts, config, or confirmation tokens) | `HardPaymentBlocker` (clicking Pay / passwordless pay / entering payment password / Alipay/WeChat/JD cashier execution), password managers/keychains/bank apps, sensitive secret paths (`.ssh`, `.aws`, `.env`, `vault.key`), CAPTCHA auto-bypass |

### Human Login & Verification Handoff (`human_handoff_required`)
Whenever a website presents a login wall, QR scan, slider verification, or CAPTCHA, UnApp stops immediately and returns `human_handoff_required`. The canvas and Service Market provide a friendly one-click **Open Login / Verification Window** button so you can complete sign-in or verification yourself in your real browser. UnApp never attempts to bypass CAPTCHAs or anti-bot challenges.

---

## 6. Built-In Unified MCP Server & Preview HTTP API

### Unified Built-In MCP Server (`unapp-app-access`)
Launch all 36 Cross-App Access tools (Browser Bridge & Agent-Reach + Office IM Connectors + macOS Native Apps & Shortcuts + Computer Use / Hybrid OCR / App Skills) over stdio for Codex, Antigravity, Claude Code, or any ACP/MCP host:

```sh
# Development / source checkout
node bridge/server.ts app-access

# Packaged desktop bundle
node desktop/app-bundle/mcp-server.mjs app-access
```

Focused single-domain entries are also available: `computer-use`, `browser-bridge`, `im-connectors`, `native-apps`. When `UNAPP_INTERNAL_BRIDGE_URL` and `UNAPP_INTERNAL_BRIDGE_TOKEN` are set, tool calls forward over authenticated loopback HTTP so execution steps and `ActionConfirmCard` proposals stream live to the canvas.

### Preview / Desktop Host HTTP Endpoints
All endpoints enforce same-origin/loopback host checks, `X-Personal-Agent: 1` (or internal loopback token), and access authentication when configured:
- `GET /api/app-access/status` (add `?doctor=1` to include `agent-reach doctor` channel readiness)
- `POST /api/app-access/browser/open-login` (desktop host only)
- `POST /api/app-access/browser/tool`
- `POST /api/app-access/im/tool`
- `POST /api/app-access/native/tool`
- `POST /api/app-access/skills/match`
- `POST /api/computer-use/inspect` (supports `ocrMode: "auto" | "always" | "never"`)
