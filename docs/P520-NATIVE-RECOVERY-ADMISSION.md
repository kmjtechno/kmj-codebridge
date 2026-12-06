# P520 native recovery admission

Status on 2026-12-05: NOT RECOVERED. This branch does not authorize activation.

## Fresh live task custody, with no apply authority

The source-only `scripts/windows/P520-LIVE-TASK-CUSTODY-READONLY.ps1`
helps reconcile contradictory dated P520 task observations without touching
the agent or Scheduler. On the exact enrolled P520 it enumerates **visible**
task paths, rejects visible duplicates and wrong paths, and classifies fixed
owner SID, limited run level, one matching boot/logon trigger and one exact
CLI/action/workdir. A structurally matching S4U boot task is reported as
`TASK_S4U_REQUIRES_SEPARATE_REVIEW`, **not** an interchangeable disabled or
running interactive owner-session candidate. Windows task ACLs may hide other
registered tasks from the caller; therefore even a successful enumeration
cannot prove absence.
Its Windows PowerShell `-SelfTest` runs synthetic negative fixtures only.
Real read-only execution always returns a blocking exit status, including
when it sees a matching disabled or running candidate. The output never
includes SIDs, paths, arguments, token bytes or other private process data.

This classifier does **not** inspect task SDDL, verify Ed25519 signatures,
attest running process identity, prove owner consent or authorize a task
registration. It always prints `P520_TASK_SD=NOT_ATTESTED`,
`P520_SIGNED_RUNTIME=NOT_ATTESTED`,
`P520_PROCESS_IDENTITY=NOT_ATTESTED`, `P520_RESTORE_ELIGIBLE=FALSE`
and `P520_AGENT_MUTATION=NONE`. It must be promoted through the verified
single signed owner-controlled release before being treated as installed;
source CI alone is not a P520 live readback.

## Reviewed legacy installer fail-closed guard

