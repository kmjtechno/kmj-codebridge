# Incremental Symbol Index & Test Dependency Protocol (`P1-06`)

Status: **Implemented (`01012027`) — deterministic incremental symbol + dependency graph (`src/symbol-dependency-index.js`, `incremental-symbol-graph-v1`) and reproducible lexical-vs-symbol benchmark (`tests/symbol-dependency-index.test.js`) merged; full compiler/SCIP cross-repo emission remains later roadmap work.**

This document defines the reproducible benchmark and safety rules for upgrading KMJ CodeBridge code navigation from lexical search (`hyperindex_search` / `repo_intelligence`) to an **incremental symbol index** (`src/symbol-dependency-index.js`, with future Tree-sitter / SCIP / `tsserver` / `clangd` / `rust-analyzer` adapters) and change-aware test dependency map.

## 1. Current Baseline (Verified Read-Only)

Recorded on `kmj-codebridge-elite` (`01012027 IST`):

- `hyperindex_status`: `supported: true`, `adapter: "sqlite-trigram-v1"`, `integrityVerified: true` (`1,330` files visited, reconciled snapshot).
- Incremental dependency & affected-test mapper (`src/symbol-dependency-index.js`, `incremental-symbol-graph-v1`): SHA-256 cached per-file updates, transitive reverse-dependency test selection, fail-closed `unknownCoverage` reporting for unsupported extensions and dynamic imports, and `benchmarkSymbolIndexVsLexical` fixture harness.
- Windows persistent SQLite HyperIndex remains disabled until ACL validation is implemented.

## 2. Benchmark Metrics vs Lexical Baseline

Every candidate indexer must be measured against the current lexical baseline on identical commits and query sets:

| Metric                     | Definition                                                        |
| -------------------------- | ----------------------------------------------------------------- |
| Top-10 file recall         | Fraction of gold-standard impacted files returned in top 10 hits  |
| False negatives            | Impacted files/callers missed by the index (must be reported raw) |
| Time-to-first-green-test   | Wall time from issue prompt to first passing targeted test run    |
| Incremental update latency | Time to re-index after a 1-file edit (warm index)                 |
| Index size & memory        | On-device disk bytes and peak RSS during build                    |

## 3. Hard Safety Rules

1. **No arbitrary code execution**: manifest and symbol indexing never execute project build scripts, post-install hooks, or untrusted compiler plugins without explicit owner approval.
2. **Fail closed on incomplete coverage**: files or languages not covered by the symbol index are reported as `unknown`, never as `unaffected`.
3. **Zero external upload**: all index storage stays on-device and redacted; no source leaves the authorized device.
4. **Full CI remains mandatory**: change-aware test selection accelerates feedback only; merge and release gates always run the full required suite.

## 4. Evidence Receipt Schema

Each benchmark run must record `date` (IST `DDMMYYYY`), `sourceSha`, `indexer` version, `languagesCovered`, `top10Recall`, `falseNegatives`, `timeToFirstGreenTestMs`, `incrementalUpdateMs`, `costProof` (`ZERO_ADDITIONAL_COST`), and explicit `limitations`.

See `docs/BENCHMARK-PROTOCOL.md` for how `P1-06` rolls up into the `P2-08` benchmark suite.
