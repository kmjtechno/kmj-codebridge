# Manual and automatic signed Supervisor/runtime updates

Owner requirement: maintain an operator-invoked local command for Supervisor
and runtime updates alongside unattended updates. Both must converge on the
same protected transaction. Manual invocation is not a signature, identity,
idle-admission, journal, or rollback exception.

## Elite: existing installed commands

Run on KMJ-elite as the authorized owner, not on Google VPS or Windows.
The existing one-click dispatcher performs the exact protected source and
signer admission.

```bash
kmj-one-click-release --project codebridge --action preflight
kmj-one-click-release --project codebridge --action release --confirm OWNER_APPROVES_PINNED_FAST_RELEASE
```

The release action creates an owner-signed release PR. Wait for independent
protected approval and publication before invoking the installed signed stable
updater. An admitted signing request is not a deployed release.

For the already-installed signed updater, inspect the fixed unit and timer:

```bash
systemctl status kmj-codebridge-stable-update.timer kmj-codebridge-stable-update.service --no-pager
```

The existing authorized MCP operation `supervisor_update_now` selects the
fixed signed stable service; do not substitute a mutable Git checkout or
force a service restart. Local owner invocation of the same installed
signed unit is supported only after verifying its identity, idle admission
and the newer signed feed. Read back the actual agent and Supervisor
revision, authenticated gateway health, catalog parity and rollback outcome.

## P520: existing read-only operator preflight

From an independently reviewed trusted CodeBridge checkout, in the
authorized P520 owner session:

```powershell
.\scripts\windows\P520-STUDIO-SUPERVISOR-STARTUP-READBACK.ps1
.\scripts\windows\P520-AGENT-PROCESS-IDENTITY-READBACK.ps1
.\scripts\windows\INSTALL-SIGNED-UPDATE-STATE.ps1 -CheckAclContract
```

These are read-only inspections, not a runtime or Supervisor update.
The older date-pinned P520 activation/handoff scripts are not generic
latest-release updaters. Never run them against a different release or
replace a running scheduled task simply because the name matches.

## Required Windows manual activation contract (not yet available)

Provide a fixed local owner command with status, stage, apply and rollback
operations, backed by the same native transaction used by automatic update.
No caller-selected shell, URL, signer key, arbitrary task, or unsigned
runtime. Stage only an Elite-signed immutable archive using the pinned
trusted public key, monotonic sequence, hash/size, safe extraction and
protected ACL. Require an exclusive lock, exact enrolled device/project,
fresh authenticated process/SID/task and runtime identity, closed admission
and zero active/queued jobs before switching either component. Journal the
prior healthy runtime and Supervisor bindings durably; verify reconnect and
both live component identities, recover on failure, preserve the watermark
and enrollment, and never claim success from file extraction alone.
Use the existing Windows update transaction and journal implementation;
a manual command must not duplicate or weaken its gates.

Until this native activation adapter is installed and acceptance verified,
report WINDOWS_SIGNED_UPDATE_UNAVAILABLE. Do not advertise an apply command
that only stages files. No new paid dependency and no workstation reboot
are required by this contract.
