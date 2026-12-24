# Architecture Notes

1. View specs describe layout and controlled slots only — never business rows.
2. Datasets are scoped to explicit capabilities (`local`, `mcp:local-files`, `mcp:github`).
3. Revoking a capability clears bound dataset payloads immediately across all open tasks.
4. Confirmable writes always pass through host-controlled confirmation gates.
