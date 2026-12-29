# UnApp Architecture Overview

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](ARCHITECTURE.zh-CN.md)

UnApp is an intent-first **Personal Agent (`PA`)** workspace paired with an adaptive interactive canvas powered by **OpenUI Lang 1.0** (`thesysdev/openui`, MIT) and the **Minimum Sufficient UI** principle. Underneath, UnApp is a minimal, zero-telemetry **MIT-licensed Core runtime** paired with pluggable **Extensions**, a lightweight React **AG-UI runtime**, a multi-provider streaming bridge, a host-enforced **MCP Host**, an AES-256-GCM **Encrypted Session Vault**, and an async **StorageAdapter** backed by browser storage or Node 24's built-in **SQLite** database (Schema v3).

---

## 0. Personal Agent (`PA`) & OpenUI Adaptive Canvas

| Layer | Role | Lifecycle & Isolation |
| --- | --- | --- |
| **`UnApp`** | Unified host runtime & local-first personal workspace | Owns the security kernel, service plugins, managed MCP host, and partitioned SQLite storage (Schema v3) |
| **`PA`** | Personal Agent in the outer rail | Isolated per `paId` partition with independent tasks, memory, avatar, pause/resume state, and preferences |
| **Adaptive Canvas (`CanvasTask`)** | Intent-matched interactive canvas rendered via OpenUI Lang 1.0 or direct Markdown | Applies **Minimum Sufficient UI**: clean direct Markdown when text/code suffices; streaming OpenUI Lang components across **Narrative**, **Visual Decision** (`ScenarioPicks`, `ComparisonArena`, `SpatialMap`, `Chart`, `DataTable`, `Timeline`), **Editable/Stateful** (`Checklist`, `DraftEditor`, reactive `$var` controls), and **Action, Approval & Deliverables** (`TaskProgress`, `TaskStep`, `ActionConfirmCard`, `ActionField`, `ComputerUseViewport`, `DeliverableCard`, `DeliverableGroup`, plus policy-gated `Mutation(...)`) layers with multi-turn `mergeStatements` diffs, optional Living Canvas Auto-Updates & Condition Watchers, secondary Detail/Compare/Route/Reader screens, two-tier same-backend concurrency (with non-starving slot release while waiting for human approval), single-list top-pinning, session history preview, opt-in Snapshots/Fork, split view, content-aware portable exports (`.html`, `.md`, `.pdf`, `.xlsx`, `.csv`, `.pptx`), and confirmed deletion with 5-second Undo |

