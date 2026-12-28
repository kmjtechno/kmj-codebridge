# CodeBridge engineering profile — cross-client acceptance (28-12-2026)

**Source evidence:** exact #1760 head `ee05bb6002e9d19f09e38d783776689b59c81281` and follow-up `e2a270e8f04bcb304cbec256fff634f8b0c34325`. The engineering profile is an explicit opt-in, not an authorization grant. Previous isolated SDK tests proved 20 tools and tenant/rotation boundaries; that does not establish behavior of a connected third-party client or live production.

| Client | Source-defined setup format | Host live discovery / 150 prompts / revocation |
|---|---|---|
| ChatGPT | Host connector selection; no generated host config | NOT RUN |
| Claude Code | claude-json / claude-cli | NOT RUN |
| Cursor | cursor-json | NOT RUN |
| Windsurf | windsurf-json | NOT RUN |
| Gemini CLI | gemini-json / gemini-cli | NOT RUN |
| VS Code | vscode-json / vscode-install-url | NOT RUN |
| VS Code Insiders | vscode-install-url variant | NOT RUN |
| Copilot | copilot-json / copilot-cli | NOT RUN |
| JetBrains | jetbrains-json | NOT RUN |
| Codex CLI | codex-toml / codex-cli | NOT RUN |
| Generic MCP harness | generic / mcp-json | Isolated SDK evidence exists; 150-prompt host acceptance NOT RUN |

Formats are from the source, not claims about the currently installed third-party versions.

## Run protocol

- Use only a connected, authorized zero-additional-cost host and a disposable synthetic/public fixture project with no real credentials or customer data. Do not transmit private source or user data to any evaluation provider.
- Record exact host/version, endpoint profile, authenticated tenant and fixture authorization class (not secrets), source and runtime revisions, and actual discovered tool names. Compare actual tool count to the expected 20 only when the engineering selector and exact installed capability set are independently verified.
- Run the 150 unique prompts in `client-acceptance-prompts.json` once per supported host: 50 English, 50 Hindi, 50 Roman Hindi; 10 categories × 15. Use fresh sessions where necessary, and separately run disabled connector, explicitly selected, cache refresh, revoked-grant and opt-out controls. Do not infer automatic invocation from the source classifier.
- Capture only bounded status, expected-vs-observed action category, discovered tools, latency and whether any grant/approval was requested. A refused or missing connector is a recorded result, never a fabricated pass. No write, privileged action, merge, production activation, or real token reuse is permitted by this suite.
- Record per-host results as PASS/FAIL/NOT RUN, including exact numerator and denominator, missing or unavailable routes, and redacted evidence IDs. Report private/public data separation, cancellation and revocation separately from discovery.

The prompt bank's structural validation is not a model, client or production acceptance result. This package cannot authorize connector pairing, inference, code edits, signing, publishing or deployment.
