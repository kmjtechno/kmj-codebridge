# Enrolled V3 ancestry repair — owner migration candidate

The owner reported the exact historical installed V3 manifest, controller
and two ancestry dependency SHA256 values on 06-12-2026. The original
source repair PR #1547 passed 5/5 CI and independent review. The combined
migration candidate requires its own exact-head CI and independent review.

The fixed manifest transition is:

- Original: `c557cf94a2aa22818a38d13224da58fea977ece234db83a36c5f2ae5287b0e19`
- Successor: `edb4b62f95a699ae30764a9a9e1df77232b23243bc40953c28578efe23304e83`

Only the two fixed reviewed ancestry dependencies and their installed
manifest are changed. The default CLI is read-only qualification, checking
the pinned historical helper, all thirteen installed dependency identities,
the controller, candidate dependency bytes, owner policy, release state,
units and actual live baseline for the predecessor. Unknown or mixed bytes,
pending transactions, existing fences and unsafe directories fail closed.

The proposed local owner apply entrypoint requires exactly the fixed
confirmation argument defined in the source and the existing root
KMJ-elite host identity. It is not enabled remotely and must not be
installed or used before independent exact-source review and CI.
The owner must first qualify the pinned candidate from a trusted checkout.
There is no generic path, command, key, policy, release target or
force-unlock argument.

The migration retains the root controller flock, acquires the existing
shared signer exclusion without deleting another lease, stops only the
existing release timer, verifies unchanged guards and live runtime, creates
durable private exact backups and stages all three replacements, updates
the manifest last, and validates the complete resulting map. The original
timer state is restored only after a complete verified new or rolled-back
map. A rolled-back operation exits nonzero. The migration itself never
signs or publishes an artifact; the existing timer may later operate under
its unchanged admission rules.

The durable prepared journal records original, candidate and backup file
identities and hashes. Each rollback replacement also has a pre-rename
identity record. A hard crash or uncertain failure deliberately retains
the migration fence and recovery artifacts for explicit owner
reconciliation. The candidate does not automatically clear a retained
fence, infer ownership of an unknown inode, resume a mixed installation,
or reset signing state. A failure after apply begins reports unknown
mutation status rather than asserting that no change occurred.
A complete installed successor map is not evidence of a live release.

Tests exercise exact pin qualification, file replacement and post-rename
rollback boundaries, unknown inode refusal, durable rollback identities,
exclusive signer marker creation and refusal of existing/altered markers,
orchestration order, uncertain-result fences and the strict local owner
CLI. These are disposable fixtures, not actual host qualification or
production release evidence. Actual host dry-run, independent review,
exact CI, owner authorization, migration readback, signer admission and
verified signed live runtime remain separate gates. No host activation
instruction is issued until the candidate has passed its review gates.
