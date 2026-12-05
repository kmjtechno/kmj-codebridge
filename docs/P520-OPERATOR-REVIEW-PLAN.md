# P520 legacy Supervisor recovery — qualified operator review plan

Status: **HOLD / review only**. No installation, task reconstruction, activation,
signing or runtime change is authorized by this document. Scope is only device
`kmj-kmj-codebridge-desktop-5fvjmet`, project `kmj-codebridge`.
Related: PR #1505 and issues #1130, #1279, #1498.

## Evidence inventory — 2026-12-05 IST

| Item                                     | Evidence source                           | Observed state / limit                                                                                                                                                             |
| ---------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native SCM `KMJ-CodeBridge-SupervisorV2` | Latest owner report                       | Stopped, Manual; preserve                                                                                                                                                          |
| Legacy Supervisor task                   | Latest owner report                       | Absent; existing-task repair is ineligible                                                                                                                                         |
| Owner Auto Sign task                     | Latest owner report                       | Disabled; preserve, no signing configuration inspection/change                                                                                                                     |
| Enrolled regular agent                   | Authenticated CodeBridge project readback | Connected at `4f0a96ceba203315262da219d51b554e716355c9`                                                                                                                            |
| Project checkout                         | Read-only Git HEAD                        | `39afaf5eed7c22806833abaeac09b463b091dece`; separate from active runtime                                                                                                           |
| Supervisor RPC                           | Authenticated project tool                | Unavailable; configured pipe is unverified                                                                                                                                         |
| Five autonomous loops                    | Previous authenticated runtime handles    | Unconfigured / not started; no automatic opt-in                                                                                                                                    |
| Protected legacy config/token            | Local metadata and bounded config read    | Both exist; neither is a reparse point; token contents were not read                                                                                                               |
| Pipe and token-file binding              | Canonicalized config fields               | Match the fixed P520 pipe and existing token path                                                                                                                                  |
| Configured legacy runtime                | Directory presence / basename comparison  | Present; SHA-shaped directory name differs from connected runtime SHA                                                                                                              |
| Colocated signed metadata                | File-existence checks only                | No release marker, manifest or signature at configured runtime root; external signed evidence may exist, so this is not proof the runtime is unsigned                              |
| Token DACL                               | Read-only security descriptor             | Protected; no Allow/Deny principal outside SYSTEM, Administrators and current owner observed; effective rights, required-principal completeness and token custody are not attested |
| Legacy agent-config file                 | Presence only                             | Present; enrollment contents were not exported                                                                                                                                     |

The fixed legacy paths inspected were
`C:\ProgramData\KMJ-CodeBridge\P520\supervisor.json` and
`C:\ProgramData\KMJ-CodeBridge\P520\supervisor.token`.
A configured install directory, SHA-shaped name, clean Git tree or release marker
alone is not signature verification or running-process attribution.

## Current eligibility decision

**INSTALL_ELIGIBLE=false.** The create-only
`scripts/windows/install-windows-supervisor.ps1` refuses an existing token,
existing Supervisor agent binding, colliding task or proposed config. Its
default dry-run returns before those apply-time collision checks; its friendly
dry-run output is not complete installation admission.

The universal existing-task repair requires one matching enrolled task.
An absent task plus existing config/token is partial state, not a fresh install.
Do not delete, rename, regenerate, copy or re-ACL those files to make a
create-only installer eligible. Do not reconstruct a task from guessed paths
or launch the dormant native service as a substitute.

## Stage 1 — operator evidence and custody review, read-only

The qualified operator must record these preimages in a private reviewed
receipt, without credential values or raw argv:

1. Complete Task Scheduler namespace inventory for the exact legacy task name;
   denied/incomplete enumeration is not absence. Record the dormant native
   service identity/start mode/state, without starting it.
2. Existing legacy installer backup/manifest provenance, original task action,
   executable digest, account SID/session, task path, principal/logon type and
   trigger policy. A task name or unsigned XML alone is insufficient.
3. Existing config/token file identities, protected parent chain, DACL/owner,
   intended enrolled principal and approved immutable runtime bindings. Token
   bytes remain local and are never copied into chat, source or PR evidence.
4. Actual connected agent PID plus creation time, SID/session, Node executable
   digest, fixed runtime/config binding, heartbeat/catalog and absence of a
   duplicate device session. Project HEAD is not this proof.
