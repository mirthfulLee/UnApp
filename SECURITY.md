# Security Policy

UnApp is designed as a **local-first, defense-in-depth** malleable UI runtime. Because UnApp combines natural-language intent generation, local filesystem/API connectors, and persistent workspace state, every layer enforces explicit, host-controlled security boundaries.

---

## Security Architecture & Trust Model

1. **Immutable Security Kernel (`src/harness/surface.ts`, `src/ui/datasets.ts`, `src/ui/navigation.ts`)**
   - Models and extensions produce pure declarative `ViewSpec`, `Archetype + Delta`, `PatchOp`, `StreamOp`, and `NavigationConfig` payloads — never arbitrary HTML, inline JavaScript, executable scripts, or direct mutation calls.
   - Strict Zod `strictObject` validators reject embedded business rows (`rows`, `data`, `items`, `records`), prototype pollution keys (`__proto__`, `constructor`, `prototype`), script/event-handler keys, dangerous URL schemes (`javascript:`, `data:`, `blob:`, `file:`), and capability-escalation fields.
   - Declarative Harness Self-Evolution is permanently restricted to L1/L2 routing and UI recipes; L3 executable code and any modification to confirmation gates, path guards, validators, or credential filters are hard-blocked.

2. **Host-Enforced Two-Phase Write Confirmation (`bridge/host.ts`)**
   - Every write tool (`local-files`: `append_note`, `create_draft`; `github`: `comment_issue`; sample calendar `add_event`) is forbidden via single-step tool execution.
   - Writes must pass through `{ op: "write_preview" }` (generating a server-only, single-use 120-second token, full diff/preview, and conflict check) followed by explicit user `{ op: "confirm", token }`.
   - One-time write confirmation tokens are **never persisted** to disk or browser storage; a server restart invalidates all pending writes immediately.

3. **Encrypted Session Vault & `0600` Credential Isolation (`bridge/sessionVault.ts`, `bridge/runtimeConfig.ts`)**
   - Granted MCP connector capabilities and Google OAuth access tokens are encrypted on disk using Node.js native **AES-256-GCM** (random 12-byte IV, authTag, AAD) at `~/.config/unapp/vault.enc.json` (`0600`) with a dedicated 32-byte key at `~/.config/unapp/vault.key` (`0600`) inside `~/.config/unapp/` (`0700`).
   - Provider API keys and endpoint tokens saved via Runtime Settings live strictly in `~/.config/unapp/runtime.json` (`0600`), are write-only (never echoed back to the browser), and are never stored in `localStorage`, `sessionStorage`, or SQLite.
   - Corrupted vault payloads, tampered authentication tags, wrong file ownership, or overly permissive file modes fail closed to an empty in-memory state.

4. **Loopback Isolation & Fail-Closed Multi-Device Auth (`bridge/accessAuth.ts`, `bridge/http.ts`)**
   - By default, UnApp binds exclusively to `127.0.0.1:4217` and enforces host, origin, `sec-fetch-site: same-origin`, custom header, and 24 KiB body guards.
   - Binding to a non-loopback address (`UNAPP_BIND_HOST=0.0.0.0` or `--host 0.0.0.0`) **refuses to start (fail-closed)** unless `UNAPP_ACCESS_TOKEN` is configured.
   - Multi-device authentication verifies tokens with `crypto.timingSafeEqual`, enforces per-IP failure rate limiting, and issues HMAC-SHA256 signed `HttpOnly; SameSite=Lax` cookies (`unapp_session`).

5. **Filesystem Containment, Symlink & Secret Guards (`bridge/localFiles.ts`)**
   - `local-files` enforces `fs.realpathSync` prefix containment against a whitelisted root directory.
   - System paths (`/`, `/etc`, `/usr`, `/System`, `~`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config`, `~/.kube`, `~/.codex`), traversal segments (`..`, `.`), absolute paths, symlink escapes, writes through symlinks, binary/oversized files (`>256 KiB`), and sensitive files (`.git`, `.env*`, `*.key`, `*.pem`, `*.p12`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`, `credentials.json`, `secrets.json`, `services.json`) are unconditionally rejected.
   - Controlled writes are limited to `.md` and `.txt` files (`append_note` re-verifies `mtimeMs` + `sha256`; `create_draft` uses atomic `O_CREAT | O_EXCL` with no overwrite or delete).

6. **Zero-XSS Declarative Markdown & Memory-Only Attachments (`src/StudioDailyViews.tsx`, `src/attachments.ts`)**
   - The `doc` archetype renders Markdown strictly into controlled React elements with zero `dangerouslySetInnerHTML` and safe URL protocol filtering.
   - Pasted images and dropped `.md`/`.csv`/text attachments reside solely in ephemeral memory and are never written to `localStorage`, `sessionStorage`, or SQLite.

7. **Immediate Revocation Clearing (`src/data/store.ts`)**
   - Revoking an MCP connector immediately transitions dependent datasets to `revoked`, wipes hydrated data and `readKey` bindings, clears open excerpts/search results, and erases the encrypted vault entry.

---

## Supported Versions

Security fixes are maintained on the latest `main` branch and current release line:

| Version | Supported |
| --- | --- |
| `0.1.x` / `main` | Yes |
| `< 0.1.0` | No |

---

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, discussions, or pull requests.

Instead, report vulnerabilities privately through GitHub Security Advisories:

- **Private Advisory**: [https://github.com/mirthfulLee/UnApp/security/advisories/new](https://github.com/mirthfulLee/UnApp/security/advisories/new)

Please include as much of the following as possible:

- Affected component or file path (e.g., `bridge/localFiles.ts`, `bridge/accessAuth.ts`, `src/ui/navigation.ts`).
- Clear reproduction steps, proof-of-concept payload, or failing test case.
- Potential impact and any suggested mitigation.

### Response Expectations

- **Initial acknowledgment**: within 72 hours.
- **Triage & severity assessment**: within 7 calendar days.
- **Coordinated disclosure**: once a fix and regression test are verified, we will publish an advisory and credit the reporter (unless anonymity is requested).
