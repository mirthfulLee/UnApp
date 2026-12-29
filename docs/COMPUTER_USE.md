# Cross-Platform Computer Use (macOS & Windows)

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](COMPUTER_USE.zh-CN.md)

UnApp provides a **Codex-inspired, Accessibility-first Computer Use engine** (`bridge/computerUse/`) that lets your Personal Agent (`PA`) safely inspect and automate native desktop applications across **macOS** and **Windows** — unified across Codex, Claude Code, Antigravity, ACP agents, and OpenAI-Compatible backends.

---

## 1. Execution Hierarchy (Fastest & Safest First)

UnApp always prefers deterministic structured paths before touching GUI automation:

1. **Programmatic / CLI / Local Files / Service Plugins** — fastest, cheapest, zero GUI side effects.
2. **Accessibility-Tree Background Control (`AXPress` / `AXValue` on macOS, `System.Windows.Automation` on Windows)** — structured element references (`[index] role "label"`), zero physical mouse hijacking, with ~250ms post-action read-back verification (`verified`, `unverified_noop`, `unverified_mismatch`, `unverified_synthetic`).
3. **Window-Scoped Screenshot & Coordinate Fallback** — captures **only** the target window (never full multi-monitor desktops when window ID or bounds exist) into an ephemeral in-memory LRU ring buffer (`Cache-Control: no-store`, never saved to SQLite or git).

---

## 2. Cross-Platform Drivers

| Platform | Driver | Mechanism | Stdin & Popup Safety |
| --- | --- | --- | --- |
| **macOS (`darwin`)** | `bridge/computerUse/macosDriver.ts` | Passive TCC preflight (`AXIsProcessTrusted()` without prompt options, `CGPreflightScreenCaptureAccess()`), JXA `System Events` / `CoreGraphics` AX tree walking (`<= 80` elements, `2500ms` timeout), `/usr/sbin/screencapture -x -o -l <windowId>` into a `0600` temp file deleted immediately after reading. | Action payloads and text values are passed strictly via **stdin JSON** (never shell argv). Opening Settings never pops an OS permission dialog until you explicitly click **Open System Settings**. |
| **Windows (`win32`)** | `bridge/computerUse/windowsDriver.ts` | `powershell.exe -NoProfile -NonInteractive -Command -` executing embedded C# `.NET` `System.Windows.Automation` (`AutomationElement`, `TreeWalker`, `InvokePattern`, `ValuePattern`, `TogglePattern`, `ScrollPattern`) and `User32`/`System.Drawing` window capture. | All commands and text inputs stream via **UTF-8 stdin JSON** with read-back verification. Bundled automatically in `desktop/app-bundle/` for both macOS `.dmg` and Windows `Setup.exe`. |
| **Deterministic Mock** | `bridge/computerUse/mockDriver.ts` | Activated via `UNAPP_COMPUTER_USE_MOCK=1` for CI, unit tests, and Playwright E2E with stateful `Notes`, `WeChat`, `Safari`, CAPTCHA test window, and SVG window frames. | Zero OS popups and zero physical input during automated tests. |

---

## 3. 3-Tier Safety Policy & Immutable Guardrails

Configure Computer Use anytime in **Settings → Computer Use** (**default OFF**):

- **Hard `deny` (Immutable Redlines)**:
  - Master switch `computerUse.enabled === false` denies every Computer Use call (including `list_windows`, `inspect_window`, and `capture_window`).
  - **Immutable Credential & Security Blacklist**: Password managers (`1Password`, `Bitwarden`, `KeePassXC`, `LastPass`, `Dashlane`), `Keychain Access` / `Apple Passwords`, OS security brokers (`SecurityAgent`, `CredentialUIBroker`, UAC), `System Settings > Passwords`, and terminal `sudo`/password prompts are permanently blocked even in `"all_standard"` mode and cannot be added to the allowlist.
  - **App Scope Allowlist**: Defaults to `allowlist` mode (`Safari`, `Google Chrome`, `Notes`, `Reminders`, `Calendar`, editable via chips in Settings). Unlisted apps are denied until explicitly allowed.
