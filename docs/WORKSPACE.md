# UnApp Workspace, Pins & Shortcuts

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](WORKSPACE.zh-CN.md)

## Start and resume
A new profile starts in English with no tasks, events or pins, automatically discovering ready local agents into the candidate pool. Each window (and every blank new window) has its own **Window Agent Picker** right below the input bar so Window A can run Codex while Window B runs Antigravity or Claude Code independently. Type a request or choose a suggestion and submit. Try “Create a travel list: passport, tickets” or “Build a reading tracker”. Continue at the bottom. New task returns to the main composer (inheriting your default agent). Workspace keeps open tasks, each window's chosen agent, drafts, filters, records and progress in this browser or SQLite. More → Rename changes the workspace label, not the name of an external event. Close to history is reversible. Choose a closed item in History to reopen it.

Pin is always explicit. For trackers and lists the default is App with records. A uniquely named app can be launched with “Open Trip” or “打开 Trip” even after archiving. Resume task refers to the exact working instance, including its draft. Neither copies records or creates a blank instance. Unpin removes the shortcut only. For a fresh copy of a compatible app use Settings → Scene library → New from template. Pinned legacy scenes link to their original tasks; names and independent templates remain in the library. Existing version-one storage is upgraded in place; old sample work is not silently removed. Reset sample data is destructive, not an upgrade step.

## Named Bookmarks, Checkpoints, Fork, Split View & Standalone HTML Share
- **Bounded Checkpoints & Permanent Named Bookmarks (`src/checkpoints.ts`)**: UnApp automatically records up to 12 lightweight rolling checkpoints per open view. Click **Bookmark** in the top action strip (or open **Bookmarks & history**) to assign a custom label to the current view or any past step — named bookmarks are permanently protected and never pruned.
- **Lossless Preview & `Cmd/Ctrl + K` Global Bookmark Search**: Clicking any bookmark pill previews that exact snapshot without overwriting your latest progress, with one-click actions to **Back to latest**, **Fork from bookmark**, or **Compare in split**. Press `Cmd/Ctrl + K` to search named bookmarks across every window and jump directly to that snapshot.
- **Multi-Granularity Fork**: Click **Fork** from the action strip, the sidebar `⋯` item menu, `Cmd/Ctrl + K`, a history step, or a bookmark preview to deep-clone an independent branch in **Recent** with an anti-collision title (`Title · Branch`), full dataset/filter/turn snapshot, per-window `{ agentId, modelId, effort, localDir }`, and a clickable **Forked from** provenance pill.
- **Side-by-Side Split View**: Click **Split** in the action strip or **Open in split view** in the sidebar `⋯` menu to view two live windows (or a live window alongside one of its bookmarks, or a freshly forked branch) side by side on desktop/tablet (`> 720px`). Both panes stay independently interactive, the divider is draggable, and the bottom composer follows whichever pane you focus. On narrow screens (`<= 720px`), Split View degrades smoothly into a compact **Left / Right** tab bar with zero horizontal overflow.
- **One-Click Sanitized `.html` Share (`src/shareSnapshot.ts`)**: Click **Share** to download a standalone single-file `.html` webpage with built-in offline search, category filtering, sorting, card/table toggle, and Level-2 item detail drill-down. Exported snapshots strictly strip local paths, `localDir`, agent/model settings, prompt history, tokens, and unsafe links.

Settings is organized into four clean tabs (sidebar navigation on desktop/tablet, top segmented tabs on mobile): **General** (language, queue/interrupt policy, pinned background refresh frequency, authorized read-only local folders, interface defaults, local storage sync, and sample reset), **Agents** (candidate pool toggles for local & remote agents plus default agent for new windows), **Connections** (Service Market, allowed local folder, GitHub, Google Workspace, and saved authorizations), and **Personalization** (personal intelligence, scene library, adaptive layout rules, and usage stats). The `#google` and `#google-mock` hash links open the corresponding Google panels directly. Switching between English and Simplified Chinese updates the interface live without reloading or losing drafts; saved titles, user text, provider data, and previous records keep their original wording. Optional Soul reflection remains off by default, with automatic attempts at most once in a rolling 24 hours.

## Public views
Try “Track popular AI agent projects on GitHub” or “GitHub topic:rust”. A recognized public topic opens a project board. GitHub Search returns up to 30 unarchived public repositories for that topic, ordered by lifetime stars, not trending velocity. The timestamp is fetch time; row dates are last push dates. Use the source links to inspect the search or repository. Sort the returned set by stars, forks or push time, filter by language or text, and choose cards or list. The bottom input also accepts “list”, “most forks”, “filter by Python” and “clear”. Prefix the request with “Mock” for isolated fixtures.

