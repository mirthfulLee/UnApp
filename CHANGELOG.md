# Changelog

All notable changes to **UnApp** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Added
- **Universal ACP Subscriptions Provider (`acp`)**: First-class `ModelProvider` built on the official Apache-2.0 `@agentclientprotocol/sdk` (`bridge/acp.ts`, `bridge/acpRegistry.ts`, `bridge/providers/acp.ts`) with strict read-only isolation (`fs: { readTextFile: false, writeTextFile: false }`, `terminal: false`, unconditional fail-closed `session/request_permission` denial, empty `mkdtemp` cwd, pruned env, and `session/cancel` + process-group `SIGKILL` on abort).
- **14 Curated Official ACP Presets + Local Detection & Claude CLI Fallback**: Offline local binary probing (zero network calls, zero implicit `npx`/`uvx` downloads) covering `claude-acp` (with seamless sandboxed local `claude -p --output-format stream-json --verbose --tools ""` fallback), `antigravity-acp`, `codex-acp`, `cursor`, `grok-build`, `muse-code`, `opencode`, `minimax-code`, `amp-acp`, `qwen-code`, `codebuddy-code`, `kimi-code`, `gemini`, and `github-copilot-cli`, plus controlled custom ACP commands in **Settings → Runtime & connectors**.

### Documentation & Repository Governance
- Refreshed bilingual `README.md` and `README.zh-CN.md` with clearer architecture diagrams, paradigm comparisons, and quick-start flows.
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
