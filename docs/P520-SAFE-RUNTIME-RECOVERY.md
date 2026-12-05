# P520 safe runtime recovery — 2026-12-05

Status: source recovery fixes, not a recovered workstation. Related: #1130,
#1279, #1498 and PR #1499. Existing enrollment and all other KMJ applications
remain outside this change. No paid services or inference are introduced.

Follow-up evidence: [local baseline comparison](P520-LOCAL-BASELINE-COMPARISON.md)
and [qualified operator review plan](P520-OPERATOR-REVIEW-PLAN.md). The latter
records why the current absent-task plus existing-token state is not eligible
for the generic create-only installer.

## Root causes and evidence boundaries

| Symptom                               | Evidence                                                                                                      | Consequence                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Regular CodeBridge connected          | Authenticated project calls report runtime `4f0a96ceba203315262da219d51b554e716355c9`                         | Connectivity does not establish privileged Supervisor health                             |
| Supervisor unavailable                | Project-scoped status/update RPC returns `SUPERVISOR_UNAVAILABLE`; doctor reports configured, unverified pipe | A configured path is not an authenticated live endpoint                                  |
| Native V2 dormant; legacy task absent | Owner-device evidence recorded in #1130 on Dec 5                                                              | Do not start dormant V2 or pretend existing-task repair can recreate an absent task      |
| Five worker loops inactive            | Runtime handles report all five configured=false / loopStarted=false                                          | They are not crashed active loops; do not silently enable models, workers or permissions |
| Signed update unavailable             | No authenticated Windows update/identity proof; #1279 remains open                                            | Signed feed verification alone cannot stop/start an uncorrelated process                 |
| Native custody branch fails           | PR #1499 head `dd90813f`, run 47464417677, actual assigned child-token ACL mismatch                           | Keep #1498 and its required failure gate intact                                          |

The installed P520 revision predates the fixes below. This source change does
not update it. The local original checkout is stale/dirty; it was preserved.
The feature branch starts from main `331508227b73ef60b5653f3f61df690c724f325b`,
not from the unfinished native PR.

## Independently reproduced safe fixes

The P520 one-click doctor used legacy request-only HMAC and accepted an unsigned
success after local pipe-server process correlation. A disposable named-pipe
regression reproduced that acceptance. The regular Node client already requires
mutual v2 authentication.

The doctor now uses that existing v2 contract: a fresh 128-bit CSPRNG client
nonce, canonical request MAC, response MAC bound to both nonces, request MAC
and exact payload. It verifies the response before parsing status/hardware
claims and never falls back to legacy success. Windows PowerShell JSON string
encoding is made byte-compatible with Node JSON.stringify; HTML escaping must
not silently invalidate legitimate paths or Unicode responses. Same-connected-
pipe PID/executable/command/principal/creation-time checks, token ACL, task checks,
bounded reads and read-only behavior remain.

Separately, the authenticated Node client waited for its timeout after a peer
closed with an empty/truncated frame. It now rejects EOF/close immediately as
`SUPERVISOR_INVALID_RESPONSE`, retaining single settlement and all MAC checks.
This improves diagnosis, not installation or authorization.

Tests use ephemeral local endpoints and synthetic secrets only. PowerShell tests
extract function definitions and stub endpoint identity inside the fixture;
they do not run the live doctor's task/config/token entrypoint. They prove
protocol behavior, not production process custody or token ACLs.

## Supported recovery route for the existing runtime

1. Preserve the connected regular agent, enrolled configuration, credential files,
   project files, active jobs and task preimages. Do not re-pair, reset, clean,
   stop an unknown PID, copy credentials or alter native service ACLs.
2. Perform owner-local read-only inventory of the exact legacy Supervisor task,
   dormant native SCM service, protected config/token and the actual agent process.
   Record bounded categories and hashes locally; never export secrets or raw argv.
3. If exactly one already enrolled legacy task exists and matches all guarded
   preconditions, the supported compatibility entrypoint is
   `scripts/windows/ONE-CLICK-WINDOWS-SUPERVISOR.cmd`, documented in
   `WINDOWS-UNIVERSAL-SUPERVISOR-RECOVERY.md`. Its default inspection is not
   authorization for mutation. A running task requiring changes needs its
   separately authenticated idle handoff; never stop it to repair triggers.
