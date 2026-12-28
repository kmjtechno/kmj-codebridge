# KMJ CodeBridge Benchmark & Demo Protocol (P2-08)

Every published benchmark number, client comparison, or demo claim must be tied
to an exact date (`DDMMYYYY`), source SHA, version, reproducible script, and
explicit limitations. Do not report unexecuted suites or inferred estimates as
passing results.

## Required Suites

| Suite                     | Scope                                | Target / Gate                                       | Reproducible Entry Point                       |
| ------------------------- | ------------------------------------ | --------------------------------------------------- | ---------------------------------------------- |
| KMJ hidden issue set      | 60 isolated KMJ repository issues    | Resolve rate, exact-SHA tests, 0 wrong writes       | Pending (`P0-03` free cloud fixture required)  |
| SWE-bench Multilingual    | 300 multilingual engineering tasks   | Per-language pass rate vs baseline                  | Pending (`P0-03` + `P1-06` symbol index)       |
| SWE-PolyBench             | Multi-language software engineering  | Top-10 file recall, time-to-first-green-test        | Pending (`P1-06` symbol index)                 |
| Supported-client evidence | 150 prompts per supported MCP client | >=95% untagged recall, >=98% precision, 0 FP writes | `scripts/eval-multilingual-routing.mjs` (base) |
| Browser isolated tasks    | 30 isolated web verification tasks   | >=27/30 pass, 0 wrong-domain writes / leaks         | Pending (`P1-07` approved actions)             |

## Evidence Record Fields

Every completed benchmark run must record:

- `date`: IST `DDMMYYYY` timestamp
- `version`: Exact runtime/package version
- `sourceSha`: Full 40-character Git commit SHA
- `script`: Repo-relative command path and flags
- `costProof`: `ZERO_ADDITIONAL_COST` (verified-free cloud only; local LLM and paid fallback OFF)
- `limitations`: Missing languages, offline/hardware exclusions, and untested clients

## Publication Separation

Directory approvals and marketing claims remain separate from engineering
benchmark runs. Do not publish a preview demo until its underlying milestone
(`P0-01` through `P1-07`) has verified exact-SHA evidence in Mission Control.
