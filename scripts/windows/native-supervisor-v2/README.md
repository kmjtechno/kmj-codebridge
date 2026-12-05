# Native Windows V2 source acceptance

This CMake project builds `kmj-supervisor-v2.exe` (fixed SCM service image)
and `kmj-supervisorctl.exe` (fixed owner-only status/update control).
It also runs unit tests for lifecycle, owner ACLs, service provisioning,
and invalid interactive entry. The separate `process-custody` CMake project
supplies native PID/creation-time/session/token/path correlation tests.

**Dormant installation implemented; live agent cutover is not yet verified.** The SCM startup
probe now validates the installed fixed-image identity and the pinned Elite
Ed25519 signed native pair against its protected journal. Without an accepted
native pair it correctly fails closed into RECOVERY_REQUIRED. The service is
not yet wired to the real Windows agent activation/rollback transaction.
The first-install nativeBootstrap READY row binds exact signed stage identities.
The native owner-control `provision-first-with-grant` command independently
verifies the signed grant and elevated owner token, then creates the protected
journal and dormant SCM service. The owner-local Node entrypoint
`scripts/windows/provision-native-first-install.mjs` composes signed offline
staging and dormant provisioning. It requires independently trusted Node/npm,
protected workspace, offline cache and the exact Elite-signed owner bundle.
It never starts SCM or replaces the running agent. SCM remains START_PENDING
until a real verified CURRENT or ACTIVATED first result admits RUNNING.
A first DEFERRED (no verified admission) or recovery-required outcome fails
closed to STOP_PENDING/STOPPED with an error, never advertising RUNNING. Passing this lifecycle
gate alone does not attest an installed release or process identity.

The next owner-local **retained-runtime finalization** step is
`scripts/windows/finalize-native-dormant-runtime.mjs` with its single
`--owner-approves-retained-runtime-finalization` argument. It verifies the
exact initial READY journal, retained Elite-signed pair, runtime imports,
offline dependency contents and protected candidate before creating the
immutable release marker (or readback-verifying an existing marker).
It never reinstalls the binaries, modifies the journal, changes the service
DACL, starts SCM, or claims agent health. It cannot be run as an online
gateway command and must be invoked only from an independently reviewed
owner-local Node 24 release. A malformed/stale genesis or ambiguous lock
fails closed. Its success is NOT production activation.

**Existing P520 sequence 61 limitation:** the registered service is
demand-start and its intentionally restricted DACL grants neither the
administrator nor enrolled owner `SERVICE_START`. Starting the SCM service
from a normal elevated PowerShell prompt is therefore expected to fail.
Never reset the journal, remove the recovery fence, overwrite the installed
binaries, or use an unreviewed SYSTEM task/DACL change to work around this.
The approved activation design still requires an owner-authorized native
SCM launch path plus authenticated agent process health and rollback.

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
