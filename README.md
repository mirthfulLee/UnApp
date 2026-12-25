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

**UnApp** is an open-source, MIT-licensed, local-first malleable UI runtime. Instead of scattering personal workflows across dozens of rigid SaaS apps — or asking an LLM to hallucinate brittle HTML from scratch on every turn — UnApp starts from a calm intent prompt (or a dropped `.md`/`.csv` file or pasted screenshot), compiles **8 classic app archetypes** via compact versioned deltas, binds live data through controlled MCP datasets, streams progressive UI patches, and lets you pin any view into a durable SQLite-backed personal micro-app.

---

## Supported Agents & Protocols

Use your existing local agent subscriptions or standard streaming endpoints — switch anytime in **Settings → Runtime & connectors** (see [Streaming & Backend Guide](docs/STREAMING.md) for setup details):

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
| **UI Generation** | Re-generates fragile markup from scratch; high latency & token waste | Hand-coded; cannot adapt to ad-hoc fields or views | **Archetype + Delta**: reuses 8 familiar app skeletons (`-81.5%` payload) + streaming Op Patch |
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

### Zero-Config Out of the Box
- **Three-Tier Headerless Spatial Shell**: Switch isolated personal assistants from the left cartoon-avatar rail (with 8 built-in cartoon avatars, custom image upload, and 5 one-click everyday presets), open the **Service Market** (7 everyday categories, 26+ built-in global & regional plugins plus custom services) from the rail or Settings, browse **Pinned** and **Recent** views in the collapsible inner sidebar, and work in a clean full-height canvas with zero top header clutter.
- **Instant Bilingual Switch & Silent Local Auto-Save**: Launches in English (live switch to Simplified Chinese anytime under **Settings → General** without reloading or losing drafts) and automatically persists every assistant's space in partitioned local SQLite (`paId`-isolated) with zero manual toggle required.
- **Per-Window Assistant · Model · Thinking Effort · Local Folder Bar**: Manage enabled AI assistants in **Settings → AI Assistants** and authorized read-only local folders in **Settings → General**, then independently pick the AI assistant, model (`/api/agents/models`), thinking effort, and linked read-only folder right in each window's composer bar — selections persist per window across reloads.
- **Bookmarks, Fork, Split View & Standalone `.html` Share**: Save permanent named bookmarks (searchable globally via `Cmd/Ctrl + K`), fork any view from its latest state, a history step, or a bookmark into an independent branch, compare two views or bookmarks side by side in **Split View**, and export a sanitized, offline-interactive single-file `.html` webpage in one click.
- **Explore Examples & Drop Files**: Click **Explore examples** on the blank home screen (or press `Cmd/Ctrl + K`) to walk through classic archetypes, progressive generation, multi-view compare, and connected services — or drag any `.md`/`.csv` file into the composer to launch an interactive `doc` or `chart` view in memory.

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
- **Zero-Token Native Multi-Level Drill-Down**: Built-in everyday apps support instant multi-level navigation without re-prompting the LLM — product wall → full specs/pros-cons → side-by-side comparison matrix, interactive Leaflet map pins → place details & live destination weather → same-map driving/cycling/walking route polylines, ad-free article reader, read-only IMAP mail reader, and universal `StudioView` record drill-down.
- **Streaming Op Patch (`DirtyStateTracker`) & Prefix-Stable Prompt Optimization**: Sections stream in frame-by-frame onto stable `nodeId` containers without remounting the React tree or overwriting active edits, while prefix-stable prompt caching cuts repeat system-prompt token overhead dramatically (`-91.6%` in measured multi-turn benchmarks).
- **Multi-View Navigation, Split View & Controlled Overlays**: Declarative `navStack` with breadcrumbs and `ViewState`/scroll restoration, Radix-backed `modal` / `drawer` / `confirm` overlays, side-by-side **Split View** (with draggable divider and `<=720px` mobile tab switcher), cross-app jumps with return banners, and abort-on-close on-demand dynamic analysis slots.
- **Three-Tier Responsive Adaptation**: One device-independent `ViewSpec` adapts cleanly across **Desktop (`>=1024px`)**, **Tablet (`640–1023px`)**, and **Mobile (`<640px`)** with zero horizontal overflow, zero-remount dynamic resize, and per-viewport `uiChoices` defaults.

### 3. Multimodal Input & Bounded Active Surface Context
- **Memory-Only Attachments**: Paste up to 4 images (`<=2 MB` each) or attach/drop text and data files (`.md`, `.txt`, `.csv`, `.tsv`, `.json`, code files; `64 KB` cap with truncation badge). Attachment bytes and base64 never touch `localStorage`, `sessionStorage`, or SQLite.
- **Active Surface Context**: Follow-up turns automatically attach a strictly bounded, desensitized summary of the active archetype, view/overlay, selection, filters, `uiChoices`, and up to 4 recent turns across all supported backends without polluting `semanticCache` or leaking raw rows or credentials.

