# Windows Supervisor V2 — native replacement

Target P520 Windows 10 build 19045, without requiring Windows 11 or a
new managed runtime. C++20, MSVC/Win32 Service Control Manager, static
MSVC runtime, CMake and native tests; no new paid dependency.

The source implements the single-flight manual/timer update loop and
fixed-name SCM host. A busy signed transaction is never cancelled by
a duplicate request or normal stop. Ambiguous outcomes fence future
ticks. SCM status tracks start, stop and shutdown; an accepted custom
control 128 is only a request, not an activation receipt.

The production transaction adapter must be linked into the executable
from reviewed fixed source. No caller-selected executable or script
is admitted. Service registration and executable entry point are not
provided until that adapter, installation ACL and signed artifacts
are ready. The existing Windows agent and Supervisor are unchanged.

## Native manual owner command

The Windows build also produces `kmj-supervisorctl.exe`:

```powershell
.\kmj-supervisorctl.exe status
.\kmj-supervisorctl.exe update
```

The command accepts only these two fixed operations. Status requests only
SCM query permission. Update requires an elevated local administrator
and the independently installed service ACL to grant the custom control.
It sends control 128 to the same single-flight transaction used by the
timer. It cannot start arbitrary services, run scripts, install software,
change permissions, select an update URL or bypass the signed transaction.

These commands are usable for update only after the signed V2 service is
installed. A delivered control is not an activation receipt. The current
P520 service has not been replaced.

## Replacement architecture

- Session 0: least-privilege native SCM coordinator, owner-only service
  control and crash recovery. Separate protected updater identity as
  needed for machine state. No interactive desktop or generic root
  terminal.
- Owner interactive session: enrolled CodeBridge runtime and desktop
  worker. Same-session screenshot, UI automation and hardware controls,
  with authenticated, scoped local IPC and explicit enrollment.
- Signed updater: reuse Elite trust keys, existing signed archive,
  monotonic journal, cooperative drain and authenticated gateway
  health. One transaction for manual and automatic triggers.
- Activation: independently verified immutable runtime and Supervisor
  slots; close admission, retain known-good pair, verify exact native
  process handles and launch identity, then activate and verify both.
  The supervisor must not overwrite its running executable.
- Recovery: recover the protected pending journal before accepting
  new work. Never reset the watermark or clear an ambiguous lock.
  An update is live only after verified reconnect and rollback evidence.

## Acceptance

Build and execute the native unit tests on Windows and Ubuntu in
existing CI. The Windows build includes actual SCM APIs, but the
fixture does not register a service or stop any real agent.
Before replacing the old Supervisor, validate a real signed candidate,
service/interactive session IPC, owner-only manual control ACL, startup
after reboot, crash recovery, signed dual-component update, failure
rollback and P520 device reconnect. Windows 10 OS security servicing
remains the operator's responsibility.

Current status: native lifecycle and SCM source implemented; production
signed adapter, installer, interactive worker and physical acceptance
remain open. No installed runtime has changed.

## P520 existing-task compatibility recovery

The observed P520 legacy Node listener was reachable from the elevated
owner but denied the same user's non-elevated interactive agent when the
task used S4U. Reconfiguring only the existing task to Interactive/Limited
restored remote authenticated status. The reviewed
`scripts/windows/ONE-CLICK-P520-SUPERVISOR.cmd` is the existing-task
compatibility entrypoint, run as administrator from an admitted release.
It is deliberately fixed to the existing P520 task, owner, release and
binding. It preserves the original task action, adds the owner logon
trigger only when absent, avoids stopping a running interactive task
when adding the trigger, and attempts task rollback on failed local
HMAC. Dry-run is the default of the PowerShell companion.

Local HMAC is not a gateway receipt or mutual authentication. Verify
the existing agent remotely after any repair. This is login-based
recovery, not pre-login SCM startup, hidden native service installation
or signed update activation. Do not distribute it as a signed V2
installer or execute unsigned/unreviewed copies.
