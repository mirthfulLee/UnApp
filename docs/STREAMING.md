# Streaming UI Op Patch & Unified Backend Architecture

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](STREAMING.zh-CN.md)

UnApp implements a unified **OpenUI Lang 1.0 + Streaming Op Patch protocol**, live **`text_delta` token streaming** with `mergeStatements` multi-turn diffs, a **provisional draft tree renderer with `dirty` interaction protection**, and a deduplicated **Unified Agent Catalog & Streaming Bridge** behind `/api/intent/stream`.

## 1. Pure Streaming Op Protocol (`src/ui/stream.ts`)

`src/ui/stream.ts` has zero React, browser storage, i18n, or workspace side effects.

Every SSE event carries a strict envelope:

```json
{
  "type": "start | op | text_delta | progress | activity_step | computer_use_live | task_step | task_approval_required | task_status | commit | abort | error",
  "runId": "run-123",
  "surfaceId": "uuid",
  "baseRevision": 0,
  "seq": 1
}
```

### Live Execution Progress, Computer Use Telemetry & Persistent Execution Trace

Before and during final content streaming, `/api/intent/stream` emits sanitized, human-readable runtime telemetry (also mirrored in `GET /api/tasks/runs` and `GET /api/computer-use/sessions` for page reload and Mobile Companion hydration):
- **`activity_step`**: structured step updates (`plan`, `research`, `file`, `tool`, `reasoning`, `action`, `computer_use`, `synthesis`) with live duration, sequential auto-completion of prior running steps when the next phase begins, concrete intermediate findings (`detail`), and 1–4 fact pills (`chips`), translated from multi-source research, `codex app-server` items, ACP `session/update` events, and host action runners with zero raw JSON or internal marker leakage (`bridge/activityTranslator.ts`, `src/liveActivity.ts`, `src/liveExecutionHelpers.ts`).
- **`computer_use_live`**: real-time desktop automation snapshots carrying window title/bounds, latest ephemeral screenshot URL, target element bounding box & action label for the visual highlight overlay, chronological verified action log, and active `pendingProposalId`.
- **`contextUsage` metering on `commit`**: every provider computes real or estimated `{ usedTokens, maxTokens, ratio, estimated? }` via `bridge/contextMeter.ts` and emits `contextUsage` on the `commit` event (and `backendSession`) so the composer right-toolbar circular **Session Context Usage Ring** updates live on every turn and persists in Schema v3 SQLite.
- **Minimum-Sufficient Docking, On-Demand Request Disclosure & Sidebar Micro-Status**: Active executions render the task title cleanly above the unified `LiveExecutionStage` card with on-demand expandable full user request disclosure for long/multi-line prompts. Fast single-step answers collapse cleanly on commit with zero trace chrome. Multi-step tasks (`>= 2` meaningful steps) or any Computer Use / approval task persist a bounded, token-stripped `executionTrace` onto the `CanvasTask` in SQLite (docked as a collapsed-by-default **Execution trace** bar on completion, auto-expanded on approval/takeover). Background running, approval-waiting, paused, and takeover tasks show a compact single-line live micro-progress subtitle beneath their title in the unified left sidebar.

### Live `text_delta` OpenUI Lang & Markdown Streaming

Every streaming backend (`codex`, `acp`, `antigravity`, `openai-compatible`, `ag-ui`) emits live `text_delta` chunks directly into the frontend OpenUI classifier (`src/openui/runtime.ts`):
- **Layer 1 (Direct Markdown)**: plain prose or code responses render progressively via `SafeMarkdown` with zero artificial card wrappers.
- **Layer 2 / 3 (OpenUI Lang 1.0)**: raw `root = ...` / `$var = ...` or fenced `openui-lang` statements stream directly into `@openuidev/react-lang`'s `<Renderer publishObservability={false} />`. On follow-up edits, `<OpenUICanvas>` stays continuously mounted beneath a compact top execution banner with zero blanking while `mergeLiveOpenUIStream` applies balanced statement-level patches in place (guarding incomplete trailing syntax lines), committing `{ openuiProgram, title, contextUsage }` on `commit` and applying incremental `mergeStatements` diffs cleanly.

### Supported Pure UI `op` Frames

