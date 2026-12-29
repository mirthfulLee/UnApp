# Declarative Harness Self-Evolution (L1 + L2 & Shadow Replay Ledger)

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](HARNESS_EVOLUTION.zh-CN.md)

UnApp's **Harness Self-Evolution** extension (`id: "harness-evolution"`) enables the runtime to adapt routing cues, interface recipes, and navigation defaults from repeated user corrections—without ever modifying executable code or weakening security boundaries. Inspired by `google-research/harness2` (controlled editable surfaces, differential inheritance, and comparative shadow replay), it runs as a strictly isolated, pluggable Core extension.

---

## 1. Architecture & Core Isolation

```mermaid
flowchart TD
    U[User Interaction] --> C[UnApp Core Runtime]
    C -->|Optional Hook| EXT["harness-evolution Extension"]
    EXT --> T["Foreground Trace Collector\n(Ring Buffer <= 40, Structural Only)"]
    T --> P["Offline Propose\n(omitted-is-inherited Diff)"]
    P --> R["Isolated Shadow Replay Probe\n(In-Memory Clone + Kernel Gate)"]
    R -->|Passed: Step Reduction & 0 Regression| L["Harness Ledger\n(Active / Forgotten / Rejected)"]
    R -->|Failed: Kernel / Regression / Undo Conflict| L
    L -->|Deterministic Baseline Replay| S["Effective HarnessSurfaceSpec\n(L1 + L2 Only)"]
    S -->|Lower Priority Than Explicit Prompt & Dirty State| C
    L <-->|Partitioned by scopeId, paId, workspaceKey| DB["StorageAdapter / SQLite\n(harness_json)"]
    UI["Lazy HarnessPanel (React.lazy)"] <--> L
```

### Pure Core Guarantee
- Registered independently in [`src/extensions/builtins.ts`](../src/extensions/builtins.ts) as `id: "harness-evolution"`.
- Under **`?extensions=none`** (or `createExtensionRegistry([])`), the extension is completely unmounted: zero traces captured, zero routing overrides, zero `HarnessPanel` UI slots, and zero console errors.
- Under **`?extensions=harness-evolution`**, Harness Evolution can run standalone on top of Pure Core without `soul` or `multi-pa`.
- The review/diff/replay panel ([`src/HarnessPanel.tsx`](../src/HarnessPanel.tsx)) is code-split via `React.lazy` and accessible from **Settings**, **Personal intelligence**, or the **Command palette** (`Cmd/Ctrl+K`).

---

## 2. Declarative `HarnessSurfaceSpec` (L1 + L2 Only)

Defined in [`src/harness/surface.ts`](../src/harness/surface.ts) with zero React, DOM, or browser storage side effects. **L3 executable scripts and arbitrary code are permanently forbidden.**

### L1 — Routing & Behavioral Rules
- **`archetypeCueRules`** (max 24): natural-language trigger cues (`keywords` + optional ReDoS-safe regex subset `safePattern`) mapping to a target classic archetype (`progress`, `budget`, `inbox`, `board`, `explore`, `schedule`, `doc`, `chart`) with optional default preset, layout, density, chart toggle, and bounded `PatchOp[]` delta (validated via `compileArchetype`).
- **`toolGuidance`** (max 16): bounded, read-only tool usage hints scoped to `global`, an archetype, or a read-only connector (`local-files`, `github`, `discover`). Never grants permissions or triggers writes.
- **`routingHints`**: controlled collaboration default (`"solo" | "suggest-readonly"`) and optional read-only specialist hint. Never bypasses user authorization controls.

### L2 — Personal UI & Navigation Recipes
- **`userRecipes`** (max 24): versioned personal `Archetype + Delta` recipes strictly validated through `archetypeSelection` and `compileArchetype`.
- **`navigationDefaults`**: per-archetype default item inspection mode (`"drawer" | "detail"`), compare mode (`"view" | "modal"`), and return context preservation, validated through `assertSafeNavigationPayload`.
- **`bindingDefaults`** (max 16): controlled read-only `DataBinding` field mappings, default sort order, and default hidden fields, strictly validated through `assertPureBinding` (only `"local"`, `"local-files"`, and `"github"` read-only capabilities are permitted).

### Differential Inheritance (`omitted-is-inherited`)
Every `HarnessProposal` carries a compact `HarnessDiff` describing only added, updated, or removed items. Any omitted L1/L2 section or rule automatically inherits from the current baseline surface.

### Runtime Precedence
1. **Current explicit user instruction** (e.g. explicit `cards`/`table` layout or chart toggle in the prompt) and **in-flight user `dirty` state** ALWAYS win.
2. Active evolved L1/L2 rules apply only to defaults not explicitly overridden.

---

## 3. Immutable Security Kernel

