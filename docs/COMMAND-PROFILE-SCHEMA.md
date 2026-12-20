# Command-profile schema and compatibility matrix

Document version: **1.5** (2026-11-19). Milestone: **M0 inventory/contracts** of
`docs/UNIVERSAL-LOCAL-DEVELOPMENT-ENGINE.md`.

This documents the contract that the code enforces **today**. It adds no new
capability. The source of truth is the code; `tests/command-profile-contract.test.js`
fails if the preset list below drifts from `src/command-presets.js`.

Status labels: **Enforced** = checked by code in this repository. **Pending** =
not proven on a real device; see "What is not claimed".

## 1. Deny-by-default rules (Enforced)

1. A command runs only if an administrator put it in the project's `commands`
   config (directly or through `commandPresets`). Nothing is allowed by default.
2. `run_project_command` takes a profile id and a **variant name** only. The caller
   cannot supply an executable, arguments, environment, working directory or shell
   text. Unknown profile or variant -> `COMMAND_NOT_ALLOWED`.
3. Argv and timeout are fixed by config. The job gets that argv, never a shell string.
4. A non-`inspect` category on a project that is not writable -> `READ_ONLY_PROJECT`.
5. Explicit `commands` entries override a preset with the same id (`expandCommandPresets`).
   An unknown preset id fails config load (`UNKNOWN_COMMAND_PRESET`).
6. Profiles in `commandRequiresIsolatedLane` (`main_platform_ui_ci`,
   `calibration_v4_qa`, `calibration_studio_qt_qa`) run only in a SHA-pinned isolated
   worktree lane, never in the main checkout. Pinned lanes require `laneId` and
   `expectedHead`; head mismatch or dirty lane is refused and re-verified in the
   `beforeStart` hook.
7. An explicitly owner-configured profile with `requireIsolatedLane: true` also requires the exact lane and head, with the same pre-start check. This is not an OS sandbox.
8. A profile with a pinned `powershellScript {path, sha256}` is re-hashed before
   start; a changed file -> `POWERSHELL_SCRIPT_CHANGED_BEFORE_START`.

**Legacy Studio shared-root profiles:** Configure/build/test/run/hardware/Git-read and desktop commands embed fixed checkout or output paths. Explicit lane or expected-head arguments fail with `STUDIO_SHARED_PROFILE_LANE_DENIED`; changing only the working directory is not isolation. Use the separately owner-admitted `calibration_studio_qt_qa` profile for exact-head offline QA. This guard does not install a profile or certify arbitrary commands.

## 2. Profile schema (config `commands.<id>`)

| Field                       | Type / limit                                   |
| --------------------------- | ---------------------------------------------- |
| `category`                  | `inspect` \| `build` \| `write` \| `network`   |
| `description`               | string, <= 160 chars                           |
| `command`                   | string, <= 260 chars, no control characters    |
| `requireIsolatedLane`       | optional boolean, default absent               |
| `variants.<name>.args`      | array, <= 32 items, each <= 512 chars          |
| `variants.<name>.timeoutMs` | integer 10..300000 (default 30000)             |
| `powershellScript`          | optional `{ path, sha256 }`, pinned            |
| `variants.<name>.artifacts` | optional `{ include: [1..64 relative names] }` |

Risk mapping: `inspect`->READ, `build`->TEST, `write`->EDIT, `network`->SERVICE;
anything else -> PRIVILEGED. `approvalRequired` applies only to DEPLOY, PRIVILEGED
and DESTRUCTIVE risk.

`COMMAND_PROFILE_SCHEMA_VERSION` (exported from `src/command-presets.js`) carries the
version of this document and a test fails if the two differ. It is informational:
the config file still has no `schemaVersion` field and nothing is allowed or denied
because of it.

`variants.<name>.artifacts` (schema 1.4, opt-in, no preset declares it): after a job of
that variant ends `succeeded`, `JobRunner` hashes the listed files under the job's `cwd`
and stores the SHA-256 receipt summary on the job (`artifactReceipt`, visible through
`get_job_status`). Failure to hash sets `artifactReceiptError` only; it never changes the
job state or exit code. Details and limits: [ARTIFACT-RECEIPTS.md](ARTIFACT-RECEIPTS.md).

## 3. Reason codes (Enforced)