The unified source candidate also retains the exact reviewed, unchanged files
from [PR #1509](https://github.com/kmjtechno/kmj-codebridge/pull/1509)
at head `ecfdc20ab7dafef94d8b4effc54f0c1b70789ca5`:
`scripts/windows/install-windows-supervisor.ps1` (blob
`70a1673967e7249023b3de2153e9cf06a62c55aa`) and its
`tests/windows-supervisor-installer-dryrun.test.js` (blob
`93f917e87bba741f1e1a230e522e6597d8acddfd`).
On existing P520 enrollment, dry-run returns a **nonzero HOLD** when a token,
proposed config, agent Supervisor binding or observed task collision exists.
A caller cannot treat a friendly preview or exit zero as install admission.
A successful inventory still may be incomplete because task ACLs can hide
entries; `NO_KNOWN_COLLISION` always requires separate independent custody
review and signed operator authorization before any `-Apply` action.

## Consolidated implementation

The recovery branch based on e4edcedb imports the nine RPC/CLI source and
regression files exactly from reviewed PR #1505 commit
5b2de5e207127c749e4ff14a204649f2a31175cd. This preserves mutual Supervisor reply
authentication, rejects truncated RPC streams, and executes CLI validation through
Windows managed-worktree aliases. Both standalone pinned signing verifiers remain
unchanged. No native ACL, grant, journal, service or installer code is changed by
this import. Independent review found no actionable findings in the import.

## Dedicated P520 maintenance grant — verification contract, NO APPLY

The source-only `src/windows-native-maintenance-grant.js` and native
`NativeMaintenanceGrant` parser/verifier now define a **separate** canonical
`native-clean-reinstall-maintenance-v1` Ed25519 grant. The grant requires
an exact enrolled owner SID/device/project/enrollment ID, monotonic release
sequence and revision, **fixed** `KMJ-CodeBridge-SupervisorV2` service,
five nonzero 256-bit digests binding the original protected journal, stopped
SCM preimage, independently held predecessor backup, exact signed replacement
pair and fixed installer, a nonzero 128-bit unique grant ID, and a maximum
600-second validity window. Enrollment and first-activation grant bytes are
rejected by the maintenance parser. Both JavaScript and native Windows
verifiers require the pinned Elite Ed25519 trust anchor and exact canonical
bytes; malformed/reordered/duplicated fields, foreign keys or stale grants
fail closed.

**This is data/signature verification, not executable authority.** The
official Elite issuer does **not** yet issue the new maintenance purpose;
no current enrollment grant can be re-purposed. There is no native trusted
Windows SCM decommission adapter, protected one-time grant-consumption
journal, fixed installer privilege channel or proven original-image rollback.
The JS verification result always reports `mutationAuthorized=false` and
`activationAuthorized=false`. An arbitrary administrator, detached
signature, source SHA or local fixture is not a replacement for official
issuer support, an independently reviewed owner-scoped maintenance decision,
actual stopped-service custody, the signed pair, held source handles and
durable rollback receipts. Never start a native clean reinstall from this
source contract or treat its CI tests as live P520 recovery.

## Replay-resistant maintenance intent ledger: review-only source contract

`src/windows-native-maintenance-intent.js` implements a bounded,
canonical JSONL parser and unsigned proposal interface for a **separate**
native maintenance intent history. Every history requires an existing
protected-root genesis preimage; an empty, truncated, malformed or
noncanonical log fails closed. The parser enforces the exact enrolled
device/project/owner SID/enrollment ID, strictly increasing release
sequence, no signed issuance before the prior terminal completion,
no repeated grant IDs, exactly one pending intent at a time and a single
matching `reinstalled` or `restored` terminal record. Pending,
duplicated, conflicted or incomplete records cannot silently become a
new maintenance admission. An intent admission also reserves room for its mandatory terminal record
**before** accepting the new grant. At a 1024-row ledger limit, a history
with 1023 rows cannot accept another intent, even if that intent alone would
fit. The byte limit similarly reserves the maximum canonical terminal row
to avoid leaving an unrecoverable permanently pending intent. A disposable
1023-row fixture checks this fail-closed reservation boundary.

The proposal binds the exact canonical grant
SHA-256 and original journal, stopped service, predecessor backup,
replacement pair and fixed installer digests. Regression tests check
replay, mismatched identities, partial tails, duplicate fields, altered
UTF-8, invalid terminal receipts and unclosed intents.

**CRITICAL:** The source functions are `planUnsigned...`: they perform
no signature verification, file writes, locking, protected journal access,
exclusive ownership or SCM actions. Every result explicitly reports
`mutationAuthorized=false`, `protectedIntentConsumed=false` and
`activationAuthorized=false`. A locally constructed genesis or append
buffer is not accepted proof of a protected on-disk journal. Production
requires a separately audited **native** Windows custody adapter that
verifies the original Elite signature and exact live preimages, atomically
appends a one-time grant under an exclusive protected lock, flushes and
read-backs the intended bytes, retains ambiguity as a recovery fence, and
proves signed rollback. No current source contract implements that writer.

## Native C++ read-only maintenance-intent validator (not a writer)

The portable C++20 files
`scripts/windows/native-supervisor-v2/native_maintenance_intent_review.{hpp,cpp}`
validate the same canonical JSONL maintenance history as the JavaScript
review planner. `native_maintenance_intent_review_test.cpp` exercises
genesis and terminal sequencing, duplicate or replayed grant IDs, strict
monotonic release ordering, backdated issuance, mismatched terminal grants,
noncanonical JSON, malformed SIDs, empty/oversized/truncated records and
receipt constraints. The dedicated `native_maintenance_intent_read_only_negatives`
CTest runs on Linux **and** Windows.

This parser is intentionally compiled into a **separate test executable**,
not the production Supervisor core or host. Its output is explicitly
`protected_ledger_verified=false`, `grant_consumed=false`,
`mutation_authorized=false`, `activation_authorized=false` even when
the untrusted bytes are well-formed. It does not hold an NTFS handle,
validate the original updater journal's protected custody, verify the
owner's Ed25519 grant, append or flush a file, operate SCM, attest the
P520 process identity or authorize a release.

A production native maintenance transaction still needs a review-approved
exclusive protected file-handle journal writer with exact signed-grant
admission, one-use durability, immutable predecessor backup and verified
rollback. Until those exist, **P520 activation stays HOLD**.

## Fixed-root maintenance journal read-only custody

The Windows native `native_maintenance_intent_file_custody.{hpp,cpp}`
is a **read-only** observer for the fixed OS-known Program Files path
`KMJ-CodeBridge-SignedUpdate/maintenance-intent.jsonl`. It requires the
existing protected fixed-root ACL, an unaliased regular file with the
same fixed normalized handle path, the existing Administrators/SYSTEM
file ACL, bounded canonical JSONL parsed from one held handle, SHA-256,
and unchanged file identity/time/size/ACL after reading. The `FILE_SHARE_READ`
handle denies concurrent write/delete sharing during the observation.
Missing and untrusted files remain different fail-closed states. The
observation only returns a digest and bounded record metadata: **no**
raw grant, owner token, private signing key or mutation permission.
Windows CTest uses metadata negatives and the no-write observer.

It does **not** claim an exclusive transaction fence across later actions,
protected `FlushFileBuffers` provenance, maintenance-grant issuance,
single-use consumption, immutable backup, SCM authority or rollback.
The maintenance ledger is currently absent/not independently attested on
P520; a source-code success cannot create it. Never feed this read-only
result into a production SCM transaction without independent reviewed
signed one-use issuer, protected writer, actual active lock and rollback.

## Signed bundle evidence

Read-only verification at 2026-12-05T08:08:28Z used the production pinned
verifiers. All three detached signatures, all component sizes/digests, release
scope and current Windows owner identity passed. Sequence 61 binds revision
5f9963eba3dddc189c0fc01ea69811b33f30f234. The supplied grant digest matches
8bb71bad0c6d5fddf000a2a4003222db94252b82dd0f456493c1979c7657e85a.
The enrollment grant expires 2026-12-06T07:27:41Z. Recheck time at actual use;
do not renew or download merely because recovery is incomplete. Verification did
not consume the grant or modify installed state. Its purpose is
native-owner-enrollment-v1, not teardown or activation.

## Qualified Windows security review requirements

1. Resolve #1498 independently before launching an owner child. A proposed
   creation-time process quarantine is not yet a proven implementation. It must
   exclude owner query-information, query-limited-information, duplicate-handle,
   descriptor-write and equivalent token acquisition paths from creation until
   token validation completes. Review inherited/external handles, thread paths,
   impersonation and privileged principals. Concurrent adversarial tests and
   independent omission controls are required. Do not reuse the blocked local
   experiment or relax existing child-token assertions.
2. Define and implement a separate pinned, canonical, expiring, single-use signed
   maintenance authority. Bind enrolled scope and exact stopped SCM preimage,
   protected journal digest/high-water state, held predecessor backup,
   replacement signed pair and exact privileged installer payload. An enrollment
   grant, caller boolean, administrator token or serialization lock is not this
   authority. Official issuer support is required; no local signing substitute.
3. Implement the real Windows backend for NativeCleanReinstallBackend. The
   existing header/tests are transaction orchestration only. Use a reviewed
   Windows Installer privilege channel with fixed trusted payload and protected
   action data. A signed MSI alone does not establish authorization. Do not use
   a SYSTEM scheduled task or weaken the service DACL to obtain DELETE.
4. Verify protected predecessor backup and full offline dependency custody before
   mutation. Record durable separate intent before removal. Preserve the normal
   update journal and enrollment throughout. Prove stopped state and actual
   service deletion completion, then create the exact dormant replacement.
   Read back service identity, configuration, DACL and image hashes. On known
   failure verify exact dormant rollback; uncertain state retains the fence.
5. Pass Windows CMake/CTest, full Node/Linux/Windows CI and independent security
   review at the exact implementation SHA. Have the official Elite workflow
   sign the complete reviewed runtime/installer, then obtain separately scoped
   owner activation admission. Current sequence 61 media does not contain this
   unfinished implementation. Do not request signing of the current branch as
   though it were activation-ready.

## Preserved runtime and next acceptance

The existing service is stopped; the current caller is not an elevated Windows
token. Restricted SCM queries deny access. Elevation alone does not grant the
service DELETE right. No install, removal, journal reset, token access, enrollment
change, worker enablement or signing configuration change was performed.

The private node-m1-receipt sibling contains a non-Git project tree including
source and dependencies. Do not delete or silently ignore it to make the lane
scan pass. Preserve its entire contents and establish origin/ownership and job
references before any supported quarantine transaction. The dirty enrolled
checkout is outside this source worktree and remains untouched.

After all gates, the operator must record real service-running evidence,
authenticated challenge/response against its exact identity, enrolled agent
readiness, bounded project read/write and command jobs, isolated worktree
creation, one approved autonomous coding execution, signed update, verified
rollback and restart/crash/reconnect checks. Only their actual receipts can
establish the requested P520 acceptance results. SOURCE/TEST/CI evidence alone
cannot establish AGENT_RUNTIME or PRODUCTION recovery. Mail Engine, KMJ-elite
VPS and other applications are outside the mutation scope.

## Validation of the consolidated import

Focused Windows RPC/CLI regressions: 23 passed, zero failures. MSVC/CMake native
build passed. Local Windows CTest: 23 of 24 passed; the exclusive-directory-lock
fixture failed with WIN32_1307 while assigning the fixture owner, consistent with
the non-elevated token. The security test remains enabled and unchanged. This is
a failing local native gate, not an activation approval. Full Node and remote CI
results must be read from their exact-head run receipts before release review.
