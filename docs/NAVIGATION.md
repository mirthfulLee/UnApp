# Multi-View Navigation, Controlled Overlays & Dynamic Sub-Surfaces

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](NAVIGATION.zh-CN.md)

UnApp PApps are not limited to a single static canvas. The unified intra-PApp router and declarative navigation layer provide **browser-style Back / Forward screen history per PApp**, **dedicated full-stage multi-page flows** (`Home → Detail → Route / Reader / Compare`), **zero-remount `ViewState` & scroll preservation**, **controlled overlays (`modal` / `drawer` / `confirm`)**, **cross-app workspace jumps with one-click return**, and **on-demand local dynamic sub-surface streaming**.

## 1. Unified Intra-PApp Back / Forward Router (`src/pappRouter.ts`, `src/PAppRouteBar.tsx`, `src/ui/navigation.ts`)

Zero React, DOM, storage, or i18n side effects in the pure router and protocol layers:

- **Per-PApp History Stack (`routeHistory` + `index`)**: Every PApp (and each pane independently inside Split View) maintains its own Back / Forward screen stack. Navigating deeper slices any stale forward tail and snapshots the outgoing screen's scroll position and filters; going **Back** (`←`, `Cmd+[`, `Alt+←`, or mouse back button) preserves forward history so **Forward** (`→`, `Cmd+]`, `Alt+→`, or mouse forward button) works immediately afterward. Clicking any breadcrumb jumps directly to that level cleanly.
- **Auto-Hiding Intra-PApp Route Bar (`src/PAppRouteBar.tsx`)**: Hidden at the root screen when no forward history exists so single-screen views stay minimal; automatically appears with `←` Back, `→` Forward, and clickable multi-level breadcrumbs whenever you navigate inside a PApp.
- **Dedicated Multi-Page Screens in Interactive PApps (`src/CrossAppBriefing.tsx`, `src/CrossAppBriefingScreens.tsx`)**:
  - **Home (`home`)**: Concise direct-answer takeaway header, compact scannable cards (clicking any card opens its Detail screen directly with zero card-face button rows), and an optional clean spatial overview map (zero portal filter bars or travel-mode buttons on overview maps).
  - **Item Detail (`detail`)**: Full-stage detail screen with structured highlights, practical info, shortlist toggle, sibling item stepper, and next-level triggers to **View Map & Route →** or **Read Source Guide →**.
  - **Route & Navigation (`route`)**: Full-width interactive Leaflet map (`isolation: isolate; z-index: 0`), zero-token driving/cycling/walking route polylines, distance/duration stat cards, and external AMap / Google Maps launch links.
  - **Guide Reader (`reader`)**: Ad-free in-app article typography view with instant excerpt fallback and external link icon.
  - **Side-by-Side Compare (`compare`)**: Structured comparison matrix for shortlisted items with 1-click jump to any item's Detail or Route screen.
- **Dual-Actor Route Co-Operation (`pappState.activeRoute` & `pappActions`)**: The PA sees the user's live `activeRoute` (`screen`, `title`, `itemId`, `breadcrumbs`, `canGoBack`, `canGoForward`) and can route directly inside the active PApp via declarative actions (`open_detail`, `plan_route`, `open_compare`, `navigate_route`, `go_back`, `go_forward`) while keeping Back/Forward history intact.
- **Named Sub-Views (`ViewDefinition` / `views`)**: Apps declare named sub-views (`main`, `detail`, `compare`, `editor`, `custom`) with layouts, controlled slot components (`detailCard`, `compareGrid`, `triageBar`, `dynamicSlot`, `actionBar`, etc.), `DataBinding` declarations, and whitelisted `actions`.
- **Whitelisted `UiAction` union**:
  - `navigate`: `{ type: "navigate", viewId, label?, params?, dynamicPrompt? }` — pushes onto the in-app `navStack`, snapshots the current `ViewState` (search, filters, month, sort order, selection, and `scrollTop`), clears stale forward entries, and renders breadcrumbs.
  - `back` / `forward`: `{ type: "back" }` / `{ type: "forward" }` — steps backward or forward across the in-app history stack while restoring each screen's exact `ViewState` and scroll position without remounting the underlying main surface.
  - `openOverlay`: `{ type: "openOverlay", kind: "modal" | "drawer" | "confirm", title, viewId?, body?, params?, confirmHostAction?, dynamicPrompt? }` — opens a controlled Radix Dialog layer without touching `navStack` or remounting the underlying main view.
  - `closeOverlay`: `{ type: "closeOverlay" }` — dismisses the active overlay cleanly (ESC, backdrop click, close button, or action).
  - `openWorkspaceTask`: `{ type: "openWorkspaceTask", targetTaskId?, targetPinName?, params? }` — jumps to another active/pinned workspace app with read-only context params (e.g., `search`, `filter_*`) and displays a top cross-app return banner to jump back to the origin app and state.
