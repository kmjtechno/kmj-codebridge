# Agents follow the signed stable release

The signed updater installs a new runtime under `/opt/kmj-codebridge-stable`
and moves `current`. It restarts its own units, while the other `KMJ-elite`
agents and helper supervisors run from `current` too and would otherwise keep
old code until manually restarted.

`follow_stable_release.py` (root, systemd timer, every 5 min) restarts only the
allowlisted `KMJ-elite` units:

- `kmj-codebridge-dev.service`
- `kmj-codebridge-kmj-cloudos.service`
- `kmj-codebridge-kmj-kristi.service`
- `kmj-codebridge-kmj-mail-engine.service`
- `kmj-codebridge-supervisor.service`
- `kmj-codebridge-mail-supervisor.service`
- `kmj-kristi-supervisor.service`

A unit is restarted only when: its `WorkingDirectory` is exactly the stable
symlink, the target is a real release dir, the target is older than 120 s, the
process has no child process (no running job), and its process runs an older
release. After restart it verifies the new process runs the target; otherwise
it exits 2 and prints `RESTART_NOT_VERIFIED_REVIEW`.

It never touches the signed updater, gateway cutover, Main Platform, keys,
configs or the symlink. A permanently busy agent is deferred, not forced.

Install or upgrade (owner root):

- Dry run: `python3 -I scripts/production/owner_install_follow_stable_release.py`
- First install: `python3 -I scripts/production/owner_install_follow_stable_release.py --apply`
- Upgrade existing install: `python3 -I scripts/production/owner_install_follow_stable_release.py --upgrade`