- `initSkeleton`: initial title, layout, optional versioned archetype, and initial fields
- `setTitle`, `setLayout`
- `addField`, `updateField`
- `setFilters`, `addFilter`
- `addMetric`, `setChart`, `setLimit`, `setProgress`
- `setBlockVisible`, `setFieldVisible`
- `setViewState`: default search/filter/month/order/density/limit (always yields to user `dirty` state)
- `bindDataset`: pure `DataBinding` checked via `assertPureBinding` (`src/ui/datasets.ts`)
- `applyPatch`: controlled incremental `PatchOp` (`src/ui/protocol.ts`)
- `setSpec`, `setArchetype`: full validated spec/archetype wrappers for single-shot adapters

### Validation & Security Invariants

1. **Out-of-order, duplicate & stale protection**: frames with a mismatched `runId`, mismatched `surfaceId`, stale `baseRevision`, or non-increasing `seq <= lastSeq` are safely ignored without mutating the draft tree.
2. **Zero business data & zero privilege escalation**: every `op` passes `assertPureViewSpec` and `streamOpSchema` (plus `assertPureBinding` for `bindDataset`). Frames carrying embedded `rows`, `data`, `items`, `grant`, `permissions`, `allowWrite`, or direct write directives are rejected atomically.
3. **Provisional tree + atomic commit**: streaming `op` frames mutate only an isolated provisional draft projected into the UI. Neither `personal-agent.templates.2` nor `personal-agent.semantic.1` is written until a valid `commit` arrives and passes `finalizeStreamSpec`, `tree()`, `rebase()` / `commitRun()`, and workspace persistence. An `abort`, `error`, or user Stop cleans up without polluting caches.

## 2. `DirtyStateTracker` & Stable `nodeId` In-Place Merge

During progressive streaming, the provisional `Mini` surface mounts once with a pre-allocated stable `surfaceId` (`data-surface-id`) and stable block containers (`data-node-id="filters" | "metrics" | "limit" | "chart" | "records" | "form"`).

`DirtyStateTracker` records interactive UI state touched by the user mid-stream:

- `search`, `filter:<fieldId>`, `month`, `order`, `layout`, `limit`, `density`
- `selectedId` and open modal `draft:<fieldId>` form inputs

Subsequent `op` frames and the final `commit` merge in place onto the same React component instance (`key={surfaceId}`), **never unmounting the tree**, **never overwriting user `dirty` state**, and **never wiping already-hydrated `Dataset` data**.

## 3. Unified Agent Catalog & Layered Transports (`bridge/providers/catalog.ts`)

Instead of scattering duplicate entries across overlapping providers, UnApp maintains a **single authoritative catalog** (`bridge/providers/catalog.ts`) where every local subscription agent and protocol endpoint appears **exactly once**, each declaring explicit `capabilities`:

```ts
type AgentCapabilities = {
  streaming: boolean;
  jsonSchema: boolean;
  attachments: boolean;
  readOnlyIsolation: "protocol" | "sandbox" | "endpoint" | "offline";
};
```

