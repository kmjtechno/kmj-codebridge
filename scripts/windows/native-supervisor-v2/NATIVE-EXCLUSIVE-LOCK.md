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

## Protected journal binding

The owned native directory lock now exposes an internal append method requiring the in-process TrustedNativeInstallAuthority reference. It revalidates the held fixed root and lock, opens only the existing fixed journal with exclusive read/write and write-through, checks handle path, local volume, link count and Admin/SYSTEM ACL, then invokes the canonical append/flush/readback primitive. Uncertain writes or failed post-write custody/close retain the blocking lock. This method never creates the journal or reclaims stale locks. The current authority is intentionally not constructible by ordinary callers and no minting implementation is present; a future exact signed transaction must bind its candidate identity, journal and authenticated live health before invoking it. The SCM entrypoint remains fail-closed until that complete adapter is wired. No live activation is claimed.

## Transaction lifetime and capacity

The native held-lock adapter now permits only one READY-to-PENDING reservation and its exact PENDING-to-terminal transition per acquired lock. Explicit release before the terminal commit is refused and leaves the fence. Destruction after a successful reservation, including abandonment after terminal write, retains the directory; only an explicit successful completion can release it. The future transaction coordinator must call that completion only after independently authenticated process health and job admission resume. The raw append also verifies capacity for BOTH possible terminal records before a PENDING write. Disposable tests cover pending release, abandoned terminal, explicit completion and a near-byte-cap rollback overflow. These storage/lifetime guarantees do not mint signed authority or prove live activation.