5. Signed release manifest/archive/signature identities and original pinned
   Ed25519 public authority; expected key ID is `kmj-release-2026`. Verify exact
   approved source, archive size/SHA-256, signature, locked dependencies and
   monotonic sequence using the existing reviewed verifiers. No inferred
   sequence, private key transfer, signing-task enablement or trust-pin change.

**Abort/HOLD:** missing custody, unexpected owner/task, namespace ambiguity,
unverified signature, mismatched process, missing signed artifact or incomplete
inventory. Keep the connected agent and all existing files untouched.

## Stage 2 — choose a reviewed restoration design

There is currently no admitted automatic apply path for this observed partial
state. A qualified Windows security/operator reviewer must decide whether a
verified original legacy installation backup permits an exact restore-only
transaction that preserves the existing enrollment, token and binding.

That transaction needs its own reviewed source, exact preimages, owner-approved
operation, collision/single-flight handling, rollback and private readback.
This document supplies no task-creation or ACL-repair commands and does not
claim that such a restore implementation already exists.

If that proof cannot be established, remain blocked. A separate future migration
proposal must explicitly address preservation of existing state; the generic
create-only installer and unfinished Native V2 do not supply that proof.

## Stage 3 — source and signed candidate admission

Before any operator applies a separately approved restoration transaction:

- Final PR #1505 head must have complete unchanged Windows/Linux GitHub CI,
  independent source/security review and normal protected integration.
- Record the exact candidate source SHA and complete signed artifact identities
  at review time, not a mutable branch, abbreviated SHA or source-only ZIP.
- Keep #1498/#1499 isolated. Main-based source CI does not validate their
  unresolved actual child-token creation-time boundary.
- Local failures remain explicit. The existing native directory-lock fixture
  returns WIN32_1307 when this owner context cannot assign the fixture's
  Administrators owner. Never alter production ACLs or enable privileges merely
  to turn that test green.
- Obtain separate, exact operator authorization for the concrete restore-only
  transaction and rollback. Development/PR approval is not activation authority.

## Stage 4 — authenticated legacy health acceptance

Only after the separately approved operation:

1. Verify the exact task and retained process identity against approved
   preimages. No unknown-process kill/restart or duplicate agent launch.
2. Prove same-connected-pipe server PID/image/creation time/principal and fresh
   mutual v2 HMAC status. Wrong-MAC and forbidden-operation cases must fail.
3. Independently repeat project-scoped remote Supervisor status/device/config
   RPC. A local pipe connection or task state alone is insufficient.
4. Correlate the connected agent with the approved signed runtime and private
   config. If legacy status still reports `PROCESS_IDENTITY_NOT_CORRELATED`,
   leave restart and update unsupported.
5. Prove rollback through the reviewed restoration manifest. A failure cannot
   authorize deleting unfamiliar tasks/files or stopping the existing agent.

## Stage 5 — functionality remains separately gated

Legacy RPC restoration does not implement #1279's automatic signed updater,
job drain, retained process custody, durable anti-rollback reservation,
transactional restart/rollback or real signed sequence-to-later-sequence update.
Require those exact mechanisms and live restart/reboot acceptance separately.

All five workers remain unchanged until their own reviewed per-project opt-ins
and zero-cost/consent admission are verified. No paid service, provider switch,
silent local inference fallback or inferred coding-worker permission.

## Worktree disposition — preserve evidence

Three registered `node-m1-main*` lanes have hidden ordinary `.git` files and
readable exact HEADs. The same private lane parent also contains
`node-m1-receipt`, which is not registered and is not a Git worktree. The older
installed scanner attempts to treat every directory as a lane and fails there.

Do not prune, remove, rename or repair those directories or the dirty source
checkout. Current reviewed source already has a read-only diagnostic fallback;
its presence in source does not mean it is installed. Use the separate managed
baseline/feature worktrees for QA. Any future archival of receipt material needs
an independent preservation inventory and explicit scoped authorization.

## Sign-off required

The qualified Windows operator/security reviewer must supply a reviewed
restore-only design, complete custody/signature evidence, concrete rollback,
exact target identities and separate owner authorization. Until then:
**NO APPLY; NO NATIVE V2 ACTIVATION; NO SIGNING-CONFIG CHANGE; NO RECOVERY CLAIM.**
