# Local Daily Deployment, Desktop App, Mobile Companion & LaunchAgent Guide

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](DEPLOYMENT.zh-CN.md)

This guide covers packaging and installing UnApp as a standalone desktop app on **macOS and Windows**, pairing mobile devices over LAN or Tailscale via **Mobile Companion**, persisting MCP & Google OAuth authorizations safely across restarts, enabling optional multi-device personal authentication, and configuring macOS LaunchAgent and live background refresh for Pinned PApps.

---

## 1. Installable Desktop App (macOS & Windows)

UnApp isolates its desktop shell in [`desktop/`](../desktop/package.json) so ordinary Web installs (`npm ci`) and fast offline CI never download Electron binaries. When you export a desktop build, `scripts/bundle-desktop-server.mjs` bundles the UnApp bridge server, MCP helper, and static `dist/` UI into `desktop/app-bundle/`, and Electron packages everything using its own embedded Node runtime (native `node:sqlite`) — **end users on macOS and Windows do not need Node.js installed**.

### Export & Build Commands

```sh
# Optional: verify bundled server assets without packaging Electron (cross-platform, ~1s)
npm run desktop:bundle

# Export macOS UnApp.app, draggable UnApp-<version>-<arch>.dmg, and .zip into desktop/release/
npm run desktop:mac

# Export Windows UnApp-Setup-<version>.exe (NSIS) and UnApp-Portable-<version>.exe into desktop/release/
npm run desktop:win
```

- **App Identity**: `ai.unapp.desktop` · Product Name `UnApp` · multi-resolution icons committed in `desktop/build/` (`icon.icns`, `icon.ico`, `icon.png`, `tray.png`, `trayTemplate.png`) so Windows and macOS CI runners can build out of the box.
- **Code Signing**: Local open-source exports default `CSC_IDENTITY_AUTO_DISCOVERY=false` so unsigned builds succeed cleanly; developers with signing certificates can override `CSC_IDENTITY_AUTO_DISCOVERY=true` and standard `electron-builder` signing variables.
- **GitHub Actions Dual-Platform Workflow**: [`.github/workflows/desktop-release.yml`](../.github/workflows/desktop-release.yml) builds both `macos-latest` (`.dmg` + `.zip`) and `windows-latest` (`Setup.exe` + `Portable.exe`) on manual `workflow_dispatch` or `v*` tags.

### Attach-or-Spawn Port Coordination & System Tray Keep-Alive
- **Conflict-Free Startup (`desktop/hostCoordinator.mjs`)**: On launch, UnApp Desktop probes `127.0.0.1:4217` (or `UNAPP_PORT`):
  - **Attached Mode**: If a healthy local UnApp service (such as the macOS `com.unapp.local` LaunchAgent) is already running, the desktop window attaches directly and shares the exact same SQLite database and settings without port conflict — quitting the desktop app never kills the external daemon.
  - **Managed Mode**: If no service is running, the desktop app automatically launches its embedded UnApp server (`ELECTRON_RUN_AS_NODE=1`) with cross-platform CLI `PATH` enrichment (`bridge/crossPlatformEnv.ts`) and clean process-tree teardown on Quit.
- **Cross-Platform Data Directory**:
  - **macOS / Linux**: `~/.config/unapp/` (`workspace.sqlite`, `runtime.json`, `vault.enc.json`, `companion-devices.json`).
  - **Windows**: reuses `%USERPROFILE%\.config\unapp\` if it already exists; otherwise stores cleanly under `%APPDATA%\UnApp\`.
- **Menu Bar / System Tray & Security**: Closing the window hides UnApp to the macOS Menu Bar / Dock or Windows System Tray so paired mobile devices stay connected; choose **Quit UnApp** (`⌘Q` / tray menu) to exit completely. The renderer enforces `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, native `.html` PApp snapshot download dialogs, and a strict `http:` / `https:` external-link whitelist.

---

## 2. Desktop Host + Mobile Companion Pairing & Sync

UnApp supports using your Mac or Windows desktop app as the authoritative host while connecting your phone as a verified **Mobile Companion** over LAN Wi-Fi, Tailscale (`100.64.0.0/10`), or a custom reverse-proxy HTTPS domain — sharing the same PApps, SQLite state, and AI assistants in real time.

### How to Connect Your Phone
1. Keep UnApp running on your Mac or Windows desktop.
2. Open **Settings → Mobile Companion** (or click **Mobile Companion…** in the Menu Bar / System Tray).
3. Toggle **Enable mobile connection** on:
   - By default, Mobile Companion is **OFF** and UnApp listens strictly on `127.0.0.1:4217`.
   - Toggling it ON starts a dynamic `0.0.0.0:<companionPort>` listener (default `4218`, configurable `1024–65535`) with **zero server restart**, and automatically discovers reachable LAN and Tailscale IPv4 addresses while filtering loopback, link-local, and virtual bridge interfaces (Docker, WSL, Hyper-V, VMware, VirtualBox).
   - **Optional External Link / Custom Domain**: Enter your HTTPS reverse-proxy URL (e.g., `https://unapp.example.com`) to add a selectable **Custom link** capsule that generates an offline SVG QR code and copyable pairing URL for that domain.
   - **Optional Remote Connection Key**: Configure an 8+ character personal key if you want unattended remote connection over a domain or Tailscale when away from your computer.
