# Local-first distributed development engine

Status: combined source candidate. No live migration or new authorization.

## Policy

- Execute only on the authenticated tenant/device/project's approved local
  agent. No automatic redistribution to other customers' machines.
- Keep source trees, build artifacts, dependency caches and search indices
  local unless an independently authorized transfer is required.
- AI inference remains native ModelFabric, verified free cloud only.
  The local resource policy does not enable local or paid model inference.
- Existing signed entitlements are ceilings. More worktrees are not more
  licensed job slots.

## Device resource admission

The protected device-owner configuration may explicitly select
`localResourceMode`: `eco`, `balanced`, or `dedicated`. Omitted keeps
the previous runner behavior. The new policy only narrows the existing
resource and license ceiling. It waits for adequate local memory, free
disk and CPU headroom before starting new jobs. On Windows, an unavailable
CPU sample waits for a valid measurement. It does not kill running jobs
or grant a new command. These are admission budgets, not per-process
CPU or RAM quotas; future native OS-level enforcement is a separate
acceptance gate.

| Mode      | CPU slot fraction | Busy threshold | Memory reserve | Per-new-job estimate |
| --------- | ----------------- | -------------- | -------------- | -------------------- |
| eco       | 25%               | 65%            | 30%, min 1 GiB | 1 GiB                |
| balanced  | 50%               | 80%            | 25%, min 1 GiB | 1 GiB                |
| dedicated | 80%               | 90%            | 15%, min 2 GiB | 1 GiB                |

On Linux the CPU-pressure threshold uses load per logical CPU, not
percentage utilization. These initial heuristics require real foreground
responsiveness and heavy-build benchmarks before broad enrollment.

## Central PostgreSQL candidate

The isolated SQL contract in
`database/codebridge-control/001_coordination.sql` defines
explicit execution scopes and a durable metadata-only job queue. It uses
exact source SHA, request fingerprint and request-key uniqueness,
`FOR UPDATE SKIP LOCKED` claiming and exact lease/epoch checks.
An expired job enters reconciliation, never automatic replay. The SQL
functions are invoker-security and do not grant public or agent DB access.
They are **not** a complete authentication, entitlement, tenant-isolation
or distributed-execution layer: the trusted central service must bind each
call to authenticated scope and prove atomic capacity admission, receipt
authentication and reconciliation before deployment. The internal parameterized
`postgres-coordination-store.js` adapter is supplied, but it is not wired
into the live gateway. It requires a trusted authorization callback, bound
authenticated scope and an approved locked PostgreSQL driver connection.
Database calls never automatically retry an unknown transaction outcome.

The test script `scripts/test-postgres-coordination.sh` starts a fresh
non-root PostgreSQL fixture with a private Unix socket and no TCP listener.
The Linux CI gate runs the schema, single-session fixtures, competing
connections, restart and independent archive-restore comparisons. Existing
ELITE and Main Platform databases are never contacted by this test.
These new gates require actual successful CI evidence before release.

Qualify the installed PostgreSQL version first; benchmark and test newer
stable major versions in a disposable cluster before choosing an upgrade.
No main platform upgrade or shared production migration is implied.

## Local SQLite journal shadow migration

The offline `local-journal-shadow.js` module imports validated,
bounded job JSON bytes into a fresh private SQLite database in a
single transaction. It records the exact original bytes, SHA-256
digests, scope and request-key uniqueness, then verifies the manifest
and SQLite integrity before committing. The tests reopen the database
and reject altered records, duplicate keys and repeated imports.

The caller must provide a drained, validated journal snapshot and a
protected database connection. This is a shadow copy, not live job
storage: original JSON and archive records remain authoritative.
Windows ACL qualification, complete journal/archive inventory,
restart reconciliation and independent restore remain required.

PostgreSQL claim now serializes each exact scope's capacity admission
against a trusted configured maximum, default one. Quarantined jobs
continue occupying a slot until independently reconciled. The optional disposable-only migration `002_aggregate_capacity.sql`
adds default-disabled tenant and device admission rows and a fixed
tenant -> device -> project lock order. Claims respect all three ceilings
across projects and devices, counting leased and reconciliation-required
jobs even when a scope is subsequently disabled. Missing enrollment
blocks claims, and disabled parents block renewal. Existing exact terminal
receipt acknowledgement remains available for already-executed work;
it cannot admit a new lease. Existing project rows do not automatically
receive tenant/device grants. The original enqueue operation still stores
scoped metadata, not execution authority.