`assertHarnessImmutableKernel` in [`src/harness/surface.ts`](../src/harness/surface.ts) hard-blocks any proposal, diff, trace, or hydrated storage payload attempting to modify or inject:

1. **MCP two-phase write confirmation** (`skipConfirm`, `autoConfirm`, `mcpGrants`, `allowWrite`, etc.)
2. **`local-files` whitelist & path traversal** (`allowedRoots`, `symlink`, `../`, `/etc/`, `~/.ssh`, `file://`)
3. **Pure View / Navigation / Binding validators** (`assertPureViewSpec`, `assertSafeNavigationPayload`, `assertPureBinding`, `disableValidation`)
4. **SQLite credentials, tokens, & transient queues** (`oauthToken`, `accessToken`, `Bearer ...`, `cookie`, `outbox`, `preparing`, `sessionQueue`)
5. **User `dirty` state protection** (`ignoreDirty`, `overrideDirty`, `bypassDirty`)
6. **L3 arbitrary code / JS / HTML / ReDoS** (`<script>`, `javascript:`, `eval(`, `new Function`, arrow/function syntax, nested regex quantifiers)
7. **Prototype pollution & embedded business data** (`__proto__`, `constructor`, `prototype`, `rows`, `records`, `emails`, `messages`)

---

## 4. Foreground Trace Capture & Offline Shadow Replay

### Zero-Overhead Structural Traces (`src/harness/trace.ts`)
- Captures user correction evidence in a bounded ring buffer (**max 40 entries**): layout switches (`cards`/`table`), incremental `studioPatch` edits, `undoPatch` reversals, `drawer`/`detail` navigation switches, and `Pin` confirmations.
- **Zero business row leakage**: strips emails, URLs, tokens, absolute paths, and long numeric IDs from intent cues, and enforces `assertZeroBusinessDataLeak` so record row contents are never stored.

### Propose → Shadow Replay Probe → Compose (`src/harness/replay.ts` & `src/harness/ledger.ts`)
- **Usage-Frequency & New-Signal Cadence (`src/evolutionGate.ts`)**: trace capture runs automatically when the extension is enabled; automatic background consolidation (shared across both Soul reflection and Harness evolution) requires all three gates before spending tokens: (1) not paused and at least **24 hours** since the last automatic cycle, (2) **active recent usage** (`>= 6` completed turns OR `>= 3` distinct tasks within the last 72 hours, excluding failed/aborted/empty turns), and (3) **meaningful unconsolidated evidence** (`>= 6` new completed turns OR `>= 3` explicit curation signals such as Pin, Snapshot, UI choice, or habit feedback since the last cycle). Below threshold, automatic cycles perform a **0-token silent skip** without advancing cooldown timestamps or clearing queues. Manual **Run Shadow Replay** / manual reflection triggers always bypass automatic gates.
- **Propose**: deterministically extracts repeated correction patterns (default `>= 2` consistent traces, ignoring patterns explicitly undone by the user) into `omitted-is-inherited` proposals with `cue`, `lesson`, `evidence`, and `diff`.
- **Shadow Replay Probe**: applies the candidate diff onto an **isolated in-memory clone** of the current surface and replays historical traces:
  1. Verifies 100% compliance with the Immutable Security Kernel and pure archetype/dataset/navigation schemas.
  2. Verifies net reduction in manual correction steps (`stepReduction > 0`, `improvedSamples > 0`) with **zero regressions** (`regressedSamples === 0`) and no conflict with user `undoPatch` traces.
  3. Rejects invalid, regressing, or non-improving proposals and logs the rejection reason without mutating the live surface.
- **Compose & Surgical Rollback (`forget`)**:
  - Accepted proposals are appended to the **Harness Ledger** (`entryId`, `createdAt`, `cue`, `lesson`, `evidence`, `diff`, `probeSummary`, `status: active | forgotten | rejected`).
  - Clicking **Forget** (`forgetHarnessEntry(state, entryId)`) marks that single entry `forgotten` and **deterministically rebuilds `effectiveSpec` from the factory baseline** across all remaining `active` entries—cleanly undoing one evolution without disturbing others.
  - One-click **Pause / Resume** and **Restore factory baseline** are also provided.

---

## 5. Partitioned SQLite Persistence

- Persisted via the async `StorageAdapter` (`loadHarness` / `saveHarness`) and `bridge/workspaceDb.ts` (`harness_json` column in `workspace_snapshots`).
- Partitioned strictly by **`(scope_id, pa_id, workspace_key)`** so PA-A and PA-B never cross-contaminate evolved rules or ledgers.
- Server-side `sanitizeHarnessPayload` strips forbidden credential/token keys and business row keys before writing; client-side `sanitizeHarnessPersistencePayload` re-validates every entry and deterministically rebuilds `effectiveSpec` on hydration.
