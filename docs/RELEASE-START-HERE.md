# KMJ Universal Release — official GitHub entry point

> [!IMPORTANT]
> **Start here for every KMJ release.** This page distinguishes the universal
> _interface_ from the separate trusted systems that can actually deploy.
> GitHub merge, green CI, a queued release request, staging, a published
> signature and a LIVE deployment are **different states**. Never substitute
> one for another. Follow the existing enrolled owner policy and stop on any
> failed or unknown protection gate.

**Canonical precedence:** this release entry point and the currently
installed, independently attested owner policy control how engineers **choose
a route**. The installed root-owned signer, CodeBridge Artifact Release V3
controller, project-specific adapters and actual live receipts remain the
**release authorities**. This document grants no permissions and is not a
production installation or rollback approval. A new source change on `main`
cannot automatically be treated as an installed capability.

## KMJ-elite operator quick check

Use the installed `kmj-one-click-release` entry point for the reviewed
adapters on KMJ-elite. For CodeBridge, start with this local, read-only
check. It avoids a GitHub round trip and does not start a release.

```sh
/usr/local/sbin/kmj-one-click-release --project codebridge --action inspect
```

- Compare the recorded sequence and full revision with the intended release.
  Use `--action status` when you also need current GitHub main and CI.
- For `feed_ready`, check the signed updater and the V3 service result.
  A matching agent revision alone does not prove gateway cutover. If a
  gateway lock persists, follow the [guarded owner diagnostic](OWNER-V3-ORPHANED-GATEWAY-LOCK-RECOVERY-07122026.txt).
  Never delete a lock or force a restart.
- For `live`, match the controller's successful verification to the same
  transaction and check current gateway health. Inspect reads a stored
  record and performs no new live attestation.
- Use `/usr/local/sbin/kmj-one-click-release --action catalog` to list
  supported operations. Keep isolated staging and production approvals
  separate. A missing wrapper is an enrollment issue. Do not install
  a second dispatcher as a workaround.

## Select the right release route

1. **CodeBridge gateway and signed stable agent artifacts:** use the
   **existing Elite-only owner-controlled Artifact Release V3** path when
   independently verified as enrolled and healthy. After a protected source
   merge, its fixed signer/controller uses exact-current-main CI, independent
   review, owner policy, immutable artifacts, a monotonic signed sequence,
   protected publication, guarded gateway drain/cutover, and independent
   signed-process/health readback. The V3 timer is the routine transaction
   authority, **not** an arbitrary chat/IDE root executor. See
   [Artifact Release V3](ELITE-SINGLE-APPROVAL-RELEASE-V3.md) and
   [exact-source recovery](ELITE-UNIVERSAL-EXACT-REQUEST.md).
2. **Main Platform:** use its separately reviewed **staging, backup/restore,
   rollback, approval and production activation** contract. The release
   planning registry's `main-platform-staged` adapter name alone is not
   evidence of live adapter enrollment, a writable deployment RPC, or a
   completed production cutover. See
   [fixed Elite adapter interface](ELITE-UNIVERSAL-FAST-RELEASE.md).
3. **Other products and components:** the Release OS inventory lists
   `modelfabric`, `mail-engine`, `cloudos`, `calibration-studio`,
   `calibration-pro`, `omnidesk`, `cinecore`, `cloud-ide`, `agent`,
   `forge` and `motiondirector`. They are
   **`ADAPTER_NOT_ENROLLED` in the phase-1 universal planner**.
   Do not launch a CodeBridge or Main Platform adapter for them, or infer
   deployment support from GitHub CI. Each needs its own reviewed, installed
   adapter, target-specific signing/deployment policy, rollback and LIVE
   readback. ModelFabric is independently qualified even when its parent
   platform is released. The Google VPS is for CloudOS testing only.

The inventory and pure planner live in
[`src/universal-release-plan.js`](../src/universal-release-plan.js). Use
`node scripts/universal-release-plan.mjs --list` for the **source registry**.
The listed adapter names are not evidence of installation or authorisation.

## Which GitHub / MCP control does what?

- **Protected pull request to `main`:** source merge only. Require current
  exact-head CI and independent approval according to branch protection.
  A merged PR is **not** signed, published or deployed.
- **`oneclick-stage.yml` via GitHub Actions:** isolated, SHA-bound,
  **unsigned source staging** only. Its
  `STAGED_SOURCE_ONLY_OWNER_SIGNATURE_REQUIRED` receipt is not a host
  staging environment, a signing instruction or LIVE proof.
  [Release Center staging contract](ONECLICK-RELEASE-CENTER.md).
