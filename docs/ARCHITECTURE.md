# UnApp Architecture Overview

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](ARCHITECTURE.zh-CN.md)

UnApp is structured around the **`UnApp → PA → PApp`** conceptual triad — **UnApp** (the unified host runtime) hosts isolated **PA**s (Personal Agents), and each PA generates and co-operates **PApps** (*Personal Agent Apps*) alongside the user. Underneath, UnApp is a minimal, zero-telemetry **MIT-licensed Core runtime** paired with pluggable **Extensions**, a lightweight React **AG-UI runtime**, a multi-provider streaming bridge, a host-enforced **MCP Host**, an AES-256-GCM **Encrypted Session Vault**, and an async **StorageAdapter** backed by browser storage or Node 24's built-in **SQLite** database.

---

## 0. The `UnApp → PA → PApp` Dual-Actor Paradigm

| Layer | Role | Lifecycle & Isolation |
| --- | --- | --- |
| **`UnApp`** | Unified host runtime & local-first workspace | Owns the security kernel, service plugins, managed MCP host, and partitioned SQLite storage |
| **`PA`** | Personal Agent in the outer rail | Isolated per `paId` partition with independent PApps, memory, avatar, pause/resume state, and preferences |
| **`PApp`** | Personal Agent App generated & co-operated by both User and PA | Answer-first progressive interactive micro-app (Scenario Quick-Picks Bento, visual comparison cards with quantitative specs & multi-dimension score bars, full-stage Detail/Route/Reader/Compare screens) with 0ms concurrent live building stage, two-tier same-backend multi-PApp concurrency, bi-directional `pappState` + declarative `pappActions`, dual-mode multi-turn morphing, permanent Snapshots & PA auto-snapshots, fork, split view, standalone `.html` share, and right-click context menus with confirmed deletion |

In the **Dual-Actor Interactive PApp** loop, the user directly manipulates filters, sort order, shortlists, map routes, and detail drawers at zero token cost, while `surfaceContext` projects a bounded, sanitized `pappState` to the PA so follow-up prompts can issue declarative `pappActions` that actuate the live PApp without overwriting user selections.

---

## 1. Core vs. Extensions Boundary

```mermaid
flowchart LR
    subgraph Core["UnApp Core (MIT · Boots Standalone via ?extensions=none)"]
        UI["Pure UI Protocols<br/>protocol · archetypes · datasets<br/>stream · navigation · responsive"]
        Data["Dataset Store &<br/>DataBinding Channel"]
        AGUI["Lightweight AG-UI Runtime<br/>@ag-ui/client + rxjs"]
        Storage["Async StorageAdapter<br/>Browser / SQLite"]
    end

    subgraph Bridge["Loopback Bridge (bridge/)"]
        Providers["Unified Agent Catalog & Bridge<br/>ACP · Codex app-server · Claude<br/>AG-UI · OpenAI-Compatible · Demo"]
        Host["Managed MCP Host<br/>Read-Only + 2-Phase Write Gate"]
        Vault["AES-256-GCM Vault &<br/>Fail-Closed Auth Gate"]
        DB["node:sqlite Workspace DB<br/>Optimistic Concurrency"]
    end

    subgraph Extensions["Pluggable Extensions (src/extensions/)"]
        Soul["soul<br/>Memory · Scenes · Reflection"]
        MultiPA["multi-pa<br/>Directory · Delegation · Inbox"]
        Harness["harness-evolution<br/>L1/L2 Rules · Shadow Replay"]
    end

    UI --> Data
    Data --> AGUI
    AGUI --> Storage
    AGUI --> Bridge
    Storage --> DB
    Core -. "Typed ExtensionRegistry Hooks" .-> Extensions
```

### Pure Core Startup Gate
Core boots independently with **zero extensions (`[]`)** using:
- URL query parameter: `?extensions=none` (or selective modes like `?extensions=soul`, `?extensions=multi-pa`, `?extensions=harness-evolution`; defaults to all built-ins).
- Runtime override: `window.__UNAPP_EXTENSIONS__ = []` (or `["soul"]`).
- Programmatic registry: `createExtensionRegistry([])` passed to `new LocalAgent(state, registry)`.

