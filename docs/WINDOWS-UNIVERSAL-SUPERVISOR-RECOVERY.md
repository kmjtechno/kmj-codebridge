# Universal Windows legacy Supervisor one-click recovery

The **Windows 10/11 x64 compatibility** entry point is
`scripts/windows/ONE-CLICK-WINDOWS-SUPERVISOR.cmd`. It is a guarded
repair for **one existing enrolled local-owner legacy Supervisor task**,
not a new universal Native V2 installer.

The script derives the identity from the current authenticated Windows
user SID and verifies exactly one matching task at the Task Scheduler
root. It checks the existing Node action, matching runtime source path,
private token ACL, supervisor config and agent's existing pipe binding.
On an explicitly elevated `-Apply` invocation it switches an owner
S4U task to Interactive/Limited, adds the owner logon trigger
idempotently and verifies the task action. It does not mutate an
unrelated task, calibration app, token, agent enrollment or runtime.
Failures request rollback of original task principal and triggers.

The local named-pipe check proves transport only; the existing
CodeBridge remote authenticated status RPC must independently prove
health. There is no automatic no-login startup or signed native
update in this legacy path. A simultaneous task edit or an unknown
existing account fails closed. Review ambiguous running jobs before
changing an active Supervisor. Do not ship an unsigned script as a
production activation receipt.

## Busy-job safeguard

The compatibility repair never stops an already running Supervisor to alter its
logon identity or task triggers. A required mutation while the task is
`Running` fails with `ACTIVE_SUPERVISOR_REQUIRES_IDLE_HANDOFF`, rather
than interrupting in-flight work. If a task becomes running before rollback,
the recovery leaves it untouched and returns
`TASK_ROLLBACK=MANUAL_REVIEW_REQUIRED`; only a separately authorized,
authenticated idle handoff may continue. A correctly configured running task
can still be checked without changing its configuration.

## Preflight-first double-click on any Windows workstation

The same checked-in `ONE-CLICK-WINDOWS-SUPERVISOR.cmd` runs on each
**Windows 10 or 11 x64** workstation. It now launches
`ONE-CLICK-WINDOWS-SUPERVISOR-LAUNCH.ps1` in the current owner's
interactive session. The launcher:

1. Validates the local script is an ordinary file under ordinary
   non-reparse directories, verifies the legacy repair script against the
   **SHA-256 of independently reviewed source** (canonical LF also permits
   Windows Git's CRLF checkout), and holds the file open read-only without
   sharing writes/deletes through the preflight and UAC completion. An
   unreviewed modification fails **before executing the script or UAC**.
   Then runs `ONE-CLICK-WINDOWS-SUPERVISOR.ps1` **without `-Apply`**.
2. Requires exact, successful read-only owner/task, config, token ACL,
   pipe and agent-binding evidence before even offering a change.
3. Requests an explicit `Y` decision and, if required, the ordinary
   Windows UAC prompt (`Start-Process -Verb RunAs`). The same scoped
   repair script rechecks the owner SID, task state and configuration.
   Consent denial leaves the task untouched.
4. Reports only the local recovery exit status; the connected
   authenticated HMAC status, signed native V2 installation, runtime
   update and gateway reconnect must be **verified independently**.

A machine with multiple ambiguous matching legacy tasks, a missing
Supervisor, an unknown owner or an active task requiring principal edits
**fails closed**. The wrapper does not pick a guessed task or expand
administrator permission to an arbitrary shell, and does not create
new devices, enrollments, native services or trusted signing keys.
A standard user's UAC elevation with a different administrator account
still fails the underlying same-owner SID check.

This compatibility path is for an **already enrolled** legacy task on
each machine, not a fleet-wide unattended rollout and not the signed
machine-level Native Supervisor V2 installer. For actual hands-free
Windows 10/11 operation, ship a separately approved signed V2 native
coordinator and owner-session worker with independent per-device
consent, replay-resistant IPC, signed update, crash recovery, verified
rollback and physical acceptance. Do not treat the launcher exit code
as proof of any of those features.

This SHA pin is defense in depth for the local legacy recovery script,
not an Authenticode publisher signature or trusted installation receipt.
Any legitimate change to that script requires protected review and an
explicit digest update in the launcher and its tests. A modified launcher
itself remains outside this SHA pin's trust boundary; signed Native V2
activation still requires independent owner approval, signed binaries and
physical process/rollback evidence.
