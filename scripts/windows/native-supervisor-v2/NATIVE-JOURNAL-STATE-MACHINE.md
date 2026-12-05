# Native Windows journal canonical sequence validator

`validate_native_journal_canonical_state` parses the **exact canonical
JSONL v1** shape used by `src/windows-update-journal.js` and rejects
duplicate/extra keys, escapes, whitespace, numeric overflow, invalid scope
or digests, wrong key order and invalid state transitions. Every row uses a
positive safe-integer sequence, lowercase 40-hex revision and strict
64-hex digests. Only `READY → PENDING → READY` and
`READY → PENDING → ROLLED_BACK` transitions are accepted.

The first record must be READY. A pending candidate consumes a strictly
higher sequence and a distinct revision; a finalized READY accepts precisely
the previous pending candidate; ROLLED_BACK preserves the old active release
and the consumed high watermark and is terminal. There is no retrying the
same sequence, cross-device/project switch, silent journal reset, or status
promotion on malformed bytes. The limits are 1 MiB and 4096 records.

This is a **pure read-only parser**. Parsing a user-controlled byte string
does not prove that it came from a trusted, open, non-reparse, fixed-path,
protected-ACL journal, or that its bytes were flushed durably; a separate
owner-local native adapter still must verify identity, CNG digest, root
ACL, exclusive lock and filesystem durability under the same held handle.
`activation_authorized=false` and `durable=false` on every result.
No service mutation, signer, installer authority or P520 activation.

### Held-handle composition

The `read_native_journal_canonical_snapshot` API performs the CNG hash,
UTF-8/JSONL framing and canonical state-machine validation against **one
identical byte array read from one held journal file handle**. The normal
`read_native_journal_snapshot` API remains framing/hash-only for legacy
callers. The new API returns `canonical_state_transitions_only`, sets
`schema_verified=true` only on full success and clears both outputs on
failure. This avoids a time-of-check/time-of-use mismatch between a hash
and a separately obtained JSON record.

Neither path independently proves protected ACL, non-write-sharing handle
provenance, lock custody or durable append; both still always return
`durable=false` and `activation_authorized=false`.

## Pure recovery finalization proposal

A canonical pending ledger now exposes its exact prior active revision. A pure planner proposes exactly one canonical READY or ROLLED_BACK row only when supplied observed device, project, sequence and revision match the appropriate pending identity. It re-parses the complete hypothetical ledger, preserves the reserved high-water sequence, rejects stale/terminal/malformed/scope-mismatched records and clears the output on failure. These are identity inputs, not authenticated process or health evidence. No append, flush, filesystem mutation, lock acquisition, signature verification, SCM start, or rollback is authorized by this planner. A separate trusted transaction must bind verified evidence and durably commit the proposal under a held lock.
