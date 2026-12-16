# Bounded metadata delta preview contract

Status: source candidate only. Not an active synchronization service.

`planBoundedMetadataDelta({ previous, current, pageSize, cursor })` compares
two **already authenticated and independently validated** snapshots of the
same tenant, device and project. It never obtains its own permission to read
a device, filesystem, job queue, database or model route.

- Each input contains only a scope and up to 1,024 records, each consisting
  of `key`, positive integer `version` and a 64-character SHA-256 digest.
  Payloads, paths, credentials and extra fields are rejected.
- Source lists may be unordered but cannot contain duplicate keys.
  A lower version or changed digest at the same version fails closed.
- A changed or new record emits `UPSERT_METADATA`, **not source bytes**.
  A missing record emits `MISSING_RECONCILE`, never a delete.
- Page size is 1–32. A cursor binds to the complete plan digest and its
  offset; changed snapshots or page sizes reject a stale cursor rather than
  silently skipping work. No total is silently truncated.
- The output is an **advisory preview**, not an authenticated publication
  receipt, a lease or a trusted acknowledgement. It cannot change any
  entitlement, choose an execution device, replicate files, delete state
  or authorize a job.

## Required before wiring into a distributed worker

1. Bind both snapshot sources to an authenticated tenant/device/project
   grant, explicit consent and a signed authority ceiling.
2. Independently verify digest and version for every transferred payload
   over an approved encrypted channel with allowlisted destinations;
   never infer data identity from a caller-provided digest alone.
3. Keep durable source and destination journals with idempotent
   acknowledgements, late-result handling and crash/rollback replay proof.
   Reconcile `MISSING_RECONCILE` against the source archive rather than
   emitting an automatic deletion.
4. Prove Windows ACL custody, PostgreSQL/local JSON authority and
   independent restore, including temporary failure and stale-cursor tests.
5. Pass exact-head CI, independent security review, protected owner
   enrollment and real host readback. Keep the existing runner and signed
   release authoritative until separately approved.

No background agent, paid inference, heavy Elite fallback, production
migration or release is enabled by this module.
