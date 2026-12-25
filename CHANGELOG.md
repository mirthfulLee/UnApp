# Changelog

All notable changes to **UnApp** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Added
- **Three-Tier Headerless Spatial Shell & Everyday Copy**:
  - Introduced the three-tier spatial layout: left outer PA rail (`56px` on desktop/tablet, horizontal drawer strip on mobile `<=720px`) displaying cartoon avatars, `+` assistant creation, and the single global bottom-left Settings trigger (`Cmd/Ctrl + ,`), collapsible per-PA inner sidebar (**Pinned / 常用** & **Recent / 最近**, `+ New / 新建`), and a full-height canvas with the legacy top header bar completely removed.
  - Replaced technical wording (`Workspace / 工作区`, `SQLite`, `MCP`, `OAuth`, `PKCE`, `Vault`, `Agent 后端`) across default UI surfaces and Settings tabs with everyday language, folding advanced diagnostics and custom endpoint forms into collapsed `<details>` sections.
- **3-Second Cartoon-Avatar PA Creation & Cross-PA Isolation (`src/avatars.ts`, `src/PaProfileModal.tsx`)**:
  - Shipped 8 built-in `160×160` cartoon PA avatars (`public/avatars/pa-*.jpg`), 5 one-click everyday presets, client-side `<canvas>` center-crop image compression (`<= 24 KB`), lossless avatar resolution for legacy profiles, and safe PA editing/deletion (`deleteProfile`).
- **Per-Window `Assistant · Model · Thinking Effort` Triplet & Zero-Inference Model Catalog**:
  - Added `GET /api/agents/models?agentId=<id>` (`bridge/modelCatalog.ts`) with read-only zero-inference discovery and end-to-end `{ agentId, modelId, effort }` passthrough across Codex, ACP, Claude, OpenAI-Compatible, and AG-UI drivers.
  - Extended `WindowAgentPicker` into a responsive triplet selector (`Assistant · Model · Thinking Effort`) that caches model catalogs, auto-hides effort when unsupported, and persists independent `{ agentId, modelId, effort }` per window (`setWindowAgent` / `setWindowModelSelection`).
- **Silent Automatic Partitioned SQLite Persistence**:
  - Enabled silent background SQLite persistence by default in `src/storage/index.ts`, strictly partitioned by `paId` with non-empty local-data protection and startup version-sync guards.
