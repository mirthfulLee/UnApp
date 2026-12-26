# Task Conversations

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](CONVERSATION.zh-CN.md)

Open **Conversation log…** from the active PApp's top-right `⋯` menu or from any PApp's sidebar `⋯` / right-click context menu to inspect its saved exchanges, oldest first. Close with **×** or Esc. The log starts closed and renders clean, role-free prompt-and-outcome blocks paired with correlated **Snapshot** badges (no redundant `"You"` / `"PA"` speaker headers).

On desktop/tablet viewports (`> 720px`), you can also scrub every turn and color-coded **Snapshot** directly from the right-edge scrubber rail (`src/PAppTimelineRail.tsx`). Reading the conversation log sends no requests and runs no model — even for pinned PApps with **Refresh on open**.

Each entry keeps your submitted text, the PA’s concise outcome summary, and the timestamp when the result was accepted. For actions without a text response, the workspace shows a short **Action receipt** and saves it with the message. Changing the interface language leaves saved text intact.

Only completed exchanges with a PApp are saved. Editing a queued request replaces its text before it runs. Drafts, interrupted requests, rejected changes, internal events and late responses are excluded. Newly created PApps without saved exchanges show an empty log.

Conversations are persisted per PA and PApp in your local workspace (partitioned SQLite when connected to the local bridge, or browser storage fallback). Clearing workspace data removes local history.
