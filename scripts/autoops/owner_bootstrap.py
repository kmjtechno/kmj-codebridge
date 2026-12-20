#!/usr/bin/env python3
"""Owner-reviewed one-time Elite AutoOps bootstrap; never pulls root code."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import socket
import stat
import subprocess
import sys

ROOT = Path("/usr/local/libexec/kmj-autoops")
STATE = Path("/var/lib/kmj-autoops")
UNITS = Path("/etc/systemd/system")
SERVICE = "kmj-autoops.service"
TIMER = "kmj-autoops.timer"
ANSIBLE = Path("/usr/bin/ansible-playbook")
SYSTEMCTL = "/usr/bin/systemctl"
ENV = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8",
       "HOME": str(STATE), "ANSIBLE_CONFIG": str(ROOT / "ansible.cfg")}

def need(ok, code):
    if not ok:
        raise RuntimeError(code)

def run(argv):
    subprocess.run(argv, check=True, env=ENV, timeout=180)

def verify_utf8_locale():
    r = subprocess.run(["/usr/bin/locale", "charmap"], check=True,
                       capture_output=True, text=True, env=ENV, timeout=15)
    need(r.stdout.strip() == "UTF-8", "UTF8_LOCALE_REQUIRED")


def assets():
    # JSON is a subset of YAML. Every command and service is fixed here.
    show = [SYSTEMCTL, "show", "kmj-codebridge-dev.service",
            "--property=LoadState", "--property=ActiveState",
            "--property=UnitFileState", "--property=User",
            "--property=FragmentPath"]
    play = [{"name": "Elite AutoOps fixed maintenance",
             "hosts": "localhost", "connection": "local",
             "gather_facts": False,
             "vars": {"ansible_python_interpreter": "/usr/bin/python3"},
             "tasks": [
                {"name": "Read fixed development service state",
                 "ansible.builtin.command": {"argv": show},
                 "register": "dev", "changed_when": False},
                {"name": "Read fixed disk capacity",
                 "ansible.builtin.command": {"argv": ["/usr/bin/df", "-P", "/"]},
                 "changed_when": False, "register": "disk"},
                {"name": "Report health",
                 "ansible.builtin.debug": {"msg": {
                    "development": "{{ dev.stdout_lines }}",
                    "disk": "{{ disk.stdout_lines }}"}}},
                {"name": "Recover only enabled failed nonroot development agent",
                 "ansible.builtin.systemd_service": {
                    "name": "kmj-codebridge-dev.service", "state": "started"},
                 "when": [
                    "'LoadState=loaded' in dev.stdout_lines",
                    "'ActiveState=failed' in dev.stdout_lines",
                    "'UnitFileState=enabled' in dev.stdout_lines",
                    "'User=kmjdev' in dev.stdout_lines",
                    "'FragmentPath=/etc/systemd/system/kmj-codebridge-dev.service' in dev.stdout_lines"],
                 "register": "recovery"},
                {"name": "Read back service after attempted recovery",
                 "ansible.builtin.command": {"argv": [
                    SYSTEMCTL, "is-active", "kmj-codebridge-dev.service"]},
                 "changed_when": False, "when": "recovery is changed"},
                {"name": "Bounded completion receipt",
                 "ansible.builtin.debug": {"msg": "KMJ_AUTOOPS_FIXED_RUN_COMPLETE"}}
             ]}]
    service = """[Unit]
Description=KMJ AutoOps fixed local maintenance
After=local-fs.target

[Service]
Type=oneshot
User=root
Group=root
UMask=0077
WorkingDirectory=/usr/local/libexec/kmj-autoops
Environment=HOME=/var/lib/kmj-autoops
Environment=ANSIBLE_CONFIG=/usr/local/libexec/kmj-autoops/ansible.cfg
Environment=PATH=/usr/bin:/bin
Environment=LANG=C.UTF-8
Environment=LC_ALL=C.UTF-8
ExecStart=/usr/bin/ansible-playbook -i localhost, -c local /usr/local/libexec/kmj-autoops/maintenance.yml
TimeoutStartSec=180
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
RestrictAddressFamilies=AF_UNIX
IPAddressDeny=any
ReadWritePaths=/var/lib/kmj-autoops
"""
    timer = """[Unit]
