# Managed MCP Connectors (Read-Only & Two-Phase Controlled Writes)

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](MCP_CONNECTORS.zh-CN.md)

UnApp manages all external and local data connectors through its loopback MCP Host (`bridge/host.ts`). Every connector enforces explicit per-browser grants, strict Zod I/O schemas, `readOnlyHint` annotations, `Dataset` + `DataBinding` hydration into classic archetypes, **immediate revocation clearing**, and **host-enforced two-phase confirmation (`write_preview` → `confirm`)** for controlled write actions.

---

## 1. `local-files` — Controlled Local Workspace Connector

Implemented in `bridge/localFiles.ts` and exposed over stdio in `bridge/server.ts`.

### Zero-Config Default & Custom Whitelist Root
- **Zero-config default**: Points to the built-in sample directory `bridge/sample-workspace/`.
- **Visual Runtime Settings**: Open **Settings → General → Authorized local folders** (`/api/runtime/settings`) to manage whitelisted directories at runtime (persisted to `~/.config/unapp/runtime.json` with `0600` permissions, or `UNAPP_RUNTIME_CONFIG` for isolated tests). The server strictly rejects `/`, system directories, `~`, and sensitive user folders (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config`, `~/.kube`, `~/.codex`, etc.).
- **Environment override**: Set `UNAPP_LOCAL_FILES_ROOT=/path/to/folder` before starting UnApp preview (takes precedence over `runtime.json`).

```sh
UNAPP_LOCAL_FILES_ROOT=~/notes npm run preview
```

### Read-Only & Two-Phase Controlled Write Tools
| Tool | Mode | Purpose |
| --- | --- | --- |
| `list_files` | `readOnlyHint: true` | Lists safe files and subdirectories under the allowed root or relative folder |
| `search_text` | `readOnlyHint: true` | Bounded case-insensitive text search across non-binary, non-sensitive files |
| `read_excerpt` | `readOnlyHint: true` | Reads a bounded line slice (`startLine`, `maxLines`) of a single safe text file |
| `workspace_summary` | `readOnlyHint: true` | Returns file/folder counts, byte totals, extension breakdown, and recent files |
| `append_note` | Two-phase write only | Safely appends text to an existing `.md` / `.txt` note inside root; re-checks `mtimeMs` + `sha256` before write to prevent silent overwrite conflicts |
| `create_draft` | Two-phase write only | Atomically creates (`O_CREAT \| O_EXCL`) a new `.md` / `.txt` draft inside root; strictly refuses overwriting existing files or deleting any file |

### Security Boundaries (Unit-Tested)
1. **Realpath Root Boundary**: Resolves both root and target via `fs.realpathSync` and verifies `targetReal === rootReal || targetReal.startsWith(rootReal + sep)`.
2. **Traversal & Absolute Path Blocking**: Rejects `..`, `.` segments, leading `/`, `~`, `\\`, drive letters (`C:`), and control characters before touching the filesystem.
3. **Symlink Escape Prevention**: Walks every path segment with `lstatSync` + `realpathSync`; rejects broken symlinks, symlinks targeting outside root, in-root symlinks pointing at sensitive files, and **all writes through any symlink**.
4. **Sensitive Credential Denylist**: Blocks `.git`, `.env`, `.env.*`, `*.key`, `*.pem`, `*.p12`, `*.pfx`, `*.crt`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`, `.aws`, `.ssh`, `secrets.json`, `credentials.json`, and `services.json`.
5. **Size, Extension & Binary Protection**: Enforces a `256 KiB` text limit, blocks binary files, and restricts writes strictly to `.md` and `.txt`.
6. **Two-Phase Host Gate**: Direct `{ op: "call", tool: "append_note" | "create_draft" }` is schema-rejected at `bridge/host.ts`. Every write requires `{ op: "write_preview" }` (generating a single-use 120s token with full preview) followed by explicit user `{ op: "confirm", token }`.

---

## 2. `github` — Controlled GitHub Issues, PRs, Repos & Comments Connector

Implemented in `bridge/githubMcp.ts` and exposed over stdio in `bridge/server.ts`.

### Read-Only & Two-Phase Controlled Write Tools
| Tool | Mode | Purpose |
| --- | --- | --- |
| `list_issues` | `readOnlyHint: true` | Lists repository issues (filters out pull requests on GitHub REST `/issues`) |
| `list_issue_comments` | `readOnlyHint: true` | Reads comments on an issue or PR (including isolated mock comments for immediate readback) |
| `list_prs` | `readOnlyHint: true` | Lists pull requests with draft state, head/base branches, author, and labels |
| `search_repos` | `readOnlyHint: true` | Searches repositories sorted by stars |
| `comment_issue` | Two-phase write only | Submits a comment to `owner/repo` `#issueNumber` after preview + explicit confirmation |

### Two Operating Modes
1. **Offline Mock (`mode: "mock"`)**: Zero-config, zero-network fixtures that hydrate directly into UnApp's `inbox` (GitHub Issue Triage) and `board` (GitHub PR Board) classic archetypes. Confirmed `comment_issue` writes to isolated in-memory state so `list_issues` and `list_issue_comments` reflect the new comment immediately.
2. **Live REST (`mode: "live"`)**:
   - Without a token: performs public read-only queries against `https://api.github.com` (live `comment_issue` is rejected without `GITHUB_TOKEN`).
   - With `GITHUB_TOKEN`: attaches `Authorization: Bearer <token>` on the server side only. **`GITHUB_TOKEN` is never returned to the browser, never logged, and never persisted in `localStorage` or SQLite.**
   - Optional `UNAPP_GITHUB_ALLOWED_REPOS=owner/repo1,owner/repo2` restricts which repositories may receive live comments.
   - Custom API base (`UNAPP_GITHUB_API_BASE`): allows pointing at a local mock HTTP server (`http://127.0.0.1:<port>`) for offline integration tests, or an HTTPS GitHub Enterprise endpoint.
   - Clean error handling for HTTP `401`, `403` (rate limit vs. forbidden), `404`, and `429` without echoing tokens.

```sh
GITHUB_TOKEN=ghp_your_readonly_token npm run preview
```

---

## 3. Dataset Hydration & Immediate Revocation Clearing

1. Opening **Workspace Files (`local-files`)**, **GitHub Issues (`inbox`)**, or **GitHub PR Board (`board`)** connects the MCP service, requests read authorization, and hydrates rows through `hydrateMiniMcpDataset` (`src/data/store.ts`) using controlled dataset IDs (`mcp:local-files:list_files`, `mcp:github:list_issues`, `mcp:github:list_prs`).
2. Clicking **Revoke access** (either in the Studio connector bar or in **MCP Services**) calls `{ op: "revoke", id }` on the MCP Host and runs `revokeCapabilityInWorkspace`:
   - Sets the dataset status to `"revoked"`, deletes `data` and `readKey`, and empties `task.rows`.
   - Emits `capability:revoked` on `dataChannel`, immediately clearing any open `local-files` text search results or file excerpts.
   - Rejects further tool calls until the user explicitly re-authorizes read access.

---

## 4. Service Market (7 Categories · 26+ Plugins), Authorized Local Folders & Compatibility

- **Built-In Service Market (`bridge/servicePlugins.ts`, `bridge/pluginDrivers/*`, `src/ServiceStorePanel.tsx`)**: Lazy-loaded Service Market accessible from both the PA rail and **Settings → Service Market**, organizing 26+ global and regional plugins across 7 categories (Search, Shopping, Maps & Travel, News & Knowledge, Email, Productivity, and Custom plugins). Includes zero-token dual-layer product/place/article detail enrichment, pure TLS read-only IMAP email connectors (QQ Mail, 163 Mail, Gmail, iCloud, Outlook; strictly read-only `EXAMINE`), custom HTTP service registration, and shared SSRF guards.
- **Multi-Folder Read-Only Local Access (`allowedLocalDirs` / `localDir`)**: Whitelist multiple local folders in **Settings → General** (same `realpath` containment and sensitive-directory denylist as `local-files`) and attach a specific folder per task directly from the composer so supported local agents inspect real project folders read-only.
- **Google Workspace OAuth + PKCE & Offline Mock**: Fully preserved under **Settings → Service Market** (or via `#google` / `#google-mock` direct links, `/api/google` and `/api/mock-google`). See [GOOGLE.md](GOOGLE.md) and [GOOGLE-MOCK.md](GOOGLE-MOCK.md).
- **External Read-Only HTTPS MCP Overrides**: Deployment owners can still override any managed service ID in `~/.config/unapp/services.json` (`chmod 600`) with a Streamable HTTP HTTPS endpoint and optional server-only Bearer token. See [MCP.md](MCP.md).

---

## 5. 3-Tier Personal Agent Execution Policy & Multi-Step Task Approvals

Beyond classic two-phase MCP writes, UnApp provides a unified **3-Tier Execution Policy** (`bridge/executionPolicy.ts`) and **Multi-Step Task Runner** (`bridge/taskRunner.ts`) wired to OpenUI Layer 4 (`TaskProgress` + `ActionConfirmCard` + `Mutation(...)`) over `/api/tasks/*`:

| Tier | Policy | Examples | Human Confirmation |
| --- | --- | --- | --- |
| **Tier 0 · Read & Research** | `auto` | `weather`, `web_search`, read-only `github`, reading files inside linked folders | Automatic |
| **Tier 1 · Scoped New Drafts** | `scoped` | Non-overwriting `local_files.save_file` / `local_files.create_draft` inside a linked folder when **Settings → General → Execution & Safety → Allow creating new drafts directly in linked folders** is toggled ON (default OFF) | Automatic only when toggle is ON and target file does not yet exist |
| **Tier 2 · High-Consequence / External** | `confirm` | Overwriting/appending/renaming existing local files, `github.comment_issue`, `github.create_issue`, `webhook_post`, and extensible `computer_use.*` actions | **Mandatory** inline `ActionConfirmCard` with editable fields & cryptographic one-time `proposalId` |
| **Hard-Blocked Redlines** | `deny` | `.ssh`, `.gnupg`, `.aws`, `.env*`, `vault.key`, `vault.enc.json`, `companion-devices.json`, path traversal, symlink escapes, or unauthenticated remote origins | Always blocked (`403`) |

All `/api/tasks/*` endpoints enforce loopback/same-origin and `accessAuth` / Mobile Companion authentication, release active `BridgeConcurrencyScheduler` slots while suspended in `waiting_approval` or `paused`, and keep one-time `proposalId` tokens strictly in memory.
