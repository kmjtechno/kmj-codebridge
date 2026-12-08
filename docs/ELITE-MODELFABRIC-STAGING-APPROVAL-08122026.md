# ModelFabric staging approval, 08122026 (review candidate)

**Status:** source PR only. No owner approval, host installation, staging activation, production admission or live release is implied.

## Exact witness (owner-host observed)

- Main Platform candidate: `e1f9287d4c50a17b259a3e9638485a01239d191c`, GitHub `main` and `staging-approved` both match.
- Current staging predecessor: `337914e8a47aa572d982fce2d0df5d8ea2293ef4`.
- Current production: `platform-3a4b96c3ed01`; **unchanged**.
- Owner's V3 prepare: build / backup / coverage / staging / rollback **5/5 PASS**, `PREPARED_NOT_ADMITTED`.
- Existing candidate staging seal, predeploy witness, archive, and build manifest: present; presence is not integrity/QA proof.
- Owner-read installed runner SHA-256: `27f4c1734b15f886f761f60e37b6db9ddc5922737159a1c6089ad081b3b96477`.
- Owner-read installed unit SHA-256: `21e8566433cfbb7c86864844df68295fb1dd420b87ec21aa541a35a1656c9919`.

## Candidate path

`scripts/production/owner_main_platform_staging_approval_e1f9287d.py` is a **new exact-candidate copy** of the previously reviewed owner staging approval writer, with only the candidate, actual live, installed runner checksum and predecessor stage pinned. The historical writer is preserved. No arbitrary caller-provided executable, SHA or unit paths.

The owner first reviews this PR and exact-head CI and the immutable file digest. The root-only script runs in **read-only dry-run** mode by default and verifies root/Elite, expected stage and production identities, candidate owner/seal, exact runner and unit hashes, backup archive digest and exact-SHA witness, and absence of systemd overrides. Any drift fails closed.

**Never auto-assert independent evidence.** The script does not independently prove a physical rollback, disposable PG restore, storage continuity or zero new cost. It sets the four approval flags true only when the original owner explicitly supplies **all** `--apply --attest-backup --attest-rollback --attest-storage --attest-zero-cost` after checking the V3 journal, stage artifact restore/continuity and cost evidence. It backs up any previous protected stage approval before replacement, then leaves stage and production pointers untouched. The owner's `--apply` is an approval action, **not** deployment.

After a genuine owner-approved staging manifest, read Supervisor staging status and run only the existing fixed `supervisor_main_platform_staging_deploy` with the exact newly approved SHA and actual predecessor. Then independently verify actual HTTPS stage SHA, owner authenticated QA, backup/disposable restore and rollback receipts before requesting any protected production approval, admission or activation. Refusal is not grounds for manually changing manifest JSON or skipping required attestation.

Keep zero additional cost, Elite-only release and no CI/security/owner-approval bypass.
