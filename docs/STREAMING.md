# Streaming UI Op Patch & Multi-`ModelProvider` Architecture

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](STREAMING.zh-CN.md)

UnApp implements a unified **Streaming UI Op Patch protocol**, a **provisional draft tree renderer with `dirty` interaction protection**, and a server-side **`ModelProvider` abstraction** behind `/api/intent/stream`.

## 1. Pure Streaming Op Protocol (`src/ui/stream.ts`)

`src/ui/stream.ts` has zero React, browser storage, i18n, or workspace side effects.

Every SSE event carries a strict envelope:

```json
{
  "type": "start | op | commit | abort | error",
  "runId": "run-123",
  "surfaceId": "uuid",
  "baseRevision": 0,
  "seq": 1
}
```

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

## 3. Multi-`ModelProvider` Abstraction (`bridge/providers/`)

All providers implement one `ModelProvider` interface (`id`, `capabilities: { streamingOps: boolean }`, `status`, `infer`, `inferStream`):

| Provider | `streamingOps` | Behavior & Honest Boundary |
| --- | --- | --- |
| **`codex`** (default) | `false` | Wraps `bridge/codex.ts` local macOS/Linux/WSL CLI. Honestly declares `streamingOps: false`—it never misrepresents `codex exec --json` process events as token-level UI streaming. Once the single-shot `agent_message` passes full validation, it is wrapped into a legal `start -> op... -> commit` sequence. `/api/intent` stays 100% backwards-compatible. |
| **`antigravity`** | `true` | Dual-mode first-class provider (`bridge/antigravity.ts` + `bridge/providers/antigravity.ts`). **Local `agy` CLI mode** (default) reuses your signed-in local Antigravity subscription in an isolated temp directory with `-p ... --output-format stream-json --json-schema <schema> --sandbox --disable-slash-commands`, parsing NDJSON UI ops incrementally and converging on the final structured result. **AG-UI Endpoint mode** directly reuses MIT `@ag-ui/antigravity` (`AntigravityAgent`) to consume standard `ag-ui-antigravity` HTTP SSE streams (`RUN_STARTED`, `TEXT_MESSAGE_CONTENT`, `STATE_DELTA`, `STATE_SNAPSHOT`, `RUN_FINISHED`, `RUN_ERROR`) with `http(s)` URL validation and write-only Bearer auth. |
| **`acp`** | `true` | Universal ACP Subscriptions provider (`bridge/acp.ts`, `bridge/acpRegistry.ts`, `bridge/providers/acp.ts`) built on the official Apache-2.0 **`@agentclientprotocol/sdk`**. Connects to 14 curated official ACP Registry presets plus controlled custom local ACP commands in strict read-only isolation (`fs: { readTextFile: false, writeTextFile: false }`, `terminal: false`, unconditional fail-closed permission denial, empty `mkdtemp` cwd, pruned env, and `session/cancel` + process-group `SIGKILL` on abort). Streams `agent_message_chunk` deltas directly into `StreamOpCollector`, performs 100% offline local binary detection (never runs `npx`/`uvx`), and automatically falls back to sandboxed local `claude` CLI (`--tools ""`) for `claude-acp` when `claude-agent-acp` is not installed. |
| **`openai-compatible`** | `true` | Activated **only** when explicitly configured via Runtime Settings or env vars (`UNAPP_PROVIDER=openai-compatible`, `UNAPP_API_BASE`, `UNAPP_MODEL`, optional `UNAPP_API_KEY`). Streams `/v1/chat/completions` (`stream: true`), parses NDJSON UI `op` frames line-by-line as deltas arrive, validates each op immediately, and pushes SSE frames over `/api/intent/stream`. Also supports whole-JSON `{ "intent": ... }` fallback. |
| **`demo-stream`** | `true` | Built-in zero-config offline controllable streaming provider. Zero external network calls and zero API keys. Emits realistic multi-frame `start -> op... -> commit` streams with configurable `delayMs` and fault injection (`out_of_order`, `malicious`, `abort`, `error`) for demos and deterministic browser regressions. |

### Configuring `antigravity`

**Mode A — Local `agy` CLI (zero-config local subscription):**

```bash
export UNAPP_PROVIDER=antigravity
export UNAPP_ANTIGRAVITY_MODE=cli
# Optional model & reasoning effort (blank uses CLI defaults):
export UNAPP_ANTIGRAVITY_MODEL=gemini-4-neon-high
export UNAPP_ANTIGRAVITY_EFFORT=high
# Optional custom binary path (defaults to ~/.local/bin/agy or PATH):
export UNAPP_AGY_BIN=~/.local/bin/agy
```

**Mode B — AG-UI Endpoint via `@ag-ui/antigravity` (`ag-ui-antigravity` FastAPI server):**

