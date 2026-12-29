# Delivery status

Version 5.0.0 is a developer preview moving through production integration. This
file records verified capability, not a percentage-complete claim.

## Evidence snapshot (`29122026 15:30 IST`)

This snapshot is pinned to the observed source revision, not a promise that it
is still the newest commit. Recheck GitHub and Elite independently before work.

| Evidence boundary                   | Observed result                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| GitHub main                         | `a4f43164e0754353425f65c45de3bde541b204d5` (PR #1785)                                                   |
| KMJ-elite source checkout           | Same exact SHA, clean; `main...origin/main`                                                             |
| PR #1785 exact-head CI              | `463f94999a5fdfe9cc0949c95f96fe7824e0c95a`: 11/11 checks, 2/2 workflows, zero skips                     |
| Signed live runtime                 | V5.0.0, seq 175, `345f69c84a65b83c82fe3bb51c10aff776d61066`                                             |
| Previous installed release          | V5.0.0, seq 174, `d698f7b5e408e732e79fd02fc445c3a5fd00ddfe`                                             |
| Activation readback                 | 28122026 22:13 IST, fixed Supervisor release history; connected workspace reports exact seq175 revision |
| Legacy V3 controller reconciliation | SOURCE_ONLY; #1785 recovery script merged, real host apply not verified                                 |
| Local QA                            | Recent two isolated build attempts at #1784 merge SHA exited 1; latest exact local QA not proven        |

### Recent source development (not a new live deployment)

- #1772, #1773, #1775 and #1776: release mirror / canonical archive parity work.
- #1778: owner-signed stable seq175 publication; live activation is separately observed above. P0-01 for seq175 is complete; do not repeat it.
- #1779: V5 updater feed now references the stable `release-manifest.json` in source.
- #1780: updated status and catalog documentation; #1781: removed obsolete workflows; #1782: Hono security advisory remediation in source.
- #1783: scoped V5 routine-development route, without reliance on the legacy privileged socket; verified source description now uses device lane limit (not the obsolete fixed four-lane wording).
- #1784: [default-off durable host admission broker foundation](HOST-WIDE-ADMISSION-PILOT.md). Source includes durable local leases and resource-pressure checks; service installation, runner integration and aggregate host enforcement are not demonstrated live.
- #1785: [guarded exact seq175 legacy controller reconciliation](ELITE-V3-SEQ175-RECONCILIATION.md). Existing signed seq175 is live, but the legacy controller journal/ledger was reported behind at seq174. The new read-only-first, separately owner-gated helper is not an applied repair or authorization to sign another release.

### Runtime and remaining audit evidence

- Elite catalog advertises 155 tools (advisory; not 155 callable or granted tools). Runtime is connected at V5.0.0; autonomous coding and root-shell grant are not verified.
- Elite reports 8 isolated worktree lanes (6 allocated, clean) and 16 effective concurrent job slots on this agent, not a verified host-wide concurrency entitlement. Browser engines are installed but launch not verified; zero browser grants; HyperIndex present, integrity unverified.
- P0-03 registry enrollment is complete: one enabled `modelfabric-auto` cloud route, registry free-admission flag true, no rejected or demoted models. Private-code transfer is not authorized; actual model execution and cost proof remain `NOT_EXECUTED` / `NOT_PROVEN`.
- P0-04 earlier P520 measurement: 38/40 exact, recall 1, precision 0.9649, wrong writes 0; Hindi 8/8, Hinglish 7/7, unrelated 8/8, English 15/17. This is measured evidence, not a pass at 0.98 precision or production acceptance per client.
- P0-02 disposable second-PC Windows update/restart/rollback remains pending owner/device evidence. Preserve existing P520 worktrees.
- Before the next release: recheck exact source and failed local QA, verify current signed release and controller journals against the reconciliation guide, obtain exact owner authorization for any protected apply and subsequent release. Do not infer automatic timer readiness from merged code.

See [Capability Matrix](CAPABILITY-MATRIX.md) for source and live limitations and
[Status freshness](STATUS-FRESHNESS.md) for cross-chat sync discipline.

## Previously verified capabilities (historical; recheck on use)

- **MCP core:** official SDK Streamable HTTP gateway, bounded tool contract,
  tenant/device/project authorization, guarded writes, jobs, and interop tests.
- **Public endpoint:** `https://kmjtechno.com/mcp` is the production MCP
  resource used by current client setup.
- **OAuth:** protected-resource discovery and KMJ account authorization work in
  a real Claude Code OAuth session and a Claude web custom connector.
- **ChatGPT:** the connected KMJ CodeBridge tool surface is callable from the
  current ChatGPT integration; device availability remains independent.
- **Claude Code:** real OAuth login completed against the hosted endpoint;
  repository package validation remains enforced in CI.
- **Claude web:** custom connector added by URL, authenticated, and exposed the
  CodeBridge tool permissions.
- **Claude Desktop:** normal-account mode uses the hosted endpoint. A
  third-party inference Gateway profile was verified end-to-end through
  Inference configuration → Connectors: OAuth completed with a public PKCE
  client using an RFC 8252 loopback callback, and Claude then inspected the
  authorized writable CodeBridge project through the live connector.
- **Devices:** outbound agent, dynamic device introspection, verifier-bound
  pairing client, hardened systemd service, and restricted socket-activated
  Supervisor are implemented. Historical account-wide discovery verified two authorized projects online,
  and `connection_overview` reported both READY with zero attention items.
- **Crash recovery:** the agent state lock now recovers automatically only when
  staleness is provable; exact-head Linux, Windows, client, and distribution CI
  passed before merge.
- **Low-load poll path:** successful work re-polls immediately, idle long-poll wait is
  bounded/configurable, and connection-state persistence is transition-only. A
  post-P5 120-second VPS sample measured agent CPU 0.291%, gateway CPU 0.350%,
  combined RSS 173.4 MB, and /healthz 65.007 ms. These are process/liveness
  measurements, not a full authenticated MCP round-trip benchmark.
- **Main Platform:** source contains CodeBridge OAuth/OIDC, device pairing and
  redemption, user/device introspection, entitlement/renewal services, account
  UI, and regression tests. The one-command bootstrap pins the setup helper to
  an immutable 40-hex revision and verifies its exact SHA-256 before execution;
  tests require HTTPS/TLS, forbid curl-pipe-bash and manual agent-token
  injection, preserve existing enrollment, and limit repository authorization
  to a read-only deploy key. A fixed Supervisor refresh operation updates an
  already-enrolled Main Platform agent without accepting a repository, path,
  service name, command, credential, or new-enrollment input.
- **Updates:** signed immutable release verification, DNS-pinned/no-redirect
  metadata and archive download, exact size/hash enforcement, safe runtime
  extraction, atomic activation/rollback, root-isolated anti-rollback state,
  production dependency preflight, fixed Supervisor restart, signed-runtime
  identity health checks, and mutually exclusive development/stable systemd
  timers are implemented. Stable/beta mode requires explicit root-owned public
  trust anchors and a root-owned updater config; the agent switches through the
  immutable signed `current` runtime with bootstrap fallback. Stable seq175 publication and activation are recorded above; observed
  failed-health rollback remains a separate production-evidence gate.
- **Developer workflow:** opt-in Node/Python/Cargo/Go structured command
  presets run through the existing bounded job runner without exposing a raw
  shell; deterministic security/debugging/TDD/release-readiness skill
  recommendations and bounded local repository intelligence are implemented.
  Repository intelligence is metadata-only, skips denied/vendor trees, caps
  files/results/bytes, and does not upload repository content to hosted AI.
- **Scale regression evidence:** the benchmark includes separately labelled
  deterministic 1/10/100/1000-agent in-process control-plane simulations with
  latency and metadata budgets. All four budgets passed in the historical verification snapshot below. This
  is regression evidence, not a claim of a real 1000-device network or
  multi-replica load test.
- **Distribution:** OpenAI package, hosted Claude plugin, endpoint-specific
  Claude package generator, credential scan, and package contract gates.
- **GitHub:** optional server-side bridge for allowlisted repositories, pull requests,
  Actions runs/jobs/redacted logs, branch creation, and pull-request creation without
  exposing the GitHub credential to AI clients or device agents. The hosted gateway
  supports both a protected credential broker for private/write access and an explicit
  credential-free read-only mode for allowlisted public repositories. Hosted smoke
  verifies that the configured GitHub path can actually reach an allowed repository.

## Still requiring production evidence or external approval

- Fresh-device one-command enrollment now has deterministic bootstrap/repair
  coverage, while the existing production enrollment is online and refreshable
  without re-pairing. A recorded end-to-end pairing on a disposable fresh
  device is still required before claiming fresh-device production proof.
- Signed release seq175 activation is observed. Independent failed-health rollback
  on a disposable enrolled device remains required; future releases need their own
  exact signed and live evidence.
- The VPS provider/hypervisor has produced abrupt external power events; guest logs did
  not show a normal Linux shutdown. Provider-side stability remains an infrastructure
  dependency rather than a CodeBridge software gate.
- Public Anthropic/OpenAI directory review is an external approval step. Repository
  packaging does not imply directory approval.
- Paid checkout, cancellation/refund, entitlement renewal/revocation, and real-customer
  lifecycle evidence must be verified before generally available paid-service claims.
- macOS/native Rust expansion, stronger untrusted-code isolation, shared durable gateway
  routing for multi-replica scale, formal penetration testing, and enterprise features
  remain later roadmap work.

## Historical verification snapshot

On historical main `c47912ad4c198e6b43cbca5f4487447005dd8147`, the full local gate set
passed: formatting/static checks; 398 tests with 396 pass, 0 fail and 2 skip;
credential scan across 196 tracked files; client tests with 12 pass, 0 fail and
1 skip; Claude marketplace canonical check; and the benchmark, including all
1/10/100/1000 simulated-scale budgets. The live account reported two authorized projects READY.

## Release discipline

A change is considered merged only after its exact head passes the required CI gates.
A client, deployment, billing flow, or external approval is considered complete only
after a real end-to-end observation; source code or mocks alone are not reported as
production proof.
