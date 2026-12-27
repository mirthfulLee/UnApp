# Changelog

All notable changes to **UnApp** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Added
- **Mobile Custom Desktop Links, Multi-Host Profiles & 3-Layer Connection Matching Verification (`src/desktopLinkClient.ts`, `src/companionCrypto.ts`, `bridge/mobileCompanion.ts`, `bridge/http.ts`, `bridge/preview.ts`, `src/MobilePairingGate.tsx`, `src/MobileCompanionSettings.tsx`)**:
  - Added smart desktop link parsing (`normalizeDesktopLinkInput`) supporting custom HTTPS domains, Tailscale addresses, IPv4/IPv6 `host:port`, `?pair=<ticket>` URL extraction, and HTTPS mixed-content guidance, plus persisted `SavedDesktopLink` multi-host profiles and unified cross-origin REST + SSE `apiFetch` routing with `Authorization: Bearer <token>` injection.
  - Added strict cross-host workspace isolation (`StorageController.resetForHostSwitch({ remoteAuthoritative: true })`) so connecting, switching, or disconnecting desktop hosts resets local sync cursors and hydrates authoritatively from the target desktop's SQLite state without ever overwriting another host.
  - Added controlled companion CORS (`OPTIONS` preflight + `Authorization` header support) while strictly enforcing desktop-host-only & anti-CSRF guards (`403`) on all host management endpoints, plus optional `externalUrl` custom-domain QR generation in desktop settings.
  - Added 3-layer connection matching verification: (1) persistent unambiguous 4-character Host ID (`hostTag`) & `unapp-companion-v1` challenge probe (`GET /api/companion/challenge`); (2) 4-digit bidirectional desktop match confirmation (`POST /api/companion/match/request` → live desktop approval card `decide` → private `pollToken` one-time claim), alongside 6-digit pairing codes / QR tickets, and unattended Remote Connection Key one-time challenge-response verification powered by a zero-dependency pure-TypeScript SHA-256 / HMAC-SHA256 implementation (`src/companionCrypto.ts`) that works identically over plain HTTP LAN and HTTPS origins; (3) per-IP and global brute-force lockout cooldowns plus selective revocation of key-paired devices when modifying or clearing the Remote Connection Key.
- **Unified Cross-Platform Installable Desktop App (macOS & Windows) & Dual-Platform CI Release Workflow (`desktop/`, `bridge/desktopServer.ts`, `scripts/bundle-desktop-server.mjs`, `scripts/generate-desktop-icons.mjs`, `.github/workflows/desktop-release.yml`)**:
  - Isolated the desktop shell cleanly inside `desktop/` (`appId: ai.unapp.desktop`, `productName: UnApp`) using Electron's embedded Node runtime (native `node:sqlite`) and `esbuild`-bundled `server.mjs` + `mcp-server.mjs` + `dist/` so macOS (`.app`/`.dmg`/`.zip`) and Windows (`Setup.exe` NSIS installer & `Portable.exe`) end users need zero pre-installed Node.js while root `npm ci` and fast offline CI stay lightweight.
  - Added the testable **Attach-or-Spawn** `DesktopHostCoordinator` (`desktop/hostCoordinator.mjs`) that seamlessly attaches to an existing healthy local UnApp host (e.g., macOS `com.unapp.local` LaunchAgent) without port conflicts or accidental daemon shutdown, or spawns the embedded server with cross-platform data directory defaults (`~/.config/unapp` on macOS/Linux; `%APPDATA%\UnApp` or existing `~/.config/unapp` on Windows) and clean process-tree teardown on Quit.
  - Added macOS Menu Bar & Windows System Tray background keep-alive (Open UnApp, New PApp, Mobile Companion…, Quit UnApp), native edit/navigation menus (`⌘[`/`⌘]`), native `.html` snapshot save dialogs, strict `contextIsolation`/`sandbox` security, and an `http:`/`https:` external-link protocol whitelist.
  - Added automated multi-size icon generation (`desktop/build/icon.icns`, pure-Node multi-size PNG-in-ICO `desktop/build/icon.ico`, `icon.png`, `tray.png`, `trayTemplate.png`), root scripts (`npm run desktop:bundle`, `npm run desktop:mac`, `npm run desktop:win`), and `.github/workflows/desktop-release.yml` for parallel `macos-latest` and `windows-latest` installer builds.
