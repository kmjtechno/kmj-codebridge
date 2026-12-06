# KMJ CodeBridge: IDE-style single-call QA (Home Office Calibration Pro)

**Goal:** no repeated PowerShell command pasting or 200-line QA logs. A connected, explicitly authorized Home Office CodeBridge agent can execute project-owned, administrator-approved tools on an isolated exact-head worktree, and ChatGPT can read a concise result directly.

## Current blocker (verified 2026-10-24)

For the owner-operated **Home Office P520** (`DESKTOP-5FVJMET`), with `kmj-homeoffice-desktop-5fvjmet / kmj-calibration-pro`, the account grant exists, but the gateway reports `GATEWAY_REGISTRATION_MISSING`. **No new server-side tool can run on that PC before actual device pairing/registration and an online agent.** P720 is a different, currently unused device. Do not substitute it or cloud/production agents for P520 QA.

From a **trusted, clean, fully installed** CodeBridge checkout on `DESKTOP-5FVJMET`, the owner may double-click `scripts/windows/ONE-CLICK-CALIBRATION-IDE.cmd`. It calls the existing `ONE-CLICK-AGENT-AUTOCONNECT.ps1 -Device HomeOffice` first, then the existing **read-only** device doctor; if first-time pairing is needed, the owner approves it in the browser. It cannot silently approve device grants, bypass the production gateway release gate, install dependencies, change DNS, create credentials when forbidden, or touch projectors. A click alone is **not** account-side READY; verify `connection_overview` before claiming success.

## New MCP tools after connected agent runtime is deployed

`ide_run_project_task` (execute+read permission):

- Inputs: `device`, `project`, approved `command` profile, exact named `variant`, stable `requestKey`, optional detached `laneId`, optional `expectedHead` and bounded `waitMs`.
- Uses the **same** policy-enforced `run_project_command` backend (including SHA-pinned isolated-lane handling for `calibration_v4_qa`), immediately reads job state using the existing `get_job_status` mechanism and returns a compact receipt.
- **Never accepts** raw PowerShell, CMD, bash, arbitrary executables, argv, environment, cwd or timeouts from an AI client. An owner can add a separately approved and SHA-256-pinned local PowerShell build profile under the existing reviewed security model; this is not unrestricted terminal access.
- Existing `calibration_v4_qa:full` invokes a project-owned `tools/verify.py` in an isolated worktree: Debug+Release software verification, no projector/camera patterns or production promotion.

`ide_job_receipt` (read permission): retrieves one authorized project job's bounded status, so users no longer copy/paste terminal output. Retry idempotently using `requestKey` and follow a job by its opaque `job` ID.

Receipts include local job ID, state, exit code, `executionSucceeded`, up to 16 simple allowlisted QA markers and a SHA-256 checksum of the bounded log tail. They _never_ echo raw log text or credentials; if deeper debugging is necessary, the already existing bounded/redacted `get_job_status` tool remains available. Printed markers are **untrusted claims by the test executable**, not proof that actual hardware, product safety or a release passed. `approvalOrDeploymentProven=false` always.

Numeric test summaries cover CTest, Cargo, pytest, complete Node.js spec/TAP footers and supported PHPUnit text footers. Repeated Node/PHPUnit runs use the latest complete consistent report; an incomplete later footer suppresses the previous summary. These counts are reported-only (`testSummariesVerified=false`), not independently verified individual test outcomes or release evidence. No test names, arbitrary log text, rerun commands or private paths are exposed.

Mission Control's Work panel can explicitly browse a bounded, read-only `project_tree` of the authorized project's `tests` directory. Test-file names can be filtered and paged locally without reading file contents or executing a test. Common JS/TS, Python, C/C++, PHPUnit and CTest file patterns are recognized. Only 200 entries are examined, and truncated listings are visibly labelled. This is not full individual-test discovery, test selection or failed-test rerun; the host's separately approved execution profiles remain authoritative.

