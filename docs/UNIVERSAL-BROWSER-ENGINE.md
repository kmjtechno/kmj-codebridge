# KMJ Universal Agentic Browser Engine

Additive, local-first, zero-additional-cost browser architecture for KMJ CodeBridge.

## Security & Governance Invariants

- **Trusted Host Grants Only**: All active browser sessions require a registered, unexpired, in-memory grant from `BrowserGrantRegistry` (`src/browser-grants.js`). Restarting the agent clears all grants (fail closed).
- **Origin & Network Isolation**: Exact HTTPS origin matching, off-origin redirect denial (`authorizeBrowserNavigation`), and public-IPv4-only DNS resolution checks (`assertResolvedAddressesPublic`) block SSRF and private-network access.
- **Local-First Concurrency Cap**: `BrowserSessionManager` enforces a maximum of **5 concurrent browser sessions** (`BROWSER_MAX_CONCURRENT_SESSIONS = 5`), aligned with CodeBridge owner job limits.
- **Honest Status Separation**: Every operation in `src/browser-operation-registry.js` explicitly marks `status: "tested"` or `status: "planned"`. Invoking any `planned` operation fails closed with `BROWSER_OPERATION_PLANNED_NOT_ENABLED`.
- **ModelFabric-Only Vision**: Optional visual analysis operations require verified-free ModelFabric routes, explicit host consent, and explicit `dataConsentVerified === true` (zero implicit screenshot transfer, zero paid fallback).

## Operation Matrix (56 Granular Operations)

| Category           |  Total | Tested | Planned | Existing Backing Modules                                                               |
| ------------------ | -----: | -----: | ------: | -------------------------------------------------------------------------------------- |
| `session`          |      8 |      8 |       0 | `src/browser-grants.js`, `src/browser-runtime.js`, `src/browser-operation-registry.js` |
| `navigation`       |      8 |      0 |       8 | Planned Playwright/CDP origin-locked adapter                                           |
| `dom`              |      8 |      3 |       5 | `src/browser-semantic-qa.js`, `src/browser-agentic.js`                                 |
| `interaction`      |     10 |      0 |      10 | Planned scoped Playwright/CDP interaction adapter                                      |
| `visual`           |      8 |      4 |       4 | `src/browser-visual-baseline.js`, `browser_qa_start`, `browser_qa_receipt`             |
| `semantic`         |      8 |      2 |       6 | `src/browser-fast-receipt.js`, `browser_fast_probe`, `browser_fast_probe_receipt`      |
| `vision_artifacts` |      6 |      1 |       5 | `src/browser-operation-registry.js` + planned ModelFabric vision adapter               |
| **Total**          | **56** | **18** |  **38** | **Zero breaking changes to existing Chromium/Moli/grant contracts**                    |

## Compatibility Guarantee

All existing browser modules (`src/browser-grants.js`, `src/browser-runtime.js`, `src/browser-agentic.js`, `src/browser-semantic-qa.js`, `src/browser-visual-baseline.js`, `src/browser-fast-receipt.js`) and their 11 test suites remain untouched and fully compatible.
