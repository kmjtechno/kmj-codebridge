# Enrolled V3 ancestry repair qualification

The owner reported installed manifest
`c557cf94a2aa22818a38d13224da58fea977ece234db83a36c5f2ae5287b0e19`
and controller
`cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828`
on 06-12-2026. Both installed ancestry dependencies also match the exact
historical V3 enrollment. PR #1547's latest independently approved source
and 5/5 successful checks establish a source candidate, not host permission.

The qualification module independently checks all thirteen installed pins,
the exact installed controller, both candidate dependencies, and the exact
successor manifest. Only the two reviewed dependency files and
`installed-sources.json` (last) belong to its change set. It reuses the
previous reviewed host plan for the original installation, including unit,
policy, state, lock and verified live gateway checks. It does not access
signing keys or expose private state.

This is a **read-only qualification**, not an installer. Apply is intentionally
unavailable. A missing or mixed dependency, unknown predecessor, unresolved
transaction or existing signer fence remains blocked. A matching successor
map means the bytes match, not that a release succeeded.

Before enabling any production migration, independently review the
multi-file transaction: retain the existing root controller flock and shared
signer exclusion, quiesce only the existing release timer, preserve
enrollment and signing state, create durable exact backups and staged
replacements, update the manifest last, verify the complete resulting
dependency map and unchanged gateway baseline, and reconcile interrupted
transactions without clearing an unknown lease or changing the owner policy.
Only the owner-controlled reviewed installation path may apply the migration.
The fixed three-file replacement core is now implemented and tested in
disposable fixtures. It creates durable original backups and a prepared
record, updates the manifest last, verifies replacement identities, and
restores originals on an attributable failure. An unknown inode or backup
is never overwritten by recovery. Tests inject faults immediately after
each rename and an independent target mutation. The candidate orchestration adapter now holds the existing root
controller lock and the shared exclusive signer marker, verifies unchanged
host guards and runtime around every mutation, stops only the release
timer, and restores the original timer only after a complete verified
old/new map. The same signer lock is retained if a transaction or receipt
is uncertain. Tests exercise the orchestration order and fail-closed
outcomes. The production CLI still has no apply operation: independent
review, full host adapter qualification, and durable crash reconciliation
must establish the final executable migration before installation. No
remote MCP operation should install it.

The new source manifest hash is
`edb4b62f95a699ae30764a9a9e1df77232b23243bc40953c28578efe23304e83`.

The transaction journal records original and staged file identities and
hashes, not private policy or signer data. The fixed owner-host integration
seam binds the qualified predecessor to the existing locks and guard
adapter, but is intentionally not called by the CLI or any other service.
No activation instruction is issued before independent exact-head review,
host qualification and durable recovery verification. A retained migration
fence remains a blocker even when the installed byte map is already current.
