# P520 CodeBridge Supervisor — owner/operator review plan

**Status: HOLD / NOT RESTORED / NO APPLY.** This document is a review contract,
not an installation recipe, approval, signature, grant or proof that the physical
P520 is the connected device. Follow the existing scoped owner-gated runtime,
never a manual elevated workaround.

## Scope and non-negotiable exclusions

- **Preserve** the connected regular CodeBridge agent, its enrollment ID, token,
  configuration, project/dirty worktrees and backups. No all-agent uninstall,
  re-pair, token regeneration, account/ACL changes or mailbox changes.
- Treat native Supervisor V2 separately from the normal connected agent.
  A configured agent directory is not proof of a running, signed native service.
- Do not activate the legacy privileged-to-owner child-launch implementation.
  Security issue [#1498](https://github.com/kmjtechno/kmj-codebridge/issues/1498)
  remains unresolved by Windows kernel creation-time proof. The unified native V2
  design should not depend on privileged owner-child creation.
- Do not register, edit, start, delete, enable or replace any Windows task or
  SCM service before a _distinct_, reviewed, exact-purpose signed admission
  and a separately approved owner/operator maintenance transaction.
- Do not use legacy rollback `-Apply` on a partial enrollment: earlier evidence
  warns that it can delete the existing token/proposed config. The create-only
  installer `-Apply` cannot safely repair an existing partial installation.

## Permanent architecture for legacy PR #1499

The old owner-child-token branch remains a DRAFT historical regression record,
not a source of a signable process-launch implementation. The observed Windows
child token is a distinct kernel object from the prepared launch token.
Adjusting the prepared token's ACL, pausing the child, or sampling its descriptor
after creation does not establish a race-free security boundary.

For the replacement architecture, privileged Native Supervisor V2 remains a
fixed-purpose Session-0 control plane. It **must not create or inject an owner
session process**. The separate, already enrolled agent starts under its own
ordinary owner logon context, from an independently verified, limited
interactive-logon task or a separately reviewed least-privileged identity.
No SYSTEM task, elevated owner child, credential reuse or generic command
execution replaces that boundary.

The safe source candidate keeps the legacy owner-child-launch folder out of
the shipping native CMake targets. A recursive source regression scans
nested C/C++ production modules; the Windows hosted CI additionally runs a
negative-controlled Microsoft dumpbin import inspection on both final
native executables, before packaging. It fails when direct imported owner
process-launch, token-launch or remote-thread creation APIs are detected.
This is an actual compiled-output admission gate, not a substitute for the
previously failing kernel fixture. Symbol-free dynamic resolution, ordinal
imports, third-party binaries and runtime behavior still require a qualified
independent Windows binary/architecture review.

For user-visible functionality, the separate nonprivileged enrolled agent and
signed Supervisor must eventually exchange authenticated, scope-bound status
and maintenance receipts without introducing a privileged owner child.
The operating-system task identity, original signed artifact, process SID/PID,
creation-time handle custody, protected task/SCM ACL, fixed approval scope,
one-use maintenance authority, reboot/reconnect and rollback all remain
independent acceptance requirements. Preserve the existing P520 enrollment.

**No completion assertion:** A PASS from the source and linked-import gates
means a class of unsafe API dependencies is blocked. It does not clear
the physical P520 native Supervisor, signed updater, process identity or
rollback HOLD and does not close issue #1498 or #1512.

## Stage 0 — independently identify the **physical** target (READ ONLY)

1. Owner/operator maps the actual Lenovo P520 and physical machine identity to
   the authenticated CodeBridge enrollment. The connected endpoint
   `kmj-kmj-codebridge-desktop-5fvjmet` / `DESKTOP-5FVJMET` does **not**
   independently establish that it is the physical P520.
2. Independently compare non-secret machine identifiers and the pinned hardware
   model against an owner-approved inventory. The current source-only task
   inspector recognizes Lenovo model `30BFS1JG13`, which is an _additional_
   observation, not cryptographic identity or operator consent.
3. If identity cannot be proved, stop with `TARGET_MACHINE_UNVERIFIED`.
   Never move a maintenance grant between device identities.

## Stage 1 — original installation and process custody (READ ONLY)

- Under independently authorized Windows read access, inventory the exact
  Task Scheduler **namespace**, including hidden/access-denied uncertainty.
  Compare one canonical task URI, owner SID, limited run level,
  interactive logon+owner-bound trigger, signed CLI action and working directory.
- An S4U/boot task is **not** interchangeable with a limited interactive
  owner-session task. Its classification is
  `TASK_S4U_REQUIRES_SEPARATE_REVIEW`; do not silently change its trigger,
  logon principal or run level to make it look restorable.
- Independently capture original (not reconstructed) task SDDL, fixed SCM
  service name/configuration/security descriptor, protected journal and
  predecessor backup identity; retain any ABSENT-vs-RUNNING contradictions.
- Correlate an actual native Supervisor process via PID **plus creation time**,
  exact image and digest, owner SID/session, live held process handle, process
  and token ACLs. A git-detached checkout or configured path is not a runtime
  attestation.
- Observed task absence is not proof of complete namespace absence when ACL
  restrictions may hide task entries. No VSS snapshot is restored merely
  because its action path looks familiar.

## Stage 2 — official immutable signed source and distinct authority

- Read the real owner-signed stable manifest, detached Ed25519 signature,
  immutable archive digest and size, monotonic sequence, pinned publisher key,
  exact Node/runtime/native binary digest and dependency lock from the trusted
  publisher. The latest Git main SHA or release-marker alone is insufficient.
- Verify the grant's **purpose**. A `native-owner-enrollment-v1` grant does not
  authorize `native-clean-reinstall-maintenance-v1`, task registration,
  privilege change or rollback. Reject expired/replayed/foreign grants.
- The dedicated maintenance issuer, protected one-use intent ledger,
  original stopped SCM preimage, exact held backup, signed replacement and
  verified rollback must all be independently admitted. Missing any one
  means `MAINTENANCE_ADMISSION_BLOCKED`.
- Never copy private signing keys or tokens into code, chat, CI, logs or
  untrusted files. An administrative session alone is not owner signing.

## Stage 3 — preservation-first disabled preparation (SEPARATE APPROVAL)

A qualified reviewer first approves the exact scoped implementation and its
negative tests at an immutable GitHub head. Only then, if the owner explicitly
authorizes the exact target and the existing protected operator path verifies
all preconditions, may an already-installed bounded maintenance adapter
prepare **only** the exact dormant/disabled Supervisor predecessor. No live
agent interruption, token/config replacement, fresh enrollment, or unscoped
process launch is permitted. A previous configured service that is already
running, ambiguous, partially removed or not signed remains HOLD.

- Protected single-flight fence is acquired **before** accepting a one-use
  maintenance intent; original journal and backup are pinned under the held
  fence and independently read back.
- Verify stopped/idle SCM service and zero admitted agent jobs before any
  eligible dormant replacement. `DeleteService` request is not proof of
  deletion completion.
- Durable exact predecessor rollback exists _before_ any mutation.
  Any ambiguous result retains the fence and requires independent readback;
  never retry blindly, skip failed tests or relax security permissions.
- A successful disabled preparation is **not** native activation, authenticated
  agent health, signed runtime or production acceptance.

## Stage 4 — separate activation and acceptance (SEPARATE APPROVAL)

Activation needs a new owner-scoped authorization, fully verified signed media,
independently reviewed Windows security and a protected production operator
gate. Only real device receipts can mark completion:

1. Exact signed Supervisor service image and owner-held fixed service status;
   challenge-response authenticated RPC with verified PID, SID, token and ACL.
2. Existing enrolled agent reconnect without enrollment/token changes;
   real bounded project operations, isolated QA, worker capacity and no
   privileged owner-child launch.
3. Actual monotonic updater, recovery after restart/network interruption,
   signed rollback/reconnect with original journal preserved and independent
   audit receipts. No proof may be inferred from a CI check or timer state.

**Current known blockers (2026-12-06):** #1498 qualified Win32 object-security
acceptance absent; #1512 original physical machine/process/task preimage,
official distinct-purpose signed maintenance issuer and protected writer/SCM
adapter, trusted original release and rollback are not independently verified.
P520 CodeBridge native status reports `PROCESS_IDENTITY_NOT_CORRELATED`
and `WINDOWS_UPDATE_NOT_IMPLEMENTED`. Therefore **RESTORE_ELIGIBLE=FALSE**,
**SIGNED_RUNTIME_VERIFIED=FALSE**, **ACTIVATION_AUTHORIZED=FALSE**.

## References

- [#1498 child-token security](https://github.com/kmjtechno/kmj-codebridge/issues/1498)
- [#1512 preserve-enrollment recovery](https://github.com/kmjtechno/kmj-codebridge/issues/1512)
- [P520 source admission contract](./P520-NATIVE-RECOVERY-ADMISSION.md)
- [Microsoft CreateProcessAsUserW security descriptor scope](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessasuserw)
- [Microsoft Task Scheduler logon type](https://learn.microsoft.com/en-us/windows/win32/taskschd/principal-logontype)
- [Microsoft Task Scheduler run level](https://learn.microsoft.com/en-us/windows/win32/taskschd/principal-runlevel)
- [Microsoft GetSecurityInfo race caveat](https://learn.microsoft.com/en-us/windows/win32/api/aclapi/nf-aclapi-getsecurityinfo)