- **Global Agent Candidate Pool & Per-Window Independent Agent Selection**:
  - Extended `bridge/runtimeConfig.ts`, `/api/status`, and `/api/runtime/settings` with `enabledAgentIds` and `defaultAgentId` (synced losslessly with legacy `activeAgentId`, zero-config auto-discovery of all locally ready agents on fresh start or migration).
  - Added independent per-window `agentId` persistence on `Task` and blank-window `draftAgentId` on `Workspace` (100% backwards-compatible with existing SQLite snapshots, with graceful fallback if a window's agent is disabled or unavailable).
  - Added explicit per-window `agentId` routing across `/api/intent`, `/api/intent/stream`, and `SubSurfaceStream`, plus a compact **Per-Window Agent Picker** (`src/WindowAgentPicker.tsx`) in the composer bar.
- **Unified Tabbed Settings Panel (`src/RuntimeSettingsPanel.tsx`)**: Consolidated all general preferences, appearance defaults, agent candidate pool toggles, local/remote connections, and personalization controls into a single lazy-loaded tabbed dialog (left navigation rail on desktop/tablet, top horizontal segmented tabs on mobile with zero overflow), trimming main entry bundle size by `-12.8 kB`.
- **Clean Product UI Copy**: Removed underlying engineering/transport jargon (`ACP`, `app-server`, `Native CLI`, `claude-cli`, `HTTP SSE`, `read-only isolation`, `Op Patch`, `L1/L2/L3`, `two-phase token`) from user-facing UI surfaces in both English and Simplified Chinese.
- **Unified Agent Catalog & Capabilities Matrix (`bridge/providers/catalog.ts`)**: Consolidated all 19 backends into a single deduplicated registry grouped into **Local Subscription Agents** (15 unique entries including Antigravity, Codex, Claude Code, Cursor, Grok Build, Muse Code, OpenCode, MiniMax Code, MiMo Code, Amp, Qwen Code, CodeBuddy Code, Kimi Code, Gemini CLI, GitHub Copilot CLI), **Protocol Endpoints** (`openai-compatible`, standalone `ag-ui` via MIT `@ag-ui/antigravity`, and `acp-custom`), and **Offline Demo** (`demo-stream`), with explicit `AgentCapabilities` and normalized `/api/status` `agents[]` reporting.
- **Native `codex app-server` Incremental Streaming (`bridge/codexAppServer.ts`)**: Upgraded Codex to stream real `item/agentMessage/delta` frames directly into `StreamOpCollector` over JSON-RPC stdio (`sandbox: "read-only"`, `approvalPolicy: "never"`, fail-closed rejection of all server approval/tool requests, macOS desktop MCP isolation, and process-group abort teardown).
- **Shared Read-Only Subprocess Sandbox (`bridge/sandboxRunner.ts`) & `AcpLaunchSpec` + `AcpDialect` (`bridge/acpDialect.ts`)**: Extracted common isolated `mkdtemp` cwd, minimal env allowlist, secret-redacted stderr, and process-group `SIGKILL` governance shared across ACP, Codex, and native CLI fallbacks, with Antigravity promoted to `agy acp` primary (+ graceful `agy` CLI fallback).
- **Lossless `runtime.json` Migration & Grouped `RuntimeSettingsPanel`**: Automatically migrates legacy `runtime.json` configs in memory while preserving `0600` permissions and write-only secrets, and refreshes **Settings → Runtime & connectors** into three clear groups with transport and capability badges.

### Documentation & Repository Governance
- Streamlined bilingual `README.md` and `README.zh-CN.md` with `<kbd>` Supported Agents icon pills and direct links to architecture and backend guides.
- Added open-source governance files (`SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`), GitHub issue/PR templates, and an offline Node 24 GitHub Actions CI workflow.
- Added bilingual documentation entry points (`docs/README.md` and `docs/README.zh-CN.md`), standardized breadcrumb navigation across all active guides, and expanded automated documentation hygiene and anchor-link verification.

---

## [0.1.0] - 2026-12-24

Initial public release of the MIT-licensed **UnApp** intent-first malleable UI runtime.

### Added
- **Four-Level UI Generation Ladder (`L0 → L3`)**:
  - **L0 Fast Path**: Local deterministic templates, int8 bilingual semantic cache, and incremental `studioPatch` edits (`~20 ms`).
  - **L1 Classic App Archetypes + Delta**: 8 versioned, vendor-neutral archetypes (`progress`, `budget`, `inbox`, `board`, `explore`, `schedule`, `doc`, `chart`) reducing generation payload size by **81.5%** on average compared to full view trees.
  - **L2 Streaming Op Patch**: Progressive SSE UI op streaming (`firstOpMs ~61 ms` offline) with isolated provisional draft trees, `DirtyStateTracker` user-edit protection, and stable `nodeId` in-place merge.
  - **L3 On-Demand Dynamic Sub-Surfaces**: Controlled overlays (`modal`, `drawer`, `confirm`) and named multi-view navigation stacks with zero-remount state preservation and abort-on-close streaming slots.
- **Data-View Separation (`Dataset` + `DataBinding`)**: Four-layer separation of `ViewSpec`, `Dataset`, `DataBinding`, and `ViewState`, with independent hydration, localized error tolerance, and immediate revocation clearing.
- **Multi-Provider AI Abstraction**: Unified `ModelProvider` interface supporting zero-config offline `demo-stream`, cross-platform isolated `codex` CLI, dual-mode `antigravity` (sandboxed local `agy` CLI + MIT `@ag-ui/antigravity` AG-UI SSE endpoint), and `openai-compatible` streaming endpoints, configurable live via **Settings → Runtime & connectors** (`~/.config/unapp/runtime.json`, `0600`).
- **Managed MCP Connectors & Two-Phase Writes**:
  - `local-files` (whitelisted root, `realpath` containment, symlink & credential denylist, read tools + two-phase `append_note` / `create_draft`).
  - `github` (offline mock + live REST + two-phase `comment_issue` with `GITHUB_TOKEN` server-only isolation).
  - Google Workspace OAuth + PKCE read-only connector (`/api/google`), offline mock (`/api/mock-google`), and external read-only HTTPS Streamable HTTP overrides.
- **Memory-Only Multimodal Input & Bounded Active Surface Context**: Paste images (`<=2 MB`, max 4) and drop `.md`/`.txt`/`.csv`/`.tsv`/`.json`/code files to launch `doc` or `chart` views without persisting attachment payloads; bounded, desensitized active surface context injection across all four providers.
- **Responsive Adaptive Rendering**: Single device-independent `ViewSpec` automatically adapting across Desktop, Tablet, and Mobile viewports with per-viewport `uiChoices` defaults.
- **Decoupled Core, Extensions & SQLite Persistence**:
  - Zero-telemetry lightweight AG-UI React runtime (`@ag-ui/client` + `@ag-ui/core` + `rxjs`).
  - Pluggable `ExtensionRegistry` (`soul`, `multi-pa`, `harness-evolution`) with standalone pure Core startup (`?extensions=none`).
  - Async `StorageAdapter` with browser fallback and Node 24 built-in `node:sqlite` workspace persistence (`bridge/workspaceDb.ts`) using optimistic concurrency control.
- **Declarative Harness Self-Evolution**: L1/L2 routing and recipe evolution with an Immutable Security Kernel, bounded structural trace capture, offline Shadow Replay verification, and surgical per-entry ledger rollback (`forget`).
- **Daily Local Operations**:
  - AES-256-GCM encrypted host session vault (`~/.config/unapp/vault.enc.json`, `0600`) for restart-safe MCP and Google OAuth grants.
  - Optional LAN / Tailscale multi-device personal authentication (`UNAPP_ACCESS_TOKEN`, fail-closed non-loopback startup, signed `HttpOnly` cookies, unified `UNAPP_WORKSPACE_SCOPE`).
  - Visibility-gated live background refresh (`off`/`1m`/`5m`/`15m`) with unread badges for pinned MCP micro-apps.
  - Zero-hardcoded-path macOS LaunchAgent CLI (`npm run service:print | service:install | service:uninstall`).
- **1-Minute Zero-Config Showcase & Live Bilingual UI**: Guided paradigm tour and live English / Simplified Chinese switching without reloading or losing unsaved drafts.