```bash
export UNAPP_PROVIDER=antigravity
export UNAPP_ANTIGRAVITY_MODE=ag-ui
export UNAPP_ANTIGRAVITY_URL=http://127.0.0.1:8009/agentic_chat
# Optional Bearer token (write-only if saved via Runtime Settings; never echoed):
export UNAPP_ANTIGRAVITY_TOKEN=your-bearer-token
```

Both modes can also be configured live in **Settings → Runtime & connectors** (persisted to `~/.config/unapp/runtime.json` with `0600` permissions).

### Configuring `acp` (Universal ACP Subscriptions)

Instead of maintaining fragile one-off wrappers for every coding agent, UnApp uses the standard **Agent Client Protocol (`@agentclientprotocol/sdk`, Apache-2.0)** to connect any local subscription agent as a strictly read-only UI planner:

```bash
export UNAPP_PROVIDER=acp
# Pick any curated preset ID or "custom" (defaults to the first locally detected preset):
export UNAPP_ACP_AGENT=antigravity-acp
# Optional model override forwarded when supported by the agent:
export UNAPP_ACP_MODEL=sonnet
# Optional explicit local binary override (never invokes npx/uvx):
export UNAPP_ACP_BIN=/usr/local/bin/my-acp-agent
```

#### Built-in Curated ACP Registry Presets (14)

| Preset ID | Agent | Vendor | Local Command / Fallback |
| --- | --- | --- | --- |
| `claude-acp` | Claude Code | Anthropic | `claude-agent-acp` (or seamless local `claude -p --output-format stream-json --verbose --tools ""` read-only fallback) |
| `antigravity-acp` | Google Antigravity | Google | `agy acp` |
| `codex-acp` | Codex | OpenAI | `codex-acp` |
| `cursor` | Cursor | Cursor | `cursor-agent acp` / `cursor acp` |
| `grok-build` | Grok Build | xAI | `grok agent stdio` |
| `muse-code` | Muse Code | Muse | `muse-code acp` |
| `opencode` | OpenCode | Anomaly | `opencode acp` |
| `minimax-code` | MiniMax Code | MiniMax | `mcode acp` / `minimax-code acp` |
| `amp-acp` | Amp | Sourcegraph | `amp acp` |
| `qwen-code` | Qwen Code | Alibaba | `qwen --acp` |
| `codebuddy-code` | CodeBuddy Code | Tencent | `codebuddy --acp` |
| `kimi-code` | Kimi Code | Moonshot AI | `kimi acp` |
| `gemini` | Gemini CLI | Google | `gemini --acp` |
| `github-copilot-cli` | GitHub Copilot CLI | GitHub | `copilot --acp` |

- **Strict Read-Only Isolation**: `initialize` advertises `{ fs: { readTextFile: false, writeTextFile: false }, terminal: false }`. Any inbound `session/request_permission`, `fs/*`, or `terminal/*` request is unconditionally denied fail-closed so the agent can never bypass UnApp's managed MCP Host. Each run spawns in a fresh empty `mkdtemp` directory with pruned `HOME`/`PATH`/`LANG` environment variables (never forwarding UnApp tokens or API keys).
- **Zero Silent Downloads**: `/api/status` and Runtime Settings inspect only local paths (`PATH`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `UNAPP_ACP_BIN`) and never auto-download packages via `npx`/`uvx`.
- **Agents Not Yet in the Official ACP Registry (`ZCode`, `Mimo Code`, etc.)**: Connect them via **Custom ACP Command** (`agentId: "custom"`, shell-free `spawn` with strict metacharacter and `..` rejection) once they expose ACP stdio, or via the `openai-compatible` provider.

### Configuring `openai-compatible`

```bash
export UNAPP_PROVIDER=openai-compatible
export UNAPP_API_BASE=http://127.0.0.1:11434/v1
export UNAPP_MODEL=your-model-name
# Optional for endpoints requiring Bearer auth (never hardcode keys in source):
export UNAPP_API_KEY=your-secret-key
```

### `/api/intent/stream` Security Guards

`/api/intent/stream` enforces the same strict loopback boundary as `/api/intent`:

- `127.0.0.1` remote address, `host: 127.0.0.1:4217`, `origin: http://127.0.0.1:4217`, `sec-fetch-site: same-origin`, `x-personal-agent: 1`
- `application/json` request body capped at 24 KiB (`maxBytes`)
- Foreground concurrency guard, 60 s timeout, and immediate `AbortSignal` teardown when the client disconnects or stops
- Client automatically falls back to `/api/intent` if `/api/intent/stream` returns `404`, `405`, or `501`

## 4. Segmented Performance Metrics (`src/uiMetrics.ts`)

In addition to `queue` / `route` / `model` / `apply` / `render` and token usage, `uiMetrics` records optional backwards-compatible streaming fields:

- `firstOpMs`: elapsed time to the first validated model `op`
- `firstBindMs`: elapsed time to the first resolved `DataBinding`
- `commitMs`: elapsed time to final validated `commit`
- `opCount`: total accepted streaming `op` frames