When an extension is disabled:
- **Without `soul`**: outbound requests omit personal context projection, feedback utterances are not routed into Soul memory, background reflection stays off, and `PersonalCenter` / `Scene library` slots stay unmounted. Core `uiChoices` defaults keep working.
- **Without `multi-pa`**: outbound routing stays `"solo"`, `@PA` delegation syntax is not intercepted, and the PA switcher, `TeamPanel`, `DecisionBoard`, and coordination hints stay unmounted.
- **Without `harness-evolution`**: structural trace capture, L1/L2 harness routing/navigation overrides, and the lazy-loaded `HarnessPanel` stay unmounted. See [HARNESS_EVOLUTION.md](HARNESS_EVOLUTION.md).
- Intent-first home, all **8 classic archetypes** (`progress`, `budget`, `inbox`, `board`, `explore`, `schedule`, `doc`, `chart`), streaming Op Patch, multi-view navigation, responsive rendering, MCP connectors, Pin persistence, and semantic cache remain 100% operational.

---

## 2. Four-Level Resolution Ladder & Protocol Boundaries

UnApp resolves user intents through four progressive tiers — staying local and instant whenever possible and enforcing pure declarative protocols at every step:

| Tier | Mechanism | Typical Latency / Savings | Key Modules |
| --- | --- | --- | --- |
| **L0 · Local Fast Path** | Deterministic templates, bilingual int8 semantic cache, and local incremental patches (`studioPatch`) | `~20 ms`, zero model tokens | `src/templates.ts`, `src/semanticCache.ts`, `src/studioPatch.ts` |
| **L1 · Classic Archetypes + Delta** | Compiles versioned `Archetype + Delta` onto 8 familiar v1 app skeletons | `-81.5%` payload vs. full JSON | `src/ui/protocol.ts`, `src/ui/archetypes.ts`, `src/StudioDailyViews.tsx` |
| **L2 · Streaming Op Patch** | Frame-by-frame SSE UI ops onto an isolated provisional tree with `DirtyStateTracker` protection | `firstOpMs ~61 ms` offline | `src/ui/stream.ts`, `bridge/providers/*` |
| **L3 · Multi-View & Dynamic Slots** | Named sub-views, controlled Radix overlays (`modal`/`drawer`/`confirm`), and abort-on-close sub-surface streaming | Instant local hydration + on-demand stream | `src/ui/navigation.ts`, `src/StudioOverlays.tsx`, `src/SubSurfaceStream.tsx` |

### Protocol Invariants (Zero-Trust Rendering)
- **Data-View Separation**: `ViewSpec`, `Archetype`, `DataBinding`, `NavigationConfig`, and `StreamOp` payloads never embed business rows, grant permissions, or bypass host confirmation ([DATASETS.md](DATASETS.md)).
- **Immutable Security Kernel**: All schemas reject prototype pollution, inline JS/HTML/event handlers, unsafe URL schemes, and single-step write directives ([SECURITY.md](../SECURITY.md)).
- **Single Cross-Device Spec**: One semantic `ViewSpec` adapts automatically across Desktop, Tablet, and Mobile viewports without remounting or re-prompting ([RESPONSIVE.md](RESPONSIVE.md)).

---

## 3. Lightweight MIT AG-UI Runtime

[`src/runtime/agentContext.tsx`](../src/runtime/agentContext.tsx) implements a zero-telemetry React context layer directly on MIT-licensed `@ag-ui/client` + `@ag-ui/core` and Apache-2.0 `rxjs`:

- `<AgentProvider agents={...} agentId="personal">` registers `AbstractAgent` instances in React context.
- `useAgent({ agentId, throttleMs })` subscribes to `onStateChanged`, `onMessagesChanged`, and run-lifecycle events (`onRunInitialized`, `onRunStartedEvent`, `onRunFinishedEvent`, `onRunFailed`, `onRunFinalized`), exposing `{ agent, state, isRunning, isReady }` with clean unmount disposal.
- Zero third-party telemetry beacons, enterprise banners, or unused transitive bundles, keeping the full production build around `~1.3 MB` with zero `>500 kB` chunk warnings.

---

## 4. Multi-Provider Bridge, MCP Host & Encrypted Vault

Server-side bridge modules in `bridge/` run behind loopback and optional multi-device personal authentication (`bridge/accessAuth.ts`):