In every task, you interact directly with filters, dimension sort pills, map pins, checklists, reactive sliders, and secondary detail/compare views at zero token cost, while follow-up prompts send bounded `openuiContext` / `surfaceContext` so your PA updates the live canvas incrementally via `mergeStatements` without wiping user state.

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
| **L2 · Streaming Op Patch & Dual-Mode OpenUI Evolution** | Frame-by-frame SSE UI ops (`DirtyStateTracker`) and explicit dual-mode OpenUI Lang streaming (`# mode: patch` in-place statement merging vs. `# mode: redraw` clean-slate clear-and-stream via `canvas_mode` SSE, directive stripping, and stale `$var` reset) | `firstOpMs ~61 ms` offline | `src/ui/stream.ts`, `src/openui/modeDirective.ts`, `src/openui/runtime.ts`, `bridge/providers/*` |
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
- **3-Tier Personal Agent Execution Engine, Living Canvas Routines & Multi-Format Document/Deliverable Pipeline (`bridge/executionPolicy.ts`, `bridge/taskRunner.ts`, `bridge/routineScheduler.ts`, `bridge/documentIngest.ts`, `bridge/deliverables.ts`, `bridge/zipArchive.ts`, `bridge/preview.ts`)**: Unseals safe Personal Agent actions with graduated **3-Tier guardrails** — **Tier 0 (`auto`)** for read/research queries and unattended living-canvas routine checks, **Tier 1 (`scoped`)** for optional non-overwriting new draft or deliverable creation inside user-linked folders (controlled in **Settings → General → Execution & Safety**, default OFF), **Tier 2 (`confirm`)** mandatory human approval via inline `ActionConfirmCard` for existing-file modifications, renames, external GitHub/webhook mutations, and extensible `computer_use.*` hooks, plus hard-blocked **deny** redlines on sensitive paths (`.ssh`, `.gnupg`, `.aws`, `.env*`, `vault.key`, `vault.enc.json`, `companion-devices.json`), path traversal, symlinks, and unauthenticated origins. `RoutineScheduler` runs IANA-timezone schedules and condition watchers with a two-tier No-Op Delta Gate and `/api/routines/events` SSE notifications; `documentIngest` and `deliverables` provide zero-dependency `.pdf`/`.docx`/`.xlsx`/`.pptx`/`.csv` ingestion and portable export generation (`/api/documents/ingest`, `/api/deliverables/*`) with XXE and zip-bomb caps. `TaskExecutionRegistry` manages multi-step milestone runs (`running` / `waiting_approval` / `paused` / `completed` / `cancelled` / `failed`) over `/api/tasks/*` and SSE (`task_step`, `task_approval_required`, `task_status`), releasing `BridgeConcurrencyScheduler` slots immediately while suspended so human approvals never starve concurrent tasks, and keeping one-time cryptographic `proposalId` tokens strictly in memory.
- **Encrypted Session Vault (`bridge/sessionVault.ts`)**: Encrypts granted MCP capabilities and Google OAuth tokens with Node.js native AES-256-GCM (`~/.config/unapp/vault.enc.json`, `0600`). One-time write tokens are never persisted. See [DEPLOYMENT.md](DEPLOYMENT.md).
- **Cross-Platform Desktop Shell & On-Demand Mobile Companion (`desktop/`, `bridge/desktopServer.ts`, `bridge/crossPlatformEnv.ts`, `bridge/mobileCompanion.ts`, `bridge/qrSvg.ts`)**: Packages UnApp into installable macOS (`.app`/`.dmg`) and Windows (`Setup.exe`/Portable) apps powered by Electron's embedded Node (`node:sqlite`) runtime with Attach-or-Spawn local port coordination (`desktop/hostCoordinator.mjs`), Menu Bar / System Tray background keep-alive, and a zero-restart dynamic Mobile Companion listener (`0.0.0.0:<port>`, off by default) featuring 6-digit / pure-offline SVG QR pairing and `0600` SHA-256 device session tokens. See [DEPLOYMENT.md](DEPLOYMENT.md).

---

## 5. Async `StorageAdapter` & Partitioned SQLite Persistence

[`src/storage/adapter.ts`](../src/storage/adapter.ts) defines the async `StorageAdapter` interface unifying workspace snapshots, `uiChoices`, datasets, and optional harness ledgers:

| Implementation | Module | Behavior |
| --- | --- | --- |
| `BrowserStorageAdapter` | `src/storage/browser.ts` | Synchronous `localStorage` fallback/offline adapter; preserves 100% compatibility with browser-only usage and unit tests. |
| `ServerStorageAdapter` | `src/storage/server.ts` | Loopback `/api/workspace/*` client with serialized writes, optimistic concurrency (`expectedVersion`), and graceful fallback to `BrowserStorageAdapter` on `404` or network errors. |

