# Host-wide development admission pilot

This change adds a **default-off broker foundation**, not an installed service
or a production release. It has no new npm dependency or paid provider.

## Trust boundary

A dedicated non-root operator-enrolled process owns a private SQLite ledger.
Only that process receives the fixed agent credential hashes, approved
project/operation profiles, signed entitlement readback, physical-host
enrollment and production-health receipts. The local HTTP protocol must be
bound only to an owner-managed Unix socket with an explicitly approved ACL; TCP
requests are rejected. Do not share the database, credentials, socket or a
production execution principal with untrusted jobs. No request accepts a
command, path, arbitrary weight, process-kill operation or root capability.

An atomic SQLite transaction checks existing durable reservations, host pressure
and the current trusted entitlement before recording a weighted lease. A replay
of an already reserved or finished job cannot authorize a second launch.
Restart preserves reservations. Release requires locally verified quiescence
under a trusted launch fence: an empty job cgroup plus confirmed no future
launch, or a verified never-started receipt. A caller-provided success bit,
leader PID exit, TTL or missing cgroup is not sufficient.

## Required before enrollment

- Review and attest the dedicated broker account, socket ACL, agent principals,
  private state, non-production cgroup delegation, separation from job code,
  and atomic launch/quiescence callback.
- Wire every participating JobRunner to acquire before launch, retain the
  reservation through the entire process tree, and release only after verified
  quiescence. Fail closed on broker loss. Do not silently fall back to
  per-agent admission.
- Install a fresh trusted physical-host coverage and production p95 latency
  receipt. The fixed Linux probe reads PSI, available memory, disk and load;
  absence, staleness or pressure denies admission.
- Start with a four-weight pilot and conservative headroom. Increase only on
  measured production SLOs and isolated job throughput. Establish fairness and
  isolated cache policy by agent/project and lockfile/toolchain digest.
- Verify exact-SHA CI, independent review, signed deployment, live broker
  receipt with two distinct enrolled agents, restart/recovery and rollback.

The unit tests use synthetic receipts. They do not attest live host coverage,
cgroup enforcement, production latency, an installed listener, or a current
signed runtime.
