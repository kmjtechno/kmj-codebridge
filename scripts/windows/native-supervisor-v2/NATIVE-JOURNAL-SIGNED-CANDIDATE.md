# Native signed pair and journal candidate binding (read-only)

This narrow preflight compares a verified canonical **PENDING** journal
candidate to the same raw signed native-pair manifest: exact sequence,
revision, runtime archive size and SHA-256, and the raw manifest SHA-256.
It then requires the previously implemented fixed owner-pinned Ed25519
signature verification and digest/size checks of all three existing
component file handles.

A signed pair from another release cannot be paired with a consumed
sequence, mismatched archive, different manifest, READY or ROLLED_BACK
journal. Synthetic CTest covers a known manifest SHA-256 and negative
candidate/signature cases; **CI never contains Elite signing private keys**
and never issues a real signed release.

The positive enum is **only signature and component byte matching**.
Even with this result, trusted owner public-key origin, protected source
file custody and handle sharing, durable locked journal, signed native
installer authority, owner TokenUser, drain, SCM launch identity, health
and rollback need separately reviewed and verified paths.
This source is not connected to an active updater and does not install
or modify P520 services.
