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
