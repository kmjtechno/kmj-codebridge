# KMJ-elite V3 Stale Signed-Candidate Reconciliation Contract (18122026)

**Source-only contract. Does not execute signing, publication, deployment, or service restarts.**

## Problem Addressed

On `KMJ-elite`, the V3 artifact release ledger holds an unreleased `prepared` candidate at sequence `150` (`b43ff8b4739bce90fdeb9dbd48c9812c8123ac23`, `ACK_PRESENT=NO`), while protected `main` has advanced to `0d0c1de75dc38b59b0c27f88cb605732f0621369` and the live release pointer remains `b5cfb5040788aff16a2ee6d971c296c8959a58b9`.

Because sequence `150` is unreleased and stale, further V3 publication fails closed until sequence `150` is disposed without resetting the ledger, reusing sequence numbers, deleting signed bytes, or mutating the live pointer.

## Contract Invariants

`scripts/production/elite_v3_stale_candidate_reconciliation.py` enforces:

1. **Non-destructive disposition**: transitions `prepared` sequence `N` into an immutable `superseded_unreleased` record in `dispositions[]`, preserving `signatureDigest` and `artifactDigest`.
2. **Strict monotonic sequence**: advances `nextSequence` to `N + 1` (`151`) and rejects sequence reuse (`<= N`), gaps (`> N + 1`), or already-used sequence numbers.
3. **Live pointer preservation**: requires exact readback of the published predecessor `release.revision` and never mutates it.
4. **Fail-closed authorization**: requires non-expired schema-3 policy, `ack_present=False`, exact owner confirmation flag, and distinct owner/reviewer approval digests.
5. **Fenced atomic swap + rollback**: invokes caller-provided `fence_check` before staging, before `os.replace`, and after readback; rolls back to exact original bytes on post-replace fence failure without overwriting concurrent mutations.
6. **Idempotent replay**: re-running with matching metadata after reconciliation returns `ALREADY_RECONCILED` without mutating state or reusing a sequence.

## Remaining Owner/Runtime Gate

After independent review and merge, the root-owned ELITE V3 reconciliation controller must be pinned to the merged SHA and executed with owner confirmation under the held shared signer fence before publishing sequence `151`.