- **Automatic Human Takeover on CAPTCHA / Login / 2FA (Never Bypassed)**:
  - Whenever `inspectWindow` or pre-action checks detect a CAPTCHA / "verify you are human" / Turnstile / password / 2FA gate, UnApp automatically pauses the session into **`takeover`** state (releasing any held concurrency slot immediately) so you can complete verification manually.
- **Tier 0 (`auto`)**: `list_windows`, `inspect_window`, and `capture_window` on permitted apps.
- **Tier 1 (`scoped`)**: Safe non-terminal navigation, scrolling, or filling a draft text field without submitting when `"Confirm before send, submit, payment, or delete (Recommended)"` is active.
- **Tier 2 (`confirm` — Mandatory `ActionConfirmCard`)**:
  - Any click/invoke on irreversible terminal verbs (`Send`, `Submit`, `Pay`, `Buy`, `Checkout`, `Delete`, `Remove`, `Publish`, `Post`, `Confirm`, and Chinese equivalents `发送`, `提交`, `付款`, `支付`, `购买`, `下单`, `删除`, `发布`), pressing `Return`/`Enter` or `Cmd/Ctrl+Enter`, coordinate fallbacks, or **every** mutating action when `"Confirm before every click or input"` is selected.
  - Displays the latest window preview thumbnail and highlighted target control right inside `ActionConfirmCard` before execution.

---

## 4. Human Takeover, Global Emergency Stop & OpenUI `ComputerUseViewport`

- **Live Computer Use Console & Target Element Highlight Overlay (`src/LiveExecutionStage.tsx`)**: Even before any final OpenUI Lang or Markdown tokens stream, UnApp automatically mounts the responsive **Live Computer Use Console** as soon as a `computer_use_live` snapshot arrives — displaying the live window preview frame, an animated percentage-normalized **Target Element Highlight Bounding Box** (`computeHighlightOverlayBox`) with floating action tag (`Click: ...`, `Type: ...`), a chronological verified AX action log (`Verified ✓`), inline **Take over / Resume / Stop** controls, and inline Tier 2 `ActionConfirmCard` approval right inside the execution stage.
- **OpenUI Layer 4 `ComputerUseViewport`**: Renders the target app header, live status pill (`Active`, `Taken over`, `Needs confirmation`, `Human step needed`, `Completed`, `Stopped`), window preview thumbnail, last verified action badge (`Verified ✓`), and inline **Take over**, **Resume**, and **Stop** buttons.
- **1-Click Human Takeover & Smart Resume**: Clicking **Take over** pauses PA's session (immediately freeing the backend concurrency slot so other tasks never stall) and focuses the target window for you. Clicking **Resume** automatically re-inspects the window's fresh Accessibility tree and captures an updated frame so PA sees your edits immediately.
- **Live Banner & Global Emergency Stop (`Cmd+Shift+.` / `Ctrl+Shift+.`)**: While any Computer Use session is active, a compact banner appears above the composer with 1-click **Take over / Resume** and **Stop**. Pressing `Cmd+Shift+.` (macOS) or `Ctrl+Shift+.` (Windows/Linux) immediately aborts all active Computer Use operations across every task.
- **All-Backend Live MCP Bridge**: Built into UnApp's stdio MCP server (`node bridge/server.ts computer-use` / `mcp-server.mjs computer-use`) exposing `computer_list_windows`, `computer_inspect_window` (with `ocrMode: "auto" | "always" | "never"`), `computer_capture_window`, `computer_use_match_skill`, and policy-gated `computer_act`. When launched under an active UnApp bridge (`UNAPP_INTERNAL_BRIDGE_URL` + per-process loopback `UNAPP_INTERNAL_BRIDGE_TOKEN` + `UNAPP_ACTIVE_TASK_ID`), MCP calls forward live into the in-process `ComputerUseController` & `TaskExecutionRegistry` so screenshots, target bounding boxes, and Tier 2 proposals stream in real time onto the browser canvas (falling back to a local driver when invoked standalone).
- **Share Snapshot Privacy**: Exporting a standalone `.html` snapshot strips every `/api/computer-use/screenshots/*` URL and `cu_sess_*` / `cu_frame_*` identifier across both `ComputerUseViewport` and persisted `executionTrace` summaries, replacing captures with a clean text receipt (`Completed via Computer Use · Window capture omitted for privacy`).