4. Connect from your phone in either way:
   - **Scan QR Code**: Scan the pure-offline SVG QR code directly with your phone camera, or open `http://<host-ip>:<port>` in your mobile browser.
   - **Enter a Custom Desktop Link (Multi-Desktop Profiles)**: Open the mobile companion shell (or tap **Add / switch link** under **Settings → Mobile**), enter any natural desktop address (`unapp.example.com`, `https://unapp.example.com`, `mac.tailnet.ts.net:4218`, `<host-ip>:4218`, IPv6 `[fd7a:115c::1]:4218`, or a full `?pair=...` URL), and tap **Check**. Saved desktop profiles let you switch between multiple Mac/Windows hosts cleanly without cross-host workspace pollution.
5. Optional: tap **Add to Home Screen** on iOS Safari or Android Chrome (`public/manifest.webmanifest` + app icons) for a full-screen mobile app feel.

### Three-Layer Connection Matching & Security Protocol
- **Layer 1 · Persistent 4-Character Host ID Probe (`GET /api/companion/challenge`)**: Each desktop host derives a persistent, unambiguous **4-character Host ID** (excluding `0/O/1/I/L`, e.g., `7K4P`) from its `0600` host identity. Before authenticating, the mobile client verifies the `unapp-companion-v1` protocol handshake and displays the desktop's name and 4-character Host ID so you never connect to the wrong host.
- **Layer 2 · Three Complementary Verification Methods**:
  - **4-Digit Bidirectional Session Match (`POST /api/companion/match/request` → `decide` → `poll`)**: Tap **Desktop confirm** on your phone to display the same 4-digit match code (e.g., `59 · 21`, valid for 120 seconds) on both phone and desktop **Settings → Mobile**, then click **Allow** on the desktop. Approval is bound to a private per-request `pollToken` and claimed once.
  - **One-Time 6-Digit Pairing Code & QR Ticket (`POST /api/companion/pair`)**: Valid for **5 minutes**, consumed immediately on first use.
  - **Remote Connection Key One-Time Challenge-Response**: The desktop stores only a one-way salted SHA-256 verifier in `0600` storage (never plaintext). The mobile client computes a pure-TypeScript HMAC-SHA256 proof over the single-use `challengeId` + `nonce` locally (working identically over plain HTTP LAN and HTTPS origins), so the key is never sent in plaintext and proofs cannot be replayed.
- **Layer 3 · Brute-Force Lockout, Controlled CORS & Desktop-Only Admin**:
  - **Rate-Limit Lockout**: 5 consecutive wrong codes or key proofs trigger automatic cooldown lockouts and invalidate the active pairing code/challenge.
  - **SHA-256 Hashed Device Sessions & Cross-Origin Bearer Auth**: Paired devices receive a random 256-bit token stored on disk exclusively as a SHA-256 hash inside `companion-devices.json` (`0600`). Same-origin sessions use `HttpOnly; SameSite=Lax` cookies; cross-origin custom-link sessions authenticate via `Authorization: Bearer <token>` over controlled CORS without relying on third-party cookies.
  - **Fail-Closed Gate & Strict CSRF Protection**: Unpaired requests on the companion listener are restricted to public handshake endpoints; all other `/api/*` endpoints return `401`. Sensitive host controls (`PUT /api/companion/settings`, `POST /api/companion/pairing`, `POST /api/companion/match/decide`, `DELETE /api/companion/devices*`, `POST /api/runtime/settings`, `POST /api/plugins/update`, `POST /api/auth/vault/clear`) remain strictly **Desktop Host Owner only** (`403`) and reject cross-origin calls.
  - **Instant Selective Revocation**: Disconnecting any individual phone revokes its token immediately, and changing or clearing the Remote Connection Key automatically revokes sessions created with the old key while keeping LAN-paired devices intact.

---

## 3. Encrypted Authorization Persistence (Restart-Safe Vault)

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

## 4. Multi-Device Personal Auth & Unified Workspace Scope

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

## 5. Live Pinned Background Refresh

Any pinned MCP micro-app (`local-files` or `github`) supports silent read-only background refresh (`src/pinnedRefresh.ts`):

- **Per-pin intervals**: `off` (default, zero background traffic), `1m`, `5m`, or `15m` — configurable in the Pin modal or the pinned view's MCP bar, and persisted to SQLite (storing only interval + sanitized 8-char FNV-1a row hashes, never raw row text or secrets).
- **Visibility-gated**: Auto-refresh runs **only** when `document.visibilityState === "visible"` (and once when returning to foreground after the interval has elapsed).
- **Zero model inference / zero writes**: Reuses only authorized read-only MCP connectors and `Dataset` channels.
- **Unread badge & Refresh All**: When an inactive pinned app changes, a calm `+N` (or `•`) badge appears next to its sidebar entry and clears automatically when opened. Use the refresh button in the **Pinned** sidebar header to refresh all pinned MCP apps at once with re-entrancy locking and per-connector fault isolation.

---

## 6. macOS LaunchAgent Setup (`scripts/macos-service.mjs`)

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
