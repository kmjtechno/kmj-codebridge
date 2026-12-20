# KMJ AutoOps v1

Independent routine maintenance on KMJ-elite using distribution Ansible Core
and systemd. This is a source proposal, not a live enrollment. The existing
CodeBridge development agent and signed release authorities remain unchanged.

## Fixed scope

- Local disk and development service health every 15 minutes.
- Start only the existing enabled, failed, non-root kmjdev development unit
  when its fixed systemd identity matches. Never restart a healthy or
  deliberately stopped unit.
- Root-owned static playbook, no network access, no remote input, no arbitrary
  command, no automatic privileged Git pull, no production deployment.
- Journald execution history and systemd timer readback; no additional server
  or software license purchase.

## One-time owner enrollment

After independent protected review and exact-main CI, use only the verified
installer bytes from the reviewed commit, with an independently checked SHA-256.
The distro package ansible-core must already be installed by an authorized
administrator. The installer and service use the Ubuntu C.UTF-8 locale; the
installer verifies the actual locale encoding before writing any files.
Run the installer on Elite as root without options first; apply
only after readiness. The exact invocation is:

```sh
python3 -I -B owner_bootstrap.py
python3 -I -B owner_bootstrap.py --apply --confirm-owner-enrollment
```

The installer refuses pre-existing differing files and ambiguous unit names.
It checks systemd syntax and Ansible syntax before the first fixed job and timer
activation. Before the first job, failure removes only its own unchanged installed files
and retains nonempty state for inspection. Once a job may have reached systemd,
any failure retains the fixed installation for independent recovery; it never
claims to undo an already accepted service recovery. No data deletion or changes to existing service definitions.

To inspect the timer and last execution, use systemctl status kmj-autoops.timer
and journalctl -u kmj-autoops.service. Disable the timer before planned
maintenance. The existing installer remains the authority for signed updates.

This v1 does not enable coding inference, package changes, arbitrary root jobs,
Windows administration, or signing/deployment. Each additional fixed job
requires independent review and authorized installation, not a root shell
exposed to an AI agent. A passing source test is not host qualification.

## Fixed maintenance request (separate owner enrollment)

The v1 timer performs only the reviewed local health and nonroot development
recovery every 15 minutes. That timer does not install an administrator
command broker or provide an authenticated CodeBridge job request interface.

A separate **source-only** owner-reviewed candidate is provided at
scripts/autoops/owner_enroll_fixed_dispatch.py, autoops_fixed_dispatch.py,
autoops_fixed_client.py, and the two kmj-autoops-request systemd unit
files. It refuses changed installed v1 playbook/config/service/timer hashes.
Default execution is read-only preflight. The owner-controlled Elite host
must explicitly enroll these exact protected files with
--apply --confirm-owner-fixed-job-enrollment. This operation must not run
automatically from an unsigned checkout or from a CodeBridge project profile.

After independently attested enrollment and signed CodeBridge runtime rollout,
the exact autoops_fixed_maintenance_request RPC is device/project scoped,
requires existing authenticated execute permission and the literal
RUN_FIXED_KMJ_AUTOOPS_MAINTENANCE. The nonroot agent calls a fixed Python
socket client, not sudo or bash. The root service verifies the Linux peer UID,
fixed unit identities, root-owned hash-pinned assets, timer kill switch,
completion and a 60-second rate limit. Only the original fixed maintenance
playbook can run. A socket start or receipt without verified execution is
not success, and completion never grants wider administrator authority.

The Python tests include denial paths, rate limiting, bad receipts and a
Linux Unix-peer credential fixture. They do not prove host enrollment,
permission to start a root service, a scheduled trigger, signed release,
or actual operation on Elite. Those require owner-host readback. Automatic
root jobs beyond this one must be separately reviewed, granted and enrolled.
