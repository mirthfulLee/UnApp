# Independent Coding Agent Persistent Sub-Sessions

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](CODING_SESSIONS.zh-CN.md) · [Architecture](ARCHITECTURE.md)

UnApp integrates software engineering workflows through a **PA ↔ Independent Coding Agent Persistent Sub-Session** architecture. Rather than turning the Personal Agent (`PA`) into an unconstrained shell runner or losing engineering context on every follow-up turn, the PA orchestrates dedicated, stateful `CodingSession` workers via built-in MCP tools and renders structured engineering review blocks directly on the adaptive OpenUI canvas.

---

## 1. Architecture: PA ↔ Independent Coding Agent Sub-Sessions

```
User Intent / Follow-up
        │
        ▼
┌────────────────────────────────────────┐
│ UnApp Personal Agent (PA)              │  UI synthesis, high-level orchestration,
│ (Codex / Claude / Antigravity / ACP)   │  Minimum Sufficient UI canvas
└───────────────┬────────────────────────┘
                │ MCP (`coding_session_start / send / inspect / list / control`)
                │ or HTTP (`/api/coding-sessions*`)
                ▼
┌────────────────────────────────────────┐
│ CodingSessionManager + SQLite Store    │  Persistent `codingSessionId`,
│ + CodingActionGuard (3-Tier Safety)    │  per-session FIFO lock, cross-session parallelism,
│ + LiveExecutionStage Sync              │  Tier 3 → Layer 4 `ActionConfirmCard`
└───────────────┬────────────────────────┘
                │ Reuses backend session handle (Codex / Claude / ACP / Antigravity)
                │ + auto history rehydration on process restart / expiry
                ▼
┌────────────────────────────────────────┐
│ Authorized Repo (`in-place`) or        │  Real file edits, local builds/tests,
│ Managed `git-worktree` Isolation       │  structured `git diff` & test extraction
└────────────────────────────────────────┘
```

### Key Properties
- **Persistent Session Handle & Auto-Rehydration**: Each coding sub-session receives a durable `codingSessionId` persisted in SQLite (`coding-sessions.sqlite`) alongside its backend session reference (`backendSessionRef`), turn summaries, branch metadata, and pending approvals. Follow-up instructions reuse the underlying backend session directly; if a backend process restarts or expires, `CodingSessionManager` automatically rehydrates the next turn with saved turn history and the live `git diff --stat`.
- **True Concurrency Across Sessions, Safe Serialization Within a Session**: Multiple distinct `codingSessionId` sessions run in parallel under a global concurrency semaphore, while concurrent calls to the same `codingSessionId` serialize FIFO (or interrupt cleanly when `interruptRunning: true` is passed).
- **Live Execution Stage Sync**: Every sub-session lifecycle phase (`starting` → `worktree_ready` → `agent_running` → `extracting_diff` → `waiting_confirmation` / `completed`) streams into `TaskExecutionRegistry` so `LiveExecutionStage` and sidebar micro-status reflect real-time progress.

---

## 2. Workspace Modes: `in-place` vs `git-worktree`

| Mode | Best For | Isolation & Cleanup |
| --- | --- | --- |
| **`in-place`** | Quick single-file tweaks, focused bug fixes, running tests in an existing checkout | Operates directly inside the authorized repository directory (`cwd = repoRoot`). |
| **`git-worktree`** | Multi-file features, risky refactors, parallel coding tasks on the same repository | Creates an isolated managed worktree under `<dataDir>/worktrees/<codingSessionId>` on a dedicated branch (`unapp/<shortId>`), leaving your main working tree untouched. |

### Safe Worktree Cleanup (`cleanup_worktree`)
Calling `coding_session_control` with `action: "cleanup_worktree"` (or `POST /api/coding-sessions/:id/control`) inspects the worktree before removal:
- **Protected by default**: Refuses to delete a worktree that still has uncommitted changes or unmerged commits unless `force: true` is explicitly passed.
- **Clean removal**: Removes clean/merged worktrees cleanly and optionally deletes the session branch when `deleteBranch: true`.

---

## 3. Multi-Turn Same-Session Follow-Up Loop

Every engineering result renders a `CodingSessionCard` carrying its `codingSessionId` (`cs_...`). Users can continue working inside the exact same sub-session through two seamless paths:

