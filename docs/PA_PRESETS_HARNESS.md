# Categorized PA Role Presets & `Harness^2` Personalization Seeds

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](PA_PRESETS_HARNESS.zh-CN.md) · [Harness Self-Evolution](HARNESS_EVOLUTION.md) · [Coding Sessions](CODING_SESSIONS.md)

UnApp lets every user spin up purpose-built **Personal Assistants (`PA`)** in seconds through a categorized role picker — while powering each role underneath with a structured **`Harness^2` Personalization Seed** (`Soul + L1 Tool Routing + L2 Canvas Recipes`) that co-evolves with your habits and stays one click away from restoring its role defaults.

---

## 1. Four-Category Role Preset System (9 Representative Roles + Custom Blank)

When clicking **+ New Assistant** in the PA rail, users see a clean, jargon-free bilingual role picker organized into 4 human-centric categories (plus a **Custom Blank** template for building from scratch):

| Category | Representative Roles | Built-In Focus & Everyday Ergonomics |
| --- | --- | --- |
| **Development** | **Full-Stack Builder** (`fullstack-builder`), **Code Reviewer & Debugger** (`reviewer-debugger`), **OSS & Tech Scout** (`oss-tech-scout`) | Persistent isolated `git-worktree` coding sub-sessions, diff-first & test-matrix reporting, read-only root-cause triage, and open-source architecture radar. |
| **Office & Productivity** | **Executive Comms** (`executive-comms`), **Doc & Deck Analyst** (`doc-deck-analyst`) | Cross-app IM & email triage with strict draft-before-send checks, calendar alignment, and PDF/Word/Excel/PPTX analysis into structured decks and KPI tables. |
| **Travel & Lifestyle** | **Trip Route Planner** (`trip-route-planner`), **Smart Shopper** (`smart-shopper`) | Verified local review screening, spatial map itineraries with weather & packing lists, and objective cross-store spec/price comparison that never triggers checkout payment. |
| **Research & Content** | **Deep Researcher** (`deep-researcher`), **Social Content Creator** (`social-content-creator`) | Multi-source cross-verified research dossiers with clear citations, plus collaborative topic brainstorming and multi-angle drafts in your own voice. |
| **Custom Blank** | **Custom Blank** (`custom-blank`) | Neutral Soul and adaptive Minimum Sufficient UI baseline with zero opinionated lock-in. |

Users can personalize the assistant's **avatar** (8 built-in cartoon avatars or custom uploaded photo), **name**, and **personality & preference notes** before creating, without seeing internal architectural terms.

---

## 2. `Harness^2` Three-Layer Personalization Seed (`Soul + L1 + L2`)

Every preset injects a deterministic, inspectable seed into the PA's isolated partition (`paId`):

1. **Soul Seed (Persona & Interaction Rhythm)**:
   - Initializes `identity`, `tone`, `principles`, `coreMission`, `densityStyle` (`compact-dense` / `balanced` / `editorial-airy`), `proactiveQuestionLevel` (`deliver-first-with-hint` / `fork-questions-only` / `draft-then-confirm`), and `preferredOutputMode`.
2. **L1 Declarative Tool & Channel Routing Policy**:
   - Configures ordered execution channels (`coding-session`, `local-files`, `service-plugins`, `agent-reach`, `im-native`, `apple-native`, `doc-parser`, `authenticated-browser`, `computer-use-hybrid`), weighted Service Market plugin affinities (`rankPluginsForPa`), preferred MCP tools (`rankToolsForPa`), and declarative `toolGuidance` / `archetypeCueRules` tagged with provenance `seed:<presetId>`.
   - **Deep Coding Session Linkage**: Engineering presets carry an explicit `codingSessionPolicy`:
     - `fullstack-builder` defaults to persistent sub-sessions (`coding_session_start` / `coding_session_send`) with `preferredWorktreeMode: "git-worktree"` and automatic test verification.
     - `reviewer-debugger` defaults to `investigateReadOnlyFirst: true`, prioritizing read-only inspection (`coding_session_inspect` / `local_files`) before proposing minimal verified fixes.
3. **L2 Declarative Canvas Skeleton & Drill-Down Recipes**:
   - Declares preferred OpenUI 4-layer components (validated against `UNAPP_COMPONENT_NAMES`), layout recipes, intra-canvas drill-down flows, `recommendedMood`, and `multiTurnEditBias` (`patch-first`, `redraw-on-phase-shift`, or `live-refresh-in-place`).

All three layers compile deterministically via `compilePaHarnessPromptFragment` into a **Prefix-Cache-friendly** prompt block (zero timestamps, zero random IDs, zero business data) automatically mounted in `bridge/openuiPrompt.ts`.

---

## 3. User Self-Evolution Overlay & One-Click Reset to Role Defaults

Role presets are **starting points, never rigid cages**:

- **Natural Precedence**: Seed ledger entries (`provenance: "seed:<presetId>"`) carry lower baseline priority (`40`) than habits learned from your real usage via Shadow Replay (`provenance: "user-evolved"`, priority `60`), so your corrections always win.
- **Surgical Forget**: Individual evolved or seed rules can be forgotten cleanly via `forgetPaHarnessEntry`, deterministically rebuilding `effectiveSpec` from remaining active entries.
- **One-Click Role Reset (Edit Mode)**: Opening **Edit Assistant** on any preset-backed PA exposes **Reset to role defaults** (`POST /api/pas/:id/reset-preset`). Confirming invokes `resetPaHarnessToPreset`, cleanly restoring the role's initial Soul, L1 routing, and L2 canvas baseline while **strictly preserving all user tasks, events, and conversation history**.

---

## 4. Immutable Security Kernel Across Every Preset

Every preset, user override, and evolved proposal is validated against `IMMUTABLE_SECURITY_KERNEL`:
- Outbound sends and social posts always draft first and require explicit `ActionConfirmCard` approval with recipient verification.
- E-commerce workflows stop before payment (`forbidAutoPayment: true`).
- Password fields, sensitive credential paths (`.ssh`, `.aws`, `.gnupg`, `.env`, `vault.key`), and CAPTCHA/login-wall bypass attempts are hard-blocked and handed off to the human user.

---

## 5. Host HTTP API Summary

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/pa-presets` | `GET` | Return bilingual category groups and jargon-free role preset cards (`?lang=en\|zh`). |
| `/api/pas` | `GET` | List persisted PA seed records in the current workspace scope. |
| `/api/pas` | `POST` | Seed a new PA (`paId`, optional `presetId`, and user overrides for `name`, `role`, `avatar`, `soul`) via `seedPaFromPreset` and persist to SQLite. |
| `/api/pas/:id` | `GET` | Inspect a PA's persisted `PaSeedRecord` and compiled `Harness^2` prompt fragment. |
| `/api/pas/:id/reset-preset` | `POST` | Restore a PA's Soul/L1/L2 seed to its originating preset baseline (`resetPaHarnessToPreset`) while preserving all tasks and events. |
| `/api/pas/:id` | `DELETE` | Remove a deleted PA's persisted seed record. |
