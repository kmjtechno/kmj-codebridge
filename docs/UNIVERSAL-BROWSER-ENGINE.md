# KMJ Universal Agentic Browser Engine

Additive, local-first, zero-additional-cost browser architecture for KMJ CodeBridge.

## Security & Governance Invariants

- **Trusted Host Grants Only**: All active browser sessions require a registered, unexpired, in-memory grant from `BrowserGrantRegistry` (`src/browser-grants.js`). Restarting the agent clears all grants (fail closed).
- **Origin & Network Isolation**: Exact HTTPS origin matching, off-origin redirect denial (`authorizeBrowserNavigation`), and public-IPv4-only DNS resolution checks (`assertResolvedAddressesPublic`) block SSRF and private-network access.
- **Local-First Resource & Concurrency Caps**: `BrowserSessionManager` and `UniversalBrowserMissionControl` enforce a maximum of **5 concurrent browser sessions** (`BROWSER_MAX_CONCURRENT_SESSIONS = 5`), **5 active owner jobs** (`BROWSER_MAX_OWNER_JOBS = 5`), minimum **256 MB** free memory, and **2.0** max load per CPU.
- **Honest Status Separation**: Every operation in `src/browser-operation-registry.js` explicitly marks `status: "tested"` or `status: "planned"`. Invoking any `planned` operation fails closed with `BROWSER_OPERATION_PLANNED_NOT_ENABLED`.
- **ModelFabric-Only Vision**: Optional visual analysis operations require verified-free ModelFabric routes, explicit host consent, mandatory sensitive-selector redaction, and explicit `dataConsentVerified === true` (zero implicit screenshot transfer, zero paid or local fallback).
- **Signed One-Click Updates & Owner Gates**: Live host updates and production activations remain owner-gated through the signed updater and Supervisor units; no unapproved auto-deployment.

## Implemented Additive Modules