`/api/status` returns the normalized `agents[]` list alongside `enabledAgentIds` (the user's enabled candidate pool, auto-populated from ready local backends on first run) and `defaultAgentId` (synced with legacy `activeAgentId` and `provider` / `providers` fields). Individual windows persist their own `agentId` and pass it explicitly on `/api/intent`, `/api/intent/stream`, and on-demand `SubSurfaceStream` calls, falling back smoothly to `defaultAgentId` if a candidate is later disabled or unavailable.

### Group A — Local Subscription Agents (`category: "subscription"`)

| Agent ID | Name | Driver `kind` | Primary Transport & Fallback |
| --- | --- | --- | --- |
| `antigravity` | Google Antigravity | `acp` | `agy acp --stdio --sandbox --disable-telemetry` (graceful `agy -p --output-format stream-json --sandbox` fallback if an older binary lacks `acp`) |
| `codex` | Codex | `codex` | Native `codex app-server --stdio` JSON-RPC incremental streaming (detects `codex-acp` / falls back to `codex exec` only if `app-server` is unavailable) |
| `claude` | Claude Code | `claude` | `claude-agent-acp` via ACP when installed; seamless local `claude -p --output-format stream-json --verbose --tools ""` read-only fallback |
| `cursor` | Cursor | `acp` | `cursor-agent acp` / `cursor acp` |
| `grok-build` | Grok Build | `acp` | `grok agent stdio` |
| `muse-code` | Muse Code | `acp` | `muse-code acp` |
| `opencode` | OpenCode | `acp` | `opencode acp` |
| `minimax-code` | MiniMax Code | `acp` | `mcode acp` / `minimax-code acp` |
| `mimo-code` | MiMo Code | `acp` | `mimo-code acp` / `mimo acp` (local binary only, zero auto-download) |
| `amp` | Amp | `acp` | `amp acp` |
| `qwen-code` | Qwen Code | `acp` | `qwen --acp` |
| `codebuddy-code` | CodeBuddy Code | `acp` | `codebuddy --acp` |
| `kimi-code` | Kimi Code | `acp` | `kimi acp` |
| `gemini` | Gemini CLI | `acp` | `gemini --acp` |
| `github-copilot-cli` | GitHub Copilot CLI | `acp` | `copilot --acp` |

### Group B — Protocol Endpoints (`category: "protocol"`)

| Agent ID | Name | Driver `kind` | Transport & Behavior |
| --- | --- | --- | --- |
| `openai-compatible` | OpenAI-Compatible API | `openai-compatible` | Standard `/v1/chat/completions` (`stream: true`) HTTP/SSE streaming into `StreamOpCollector`, with whole-JSON intent fallback |
| `ag-ui` | AG-UI Endpoint | `ag-ui` | Standalone MIT `@ag-ui/antigravity` (`AntigravityAgent`) HTTP SSE client (`RUN_STARTED`, `TEXT_MESSAGE_CONTENT`, `STATE_DELTA`, `STATE_SNAPSHOT`, `RUN_FINISHED`, `RUN_ERROR`) with `http(s)` validation and write-only Bearer auth |
| `acp-custom` | Custom ACP Command | `acp-custom` | User-specified local ACP binary + safe args array (shell-free `spawn`, strictly rejects shell metacharacters, `..`, and `npx`/`uvx`) |

### Automated Testing Stub (Internal Only)

The product UI and `/api/status` expose only the 18 real backends above (Groups A & B). For deterministic offline unit tests and Playwright E2E suites (including `delayMs` and fault injection such as `out_of_order`, `malicious`, `abort`, and `error`), set `UNAPP_ENABLE_TEST_DEMO=1` in the isolated test server environment to enable the internal `demo-stream` test stub. Production runs and LaunchAgent deployments never enable this flag; any legacy config referencing `demo-stream` automatically falls back to the first available real backend.

## 4. Shared Read-Only Sandbox, ACP Dialects & Codex `app-server`

### Shared Subprocess Governance (`bridge/sandboxRunner.ts`)
All local subprocess drivers (`acp`, `codex`, `claude`, and fallback CLIs) share one read-only runner enforcing:
- Fresh isolated empty `mkdtemp` working directory created per run and deleted in `finally`.
- Minimal environment allowlist (`HOME`, `PATH`, `LANG`) — UnApp API keys, OAuth tokens, `GITHUB_TOKEN`, and `UNAPP_ACCESS_TOKEN` are never forwarded.
- Process-group `SIGKILL` (`process.kill(-pid, "SIGKILL")`) on abort, timeout, or teardown — zero zombie processes.
- Output byte limits and secret-redacted, length-bounded `stderr`.

### `AcpLaunchSpec` + Thin `AcpDialect` Layer (`bridge/acpDialect.ts`, `bridge/acp.ts`)
Built directly on the official Apache-2.0 `@agentclientprotocol/sdk` (server-side only — zero frontend bundle impact):
- `initialize` advertises `{ fs: { readTextFile: false, writeTextFile: false }, terminal: false }`.
- Every inbound `session/request_permission`, `fs/*`, `terminal/*`, or `elicitation/*` request is unconditionally denied fail-closed.
- Thin dialect hooks customize launch flags (`agy acp --stdio --sandbox --disable-telemetry`), zero-quota capability probes (`agy acp --help`), error classification (auth vs. quota), and usage extraction.
- All discovery is 100% offline local path inspection — zero silent `npx`/`uvx` downloads.

### Native `codex app-server` Incremental Streaming (`bridge/codexAppServer.ts`)
Codex runs over `codex app-server --stdio` JSON-RPC 2.0 for real incremental streaming:
- Performs `initialize` → `initialized` → `thread/start` (`sandbox: "read-only"`, `approvalPolicy: "never"`, `ephemeral: true`) → `turn/start` (`sandboxPolicy: { type: "readOnly", networkAccess: false }`).
- Streams `item/agentMessage/delta` notifications directly into `StreamOpCollector` → `/api/intent/stream` SSE Op Patch (real `firstOpMs` / `firstBindMs` / `commitMs` progressive updates) and normalizes `thread/tokenUsage/updated`.
- Rejects every server-initiated approval/permission/tool request (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, `item/tool/call`, etc.) fail-closed, and aborts immediately if any non-message tool item completes.
- Preserves macOS desktop MCP discovery (`codex mcp list` → `-c mcp_servers.<name>.enabled=false`) while keeping Linux/WSL fail-closed when unexpected MCP servers are enabled.
- Sends `turn/interrupt` on `AbortSignal` and reaps the child process group cleanly.

## 5. Configuration & Lossless Migration (`bridge/runtimeConfig.ts`)

Runtime settings can be edited live in **Settings → AI Assistants** (persisted to `~/.config/unapp/runtime.json` with `0600` permissions; secrets are write-only and never echoed) or overridden via environment variables. Live model catalogs are exposed via `GET /api/agents/models?agentId=<id>` (`bridge/modelCatalog.ts`), and read-only subscription quota windows plus `0600` local UnApp usage ledgers (`Today / 7d / 30d`) are served via `GET /api/agents/usage` (`bridge/agentUsage.ts`):

```bash
# Select any unified catalog agent ID directly:
export UNAPP_AGENT=antigravity   # or codex, claude, opencode, ag-ui, openai-compatible, ...

# OpenAI-Compatible endpoint:
export UNAPP_API_BASE=http://127.0.0.1:11434/v1
export UNAPP_MODEL=your-model-name
export UNAPP_API_KEY=your-secret-key

# Standalone AG-UI endpoint (@ag-ui/antigravity):
export UNAPP_AGUI_URL=http://127.0.0.1:8009/agentic_chat
export UNAPP_AGUI_TOKEN=your-bearer-token

# Custom local ACP binary override (never invokes npx/uvx):
export UNAPP_ACP_BIN=/usr/local/bin/my-acp-agent
export UNAPP_ACP_MODEL=optional-model
```

Legacy `runtime.json` files (`activeProvider: "antigravity"` with `mode: "ag-ui" | "cli"`, `activeProvider: "acp"` with `acp.agentId`, or `activeProvider: "codex"`) are automatically migrated in memory without losing settings, credentials, or `0600` file permissions.

### `/api/intent/stream` Security Guards & Two-Tier Concurrency (`bridge/concurrencyScheduler.ts`)

- Loopback / same-origin checks (`127.0.0.1`, `host`, `origin`, `sec-fetch-site: same-origin`, `x-personal-agent: 1`), plus fail-closed token auth when bound beyond loopback.
- 24 KiB request body cap (`maxBytes`), **two-tier same-backend concurrency** (Tier 1 per-task/per-session FIFO mutex so one persistent thread never races itself; Tier 2 parallel cross-task execution up to `UNAPP_MAX_CONCURRENT_PER_AGENT`, default `4`, with abortable FIFO overflow queuing & SSE `queue` status events instead of `409 busy`), per-request `AbortSignal` teardown, and idle extra-worker reaping.
- Automatic client fallback to `/api/intent` if `/api/intent/stream` returns `404`, `405`, or `501`.

## 6. Segmented Performance Metrics (`src/uiMetrics.ts`)

In addition to `queue` / `route` / `model` / `apply` / `render` and token usage, `uiMetrics` records streaming fields:

- `firstOpMs`: elapsed time to the first validated model `op`
- `firstBindMs`: elapsed time to the first resolved `DataBinding`
- `commitMs`: elapsed time to final validated `commit`
- `opCount`: total accepted streaming `op` frames
