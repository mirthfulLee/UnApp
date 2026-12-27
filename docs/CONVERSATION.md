# Task Conversations

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](CONVERSATION.zh-CN.md)

Open **Conversation log…** from the active PApp's top-right `⋯` menu or from any PApp's sidebar `⋯` / right-click context menu to inspect its saved exchanges, oldest first. Close with **×** or Esc. The log starts closed and renders clean, role-free prompt-and-outcome blocks paired with correlated **Snapshot** badges (no redundant `"You"` / `"PA"` speaker headers).

On desktop/tablet viewports (`> 720px`), you can also scrub every turn and color-coded **Snapshot** directly from the right-edge scrubber rail (`src/PAppTimelineRail.tsx`). Reading the conversation log sends no requests and runs no model — even for pinned PApps with **Refresh on open**.

Each entry keeps your submitted text, the PA’s concise outcome summary, and the timestamp when the result was accepted. For actions without a text response, the workspace shows a short **Action receipt** and saves it with the message. Changing the interface language leaves saved text intact.

Only completed exchanges with a PApp are saved. Editing a queued request replaces its text before it runs. Drafts, interrupted requests, rejected changes, internal events and late responses are excluded. Newly created PApps without saved exchanges show an empty log.

Conversations are persisted per PA and PApp in your local workspace (partitioned SQLite when connected to the local bridge, or browser storage fallback). Clearing workspace data removes local history.

## Per-PApp Backend Session Reuse & Context Usage

Multi-turn follow-ups inside the same PApp automatically reuse the PApp's bound backend agent session (`backendSession`: `{ agentId, sessionId, turnCount, contextUsage }`):

- **Native session continuity**: Codex (`codex app-server` warm pool + `thread/resume`), ACP agents (`AcpSessionPool` with strict `agentId` and read-only `localDir` isolation), and Claude CLI (`--session-id` / `--resume`) continue the same backend thread with compact incremental follow-up prompts; stateless HTTP endpoints (`openai-compatible`, `ag-ui`) receive the PApp's compact multi-turn trajectory.
- **Boundary isolation & graceful re-hydration**: Switching a PApp's agent or authorized folder, **Fork**ing a PApp, restoring/rolling back a snapshot, or clicking **Start fresh context** immediately clears the old session binding and evicts pooled backend handles via `POST /api/sessions/evict`. If a persisted backend session expires or the local bridge restarts, the next turn silently opens a fresh session hydrated with the PApp's current summary and recent turns without surfacing an error.
- **Optional context usage ring**: Enable **Show context usage in input bar** under **Settings → General** (off by default) to display a minimalist `18×18px` circular gauge showing live or estimated context-window occupancy with one-click **Start fresh context** reset.
