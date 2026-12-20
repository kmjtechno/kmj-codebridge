# Native signed-pair component custody (source-only)

The exact authorized native-pair manifest contains three SHA-256 digests:
runtime archive, native Supervisor EXE and fixed Owner control EXE. The
read-only `observe_native_pair_open_handles` function checks the **actual
held handles** against all three digest/size pairs, rejects missing, aliased,
hardlinked or reparse files, and compares volume/file identity and last-write
metadata before and after the complete three-component inspection.

`bytes_match_only` is deliberately not a signed-pair receipt or an
authorization to install, start, stop or update a Windows service. A trusted
owner-local caller must separately establish protected parent/file ACLs,
non-write-sharing file handles, exact immutable installed paths, verified
owner-pinned detached Ed25519 signature, protected monotonic durable journal,
owner TokenUser, drain/recovery and rollback. No API here constructs a
`TrustedNativeInstallAuthority` or mutates P520 state.

CI executes negative tests against disposable files only; the user's real
Windows, Elite and Studio processes are untouched. Zero external packages.