The optional QA profile runner lists already-approved test/check profiles without executing them. A separate explicit **Prepare isolated lane and run selected QA** click performs a fresh exact-head read, requests a new isolated `worktree_lane_prepare` with local checkout consent, then invokes exactly the named `ide_run_project_task` with its original SHA and fresh idempotency key. No caller-selected shell, raw argv, fallback shared checkout, automatic retry, force cleanup or release approval. When the existing isolated-lane capacity is full, no job is requested.

Mission Control's Work panel can inspect an existing authorized recent job
using `ide_job_receipt`. The job is correlated to the selected device, project
and full gate label, including a bounded isolated-lane and exact-head suffix.
It shows the runner state and exit code separately from supported numeric
test summaries; raw output and test names are not rendered. Refreshing the
project snapshot invalidates old receipt selections. This is a read-only
result inspector, not test discovery, failed-test rerun or release approval.

## Example intended conversation workflow

> Check the Home Office CodeBridge connection status. If READY, run the `calibration_v4_qa:full` approved profile via `ide_run_project_task`, then read `ide_job_receipt` for the resulting job. Show exact Git SHA, explicit PASS/FAIL, and only the most important failure if present. Do not enable projectors or deploy anything.

No copied PowerShell block. If the owner has not paired the agent, report `GATEWAY_REGISTRATION_MISSING` instead of making up a PASS or retrying against P720. The standalone Windows PowerShell scripts remain fallback paths for hardware-only tests that are **not** approved remote CodeBridge profiles.

## Security and release scope

- One writer per checkout, isolated lanes for approved profile execution, no Git reset/clean or mutation of original modified calibration sources.
- Deterministic local runner: resource/timeout limits, cancel, audit, redaction and idempotency from existing CodeBridge.
- No free-form remote terminal, privilege escalation, arbitrary file upload, unapproved scripts, self-hosted GitHub runner, third-party paid dependency or unsafe production cutover.
- Reverse-analysis of VIOSO 7 is reference material for _independent_ product design only; do not copy vendor decompiled code, private keys or licensing mechanisms. Earlier findings suggest eight independently implementable wizard stages: topology, camera, ROI, pattern registration, solve, warp/blend, verification, save/export. Their actual completion and quality require separate KMJ engineering and physical QA.

## Installation and proof

The GitHub PR does not automatically update devices or the live MCP gateway. First review/test this change on Node 24+, merge after green source/unit CI, install/update **signed trusted** CodeBridge agent and plugin runtime using the existing guarded updater, then pair the Home Office PC (owner approval). Prove `connection_overview=READY` and run a small authorized test before claiming no-log-paste working end to end.

## Trusted downloaded ZIP: Windows RemoteSigned recovery

For a new ZIP delivered via browser, Windows may attach an Internet-zone mark to `BOOTSTRAP-HOMEOFFICE-IDE-RUNTIME.ps1` even though the owner double-clicks `START-KMJ-CALIBRATION-IDE.cmd`. The launcher now verifies the exact **SHA-256** of this reviewed bootstrap script and rejects altered scripts and reparse-point files. **Only after a matching hash**, it clears the downloaded-file mark **for that one script**, then launches using `RemoteSigned`. The source-hash pin is also validated by a Node regression test in CI. The launcher never changes user/machine execution policy, does not use `Bypass`, never auto-approves enrollment and does not connect to P720.

This is a trust decision for the reviewed pinned release, not a digital signature. If Group Policy requires `AllSigned`, do not override it: obtain an organization-signed trusted installer. A hash mismatch means use a clean, official replacement rather than weakening protection. Running the CMD cannot by itself prove that P520 is connected; check `connection_overview` for `READY`.

Do not edit the bootstrap PS1 without updating the pinned SHA-256 and reviewing both changes. Do not run scripts from an untrusted ZIP.

## Complete ZIP distribution — P520 hotfix

A previous **incomplete** ZIP had only `START-KMJ-CALIBRATION-IDE.cmd` and a README, with **no** `BOOTSTRAP-HOMEOFFICE-IDE-RUNTIME.ps1`. Extracting that ZIP in a fresh directory caused `BLOCKED_WRONG_HOST_OR_SCRIPT_MISSING`. This is a packaging omission, not proof of a bad Windows hostname or an offline gateway.

