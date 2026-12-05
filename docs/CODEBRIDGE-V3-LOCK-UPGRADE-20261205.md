# V3 gateway lock compatibility repair

## Failure and scope

The first V3 controller rejects a root-owned `/run/lock` directory with mode
`01777` when it captures a gateway cutover fence. Its general parent validator
requires every ancestor to be nonwritable by group and other users. That rule is
appropriate for policy, source and state directories, but the existing gateway
helper deliberately creates its exclusive root-owned lock in `/run/lock`.

The failure happens before the controller records `cutover_started`, before the
helper writes a gateway override, and before a gateway restart. The helper and
controller use separate exception classes, so the outer service can report only
`V3_OPERATION_UNVERIFIED`. An otherwise healthy gateway baseline does not test
this fence-capture boundary. Host directory metadata and the durable transaction
phase are needed before attributing a particular stalled release to this defect.

The repair introduces one fixed-path validator. It preserves strict root-owned
ancestors `/` and `/run` and permits the final `/run/lock` directory only when it
is a real root-owned directory satisfying the old rule or having exactly mode
`01777`. The general parent validator stays unchanged. Capture and recovery use
the same rule, including recovery when no lock remains. Existing private-file,
single-link, no-follow, PID, process identity, inode, digest and healthy-target
checks still apply. A foreign or active lock is never cleared to make progress.

## Exact source identities

| Item                                   | SHA-256                                                            |
| -------------------------------------- | ------------------------------------------------------------------ |
| Installed predecessor controller       | `1298310464df572ed71e05dc69193757a2a9efe8e4a0f364fd0a74f4193559dc` |
| Corrected controller                   | `cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828` |
| Existing installed dependency manifest | `c557cf94a2aa22818a38d13224da58fea977ece234db83a36c5f2ae5287b0e19` |

The one-time enrollment installer includes the corrected controller digest for
future fresh installations. It still refuses to replace an existing enrollment.

## Existing enrollment upgrade

`scripts/production/owner_upgrade_elite_artifact_release_v3.py` is a separate,
fixed-host owner entrypoint for this exact predecessor and successor. It applies
a compiled byte transformation and verifies the complete successor hash before
import or installation. It takes no caller-provided paths, source pins, sequence
limits, reviewer lists, policy changes or release identities.

The helper must itself come from the independently reviewed, CI-passing source
commit and have its complete file hash verified before execution on KMJ-elite.
The default invocation is a dry run. Applying requires both `--apply` and
`--confirm-owner-reviewed-v3-gateway-lock-upgrade`.

Admission verifies the installed dependency map and every dependency, standing
policy, durable transaction, exact installed unit bytes and loaded unit paths,
absence of owner disable markers and cutover/drain fences, and an independently
healthy running gateway. Pending transactions retain their exact policy-byte
binding. `blocked` and `cutover_started` states require separate reconciliation;
the upgrade cannot reset them.

During apply, the helper holds the existing controller flock inode without
creating or removing it. It stops only the V3 timer, checks that the release
service is inactive or failed with no process or queued job, and leaves active
services alone. A private backup and replacement are staged beneath the target
file's parent so the atomic rename stays on the same filesystem. Before and
after replacement it verifies the gateway identity and all policy, state,
dependency and unit snapshots.

Rollback can restore only this transaction's exact replacement inode and bytes.
An independent change is preserved along with the backup. Uncertain guards leave
the timer stopped for owner reconciliation. On normal success or verified
rollback, the timer returns to its observed prior active state; its enabled state
does not change. The helper neither reloads systemd nor restarts the gateway.

An exact-successor retry reports `ALREADY_INSTALLED` and observes the timer state.
It does not infer whether an inactive timer was intentionally stopped or left by
an interrupted upgrade. `APPLIED` is proof of a controller upgrade, not proof of
gateway deployment. The ordinary guarded V3 cycle and independent process,
MCP catalog and OAuth checks provide the later deployment evidence.

## Regression coverage

The lock regression fixture uses real ancestor traversal, permissions, symlinks,
file metadata and process identity. Only the fixture account's ownership role is
mapped to root; neither parent validator is bypassed. Tests cover strict and
sticky directory acceptance, foreign ownership, writable and symlink ancestors,
exact paths, file custody, live-owner rejection and final recovery attestation.

Upgrade tests exercise real files, atomic replacements, competing-process flock,
injected partial writes and fsync failures, independent inode substitutions,
unchanged policy/state, unit admission, policy expiry/revocation, and observational
idempotence. A complete host fixture uses the actual pinned dependency bytes and
actual predecessor-to-successor transformation; only systemd and gateway health
observations are simulated. Production installation and live release claims
require separate host evidence.
