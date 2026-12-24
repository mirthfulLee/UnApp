# Data & View Separation (`Dataset` + `Binding` Channel)

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](DATASETS.zh-CN.md)

UnApp separates **ViewSpec** (interface declarations), **Dataset** (controlled business data snapshots), **DataBinding** (node/slot references to datasets), and **ViewState** (ephemeral local interaction state) across `Mini`, `Flow`, and `Discover` tasks.

## Four-Layer Architecture

1. **ViewSpec (`src/ui/protocol.ts`, `src/ui/archetypes.ts`, `src/services/contracts.ts`)**: Pure, side-effect-free UI declarations (`StudioSpec`, `ArchetypeSelection`, `PatchOp`, `FlowSurface`). Declares layout, fields, metrics, and controlled node names only.
2. **Dataset (`src/ui/datasets.ts`, `src/data/store.ts`)**: Structured snapshots keyed by controlled `datasetId` (`local:records`, `mcp:mail:invites`, `mcp:calendar:events`, `mcp:map:compare`, `mcp:road:driving`, `mcp:files:table`, `discover:live:*`, `discover:mock:*`). Each `DatasetRecord` carries:
   - `datasetId`, `source`, `schema` (structural summary), `revision` (monotonically increasing integer), `status` (`idle` | `loading` | `ready` | `error` | `revoked`), `updatedAt`, optional `readKey`, optional `requiredCapability`, `data`, and optional `error`.
3. **DataBinding (`src/ui/datasets.ts`)**: Pure declarative links (`bindingId`, `nodeId`, `slot`, `datasetId`, optional `fieldMap`, optional `readKey`, `refreshable`, `requiredCapability`). Views subscribe to bound datasets without embedding business rows.
4. **ViewState (`extractViewState`)**: Pure local UI controls (filters, search query, sort order, active month, threshold override, selection, drafts, shopping basket/compare). Updating a dataset never remounts sibling controls or drops user drafts.

## Independent Hydration, Local Fault Tolerance & Immediate Revocation

- **Independent Hydration (`src/data/channel.ts`)**: `StudioView`, `FlowBoard`, and `Explorer` consume datasets via `DataBinding`. Transitioning one dataset (`idle → loading → ready`) updates only its bound section while preserving drafts, filters, and input focus across other sections.
- **Local Fault Tolerance (`failDataset`)**: When a refresh fails (`error`), the previous snapshot is retained **only** if the request matches the same `readKey` and the dataset is not `revoked`. A localized error and retry control appear in that bound block without breaking other healthy datasets.
- **Immediate Revocation Clearing (`revokeCapabilityInWorkspace`)**: Revoking or disconnecting an MCP service (`mail`, `calendar`, `map`, `files`, `road`) immediately transitions every dependent `Dataset` across the workspace to `status: "revoked"`, increments `revision`, clears `data` and `readKey`, clears legacy mirror fields and sandboxed table HTML, and leaves confirmed calendar receipts and unrelated datasets untouched.

## Security & Permission Red Lines

- **Zero Data in View Declarations**: `assertPureViewSpec` and `parsePureIntent` (`src/ui/datasets.ts`, `src/protocol.ts`, `src/intents.ts`, `bridge/codex.ts`) reject any `design`, `archetype`, `patch`, `compose`, or `DataBinding` payload that embeds business rows/data keys, grants MCP capabilities, bypasses `readKey` consent, or specifies direct write mutations.
- **Host-Controlled I/O & Two-Phase Writes**: All real reads (`host.invoke`, `lookup`), grants/revocations, and write confirmations (`preview` + one-time `token` + `confirm` / `saveRow`) remain exclusively under host control.
- **Zero-Leakage Caches & Lossless Migration**: `scenes.migrate` invokes `migrateWorkspaceDatasets` idempotently on both `personal-agent.workspace.1` and scoped non-default PA workspaces to migrate legacy tasks, pins, history, and preferences without data loss. Neither `templates.2` nor `semantic.1` ever stores `Dataset` payloads.
