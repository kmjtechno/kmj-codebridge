# Native Windows updater journal snapshot (read-only)

This source adds `read_native_journal_snapshot(HANDLE)` for a **trusted
owner-local already-opened** synchronous journal handle. It bounds the
journal at 1 MiB and 4096 nonempty UTF-8 JSONL-shaped lines, rejects
invalid UTF-8, CR, missing final LF, aliases/reparse/hardlink objects and
changed file ID, file size or last-write timestamp during the read.
It uses Windows CNG SHA-256 over the actual held file bytes.

The only positive result is **`framing_and_hash_only`**. It does NOT
parse or authenticate JSON state transitions, prove the handle's opening
share flags or ACL, attest power-loss durability, grant Elite release
signing or construct any native installation/update authority. It never
opens caller-selected paths, writes, truncates, deletes, replaces or
flushes the journal. It must be composed with fixed root ACL, per-file
security, exclusive lock, sequence and signed release checks in a later
reviewed native transaction adapter.

CTest uses only disposable temporary files, including a fixed SHA-256
known-answer vector and malformed/boundary negative cases. No P520
service or release is modified.