For every **complete** P520 installer ZIP, bundle both reviewed files in the **same ZIP root** (plus README), and validate the PS1 SHA-256 before publishing. Use `scripts/package-p520-ide.js` in a trusted developer checkout with `node scripts/package-p520-ide.js --out P520-IDE-COMPLETE.zip`. Reject any incomplete or stale bundle. The launcher now displays separate wrong-host, missing-bootstrap, unsupported-OS and missing-PowerShell diagnostics; it performs a per-file SHA-256 check before and after unblocking, without changing execution policy.

Owners should extract the complete ZIP to a new directory and double-click the CMD. Neither a successful local bootstrap nor GitHub CI can attest `connection_overview=READY`; owner browser approval and authenticated device checks are independent steps.

## Home Office P520: occupied pre-existing runtime, no destructive recovery (2026-10-24)

Actual owner report: `IDE_CURRENT_WINDOWS_HOST=DESKTOP-5FVJMET`, `IDE_BOOTSTRAP_SHA256=PASS`, then `KMJ_IDE_BOOTSTRAP=BLOCKED:EXISTING_DESTINATION_NOT_OVERWRITTEN`. This confirms the host and package integrity; it does **not** prove what is inside the pre-existing runtime. Never recommend wiping, renaming, `git clean`, `git reset`, overwriting, or taking ownership of its files.

The new bootstrap preserves the occupied untrusted `E:\KMJ\CodeBridge-HomeOffice` folder and, after validating the directory is not a symlink/reparse point, installs the exact pinned clean checkout in `E:\KMJ\CodeBridge-HomeOffice-9dc0ae25648c` if that sibling does not exist. Existing verified pinned runtimes, including a previously installed verified sibling, are reused; an occupied but **unverified** sibling triggers `ISOLATED_DESTINATION_OCCUPIED_NO_OVERWRITE` instead of changing it. Installer ZIP and launcher must pin the **new** bootstrap SHA-256 `B1F0A6972FE6246760E0AE5D590E883F6B668D55129E8E9D2216698221E1AD9F`. Offline ZIP completeness and hash are separate from Windows run and authenticated connection proof.

This non-destructive install does not change old agents, calibration project files, gateway deployment or device grants. Gateway `GATEWAY_REGISTRATION_MISSING` remains an independent owner-browser pairing step.

## Current one-click P520 distribution (2026-10-26)

Use the **complete** GitHub Actions `KMJ-P520-HomeOffice-OneClick` artifact
produced by `CodeBridge CI`. Extract its inner ZIP and double-click
`START-KMJ-CALIBRATION-IDE.cmd` **only** on `DESKTOP-5FVJMET`. It verifies the
pinned bootstrap SHA-256
`B1F0A6972FE6246760E0AE5D590E883F6B668D55129E8E9D2216698221E1AD9F`.
The bootstrap checks existing Node 24+ and npm from PATH or bounded
`%LOCALAPPDATA%\KMJ-CaliPro\toolchains\node*` locations without changing
user/machine PATH; only its own process/children see the selected Node.
The Git checkout is fixed to `0a1fcd6804a70e915ecf66df0d4a7786f5270f02`
(a successfully tested main revision). Previously occupied folders are preserved.
It never installs an additional runner, pairs P720 or moves production DNS.

The owner must explicitly approve the temporary device code in the **official**
KMJ Main Platform browser flow when prompted. The target is
`kmj-homeoffice-desktop-5fvjmet / kmj-calibration-pro`; exact project identity,
license and root authorization are enforced. A browser approval on its own is
not proof of an online agent; verify with `connection_overview`.
If the launcher fails, share **only** the redacted
`KMJ_IDE_BOOTSTRAP=BLOCKED:...` or `KMJ_AUTOCONNECT=...` status (never the
private `agent.json`, enrollment files, secrets, or full logs).
