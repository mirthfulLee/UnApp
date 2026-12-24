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

## Why UnApp?

| Dimension | Traditional Chatbot | Standalone SaaS Apps | **UnApp** |
| --- | --- | --- | --- |
| **Interaction Paradigm** | Linear text stream; hard to filter, sort, compare, or triage | Rich widgets, but locked to fixed screens and vendor workflows | **Interaction-first**: intent compiles directly into live, malleable workspaces |
| **UI Generation** | Re-generates fragile markup from scratch; high latency & token waste | Hand-coded; cannot adapt to ad-hoc fields or views | **Archetype + Delta**: reuses 8 familiar app skeletons (`-81.5%` payload) + streaming Op Patch |
| **Data & View Boundary** | Prompt mixes raw data with prose; edits overwrite context | Data trapped inside vendor silos | **Data-View Separation**: pure `ViewSpec` + controlled `Dataset` / `DataBinding` + instant revoke-to-clear |
| **Local-First & Security** | Cloud-hosted chat history; opaque tool permissions | Cloud accounts & telemetry by default | **Zero-telemetry MIT Core**: local SQLite, AES-256-GCM vault, two-phase write confirmation, `?extensions=none` |

---

## Architecture at a Glance

```mermaid
flowchart TD
    User["Intent Input · Drop .md/.csv / Paste Image · Cmd/Ctrl+K · Showcase"] --> Ladder

    subgraph Ladder["Four-Level Resolution Ladder (L0 → L3)"]
        L0["L0 · Instant Local Fast Path (~20 ms)<br/>Deterministic Templates · Int8 Semantic Cache · Local Patch"]
        L1["L1 · 8 Classic Archetypes + Delta (-81.5% payload)<br/>progress · budget · inbox · board · explore · schedule · doc · chart"]
        L2["L2 · Streaming Op Patch (firstOpMs ~61 ms)<br/>Provisional Draft Tree · DirtyStateTracker · In-Place Merge"]
        L3["L3 · Multi-View & On-Demand Dynamic Sub-Surface<br/>Named Sub-Views · Controlled Overlays · Abort-on-Close Slot"]
        L0 --> L1 --> L2 --> L3
    end

    Ladder --> Core

    subgraph Core["UnApp Core (MIT · Zero Telemetry · Boots Standalone via ?extensions=none)"]
        Proto["Pure UI Protocol & Responsive Resolver<br/>ViewSpec · Archetypes · Navigation · Desktop/Tablet/Mobile"]
        Data["Four-Layer Data-View Separation<br/>ViewSpec · Dataset · DataBinding · ViewState"]
        AGUI["Lightweight MIT AG-UI React Runtime<br/>@ag-ui/client · @ag-ui/core · rxjs"]
        Store["Async StorageAdapter + Encrypted Vault<br/>Browser Fallback · Node 24 SQLite · AES-256-GCM Vault"]
    end

    Core --> Providers["Multi-Model Provider Bridge (/api/intent/stream)"]
    Providers --> Demo["demo-stream<br/>Zero-Config Offline SSE"]
    Providers --> Agy["antigravity<br/>Local agy CLI / @ag-ui/antigravity"]
    Providers --> Acp["acp (Universal)<br/>@agentclientprotocol/sdk · 14 Presets + Custom"]
    Providers --> Codex["codex<br/>Isolated Read-Only CLI"]
    Providers --> OAI["openai-compatible<br/>Real NDJSON SSE"]

    Core --> Host["Managed MCP Host (Two-Phase Write Confirmation)"]
    Host --> LocalFiles["local-files<br/>realpath · Symlink & Secret Guards"]
    Host --> GitHub["github<br/>Offline Mock · Live REST + GITHUB_TOKEN"]
    Host --> Google["Google OAuth & Workflow Services<br/>PKCE · Offline Mock · Custom HTTPS MCP"]

    Core --> Ext["Optional Extensions (ExtensionRegistry)"]
    Ext --> Soul["soul<br/>Memory · Scenes · Reflection"]
    Ext --> MultiPA["multi-pa<br/>Directory · Delegation · Inbox"]
    Ext --> Harness["harness-evolution<br/>L1/L2 Rules · Shadow Replay Ledger"]

    Host -. "Explicit Grant · Revoke-to-Clear" .-> Data
```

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
- **Instant Local Demo**: Launches in English (live switch to Simplified Chinese anytime without reloading or losing drafts) with zero API keys and zero external billing.
- **1-Minute Guided Showcase**: Click **Showcase** in the top bar (or press `Cmd/Ctrl + K` → **1-min Showcase**) to walk through Classic Archetypes, offline Streaming Op Patch with dirty-state protection, Multi-View Compare overlays, controlled MCP connectors (`local-files` + `github`) with revoke-to-clear, and SQLite-backed Pinning.
- **Drop Files to Build Micro-Apps**: Drag any `.md`/`.txt` file into the composer to launch an interactive `doc` reader with outline TOC and local annotations, or drop a `.csv`/`.tsv`/metrics `.json` file to render a pure-SVG `chart` dashboard — all in ephemeral memory with zero storage pollution.
- **One-Click Model Provider Switch**: Open **Settings → Runtime & connectors** to switch live between:
  - **ACP (Universal Subscriptions)** — Official Apache-2.0 `@agentclientprotocol/sdk` read-only isolated host covering 14 curated subscription agents (`claude-acp` with seamless local `claude` CLI fallback, `antigravity-acp`, `codex-acp`, `cursor`, `grok-build`, `muse-code`, `opencode`, `minimax-code`, `amp-acp`, `qwen-code`, `codebuddy-code`, `kimi-code`, `gemini`, `github-copilot-cli`) plus controlled custom ACP commands (tools not yet in the official ACP Registry such as `ZCode` and `Mimo Code` connect via custom ACP command or `openai-compatible`)
  - **Antigravity** — Local `agy` CLI sandboxed streaming (reuses your signed-in local subscription) or **AG-UI Endpoint** via MIT `@ag-ui/antigravity`
  - **Codex CLI** — Cross-platform isolated read-only local `codex` CLI (macOS, Linux, WSL)
  - **OpenAI-compatible SSE** — Any `/v1/chat/completions` streaming endpoint (`UNAPP_API_BASE` / `UNAPP_MODEL` / write-only `UNAPP_API_KEY` stored in `~/.config/unapp/runtime.json` with `0600` permissions)
  - **Demo Stream** — Deterministic offline streaming provider for demos and regression tests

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

