# KMJ V3 signed Supervisor idle-gated rollover — source-only

This is an optional fixed owner-controlled root entrypoint, not a privileged
CodeBridge MCP tool, installed broker or new systemd timer. Merging a PR or
publishing a signed source release DOES NOT enroll or activate this helper.

## Authority and scope

Artifact Release V3 may advance the gateway to a signed sequence while both
Supervisor unit bindings remain at a signed predecessor. The existing
owner_rollover_elite_v3_supervisors.py is the sole authorized config mutator:
it independently checks current signed archive, actual V3 LIVE state, sequence
and predecessor, sockets, lock, unit scope and idle MainPID0 before apply.

The new owner_v3_supervisor_idle_rollover.py is a bounded adapter for a
separately reviewed and independently enrolled root-owned fixed job.

* Linux KMJ-Elite root only. All ancestors and the signed current symlink
  must be root-owned and not writable by group/others.
* Execute only from the same immutable signed release path. The helper is
  loaded by O_NOFOLLOW, root ownership and exact Git blob
  66207a2aa64135a0be24104c9603cfd87089a29c. Changed helper pins need
  separate review; never repin from an untrusted checkout.
* Default is READ-ONLY. Apply requires the literal flags
  --apply --confirm-owner-reviewed-v3-supervisor-idle-rollover.
* Only two fixed units are observed with systemctl show. Apply checks a
  bounded natural-idle window (at most 24 observations spaced five seconds),
  never sends a Supervisor RPC, kills/stops processes, disables sockets,
  edits state or waits for CI. Busy processes fail closed.
* Once both appear idle twice, the original signed helper performs a fresh
  full preflight and guarded config-only apply. The signed helper rechecks
  all process and source identity after any race.
* Config-only apply and no restart are not process RPC or fleet LIVE proof.

## Mandatory separate owner enrollment

Before this may run without manually supplied commands, an owner must
independently review, sign and enroll a root-owned fixed broker/service,
pinning this exact source, owner identity, confirmation, timeout, rollback,
and receipt verification. It must not accept caller-selected paths, shell,
units, executable, signing keys or SHA. The unprivileged CodeBridge agent
cannot gain general root access. There is no such broker in this PR.

A signed runtime merge does not grant permission to start the root process.
The existing V3 release controller remains the only release authority.

## Source checks

A Linux Node test calls an isolated Python unittest with negative cases:
no confirmation, active Supervisor, unsafe systemctl metadata, source
pointer changed, preflight race and failed helper apply. These prove source
guard behavior only. Host enrollment and authenticated Supervisor RPC health
still require independent receipts.

Current state: SOURCE_ONLY; no production execution is claimed.