Description=KMJ AutoOps routine maintenance every 15 minutes

[Timer]
OnBootSec=3min
OnUnitActiveSec=15min
AccuracySec=1min
Unit=kmj-autoops.service

[Install]
WantedBy=timers.target
"""
    cfg = """[defaults]
local_tmp = /var/lib/kmj-autoops/tmp
remote_tmp = /var/lib/kmj-autoops/tmp
retry_files_enabled = False
interpreter_python = /usr/bin/python3
"""
    return {
        ROOT / "maintenance.yml": (json.dumps(play, indent=2) + "\n").encode(),
        ROOT / "ansible.cfg": cfg.encode(),
        UNITS / SERVICE: service.encode(),
        UNITS / TIMER: timer.encode(),
    }

def trusted_dir(path):
    for p in (path, *path.parents):
        s = p.lstat()
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and
             not s.st_mode & 0o022, "UNTRUSTED_DIRECTORY")

def exists(path):
    return os.path.lexists(path)

def trusted_file(path, content):
    s = path.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1
         and stat.S_IMODE(s.st_mode) == 0o644, "UNTRUSTED_EXISTING_FILE")
    need(path.read_bytes() == content, "EXISTING_FILE_DIFFERS")

def create(path, data):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o644)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fchmod(stream.fileno(), 0o644)
            os.fsync(stream.fileno())
    except BaseException:
        path.unlink()
        raise

def self_test():
    a = assets()
    need(len(a) == 4, "ASSET_COUNT")
    play = json.loads(a[ROOT / "maintenance.yml"])[0]
    tasks = play["tasks"]
    need(play["connection"] == "local" and not play["gather_facts"], "LOCAL_ONLY")
    mutations = [t for t in tasks if "ansible.builtin.systemd_service" in t]
    need(len(mutations) == 1, "MUTATION_SCOPE")
    t = mutations[0]
    need(t["ansible.builtin.systemd_service"] ==
         {"name": "kmj-codebridge-dev.service", "state": "started"}, "FIXED_TARGET")
    need(len(t["when"]) == 5 and "'ActiveState=failed' in dev.stdout_lines" in t["when"]
         and "'User=kmjdev' in dev.stdout_lines" in t["when"], "RECOVERY_GUARD")
    for t in tasks:
        need("ansible.builtin.shell" not in t, "NO_SHELL")
    service = a[UNITS / SERVICE].decode()
    need("ProtectSystem=strict" in service and "IPAddressDeny=any" in service
         and "RestrictAddressFamilies=AF_UNIX" in service, "HARDENING")
    need(ENV["LANG"] == ENV["LC_ALL"] == "C.UTF-8", "UTF8_INSTALL_ENV")
    need("Environment=LANG=C.UTF-8\n" in service and
         "Environment=LC_ALL=C.UTF-8\n" in service, "UTF8_SERVICE_ENV")
    verify_utf8_locale()
    need("OnUnitActiveSec=15min" in a[UNITS / TIMER].decode(), "TIMER")
    need(a == assets(), "DETERMINISTIC")
    print("AUTOOPS_SOURCE_SELF_TEST=PASS")

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--apply", action="store_true")
    p.add_argument("--confirm-owner-enrollment", action="store_true")
    args = p.parse_args()
    if args.self_test:
        need(not args.apply and not args.confirm_owner_enrollment, "MODE_CONFLICT")
        self_test()
        return
    need(args.apply == args.confirm_owner_enrollment, "OWNER_CONFIRMATION_REQUIRED")
    need(os.geteuid() == 0 and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "ELITE_ROOT_REQUIRED")
    os.umask(0o077)
    for directory in (ROOT.parent, STATE.parent, UNITS, ANSIBLE.parent):
        trusted_dir(directory)
    need(ANSIBLE.is_file() and os.access(ANSIBLE, os.X_OK), "DISTRO_ANSIBLE_REQUIRED")
    s = ANSIBLE.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022,
         "UNTRUSTED_ANSIBLE")
    verify_utf8_locale()
    data = assets()
    present = [exists(path) for path in data]
    if any(present):
        need(all(present) and exists(ROOT) and exists(STATE), "PARTIAL_INSTALL_REVIEW_REQUIRED")
        for directory in (ROOT, STATE):
            trusted_dir(directory)
            need(stat.S_IMODE(directory.lstat().st_mode) == 0o700, "PRIVATE_DIR_REQUIRED")
        for path, raw in data.items():
            trusted_file(path, raw)
        print("AUTOOPS_INSTALL=ALREADY_IDENTICAL")
        run([SYSTEMCTL, "is-enabled", TIMER])
        run([SYSTEMCTL, "is-active", TIMER])
        return
    need(not exists(ROOT) and not exists(STATE), "EXISTING_DIRECTORY_REVIEW_REQUIRED")
    for name in (SERVICE, TIMER):
        # Refuse collisions in any systemd search path, not only /etc.
        r = subprocess.run([SYSTEMCTL, "show", name, "-p", "LoadState", "--value"],
                           capture_output=True, text=True, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                           timeout=15)
        need(r.returncode == 0 and r.stdout.strip() == "not-found", "UNIT_NAME_COLLISION_OR_UNKNOWN")
    for path, raw in data.items():
        print(path.name + "_SHA256=" + hashlib.sha256(raw).hexdigest())
    if not args.apply:
        print("AUTOOPS_INSTALL=READY_READ_ONLY")
        return
    made_files = []
    made_dirs = []
    timer_attempted = False
    first_job_attempted = False
    try:
        for directory in (ROOT, STATE, STATE / "tmp"):
            directory.mkdir(mode=0o700)
            made_dirs.append(directory)
        for path, raw in data.items():
            create(path, raw)
            made_files.append(path)
            trusted_file(path, raw)
        run(["/usr/bin/systemd-analyze", "verify", str(UNITS / SERVICE), str(UNITS / TIMER)])
        run([str(ANSIBLE), "-i", "localhost,", "-c", "local", "--syntax-check",
             str(ROOT / "maintenance.yml")])
        run([SYSTEMCTL, "daemon-reload"])
        # This is the first real fixed job, not a claimed health result.
        first_job_attempted = True
        run([SYSTEMCTL, "start", SERVICE])
        timer_attempted = True
        run([SYSTEMCTL, "enable", "--now", TIMER])
        run([SYSTEMCTL, "is-enabled", TIMER])
        run([SYSTEMCTL, "is-active", TIMER])
        print("AUTOOPS_INSTALL=PASS TIMER=ACTIVE FIRST_RUN=PASS")
    except BaseException:
        if timer_attempted:
            subprocess.run([SYSTEMCTL, "disable", "--now", TIMER], env=ENV, check=False, timeout=60)
        if first_job_attempted:
            # A failed/timed-out systemctl request can have reached systemd.
            # Retain the fixed installation for review instead of deleting a
            # possibly executing service or claiming transactional recovery.
            print("AUTOOPS_INSTALL=FAILED_REVIEW_RETAINED_STATE")
            raise
        for path in reversed(made_files):
            if exists(path) and path.read_bytes() == data[path]:
                path.unlink()
        subprocess.run([SYSTEMCTL, "daemon-reload"], env=ENV, check=False, timeout=60)
        for directory in reversed(made_dirs):
            try:
                directory.rmdir()
            except OSError:
                pass  # retain all logs/artifacts for owner inspection
        print("AUTOOPS_INSTALL=FAILED_REVIEW_RETAINED_STATE")
        raise

if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
        print("AUTOOPS_BLOCKER=" + (str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__))
        sys.exit(2)
