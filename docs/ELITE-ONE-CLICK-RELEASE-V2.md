# Elite One-Click Release V2

This is a versioned candidate, not a live root installation. V1 binaries,
signer policy, signing keys and existing deployment timers stay unchanged.

After independent review, CI and a separately verified create-only installer,
the owner can use one command:

```sh
kmj-one-click-release --project codebridge --action release --confirm OWNER_APPROVES_PINNED_FAST_RELEASE
```

No manual SHA is required. The dispatcher selects the exact current main SHA,
checks required workflow admission and passes that same SHA to the dedicated
nonroot signer. The signer rechecks fetched and remote main, protected review,
exact checks, signed history, sequence ceiling, key identity and the policy
again before key use. If the source changes, signing stops; no silent retry
against a different source. The signed PR is queued for GitHub's independent
protected review and auto-merge. A signing receipt is not a live receipt.

The owner can use `--action preflight` instead of release, without a confirmation
or manual SHA. This performs key-free signer admission (it may fetch and take
a temporary private lock), reports the intended sequence and exact SHA, and
never signs or publishes. Known blocker codes such as
`SEQUENCE_POLICY_EXHAUSTED` are preserved; arbitrary child output is not exposed.

The installer creates versioned files and a separate command. It refuses
conflicting files and leaves V1 usable. The reviewed SHA and installer digest
must be independently verified by the owner before use. Existing policy expiry
and sequence ceilings are never extended by either V2 action. A future bounded
owner enrollment and authenticated dashboard broker are separate work. The
existing independent review and signed deployment/rollback timers remain
authoritative. Live activation and health still require verification.

## Existing Artifact V3 enrollment

Any V3 enrollment, recorded state or sequence-ledger marker fences the legacy
signer, even if the marker is malformed or a dangling link. On such a host,
`inspect` and `status` read the bounded root-owned V3 record and timer state.
They explicitly report that independent live attestation has not been performed.
If the recorded live revision already matches exact main, `release` reports
that recorded match without signing again. A different revision remains the
responsibility of the independently enrolled V3 automatic controller. The
legacy preflight and sign actions are refused. The dispatcher does not start
the V3 unit, change enrollment, extend a policy or claim a new deployment.

Existing V2 installations are not automatically overwritten. This source change
requires independent review, the offline dispatcher regression gate and a
separately verified root-owned upgrade. The installer pin must match the exact
reviewed dispatcher bytes. Do not enable the retired timer, remove V3 markers
or bypass the signer.

## Existing root installation: exact V3-aware upgrade candidate

After exact-head CI and independent owner review, independently verify and
upload the reviewed upgrade script and dispatcher bytes into a private,
root-owned directory (mode 0700, no writable or linked ancestors) on
KMJ-elite. Do not execute an unreviewed downloaded script. The successor
dispatcher SHA-256 is:

```text
ba82d12ce71542d75982ba3e4065f87b24b687ee2c2eab8ff88285a6bfc29fb1
```

The first allowed legacy predecessor SHA-256 is
`042189331666e0a7823c58784cb1fb1d7b81a54624b8f4e59b8004e3fec475f5`.
The reviewed V3-aware intermediate dispatcher is also accepted: `3cf3ee4cda97082d329026128e103de90dac84f3f469256703346e9ae9a137a5`.
An unknown installed dispatcher, wrapper, permissions, symlink or missing
V3 fence blocks the operation. This is not a general installer or recovery
command. No network, signer, key, policy, state, pointer, timer or service
mutation is performed.

After uploading the reviewed files (example private paths below), run the
read-only plan:

```sh
/usr/bin/python3 -I -B /root/kmj-reviewed/owner_upgrade_elite_fast_dispatcher_v3.py --reviewed-local-source /root/kmj-reviewed/elite_fast_release_v2.py
```

Only after independently checking that exact plan and quiescing any other
owner dispatcher invocations, the owner can apply:

```sh
/usr/bin/python3 -I -B /root/kmj-reviewed/owner_upgrade_elite_fast_dispatcher_v3.py --reviewed-local-source /root/kmj-reviewed/elite_fast_release_v2.py --apply --confirm-owner-reviewed-v3-dispatcher-upgrade
```

The fixed existing wrapper is verified, original bytes are fsynced into a
new private backup beneath the dispatcher directory, then the new file is
atomically replaced and read back. A cooperative directory lock serializes
this installer only; it does not stop unrelated root processes. An uncertain
result requires owner reconciliation and never automatically restores the
legacy dispatcher or enables legacy authority. A successful readback proves
only the dispatcher installation, not a new release, signed activation or
live fleet health. The V3 controller remains the sole CodeBridge release
authority.

## Main Platform canonical preparation

After a reviewed root dispatcher upgrade, one owner-confirmed `--project main-platform --action prepare` selects the exact current main SHA when `--sha` is omitted. The existing CI gate and exact staging-approved ref must match. The controller fetches six SHA-256-pinned operational programs from immutable reviewed source 337914e8a47aa572d982fce2d0df5d8ea2293ef4, not arbitrary candidate helper bytes. It runs build, local recovery, content coverage audit, sealed staging preparation and backup-based isolated rollback in order. Its existing root-private release-prepare directory must be present and protected. An exclusive durable per-revision journal fences interrupted work; do not delete it or retry blindly. Completion is PREPARED_NOT_ADMITTED, never an approval or LIVE receipt. A separate protected activation authority still requires actual staging readback, authenticated QA, all admission evidence and owner authorization. The dispatcher no longer invokes the legacy combined prepare/release helper to create approval. Existing post-activation recovery remains narrowly scoped to the exact live SHA; do not retire legacy recovery until the replacement is proven.
