# Google Offline Mock

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](GOOGLE-MOCK.zh-CN.md)

Open **[Google Offline Mock](http://127.0.0.1:4217/#google-mock)** (or select **MCP services → Google Workspace → Offline mock**). No Google account, OAuth config, token, public network, or model call is required. This is an isolated fixture adapter — never an automatic fallback for a failed live request.

---

## 1. Quick Walkthrough

1. Click **Reset sample** to restore the **Normal** scenario (`2030-04-06`, Asia/Shanghai). Query Gmail ICS invitations to inspect sample meetings (`Design review` at `10:00` and `Quarterly budget` at `14:00`).
2. Query Calendar availability to see `10:00–11:00` marked busy (triggering a conflict for `Design review`), switch to `Quarterly budget` (`14:00`, no conflict), and request suggested slots.
3. Search Drive spreadsheets (`budget` / `travel`) and read `A1:C20` via Sheets.
4. Switch scenarios between **Empty**, **Auth expired (401)**, and **Service error (503)** to verify deterministic error handling and recovery without redirects or external traffic.

---

## 2. Isolation & Offline Verification

- **Dedicated Endpoint**: The UI calls `/api/mock-google` with `credentials: "omit"`, accepting only validated scenario and read-only query payloads while rejecting tokens, auth headers, or arbitrary URLs. Live OAuth continues to use `/api/google` independently.
- **In-Process Protocol Fidelity**: `bridge/googleMock.ts` executes the real MCP SDK `initialize`, `tools/list`, `tools/call`, and schema validation flow in memory with zero external DNS or network calls.
- **Automated Regression**:
  ```sh
  # Offline protocol & fault tests (blocks global fetch and TCP)
  node --test tests/googleMock.test.ts

  # Full mock regression with preview running on 127.0.0.1:4217
  npm run test:mock
  ```