`COMMAND_NOT_ALLOWED`, `READ_ONLY_PROJECT`, `WORKTREE_LANE_REQUIRED`,
`WORKTREE_EXPECTED_HEAD_REQUIRED`, `WORKTREE_NOT_FOUND`, `WORKTREE_HEAD_MISMATCH`,
`WORKTREE_HAS_UNSAVED_WORK`, `POWERSHELL_SCRIPT_CHANGED_BEFORE_START`,
`WORKTREE_PHP_VENDOR_NOT_INSTALLED`.

## 4. Preset compatibility matrix

Timeouts are per variant, in ms. "Lane" = must run in a pinned isolated lane.

| Preset                          | Profile id                 | Category | Executable                   | Variants (timeout)                                                      | Lane    |
| ------------------------------- | -------------------------- | -------- | ---------------------------- | ----------------------------------------------------------------------- | ------- |
| `node-standard`                 | `node_deps`                | network  | `npm`                        | `locked` = `ci` (300000)                                                | no      |
| `node-standard`                 | `node_verify`              | build    | `npm`                        | `test`, `build`, `check`, `lint`, `typecheck` (300000)                  | no      |
| `node-standard`                 | `node_format`              | write    | `npm`                        | `write` = `run format` (300000)                                         | no      |
| `node-standard`                 | `node_dev`                 | build    | `npm`                        | `start` = `run dev` (300000)                                            | no      |
| `main-platform-ui-ci`           | `main_platform_ui_ci`      | build    | `npm`                        | `check`, `types`, `build` under `--prefix apps/platform` (300000)       | **yes** |
| `python-standard`               | `python_deps`              | network  | `python3`                    | `requirements` (300000)                                                 | no      |
| `python-standard`               | `python_verify`            | build    | `python3`                    | `test` (pytest), `compile` (300000)                                     | no      |
| `cargo-standard`                | `cargo_verify`             | build    | `cargo`                      | `check`, `build`, `test`, `clippy`, `format_check` (300000, `--locked`) | no      |
| `cargo-standard`                | `cargo_format`             | write    | `cargo`                      | `write` = `fmt` (300000)                                                | no      |
| `cmake-standard`                | `cmake_configure`          | build    | `cmake`                      | `default` -S . -B `.kmj-codebridge-build` (300000)                      | no      |
| `cmake-standard`                | `cmake_build`              | build    | `cmake`                      | `debug`, `release`, `--parallel 2` (300000)                             | no      |
| `cmake-standard`                | `cmake_test`               | build    | `ctest`                      | `debug`, `release`, `--parallel 2` (300000)                             | no      |
| `windows-visual-qa`             | `windows_visual_qa`        | build    | `node`                       | `capture`, `compare`, `accessibility` (120000)                          | no      |
| `windows-python-trial-qa`       | `windows_python_trial_qa`  | build    | `node`                       | `doctor` (30000), `tests` (300000), `smoke` (120000)                    | no      |
| `calibration-v4-software-qa`    | `calibration_v4_qa`        | build    | `python` (win32) / `python3` | `full` = `tools/verify.py` (300000)                                     | **yes** |
| `calibration-studio-qt-offline` | `calibration_studio_qt_qa` | build    | `python` (win32) / `python3` | `full` = `tools/codebridge_locked_release_qa.py` (300000)               | **yes** |
| `go-standard`                   | `go_verify`                | build    | `go`                         | `test`, `vet`, `build` (300000)                                         | no      |
| `go-standard`                   | `go_format`                | write    | `gofmt`                      | `write` = `-w .` (300000)                                               | no      |

The `codebridge-isolated-dev` owner opt-in preset provides
`codebridge_dev_deps` (`locked`: npm ci with lifecycle scripts, audit and
funding requests disabled) and `codebridge_dev_verify` (`check`, `test`,
`fast_check`, `fast_test`). Both require an explicit clean isolated lane
and exact commit SHA. The dispatcher accepts these profiles only on device
`kmj-codebridge-elite` for project `kmj-codebridge`. The protected agent
configuration must explicitly enroll the preset; source merge alone does
not grant commands or restart the service. Existing fixed profile and
execute permissions still apply. No signing, deployment, package publishing,
arbitrary shell, caller-supplied arguments, or new privileged operation is
included. Isolated worktrees are not an OS sandbox or additional licensed
workers.