- **Unified Agent Catalog, Model Discovery, Prefix-Stable Prompt Optimizer & Streaming Bridge (`bridge/providers/catalog.ts`, `bridge/modelCatalog.ts`, `bridge/promptOptimizer.ts`, `bridge/sandboxRunner.ts`)**: Single deduplicated registry of 18 real production backends across **Local Subscription Agents** (15 unique agents: Antigravity via `agy acp` primary, Codex via native `codex app-server` incremental streaming, Claude Code via ACP / read-only `claude` CLI, plus 12 curated ACP agents) and **Protocol Endpoints** (`openai-compatible`, standalone `ag-ui` via MIT `@ag-ui/antigravity`, `acp-custom`), paired with zero-inference per-agent model & effort discovery (`GET /api/agents/models?agentId=<id>`), prefix-stable prompt caching (`-91.6%` multi-turn repeated context overhead), read-only `localDir` sandboxes, and full `{ agentId, modelId, effort, localDir }` passthrough. Shares a unified read-only subprocess sandbox (`bridge/sandboxRunner.ts`) and `AcpLaunchSpec` + `AcpDialect` layer (`bridge/acpDialect.ts`). An internal `demo-stream` stub is gated behind `UNAPP_ENABLE_TEST_DEMO=1` for automated offline tests only. Configured live via `/api/runtime/settings` (`~/.config/unapp/runtime.json`, `0600`) with automatic lossless migration from legacy configs. See [STREAMING.md](STREAMING.md).
- **Service Plugin Host, Cross-App Research, Agent Usage & Managed MCP Host (`bridge/servicePlugins.ts`, `bridge/pluginDrivers/*`, `bridge/crossAppResearch.ts`, `bridge/agentUsage.ts`, `bridge/host.ts`)**: Hosts 7 everyday categories and 26+ built-in global/regional service plugins (Search, Shopping, Maps & Travel, News & Knowledge, pure TLS read-only IMAP Mail, Productivity, Custom plugins) with SSRF protection, zero-token detail/route enrichment, multi-hop cross-app research curation, and privacy-scrubbed subscription quota/usage tracking (`GET /api/agents/usage`), alongside stdio MCP connectors (`local-files`, `github`, and sample workflow services), Google OAuth + PKCE (`/api/google`), offline mock (`/api/mock-google`), and optional HTTPS Streamable HTTP overrides. Every write requires host-enforced two-phase confirmation (`write_preview` → `confirm`). See [MCP_CONNECTORS.md](MCP_CONNECTORS.md).
- **Encrypted Session Vault (`bridge/sessionVault.ts`)**: Encrypts granted MCP capabilities and Google OAuth tokens with Node.js native AES-256-GCM (`~/.config/unapp/vault.enc.json`, `0600`). One-time write tokens are never persisted. See [DEPLOYMENT.md](DEPLOYMENT.md).
- **Cross-Platform Desktop Shell & On-Demand Mobile Companion (`desktop/`, `bridge/desktopServer.ts`, `bridge/crossPlatformEnv.ts`, `bridge/mobileCompanion.ts`, `bridge/qrSvg.ts`)**: Packages UnApp into installable macOS (`.app`/`.dmg`) and Windows (`Setup.exe`/Portable) apps powered by Electron's embedded Node (`node:sqlite`) runtime with Attach-or-Spawn local port coordination (`desktop/hostCoordinator.mjs`), Menu Bar / System Tray background keep-alive, and a zero-restart dynamic Mobile Companion listener (`0.0.0.0:<port>`, off by default) featuring 6-digit / pure-offline SVG QR pairing and `0600` SHA-256 device session tokens. See [DEPLOYMENT.md](DEPLOYMENT.md).

---

## 5. Async `StorageAdapter` & Partitioned SQLite Persistence

[`src/storage/adapter.ts`](../src/storage/adapter.ts) defines the async `StorageAdapter` interface unifying workspace snapshots, `uiChoices`, datasets, and optional harness ledgers:

| Implementation | Module | Behavior |
| --- | --- | --- |
| `BrowserStorageAdapter` | `src/storage/browser.ts` | Synchronous `localStorage` fallback/offline adapter; preserves 100% compatibility with browser-only usage and unit tests. |
| `ServerStorageAdapter` | `src/storage/server.ts` | Loopback `/api/workspace/*` client with serialized writes, optimistic concurrency (`expectedVersion`), and graceful fallback to `BrowserStorageAdapter` on `404` or network errors. |

