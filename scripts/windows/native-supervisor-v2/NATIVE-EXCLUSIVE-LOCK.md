# Native exclusive updater directory lock

The native transaction adapter can now acquire the fixed existing updater root's
update-transaction.lock directory atomically with CreateDirectoryW.
An existing directory, regular file or ambiguous failure blocks acquisition.
The verified parent handle stays open without write/delete sharing throughout
the lock lifetime. The lock handle is exclusive and checked for exact path,
non-reparse directory identity and Admin/SYSTEM-only custody.

Release marks only the acquired directory handle for deletion and closes it.
No recursive deletion, path-based production removal, stale age timeout,
takeover, retries, remote entrypoint or lock reclamation is implemented.
A process crash leaves the directory blocking the next updater for explicit
journal-based recovery. This implements mutual exclusion, not power-loss
durability of the journal or safe stale-lock reconciliation.

The Windows CTest creates a fresh protected NTFS disposable folder and checks
contention, pinned directories, explicit release, RAII release, legacy/stale
directories, regular files, weak ACL rejection and a real child process exiting
without destructors. The disposable-path access shim is absent from production
compilation. The test requires the administrator token supplied by Windows CI.

This library is not yet bound to native activation. It cannot mint signed
installation authority, write the journal, start/stop a service or attest P520.
Remaining P0 work includes durable journal append/recovery, owner-pinned signed
authority, rollback integration and physical P520 activation acceptance.
