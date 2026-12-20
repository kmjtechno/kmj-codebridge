# KMJ Elite signed V3 Supervisor alignment — 13122026

Owner-reviewed exact revision: 4c7d013c8f2e7ba89f96012270162e0f08890740.
The root and development Supervisor units can still point to a previous
signed runtime even when the gateway and signed stable current point to 4c7.

The fixed source installer is a separate, owner-confirmed operation.
It uses the existing Ed25519 signature and complete signed archive verifier
before accepting the 4c7 runtime. Root-owned path, git blob and V3 phase
checks are mandatory. Default CLI is read-only. The apply and rollback
modes require different exact owner confirmations; no caller-selected SHA,
service, executable, path, socket, branch, source or mode override.

Apply creates one later drop-in per existing Supervisor service, changing
only WorkingDirectory and ExecStart to the signed immutable runtime.
Historic configs remain. All User/Group, sandbox, capabilities, environment
and socket ACL settings are compared for parity after daemon-reload.
Any unexpected mutation triggers byte-identity-guarded rollback; evidence
is preserved when rollback cannot be independently verified.
No service, socket, agent, gateway or updater is restarted by this script.

The dev Supervisor remains non-root kmjdev after unit alignment. Its new
one-click handler MUST NOT be treated as root-capable. An independently
reviewed and enrolled privileged exact executor is still required. Neither
unit alignment nor signed source nor MCP request ACK proves actual LIVE.

Default: python3 -I -B scripts/production/owner_align_elite_v3_supervisors_4c7d.py
Apply: add --apply --confirm-owner-reviewed-v3-supervisor-alignment
Rollback: add --rollback --confirm-owner-reviewed-v3-supervisor-rollback

## Signed updater pointer drift / 13-12-2026

The initial 4c7d preflight failed with V3_SIGNED_CURRENT_POINTER_MISMATCH after the signed updater independently activated 0.3.2-a2e1831aecfc at 15:03:56 IST. Never roll the signed updater pointer backwards to satisfy an old installer. Instead this reviewed operation selects only the root-owned current symlink and independently verifies the original Ed25519 signed manifest and full archive using the pinned installed helper blob. It also requires the V3 live state and gateway service to match the exact same revision. If the signed updater advances ahead of the V3 gateway, it stops with V3_CONTROLLER_NOT_ON_CURRENT_SIGNED_RELEASE and never mutates units. An in-transaction pointer/revision change also fails closed with known-byte rollback. Historic filename 4c7d is provenance, not a caller-selected revision.