- **`universal-release-plan.mjs` and Release OS
  `one-click`/`automatic`/`scheduled` modes:** read-only _planning_
  labels. The planner returns `authorization: NONE` and
  `execution: NOT_PERFORMED` even for all-pass reports. Its scheduled mode
  does not create a live timer. [Planner contract](UNIVERSAL-RELEASE-OS.md).
- **`release_request`:** default-off owner-scoped release **intent
  recording** only. It never signs, executes or claims LIVE. Mail Engine can
  be explicitly enrolled for a request-only intent (`adapter: null`), not
  for a deployment adapter. `release_one_click` remains CodeBridge-only.
- **`release_status`:** read-only receipt for that intent, not a deployed
  runtime status. `liveStatus: UNVERIFIED` means exactly that.
- **`release_one_click`:** a separate **default-off** fixed, owner-scoped
  exact-request ingress. Only if independently enrolled with
  `releaseIntentIngress.enableExactDispatch=true` and current authenticated
  read/write/execute grants can it record the immutable intent and request
  the existing owner-authorized Elite V3 route. An accepted request or root
  ACK **does not** establish signing, publication, activation or LIVE.
  [One-click ingress contract](ELITE-UNIVERSAL-ONE-CLICK-INGRESS.md).
- **`kmj-one-click-release`:** the fixed, root-owned Elite adapter
  interface with narrow reviewed actions. It is **not** a universal
  free-form deploy command or a substitute for an installed V3 controller;
  historical V1/V2 routes must not be re-enabled as an unreviewed fallback.
  [Fixed adapter contract](ELITE-UNIVERSAL-FAST-RELEASE.md).
- **CodeBridge signed agent-update timer:** separate from gateway V3
  release/cutover. The presence of an updater timer cannot prove the gateway
  is running a new signed sequence.

The `release_one_click` source route, a read-only planner and an authenticated
dashboard are not mutually interchangeable. Missing enrollment is a
**BLOCKER**, not permission to switch routes.

## One consistent release state machine

1. **SOURCE:** record repository, protected branch, exact 40-hex SHA and
   reviewable diff. Preserve parallel dirty worktrees and all owner files.
2. **REVIEW + CI:** verify independently approved current head and **every
   required exact-head check completed successfully**. Pending, stale,
   missing, failed or ambiguous CI is not GREEN.
3. **OWNER ADMISSION:** check that the exact project adapter is installed,
   signing/owner policies and scopes are current, original owner key custody
   remains inside the approved Elite signer, permissions and zero-additional-
   cost conditions hold, and rollback readiness is proven.
4. **SIGNED ARTIFACT:** verify immutable manifest, detached Ed25519 signature,
   SHA/digests and strictly increasing V3 signed sequence. A reserved
   sequence or private stage is not publication.
5. **PUBLICATION:** independently verify the immutable artifact and public
   `stable/latest` pointers against the pinned owner trust anchor. A public
   ACK is not process cutover.
6. **LIVE:** verify actual new signed gateway/agent revision and service
   identity, authenticated routes, production origin responses, independent
   Supervisor read-only RPC/health and retained rollback state. For Main
   Platform also verify its actual production release pointer, PHP-FPM,
   migrations and rollback contract.
7. **RECOVERY / BLOCKED:** an uncertain transaction, stale lock, mismatched
   pointer, failed health or ambiguous rollback **stays blocked** until the
   reviewed existing owner controller reconciles it. Never skip a signed
   sequence, regenerate a signature, invent a receipt, force-push, reset
   another worktree, bypass CI or use another server to recover permissions.

**No CI wait** means V3 does not block a running timer tick while CI is
pending: it defers and checks fresh evidence on the next eligible tick. It
**does not mean bypass CI**. A healthy timer is not proof that a candidate
passed or went LIVE.

## Main Platform admission preflight (reports only)

Use `node scripts/universal-release-plan.mjs --main-platform-admission`
with a bounded JSON report on stdin. It separates drift between exact
`main`, `staging-approved`, the observed staging SHA, protected approval
SHA and expected production predecessor. It also reports missing CI,
independent review, owner policy, fixed prepare enrollment, receipts and
activation evidence. It never contacts the server, writes an approval,
starts a unit, or authorizes activation. A matching 12-character live
pointer is not exact live proof.