- **Cross-Platform Host Env & On-Demand Mobile Companion Pairing (`bridge/crossPlatformEnv.ts`, `bridge/mobileCompanion.ts`, `bridge/qrSvg.ts`, `src/MobileCompanionSettings.tsx`, `src/MobilePairingGate.tsx`, `public/manifest.webmanifest`)**:
  - Added macOS/Windows GUI `PATH` enrichment, Windows `PATHEXT` CLI resolution, cross-platform path authorization boundaries, and virtual-bridge-filtered LAN/Tailscale address discovery.
  - Added zero-restart `DynamicCompanionServer` (off by default; on-demand `0.0.0.0:<port>` toggle in **Settings → Mobile Companion**), short-lived 6-digit code & pure-offline SVG QR pairing with 5-attempt lockout, `0600` SHA-256 device session tokens, desktop-host-only admin enforcement, and PWA manifest/icon assets.

### Changed
- **Official Simplified Chinese Naming「轻应用」for `PApp` Across Chinese UI & Documentation**:
  - Adopted **`轻应用`** as the official Simplified Chinese name for **`PApp`** across all Simplified Chinese (`zh` / `zh-CN`) user-facing UI touchpoints (sidebar creation & empty states, context menus, top-right surface menu, `⌘K` command palette, delete confirmation dialogs, building stage, settings, standalone `.html` share footer, and bridge streaming status labels) while keeping English UI strings on **`PApp` / `PApps`** and keeping all code/protocol/storage/DOM identifiers unchanged.
  - Updated `README.zh-CN.md` and `docs/*.zh-CN.md` to introduce **`轻应用（PApp，Personal Agent App）`** consistently in conceptual overviews and use **`轻应用`** idiomatically throughout Chinese prose, tables, headings, and shortcut guides.
- **Clean-Slate Workspace Schema v2, Server-Authoritative SQLite Sync & Hot-Reload Resilience (`src/model.ts`, `src/storage/index.ts`, `bridge/workspaceDb.ts`, `src/ErrorBoundary.tsx`, `src/main.tsx`, `src/leafletMap.ts`)**:
  - Upgraded persisted workspace storage to **Workspace Schema v2** (`UNAPP_WORKSPACE_SCHEMA_VERSION = 2`) with a clean zero-task Welcome Screen on fresh start and workspace reset (`blankWorkspace()`), moving prototype fixture builders into `src/demoFixtures.ts`.
  - Enforced server-authoritative SQLite hydration (`StorageController.connectAndHydrate()`) so fresh browser contexts read existing partitioned SQLite state instead of overwriting it, and added deterministic canonical digest deduplication (`computeSaveDigest`) to skip redundant `PUT /api/workspace/state` writes.
  - Removed the obsolete manual browser-to-SQLite migration path (`src/storage/migrate.ts`, `POST /api/workspace/migrate`, and the Settings migration button), legacy bookmark compatibility shims (pure Snapshot-only schema and `data-snapshot-*` attributes), the legacy `<ConnectionsContent>` / `connectorGuides` block in Settings → Service Market, and the redundant above-composer `Conversation` button (`src/Transcript.tsx`).
  - Added `vite:preloadError` guarded one-shot chunk recovery in `src/main.tsx` and inline bilingual `ErrorBoundary` guards (`src/ErrorBoundary.tsx`) around root, main PApp stage, and lazy overlays.
  - Extracted the shared Leaflet lifecycle hook (`src/leafletMap.ts`) across `Navigation.tsx` and `CrossAppBriefing.tsx`, lazy-loaded templates/semantic cache, aligned Welcome Screen footer to a clean 2-row layout (3 starter prompts + single centered **Explore examples** action), fixed Settings single-tab active highlight sync, and trimmed the main entry bundle to ~428 kB.

