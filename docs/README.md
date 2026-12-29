# UnApp Documentation Index

[Back to README](../README.md) · [简体中文](README.zh-CN.md)

Welcome to the **UnApp** documentation hub. Active guides are maintained in English (`*.md`) and Simplified Chinese (`*.zh-CN.md`) and stay aligned with the current codebase.

---

## Getting Started & Daily Operations

| Guide | Summary | 中文 |
| --- | --- | --- |
| [Workspace, Pins & Shortcuts](WORKSPACE.md) | Verb-first workspace, single-list top-pinning, Session history & right-edge scrubber rail, opt-in Snapshots/Fork, Split View, standalone `.html` share, right-click menus, and keyboard shortcuts. | [工作区与快捷键](WORKSPACE.zh-CN.md) |
| [Deployment, Vault & LaunchAgent](DEPLOYMENT.md) | AES-256-GCM restart-safe vault, LAN/Tailscale multi-device auth, live pinned refresh, and macOS LaunchAgent CLI. | [部署、加密库与常驻服务](DEPLOYMENT.zh-CN.md) |

---

## Core Architecture & UI Protocols

| Guide | Summary | 中文 |
| --- | --- | --- |
| [Architecture Overview](ARCHITECTURE.md) | Personal Agent (`PA`) & OpenUI Lang 1.0 adaptive canvas, Core vs. Extensions boundary, Minimum Sufficient UI, AG-UI runtime, Schema v3 SQLite sync, and 5-minute codebase map. | [核心架构总览](ARCHITECTURE.zh-CN.md) |
| [Classic App Archetypes](ARCHETYPES.md) | Pure UI protocol, 8 versioned v1 archetypes (`progress`, `budget`, `inbox`, `board`, `explore`, `schedule`, `doc`, `chart`), `Archetype + Delta`, and drop-to-archetype routing. | [经典 App 骨架](ARCHETYPES.zh-CN.md) |
| [Data-View Separation](DATASETS.md) | Four-layer separation (`ViewSpec`, `Dataset`, `DataBinding`, `ViewState`), independent hydration, local fault tolerance, and revoke-to-clear. | [数据与视图分离](DATASETS.zh-CN.md) |
| [Streaming Op Patch & Unified Backends](STREAMING.md) | SSE Op Patch envelope, `DirtyStateTracker`, unified agent catalog (`ACP`, `codex app-server`, `claude`, `ag-ui`, `openai-compatible`), shared read-only sandbox, and lossless config migration. | [流式协议与统一后端架构](STREAMING.zh-CN.md) |
| [Multi-View Navigation & Overlays](NAVIGATION.md) | Unified intra-canvas Back/Forward router (`⌘[`/`⌘]`), dedicated multi-page screens, declarative `navStack`, controlled Radix overlays, and dynamic slots. | [多视图导航与受控覆盖层](NAVIGATION.zh-CN.md) |
| [Multi-Viewport Responsive Rendering](RESPONSIVE.md) | Desktop/Tablet/Mobile breakpoints, component adaptation matrix, zero-remount resize, per-viewport `uiChoices`, and `viewport` intent hints. | [多端自适应渲染](RESPONSIVE.zh-CN.md) |

---

## Managed MCP Connectors & Local Intelligence