Pin → Refresh on open authorizes one read per open, including reloading the active view. For pinned `local-files` and `github` MCP apps, optional visibility-gated background refresh (`off`/`1m`/`5m`/`15m`) can also be enabled (see [Deployment Guide](DEPLOYMENT.md)). Web search, store searches, and routes with selected endpoints can also opt in to refresh-on-open. Only the fixed, validated read-only adapters can refresh; no email, account access, writes, navigation launch, or payment. A change to query, selected route, store, or live/mock mode breaks the match: unpin and pin again for different parameters. Never submit sensitive data. Network errors, anonymous API limits, or invalid responses keep the previous results for that query with a warning. A different query does not inherit the old results. Use Refresh to retry. Service availability is not guaranteed.

## Sending requests
Enter sends, Shift+Enter adds a line. The return icon inserts a newline on mobile. Pasting preserves internal line breaks; the limit is 280 characters. IME candidate selection does not submit. Local rules are bounded; arbitrary multiline requests may need Codex.

The main input grows with line breaks and wrapped text, shrinks on deletion or send, and reflows when the available width changes. At 140 px or 22% of viewport height, whichever is smaller, it scrolls internally. The inline editor works the same way with a smaller cap (104 px or 16%).

Keep typing while a request runs. Settings → While processing defaults to Queue (FIFO). Change to Interrupt and send for this browser. The rightmost button follows the current policy; the adjacent list-plus or lightning button selects the other behavior for this send only. Interrupt cancels the current inference and moves the new request ahead of waiting requests. Cancellation cannot undo provider costs. The square stops processing; remove individual waiting items with X.

Choose the pencil (Edit request) beside a waiting item. Edit one at a time, without touching the main draft. Use Shift+Enter or the return icon for a line break. Choose the check mark (Save changes) or press Enter to replace the text in its original position, with the original task and model. Blank text is not accepted. Inside the editor, X or Esc cancels the edit and keeps the original message.

Earlier requests can finish while you type. When the edited request reaches the front, the queue waits: saving lets it proceed; cancelling leaves the original paused until you choose Resume queue. Editing a previously paused queue never resumes it. Reloading discards unsaved edits and retains only the last saved queue when storage is available.

One foreground request runs per tab. New task requests remain independent new goals. Task commands use their source ID and the latest committed state when they start, even after switching apps. A confirmation pauses the queue until you decide. Conflicting user edits win. After Stop, cancellation or failure, check the restored draft and retry by sending it again. A newer draft is never replaced: if necessary the interrupted item remains paused. Resume queue continues the waiting items. Unfinished requests (maximum 24) are stored in this tab’s sessionStorage when available. Reload never automatically replays them; inspect before resuming. No cross-tab queue coordination or background daemon.

## Keyboard
Open Search in the sidebar or More → Command palette. Type to search commands, open apps and pins. Move with Up/Down, choose with Enter, dismiss the top layer with Esc. More and Settings also offer Keyboard shortcuts.

| Action | macOS | Windows/Linux |
| --- | --- | --- |
| Command palette | Cmd K | Ctrl K |
| New task | Option Shift N | Alt Shift N |
| Previous / next open app | Option Shift Up / Down | Alt Shift Up / Down |
| Pin options / unpin | Option Shift P | Alt Shift P |
| Toggle sidebar | Option Shift B | Alt Shift B |
| Close to history | Option Shift X | Alt Shift X |
| Restore most recently closed | Option Shift R | Alt Shift R |
| Focus PA / shortcuts | / or ? | / or ? |

Single characters work with focus in the workspace outside editors. The palette chord can also be invoked from ordinary text inputs. Editing, composition, auto-repeat, dialogs, menus and pending task confirmations suppress other global commands. The platform or input method can reserve keys. Commands do not confirm changes, grant access or write through MCP.

## Implementation and limits
The lightweight AG-UI runtime (`src/runtime/agentContext.tsx`) owns workspace state. src/workspace.ts maps each view to a bounded read recipe. The MCP Host validates arguments and read-only tool annotations; bridge/discovery.ts uses GitHub's fixed public search endpoint, no token and no redirects. Repositories are data, never instructions. A recognized GitHub topic constrains model routing; only that user-derived match permits initial automatic lookup. Other source parameters require explicit query actions.

The [semantic cache](SEMANTIC-CACHE.md) holds up to 24 recipes and digests per PA, scoped by language, date, mode, version, PA, grants, and preferences. Clearing it leaves pins, history, workspace, scenes, and reflection reservations intact. For durable persistence across restarts and multi-device access, enable SQLite storage (see [Architecture](ARCHITECTURE.md) and [Deployment Guide](DEPLOYMENT.md)). Browser storage fallback has quotas and is unencrypted.
