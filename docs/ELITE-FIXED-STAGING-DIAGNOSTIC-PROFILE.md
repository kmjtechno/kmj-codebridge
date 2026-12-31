# Fixed ELITE staging diagnostic profile (source-only proposal)

Scope: KMJ-Elite, Main Platform, exact staging predecessor 190b39900034a92b2a0137bba5a7d1fb455bc463, candidate/live 412ac8d998c94789cf27a719e7b7cbdffbfb92cc. The existing private backup is already verified (SHA-256 bfc24040a2ab2b36c658d6fa5a2afced282a679aae55ea58c5d8a265f9f42022). No new backup, DB migration, provider charge, release-pointer mutation or signed receipt is authorized by this source proposal.

## Engineering finding

The existing pinned rehearsal uses one clean environment for both releases. Laravel package/service/config/route/event caches and compiled views share one directory, so cross-release provider cache contamination is a plausible cause of the candidate MISSING_CLASS error. It is not yet proven. On the previous diagnostic, predecessor ledger moved 77→83, then candidate remained 83. Five candidate migrations remain after the predecessor pass; all eleven need verification against the original 77-row backup independently.

The additive wrapper isolates only release-specific runtime paths while preserving original database configuration and application key. It retains the reviewed runner unchanged and suppresses raw private logs. Its class-name diagnostic must never be treated as authenticated QA or signed receipt evidence.

## Enrollment contract (not installed)

- Root-owned, fixed target and no caller-selected executable, path, arguments, SQL, SHA, or service name; install only a reviewed signed CodeBridge build.
- The owner-approved root profile must pin the wrapper, existing launcher and original runner, current stage/live pointers, both code seals, and exact backup identity. Fail closed on drift.
- Use only the existing disposable PG18 sandbox, private network and unprivileged DynamicUser. No actual stage or production migration.
- Require stage-scoped writer quiescence and existing restart guards; do not modify guards, data, approvals or release pointers.
- Expose a dedicated project-scoped operation through Elite's root Supervisor, not a generic root command profile. Separate status from start acknowledgement and exact invocation results. Default disabled; explicit owner confirmation and independent signed release admission required. Never reuse the recovery-receipt refresh operation.
- The source registers a distinct fixed Supervisor status/start operation; the start is privileged and requires `RUN_FIXED_STAGE_DIAGNOSTIC`, exact installed pins, the Main Platform device grant and the root Elite host. It remains unavailable until the independently reviewed signed runtime and owner-installed closure are both verified.
- Do not install/enable a unit from this unreviewed branch. The fixed coordinator runs the limited diagnostic first; only a successful result permits a second, independent fresh clone of the existing backup. The second `elite_stage_exact_11_rehearsal.py` runner must prove 77→88→77→88. Both clones use the unchanged pinned launcher. The coordinator and Supervisor refuse missing/conflicting exact proof; an enrolled unit or a start ACK is not a migration PASS.

## Next acceptance

1. CodeBridge exact-head CI and independent review.
2. Review the fixed root unit, immutable root closure and authorized Supervisor status/start contract; deploy via existing signed release route, then owner-controlled enrollment once. The exact eleven runner is bound to a separately restored clone through the pinned fixed bootstrap; review both source paths and pins.
3. Run scoped diagnostic against the existing backup inside the isolated PG18 sandbox; record bounded missing-class identity or successful five-migration replay. A failure stops before the second clone.
4. Verify the independent exact-eleven clone against the original 77 ledger, exact rollback/reapply, public catalog fingerprints and anonymous HTTP checks; only then consider separate staging approval. Owner-authenticated QA and protected receipts remain distinct.
