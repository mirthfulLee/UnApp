<div align="center">

# UnApp

**Intent-first Personal Agent workspace — reuse familiar app ergonomics, break app silos, stream interactive UIs.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933.svg)](https://nodejs.org/)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-Strict-3178C6.svg)](tsconfig.json)
[![Protocols: AG-UI, ACP & MCP](https://img.shields.io/badge/Protocols-AG--UI%20%7C%20ACP%20%7C%20MCP-6E56CF.svg)](docs/ARCHITECTURE.md)
[![Docs: English | 简体中文](https://img.shields.io/badge/Docs-English%20%7C%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-0A7EA4.svg)](README.zh-CN.md)

[**简体中文**](README.zh-CN.md) · [**Docs Index**](docs/README.md) · [**Architecture**](docs/ARCHITECTURE.md) · [**MCP Connectors**](docs/MCP_CONNECTORS.md) · [**Deployment**](docs/DEPLOYMENT.md) · [**Security**](SECURITY.md)

</div>

---

**UnApp** is an open-source, MIT-licensed, local-first **Personal Agent (`PA`)** workspace with a human-friendly adaptive canvas powered by **OpenUI Lang 1.0** (`thesysdev/openui`, MIT) and the **Minimum Sufficient UI** principle:

- **`UnApp`** — the unified host runtime and local-first personal workspace.
- **`PA`** — each **Personal Agent** in the outer rail with its own isolated tasks, memory, and preferences.
- **Adaptive Interactive Canvas** — every task chooses the lightest representation that serves your intent: **direct, airy Markdown** when prose or code suffices, or compact **streaming OpenUI Lang** interactive components (across **Narrative**, **Visual Decision**, **Editable/Stateful**, and **Action & Approval** layers) when structured comparison, maps, charts, checklists, reactive calculators, or multi-step human-approved actions genuinely help.

Instead of trapping personal workflows across rigid SaaS silos — or drowning simple questions inside bloated dashboard wrappers — UnApp starts from a calm intent prompt (or a dropped `.pdf`/`.docx`/`.xlsx`/`.pptx`/`.md`/`.csv` file or pasted screenshot), streams token-compact OpenUI Lang directly from your chosen agent with incremental multi-turn `mergeStatements` updates, keeps important canvases alive with no-op-gated **Auto-updates & Condition Watchers**, binds read-only data through managed MCP connectors, and lets you pin, preview history, compare in split view, export smart portable deliverables (`.html`, `.md`, `.pdf`, `.xlsx`, `.csv`, `.pptx`), or safely delete with 5-second Undo in local SQLite.

---

## Supported Agents & Protocols

Use your existing local agent subscriptions or standard streaming endpoints — switch anytime in **Settings → AI Assistants** (see [Streaming & Backend Guide](docs/STREAMING.md) for setup details):

<p>
  <a href="https://docs.anthropic.com/en/docs/claude-code/overview"><kbd><img src="https://www.google.com/s2/favicons?domain=anthropic.com&sz=64" alt="Claude Code logo" width="16" valign="middle" /> Claude Code</kbd></a> &nbsp;
  <a href="https://github.com/openai/codex"><kbd><img src="https://www.google.com/s2/favicons?domain=openai.com&sz=64" alt="Codex logo" width="16" valign="middle" /> Codex</kbd></a> &nbsp;
  <a href="https://antigravity.google/docs/getting-started?tab=cli"><kbd><img src="https://www.google.com/s2/favicons?domain=antigravity.google&sz=64" alt="Antigravity logo" width="16" valign="middle" /> Antigravity</kbd></a> &nbsp;
  <a href="https://cursor.com/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=cursor.com&sz=64" alt="Cursor logo" width="16" valign="middle" /> Cursor</kbd></a> &nbsp;
  <a href="https://x.ai/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=x.ai&sz=64" alt="Grok Build logo" width="16" valign="middle" /> Grok Build</kbd></a> &nbsp;
  <a href="https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli"><kbd><img src="https://www.google.com/s2/favicons?domain=github.com&sz=64" alt="GitHub Copilot logo" width="16" valign="middle" /> GitHub Copilot</kbd></a> &nbsp;
  <a href="https://github.com/google-gemini/gemini-cli"><kbd><img src="https://www.google.com/s2/favicons?domain=gemini.google.com&sz=64" alt="Gemini CLI logo" width="16" valign="middle" /> Gemini CLI</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/docs/muse-code"><kbd><img src="https://www.google.com/s2/favicons?domain=meta.ai&sz=64" alt="Muse Code logo" width="16" valign="middle" /> Muse Code</kbd></a> &nbsp;
  <a href="https://opencode.ai/docs/cli/"><kbd><img src="https://www.google.com/s2/favicons?domain=opencode.ai&sz=64" alt="OpenCode logo" width="16" valign="middle" /> OpenCode</kbd></a> &nbsp;
  <a href="https://mimo.xiaomi.com/coder"><kbd><img src="https://www.google.com/s2/favicons?domain=mimo.xiaomi.com&sz=64" alt="MiMo Code logo" width="16" valign="middle" /> MiMo Code</kbd></a> &nbsp;
  <a href="https://agent.minimax.io/download"><kbd><img src="https://www.google.com/s2/favicons?domain=minimax.io&sz=64" alt="MiniMax Code logo" width="16" valign="middle" /> MiniMax Code</kbd></a> &nbsp;
  <a href="https://ampcode.com/manual#install"><kbd><img src="https://www.google.com/s2/favicons?domain=ampcode.com&sz=64" alt="Amp logo" width="16" valign="middle" /> Amp</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><img src="https://www.google.com/s2/favicons?domain=qwenlm.github.io&sz=64" alt="Qwen Code logo" width="16" valign="middle" /> Qwen Code</kbd></a> &nbsp;
  <a href="https://www.codebuddy.ai/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=codebuddy.ai&sz=64" alt="CodeBuddy logo" width="16" valign="middle" /> CodeBuddy</kbd></a> &nbsp;
  <a href="https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html"><kbd><img src="https://www.google.com/s2/favicons?domain=moonshot.cn&sz=64" alt="Kimi Code logo" width="16" valign="middle" /> Kimi Code</kbd></a> &nbsp;
  <kbd>+ any ACP / AG-UI / OpenAI-Compatible</kbd>
</p>

---

## Why UnApp?

| Dimension | Traditional Chatbot | Standalone SaaS Apps | **UnApp** |
| --- | --- | --- | --- |
| **Interaction Paradigm** | Linear text stream; hard to filter, sort, compare, or triage | Rich widgets, but locked to fixed screens and vendor workflows | **Interaction-first**: intent compiles directly into live, malleable workspaces |
| **UI Generation** | Re-generates fragile markup from scratch; high latency & token waste | Hand-coded; cannot adapt to ad-hoc fields or views | **OpenUI Lang 1.0 + Minimum Sufficient UI**: direct Markdown when text suffices; token-compact streaming OpenUI components + `mergeStatements` diffs when UI helps |
| **Data & View Boundary** | Prompt mixes raw data with prose; edits overwrite context | Data trapped inside vendor silos | **Data-View Separation**: pure `ViewSpec` + controlled `Dataset` / `DataBinding` + instant revoke-to-clear |
| **Local-First & Security** | Cloud-hosted chat history; opaque tool permissions | Cloud accounts & telemetry by default | **Zero-telemetry MIT Core**: local SQLite, AES-256-GCM vault, two-phase write confirmation, `?extensions=none` |

For the full system design, Core vs. Extensions boundary, and Four-Level Resolution Ladder (`L0 → L3`), see **[Architecture Overview](docs/ARCHITECTURE.md)**.

---

## 60-Second Quick Start

**Requirements**: **Node.js 24+** (uses built-in `node:sqlite` and native TypeScript execution — zero native compilation).

```sh
npm ci
npm run build
npm run preview
```

Open **[http://127.0.0.1:4217/](http://127.0.0.1:4217/)** in your browser.

### Installable Desktop App (macOS & Windows) & Mobile Companion
- **One-Command Cross-Platform Desktop Export (Zero Node.js Needed for End Users)**: Package UnApp as a standalone installable desktop app (`ai.unapp.desktop`) with Electron's embedded Node runtime (built-in `node:sqlite`), Attach-or-Spawn port coordination, and Menu Bar / System Tray background keep-alive:
  - **macOS (`.app` / `.dmg` / `.zip`)**: `npm run desktop:mac` → outputs to `desktop/release/`
  - **Windows (`Setup.exe` NSIS installer & `Portable.exe`)**: `npm run desktop:win` → outputs to `desktop/release/`
  - **Cloud CI Builds**: Trigger `.github/workflows/desktop-release.yml` manually (`workflow_dispatch`) or push a `v*` release tag to build macOS and Windows installers automatically.
- **Mobile Companion Custom Links & 3-Layer Connection Matching**: Keep UnApp running as your desktop host on Mac or Windows, open **Settings → Mobile Companion** to enable the on-demand mobile port (off by default; zero restart), optionally configure a custom external domain (e.g., `https://unapp.example.com`) and remote connection key, and connect from your phone by entering any custom link (domain, Tailscale address, or `<host-ip>:<port>`) or scanning the offline SVG QR code. Verify the **4-character Host ID** before authenticating via **4-digit bidirectional desktop confirmation**, **one-time 6-digit pairing code / QR ticket**, or **one-time challenge-response remote connection key** — with multi-desktop profile switching and instant per-device revocation. See [Desktop App & Mobile Companion Guide](docs/DEPLOYMENT.md#2-desktop-host-mobile-companion-pairing-sync) for full details.

### Zero-Config Out of the Box
- **Clean Verb-First Shell, Categorized PA Role Presets & Single-List Top-Pinning Sidebar**: Switch isolated personal agents (`PA`) from the left cartoon-avatar rail — spin up ready-made assistants across 4 categories (**Development**, **Office**, **Travel & Life**, **Research & Content**, 9 representative roles + Custom Blank) seeded at creation with `Harness^2` (`Soul + L1 + L2`) personalization baselines that continuously self-evolve through everyday usage, paired with 8 built-in cartoon avatars, custom image upload, and right-click **Edit PA**, **Pause / Resume PA**, and confirmed **Delete PA** (see [PA Role Presets & `Harness^2` Seeds](docs/PA_PRESETS_HARNESS.md)) — open the **Service Market** (7 categories, 36 built-in plugins covering search, travel, authenticated browser bridge, office IMs, macOS native apps, and custom services) from the rail or Settings, and manage your tasks in a **single unified sidebar list** (`+ New`, instant **Pin / Unpin** floating pinned items to the top with a subtle pin icon, unified `⋯` & right-click menus, and mandatory delete confirmation with 5-second Undo) — all with zero top header clutter.
- **OpenUI Lang 1.0 Adaptive Canvas & Minimum Sufficient UI**: Powered by MIT `@openuidev/lang-core` + `@openuidev/react-lang` (`publishObservability={false}`, `OPENUI_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`), every task matches the UI weight to your intent:
  - **Layer 1 (Narrative)**: Clean direct Markdown (`SafeMarkdown`, `Callout`, `CodeBlock`) with zero artificial dashboard cards when a direct explanation is best.
  - **Layer 2 (Visual Decision)**: Token-compact streaming `ScenarioPicks`, `ComparisonArena` (`Spec` pills, mood-tinted `Rating` bars, dimension sort pills, secondary Detail & Compare views), `MetricBento`, pure-SVG `Chart` (`bar | line | area | donut`), `DataTable`, `Timeline`, and Leaflet `SpatialMap` with 4-way label collision avoidance and native trackpad/mobile pinch-to-zoom. Real photos are vetted through `/api/media/image` and collapse cleanly to `0px` when absent or broken.
  - **Layer 3 (Editable / Stateful)**: Persistent checkable `Checklist`, `DraftEditor`, reactive `$var` `Slider`/`Switch`/`Form` calculators, and **explicit dual-mode multi-turn canvas evolution** — localized follow-up edits declare `# mode: patch` (default) to keep untouched blocks continuously mounted and stream statement-level updates in place (`mergeLiveOpenUIStream` / `mergeStatements`) beneath a compact top progress banner, while thorough screen redesigns declare `# mode: redraw` to immediately clear the old canvas and stream a clean-slate screen from scratch with zero stale blocks or orphaned `$var` state (with full pre-redraw turn history preserved in the timeline scrubber and optional auto-snapshots when enabled in **Settings → General**).
  - **Layer 4 (Action Execution, Human Approval, Computer Use & Portable Deliverables)**: Collapsible multi-step `TaskProgress` milestones (`Pause` / `Resume` / `Cancel`), inline `ActionConfirmCard` approvals with editable fields and window previews, live `ComputerUseViewport` cards, and downloadable `DeliverableCard` / `DeliverableGroup` artifacts (`.xlsx`, `.pptx`, `.pdf`, `.md`, `.csv` with linked-folder save & desktop reveal) backed by a **3-Tier Execution Policy** (`Tier 0` read/research, optional `Tier 1` scoped drafts/background AX actions, and mandatory `Tier 2` confirmation for modifying existing files, external mutations, or terminal GUI actions like Send/Submit/Pay/Delete), plus Accessibility-first macOS & Windows [Computer Use](docs/COMPUTER_USE.md) (default OFF, immutable password-manager blacklist, auto-takeover on CAPTCHA/2FA, and `Cmd/Ctrl+Shift+.` global emergency stop).
- **Living Canvas Auto-Updates & Condition Watchers**: Turn any canvas into a self-updating workspace simply by asking in natural language (*"Update my morning weather & AI briefing every day at 08:30"* or *"Check every 6 hours and alert me if the price drops below 1200"*) or via the **Auto-update…** menu (human-readable chips, zero cron syntax). Ordinary tasks carry `0px` scheduling chrome; living canvases show a compact cadence pill, enforce strict read-only unattended safety, skip unchanged runs via a two-tier No-Op Delta Gate so history stays spotless, refresh the OpenUI canvas in place with new timeline checkpoints, and surface an unread sidebar digest + optional native notification when something truly changes.
- **Multi-Format Office/PDF Ingestion & Smart Content-Aware Deliverables**: Drop or attach real `.pdf`, `.docx`, `.xlsx`, `.pptx`, `.csv`, `.tsv`, Markdown, code, or image files directly into the composer for zero-dependency structured parsing (sheet counts, numeric stats, slide outlines, and scanned-PDF hints) that feeds straight into an interactive OpenUI canvas. Ordinary Q&A surfaces stay free of permanent export toolbars; clicking **Share** opens a content-aware export chooser that always offers `.html`, `.md`, and `.pdf`, and dynamically reveals `.xlsx`/`.csv` for tabular/comparison canvases and `.pptx` for multi-section canvases.
- **Strict Per-Task Run Isolation & Concurrent Same-Backend Execution**: Two-tier concurrency runs independent tasks on the same agent backend in parallel (`0` busy errors) while strictly scoping progress banners, queued prompts, and busy controls to the currently viewed task. Launching `+ New` or switching to another idle task while one runs in the background keeps a clean Send (`↑`) button, tracks each active task with a sidebar spinner, and commits background completions silently without stealing focus.
- **Non-Blocking PA Questions & Warm Companion Notes**: When clarifying preferences would meaningfully shape a task, the PA surfaces 1–3 concise choices in a quiet pill above the input bar plus subtle sidebar/rail dots — **never auto-popping a modal over your canvas**. For open-ended explorations, the PA leaves a single warm companion note above the composer with zero sidebar dots.
- **Clean Empty Start, Instant Bilingual Switch & Server-Authoritative SQLite Sync (Schema v3)**: Fresh profiles start on a calm Welcome Screen in English (live switch to Simplified Chinese anytime under **Settings → General** without reloading or losing drafts). Partitioned local SQLite (`paId`-isolated, Schema v3) hydrates server-authoritatively across browser contexts and deduplicates identical saves automatically, with `ErrorBoundary` and `vite:preloadError` resilience built in.
- **Per-Window Assistant · Model · Thinking Effort · Local Folder Bar, Default-On Context Usage Ring & Live Usage Quotas**: Manage enabled AI assistants in **Settings → AI Assistants**, inspect live subscription quota windows and `Today / 7d / 30d` usage in **Settings → Usage**, and independently pick the AI assistant, model (`/api/agents/models`), thinking effort, and linked read-only folder right in each task's composer bar — paired with a default-on circular **Session Context Usage Ring** in the right toolbar cluster showing live token usage (with hover/click breakdown and 1-click **Reset context** that preserves the current canvas, toggleable in **Settings → General**). Selections persist per task across reloads.
- **Unified Live Execution Stage, On-Demand Full Request Disclosure & Smart Hover Previews**: Active runs display a top-aligned task title above a unified execution stage card where sequential steps transition cleanly from spinner to checkmark, long or multi-line prompts offer on-demand **View full request** expansion, and running/queued composer rows show floating hover previews only when text is truncated or multi-line (zero duplicate popovers for short single-line prompts).
- **Always-On Session History Preview, Opt-In Snapshots & Fork, Split View & Standalone `.html` Share**: Scrub any turn from the desktop right-edge timeline rail (or open **Session history** from `⋯` or `Cmd/Ctrl + K`) to preview previous turns out of the box. Power-user controls — **Enable snapshots** and **Enable fork** — default to OFF in **Settings → General**, alongside side-by-side **Split View** and sanitized single-file `.html` sharing (`Generated with UnApp`).
- **Explore Examples & Drop Files**: Click **Explore examples** on the blank home screen (or press `Cmd/Ctrl + K`) to walk through interactive examples, or drag any `.md`/`.csv` file into the composer to inspect it immediately in memory.

---

## Core Capabilities

### 1. Eight Classic App Archetypes (`Archetype + Delta`)
Instead of emitting monolithic page trees, UnApp compiles versioned deltas (`-81.5%` average payload) onto **8 vendor-neutral v1 archetypes**:
- **`progress`** & **`budget`** — Trackers, progress bars, monthly caps, charts, and formula metrics.
- **`inbox`** — Filter tabs, list/table views, master-detail triage pane, and one-click actions.
- **`board`** — Status-grouped Kanban columns with instant table toggle and one-click transitions.
- **`explore`** — Multi-dimensional filters, price/score sorting, shortlist toggles, and side-by-side comparison.
- **`schedule`** — Day/week timeline grouping, automatic overlap conflict detection, and detail drawer.
- **`doc`** — Zero-XSS declarative Markdown reader (zero `dangerouslySetInnerHTML`), outline TOC, protected local annotations, and two-phase `local-files` export.
- **`chart`** — Zero-dependency pure inline SVG bar/trend charts, target lines, grouped KPIs, and interactive table switch.

### 2. Native Multi-Level Drill-Down, Progressive Streaming & Responsive Adaptation
- **Zero-Token Intra-Canvas Multi-Page Router**: Interactive canvases and built-in views support instant full-stage multi-page navigation with per-task Back / Forward history (`⌘[`/`⌘]`, `Alt+←`/`Alt+→`) without re-prompting the LLM — curated cards → dedicated detail view → interactive Leaflet map & route planning, guide reader, side-by-side comparison matrix, and read-only IMAP mail reader.
- **Streaming Op Patch (`DirtyStateTracker`) & Prefix-Stable Prompt Optimization**: Sections stream in frame-by-frame onto stable `nodeId` containers without remounting the React tree or overwriting active edits, while prefix-stable prompt caching cuts repeat system-prompt token overhead dramatically (`-91.6%` in measured multi-turn benchmarks).
- **Multi-View Navigation, Split View & Controlled Overlays**: Declarative `navStack` with breadcrumbs and `ViewState`/scroll restoration, Radix-backed `modal` / `drawer` / `confirm` overlays, side-by-side **Split View** (with draggable divider and `<=720px` mobile tab switcher), cross-app jumps with return banners, and abort-on-close on-demand dynamic analysis slots.
- **Three-Tier Responsive Adaptation**: One device-independent `ViewSpec` adapts cleanly across **Desktop (`>=1024px`)**, **Tablet (`640–1023px`)**, and **Mobile (`<640px`)** with zero horizontal overflow, zero-remount dynamic resize, and per-viewport `uiChoices` defaults.

### 3. Multimodal Input & Bounded Active Surface Context
- **Memory-Only Multimodal & Office/PDF Ingestion**: Paste up to 4 images (`<=2 MB` each), drop rich documents (`.pdf`, `.docx`, `.xlsx`, `.pptx`, `<=15 MB` parsed on the local bridge into structured tables, page/slide digests, and numeric summaries with XXE & zip-bomb caps), or attach text/data files (`.md`, `.txt`, `.csv`, `.tsv`, `.json`, code files). Raw binary bytes and base64 never touch `localStorage`, `sessionStorage`, or SQLite.
- **Active Surface Context**: Follow-up turns automatically attach a strictly bounded, desensitized summary of the active archetype, view/overlay, selection, filters, `uiChoices`, and up to 4 recent turns across all supported backends without polluting `semanticCache` or leaking raw rows or credentials.

### 4. Service Market, Local Folder Sandboxes & Managed MCP Connectors
- **Built-In Service Market (7 Categories · 36 Global & Regional Plugins) & Cross-App Access**: Lazy-loaded Service Market covering Search, Shopping, Maps & Travel, News & Knowledge, Email (pure TLS read-only IMAP), **Authenticated Browser Bridge** (zero-dependency Chrome/Edge MV3 companion extension, managed persistent login profile, MIT `Agent-Reach` fast reader & Apache-2.0 `@playwright/mcp` reuse, Xiaohongshu drafts & Taobao/JD comparison with immutable `HardPaymentBlocker`), **Office IM Connectors** (Feishu/Lark `lark-mcp` + OpenAPI, Slack, Telegram), **macOS Native Apps & Shortcuts** (iMessage, Notes, Reminders, Calendar, Mail, Shortcuts), and **Hybrid AX + Offline OCR Computer Use** with declarative `skills/apps/*/SKILL.md` skills — see [Cross-App Access Guide](docs/APP_ACCESS.md).
- **Authorized Read-Only Local Folders & Independent Coding Agent Sub-Sessions**: Whitelist local folders via Settings to inspect workspaces read-only, or let the PA dispatch persistent **Coding Agent sub-sessions** (`in-place` or isolated `git-worktree`) via built-in MCP (`coding_session_start / send / inspect / list / control`) with live diff/test review blocks (`CodingSessionCard`, `CodeDiffViewer`, `TestRunSummary`), multi-turn same-session follow-ups, and Tier 3 `ActionConfirmCard` gates for high-impact Git actions — see [Independent Coding Agent Sessions](docs/CODING_SESSIONS.md).
- **`local-files` & `github` Managed MCP Connectors**: Enforces `realpath` containment, blocks system/sensitive paths (`.env*`, `*.key`, `*.pem`, `.ssh`, `.git`, symlinks), supports offline Mock + live REST (`GITHUB_TOKEN` server-only), and gates writes (`append_note`, `create_draft`, `comment_issue`) behind two-phase host confirmation (`write_preview` → `confirm`) with immediate revoke-to-clear.
- **Google Workspace & Custom HTTPS MCP**: Supports Google OAuth + PKCE (`/api/google`), offline mock (`/api/mock-google`), and deployment-side read-only Streamable HTTP overrides (`~/.config/unapp/services.json`, `0600`).

### 5. Local-First Operations, Snapshots, Sharing & Self-Evolution
- **Always-On Session History Preview & Opt-In Snapshots / Multi-Granularity Fork**: Automatically rolls up to 12 lightweight per-turn checkpoints per task so historical session preview always works out of the box (from the right-edge timeline rail or **Session history** modal). Enable **Snapshots** and **Fork** anytime under **Settings → General** to unlock permanent user-named and PA auto-snapshots, `Cmd/Ctrl + K` global snapshot search, and isolated branching with clickable provenance links.
- **Sanitized Standalone Interactive `.html` Share**: Lazy-loaded HTML exporter packages any view into a single self-contained `.html` file with offline search, category filters, sorting, card/table switch, and Level-2 detail drill-down — strictly scrubbing local paths, agent/model info, conversation prompts, tokens, and unsafe URLs.
- **Encrypted Session Vault & Multi-Device Auth**: Granted capabilities, plugin credentials, and Google OAuth tokens persist across restarts in `~/.config/unapp/vault.enc.json` (`0600`, AES-256-GCM); set `UNAPP_ACCESS_TOKEN` and `UNAPP_WORKSPACE_SCOPE=owner` for safe LAN/Tailscale access.
- **Live Pinned Background Refresh, Usage Quotas & Frequency-Gated Self-Evolution**: Visibility-gated read-only refresh (`off` / `1m` / `5m` / `15m`) with unread `+N` badges, live subscription quota and `Today / 7d / 30d` usage tracking across backends, zero-hardcoded-path macOS LaunchAgent CLI (`npm run service:print | service:install | service:uninstall`), and optional usage-frequency-gated Soul reflection & declarative L1/L2 `harness-evolution` (0-token skip during sparse usage) with Shadow Replay and surgical rollback.

---

## Measured Engineering Metrics

| Metric | Measured Result | Notes |
| --- | --- | --- |
| License & Telemetry | **MIT · Zero telemetry** | Lightweight `@ag-ui/client` React runtime; zero enterprise nags |
| Production Bundle (`dist/`) | **~1.3 MB total** | **0 TS errors**, **0 circular chunks**, **0 `>500 kB` chunk warnings** |
| Archetype + Delta Savings | **-81.5% payload** | Compact `Archetype + Delta` vs. equivalent full `design` JSON |
| L0 Zero-Inference Fast Path | **~20 ms** | Local semantic cache, templates, and deterministic patches |
| Streaming Benchmark `firstOpMs` | **~61 ms** | Automated SSE Op Patch test stub (`UNAPP_ENABLE_TEST_DEMO=1`) |
| Standalone Pure Core Gate | **`?extensions=none`** | Full archetypes, streaming, navigation, MCP, Pin, and SQLite with `[]` extensions |

---

## Documentation Map

Browse the full **[Documentation Index](docs/README.md)** ([中文文档索引](docs/README.zh-CN.md)) or jump directly by role:

| Category | Guide (English) | 中文指南 |
| --- | --- | --- |
| **Quick Start & Operations** | [Workspace & Shortcuts](docs/WORKSPACE.md) · [Deployment, Vault & LaunchAgent](docs/DEPLOYMENT.md) | [工作区与快捷键](docs/WORKSPACE.zh-CN.md) · [部署、加密库与常驻服务](docs/DEPLOYMENT.zh-CN.md) |
| **Core Architecture & Protocols** | [Architecture (Core + Extensions)](docs/ARCHITECTURE.md) · [Classic Archetypes](docs/ARCHETYPES.md) · [Data-View Separation](docs/DATASETS.md) · [Streaming & Providers](docs/STREAMING.md) · [Multi-View Navigation](docs/NAVIGATION.md) · [Responsive Rendering](docs/RESPONSIVE.md) | [核心架构](docs/ARCHITECTURE.zh-CN.md) · [经典骨架](docs/ARCHETYPES.zh-CN.md) · [数据视图分离](docs/DATASETS.zh-CN.md) · [流式协议与模型提供方](docs/STREAMING.zh-CN.md) · [多视图导航](docs/NAVIGATION.zh-CN.md) · [多端自适应](docs/RESPONSIVE.zh-CN.md) |
| **Connectors & Preferences** | [Cross-App Access](docs/APP_ACCESS.md) · [Coding Agent Sessions](docs/CODING_SESSIONS.md) · [Managed MCP Connectors](docs/MCP_CONNECTORS.md) · [Cross-Platform Computer Use](docs/COMPUTER_USE.md) · [Service Workflows](docs/MCP.md) · [Google Connector](docs/GOOGLE.md) · [Google Mock](docs/GOOGLE-MOCK.md) · [Display Preferences](docs/UI-CHOICES.md) · [Semantic Cache](docs/SEMANTIC-CACHE.md) | [跨 App 操控指南](docs/APP_ACCESS.zh-CN.md) · [独立开发子会话](docs/CODING_SESSIONS.zh-CN.md) · [受控 MCP 连接器](docs/MCP_CONNECTORS.zh-CN.md) · [跨平台电脑操控](docs/COMPUTER_USE.zh-CN.md) · [服务流程](docs/MCP.zh-CN.md) · [Google 连接器](docs/GOOGLE.zh-CN.md) · [Google 离线 Mock](docs/GOOGLE-MOCK.zh-CN.md) · [显示偏好](docs/UI-CHOICES.zh-CN.md) · [本地语义缓存](docs/SEMANTIC-CACHE.zh-CN.md) |
| **Extensions & Self-Evolution** | [PA Role Presets & `Harness^2` Seeds](docs/PA_PRESETS_HARNESS.md) · [Harness Self-Evolution](docs/HARNESS_EVOLUTION.md) · [Multi-PA Collaboration](docs/MULTI-PA.md) · [Task Conversations](docs/CONVERSATION.md) | [PA 分类角色预设](docs/PA_PRESETS_HARNESS.zh-CN.md) · [Harness 自演化](docs/HARNESS_EVOLUTION.zh-CN.md) · [多位个人助手](docs/MULTI-PA.zh-CN.md) · [任务对话记录](docs/CONVERSATION.zh-CN.md) |
| **Governance & Community** | [Contributing](CONTRIBUTING.md) · [Security Policy](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md) | — |

---

## Roadmap

- [x] Four-level UI resolution ladder (`L0 → L3`), 8 classic archetypes, and Data-View separation
- [x] Unified agent catalog & streaming bridge (15 local subscription agents + OpenAI-Compatible, AG-UI, and Custom ACP)
- [x] Managed `local-files` and `github` MCP connectors with two-phase write confirmation
- [x] Encrypted session vault, optional LAN/Tailscale auth, live pinned refresh, and macOS LaunchAgent CLI
- [x] Cross-platform installable desktop apps (macOS `.app`/`.dmg` & Windows `Setup.exe`/Portable), custom desktop links (domain / Tailscale / IP+port), and 3-layer Mobile Companion matching verification
- [x] Declarative L1/L2 Harness Self-Evolution with Shadow Replay ledger
- [ ] Community archetype and read-only MCP connector SDK templates
- [ ] Optional encrypted SQLite backup/export and multi-workspace profiles
- [ ] Additional classic archetypes (e.g., structured comparison matrix & calendar month grid)

---

## Contributing & Security

- **Contributing**: See [CONTRIBUTING.md](CONTRIBUTING.md) for prerequisites, directory boundaries, offline verification commands (`npm run build`, `npm test`, isolated Playwright specs), and PR checklists.
- **Security**: UnApp enforces strict host-controlled boundaries and never persists raw credentials or write confirmation tokens into browser storage or SQLite. Review [SECURITY.md](SECURITY.md) for our threat model and private vulnerability reporting process.
- **Code of Conduct**: Participation is governed by our [Code of Conduct](CODE_OF_CONDUCT.md).

---

## License & Acknowledgments

Released under the **[MIT License](LICENSE)** (`Copyright (c) 2026 UnApp Contributors`).

UnApp builds on the shoulders of outstanding open-source projects:
- **[OpenUI](https://github.com/thesysdev/openui)** (`@openuidev/lang-core`, `@openuidev/react-lang`, MIT) for token-compact streaming OpenUI Lang 1.0 rendering and incremental `mergeStatements` patching
- **[AG-UI](https://github.com/ag-ui-protocol/ag-ui)** (`@ag-ui/client`, `@ag-ui/core`, `@ag-ui/antigravity`) for agent-UI event streaming protocols
- **[Agent Client Protocol (ACP)](https://agentclientprotocol.com/)** (`@agentclientprotocol/sdk`, Apache-2.0) for universal local subscription agent integration
- **[Model Context Protocol (MCP)](https://modelcontextprotocol.io/)** (`@modelcontextprotocol/sdk`, `@modelcontextprotocol/ext-apps`) for controlled tool and resource boundaries
- **[Radix UI](https://www.radix-ui.com/)** for accessible dialog, drawer, dropdown, and tooltip primitives
- **[Leaflet](https://leafletjs.com/)** & **[Lucide](https://lucide.dev/)** for lightweight maps and crisp vector icons