### 4. Service Market, Local Folder Sandboxes & Managed MCP Connectors
- **Built-In Service Market (7 Categories · 26+ Global & Regional Plugins)**: Lazy-loaded Service Market covering Search, Shopping, Maps & Travel, News & Knowledge, Email (pure TLS read-only IMAP for QQ Mail, 163 Mail, Gmail, iCloud, Outlook), Productivity, and Custom plugins — with unified SSRF protection, zero-token detail/route enrichment, and custom service management.
- **Authorized Read-Only Local Folders**: Whitelist multiple local folders via Settings and link any folder per window directly from the composer so local agents inspect your real workspace read-only without copying files.
- **`local-files` & `github` Managed MCP Connectors**: Enforces `realpath` containment, blocks system/sensitive paths (`.env*`, `*.key`, `*.pem`, `.ssh`, `.git`, symlinks), supports offline Mock + live REST (`GITHUB_TOKEN` server-only), and gates writes (`append_note`, `create_draft`, `comment_issue`) behind two-phase host confirmation (`write_preview` → `confirm`) with immediate revoke-to-clear.
- **Google Workspace & Custom HTTPS MCP**: Supports Google OAuth + PKCE (`/api/google`), offline mock (`/api/mock-google`), and deployment-side read-only Streamable HTTP overrides (`~/.config/unapp/services.json`, `0600`).

### 5. Local-First Operations, Checkpoints, Sharing & Self-Evolution
- **Bounded Checkpoints, Named Bookmarks & Multi-Granularity Fork**: Automatically rolls up to 12 lightweight checkpoints per view while preserving user-named bookmarks permanently; preview any bookmark losslessly, search bookmarks globally via `Cmd/Ctrl + K`, or fork any live view, history step, or bookmark into an isolated branch with clickable provenance links.
- **Sanitized Standalone Interactive `.html` Share**: Lazy-loaded HTML exporter packages any view into a single self-contained `.html` file with offline search, category filters, sorting, card/table switch, and Level-2 detail drill-down — strictly scrubbing local paths, agent/model info, conversation prompts, tokens, and unsafe URLs.
- **Encrypted Session Vault & Multi-Device Auth**: Granted capabilities, plugin credentials, and Google OAuth tokens persist across restarts in `~/.config/unapp/vault.enc.json` (`0600`, AES-256-GCM); set `UNAPP_ACCESS_TOKEN` and `UNAPP_WORKSPACE_SCOPE=owner` for safe LAN/Tailscale access.
- **Live Pinned Background Refresh, macOS LaunchAgent & Harness Self-Evolution**: Visibility-gated read-only refresh (`off` / `1m` / `5m` / `15m`) with unread `+N` badges, zero-hardcoded-path macOS LaunchAgent CLI (`npm run service:print | service:install | service:uninstall`), and optional declarative L1/L2 `harness-evolution` with Shadow Replay and surgical rollback.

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
| **Connectors & Preferences** | [Managed MCP Connectors](docs/MCP_CONNECTORS.md) · [Service Workflows](docs/MCP.md) · [Google Connector](docs/GOOGLE.md) · [Google Mock](docs/GOOGLE-MOCK.md) · [Display Preferences](docs/UI-CHOICES.md) · [Semantic Cache](docs/SEMANTIC-CACHE.md) | [受控 MCP 连接器](docs/MCP_CONNECTORS.zh-CN.md) · [服务流程](docs/MCP.zh-CN.md) · [Google 连接器](docs/GOOGLE.zh-CN.md) · [Google 离线 Mock](docs/GOOGLE-MOCK.zh-CN.md) · [显示偏好](docs/UI-CHOICES.zh-CN.md) · [本地语义缓存](docs/SEMANTIC-CACHE.zh-CN.md) |
| **Extensions & Self-Evolution** | [Harness Self-Evolution](docs/HARNESS_EVOLUTION.md) · [Multi-PA Collaboration](docs/MULTI-PA.md) · [Task Conversations](docs/CONVERSATION.md) | [Harness 自演化](docs/HARNESS_EVOLUTION.zh-CN.md) · [多位个人助手](docs/MULTI-PA.zh-CN.md) · [任务对话记录](docs/CONVERSATION.zh-CN.md) |
| **Governance & Community** | [Contributing](CONTRIBUTING.md) · [Security Policy](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md) | — |

---

## Roadmap

- [x] Four-level UI resolution ladder (`L0 → L3`), 8 classic archetypes, and Data-View separation
- [x] Unified agent catalog & streaming bridge (15 local subscription agents + OpenAI-Compatible, AG-UI, and Custom ACP)
- [x] Managed `local-files` and `github` MCP connectors with two-phase write confirmation
- [x] Encrypted session vault, optional LAN/Tailscale auth, live pinned refresh, and macOS LaunchAgent CLI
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
- **[AG-UI](https://github.com/ag-ui-protocol/ag-ui)** (`@ag-ui/client`, `@ag-ui/core`, `@ag-ui/antigravity`) for agent-UI event streaming protocols
- **[Agent Client Protocol (ACP)](https://agentclientprotocol.com/)** (`@agentclientprotocol/sdk`, Apache-2.0) for universal local subscription agent integration
- **[Model Context Protocol (MCP)](https://modelcontextprotocol.io/)** (`@modelcontextprotocol/sdk`, `@modelcontextprotocol/ext-apps`) for controlled tool and resource boundaries
- **[Radix UI](https://www.radix-ui.com/)** for accessible dialog, drawer, dropdown, and tooltip primitives
- **[Leaflet](https://leafletjs.com/)** & **[Lucide](https://lucide.dev/)** for lightweight maps and crisp vector icons