4. If the task is absent, that existing-task repair route is ineligible. Preserve
   partial config/token/backups. A qualified Windows operator must review a
   create-only legacy setup using the existing
   `install-windows-supervisor.ps1` contract, exact signed immutable runtime,
   current owner identity and collision/backup/rollback readbacks. That installer
   prepares a disabled task and proposed binding; it is not an activation receipt.
   Do not feed existing partial state into a create-only installer or delete it
   to make installation succeed. This PR introduces no auto-apply recovery.
5. Any owner-local legacy setup must remain separate from the unfinished native
   migration. Do not enable/start Native V2, use an old native activation grant,
   reconstruct missing privileged state, or enable task restart for an uncorrelated
   manually launched agent.
6. Recheck real remote authenticated Supervisor RPC after approved owner-local
   recovery. Endpoint availability, process identity and signed updating are
   separate acceptance gates. A doctor result cannot replace them.

This is a supported conditional route, not proof that the current absent-task
state can be automatically repaired. No approved recovery command profile is
currently advertised for this P520 enrollment.

## Issue #1498: independent security design escalation

A protected DuplicateTokenEx input token is not the distinct OS-assigned child
token. CreateProcessAsUserW documents process and primary-thread security
attributes, not creation-time protection of that assigned token object.
Suspension does not prove exclusion of same-owner mutation-capable token handles.
Changing its DACL later cannot revoke handles acquired earlier.

Keep exact object DACL/protected-state, OWNER_RIGHTS, source-token immutability,
retained creation handles and individual forbidden-right checks. Preserve the
untouched original OS-assigned descriptor before any future fixture mutation.
Case 0 currently aborts the executable before the three omissions and later
rights probes; require independently attributable results with overall failure
preserved. Default-DACL rejection must be measured on the actual assigned token,
not inferred solely from an invalid prepared token.

Escalate this design to a qualified Windows access-token/security reviewer.
Required proof: documented race-free isolation from creation through every
transition, effective attacker handle denial, identity/session/image/creation-time
binding, source integrity, exact descriptors and independent adversarial tests.
A separate broker identity or containment model is only a candidate until reviewed
for the real owner desktop workload. No previous blocked experiment is used.
No new privilege, undocumented hook, driver or post-creation repair is accepted
as a shortcut.

References:
[DuplicateTokenEx](https://learn.microsoft.com/en-us/windows/win32/api/securitybaseapi/nf-securitybaseapi-duplicatetokenex),
[CreateProcessAsUserW](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessasuserw),
[token access rights](https://learn.microsoft.com/en-us/windows/win32/secauthz/access-rights-for-access-token-objects).

## Exact release and live acceptance requirements

- Final immutable source head: complete unchanged GitHub CI, Windows CMake/CTest
  for native Supervisor and process-custody projects, Linux tests, dependency and
  credential checks; independent code/security review, protected merge.
  Main-based success does not validate or waive the separate failing #1499 gate.
- Signing: owner-controlled original Ed25519 authority, valid scoped policy,
  exact-source CI binding, monotonic sequence determined from the verified signed
  feed, signature plus manifest/archive SHA-256 and byte-length verification,
  immutable runtime and locked dependencies. No guessed next sequence or key
  transfer. Do not start signing/publishing while required gates fail.
- Authenticated Supervisor: trusted installed runtime/config, private token ACL,
  exact task/principal/action, same endpoint process custody, positive mutual HMAC
  status/device/config RPC and negative wrong-MAC/privileged-operation checks.
  Remote project-scoped RPC must independently pass; no listener-only claim.
- Actual agent identity: correlated enrolled process PID/creation time, SID/session,
  Node image and digest, fixed argv/config/runtime, single gateway session,
  fresh heartbeat and expected catalog. No restart rights from an install marker.
- Workers: independently authorized per-project config, strict zero-cost/consent
  admission, real handles for each of five loops, real gate/repair/CI-watch receipts,
  and separately approved inference evidence for draft/coding. Starting a loop is
  not successful autonomous coding; no paid or silent local fallback.
- Signed updates: #1279's protected-state/ACL adapter, fixed feed/key/Node pin,
  durable sequence reservation, exclusive transaction, authenticated job drain,
  exact target process custody, immutable install, verified restart/rollback,
  crash/concurrency/replay tests. Prove a real signed sequence-to-later-sequence
  update on P520 and restart/reboot persistence.
- Live acceptance: timestamped device/project-scoped readbacks before and after
  the approved operation, rollback evidence and unchanged enrollment/projects.
  Record source, TEST, CI, AGENT_RUNTIME and PRODUCTION separately.

No local unit test, checkpoint, PR approval, build artifact or signed file alone
establishes safe, functional P520 recovery.