- `src/browser-operation-registry.js` + `tests/browser-operation-registry.test.js`: 56-operation typed catalog (18 tested, 38 planned) and origin-locked `BrowserSessionManager`.
- `src/browser-visual-and-vision.js` + `tests/browser-visual-and-vision.test.js`: Authorized PNG screenshot delivery with mandatory sensitive-selector redaction, desktop/tablet/mobile responsive UI/UX matrix receipts, ModelFabric-only verified-free vision requests, and bounded UI auto-fix draft/retest contracts.
- `src/browser-actions-and-diagnostics.js` + `tests/browser-actions-and-diagnostics.test.js`: `ScopedBrowserActionGuard` (explicit write scopes, credential/secret input refusal, off-origin redirect block, idempotent duplicate-submit guard), sandboxed download SHA-256 verification, SEO/GEO/JSON-LD extraction, and console/network/Web Vitals diagnostics.
- `src/browser-mission-control.js` + `tests/browser-mission-control.test.js`: `UniversalBrowserMissionControl` exposing the secret-free 56-operation catalog snapshot, local-first resource budget guard, bounded parallel sessions, and tamper-evident SHA-256 hash-chained receipt ledger.
- `src/browser-runtime-adapter.js` + `tests/browser-runtime-adapter.test.js`: `UniversalBrowserRuntimeAdapter` and `selectBrowserEngine` providing fail-closed Moli-fast-path to Chromium fallback routing with grant, origin, SSRF, and resource enforcement.
- `src/browser-catalog-tool.js` + `tests/browser-catalog-tool.test.js`: Read-only `browser_operation_catalog` MCP handler exposing the 56-operation catalog, active grant counts, and Mission Control summary without launching any browser.
- `src/browser-navigation-executor.js` + `tests/browser-navigation-executor.test.js`: Origin-locked `UniversalBrowserNavigationExecutor` for the 8 navigation operations with SSRF checks, bounded history/timeouts, and SHA-256 hash-chained receipts.
- `src/browser-dom-interaction-executor.js` + `tests/browser-dom-interaction-executor.test.js`: Scope-guarded `UniversalBrowserDomInteractionExecutor` for DOM inspection (`query`, `query_all`, `attributes`) and bounded interactions (`click`, `type`, `select_option`, `scroll`, `submit_form`) with SHA-256 hash-chained receipts.
- `src/universal-browser-engine.js` + `tests/universal-browser-engine.test.js`: `UniversalBrowserEngine` unified facade wiring grants, Mission Control, runtime adapter, navigation executor, DOM/interaction executor, catalog snapshot, and cross-module receipt-chain verification.
- `src/browser-cdp-transport.js` + `tests/browser-cdp-transport.test.js`: Zero-dependency Chrome `--remote-debugging-pipe` CDP client (`CdpPipeClient` + `BrowserCdpTransport`) supporting tabs (`open`/`list`/`switch`/`close`), compact AXTree `@eN` snapshots with navigation invalidation, `0x0` click honesty checks, `DOM.focus` + `Input.insertText` form filling, `selectOption`, `scroll`, `submitForm`, and PNG screenshots.
- `src/browser-host-grant-bridge.js` + `tests/browser-host-grant-bridge.test.js`: Strictly non-MCP trusted-host grant issuance helper (`TRUSTED_HOST_IPC`) with mandatory public-IPv4 DNS pre-navigation SSRF verification and post-redirect same-origin enforcement.
- `src/browser-mcp-tools.js` + `tests/browser-mcp-tools.test.js`: Modular fail-closed MCP tool suite (`BROWSER_MCP_TOOL_DEFINITIONS` + `BrowserMcpToolDispatcher`) exposing `browser_operation_catalog`, `browser_cdp_tabs`, `browser_cdp_snapshot`, `browser_cdp_interact`, and `browser_cdp_screenshot` over `UniversalBrowserEngine` and `BrowserCdpTransport` with trusted-host grant checks, scope enforcement, DNS/origin guards, credential refusal, redacted screenshot hashing, and SHA-256 receipt chaining.
- `src/browser-cdp-session-orchestrator.js` + `tests/browser-cdp-session-orchestrator.test.js`: End-to-end live Chrome CDP lifecycle orchestrator (`BrowserCdpSessionOrchestrator`) uniting `CdpPipeClient`, `BrowserCdpTransport`, `UniversalBrowserEngine`, and `BrowserMcpToolDispatcher` with a 5-session cap, TTL auto-pruning, bounded multi-step workflow execution (`runInteractiveSequence`, <= 25 steps, `$activeTab`), and guaranteed teardown.

## Operation Matrix (56 Granular Operations)

| Category           |  Total | Tested | Planned | Existing Backing Modules                                                               |
| ------------------ | -----: | -----: | ------: | -------------------------------------------------------------------------------------- |
| `session`          |      8 |      8 |       0 | `src/browser-grants.js`, `src/browser-runtime.js`, `src/browser-operation-registry.js` |
| `navigation`       |      8 |      0 |       8 | Planned Playwright/CDP origin-locked adapter                                           |
| `dom`              |      8 |      3 |       5 | `src/browser-semantic-qa.js`, `src/browser-agentic.js`                                 |
| `interaction`      |     10 |      0 |      10 | `src/browser-actions-and-diagnostics.js` (guard/tests) + planned live CDP executor     |
| `visual`           |      8 |      4 |       4 | `src/browser-visual-baseline.js`, `src/browser-visual-and-vision.js`, `browser_qa_*`   |
| `semantic`         |      8 |      2 |       6 | `src/browser-fast-receipt.js`, `src/browser-runtime-adapter.js`, `browser_fast_probe*` |
| `vision_artifacts` |      6 |      1 |       5 | `src/browser-mission-control.js`, `src/browser-visual-and-vision.js` (ModelFabric)     |
| **Total**          | **56** | **18** |  **38** | **Zero breaking changes to existing Chromium/Moli/grant contracts**                    |

## Compatibility Guarantee

All existing browser modules (`src/browser-grants.js`, `src/browser-runtime.js`, `src/browser-agentic.js`, `src/browser-semantic-qa.js`, `src/browser-visual-baseline.js`, `src/browser-fast-receipt.js`) and their 11 test suites remain untouched and fully compatible.
