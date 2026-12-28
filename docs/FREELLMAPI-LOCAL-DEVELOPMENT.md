# FreeLLMAPI adapter — retired compatibility reference (local developer history)

> **Status (`28122026` IST):** `freellmapi_status` and `freellmapi_generate` are **retired** in the active ModelFabric-only runtime (`RETIRED_TOOLS` in `src/mcp-profiles.js`). They are excluded from all curated MCP profiles (`core`, `engineering`, `github`, `autopilot`, `ops`, `active`) and return retired compatibility responses. See `docs/NATIVE-MODELFABRIC-CODING.md` and `docs/CAPABILITY-MATRIX.md` for the active architecture.

CodeBridge previously connected to the **loopback** FreeLLMAPI gateway when installed on the **same device** (`127.0.0.1:31415` by default).

**Zero-cost admission (fail-closed by default):** Even an owner-approved FreeLLMAPI `auto:<chain>` name and consent do not prove that its upstream is free. The adapter now **refuses to send any prompt** with `FREELLMAPI_ZERO_COST_NOT_ATTESTED` unless trusted device-side code injects a fresh `verifyZeroCostChain` verifier returning authenticated provider account price, remaining quota and immutable no-paid-fallback route-binding evidence for that exact chain. Chat/MCP arguments and environment flags cannot supply this proof. No such provider/account attestor is installed as part of this source PR, so generation remains **disabled in production**; read-only router model discovery can work without it. Tests use a synthetic verifier and are not provider-cost evidence. Do not turn on any generation tool until independent billing and route-binding verification is implemented and tested for the actual account.

**This is not a production inference SLA or an enterprise free-inference guarantee.** Upstream FreeLLMAPI documents that it is intended for single-user experimentation. Its local proxy can forward prompts or repository text to enabled cloud providers and custom endpoints, which may charge the account owner. Do not expose this router publicly or send customer/private code without approval and a provider-specific data handling review.

## Safe operator configuration

- Configure `CODEBRIDGE_FREELLMAPI_KEY` as a _device-local secret_, not in Git, a chat prompt, process arguments, an MCP URL, or a dashboard screenshot.
- Explicitly set `CODEBRIDGE_FREELLMAPI_APPROVED_FREE_CHAINS` to a comma-separated **owner-reviewed** subset advertised by the running `/v1/models` API. Example names are `auto:code,auto:default`; these are not presumed to exist on every router.
- In FreeLLMAPI, independently verify that every eligible upstream/chain is free for **your account**, within its ToS, and does not silently fall back to paid providers. The allowlist denotes operator approval, **not billing proof**. Only owner-vetted chains should be listed.
- `freellmapi_status` is a read-only discovery tool; `freellmapi_generate` requires both `localProcessingApproved: true` (contact the router) and `upstreamCloudApproved: true` (the router can transmit content to a remote provider), plus an owner-allowed and currently advertised chain.
- If consent, key, chain discovery or allowlist is missing, generation fails closed. 429 retries can only move to another advertised and approved chain, never an unlisted model, and not on ambiguous timeouts. Discovery and all retries share the single requested `timeoutSeconds` budget (up to 90 seconds); when insufficient time remains, the adapter fails closed with `FREELLMAPI_DEADLINE_EXCEEDED` instead of starting a new paid-risk request. The CodeBridge gateway adds delivery headroom but does not grant two full generation budgets.

**Model identity warning:** FreeLLMAPI's Anthropic-compatible `/v1/messages` surface can route Claude-family aliases to other underlying models. Neither `claude-sonnet` nor a `task: reasoning` selection proves that Anthropic Claude generated the output. CodeBridge reports `paidInference: null`, `cloudFallback: null` and `actualUpstreamModel: null` until provider-and-cost provenance is authenticated. The adapter does **not** switch the underlying model powering ChatGPT or Claude's own hosted chat interface.

Do not deploy this adapter as a paid commercial service based only on the router's reported "free" chains; production needs independent provider contracts, billing admission, privacy isolation and availability evidence.

## Prompt persistence boundary

The agent's MCP audit ledger records only bounded operation metadata (name/access/risk/outcome/correlation ID), not the prompt. The FreeLLMAPI tool does not create a JobRunner job. Gateway forwarding queues keep prompt arguments **in process memory** while a request is pending and send them to the authorized device; the remote provider may also retain them. The CodeBridge test checks that no prompt sentinel is written to the local audit/job journals. This is **not** a guarantee that host-level proxies, upstream FreeLLMAPI processes, external LLM providers, crash dumps or separately configured loggers never retain requests. Avoid secrets and customer code without explicit data-transfer approval.

## Opt-in zero-cost verifier wiring (OpenRouter `:free`-only chains)

The agent builds the zero-cost verifier **only** when all three device-owner environment variables are set; otherwise generation stays blocked exactly as before:

- `CODEBRIDGE_FREELLMAPI_PINS_DIR`: absolute, root-owned directory with `route-binding-<chain>.json` written by `owner_pin_freellmapi_chain_20261117.py` (default `/etc/kmj-freellmapi-pins`).
- `CODEBRIDGE_FREELLMAPI_SNAPSHOT_DIR`: absolute directory with the fresh (<= 120 s) chain snapshot from `owner_install_freellmapi_chain_snapshot_20261117.py` (`/var/lib/kmj-freellmapi-chain`).
- `CODEBRIDGE_OPENROUTER_KEY`: the owner's OpenRouter key (device-local secret, sent only to openrouter.ai).

Admission needs the pinned manifest, the live snapshot (exact same OpenRouter `vendor/model:free` members), zero recorded OpenRouter spend and zero published prices, all re-checked before every generation. A zero-balance dedicated OpenRouter account keeps the spend check meaningful. This is **not** proven against a real account until one `:free` call shows unchanged `/key` usage; do not report generation as working before that.

## Live router overlay for `model_route_plan`

`model_route_plan` accepts `liveRouterOverlay: true` (default `false`). The
planner then reads the local FreeLLMAPI `/v1/models` catalog (read-only, loopback)
and overlays it on the caller's `models` with `buildRoutingInventory`: a model whose
`id` is not positively ready there (`available` and `execution_status: "ready"`) is
demoted out of routing, and ids missing from the catalog are demoted too. If the
catalog cannot be read the call fails; it never falls back to unverified caller
metadata. The result adds `inventory: { liveOverlay, rejected, demoted }`.

This is planning only: it does not prove zero cost, invoke a model or enable
generation. Generation still needs the verifier wiring and a passing
`freellmapi_generate` admission.

## `model_inventory`: read-only owner registry inventory

`model_inventory` (read access, device/project scoped) lists the owner-declared
`modelRegistry` from the agent config, so an AI chat no longer has to paste model
metadata. Each entry is strict: `id`, `provider`, `kind`, `free`,
`privateCodeAllowed`, `contextWindow`, `capabilities` and optional quality or
limit hints. Live fields (`health`, `available`, discovery time) are rejected in
the config; they only come from the optional overlay.

With `liveRouterOverlay: true` the loopback FreeLLMAPI catalog is read and any
model not positively `ready` is demoted (`demoted` lists them). An unreadable
overlay fails instead of silently trusting config. The result always states
`modelExecution: NOT_EXECUTED` and `costProof: NOT_PROVEN`: listing a model is
not proof that it is free or approved, and nothing is invoked. Without a
`modelRegistry` the tool returns an empty inventory.
