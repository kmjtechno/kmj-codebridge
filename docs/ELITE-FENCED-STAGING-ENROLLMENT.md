# Main Platform fenced staging enrollment candidate

Start at [the official release entry point](RELEASE-START-HERE.md). This
component is **source-only** until the exact protected main SHA is signed
and independently verified on KMJ-elite. The existing production/staging
contract and the Elite V3 signer remain authoritative.

## Owner preparation (not installation)

`scripts/production/owner_prepare_fenced_staging_enrollment.py` must be
executed from the real immutable signed runtime path, not a downloaded
script, Git checkout or current-symlink spelling. It requires Elite root
and reuses the pinned historical signed archive verifier and existing V3
lock. It checks:

- current V3 live-state/source identity and exact candidate file pins;
- quiescent fixed incumbent staging service, no drop-ins or stale daemon
  configuration, and known reviewed incumbent runner/unit bytes;
- incumbent approval byte digests and exact scalar schema, actual canonical
  staging and production pointers, and rollback file modes/ownership;
- a private, create-only candidate bundle with all six file SHA-256
  digests, exact predecessor identity and completion receipt.

Default is plan-only. The separately explicit
`--apply --confirm OWNER_PREPARE_FENCED_STAGING_ENROLLMENT_ONLY`
operation creates only a private bundle under
`/var/lib/kmj-main-platform-fenced-enrollment/<signed-revision>/`.
No live installation, service start, approval mutation, or release pointer
change is performed. Partial or duplicate bundles block; they are not
silently replaced or retried. Preserve the original bytes and reconcile
any uncertainty with the owner.

A later independently reviewed migration must prove the current incumbent
is still the same, prevent concurrent legacy dispatch and lock inode
replacement, reverify the signed candidate and bundle, and safely install
the fixed root runner/unit/helper and private fence directory. A new exact
candidate approval, backup/restore/rollback and storage evidence are
required. Never transplant the stale incumbent approval to the new runner.
The preparation bundle is not a deployment or rollback receipt.

## Internal owner admission

The existing release ingress has a separate default-off
`enableMainPlatformPrepare` setting and internal
`prepareMainPlatform` method. There is deliberately **no public tool
definition or gateway routing** for it until a trusted root adapter is
implemented, independently qualified and enrolled.

The internal method requires the dynamic enrolled owner subject, exact
tenant, explicit Main Platform device/project and read/write/execute
permissions and scopes. It accepts only candidate SHA and expected live
predecessor. Trusted server-owned evidence provides the current source and
approval digest. It rechecks authorization before and after reservation,
refuses changed approval bytes, requires an exact bound root ACK and
returns `liveStatus: UNVERIFIED`.

The trusted adapter must independently perform a durable exact reservation
and atomic root approval/digest/predecessor recheck under the reviewed
lock lifetime. The legacy staging deploy and unbound receipt refresh RPCs
are **not** an implementation of that adapter. Uncertain reservations
remain fenced. No source merge, configuration flag, returned ACK, or
bundle grants permission to activate production.

## Validation

Linux CI runs disposable filesystem bundle fixtures, including duplicate
and symlink refusal, durability failure, root metadata validation and
exact source pins. Ingress regression tests exercise missing owner grants,
scope revocation, digest drift and invalid ACKs. Actual host enrollment,
signed runtime readback and staging/production qualification remain
separate.