The input has exactly these fields: `observedAt` (Unix milliseconds),
`mainSha` (40 hex), `stagingApprovedSha`, `stagingSha`, `approvedSha`
(40 hex or null), `liveRelease`, `expectedCurrentRelease`
(`platform-<12hex>` or null), and `exactCi`, `independentReview`,
`ownerPolicy`, `prepareEnrolled`, `publicReceipt`, `recoveryReceipt`,
`activationReady` (each `pass`, `fail` or `unknown`). Reports older than
five minutes block. Use fresh, independently collected evidence for the
exact candidate; never turn unknowns into pass. Even all-pass returns
`REPORTED_ADMISSION_RECHECK_REQUIRED` and `authorization: NONE`.

## Main Platform isolated migration blocker

For an already enrolled fixed diagnostic, use the same CodeBridge
`supervisor_main_platform_stage_diagnostic_status` and
`supervisor_main_platform_stage_diagnostic_start` route rather than a shell
migration command. An exact eleven rehearsal needs 77 → 88 → 77 → 88, the
original ledger preserved, all logical column order and catalog definitions
preserved, and the app rollback/reapply checks. A PostgreSQL physical slot
advance is accepted only when the old position is proved dropped in the same
disposable database, the baseline stays identical and no other catalog row
changes. See the categorical `exact11Failure` and `exact11SchemaClass`
readback; missing or conflicting evidence remains blocked.

An installed older diagnostic profile must be upgraded only by the signed
owner installer after independent review, exact CI, and live signed CodeBridge
readback. Its `--upgrade` dry-run verifies the exact old profile and idle
unchanged unit; the explicit owner apply atomically exchanges that profile
and retains the old closure. It does not start the unit or deploy the app.
Use the same CodeBridge status/start workflow afterward. Never manually
replace a pin, rerun an unchanged failed diagnostic, or invoke Laravel
migrations against production for verification.

## What every release status must show

Use the following fields in operator updates, PR descriptions, Mission
Control and AI handoffs. Unknowns must remain **UNKNOWN/BLOCKED**, not
guessed PASS:

```text
PROJECT=<fixed project id>
SOURCE_SHA=<exact current 40-hex SHA or UNKNOWN>
PROTECTED_REVIEW=<APPROVED|PENDING|BLOCKED|UNKNOWN>
EXACT_HEAD_CI=<PASS|PENDING|FAIL|UNKNOWN>
OWNER_SIGNING_POLICY=<VERIFIED|BLOCKED|UNKNOWN>
SIGNED_SEQUENCE=<verified monotonic value or UNKNOWN>
PUBLICATION=<VERIFIED|PENDING|BLOCKED|UNKNOWN>
LIVE_REVISION=<independently observed SHA or UNKNOWN>
LIVE_HEALTH=<PASS|FAIL|UNKNOWN>
ROLLBACK_READINESS=<PASS|FAIL|UNKNOWN>
RELEASE_STATE=<SOURCE_ONLY|REQUEST_ONLY|STAGED_ONLY|SIGNED|PUBLISHED|LIVE_VERIFIED|BLOCKED>
NEXT_BLOCKER=<specific admission gate or NONE>
```

Report the observation time (IST, `ddmmyyyy`) and the source of each
independent receipt. Never copy a prior chat's LIVE sequence into a fresh
status without rechecking the current runtime.

## Guidance for coding agents and owners

- **Read this document first** before proposing a release, linking a release
  button, opening a release PR, or invoking any signed-update tool.
- Use scoped CodeBridge device/project read and QA tools for engineering.
  Only reviewed owner-controlled adapters may sign or deploy. Never route a
  privileged action through the unprivileged development Supervisor.
- Follow `AGENTS.md`, `CLAUDE.md`, Code Owners and current repository policy
  for reviews. A GitHub status check and a claimed local PASS are different
  evidence sources.
- Avoid additional paid runners, paid cloud inference, cloud private-source
  transfer, private-key export or any signing, security or CI workaround.
- **Do not treat historical instructions as the current release authority.**
  Older V1/V2 and source-only pilot pages remain for compatibility and
  diagnosis; prefer this routing page and revalidate the independently
  installed owner-signed V3/target-specific adapter before any action.

Reference documentation:
[Release OS phase-1 planner](UNIVERSAL-RELEASE-OS.md) ·
[V3 signed controller](ELITE-SINGLE-APPROVAL-RELEASE-V3.md) ·
[exact request](ELITE-UNIVERSAL-EXACT-REQUEST.md) ·
[one-click ingress](ELITE-UNIVERSAL-ONE-CLICK-INGRESS.md) ·
[isolated staging](ONECLICK-RELEASE-CENTER.md) ·
[risk-based protected merge](RISK-BASED-MERGE.md).