### Added
- **Intra-PApp Multi-Page Router, Dedicated Sub-Screens & Native Back / Forward Shortcuts (`src/pappRouter.ts`, `src/PAppRouteBar.tsx`, `src/CrossAppBriefingScreens.tsx`, `src/ui/navigation.ts`)**:
  - Added a unified per-`PApp` (and per-pane in Split View) Back / Forward route history stack (`pushPAppRoute`, `goBackPAppRoute`, `goForwardPAppRoute`, `jumpToPAppBreadcrumb`) preserving filter, sort, shortlist, and scroll state across every transition.
  - Upgraded `CrossAppBriefing` from bottom-appended inline detail/route panels to true full-stage multi-page routing (`Home → Detail → Route / Reader / Compare`) with a sleek auto-hiding top route bar (`←`, `→`, and clickable multi-level breadcrumbs).
  - Extended `StudioView`, `StudioOverlays`, `AppDrilldownViews` (`shop`, `web`, `mail`), and `Navigation` (`nav`) to share full Back and Forward history parity through the same unified route controller.
  - Rebound **Previous screen / 上一个界面** and **Next screen / 下一个界面** in the Command Palette (`⌘K`) and keyboard shortcuts to intra-`PApp` Back / Forward (`⌘[` / `⌘]` on macOS, `Alt+←` / `Alt+→` cross-platform, plus mouse back/forward buttons inside the PApp stage), showing clear disabled states when at history boundaries, and removed the obsolete `Close & archive` (`⌥⇧X`) command from the Command Palette.
  - Extended Dual-Actor `pappState.activeRoute` (`screen`, `title`, `itemId`, `breadcrumbs`, `canGoBack`, `canGoForward`) and declarative `pappActions` (`open_detail`, `plan_route`, `open_compare`, `navigate_route`, `go_back`, `go_forward`) so the PA can route screens directly inside the active `PApp` while preserving user Back / Forward history.
- **Desktop Right-Edge Turn & Color-Coded Snapshot Scrubber Rail & Role-Free Clean History (`src/PAppTimelineRail.tsx`, `src/TranscriptModal.tsx`)**:
  - Added a lazy-loaded desktop (`> 720px`) right-edge vertical scrubber rail on active `PApp` panes (both primary and Split View) distinguishing ordinary turns (compact grey ticks) from named **Snapshots** (emerald ticks for user snapshots, amber ticks for PA auto-snapshots).
  - Hovering or scrubbing ticks opens a portaled, viewport-clamped floating preview card (`z-index: 1450`) showing adjacent turns and bold user intent paired with soft muted PA outcome copy—with zero `"You"` / `"PA"` speaker header labels—plus 1-click **Preview**, **Save snapshot**, **Fork**, and **Return to latest** actions.
  - Updated `TranscriptModal` to drop redundant `"You"` / `"PA"` speaker headers in favor of high-contrast prompt + soft response block typography with correlated Snapshot badges.
- **Agent Backend Usage & Subscription Quota Dashboard (`bridge/agentUsage.ts`, `src/AgentUsagePanel.tsx`, `src/RuntimeSettingsPanel.tsx`, `src/WindowAgentPickerPopover.tsx`)**:
  - Added read-only, privacy-scrubbed `GET /api/agents/usage?range=today|7d|30d&refresh=0|1` combining live zero-inference subscription quota probes (with deduplicated non-blocking background warm-up and 5-minute caching for Antigravity, plus Codex & Claude local transcript summaries) and a `0600` local universal UnApp usage ledger.
  - Added the lazy-loaded **Usage / 用量** dashboard under **Settings → Usage**, a 1-click bottom-left PA Rail **Usage** button, and compact live quota pills + `"View usage…"` shortcut inside the Composer assistant picker.
- **Usage-Frequency & New-Signal Gated PA Self-Evolution (`src/evolutionGate.ts`, `src/reflection.ts`, `src/harness/ledger.ts`)**:
  - Added a 3-gate automatic consolidation policy across Soul reflection and Harness evolution requiring active recent usage (`>= 6` completed turns or `>= 3` distinct PApps in 72h) and meaningful unconsolidated evidence since the last cycle, performing a 0-token silent skip during sparse usage while keeping manual triggers unrestricted.
- **Snapshots, PA Proactive Auto-Snapshots, 0ms Live `PApp` Building Stage & Dual-Mode Multi-Turn Morphing (`src/pappMorphCore.ts`, `src/pappEvolution.ts`, `src/PAppBuildingStage.tsx`, `src/optimisticPApp.ts`)**:
  - Standardized **`Snapshot / 快照`** across PApp history and added PA proactive auto-snapshots (`snapshotSource: "pa"`) whenever a follow-up prompt morphs a `PApp` into a new phase, complete with clickable provenance pills.
  - Added 0ms optimistic `PApp` shell transition from the blank welcome screen with a lazy-loaded live building stage, elapsed timer, stage streaming, `2.5s` SSE progress heartbeats, and in-place Stop / Retry controls.
