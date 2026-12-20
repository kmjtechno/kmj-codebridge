# Native Windows transaction-lock directory custody (read-only)

The native updater can now inspect the **existing fixed**
`Program Files/KMJ-CodeBridge-SignedUpdate/update-transaction.lock`
directory without creating, deleting, repairing, aging out or claiming
it. It checks the existing updater root's exact protected owner/DACL
before and after, opens the lock directory handle with read-only rights
and no write/delete sharing, verifies normalized handle path,
non-reparse directory identity, file index and write time, and twice
verifies its Admin/SYSTEM-only DACL and owner on that held handle.

The allowed two-ACE DACL may be inherited from the protected root.
Both inherited and directly configured ACLs must reject broad
principals, weaker rights, bad owners and denial ACEs. CI tests use
in-memory descriptor and handle-metadata fixtures only.

**Critical limitation:** an existing lock directory may be abandoned
or belong to another process. `existing_protected_directory_only`
never means lock ownership, signed installation authority, durable
flush, safe stale-lock removal, approved rollback, active update or
P520 activation. Durable, exclusive lock acquisition and crash
reconciliation are separate P0 requirements. No local state is changed.