### Server SQLite Database & Schema v2 Sync (`bridge/workspaceDb.ts`, `src/storage/index.ts`)
- **Driver**: Node.js 24 built-in `node:sqlite` (`DatabaseSync`), independent from the sample MCP calendar database.
- **Default path**: `~/.local/share/unapp/workspace.sqlite` (override with `UNAPP_WORKSPACE_DB=/path/to/file.sqlite` for isolated tests or deployments; macOS LaunchAgent pins `~/.config/unapp/workspace.sqlite`).
- **Partition primary key**: **`(scope_id, pa_id, workspace_key)`** — isolates PApps, Pinned views, records, legacy scenes, `uiChoices`, `datasets`, and `harness_json` across scopes and PAs.
- **Workspace Schema v2 (`UNAPP_WORKSPACE_SCHEMA_VERSION = 2`)**: Fresh profiles and workspace resets start on a clean, zero-task Welcome Screen (`blankWorkspace()`). Both `boot()` and `WorkspaceDatabase.readState()` detect incompatible pre-v2 workspace records and cleanly reset them to empty v2.
- **Server-Authoritative Hydration & Dirty-Check Auto-Save**: On startup (`StorageController.connectAndHydrate()`), if SQLite holds a valid persisted partition (`exists === true && version > 0`) for an unhydrated session, server state is authoritative so fresh browser contexts never overwrite server data. Canonical digest deduplication (`computeSaveDigest`) skips redundant `PUT /api/workspace/state` writes when serialized payloads are unchanged.
- **Optimistic Concurrency Control**: `PUT /api/workspace/state` checks `expectedVersion` inside a `BEGIN IMMEDIATE` transaction; mismatches return HTTP `409 Conflict` with `{ error: "conflict", currentVersion, updatedAt, state }`.
- **HTTP Endpoints**:
  - `GET /api/workspace/status` — health & activation status (`200 OK`)
  - `GET /api/workspace/state` — read partitioned v2 snapshot, `uiChoices`, `datasets`, `harness`, `version`
  - `PUT /api/workspace/state` — optimistic-locked write (`200 OK` or `409 Conflict`)
  - `DELETE /api/workspace/state` — remove a deleted PA's partitioned workspace state
  - `POST /api/workspace/mode` — toggle SQLite persistence per scope

### Secret & Transient Data Redline
- **Persisted in SQLite**: PA-scoped v2 workspace state (PApps, Pinned views, snapshots, records, scenes, datasets), `uiChoices`, and optional `harness` ledger.
- **Rebuilt locally**: volatile caches (`templates.2`, `semantic.1`) remain local and rebuild on demand.
- **Strictly forbidden (never written to SQLite)**: OAuth tokens, cookies, API keys, MCP temporary grants, one-time write preview tokens, memory-only attachments, and `sessionStorage` transient queues (`outbox.1`, `preparing.1`).

---

## 6. Five-Minute Codebase Map

