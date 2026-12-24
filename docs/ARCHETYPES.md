# Classic App Archetypes (`Archetype + Delta`) & Pure UI Protocol

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](ARCHETYPES.zh-CN.md)

UnApp implements Level 1 (**L1: Classic App Archetype + Delta**) of the four-tier interface generation ladder on top of a pure, side-effect-free component and capability protocol.

## Architecture

- **Pure UI Protocol (`src/ui/protocol.ts`)**: Defines catalog metadata, controlled block/step registries, capability/permission manifests, `studioSpec`/`studioDefinition`, `patchOp`, and `archetypeSelection` schemas with zero React, storage, i18n, or workspace side effects. `src/componentRegistry.ts` preserves backwards-compatible re-exports.
- **Service Contracts vs. Flow State (`src/services/contracts.ts` & `src/services.ts`)**: Separates pure MCP tool/surface schemas from workspace flow state and orchestration while keeping legacy `src/services.ts` imports intact.
- **Versioned Archetype Library (`src/ui/archetypes.ts` & `src/blueprints.ts`)**: Unifies existing `progress` and `budget` templates with six vendor-neutral classic app archetypes (**8 v1 archetypes total**):
  - **`inbox` (v1)**: Status/category filter tabs, list/table view, master-detail summary pane, and one-click triage actions (presets: `general`, `mail`, `github`, `support`, `messages`).
  - **`board` (v1)**: Status-grouped Kanban columns with instant toggle to flat table view, priority/owner filters, metrics, and one-click status transitions (presets: `general`, `issues`, `project`, `research`).
  - **`explore` (v1)**: Multi-dimensional filters, quick price/score sort bar, card/table comparison grid, shortlist quick-toggle, metrics, and target budget summary (presets: `general`, `products`, `oss`, `hotels`).
  - **`schedule` (v1)**: Day/week timeline grouping, automatic time-slot overlap conflict detection, status/category tabs, and a controlled detail drawer with agenda, attendees, and rescheduling hints (presets: `general`, `daily`, `weekly`, `meeting`, `sprint`).
  - **`doc` (v1)**: Strict zero-XSS declarative Markdown/section reader (zero `dangerouslySetInnerHTML`), outline TOC navigation, `DirtyStateTracker`-protected local annotation drafts, plain-text/Markdown copy, and controlled `local-files` two-phase confirmed export (`create_draft` / `append_note`) (presets: `general`, `markdown`, `spec`, `notes`, `brief`).
  - **`chart` (v1)**: Zero-dependency pure inline SVG bar chart, line/trend chart with target reference, grouped KPI cards, dimension filter & sort toggles, interactive data table view, and click-to-inspect detail drawer (presets: `general`, `kpi`, `trend`, `revenue`, `metrics`).
- **Lazy Daily Surface Bundle (`src/StudioDailyViews.tsx`)**: Renders `schedule`, `doc`, and `chart` inside an on-demand lazy chunk to keep the main entry bundle lean and zero-warning.
- **Zero-Persistence Multimodal Drop-to-Archetype (`src/attachments.ts`)**: Dragging `.md`/`.txt` into the Composer routes locally to `doc` and dragging `.csv`/`.tsv`/metrics `.json` routes locally to `chart` via an in-memory ephemeral dataset store — zero attachment bytes or base64 ever enter `localStorage`, `sessionStorage`, or SQLite.

## `Archetype + Delta` Protocol & Safety

When an intent matches a classic interactive mental model, models or local routing emit a compact `archetype` intent instead of assembling an entire open-ended `design` JSON tree:

```json
{
  "action": "archetype",
  "archetype": {
    "id": "inbox",
    "version": 1,
    "title": null,
    "params": {
      "preset": "github",
      "layout": "table",
      "chart": null,
      "ceiling": null,
      "density": "compact",
      "fieldLabels": []
    },
    "delta": [{ "op": "addFilter", "field": "priority" }]
  }
}
```

- **Strict Validation**: Every `archetype + delta` payload is checked by `archetypeSelection`, `studioPatch` (`0–8` ordered ops), `studioDefinition`, and `studioNodes` (`local` capability only). Unknown nodes, unsupported versions, incompatible presets/ceilings, unauthorized capabilities, or attempts to inject/mutate business records are rejected atomically.
- **Safe Fallback**: Invalid deltas never mutate live workspace state; unmatched intents fall back smoothly to the open-ended `design` path.
- **Full Synergy**: Compiled archetype apps work natively with `studioPatch` incremental edits, `undoPatch`, `uiChoices` global/scene appearance preferences, `Pin` persistence, and zero-PII recipe caching (`templates.2`).

## Payload & Token Savings

Measured across 6 representative `inbox`, `board`, and `explore` scenarios (including customized multi-op deltas), `Archetype + Delta` reduces payload bytes and estimated tokens by **75.2%–85.3%** (average **81.5%** in English, **81.7%** in Chinese) compared to equivalent full `design` JSON.