- **Streaming & Incremental Patch Integration**:
  - `src/ui/stream.ts` supports `defineView`, `defineOverlay`, and `setViewAction` stream ops under strict validation and purity red lines.
  - `src/studioPatch.ts` supports OpenAI-strict `upsertView`, `upsertOverlay`, and `setViewAction` patch ops with full `undoPatch` rollback support.

## 2. Security Red Lines

All navigation configs, views, overlays, actions, stream ops, and patch ops pass strict validation (`assertSafeNavigationPayload` + `assertPureViewSpec` + Zod `strictObject`):

1. **No Prototype Pollution**: Rejects `__proto__`, `constructor`, `prototype`, and any `Object.prototype` key at every nesting depth.
2. **No Arbitrary JS or URL Injection**: Rejects callback/script keys (`onClick`, `handler`, `callback`, `eval`, `script`, `code`, `href`, `url`, `src`, `redirect`, `innerHTML`, etc.) as well as `javascript:`, `vbscript:`, `data:`, `blob:`, `file:`, `http://`, `https://`, `//...`, and inline JS strings (`eval(...)`, `window.`, `=> {`).
3. **No Embedded Business Data or Permission Grants**: Inherits Data-View separation red lines forbidding `rows`, `data`, `items`, `payload`, `records`, `grant`, `allowWrite`, `saveRow`, `deleteRow`, etc.
4. **Host-Controlled Writes Only**: Confirm overlays **must** declare a whitelisted `confirmHostAction` (`"saveRow" | "removeRow" | "undoPatch" | "triageRow" | "mcpConfirm"`). Declarative actions can never mutate data directly or bypass host confirmation.

## 3. On-Demand Dynamic Sub-Surface Streaming (`src/SubSurfaceStream.tsx`)

- Opening a `detail` / `compare` sub-view or overlay hydrates **instantly** from local `Dataset` bindings (zero latency).
- When a view or overlay carries a `dynamicPrompt` (e.g., clicking **Expand dynamic comparison analysis** inside `explore`'s compare view or modal), an isolated local stream runs against `/api/intent/stream` (using the active backend, or the internal test stub under `UNAPP_ENABLE_TEST_DEMO=1`) inside the sub-surface slot only.
- **Zero remount & clean abort**: The outer main view never remounts. Closing the overlay or navigating back immediately aborts the `AbortController`, cancels the SSE request, ignores late frames, and **never** writes to `personal-agent.templates.2` or `personal-agent.semantic.1`.

## 4. Classic Archetype Flows (`inbox` / `board` / `explore`)

- **`inbox`**: Inline detail panel plus controlled **Detail drawer** (`drawer`), **Full view** (`detail` sub-view with breadcrumbs & Back), and controlled delete confirmation (`confirm`).
- **`board`**: Clicking a task card opens a right-hand controlled **Task detail** `drawer` with status advancement, controlled edit `modal` (`saveRow`), full view, and delete confirmation (`confirm`) while preserving board filters and scroll position.
- **`explore`**: Multi-select checkboxes with **Compare view** (`compare` sub-view) and **Compare modal** (`modal`), both offering instant `Dataset` side-by-side comparison and an offline **Expand dynamic comparison analysis** stream slot.
- **Universal Record Drill-Down & Native Zero-Token Multi-Level Apps (`src/AppDrilldownViews.tsx`, `src/Navigation.tsx`)**:
  - **Shopping (`shop`)**: Product card wall → instant 0-Token product detail (specs, pros/cons, and optional on-demand AI advice) → 2–4 item side-by-side spec comparison matrix with lossless scroll & filter restoration on Back.
  - **Interactive Maps (`nav`)**: Persistent Leaflet map shared across 3 levels — place search pins → shop/place detail + live destination weather → same-map driving/cycling/walking route polylines with map-click origin picking.
  - **Article & Read-Only Mail Readers (`web`, `mail`)**: Ad-free in-app article reader and pure TLS read-only IMAP message reader with breadcrumb return.
  - **Universal `StudioView` Row Drill-Down**: Clicking records across `StudioView` cards, tables, schedules, docs, and charts drills smoothly into structured detail views without leaving the app.
- **Main Canvas Split View & Persistence**: Any two views (or a view and one of its named snapshots) can run side by side in **Split View** with independent multi-level drill-down per pane (`<= 720px` mobile degrades cleanly to a Left/Right tab switcher). Multi-view and overlay definitions persist across Pin, browser `localStorage`, and SQLite workspace storage, and work in full under `?extensions=none` pure Core mode.
