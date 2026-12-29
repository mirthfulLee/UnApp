# Task Conversations

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](CONVERSATION.zh-CN.md)

Open **Conversation log** from the active canvas's top-right `⋯` menu or from any item's sidebar `⋯` / right-click context menu to inspect its saved exchanges, oldest first. Close with **×** or Esc. The log starts closed and renders clean, role-free prompt-and-outcome blocks paired with correlated **Snapshot** badges (no redundant `"You"` / `"PA"` speaker headers).

On desktop/tablet viewports (`> 720px`), you can also scrub every turn directly from the right-edge scrubber rail (`src/PAppTimelineRail.tsx`). Reading the conversation log sends no requests and runs no model — even for pinned items with **Refresh on open**.

Each entry keeps your submitted text, the PA’s concise outcome summary, and the timestamp when the result was accepted. For actions without a text response, the workspace shows a short **Action receipt** and saves it with the message. Changing the interface language leaves saved text intact.

Only completed exchanges with a task are saved. Editing a queued request replaces its text before it runs. Drafts, interrupted requests, rejected changes, internal events and late responses are excluded. Newly created tasks without saved exchanges show an empty log.

Conversations are persisted per PA and task in your local workspace (partitioned SQLite when connected to the local bridge, or browser storage fallback). Clearing workspace data removes local history.

## Per-Task Backend Session Reuse & Context Usage

Multi-turn follow-ups inside the same task automatically reuse the task's bound backend agent session (`backendSession`: `{ agentId, sessionId, turnCount, contextUsage }`):

- **Native session continuity**: Codex (`codex app-server` warm pool + `thread/resume`), ACP agents (`AcpSessionPool` with strict `agentId` and read-only `localDir` isolation), and Claude CLI (`--session-id` / `--resume`) continue the same backend thread with compact incremental follow-up prompts; stateless HTTP endpoints (`openai-compatible`, `ag-ui`) receive the task's compact multi-turn trajectory.
- **Boundary isolation & graceful re-hydration**: Switching a task's agent or authorized folder, **Fork**ing a task, restoring/rolling back a snapshot, or clicking **Start fresh context** immediately clears the old session binding and evicts pooled backend handles via `POST /api/sessions/evict`. If a persisted backend session expires or the local bridge restarts, the next turn silently opens a fresh session hydrated with the task's current summary and recent turns without surfacing an error.
- **Optional context usage ring**: Enable **Show context usage in input bar** under **Settings → General** (off by default) to display a minimalist `18×18px` circular gauge showing live or estimated context-window occupancy with one-click **Start fresh context** reset.

## Content-First Canvases & Non-Blocking PA Proactive Questions

UnApp enforces a **content-first** principle: the first turn always delivers a substantive answer or interactive canvas rather than an empty shell blocking you with upfront questions.

When 1–3 brief clarifications can make the result fit your preferences even better, the PA attaches structured `paQuestions` that follow strict non-blocking UX rules:

- **Zero automatic popups**: Receiving `paQuestions` never opens a modal or covers the canvas. Instead, a compact single-line pill appears directly above the bottom composer (`PA asks: …` for 1 question, or `PA has N quick questions…` for 2–3 questions), accompanied by a soft indicator dot beside the item in the sidebar and on the owning PA's avatar in the outer rail.
- **On-demand card with Recommended + Other…**: Clicking the pill lazily opens a viewport-clamped preference card (`src/PaQuestionPopover.tsx`). Every question places the PA's **Recommended** option first and pre-selects it by default for 1-click confirmation, while always appending a built-in **Other…** option that expands an IME-safe free-text input. Pressing Esc or clicking outside hides the card while preserving your draft choices.
- **Session-continued refinement or zero-cost dismissal**: Clicking **Confirm & update** marks the questions as answered, carries `confirmedPreferences` inside `surfaceContext`, and dispatches a natural preference summary through the active task's bound `backendSession` to refine or evolve the view in place without resurrecting answered prompts. Clicking **Dismiss** or the pill's `×` persists `status: "dismissed"` locally with zero network or model calls.
