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
