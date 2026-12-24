# Google Workspace Read-Only Connector

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](GOOGLE.zh-CN.md)

Open **[Google Workspace](http://127.0.0.1:4217/#google)** (or **MCP services → Google Workspace → Live Google**). Use a dedicated non-private test account. Each service requires explicit consent. For zero-network testing without any Google account, see [Google Offline Mock](GOOGLE-MOCK.md).

---

## 1. Setup Steps

1. In [Google Cloud API Library](https://console.cloud.google.com/apis/library), enable the required **MCP services and base APIs** (listed below) in a non-production project. Complete Branding and Audience under Google Auth Platform ([official guide](https://developers.google.com/workspace/guides/configure-mcp-servers)), adding your test account to Test users.
2. In [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients), create a **Web application** OAuth client, check **Use this client for an AI-powered agent**, and set the exact Authorized redirect URI to:
   ```text
   http://127.0.0.1:4217/api/google/callback
   ```
3. Save the downloaded Web OAuth client JSON privately on the host machine at `~/.config/unapp/google.json` with `0600` permissions (never paste secrets into the UI or prompts):
   ```sh
   install -d -m 700 ~/.config/unapp
   chmod 600 ~/.config/unapp/google.json
   ```
4. Restart `npm run preview`, open the Google Workspace panel, click **Check connection** (public anonymous probe, no OAuth tokens sent), and sign in to each required service individually.
5. Click **Disconnect & clear token** to erase the session token (and its encrypted vault entry) at any time. To revoke provider-side access, visit [Google Account Connections](https://myaccount.google.com/connections).

---

## 2. Official Endpoints & Minimal Read-Only Scopes

All scopes are prefixed with `https://www.googleapis.com/auth/`. Each login requests one exact scope and rejects tokens carrying extra scopes. All tools must declare `readOnlyHint: true`.

| MCP Endpoint | Base API | Read-Only Scope | Capabilities & Limits |
| --- | --- | --- | --- |
| `https://gmailmcp.googleapis.com/mcp/v1self` | `gmail.googleapis.com` | `gmail.messages.readonly` | `search_threads` — inbox last 30 days `filename:ics`, up to 10 threads; returns subjects and mail dates only (no message bodies, attachments, or replies). |
| `https://calendarmcp.googleapis.com/mcp/v1self` | `calendar-json.googleapis.com` | `calendar.freebusy` | `suggest_time` + official `freeBusy.query` — availability intervals and suggested slots only (no event titles, details, or writes). |
| `https://sheetsmcp.googleapis.com/mcp/v1self` | `sheets.googleapis.com` | `spreadsheets.readonly` | `get_values` — first sheet `A1:C20` range of the specified spreadsheet ID. |
| `https://drivemcp.googleapis.com/mcp/v1self` | `drive.googleapis.com` | `drive.metadata.readonly` | `search_files` (optional) — spreadsheet titles and IDs only (up to 10, no content snippets). |

---

## 3. Security & Diagnostics

- **Strict Isolation**: Responses stay panel-local and are never saved into browser `localStorage`, SQLite, or sent to any model provider.
- **Restart-Safe Encryption**: Active OAuth tokens are encrypted via the host AES-256-GCM vault (`~/.config/unapp/vault.enc.json`, `0600`); see [Deployment Guide](DEPLOYMENT.md).
- **Optional Proxy**: If your environment requires a local proxy for Google HTTPS endpoints, configure `deploy/google-proxy.json` (`bridge/googleTools.ts` tunnels only fixed Google HTTPS hosts with full TLS verification).
- **Connectivity Probe**: Run `npm run check:google` (or `npm run check:google -- sheets`) to verify endpoint reachability and anonymous MCP `initialize` / `tools/list` without sending credentials.
