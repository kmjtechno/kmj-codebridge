# Native Windows signed-updater journal file custody

This read-only source inspects only the fixed Program Files
`KMJ-CodeBridge-SignedUpdate/update-journal.jsonl` derived from the
OS-known Program Files path. The existing protected root ACL must pass,
then the journal is opened without write/delete sharing and its file
identity, canonical name, non-reparse/single-link status, owner and
two-ACE Administrators/SYSTEM FullControl DACL are checked via the
same held handle before and after a single-byte-buffer canonical
CNG SHA-256 and READY/PENDING/ROLLED_BACK state-machine readback.

`protected_file_and_canonical_bytes_only` is a narrow **read-only**
snapshot: it does not prove crash durability, journal lock ownership,
a legitimate owner token, a trusted Elite signing key, staging, service
health, release activation or rollback. A missing journal is never
created, repaired or replaced. No user-supplied path, mutation or
privileged action is exposed.

The Windows CTest constructs synthetic in-memory descriptors for
Administrators/SYSTEM and rejects Everyone, duplicate or missing
principals, denied rights, weaker rights, bad owner and inherit-only
ACEs. CI does not inspect any real signed-updater installation.
