# KMJ CodeBridge Capability Matrix

**Repair audit snapshot:** `01012027 21:03 IST`; GitHub main and the
clean Elite development checkout match
`55a64bff4dc2886d5315e5fa812effb462e7f408`. Source-only
[PR #1822](https://github.com/kmjtechno/kmj-codebridge/pull/1822) at
`56a7132d57de2508bbc43eb8f62cd98823a527d2` passed 11 checks, including
the previously failing Windows authentication fixture shard. On-device
HyperIndex integrity and nine anonymous browser samples were verified.
The isolated migration rehearsal journal reports success, while the
installed status API remains unverified pending separately reviewed
source repair and signed deployment. Native ModelFabric has no eligible
verified-free route; Windows signed updater and host-wide broker live
attestation remain incomplete. No production mutation was performed.

**Historical live evidence snapshot:** `01012027 13:55 IST`; GitHub main `96dc577739bacb01169ff01df49795451ab7c355` (PRs #1814–#1819 merged, zero open PRs). `KMJ-elite` Linux fleet runs `65ddca94bde9d9b32c434daa42ebbb5354c3108e` (`MATCHING_RELEASE_MARKER`, 16/16 slots, 0/8 worktrees, HyperIndex `integrityVerified: true` on `1,330` files, audit ledger valid at `8,689` events). Windows 24-core Desktop agents remain on `f65bed7bc240` (`1` slot) pending PR #1819 rollout; `modelfabric-auto` live overlay is demoted (`health: "error"`, `available: false`). Recheck before acting; see [Status freshness](STATUS-FRESHNESS.md).
**Historical evidence snapshot:** `29122026 15:30 IST`; observed GitHub main and clean Elite checkout `a4f43164e0754353425f65c45de3bde541b204d5` (PR #1785). Live V5.0.0 seq175 revision `345f69c84a65b83c82fe3bb51c10aff776d61066` is a separate identity.
**Source of truth:** `src/mcp-profiles.js` (profiles, retired tools, one-off PR tools, annotations).

## Post-live recovery diagnostic (source-only draft)

A separate, non-enrolled recovery diagnostic is proposed in
[Post-live isolated recovery](MAIN-PLATFORM-POST-LIVE-RECOVERY.md).
The preactivation unit is unchanged. Synthetic guard tests are proposed;
runtime restore, independent historical binding and owner review/enrollment
remain unverified. No approval or receipt mutation is authorized.

## ELITE exact-head QA (`29122026 16:02 IST`)

See [Delivery status](STATUS.md) for the #1787 exact SHA and job receipts.
GitHub CI and ELITE static checks passed; ELITE full QA still failed on the
synthetic archive extraction and same-millisecond Windows owner-commit
backup collision. The source repair and finer archive diagnostics require
fresh verification. No new production release or Windows device acceptance
is claimed.

## Historical live audit (`29122026 15:46 IST`)

See [Delivery status](STATUS.md) for the exact new source baseline and gates.
GitHub main and clean ELITE checkout matched
`10574d6c404b8e7bcced0a1579b8543d205e9b44` (#1786), while installed
V5.0.0 seq175 remained at `345f69c84a65b83c82fe3bb51c10aff776d61066`.
The separate owner Supervisor reports gateway running, signed updater enabled
and the corresponding activation history; legacy V3 apply is unverified.

The latest ModelFabric live overlay demoted `modelfabric-auto` as unavailable
and unhealthy. Registry verified-free eligibility remains distinct from
inference, quota or billing proof. No paid/local fallback was invoked.
Gate, repair, GitHub CI-watch and coding loops are started, but native
ModelFabric inference and completed autonomous coding remain unverified.

The two latest full local test jobs failed the same archive-extraction test.
Source CI is green; neither the archive blocker nor the host-wide admission
broker's installation and enforcement are proven. Windows signed updater
acceptance requires an independently authorized disposable device; no Windows
device was operated during this ELITE-only audit.

## Curated MCP profiles

| Profile       | Selector                       | Purpose                                                                                                                                                                               | Notes                                    |
| ------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `core`        | `?profile=core`                | 16 high-frequency repository, editing, and test tools                                                                                                                                 | Excludes retired and one-off PR tools    |
| `engineering` | `?profile=engineering`         | `core` plus `fast_read_batch`, `hyperspeed_plan`, `multi_chat_sync`, `skill_recommendations` (20 tools)                                                                               | Added in PR #1760                        |
| `github`      | `?profile=github`              | `github_*` plus `list_devices`, `fleet_overview`                                                                                                                                      | Excludes retired and one-off PR tools    |
| `autopilot`   | `?profile=autopilot`           | `autopilot_*`, `mission_*`, `worktree_lane_*`, `chat_*`, `compact_*`, `coordination_*`, `list_devices`, `fleet_overview`                                                              | Excludes retired and one-off PR tools    |
| `ops`         | `?profile=ops`                 | `supervisor_*`, `browser_*`, `audit_*`, `autoops_fixed_maintenance_request`, `connection_doctor`, `connection_overview`, `fleet_overview`, `list_devices`, `render_codebridge_status` | Excludes retired and one-off PR tools    |
| `active`      | `?profile=active`              | All active tools excluding `supervisor_main_platform_*`, retired endpoints, and one-off PR tools                                                                                      | Isolates Main Platform-specific controls |
| `full`        | bare `/mcp` or `?profile=full` | Complete compatibility catalog                                                                                                                                                        | Default for backward compatibility       |

Profiles can also be combined via `?toolsets=core,github` or the `X-MCP-Toolsets` header (never both at once).

## Retired compatibility endpoints (ModelFabric-only runtime)

These 5 tools are listed in `RETIRED_TOOLS` in `src/mcp-profiles.js`, excluded from all curated profiles, and return retired responses at runtime:

- `autopilot_local_draft`
- `freellmapi_generate`
- `freellmapi_status`
- `local_model_generate`
- `local_model_status`

See `docs/NATIVE-MODELFABRIC-CODING.md` for the active ModelFabric route and `docs/FREELLMAPI-LOCAL-DEVELOPMENT.md` for historical context.

## Legacy one-off PR verifier tools

These 6 tools are listed in `ONEOFF_PR_TOOLS` in `src/mcp-profiles.js` and excluded from all curated profiles:

- `supervisor_private_pr322_ci_start` / `supervisor_private_pr322_ci_status`
- `supervisor_private_pr337_ci_start` / `supervisor_private_pr337_ci_status`
- `supervisor_private_pr419_ci_start` / `supervisor_private_pr419_ci_status`

## Workflow and release hygiene

- **PR #1779** (`2f186c2dfbeff800773ddd0c0afd75b7ae8df2e2`) updated `DEFAULT_UPDATE_FEED_URL` in `src/v5-updater.js` to `https://kmjtechno.com/codebridge/releases/stable/latest/release-manifest.json`.
- **PR #1778** (`ad9d7c64b3403759dee9040bc18b8df395e94a0`) published owner-signed stable `seq 175` (`345f69c84a65b83c82fe3bb51c10aff776d61066`).
- **PR #1761** (`0ce467482d1bbf1cfbba1fd77142bc67179f7fa1`) retired 14 sequence-specific publish workflows while preserving historical pin tests.
- **PR #1760** (`8821840d789013e09cd9a37f1ee013ff4a894379`) added multilingual routing, the `engineering` 20-tool profile, and scoped HTTP catalog support.
- `elite_fast_release.py` remains frozen by historical self-SHA pin tests (PR #1762 closed cleanly).

## Source changes since signed seq175

| Source change                                                                   | Evidence boundary                                                                               |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| #1779 stable manifest feed URL; #1781 obsolete workflow cleanup; #1782 Hono fix | Merged source; not verified installed in seq175                                                 |
| #1783 scoped V5 routine development, corrected worktree-lane description        | Merged source; do not reinstall a legacy privileged socket to obtain routine development access |
| #1784 durable host admission broker                                             | Default-off source foundation; host service / runner admission enforcement not verified         |
| #1785 exact legacy controller seq175 reconciliation                             | Merged source, exact PR head CI 11/11, 2/2 workflows and no skips; host apply not verified      |

## Live runtime snapshot (29122026 15:30 IST unless marked historical)

| Surface                           | Observed state                                                                                    | Limitation                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Connected runtime                 | V5.0.0, seq175, exact revision above                                                              | Source HEAD is newer                                                       |
| Advertised catalog                | 155 device-policy tools                                                                           | Advisory only; presence is not callable verification or a permission grant |
| Worktree lanes (Elite)            | Limit 8; six allocated, all clean                                                                 | Worktrees do not add execution slots                                       |
| Agent capacity (Elite)            | Effective/configured 16; zero active/queued jobs at readback                                      | Not aggregate host-safe concurrency proof                                  |
| Worktree lanes (P520, historical) | Limit 4; four preserved, three dirty, one clean                                                   | Refresh before use; do not mutate                                          |
| Model inventory                   | One enabled cloud route `modelfabric-auto`; registry free flag verified; private code not allowed | `modelExecution: NOT_EXECUTED`; `costProof: NOT_PROVEN`                    |
| Browser runtime                   | Chromium CDP and Moli 1.1.18 installed; Browsentic 0.9.0 disabled                                 | Launch unverified, zero active grants                                      |
| HyperIndex                        | `present_unverified`                                                                              | Integrity / freshness not verified                                         |
| Autonomous coding                 | Not live-verified                                                                                 | A job slot or catalog entry is not an autonomous worker                    |
| Privileged execution              | Root shell grant not verified                                                                     | Fixed authorized operations only                                           |

The earlier hard-coded four-lane description in `src/tools.js` has been corrected
in source to use the device lane limit. The older documentation backlog item is
superseded; verify installed runtime separately.

## Audit roadmap boundaries

- **Zero additional cost:** verified-free cloud only; local LLM and paid fallback OFF. Registry eligibility is not actual usage billing proof.
- **P0-01 (seq175):** signed, published and activated; fixed Supervisor history confirms activation at 28122026 22:13 IST. Do not repeat seq175 signing. Legacy V3 reconciliation and future release readiness are separate, pending live proof.
- **P0-02 (Windows):** preserve the existing P520 worktrees; disposable second-PC update/rollback evidence pending.
- **P0-03 (ModelFabric registry):** enrolled; real inference, private-code authorization and cost proof are separate.
- **P0-04 (routing):** earlier P520 test measured 38/40 exact, recall 1, precision 0.9649, wrong writes 0. Hindi 8/8, Hinglish 7/7, unrelated 8/8, English 15/17. Precision 0.98 gate and real per-client unseen acceptance are not established.

See [Delivery status](STATUS.md) for unresolved local QA and release gates.
