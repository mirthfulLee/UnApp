# Local Daily Deployment, Auth & macOS LaunchAgent Guide

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](DEPLOYMENT.zh-CN.md)

This guide covers running UnApp as a daily local personal workspace on macOS (or Linux/WSL), persisting MCP & Google OAuth authorizations safely across restarts, enabling optional multi-device personal authentication over LAN or Tailscale, and configuring live background refresh for Pinned micro-apps.

---

## 1. Encrypted Authorization Persistence (Restart-Safe Vault)

UnApp encrypts granted MCP connector capabilities (`local-files`, `github`, external read-only HTTPS MCPs) and Google OAuth access tokens on disk using Node.js native **AES-256-GCM** (`bridge/sessionVault.ts`, zero third-party crypto dependencies):

- **Default directory**: `~/.config/unapp/` (`0700`)
- **Key file**: `~/.config/unapp/vault.key` (32-byte random key, `0600`)
- **Ciphertext file**: `~/.config/unapp/vault.enc.json` (`0600`, random 12-byte IV + authTag + AAD)
- **Fail-closed integrity**: Corrupted JSON, tampered authTag, wrong file owner, or overly broad permissions fail closed to an empty in-memory state without crashing the server.
- **Strict security boundaries**:
  - One-time two-phase write confirmation tokens (`write_preview` / `preview`) are **never** persisted — a server restart invalidates any unconfirmed write immediately.
  - Revoking (`revoke`) or disconnecting (`disconnect`) a service erases its encrypted entry immediately.
  - Use **Settings → Service Market → Access & Saved Permissions → Clear persisted authorizations** to wipe all saved MCP & OAuth grants at once.

### Environment Overrides (Isolation & Testing)
- `UNAPP_VAULT_DIR=/path/to/dir`: Store `vault.key` and `vault.enc.json` in an isolated directory.
- `UNAPP_VAULT_DISABLE=1`: Disable vault disk persistence entirely (memory-only sessions).

---

## 2. Multi-Device Personal Auth & Unified Workspace Scope

### Default Loopback Mode (Zero Friction)
When `UNAPP_ACCESS_TOKEN` is unset and the host is loopback (`127.0.0.1`), UnApp requires **no login prompt** and blocks non-loopback network clients automatically.

### Protected Multi-Device Mode (LAN / Tailscale)
To access your Mac's UnApp workspace from an iPhone, iPad, or secondary browser over Tailscale or a trusted LAN:

```sh
UNAPP_BIND_HOST=0.0.0.0 \
UNAPP_ACCESS_TOKEN="$(openssl rand -hex 24)" \
UNAPP_WORKSPACE_SCOPE=owner \
npx vite preview --host 0.0.0.0 --port 4217 --strictPort
```

Security invariants enforced by `bridge/accessAuth.ts`:
1. **Fail-closed startup**: Binding a non-loopback `UNAPP_BIND_HOST` (or `--host 0.0.0.0`) without `UNAPP_ACCESS_TOKEN` refuses to start.
2. **Signed `HttpOnly` session cookies**: `POST /api/auth/login` verifies the token via `crypto.timingSafeEqual` (with per-IP failure rate limiting) and issues an HMAC-SHA256 signed `HttpOnly; SameSite=Lax; Path=/` cookie (`unapp_session`). Secrets and cookies never enter `localStorage`, `sessionStorage`, or SQLite.
3. **Full `/api/*` gate**: Only `GET /api/auth/status`, `POST /api/auth/login`, `POST /api/auth/logout`, and the static frontend shell are accessible before login; all other `/api/*` endpoints return `401 Unauthorized`.
4. **Origin & CSRF guard**: Automatically permits loopback, RFC1918 LAN IPs, Tailscale CGNAT (`100.64.0.0/10`), `.local`, `.ts.net`, and explicit `UNAPP_ALLOWED_ORIGINS` (comma-separated origins) while rejecting cross-site CSRF requests.
5. **Unified Workspace Identity**: Setting `UNAPP_WORKSPACE_SCOPE=owner` (or signing in under `UNAPP_ACCESS_TOKEN`, which defaults to `owner`) shares the same SQLite workspace and encrypted MCP/OAuth authorizations across Mac and mobile browsers.

---

## 3. Live Pinned Background Refresh

Any pinned MCP micro-app (`local-files` or `github`) supports silent read-only background refresh (`src/pinnedRefresh.ts`):

- **Per-pin intervals**: `off` (default, zero background traffic), `1m`, `5m`, or `15m` — configurable in the Pin modal or the pinned view's MCP bar, and persisted to SQLite (storing only interval + sanitized 8-char FNV-1a row hashes, never raw row text or secrets).
- **Visibility-gated**: Auto-refresh runs **only** when `document.visibilityState === "visible"` (and once when returning to foreground after the interval has elapsed).
- **Zero model inference / zero writes**: Reuses only authorized read-only MCP connectors and `Dataset` channels.
- **Unread badge & Refresh All**: When an inactive pinned app changes, a calm `+N` (or `•`) badge appears next to its sidebar entry and clears automatically when opened. Use the refresh button in the **Pinned** sidebar header to refresh all pinned MCP apps at once with re-entrancy locking and per-connector fault isolation.

---

## 4. macOS LaunchAgent Setup (`scripts/macos-service.mjs`)

UnApp ships a zero-hardcoded-path LaunchAgent template at [`deploy/com.unapp.local.plist.template`](../deploy/com.unapp.local.plist.template) and a helper CLI:

```sh
# 1. Build production assets first
npm run build

# 2. Preview rendered plist safely (no files written)
npm run service:print

# 3. Preview with Tailscale / multi-device guidance
npm run service:print -- --tailscale

# 4. Write rendered plist to a temporary file for inspection
npm run service:print -- --dry-run --out /tmp/com.unapp.local.plist

# 5. Install and start user LaunchAgent (loopback 127.0.0.1:4217)
npm run service:install

# 6. Install for Tailscale multi-device access (plist written with 0600 permissions)
UNAPP_ACCESS_TOKEN="$(openssl rand -hex 24)" \
  npm run service:install -- --tailscale --use-env-token

# 7. Stop and remove LaunchAgent cleanly
npm run service:uninstall
```

Default logs are written to `~/Library/Logs/unapp/com.unapp.local.out.log` and `.err.log` with `Umask` `0077` (`63`). The generated plist sets `HOME`, pins `UNAPP_WORKSPACE_DB` to `~/.config/unapp/workspace.sqlite` (alongside `runtime.json` and the encrypted vault, safely outside `dist/`), and dynamically merges valid local CLI directories (including `~/.local/bin` and the active Node bin directory) into `PATH`.

For Linux / WSL systemd hosts, see [`deploy/personal-agent-preview.service`](../deploy/personal-agent-preview.service).
