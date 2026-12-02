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