- **Unified Right-Click Context Menus (`PApp` & `PA` Rail), Mandatory Delete Confirmation & Overlay `z-index` Isolation (`src/SidebarContextMenus.tsx`, `src/DeleteConfirmModal.tsx`, `src/identity.ts`, `bridge/workspaceDb.ts`)**:
  - Replaced exposed sidebar delete buttons with a single trailing `⋯` button and matching right-click (`onContextMenu`) portaled context menu for every `PApp` (**Pin/Unpin**, **Rename…**, **Snapshots…**, **Conversation log…**, **Fork PApp**, **Open in split view**, **Delete PApp…**), plus a mandatory **Delete Confirmation Modal** guarding all `PApp` and `PA` deletions.
  - Added right-click context menus on outer PA Rail avatars supporting **Edit PA…** (including non-active PAs), **Pause / Resume PA** (immediately aborting in-flight generations, suspending background Pinned refreshes & reflection, and surfacing a 1-click inline **Resume PA** bar in the composer while keeping existing PApps interactive), and confirmed **Delete PA…** with full SQLite (`DELETE /api/workspace/state`) and browser workspace cleanup.
  - De-cluttered the inner sidebar by removing batch `Recent` clear, header `^/v` switcher arrows (keeping keyboard shortcuts intact), duplicate top-left PA avatar, and the misplaced bottom-left `History` button (moving **Conversation log** cleanly into both the PApp top-right `⋯` menu and sidebar context menu).
  - Isolated Leaflet maps inside `z-index: 0; isolation: isolate;` and unified the global overlay `z-index` ladder so modals, drawers, delete confirmations, and portaled menus always layer cleanly above interactive maps.
- **Dual-Actor Interactive `PApp` Paradigm (`src/pappContract.ts`, `bridge/pappLlmSchemas.ts`, `src/CrossAppBriefing.tsx`)**:
  - Established the **`UnApp → PA → PApp`** conceptual triad across UI touchpoints (`+ New PApp` / `+ 新建 PApp`, surface menus, `⌘K` palette, standalone `.html` share footer badge) and bilingual documentation.
  - Added tour-guide/lead-gen and SEO spam filtering, active-agent LLM semantic curation with concise micro-copy guardrails and post-curation city-bounded geolocation, progressive-disclosure interactive `PApp` views (`Cards ⇄ Map ⇄ Shortlist` + Detail Drawer + `uiChoices` preference sync), and bi-directional `pappState` + 10 declarative `pappActions` so User and PA co-operate on live PApps together.
- **Safe `PApp` Deletion & SQLite Empty-State Persistence (`src/workspace.ts`, `src/useRequests.ts`, `src/storage/index.ts`, `src/App.tsx`, `src/SurfaceActionMenu.tsx`)**:
  - Added **Delete PApp** in the sidebar `⋯` / right-click menu and top-right `⋯` menu (with Split View safety and mandatory confirmation modal).
  - Added immediate in-flight request abort and queue purging on deletion, cascade cleanup of datasets/ephemeral caches, and hydrated empty-state SQLite persistence (`shouldPersistWorkspaceToServer`) so deleting the very last PApp never resurrects on browser reload.
- **Cross-App Multi-Hop Research & Unified Briefing Surface (`bridge/crossAppResearch.ts`, `src/CrossAppBriefing.tsx`)**:
  - Added multi-hop intent decomposition and associative cross-app enrichment (combining landmark weather geocoding, high-signal bilingual/social guide search, and map proximity matching) to deliver unified, answer-first briefings.
  - Added the lazy-loaded `CrossAppBriefing` synthesis surface featuring live weather context, fused recommendation cards, interactive map pins with zero-token driving/cycling/walking route planning, an inline ad-free guide reader, and lightweight source attribution.