### Server SQLite Database & Schema v3 Sync (`bridge/workspaceDb.ts`, `src/storage/index.ts`)
- **Driver**: Node.js 24 built-in `node:sqlite` (`DatabaseSync`), independent from the sample MCP calendar database.
- **Default path**: `~/.local/share/unapp/workspace.sqlite` (override with `UNAPP_WORKSPACE_DB=/path/to/file.sqlite` for isolated tests or deployments; macOS LaunchAgent pins `~/.config/unapp/workspace.sqlite`).
- **Partition primary key**: **`(scope_id, pa_id, workspace_key)`** — isolates tasks, pinned items, records, legacy scenes, `uiChoices`, `datasets`, and `harness_json` across scopes and PAs.
- **Workspace Schema v3 (`UNAPP_WORKSPACE_SCHEMA_VERSION = 3`)**: Fresh profiles and workspace resets start on a clean, zero-task Welcome Screen (`blankWorkspace()`). Both `boot()` and `WorkspaceDatabase.readState()` detect incompatible pre-v3 workspace records and cleanly reset them to empty v3.
- **Server-Authoritative Hydration & Dirty-Check Auto-Save**: On startup (`StorageController.connectAndHydrate()`), if SQLite holds a valid persisted partition (`exists === true && version > 0`) for an unhydrated session, server state is authoritative so fresh browser contexts never overwrite server data. Canonical digest deduplication (`computeSaveDigest`) skips redundant `PUT /api/workspace/state` writes when serialized payloads are unchanged.
- **Optimistic Concurrency Control**: `PUT /api/workspace/state` checks `expectedVersion` inside a `BEGIN IMMEDIATE` transaction; mismatches return HTTP `409 Conflict` with `{ error: "conflict", currentVersion, updatedAt, state }`.
- **HTTP Endpoints**:
  - `GET /api/workspace/status` — health & activation status (`200 OK`)
  - `GET /api/workspace/state` — read partitioned v3 snapshot, `uiChoices`, `datasets`, `harness`, `version`
  - `PUT /api/workspace/state` — optimistic-locked write (`200 OK` or `409 Conflict`)
  - `DELETE /api/workspace/state` — remove a deleted PA's partitioned workspace state
  - `POST /api/workspace/mode` — toggle SQLite persistence per scope