The existing `worktree_lane_refresh_pinned_main` operation also supports
the same ELITE CodeBridge device/project, using its fixed public GitHub main
origin. It requires a separately witnessed commit SHA and explicit network
fetch approval. It updates only verified fast-forward Git metadata, preserving
the working tree, other lanes, and uncommitted source. The existing Main
Platform grant is unchanged. A spare lane and actual runtime readback remain
necessary before claiming local QA.

Additional opt-in native IDE presets: `dotnet-standard` provides
`dotnet_restore` (locked restore) and `dotnet_verify` (build/test without
restore). `java-maven-standard` provides `maven_verify` (offline compile,
test, verify). Both require explicit exact-head lanes; tools/dependencies and
Windows executable compatibility must be verified on the target device.
These are not unrestricted shell access, admin elevation or OS isolation.

Fixed built-in commands (not config-driven, fixed variants): `browser_public_qa`
(`start`), `main_platform_ui_deps` (`ci`), `main_platform_php_deps`
(`ci`, `routes`, `test`), `main_platform_offsite_status` and
`cloudos_host_storage_audit` (`overview`, inspect), `cloudos_n2_guest_readiness`
(`check`, inspect, **google-vps only**), `cloudos_release_qa` (`full`),
`cloudos_origin_https_audit` (`check`, inspect, **kmj-elite-cloudos only**).

The Google VPS N2 guest-readiness profile is built-in, rootless, and accepts no
caller command, path, URL, or shell. Its fixed inline Python verifies the GCE
instance ID/machine type from metadata, non-root KVM ABI 12, required package
executables, CloudOS service states and a read-only libvirt domain inventory.
If the device agent has not yet inherited the `kvm` or `libvirt` group, it
reports an unverified/blocked condition; it never falls back to sudo. Missing
cloud-init seed tools or real guest evidence keeps production HOLD. It creates
no VM, image, port, package or release receipt. Source merge and separately
verified signed runtime installation are prerequisites to using this profile
on a real Google VPS; it is not active merely because this file documents it.

The last profile runs a fixed inline Python script, not an arbitrary repository
script. It requires the writable authorized `kmj-cloudos` project on the exact
CodeBridge device `kmj-elite-cloudos`, then rechecks the on-host name
`KMJ-elite`. It contacts only `127.0.0.1:8080` and `127.0.0.1:443` to request
`/info` with the fixed SNI/Host `cloudos.kmjtechno.com`, validates system-CA
TLS and an exact CloudOS HTML marker, and prints bounded status only. It
never enables a service, downloads certificates, edits Nginx, reads private
keys, changes DNS, or grants public HTTPS/commercial-release credit. The
30-second job is still **not** proof of real public reachability; source
installation, host-profile availability and an external HTTPS acceptance check
must all be independently observed before any release decision.

## 5. Gaps against the M1 target (Pending)

- Device receipts observed through CodeBridge `list_project_jobs` / `get_job_status`
  on 2026-11-16 (read-only; job state, exit code and duration as reported by the
  device agent, not independently re-run, no artifact hashes captured):
  - Node, device `kmj-kmj-codebridge-desktop-5fvjmet`, project `kmj-codebridge`:
    `node_deps:locked` succeeded in pinned lanes `node-m1-receipt`/`node-m1-main`
    (2-4 s). `node_verify:check` succeeded in lane `node-m1-receipt`
    (job `91c072ef`, 2026-11-15, exit 0, 29.8 s). `node_verify:test` succeeded on
    2026-11-09 (`node-m1-main3`, exit 0), 2026-11-12, 2026-11-13 and 2026-11-15
    (exit 0, output truncated flag set). Earlier lane runs also failed
    (`node-m1-main`/`node-m1-main2`/`node-m1-receipt` test, exit 1; unpinned
    `check` exit 1 on 2026-11-12 and 2026-11-15) so this is a mixed record, not a
    clean pass.
  - CMake/CTest, device `kmj-kmj-cinecore-desktop-5fvjmet`, project `kmj-cinecore`
    (separate grant): in pinned lane `cc-m1-a60e89a` at head `a60e89ac`,
    `cmake_configure` (job `e827602c`, exit 0, 6 s) and `cmake_build:release`
    (job `08240c0e`, exit 0, 145 s) succeeded. `cmake_test:release` (job
    `49aead0c`, 2026-11-11) ran 30 tests: 29 passed, `tst_visualregression`
    failed, CTest exit 8. The same test failure and exit 8 recur on 2026-11-13.
    Several earlier configure attempts failed (exit 1) before the lane was set up.
  - Not proven: a fully green CineCore CTest run, any GUI/HIL step (needs user
    consent), the CineCore failure's root cause, artifact SHA-256 receipts (an
    opt-in JobRunner building block exists, no profile uses it yet: see
    [ARTIFACT-RECEIPTS.md](ARTIFACT-RECEIPTS.md)), and
    whether these jobs ran under the exact commands in section 4 on every date.
    M1 is therefore **partly evidenced, not complete**.
