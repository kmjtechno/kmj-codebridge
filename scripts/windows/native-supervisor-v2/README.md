# Native Windows V2 source acceptance

This CMake project builds `kmj-supervisor-v2.exe` (fixed SCM service image)
and `kmj-supervisorctl.exe` (fixed owner-only status/update control).
It also runs unit tests for lifecycle, owner ACLs, service provisioning,
and invalid interactive entry. The separate `process-custody` CMake project
supplies native PID/creation-time/session/token/path correlation tests.

**Source-only: NOT a deployable signed native updater.** The SCM startup
probe now validates the installed fixed-image identity and the pinned Elite
Ed25519 signed native pair against its protected journal. Without an accepted
native pair it correctly fails closed into RECOVERY_REQUIRED. The service is
not yet wired to the real Windows agent activation/rollback transaction.
The proposed first-install nativeBootstrap READY row records exact signed
stage identities, but neither the parser nor a signed-row proposal is owner
authorization: the native module now contains a private CREATE_NEW + protected ACL +
fsync/readback genesis storage primitive, exercised only by disposable tests.
It is NOT exposed to CLI: a future elevated native owner-admission path must
independently verify the signed grant, process/agent admission, stage custody,
and actual installed binaries before invoking this primitive or starting SCM. SCM remains START_PENDING
until a real verified CURRENT or ACTIVATED first result admits RUNNING.
A first DEFERRED (no verified admission) or recovery-required outcome fails
closed to STOP_PENDING/STOPPED with an error, never advertising RUNNING. Passing this lifecycle
gate alone does not attest an installed release or process identity.

CI only builds/tests; it must not register, start, sign, or deploy this
executable. A build or passing CTest does not prove owner-signed release,
protected installation, running identity or Windows production readiness.
The install admission remains owner-elevated and protected by native SCM
security gates. Signing is permitted only by the Elite release authority.
The native owner-control UPDATE command refuses delivery unless the fixed
service is RUNNING, its actual SCM PID matches the independently opened
on-disk native image path, and a second status/PID/path readback still matches.
Path correlation is only a necessary precondition; it never proves a signed
release, immutable executing bytes, enrolled owner or activation.

SHA-256 component-byte verification uses Windows CNG on a held file instance; it checks size, reparse/hardlink flags and before/after volume/file ID. A digest match is `bytes_match_only`, never Ed25519 signature trust or install authority.