### Secret & Transient Data Redline
- **Persisted in SQLite**: PA-scoped v3 workspace state (tasks, pinned items, snapshots, records, scenes, datasets), `uiChoices`, and optional `harness` ledger.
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
| `src/openui/*`, `src/taskRunnerClient.ts`, `src/pappMedia.ts`, `src/mapLabelLayout.ts`, `src/pappRouter.ts`, `src/PAppRouteBar.tsx`, `src/leafletMap.ts` | Unified OpenUI Lang 1.0 adaptive canvas (`OpenUICanvas.tsx`, isomorphic `spec.ts`, streaming `runtime.ts` + `mergeStatements`, 4-layer `library.tsx` including Layer 4 `TaskProgress` & `ActionConfirmCard` + `Mutation` bridge in `toolProvider.ts`, pure-SVG `ChartSvg.tsx`, `ComparisonArenaView.tsx`, collision-avoiding pinch-zoom `SpatialMapView.tsx`, and Secondary `detail`/`compare`/`route`/`reader` screens), safe `/api/media/image` resolver, and unified intra-canvas Back/Forward router. |
| `src/PAppBuildingStage.tsx`, `src/PAppTimelineRail.tsx`, `src/pappEvolution.ts`, `src/evolutionGate.ts`, `src/SidebarContextMenus.tsx` | 0ms optimistic live building stage, desktop right-edge turn & color-coded Snapshot scrubber rail, cross-phase morphing, 3-gate usage-frequency self-evolution policy, and unified sidebar & `PA` right-click context menus. |
| `src/checkpoints.ts`, `src/BookmarkHistoryModal.tsx`, `src/shareSnapshot.ts`, `src/ServiceStorePanel.tsx`, `src/AgentUsagePanel.tsx`, `src/ErrorBoundary.tsx` | Bounded checkpoints, pure Snapshot & PA auto-snapshot manager, multi-granularity Fork, lazy standalone `.html` share exporter, 7-category Service Market UI, live subscription Usage & Quota dashboard, and inline bilingual error boundaries (paired with `vite:preloadError` recovery in `src/main.tsx`). |
| `src/routines.ts`, `src/routinesClient.ts`, `src/RoutinePopover.tsx`, `src/deliverables.ts`, `src/deliverablesClient.ts`, `src/ShareExportModal.tsx` | Living Canvas routines & condition-watcher schemas, SSE client, lazy human-readable **Auto-update…** popover, smart content-aware export format detector (`detectCanvasExportFormats`), portable deliverable download/save-to-folder client, and lazy **Share & export** modal. |
| `src/attachments.ts`, `src/surfaceContext.ts`, `src/pinnedRefresh.ts` | Memory-only multimodal & Office/PDF attachments, bounded active surface context, and visibility-gated pinned refresh. |
| `bridge/openuiPrompt.ts`, `bridge/servicePlugins.ts`, `bridge/pluginDrivers/`, `bridge/crossAppResearch.ts`, `bridge/agentUsage.ts`, `bridge/promptOptimizer.ts` | Prefix-cache-stable OpenUI Lang 1.0 system prompt & continuation builder, 7-category 26+ service plugin host & drivers, fast evidence-only cross-app research dossier, and read-only subscription quota probes & `0600` usage ledger. |
| `bridge/providers/`, `bridge/sandboxRunner.ts`, `bridge/codexAppServer.ts`, `bridge/acp*.ts`, `bridge/sessionContext.ts` | Unified agent catalog (`catalog.ts`), shared read-only subprocess sandbox (`sandboxRunner.ts`), per-task warm session pools & graceful re-hydration (`codexAppServer.ts`, `acp.ts`, `sessionContext.ts`), `AcpLaunchSpec` + `AcpDialect` (`acpDialect.ts`, `acpRegistry.ts`), standalone `ag-ui` (`agUi.ts`), `openaiCompatible.ts`, `demoStream.ts`, and live `text_delta` + Op streaming (`streamOps.ts`). |
| `bridge/executionPolicy.ts`, `bridge/taskRunner.ts`, `bridge/routineScheduler.ts`, `bridge/documentIngest.ts`, `bridge/deliverables.ts`, `bridge/zipArchive.ts`, `bridge/computerUse/*`, `bridge/host.ts`, `bridge/localFiles.ts`, `bridge/githubMcp.ts` | 3-Tier Personal Agent execution policy, non-starving multi-step `TaskExecutionRegistry`, `RoutineScheduler` (No-Op Delta Gate + SSE), pure-TS Office/PDF document ingestion & portable `.xlsx`/`.pptx`/`.pdf`/`.md`/`.csv` deliverable store, cross-platform Accessibility-first [Computer Use](COMPUTER_USE.md) (`macosDriver.ts`, `windowsDriver.ts`, `mockDriver.ts`, ephemeral screenshot LRU, human takeover, global emergency stop, built-in MCP server), Managed MCP Host, and two-phase write confirmation. |
| `bridge/workspaceDb.ts`, `bridge/sessionVault.ts`, `bridge/accessAuth.ts`, `bridge/runtimeConfig.ts` | Schema v3 SQLite persistence, AES-256-GCM encrypted vault, fail-closed multi-device auth, and `0600` runtime config. |
| `bridge/crossPlatformEnv.ts`, `bridge/mobileCompanion.ts`, `bridge/qrSvg.ts`, `bridge/desktopServer.ts` | Cross-platform desktop CLI `PATH` & LAN/Tailscale discovery, dynamic on-demand Mobile Companion server + SHA-256 device sessions, pure-offline SVG QR encoder, and standalone desktop HTTP server entrypoint. |
| `desktop/`, `scripts/bundle-desktop-server.mjs`, `scripts/generate-desktop-icons.mjs` | Isolated Electron desktop shell (`ai.unapp.desktop`), Attach-or-Spawn `DesktopHostCoordinator`, macOS/Windows icons (`icon.icns`, `icon.ico`, tray templates), and `esbuild` desktop server bundler. |
| `scripts/macos-service.mjs`, `deploy/` | Zero-hardcoded-path macOS LaunchAgent CLI & template, plus Linux/WSL systemd unit. |
| `tests/` | Offline Node unit tests (`*.test.ts`) and deterministic Playwright browser regressions (`*.spec.ts`). |