### Changed
- **Viewport-Adaptive Composer Popovers & Compact Assistant Dropdown (`src/WindowAgentPicker.tsx`, `src/popoverPosition.ts`, `src/Composer.tsx`, `src/composer.css`)**:
  - Portaled the unified assistant/model/thinking-effort popover with dynamic viewport collision clamping (automatic upward/downward flip, `max-height` bounds, horizontal clamping, and live recalculation on resize, scroll, and content changes) and added matching viewport collision clamping to the Composer folder picker.
  - Replaced multi-row wrapping assistant pills with a compact single-row dropdown control and scrollable listbox with keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`), cleanly scaling to setups with 10+ enabled assistants alongside a balanced thinking-effort grid.
- **Minimalist Surface & Composer UI (`src/SurfaceActionMenu.tsx`, `src/WindowAgentPicker.tsx`, `src/Composer.tsx`)**:
  - Collapsed the top-right surface action strip into a single borderless icon button (`⋯`) with a grouped popover menu (Pin, Snapshots & history, Conversation log, Fork, Split view submenu, Share, Rename, Close, Delete).
  - Merged the per-window AI assistant, model, and thinking-effort selectors into one compact pill button and unified upward/downward popover (auto-hiding effort controls when unsupported).
  - Removed the redundant New line button (`Shift + Enter` inserts newlines and auto-grows; `Enter` submits with IME composition protection) and streamlined Attach and Folder into clean icon-only buttons with a removable linked-folder chip above the composer.
- **Official Static App Icons in Service Market (`public/plugin-icons/`, `src/ServiceStorePanel.tsx`)**:
  - Replaced generated monogram badges for all 26 built-in service plugins and 5 universal email presets (QQ, 163, Gmail, Outlook, iCloud) with crisp local static official app icons under `public/plugin-icons/` (`<= 8 KB` each, `< 150 KB` total, zero JS bundle growth).

### Added
- **Permanent Snapshots, Bounded Checkpoints & Multi-Granularity Fork (`src/checkpoints.ts`, `src/BookmarkHistoryModal.tsx`)**:
  - Automatically captures up to 12 rolling lightweight checkpoints per view while permanently protecting every named snapshot and PA auto-snapshot from eviction.
  - Added lossless snapshot preview banners (with one-click return to latest, fork from snapshot, and split-view compare), a compact snapshot capsule strip, `Cmd/Ctrl + K` global cross-window snapshot search, and a lazy-loaded **Snapshots & History** manager.
  - Added multi-granularity deep-clone **Fork** (from current view, any history step, or any named snapshot — plus **Fork in split view**) preserving datasets, UI filters/sorts, sliced turns, and per-window `{ agentId, modelId, effort, localDir }` with anti-collision branch naming and clickable provenance links.
- **Main Canvas Side-by-Side Split View**:
  - Added dual-pane **Split View** on desktop/tablet (`> 720px`) with independent per-pane interaction (including multi-level drill-down), focus tracking so the bottom composer follows the active pane, a draggable width resizer, swap/close controls, and graceful degradation to a compact **Left / Right** tab switcher on narrow mobile viewports (`<= 720px`, zero horizontal overflow at `390px`).
- **One-Click Sanitized Standalone Interactive `.html` Share (`src/shareSnapshot.ts`)**:
  - Added a lazy-loaded single-file `.html` snapshot exporter with zero external dependencies and full offline interactivity (live keyword search, category filtering, sorting, card/table switch, and Level-2 detail view with `< Back to list`).
  - Strictly strips local filesystem paths, `localDir`, agent/model settings, conversation prompts, tokens/cookies, internal connector configs, and unsafe URI schemes while escaping embedded JSON against script breakout / XSS.
- **Native Multi-Level Drill-Down Views & Zero-Token Enrichment (`src/AppDrilldownViews.tsx`, `src/Navigation.tsx`, `src/pluginClient.ts`)**:
  - Added zero-token multi-level drill-down across Shopping (cards wall → specs/pros-cons detail → 2–4 item comparison matrix), Interactive Maps (persistent Leaflet map pins → place details & live weather → same-map driving/cycling/walking route polylines), ad-free Article Reader, read-only IMAP Mail Reader, and universal `StudioView` row drill-down.
- **7-Category Service Market (26+ Plugins), Authorized Local Folder Sandboxes & Prefix-Stable Prompt Optimizer**:
  - Added the lazy-loaded **Service Market** (`src/ServiceStorePanel.tsx`, `bridge/servicePlugins.ts`, `bridge/pluginDrivers/*`) spanning 7 categories and 26+ built-in global/regional plugins (including pure TLS read-only IMAP mail and custom service plugins) with dual entry points on the PA rail and Settings.
  - Added authorized multi-folder read-only `localDir` management and per-window composer folder picker so local agents can read whitelisted directories natively inside read-only sandboxes.
  - Added prefix-stable prompt optimization (`bridge/promptOptimizer.ts`) reducing multi-turn repeated system-prompt token overhead by up to `91.6%`.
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
