# KMJ-elite Diagnostics, Continuity & Cross-Product Dev Debugging

This guide summarizes the guarded modules merged on `29122026 IST` to minimize manual SSH commands on `KMJ-elite` while preserving fail-closed security invariants.

## Merged Modules (`main` tip `a99a81e99015629c9b246d90d16d9f5f642eecbd`)

- **PR #1794 (`d26816f15894`)** — `scripts/production/elite_server_diagnose.py` (+ `tests/test_elite_server_diagnose.py`): read-only host diagnostic snapshot covering failed systemd units, core KMJ/infrastructure service states, and Main Platform continuity preflight.
- **PR #1793 (`bfb76461c5a6`)** — `src/elite-server-diagnostics.js` (+ `tests/elite-server-diagnostics.test.js`): bounded, secret-free diagnostic parser and response allowlist for Supervisor integration.
- **PR #1795 (`0d9564809045`)** — `scripts/production/main_platform_wire_continuity.py` (+ `tests/test_main_platform_wire_continuity.py`): automates Main Platform candidate storage symlink wiring, private env copy (`0600`), and `www-data` public POSIX ACL setup without modifying SHA-pinned `scripts/production/elite_fast_release_v2.py`.
- **PR #1796 (`a99a81e99015`)** — `src/product-dev-debug.js` (+ `tests/product-dev-debug.test.js`): guarded development debugging profiles and log redactor across all 8 enrolled KMJ products (`kmj-codebridge`, `kmj-main-platform`, `kmj-cloudos`, `kmj-kristi`, `kmj-mail-engine`, `kmj-omnidesk`, `kmj-calibration-studio`, `kmj-cinecore`).

## Security Invariants

- Read-only allowlisted operations only; zero arbitrary root shell.
- `RestrictSUIDSGID=true` remains enabled on privileged services.
- Private environment files remain `0600` and blocked from `www-data` and diagnostic outputs.
- Cross-product dev debugging requires isolated worktrees and runs all logs through secret redaction.
- Exact-SHA CI and independent `nskmedia` review are required before merging to protected `main`.

## Wave 2 Integration Targets

- Wire `elite-server-diagnostics` and `product-dev-debug` into `src/supervisor.js` (near line `2364`, following the `main_platform_mail_health` pattern) and `src/tools.js` (schema near line `2388`, strict allowlist handler near line `4627`).
- Stabilize the wall-clock timing assertion in `tests/autopilot-continuation.test.js:26`.
- Promote merged `main` via native V3 release on `KMJ-elite` and verify live read-only diagnostics.
