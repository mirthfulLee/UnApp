# Service Workflows & Custom HTTPS MCP

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](MCP.zh-CN.md)

UnApp supports multi-service workflow composition via the loopback MCP Host (`bridge/host.ts`). For the `local-files` and `github` connectors, see [Managed MCP Connectors](MCP_CONNECTORS.md); for Google Workspace, see [Google Connector](GOOGLE.md).

---

## 1. Entry Points & Workflow Steps

Use **Plan attendance**, **New task → Combine services manually**, or a prompt such as *"Plan meeting attendance from an invite, check conflicts, compare routes and add to calendar"*. A generated plan selects typed workflow steps only; all actions on the board execute through the MCP SDK, never through the language model directly.

1. Open **MCP services** to inspect built-in local stdio samples (invites, sample SQLite calendar, `bridge/meeting.csv` budget table, and optional live OSRM driving routes). Connect and grant only the minimum access required.
2. Load an invitation, check calendar conflicts, pick an origin, and compare routes. Built-in transit entries are offline fixtures; optional live driving queries public OSRM coordinates (no live traffic, no personal/meeting data sent).
3. Review a proposed calendar addition before committing to the local sample SQLite calendar (`~/.local/share/unapp/<browser-uuid>.sqlite`). Confirmation uses a time-limited one-time token and re-checks conflicts and duplicates inside a transaction. Nothing sends mail or writes to an external calendar.

---

## 2. Architecture & Security Boundaries

- **Managed MCP Host (`bridge/host.ts`)**: Uses `@modelcontextprotocol/sdk` (`1.32.2`) to launch isolated stdio servers (`bridge/server.ts`), performing real MCP `initialize`, `listTools`, `callTool`, and `readResource` calls.
- **Sandboxed MCP Apps Resource**: The packaged budget table uses `@modelcontextprotocol/ext-apps` (`1.7.5`) `registerAppTool` / `registerAppResource` inside a script-free, empty-sandbox iframe; arbitrary third-party apps or open message bridges are never loaded.
- **Controlled UI Surface**: Validated plans emit a restricted subset of [A2UI v0.9.1](https://a2ui.org/specification/v0.9.1-a2ui/) (`Column`, `inbox`, `agenda`, `routes`, `sheet`, `save`) rendered strictly with native React controls.
- **Provider Isolation**: Do not register UnApp MCP servers inside external CLI configs (such as Codex CLI); keep model inference read-only and isolated.

---

## 3. External Read-Only HTTPS MCP Overrides

Deployment owners may override a built-in service ID with a trusted read-only HTTPS Streamable HTTP MCP endpoint by creating `~/.config/unapp/services.json` (`chmod 600`) on the host machine and restarting the preview server.

Example shape (placeholder URL):

```json
{
  "calendar": {
    "url": "https://calendar.example.invalid/mcp",
    "tool": "busy_slots"
  }
}
```

Security rules enforced by the host:
- Embedded URL credentials, query strings, and HTTP redirects are rejected.
- Optional `bearer` tokens remain strictly server-side and are never returned to the browser.
- Override tools must declare `readOnlyHint: true` and match the structured I/O contracts in `src/services/contracts.ts`.
- External mail or calendar overrides are strictly read-only and cannot write events.
- Stored service data and user text keep their original wording when switching UI languages; reconnect to refresh localized built-in fixtures.