---

## 5. Hybrid AX + Offline Local Window OCR (`ocrEngine.ts` & `hybridFusion.ts`)

Many modern Qt, Electron, or custom-rendered desktop apps (such as WeChat Desktop 4.x) expose sparse native Accessibility trees. UnApp upgrades window inspection with a **zero-external-dependency offline OCR engine** fused directly into the Accessibility snapshot:

- **macOS Native `Vision.framework` OCR**: On-demand compiled and cached Swift helper (stored strictly in the user's temporary cache directory, never committed into git) invoking `VNRecognizeTextRequest` (`.accurate`, `usesLanguageCorrection = true`, `recognitionLanguages = ["zh-Hans", "en-US"]`). Converts Vision's bottom-left normalized `boundingBox` rects into exact top-left origin pixel coordinates matching PNG dimensions and Retina scaling.
- **Windows Native `Windows.Media.Ocr` OCR**: Embedded PowerShell WinRT helper (`Windows.Media.Ocr.OcrEngine`, `BitmapDecoder`) reading JSON via UTF-8 stdin and returning the exact same `{ text, confidence, bounds }[]` JSON schema.
- **Hybrid Fusion (`ocrMode: "auto" | "always" | "never"`, default `"auto"`)**:
  - Automatically triggers local OCR on background window captures when meaningful content AX elements are sparse (filtering out generic OS window chrome) or when `ocrMode: "always"` is requested.
  - Deduplicates OCR blocks that heavily overlap already-labeled AX controls while preserving text inside large custom-drawn containers.
  - Exposes surviving OCR blocks as addressable virtual controls (`source: "ocr"`, `role: "ocr_text"`, `text`, `confidence`, screen-absolute `bounds`, and window-local `relativeBounds`), enabling semantic clicks and exact bounding-box highlights inside `ComputerUseViewport`.
- **Inherited Security Guardrails**: OCR strictly enforces the immutable credential & security blacklist (Keychain Access, 1Password, Bitwarden, System Settings > Passwords, `sudo` prompts) before capture or recognition, skips OCR on detected password gates, and automatically triggers human `takeover` if OCR discovers a CAPTCHA or login gate inside a self-drawn window.

---

## 6. Declarative App Skills (`skills/apps/*/SKILL.md` & `appSkills.ts`)

UnApp avoids hardcoded per-app `if/else` logic in the Computer Use engine by loading generic declarative Markdown skill manuals from `skills/apps/<skill-id>/SKILL.md` (and optional user custom directories via `UNAPP_USER_SKILLS_DIR` or `~/.unapp/skills/apps`):

- **YAML Frontmatter Contract**: `id`, `title`, `match` (`appNames`, `bundleIds`, `processNames`, `domains`), `preferredStrategy` (`hybrid-ax-ocr` | `browser-bridge` | `native-api`), `shortcuts`, `verificationInvariants`, `confirmRequiredActions`, and `blockedActions`.
- **Built-in Skills**:
  - `skills/apps/wechat-desktop/SKILL.md`: Hybrid AX + OCR chat/unread reading and safe outbound messaging flow (`Cmd/Ctrl+F` search -> mandatory top-right chat header OCR recipient verification -> draft read-back -> `ActionConfirmCard` with preview screenshot before sending).
  - `skills/apps/xiaohongshu-creator/SKILL.md`: Stateful browser-bridge preference, draft-first prefill (`存草稿`), and mandatory confirmation before publishing.
  - `skills/apps/shopping-checkout-guard/SKILL.md`: SKU & price verification, strict stop at cart / order confirmation preview, and hard ban on payment submission controls.
- **Automatic Agent Context**: `computer_inspect_window` automatically attaches the matched skill summary (`matchedSkill`) when a window matches a skill, and `computer_use_match_skill` lets any backend query full navigation guides, shortcuts, and safety invariants on demand.
