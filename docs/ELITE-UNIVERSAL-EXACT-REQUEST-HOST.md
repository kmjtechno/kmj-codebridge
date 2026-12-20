## Owner-host migration (source-only; existing V3)

The reviewed source file
\`scripts/production/owner_upgrade_elite_universal_exact_request.py\` is a
single owner-confirmed, fixed three-file migration, not another release service.
It requires an independently trusted root-owned checkout/staging directory,
exact source blob IDs and exact enrolled controller/signer/dependency manifest
bytes. A no-argument invocation is read-only. A confirmed invocation accepts
only the literal flag
\`--apply --confirm-owner-reviewed-v3-exact-request-upgrade\`.

The CLI uses the enrolled V3 controller flock and retained nonroot signer
exclusion, a paused existing V3 timer, verified live gateway/Supervisor unit
identities, immutable source and unit pins, private rollback bytes and
manifest-last atomic replacement. Unknown pre-existing transactions, source
drift, running release phases, unsafe directories or changed root guards
fail closed; uncertain failures preserve evidence and the exclusion, never
delete or overwrite unknown host contents. A known failure restores exact
predecessors and returns nonzero. No key import, signing, publisher, CI bypass,
new service or application deployment is performed by the migration itself.

**Important**: Source verification and GitHub CI do not mean that this owner
operation was run on Elite. The separately authenticated release-request ledger
still needs a reviewed fixed executor binding, and V3 live health must be
independently read back. Do not enable remote requests until those gates pass.