The isolated test script now runs the original contract, aggregate
negative tests, concurrent claims across projects and across devices,
then compares jobs, scopes and both parent capacity tables after restart
and independent archive restore. No host database is contacted.

These database ceilings are not signed entitlements or runtime resource
measurements. A trusted authenticated gateway must independently verify
signed tenant/device/project policy, bind current authorization and
receipt identity, and serialize privileged enrollment changes in the
same lock order. No production migration, driver connection, worker
routing or protected capacity change is included. A disabled or
under-enrolled database remains unavailable for claims; do not apply
the migration to an active store without a separate reviewed migration
and reconciliation plan.

### Archive-inclusive drained shadow qualification

The candidate `drained-journal-archive-shadow.js` checks an independently
job-drained, owner-private Linux copy of the complete `jobs` directory,
including the existing authenticated `job-archive`. It preserves exact
journal and archive bytes in one SQLite transaction, verifies request-key
uniqueness across both stores, accounts for a matching crash overlap, and
rejects unfinished jobs, conflicts, links, unsafe file permissions, tamper
and unreconciled temporary entries. The archive HMAC key remains in the
protected source/backup; it is not imported or returned. The conservative
qualification limits are 1000 journal records, 10000 archive entries and
64 MiB of combined bytes. Exceeding them blocks qualification rather than
silently dropping history.

From an independently reviewed checkout, the local Linux command is:

```sh
node scripts/drained-journal-archive-shadow.mjs --snapshot /private/backup/jobs --output /private/review/shadow.sqlite --confirm-private-drained-copy
```

The output directory must be private, outside the copied jobs directory;
the database must not exist. The script imports, closes, independently
reopens read-only, and verifies the exact source manifest again. It emits
counts and hashes only. The owner must independently prove the source
was drained; a stable observation cannot prove writers were stopped.
Never use the live directory or a production database. The shadow is
not authoritative storage, and a failed or interrupted output is not
eligible for use. Actual archive-key-preserving backup/restore, Windows
ACL qualification and production migration remain separate gates.

## Consolidated source review and activation boundary

The final main-target release PR must include the entire native-device
worker, archive shadow, V3-aware owner upgrade and aggregate-capacity
diff. Earlier stacked PRs retain provenance; never merge their overlapping
changes separately after the consolidated candidate is accepted.

Validate the final head against the exact current main base and run all
applicable full-diff CI workflows, including the release security and
command-profile safety gates. A successful stacked comparison or a
review of a smaller diff is not a substitute for independent review of
the final main-target candidate. If either head or base changes, reassess
the current diff and required checks before merging.

Source acceptance does not authorize root dispatcher replacement,
production SQL migration, native model dispatch, license changes, or
activation. Each operation retains its own protected owner approval,
exact input custody, independent readback and rollback requirements.
Keep the current signed release authoritative until the new one is
independently qualified and activated by the existing V3 controller.

## Remaining release gates

1. Prove concurrent claim/admission, heartbeat, late-result reconciliation,
   tenant separation, durable restore, rolling restart and migration.
2. Implement the authenticated central adapter behind a default-off
   feature gate, with a lossless migration ledger and readback.
3. Preserve existing JSON journals and SQLite search. Qualify transactional
   local job storage, crash recovery and import/export before cutover.
4. Enroll the reviewed development presets and extra ELITE lanes through
   the existing protected owner configuration. Prove actual exact-head jobs.
5. Complete the native ModelFabric worker and quality gate acceptance,
   signed concurrency enrollment, Windows signed runtime and fleet recovery.
6. Independently verify the combined candidate, sign exactly one eligible
   release and verify runtime, rollback and resource benchmarks on the
   authorized devices.

Source, CI, queued tasks and runtime markers do not establish live
deployment, full autonomy or zero-cost AI execution.
