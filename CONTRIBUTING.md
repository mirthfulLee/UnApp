# Contributing to UnApp

Thank you for your interest in contributing to **UnApp**! UnApp is MIT-licensed and prioritizes clean architecture, strict security boundaries, fast local startup, and deterministic offline verification.

Please read our [Code of Conduct](CODE_OF_CONDUCT.md) and [Security Policy](SECURITY.md) before opening an issue or pull request.

---

## Prerequisites

- **Node.js 24+** (uses built-in `node:sqlite` and native TypeScript type stripping for `node --test`; no native C++ build toolchain required).
- **npm 10+** (bundled with Node.js 24).
- **Playwright Chromium** (optional, required only when running browser E2E regressions).

---

## Repository Map (`Core` vs. `Extensions`)

```text
unapp/
├── src/
│   ├── ui/               # Pure, side-effect-free protocols (protocol, archetypes, datasets, stream, navigation, responsive, guards)
│   ├── data/             # Four-layer Dataset store & DataBinding event channel
│   ├── runtime/          # Lightweight zero-telemetry MIT AG-UI React runtime (@ag-ui/client)
│   ├── storage/          # Async StorageAdapter (BrowserStorageAdapter, ServerStorageAdapter, dirty-check controller)
│   ├── extensions/       # ExtensionRegistry + built-in pluggable extensions (soul, multi-pa, harness-evolution)
│   ├── harness/          # Declarative L1/L2 harness surface, immutable kernel, trace collector, shadow replay ledger
│   ├── services/         # Pure MCP service contracts
│   └── *.tsx / *.ts      # Core Workspace, StudioView, CrossAppBriefing, intra-PApp router, timeline rail, Service Market, Usage panel, ErrorBoundary, i18n
├── bridge/
│   ├── providers/        # Unified agent catalog & drivers (codex, antigravity/acp, claude, ag-ui, openai-compatible)
│   ├── pluginDrivers/    # Built-in 7-category service plugin drivers (search, shopping, travel, IMAP mail, HTML reader)
│   ├── servicePlugins.ts # 26+ built-in & custom service plugin host with SSRF guard
│   ├── crossAppResearch.ts # Multi-hop cross-app research & curation pipeline
│   ├── agentUsage.ts     # Read-only subscription quota probes & 0600 local usage ledger
│   ├── promptOptimizer.ts # Prefix-stable prompt caching & compact delta optimizer
│   ├── host.ts           # Loopback MCP Host & two-phase write confirmation gate
│   ├── localFiles.ts     # Whitelisted local workspace MCP connector
│   ├── githubMcp.ts      # Offline mock + live REST GitHub MCP connector
│   ├── workspaceDb.ts    # Node 24 built-in node:sqlite Schema v2 partitioned persistence
│   ├── sessionVault.ts   # AES-256-GCM restart-safe authorization vault
│   ├── accessAuth.ts     # Fail-closed multi-device personal auth & CSRF/Origin guard
│   └── runtimeConfig.ts  # 0600 runtime settings store (~/.config/unapp/runtime.json)
├── scripts/              # macOS LaunchAgent helper CLI (macos-service.mjs)
├── deploy/               # LaunchAgent plist template & systemd service unit
├── docs/                 # Active bilingual documentation (see docs/README.md)
└── tests/                # Offline Node unit tests (*.test.ts) & Playwright browser regressions (*.spec.ts)
```

For a deeper architectural walkthrough, read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Local Verification Commands

```sh
# 1. Install dependencies cleanly
npm ci

# 2. Type-check & production build (must have 0 TS errors, 0 circular chunks, 0 >500 kB chunk warnings)
npm run build

# 3. Run all offline Node.js unit tests (zero external network or paid model calls)
npm test

# 4. Run the local preview server on http://127.0.0.1:4217/
npm run preview
```

### Running Offline Playwright Browser Tests

Always isolate test runs with temporary paths so they never touch your personal SQLite database, encrypted vault, or runtime config:

```sh
TMP_DIR=$(mktemp -d /tmp/unapp-pw-XXXXXX)
UNAPP_WORKSPACE_DB="$TMP_DIR/workspace.sqlite" \
UNAPP_VAULT_DIR="$TMP_DIR/vault" \
UNAPP_RUNTIME_CONFIG="$TMP_DIR/runtime.json" \
npm run preview &
SERVER_PID=$!

# On Linux/WSL with bundled browser libs, prefix with:
# LD_LIBRARY_PATH="$PWD/node_modules/.browser/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" FONTCONFIG_FILE="$PWD/tests/fonts.conf"
npx playwright test tests/*.spec.ts --workers=1 --reporter=list --grep-invert "Real WSL"

kill "$SERVER_PID"
rm -rf "$TMP_DIR"
```

---

## Architectural & Security Red Lines

1. **Zero-Telemetry MIT Core**: Never re-introduce telemetry beacons, enterprise notices, or non-MIT dependencies into Core. Core must always boot standalone via `?extensions=none`.
2. **Pure Declarative View Specs**: `ViewSpec`, `Archetype`, `DataBinding`, `NavigationConfig`, and stream/patch ops must **never** embed business rows, grant permissions, inject arbitrary JS/HTML/URLs, or bypass host confirmation.
3. **Controlled MCP, Two-Phase Writes & Secret Isolation**:
   - Never hardcode tokens or write `GITHUB_TOKEN`, API keys, OAuth tokens, or session cookies into `localStorage`, `sessionStorage`, or SQLite.
   - Read-only MCP tools must declare `readOnlyHint: true`.
   - Write tools must go through host-enforced `write_preview` (one-time token, never persisted) → `confirm`.
   - `local-files` must maintain `realpath` containment, symlink-escape rejection, sensitive file denylisting (`.env*`, `*.key`, `*.pem`, `id_rsa*`, `.git`), and size/binary guards.
   - Revoking a capability must clear bound datasets and encrypted vault entries immediately.
4. **Bundle Budget**: Keep entry chunks strictly under `500 kB` (lazy-load secondary panels and archetype renderers) with zero circular chunk warnings.
5. **Bilingual Docs & Hygiene**:
   - English (`*.md`) is the default user-facing language; keep Chinese mirrors (`*.zh-CN.md`) synchronized for user-facing and architectural changes.
   - Never commit personal absolute paths, private IP addresses, or broken relative links/anchors. Active documentation hygiene is automatically verified by `npm test`.

---

## Pull Request Checklist

Before opening a pull request, confirm:

- [ ] `npm run build` succeeds with 0 TypeScript errors, 0 circular chunk warnings, and 0 chunks `>500 kB`.
- [ ] `npm test` passes completely offline with new or updated unit tests covering your change.
- [ ] Relevant offline Playwright specs pass when UI, navigation, streaming, or MCP flows are touched.
- [ ] All security red lines (pure view specs, two-phase writes, secret isolation, `?extensions=none` pure Core startup) remain intact.
- [ ] User-facing changes update both English (`*.md`) and Chinese (`*.zh-CN.md`) documentation with zero broken links.