### 2. Progressive Streaming, Multi-View Navigation & Responsive Adaptation
- **Streaming Op Patch (`DirtyStateTracker`)**: Sections stream in frame-by-frame onto stable `nodeId` containers without remounting the React tree or overwriting active filters, searches, or open modal drafts.
- **Multi-View Navigation & Controlled Overlays**: Declarative `navStack` with breadcrumbs and `ViewState`/scroll restoration, Radix-backed `modal` / `drawer` / `confirm` overlays, cross-app jumps with return banners, and abort-on-close on-demand dynamic analysis slots.
- **Three-Tier Responsive Adaptation**: One device-independent `ViewSpec` adapts cleanly across **Desktop (`>=1024px`)**, **Tablet (`640–1023px`)**, and **Mobile (`<640px`)** with zero horizontal overflow, zero-remount dynamic resize, and per-viewport `uiChoices` defaults.

### 3. Multimodal Input & Bounded Active Surface Context
- **Memory-Only Attachments**: Paste up to 4 images (`<=2 MB` each) or attach/drop text and data files (`.md`, `.txt`, `.csv`, `.tsv`, `.json`, code files; `64 KB` cap with truncation badge). Attachment bytes and base64 never touch `localStorage`, `sessionStorage`, or SQLite.
- **Active Surface Context**: Follow-up turns automatically attach a strictly bounded, desensitized summary of the active archetype, view/overlay, selection, filters, `uiChoices`, and up to 4 recent turns across all 5 providers without polluting `semanticCache` or leaking raw rows or credentials.

### 4. Managed MCP Connectors & Two-Phase Write Confirmation
- **`local-files`**: Defaults to built-in `bridge/sample-workspace` or any whitelisted root (`UNAPP_LOCAL_FILES_ROOT` / Runtime Settings). Enforces `realpath` containment, blocks system/sensitive paths (`.env*`, `*.key`, `*.pem`, `.ssh`, `.git`, symlinks), and gates `append_note` (with `mtimeMs` + `sha256` conflict detection) and `create_draft` (atomic no-overwrite) behind host confirmation.
- **`github`**: Ships with zero-config offline **Mock** mode and **Live REST** mode (`GITHUB_TOKEN` server-only, optional `UNAPP_GITHUB_ALLOWED_REPOS`), hydrating `inbox` / `board` datasets and gating `comment_issue` via two-phase confirmation.
- **Google Workspace & Custom HTTPS MCP**: Supports Google OAuth + PKCE (`/api/google`), offline mock (`/api/mock-google`), and deployment-side read-only Streamable HTTP overrides (`~/.config/unapp/services.json`, `0600`).
- **Two-Phase Host Gate & Revoke-to-Clear**: Every write requires `{ op: "write_preview" }` (120s single-use token, never persisted) → explicit user `{ op: "confirm", token }`. Revoking a connector clears bound datasets, search excerpts, and vault entries immediately.

### 5. Local-First Operations & Declarative Self-Evolution
- **Encrypted Session Vault**: Granted MCP capabilities and Google OAuth tokens persist across restarts in `~/.config/unapp/vault.enc.json` (`0600`), encrypted with Node.js native **AES-256-GCM**.
- **Multi-Device Personal Auth & Unified Scope**: Set `UNAPP_ACCESS_TOKEN` and `UNAPP_WORKSPACE_SCOPE=owner` to access your workspace safely over LAN or Tailscale with signed `HttpOnly` cookies (non-loopback bind without a token fails closed).
- **Live Pinned Background Refresh & macOS LaunchAgent**: Visibility-gated read-only refresh (`off` / `1m` / `5m` / `15m`) with unread `+N` badges for pinned MCP apps, plus zero-hardcoded-path macOS LaunchAgent commands (`npm run service:print | service:install | service:uninstall`).
- **Declarative Harness Self-Evolution**: Optional `harness-evolution` extension learns L1 routing cues and L2 UI/navigation recipes from repeated manual corrections via an Immutable Security Kernel, offline Shadow Replay verification, and per-entry surgical rollback (`forget`).

---

## Measured Engineering Metrics

| Metric | Measured Result | Notes |
| --- | --- | --- |
| License & Telemetry | **MIT · Zero telemetry** | Lightweight `@ag-ui/client` React runtime; zero enterprise nags |
| Production Bundle (`dist/`) | **~1.3 MB total** | **0 TS errors**, **0 circular chunks**, **0 `>500 kB` chunk warnings** |
| Archetype + Delta Savings | **-81.5% payload** | Compact `Archetype + Delta` vs. equivalent full `design` JSON |
| L0 Zero-Inference Fast Path | **~20 ms** | Local semantic cache, templates, and deterministic patches |
| Offline Streaming `firstOpMs` | **~61 ms** | Controllable `demo-stream` SSE Op Patch runtime |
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
- [x] Multi-provider streaming bridge (`demo-stream`, `codex`, dual-mode `antigravity`, universal `acp`, `openai-compatible`)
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
