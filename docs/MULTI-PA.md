# Multi-PA Collaboration (`multi-pa` Extension)

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](MULTI-PA.zh-CN.md)

Start in the main input as usual. When the optional `multi-pa` extension is enabled (default; disable via `?extensions=none`), the **Personal** button in the header opens the PA center. Its label follows the selected assistant. **Workspace** on the left changes the open task within that assistant. The language selector applies across assistants. Existing English and Chinese content keeps its original wording.

## A five-minute walkthrough

1. Open **Personal → Edit PA** and name the original assistant **Iris**, with role **Travel planner**. Choose **New PA**, create **Atlas** as **Budget analyst**. Creation leaves Iris selected. The directory shows names and roles.
2. In **Shared**, enter “Use numbered lists” under **Style** and choose **Share with all**. Each of Style, Habit and Behavior is optional and can be revoked separately. A confirmed private preference for the same category takes precedence. Revoke affects future requests. It cannot retract sent content or rewrite old results.
3. Under **Daily plan**, select a date and add, edit, check or remove priorities. These are private checklists without scheduling or automatic execution. In **Soul & memory → Personal → Soul**, review the current Soul, edit it with preview and confirmation, or give feedback and inspect changes. Local demo has a separate practice lane.
4. In Iris’s main input type **Ask Atlas to Checklist: rail, lodging**. Inspect the recipient and edit the brief before **Delegate**. To send a plain message try **Message Atlas: Is the estimate ready?**. You can also use **@Atlas Total: 60, 45** or choose **Inbox → New conversation**. Only the brief and routing information are delivered. Replies are visible in that thread and are never executed.
5. Under **Assistants**, switch to Atlas. Open **Inbox** and choose **Accept & run** or **Decline**. Local demo totals whole numbers and formats checklists. For general text work select a configured model provider on Atlas first. The receiving PA runs a read-only draft with its own role, effective Soul and applicable preferences. **Return result** sends the reviewed text to Iris. Change or remove sensitive details first. Switch back to Iris and open **Inbox** to read it and reply. Revoke Style and repeat with a different checklist to see bullets.
6. Iris can **Cancel task** before return. Interrupted execution becomes failed when the receiver reopens the app. Check the brief and provider, then retry explicitly or decline. A cancelled request may already have incurred provider charges. A confirmed return cannot be recalled. Deleting a closed thread after confirmation removes it for both participants.

## Boundaries and recovery

- Designed for one user in one browser origin. This is logical separation within local, unencrypted browser storage. Anyone controlling this browser profile can switch PAs. No cloud mailbox, daemon, cross-device delivery, push alerts or separate user authentication.
- The original PA keeps the legacy workspace, model, pins, service ID, reflection deadline, cache and tab queue keys. Other PAs use UUID suffixes and start empty in Local demo. No reset or transfer of private memories is needed. The last selection initializes new tabs. Switching reloads the document and interrupts active requests. Queued requests resume only on request in the original tab and PA. Closing the tab may discard the queue. Save edits before switching.
- Queue and workspace updates stay with their original PA. Use one writing tab per PA for workspace edits. Conflicting saves are guarded, without a general merge. Inbox changes use browser locks and checked transitions. Lost response, rejected output or cancellation never auto-retries. A task allows five attempts. The directory supports 32 PAs, 500 plan items per PA, 200 conversations in total and 40 replies per thread. Browser quota can bind earlier.
- The receiver never receives the sender’s chats, calendars, lists, private memory or grants. A Codex draft sends the reviewed brief, locale and receiving PA’s projected defaults to the configured provider. Delegation accepts plain text only, cannot invoke tools, issue writes, forward to another PA or bypass confirmation. Existing calendar and service write gates remain. Live Google access is limited in the interface to the original PA because the browser session cookie is shared. WSL example services are common resources.
- Codex reflection remains off by default, separately consented and limited to one automatic attempt per rolling 24 hours per PA, with new evidence and a visible eligible tab. Manual checks and failures reserve the next automatic window. Shared defaults never enter another PA’s stored Soul or learning history.

## Local verification

Run with `npm run preview` active on port 4217 (using an isolated `UNAPP_WORKSPACE_DB` temporary file).

```sh
npm test
npx playwright test tests/{team,workspace,reflection,queue,personal,evolution,transcript}.spec.ts --workers=1 --reporter=list
```
