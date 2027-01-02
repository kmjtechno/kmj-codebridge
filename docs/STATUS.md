# Delivery status

Version 5.0.0 is a developer preview moving through production integration. This
file records verified capability, not a percentage-complete claim.

## Repair audit snapshot (`01012027 21:03 IST`)

- Exact GitHub main and clean Elite development checkout:
  `55a64bff4dc2886d5315e5fa812effb462e7f408`. The isolated Linux baseline
  passed 4,566 tests with zero failures and 110 platform-specific skips
  after locked dependency installation.
- [PR #1822](https://github.com/kmjtechno/kmj-codebridge/pull/1822) is
  source-only at `56a7132d57de2508bbc43eb8f62cd98823a527d2`.
  All 11 checks passed, including the previous Windows authentication
  fixture failures. The graph fixes prevent stale edges and fail closed
  on unknown dependency coverage; Go/Rust compiler-level edges remain
  unimplemented. Independent approval and any deployment remain separate.
- On-device HyperIndex SQLite/FTS reconciliation verified 1,330 visited
  files within its bounded scan. Anonymous public browser QA passed
  all nine viewport/page samples; no authenticated session was exercised.
- The Main Platform isolated exact-eleven rehearsal completed successfully
  according to the owner journal. The status readback source candidate
  distinguishes PID 1 journal subject fields from emitter fields. Its
  deployment and live readback are not verified.
- Native ModelFabric has no eligible verified-free route in the fresh
  live overlay. No inference, private source transfer, paid fallback,
  production mutation or Windows device update was performed.

## Historical live audit snapshot (`01012027 14:25 IST`)

- **GitHub main (`kmjtechno/kmj-codebridge`):** `3651b83841c875de13ebe4021a9d2c82d3c94cb2`,
  zero open PRs at readback. Recent merged PRs include Phase 6 hosted quota,
  signed execution receipts, and Ed25519 usage batch emitter (#1814, #1815,
  #1817), HyperSpeed adaptive 16-slot scaling + critical-path DAG + mutual
  deadlock detection + bounded wave executor (#1816), shared `WorktreeLanes`
  across autopilot workers (#1818), Windows background CPU capacity sampler
  (#1819), and `P1-06` incremental symbol dependency index + affected-test
  mapper + reproducible lexical-vs-symbol benchmark (#1820).
- **Live active fleet (`9/9` active agents, `99` available job slots):**
  - **`KMJ-elite` Linux fleet (5 agents):** running `96dc577739bacb01169ff01df49795451ab7c355`
    (`MATCHING_RELEASE_MARKER`), `16/16` effective slots on `kmj-codebridge-elite`
    and `kmj-elite-main-platform` (`1/1` each on `kmj-elite-cloudos`,
    `kmj-kristi-kmj-elite`, `kmj-mail-engine-kmj-elite`), `0/8` worktree lanes
    occupied, SQLite HyperIndex reconciled with `integrityVerified: true`
    (`1,330` files), tamper-evident audit ledger valid (`8,689` events), and
    4/4 autopilot worker loops active. Daily local PGDMP + encrypted vault
    backups fresh (`17/17` paired, newest `20270101T023823Z`).
  - **Windows 24-core Desktop (4 agents):** runtime updated to
    `3651b83841c875de13ebe4021a9d2c82d3c94cb2` while preserving all P520 dirty
    worktrees untouched; `kmj-codebridge`, `kmj-cinecore`, `kmj-omnidesk`, and
    `kmj-calibration-studio` all online with `16/16` effective slots each
    (PR #1819 live fix verified; total fleet capacity increased from `54` to
    `99` slots).
- **Decommissioned infrastructure:** `google-vps` (`kmj-cloudos`) is permanently
  retired and is no longer an active fleet dependency (`kmj-elite-cloudos` on
  `KMJ-elite` serves `kmj-cloudos`). Any residual `google-vps` entry in account
  diagnostics reflects only its unrevoked legacy device credential/grant on the
  Main Platform.
- **Remaining owner-gated items (not yet closed):**
  - Native ModelFabric live overlay reports `modelfabric-auto` demoted
    (`health: "error"`, `available: false`); live autonomous coding inference
    remains `NOT_EXECUTED` pending owner ModelFabric approval/token renewal.
  - Browser automation remains fail-closed (`0` active grants; Browsentic
    disabled), host-wide admission broker enrollment/production `p95`/PSI
    receipts remain pending owner host enrollment, and disposable second-PC
    Windows signed-update rollback remains an owner hardware gate.

## Post-live recovery diagnostic (source-only draft)

A separate, non-enrolled recovery diagnostic is proposed in
[Post-live isolated recovery](MAIN-PLATFORM-POST-LIVE-RECOVERY.md).
The preactivation unit is unchanged. Synthetic guard tests are proposed;
runtime restore, independent historical binding and owner review/enrollment
remain unverified. No approval or receipt mutation is authorized.

## ELITE exact-head QA (`29122026 16:02 IST`)

- Source #1787 merged at `4e1edcf8d13303cda5bf4879a5fc9d79ff6d36e7`,
  exact PR and post-merge CI each 10/10 successful. Shared ELITE checkout
  remains unchanged; isolated lanes used the verified cached main SHA.
- ELITE static QA job `0292399b-3eb2-4e14-95d9-60446e2af9cb` passed.
  Full QA job `dbbb77c6-0dfa-4921-b65f-e01f16086f93` recorded 4626 tests,
  4514 passed, 110 skipped and two failures: synthetic archive extraction
  CREATE_OR_OPEN exit 2, and Windows owner commit backup EEXIST when the
  same process performs two commits within a millisecond.
- The backup name repair adds a unique suffix and a fixed-clock regression.
  Archive diagnostics further classify safe operation and errno categories;
  the original extraction failure is retained. Neither fix nor host
  release readiness is verified until exact-head test readback.
- Live V5 seq175 remains separate from source. No Windows device was
  operated, no privileged reconciliation performed, and no paid inference
  invoked.

## Historical live audit (`29122026 15:46 IST`)

- GitHub main and clean ELITE checkout independently matched
  `10574d6c404b8e7bcced0a1579b8543d205e9b44` (#1786). The exact
  PR head `69c6703693a932642b376d95cb3b2a4d51837882` passed all 10
  checks and independent review; main push CI run 52497870682 had 10/10
  successful jobs. No open PRs at that readback.
- The connected agent still reports V5.0.0 at
  `345f69c84a65b83c82fe3bb51c10aff776d61066`. The separately authorized
  ELITE owner Supervisor confirms the corresponding installed release and
  previous seq174 release, last activation 28122026 22:13 IST, running
  gateway and enabled stable signed-updater timer. GitHub's exact immutable
  seq175 manifest and detached signature are present. A new public-origin
  signature/archive proof and legacy V3 journal/ledger apply receipt were
  not obtained; do not confuse current installed runtime with new-release
  eligibility.
- Two exact ELITE isolated full-suite jobs at
  `512111b3b7cf912d48ec592d21f5acedf6825699` failed identically:
  4624 total, 4513 passed, 110 skipped, 1 failed. The failing test is
  `tests/update.test.js` safe runtime extraction with
  `UPDATE_ARCHIVE_EXTRACT_FAILED`. The original cause was not retained.
  Test-only diagnostic work will reproduce the synthetic fixture and retain
  the original failure, rather than weakening checks or re-running valid
  unchanged PASS milestones.
- The live ModelFabric overlay reports the configured verified-free cloud
  route unhealthy/unavailable and demoted. No inference was executed, private
  source transfer is not authorized, and cost proof is not established.
- ELITE reported 16 vCPU, approximately 30.38 GiB RAM (25.28 GiB free),
  16 per-agent job slots, zero running/queued jobs and 6 clean lanes out of 8. Host-wide enforcement/production headroom are not proven. Gate, repair,
  CI-watch and coding worker loops are started; autonomous coding completion
  is not verified.
- Project journal aggregate: 326 tracked tasks (89 succeeded, 93 queued,
  137 waiting, 2 failed, 5 cancelled); this is not product completion.
  HyperSpeed mission remains 4/7 tasks succeeded. The list API is bounded;
  individual task enumeration is partial.
- Windows native CI is source verification, not second-PC signed-update or
  rollback proof. Windows devices were not operated during this ELITE-only
  audit. Production admission for a new revision remains blocked.

The previous snapshot is retained below for historical evidence.

## Historical evidence snapshot (`29122026 15:30 IST`)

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