| Guide | Summary | 中文 |
| --- | --- | --- |
| [Cross-App Access Architecture & Safety](APP_ACCESS.md) | Four-layer cross-app routing, MV3 companion extension & persistent login profiles, `Agent-Reach` & `@playwright/mcp` reuse, Feishu/Slack/Telegram & macOS native apps/Shortcuts, hybrid offline OCR, declarative `skills/apps/*/SKILL.md`, and 3-tier safety guardrails. | [跨 App 操控指南](APP_ACCESS.zh-CN.md) |
| [Independent Coding Agent Sessions](CODING_SESSIONS.md) | PA ↔ independent persistent Coding Agent sub-sessions (`in-place` & `git-worktree`), multi-turn same-session `send` loop, 3-tier engineering safety guardrails, built-in MCP/HTTP APIs, and adaptive `CodingSessionCard` / `CodeDiffViewer` / `TestRunSummary` canvas blocks. | [独立开发子会话指南](CODING_SESSIONS.zh-CN.md) |
| [Managed MCP Connectors](MCP_CONNECTORS.md) | 7-category 36-plugin Service Market, authorized read-only local folders, `local-files` and `github` connectors, `realpath`/symlink/secret guards, two-phase write confirmation (`write_preview` → `confirm`), and revoke-to-clear. | [受控 MCP 连接器](MCP_CONNECTORS.zh-CN.md) |
| [Cross-Platform Computer Use](COMPUTER_USE.md) | Accessibility-first background desktop control on macOS & Windows, 3-tier safety guardrails, immutable credential blacklist, automatic CAPTCHA/2FA human takeover, `Cmd/Ctrl+Shift+.` emergency stop, built-in MCP tools, and OpenUI `ComputerUseViewport`. | [跨平台电脑操控](COMPUTER_USE.zh-CN.md) |
| [Service Workflows & Custom HTTPS MCP](MCP.md) | Multi-service workflow composition, sample stdio services, live OSRM driving routes, and `~/.config/unapp/services.json` external HTTPS overrides. | [跨服务工作流与外部 MCP](MCP.zh-CN.md) |
| [Google Workspace Connector](GOOGLE.md) | Read-only Google Workspace MCP endpoints, Web OAuth + PKCE setup, minimal scopes, and session token boundaries. | [Google Workspace 只读连接器](GOOGLE.zh-CN.md) |
| [Google Offline Mock](GOOGLE-MOCK.md) | Zero-network fixture adapter (`/api/mock-google`) for deterministic testing and fault simulation. | [Google 离线 Mock](GOOGLE-MOCK.zh-CN.md) |
| [Display Preferences (`uiChoices`)](UI-CHOICES.md) | Per-viewport global defaults, similarity-based preference learning, precedence rules, and reset controls. | [界面显示偏好](UI-CHOICES.zh-CN.md) |
| [Local Semantic Cache](SEMANTIC-CACHE.md) | Zero-PII bilingual int8 embedding lookup, independent validator, scope digests, and offline benchmarks. | [本地语义缓存](SEMANTIC-CACHE.zh-CN.md) |

---

## Pluggable Extensions

| Guide | Summary | 中文 |
| --- | --- | --- |
| [Declarative Harness Self-Evolution](HARNESS_EVOLUTION.md) | L1/L2 editable harness surface, Immutable Security Kernel, structural traces, offline Shadow Replay verification, and surgical ledger rollback. | [声明式 Harness 自演化](HARNESS_EVOLUTION.zh-CN.md) |
| [PA Role Presets & `Harness^2` Seeds](PA_PRESETS_HARNESS.md) | 4-category 9-role PA preset catalog + Custom Blank, initial `Soul + L1 + L2` personalization seeds at creation, coding-session routing linkage, and continuous self-evolution overlay. | [PA 分类角色预设与 Harness^2 种子](PA_PRESETS_HARNESS.zh-CN.md) |
| [Multi-PA Collaboration](MULTI-PA.md) | Optional `multi-pa` extension: PA directory, shared style/habit defaults, daily plans, delegation inbox, and isolation limits. | [多位个人助手协作](MULTI-PA.zh-CN.md) |
| [Task Conversations](CONVERSATION.md) | Per-task message history, read-only archive inspection, and action receipts. | [任务对话记录](CONVERSATION.zh-CN.md) |

---

## Governance & Community

- [Contributing Guide](../CONTRIBUTING.md) — Prerequisites, directory boundaries, offline verification commands, and PR checklist.
- [Security Policy](../SECURITY.md) — Trust model, security invariants, and private vulnerability reporting.
- [Code of Conduct](../CODE_OF_CONDUCT.md) — Community standards and enforcement.
- [Changelog](../CHANGELOG.md) — Public release history.
- [MIT License](../LICENSE) — Licensing terms.