| Directory / File | Ownership |
| --- | --- |
| `src/ui/` | Pure side-effect-free protocol modules (`protocol.ts`, `archetypes.ts`, `datasets.ts`, `stream.ts`, `navigation.ts`, `responsive.ts`, `guards.ts`). |
| `src/data/` | Dataset state store (`store.ts`) and reactive `DataBinding` event bus (`channel.ts`). |
| `src/runtime/` | Lightweight MIT AG-UI React provider & hooks (`agentContext.tsx`, `agentSubscription.ts`). |
| `src/storage/` | Async `StorageAdapter` contract, `BrowserStorageAdapter`, `ServerStorageAdapter`, and `StorageController` (server-authoritative hydration & digest dirty-check auto-save). |
| `src/extensions/` | `ExtensionRegistry` plus built-in `soul`, `multi-pa`, and `harness-evolution` extensions. |
| `src/harness/` | Declarative L1/L2 `HarnessSurfaceSpec`, Immutable Security Kernel, structural trace buffer, and offline Shadow Replay ledger. |
| `src/StudioView.tsx`, `src/StudioDailyViews.tsx`, `src/StudioOverlays.tsx`, `src/AppDrilldownViews.tsx` | Core malleable micro-app renderer, lazy daily archetypes (`schedule`/`doc`/`chart`), Radix overlays, and zero-token native multi-level drill-down views (`shop`/`web`/`mail`). |
| `src/CrossAppBriefing.tsx`, `src/PAppComponentBlocks.tsx`, `src/pappMedia.ts`, `src/CrossAppMapCanvas.tsx`, `src/mapLabelLayout.ts`, `src/CrossAppBriefingScreens.tsx`, `src/pappRouter.ts`, `src/PAppRouteBar.tsx`, `src/leafletMap.ts` | Dual-Actor interactive `PApp` briefing surface, lazy-loaded 8-block visual component library + 5 mood palettes + 5 topologies + 8 SVG motif covers, cross-origin signed media URL resolver, deterministic 4-way map label collision avoidance & trackpad/touch pinch-zoom Leaflet hook, dedicated full-stage sub-screens (`detail`/`route`/`reader`/`compare`), and unified intra-`PApp` Back/Forward router. |
| `src/PAppBuildingStage.tsx`, `src/PAppTimelineRail.tsx`, `src/pappEvolution.ts`, `src/evolutionGate.ts`, `src/SidebarContextMenus.tsx` | 0ms optimistic live building stage, desktop right-edge turn & color-coded Snapshot scrubber rail, cross-phase morphing, 3-gate usage-frequency self-evolution policy, and unified `PApp`/`PA` right-click context menus. |
| `src/checkpoints.ts`, `src/BookmarkHistoryModal.tsx`, `src/shareSnapshot.ts`, `src/ServiceStorePanel.tsx`, `src/AgentUsagePanel.tsx`, `src/ErrorBoundary.tsx` | Bounded checkpoints, pure Snapshot & PA auto-snapshot manager, multi-granularity Fork, lazy standalone `.html` share exporter, 7-category Service Market UI, live subscription Usage & Quota dashboard, and inline bilingual error boundaries (paired with `vite:preloadError` recovery in `src/main.tsx`). |
| `src/attachments.ts`, `src/surfaceContext.ts`, `src/pinnedRefresh.ts` | Memory-only multimodal attachments, bounded active surface context (`pappState`), and visibility-gated pinned refresh. |
| `bridge/servicePlugins.ts`, `bridge/pluginDrivers/`, `bridge/crossAppResearch.ts`, `bridge/agentUsage.ts`, `bridge/promptOptimizer.ts` | 7-category 26+ service plugin host & drivers (search, shopping, travel, pure TLS read-only IMAP, HTML reader), multi-hop cross-app research & curation pipeline, read-only subscription quota probes & `0600` usage ledger, and prefix-stable prompt optimizer. |
| `bridge/providers/`, `bridge/sandboxRunner.ts`, `bridge/codexAppServer.ts`, `bridge/acp*.ts`, `bridge/sessionContext.ts` | Unified agent catalog (`catalog.ts`), shared read-only subprocess sandbox (`sandboxRunner.ts`), per-PApp warm session pools & graceful re-hydration (`codexAppServer.ts`, `acp.ts`, `sessionContext.ts`), `AcpLaunchSpec` + `AcpDialect` (`acpDialect.ts`, `acpRegistry.ts`), standalone `ag-ui` (`agUi.ts`), `openaiCompatible.ts`, `demoStream.ts`, and resilient Markdown/JSON coercion (`streamOps.ts`). |
| `bridge/host.ts`, `bridge/localFiles.ts`, `bridge/githubMcp.ts` | Managed MCP Host, two-phase write confirmation, and `local-files` / `github` connectors. |
| `bridge/workspaceDb.ts`, `bridge/sessionVault.ts`, `bridge/accessAuth.ts`, `bridge/runtimeConfig.ts` | Schema v2 SQLite persistence, AES-256-GCM encrypted vault, fail-closed multi-device auth, and `0600` runtime config. |
| `bridge/crossPlatformEnv.ts`, `bridge/mobileCompanion.ts`, `bridge/qrSvg.ts`, `bridge/desktopServer.ts` | Cross-platform desktop CLI `PATH` & LAN/Tailscale discovery, dynamic on-demand Mobile Companion server + SHA-256 device sessions, pure-offline SVG QR encoder, and standalone desktop HTTP server entrypoint. |
| `desktop/`, `scripts/bundle-desktop-server.mjs`, `scripts/generate-desktop-icons.mjs` | Isolated Electron desktop shell (`ai.unapp.desktop`), Attach-or-Spawn `DesktopHostCoordinator`, macOS/Windows icons (`icon.icns`, `icon.ico`, tray templates), and `esbuild` desktop server bundler. |
| `scripts/macos-service.mjs`, `deploy/` | Zero-hardcoded-path macOS LaunchAgent CLI & template, plus Linux/WSL systemd unit. |
| `tests/` | Offline Node unit tests (`*.test.ts`) and deterministic Playwright browser regressions (`*.spec.ts`). |