- Verified in `src/jobs.js` (2026-11-15): captured job output is bounded at 32768
  bytes (first 8192 bytes plus the last 20000 bytes when more is produced),
  `truncated` is set, and output is passed through `redact`. The per-job `timeoutMs`
  is enforced with kill escalation. There is **no** per-job memory or CPU limit;
  free memory and CPU are only an admission check before a job starts
  (`LOW_MEMORY`, constrained ratio 0.1, minimum 128 MiB free). Do not describe
  this as resource isolation.
- KMJ Calibration Studio has a new **owner-opt-in**, detached-head offline Qt
  verifier profile. It is not enabled on the P520 until the administrator
  explicitly configures the protected project; its source depends on the
  accompanying `tools/codebridge_locked_release_qa.py` in the Studio repo.
  Windows exact-head execution, native visual parity and hardware calibration
  remain unverified. Other Qt projects still use generic CMake. Commands
  whose gate starts with `command:cmake_` additionally inherit `CMAKE_PREFIX_PATH`
  on Windows (at most 16 absolute directories, no control characters, no `..`
  segments, at most 4096 characters); no other job inherits it.
- Windows MAX_PATH: a CMake project configured inside an isolated lane under the
  agent state folder can exceed the Visual Studio generator's path limit
  (FileTracker error FTK1011 seen on the P520). Mitigation available: the owner
  may set the optional agent.json `laneBaseDir` to a short absolute directory
  (for example `C:\\kcb`, at most 120 characters, disjoint from every project
  root) and lanes are then created there instead of under `stateDir`. It is
  never taken from tool input. Status: mitigation implemented and unit tested
  on Linux only; not yet proven on the P520.
- Lane dirtiness: the fixed generated `.kmj-codebridge-build` directory of the
  `cmake-standard` profile no longer counts as unsaved work, so one lane can run
  `cmake_configure`, `cmake_build` and `cmake_test` in sequence. Every other
  untracked or modified path still makes the lane dirty, and cleanup removes the
  generated directory (never through a link) before `git worktree remove`.
- Any GUI/HIL interaction needs explicit user consent and stays pending.

## 6. What is not claimed

This document proves no build or test ran on any device. It is a contract
description checked against source and a drift test, nothing more.

## KMJ Calibration Studio P520 owner-only opt-in (2026-11-12)

`calibration-studio-qt-offline` is disabled by default. A new **local-only**
PowerShell 5.1 tool, `scripts/windows/ENABLE-CALIBRATION-STUDIO-QA.ps1`,
accepts `-SelfTest` (no user files), default read-only preflight, or explicit
`-Apply`. It is not callable as an unrestricted MCP shell.

Prerequisite: the P520 CodeBridge checkout must fast-forward to a commit
containing the merged source preset (`91718429`), be tracked and clean,
and point at the canonical `kmjtechno/kmj-codebridge` origin. The protected
owner-browser-paired device must match the current Windows hostname,
contain exactly the approved `kmj-calibration-studio` Git project,
and reference the canonical `kmjtechno/KMJ-Calibration-Studio` origin.

Without `-Apply` the script validates the source and private scope, reports
`READY_FOR_OWNER_APPLY` and changes no files. With `-Apply`, it adds only
`calibration-studio-qt-offline` to that project's `commandPresets`,
preserves other fields/presets and private credentials, validates the staged
JSON against the actual CodeBridge Zod agent schema and uses an atomic
same-directory replacement with a private ACL and protected original backup.
Any wrong host, symlink, dirty source, untrusted origin, unknown schema,
failed ACL or duplicate project identity fails closed.

**Important:** even after an applied config write the running CodeBridge
agent is **not** restarted. It will keep the old in-memory profile until
an operator-approved, scoped restart. Verify remote `list_project_commands`
then the exact isolated HEAD before running the Qt acceptance command.
No physical projector activation, camera scan, cloud deployment or user
password/token export occurs in this opt-in.