1. **Inline Composer & Quick Actions on `CodingSessionCard`**: Type a follow-up instruction (or click preset chips like **Run tests**, **Review edge cases**, **Prepare commit**) directly inside the card. Dispatches carry structured context (`codingSessionId`, `repo`, `branch`, `targetEndpoint: "/api/coding-sessions/:id/send"`) so the PA calls `coding_session_send` on the same `codingSessionId` and refreshes the canvas without losing prior context.
2. **Direct Host REST Endpoint (`POST /api/coding-sessions/:id/send`)**: Appends a follow-up turn directly to the same `codingSessionId`, advances `turnIndex` (`Turn 1 → Turn 2 → ...`), preserves the backend session handle, extracts cumulative diffs, and notifies the canvas.

---

## 4. Three-Tier Engineering Safety Boundaries

`CodingActionGuard` enforces strict fail-closed engineering guardrails aligned with UnApp's authorized folder model (`allowedLocalDirs`):

| Tier | Scope | Policy |
| --- | --- | --- |
| **Tier 1 — Read-Only** | Inspecting files, `git status`, `git diff`, `git log`, search | Auto-allowed inside authorized repository boundaries. |
| **Tier 2 — Scoped Local Engineering** | Editing/creating source files, running `npm test`, typechecks, builds, local commits inside the authorized repository or its managed `git-worktree` | Allowed within the authorized repository/worktree boundary; out-of-bounds paths and sensitive credential directories (`.ssh`, `.aws`, `.gnupg`, `.env*`, `vault.key`) are hard-blocked or escalated. |
| **Tier 3 — High-Impact / External / Destructive** | `git push`, `gh pr create/merge`, `git reset --hard`, `git clean -fd`, `git branch -D`, `npm publish`, destructive shell commands, out-of-bounds writes/deletes | Always intercepted with `status: "requires_confirmation"`, a bound one-time `confirmationToken`, and a Layer 4 `ActionConfirmCard` proposal (`POST /api/tasks/approvals/:proposalId/decide` or `coding_session_control` `action: "confirm"`). |

---

## 5. Built-In MCP Tools & Host REST API

All 5 tools are mounted in UnApp's unified built-in MCP server (`bridge/server.ts app-access` / `mcp-server.mjs app-access` and dedicated `bridge/server.ts coding-sessions`) as well as the host action driver registry (`coding_session.*`), allowing Codex, Claude Code, Antigravity, and ACP backends to orchestrate coding sub-sessions consistently:

| MCP Tool | Host HTTP Endpoint | Purpose |
| --- | --- | --- |
| `coding_session_start` | `POST /api/coding-sessions` | Start a persistent sub-session (`in-place` or `git-worktree`) and run Turn 1. |
| `coding_session_send` | `POST /api/coding-sessions/:id/send` | Send a follow-up instruction to the same `codingSessionId` (Turn 2+). |
| `coding_session_inspect` | `GET /api/coding-sessions/:id` | Inspect session metadata, turn history, full diff, or single-file diff (`?filePath=...`). |
| `coding_session_list` | `GET /api/coding-sessions` | List persisted coding sessions (filterable by `taskId`, `status`, `limit`). |
| `coding_session_control` | `POST /api/coding-sessions/:id/control` | `stop` active turn, `confirm` a Tier 3 action, or `cleanup_worktree`. |

---

## 6. Adaptive Canvas Coding Components & Privacy-Safe Share

All coding UI blocks are registered in `src/openui/spec.ts` and `src/openui/library.tsx` and lazy-loaded inside `OpenUICanvas` (zero main-bundle bloat):

- **`CodingSessionCard` + `CodingQuickAction`**: Session control header (session ID, agent/model, repo/branch, `git-worktree` badge, turn indicator, status pill), concise summary, pending Tier 3 approval bar, preset follow-up chips, and inline same-session composer.
- **`CodeDiffViewer` + `CodeDiffFile`**: Structured changed-files summary (`+additions / -deletions`), per-file status badges (`M`/`A`/`D`/`R`), collapsible Unified Diff review with automatic long-diff folding, and one-click path/patch copy.
- **`TestRunSummary` + `TestRunItem`**: Collapses to a single compact green summary row when all checks pass; automatically expands concise error summaries when any check fails.
- **Offline `.html` Share Path Sanitization**: Exporting any coding canvas to standalone `.html` runs `sanitizeCodingPathsForShare` alongside `scrubSensitiveText`, rewriting personal absolute user home paths (macOS, Linux, Windows, WSL, and `file://` home URIs) into `~/...` or project-relative paths while preserving public URLs.
