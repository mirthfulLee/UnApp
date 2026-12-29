# Multi-PA Collaboration (`multi-pa` Extension)

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](MULTI-PA.zh-CN.md)

Start in the main input as usual. When the optional `multi-pa` extension is enabled (default; disable via `?extensions=none`), the outer left **PA Rail** lets you create, switch, pause/resume, edit, and delete isolated Personal Agents (`PA`), while the inner sidebar manages a single unified task list with top-pinning within the active PA. Language switching under **Settings → General** applies across assistants without rewriting existing English or Chinese content.

## A five-minute walkthrough

1. Click your current PA name in the sidebar (or right-click its avatar in the outer rail → **Edit PA…**) to name the original assistant **Iris** with role **Travel planner**. Click **`+`** in the outer PA rail to create **Atlas** as **Budget analyst** (with one of the 8 built-in cartoon avatars or a custom cropped image).
2. Open **Team & delegation** (via `Cmd/Ctrl + K` or **Settings → Personalization**) and under **Shared**, enter “Use numbered lists” under **Style** and choose **Share with all**. Each of Style, Habit and Behavior is optional and can be revoked separately. A confirmed private preference for the same category takes precedence. Revoke affects future requests. It cannot retract sent content or rewrite old results.
3. Under **Daily plan**, select a date and add, edit, check or remove priorities. These are private checklists without scheduling or automatic execution. In **Settings → Personalization**, review your assistant profile and remembered habits, or inspect Soul and reflection changes with preview and confirmation.
4. In Iris’s main input type **Ask Atlas to Checklist: rail, lodging**. Inspect the recipient and edit the brief before **Delegate**. To send a plain message try **Message Atlas: Is the estimate ready?**. You can also use **@Atlas Total: 60, 45** or choose **Inbox → New conversation**. Only the brief and routing information are delivered. Replies are visible in that thread and are never executed.
5. Switch to Atlas from the outer PA rail. Open **Inbox** and choose **Accept & run** or **Decline**. Built-in deterministic helpers total whole numbers and format checklists; for open-ended text work, select a configured AI assistant in Atlas's composer picker. The receiving PA runs a read-only draft with its own role, effective Soul and applicable preferences. **Return result** sends the reviewed text to Iris. Change or remove sensitive details first. Switch back to Iris and open **Inbox** to read it and reply. Revoke Style and repeat with a different checklist to see bullets.
6. Iris can **Cancel task** before return. Interrupted execution becomes failed when the receiver reopens the app. Check the brief and assistant, then retry explicitly or decline. A cancelled request may already have incurred provider charges. A confirmed return cannot be recalled. Deleting a closed thread after confirmation removes it for both participants.

## Boundaries and recovery

- Each PA is isolated by `paId` in partitioned SQLite (`(scope_id, pa_id, workspace_key)`) and browser fallback storage. When running locally for one user, anyone controlling that browser profile or unlocked LAN session can switch PAs. Deleting a PA after confirmation removes both its SQLite partition (`DELETE /api/workspace/state`) and browser workspace keys.
- New PAs start on a clean empty Schema v3 Welcome Screen (`schemaVersion: 3`) with zero pre-seeded tasks. Right-clicking any PA avatar also supports **Pause PA / Resume PA**, which immediately aborts active generations and suspends background refreshes and reflection for that PA while keeping its existing tasks interactive locally.
- Queue and workspace updates stay with their original PA. Use one writing tab per PA for workspace edits. Conflicting saves are guarded via optimistic version checks (`409 Conflict`). Inbox changes use browser locks and checked transitions. Lost response, rejected output or cancellation never auto-retries. A task allows five attempts. The directory supports 32 PAs, 500 plan items per PA, 200 conversations in total and 40 replies per thread.
- The receiver never receives the sender’s chats, calendars, lists, private memory or grants. A model-assisted draft sends only the reviewed brief, locale and receiving PA’s projected defaults to the configured assistant. Delegation accepts plain text only, cannot invoke tools, issue writes, forward to another PA or bypass confirmation. Existing calendar and service write gates remain. Live Google access is limited in the interface to the original PA because the browser session cookie is shared.
- Optional automatic Soul reflection remains off by default per PA, separately consented, and governed by the 3-gate usage-frequency & unconsolidated-signal policy (`src/evolutionGate.ts`: `>= 24h` cooldown, active recent usage of `>= 6` completed turns or `>= 3` distinct tasks in 72h, and `>= 6` new turns or `>= 3` curation signals since the last cycle — performing a 0-token silent skip when below threshold). Manual checks always remain available. Shared defaults never enter another PA’s stored Soul or learning history.

## Local verification

Run with `npm run preview` active on port 4217 (using an isolated `UNAPP_WORKSPACE_DB` temporary file).

```sh
npm test
npx playwright test tests/{team,workspace,reflection,queue,personal,evolution,transcript}.spec.ts --workers=1 --reporter=list
```
