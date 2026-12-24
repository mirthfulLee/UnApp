# Multi-Viewport Adaptive Rendering & Viewport Preferences

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](RESPONSIVE.zh-CN.md)

UnApp generates a single device-independent semantic `ViewSpec` (classic archetypes + declarative navigation + `Dataset` bindings) and adapts its presentation automatically across **Desktop**, **Tablet**, and **Mobile** viewports — without re-generating separate UIs per device or spending extra model tokens.

---

## 1. Viewport Tiers & Pure Presentation Resolver

[`src/ui/responsive.ts`](../src/ui/responsive.ts) defines three standard breakpoints and a pure, side-effect-free resolver `resolveAdaptivePresentation(viewport, archetypeId, requestedLayout, overlayKind)`, while [`src/useViewport.ts`](../src/useViewport.ts) tracks `matchMedia` / window resize / container resize and exposes `data-viewport="desktop|tablet|mobile"` on the app root (`.shell`), `Studio` (`.studio`), and document root.

| Viewport Tier | Width Range | `inbox` | `table` | `board` | `schedule` | `doc` | `chart` | Overlays | `filters` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Desktop** | `>= 1024px` | Split master-detail (`split`) | Full multi-column table (`table`) | Multi-column horizontal lanes (`columns`) | Multi-day columns + single-day toggle (`multi-day`) | 3-pane Outline + Reader + Annotations (`three-pane`) | Side-by-side KPIs + wide SVG chart (`split-kpi`) | Centered Modal / Right Drawer / Confirm | Horizontal inline bar (`inline`) |
| **Tablet** | `640px – 1023px` | Full list + click opens controlled right `drawer` | Compact column table (`compact-table`) | Adaptive 2-column compact lanes (`compact-columns`) | Day-picker strip + single-day timeline (`single-day`) | Collapsible outline drawer + reader (`drawer-outline`) | Compact 2-col KPI grid + SVG/table (`compact-grid`) | Centered Modal / Right Drawer / Confirm | Compact wrapping bar (`compact-wrap`) |
| **Mobile** | `< 640px` | Full list + click pushes full-page `detail` sub-view (`subview`) | Stacked summary cards with field labels (`stacked-cards`) | Top status tab switcher + single-column lane (`status-tabs`) | Single-day switching stream + bottom-sheet detail (`day-stream`) | Top outline toggle + zero-overflow reading stream (`stacked-outline`) | Stacked KPIs + Bar/Trend/Table toggle (`stacked-toggle`) | Bottom Sheet with drag handle & independent scroll (`bottom-sheet`) | Compact filter trigger button (active count badge) + bottom filter & sort drawer (`drawer-trigger`) |

### Zero-Remount Dynamic Resize & Overflow Safety
- Resizing the same app from **Desktop → Mobile → Desktop** preserves the exact `.studio` and `.stMainSurface` DOM instances without remounting, retaining search queries, active filters, form drafts, and bound `Dataset` records.
- On Mobile (`390×844` and narrow widths down to `320px`), core workspaces, classic archetypes, forms, and overlays enforce zero page-level horizontal overflow (`document.documentElement.scrollWidth <= window.innerWidth + 1`).

---

## 2. Per-Viewport `uiChoices` Preferences

[`src/uiChoices.ts`](../src/uiChoices.ts) and [`src/UiChoices.tsx`](../src/UiChoices.tsx) separate global default layout (`table` / `cards`) and density (`compact` / `comfortable`) by device tier while preserving full backward compatibility with legacy global defaults:

- **Tier isolation**: Updating defaults on Mobile writes to `byViewport.mobile` and never overwrites Desktop defaults (`defaults`), and vice versa. Tablet preferences live in `byViewport.tablet` and fall back to global `defaults` until customized.
- **Lossless legacy compatibility**: Existing saved `uiChoices` payloads without `byViewport` parse without migration errors and act as the base fallback.
- **SQLite persistence**: Because the full `uiChoices` object (including `byViewport`) is persisted via [`src/storage/`](../src/storage/index.ts) into `node:sqlite` (`bridge/workspaceDb.ts`), clearing `localStorage` and reloading restores Desktop and Mobile tiers independently.
- **Bilingual tier indicator**: The Settings preference panel displays the currently active device tier (`Desktop` / `Tablet` / `Mobile` or `桌面端` / `平板端` / `手机端`).

---

## 3. Lightweight `viewport` Request Context Hint

[`src/intents.ts`](../src/intents.ts), [`src/protocol.ts`](../src/protocol.ts), [`bridge/http.ts`](../bridge/http.ts), [`bridge/codex.ts`](../bridge/codex.ts), and `bridge/providers/*` (`openaiCompatible.ts`, `demoStream.ts`) accept an optional read-only `viewport?: "desktop" | "tablet" | "mobile"` field in intent and stream requests:

- **Backward compatible**: Legacy requests omitting `viewport` continue to pass strict schema validation; arbitrary invalid strings are rejected.
- **Single cross-device `ViewSpec`**: When an open-ended creation starts from `mobile`, model rules and the offline `demo-stream` provider choose a more concise initial field/metric set and compact first-screen card layout — while still emitting one standard device-independent `ViewSpec` that expands naturally when pinned and opened on Desktop, and can be refined anytime via incremental patches.

---

## 4. Verification

- Unit tests: `tests/responsive.test.ts` (breakpoints, 5 adaptive presentation mappings, per-viewport `uiChoices` isolation & legacy migration, `viewport` protocol validation & `demo-stream` hint behavior).
- Offline multi-viewport Playwright E2E: `tests/responsive.spec.ts` across `1280×800`, `820×1180`, and `390×844` covering all 5 component adaptations, dynamic resize zero-remount, SQLite per-viewport preference recovery, and mobile `viewport` streaming creation pinned and opened on Desktop.
