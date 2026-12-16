# Exact historical prepare disposition — source-only enrollment proposal

This is a one-case recovery protocol for historical candidate
`724fd3dd6681a01bf0af9c92abf8b163b654a406`, live predecessor
`platform-9f058af6e697`, staging
`9f058af6e697b5958859632ed64cff131888c53c` and proposed fresh candidate
`4df7a16509d1a5107fb23cd47d95b48a18bfebd1`. It does not admit a release,
complete the old journal, skip fresh prepare phases, install anything or sign.

## Candidate update (2026-12-16)

The previous target `31ba7a125731ad3f042ba2b6e180b2ff240cbc6c` no longer matches main.
The new target `4df7a16509d1a5107fb23cd47d95b48a18bfebd1` contains Owner Plan signed capabilities.
Staging-approved must match the exact new SHA before reconciliation;
this change grants no approval or ref movement. The installer can upgrade
the previous byte-pinned controller only before trust enrollment and with
no outstanding request or ledger. It preserves the old controller in a
root-private backup. Both independent signatures and all original locks,
journal, baseline, restore and admission checks remain required.

## Independent review and enrollment

Use one consolidated exact-head protected review and CI for the dispatcher,
controller, authorization module, fixture tests and this contract. Before
installation, separately verify the installed dispatcher predecessor and the
current protected Elite installation authority. The consolidated owner-only source upgrade is
`scripts/production/owner_upgrade_historical_disposition_controller.py`.
After exact protected merge, independent review and all required CI, verify
the installer SHA-256 against the reviewed commit on Elite. Run with
`--reviewed-codebridge-sha <protected-merge-sha>` first without `--apply`.
Only after read-only readiness, repeat with `--apply`
and `--confirm-reviewed-historical-controller-upgrade`. It checks the installed
predecessor pin, exact current main CI, all three lock identities and the three
new source hashes. It retains a root-private predecessor copy and atomically
replaces only the dispatcher, leaving trust enrollment default-off. It cannot
roll back or activate a production application. Do not invoke an unreviewed
installer or substitute caller-provided hashes. Source is **not enrolled**
until this installation and independently approved trust enrollment are proven.

The fixed root-owned directory is `/usr/local/libexec/kmj-fast-release`.
The owner-enrolled policy file `historical-disposition-policy.json` must be
regular, single-link, root-owned, mode 0400 or 0600, within trusted root parents.
Its exact fields are:

- schema = kmj.historical-disposition-policy.v1
- controllerSha = independently reviewed immutable CodeBridge commit SHA
- controllerFileSha256 = SHA-256 of installed main_prepare_reconciliation_controller.py
- authFileSha256 = SHA-256 of installed main_prepare_disposition_auth.py
- ownerDerHex, reviewerDerHex = independently enrolled Ed25519 SPKI DER public keys, lowercase hex
- ownerKeySha256, reviewerKeySha256 = independently verified SHA-256 fingerprints of those DER bytes

Do not generate two roles with the same key, accept keys from a request,
export private keys, enroll caller-supplied authority, or substitute GitHub
review for the distinct cryptographic approval. If the independent public
key or owner policy is absent, stop. Policy enrollment is a separate
privileged operation, not part of the dispatcher.

The owner must have the following pre-existing root-owned mode-0700
directories with trusted parents:

- `/var/lib/kmj-main-platform/release-prepare/historical-disposition-724fd3dd6681a01bf0af9c92abf8b163b654a406` (empty before first authorization)
- `/usr/local/libexec/kmj-fast-release/historical-reconciliation-request`

The fixed request directory contains only the canonical ASCII
`authorization.json` and the two 64-byte detached binary signatures
`owner.sig`, `reviewer.sig`, each regular single-link mode 0600.
Use the reviewed plan and authorization contract in
`main_prepare_disposition_auth.py`. Signature scope is historical disposition
only, with a maximum 600-second validity; signatures use the exact
domain-separated canonical bytes. No generic signer is exposed.

Once independently enrolled, the fixed owner-root dispatcher operation is:

```sh
kmj-fast-release --project main-platform --action reconcile-historical \
  --sha 4df7a16509d1a5107fb23cd47d95b48a18bfebd1 \
  --confirm OWNER_APPROVES_PINNED_FAST_RELEASE
```

The controller acquires the existing state, production and staging lock
identities without creating or replacing locks. It recomputes evidence and
refs/CI, reserves a nonce durably, recomputes the plan, commits the receipt
and verifies readback. A partial reservation, absent lock, changed plan,
different key, ambiguous ledger or other incomplete journal fails closed.
The original journal remains intact.

The prepare dispatcher may consume only the matching committed receipt
for that exact historical journal, unchanged baseline and exact fresh
candidate, and rechecks both signatures and all evidence. It does not
allow later candidates or a changed baseline; a separate reviewed
reconciliation is required if the exact case drifts. It never skips the
fresh candidate's existing preparation phases, rollback, staging or
production admission. A prior backup PASS is not a new transaction's
candidate-bound receipt.

The controller/receipt module is source-only pending reviewed installation,
exact source validation, distinct key enrollment, and actual signed readback.
A merged PR, plan PASS or this document is not LIVE.
