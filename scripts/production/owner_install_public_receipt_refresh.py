#!/usr/bin/env python3
"""Owner opt-in from independently verified signed CodeBridge runtime; create or replace the exact previous helper."""
import fcntl
import hashlib
import os
from pathlib import Path
import socket
import stat
import sys

ROOT = Path("/opt/kmj-main-platform-public-receipt-refresh")
UNIT = Path("/etc/systemd/system/kmj-main-platform-public-receipt-refresh.service")
HELPER = "elite_public_receipt_refresh.py"
DIGEST = "70d83c8fd45dd0345ca8e325d15f4fbe131f61f5f26a8bb3ecef90597157dc36"
PREVIOUS_DIGEST = "000e589773068f03e44d6a344d5d64bba9ab831af0b568f46e77395131600e6e"
UPGRADE = ["--upgrade", "--confirm", "OWNER_UPGRADE_FIXED_PUBLIC_RECEIPT_REFRESH"]
UNIT_BYTES = "[Unit]\nDescription=KMJ Elite fixed staging public receipt refresh\n[Service]\nType=oneshot\nUser=root\nGroup=root\nWorkingDirectory=/\nExecStart=/usr/bin/python3 -I -B /opt/kmj-main-platform-public-receipt-refresh/elite_public_receipt_refresh.py\nNoNewPrivileges=yes\nProtectSystem=strict\nProtectHome=read-only\nPrivateTmp=yes\nPrivateDevices=yes\nProtectKernelTunables=yes\nProtectKernelModules=yes\nProtectControlGroups=yes\nRestrictSUIDSGID=yes\nLockPersonality=yes\nCapabilityBoundingSet=\nAmbientCapabilities=\nRestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nReadWritePaths=/var/lib/kmj-release-receipts\nInaccessiblePaths=-/etc/kmj-codebridge -/var/backups\nTimeoutStartSec=150\nMemoryMax=134217728\nTasksMax=16\nUMask=0077\n".encode("ascii")


def trusted_dir(path):
    s = path.lstat()
    return stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o7022


def write_new(path, raw, mode):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, "wb") as f:
        f.write(raw)
        f.flush()
        os.fsync(f.fileno())


def checked_file(path, digest):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1 or
            info.st_mode & 0o7022 or not 0 < info.st_size <= 32768 or
            hashlib.sha256(path.read_bytes()).hexdigest() != digest):
        raise ValueError("unknown installed file")


def upgrade(raw, apply):
    # Only the independently attested previous version may be replaced.
    # Leave the service definition and all receipt and approval files untouched.
    if not trusted_dir(ROOT) or ROOT.lstat().st_mode & 0o077:
        raise ValueError("private helper directory required")
    directory = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        installed = ROOT / HELPER
        prior = ROOT / (HELPER + ".previous")
        temp = ROOT / (HELPER + ".next")
        if set(os.listdir(directory)) != {HELPER} or hashlib.sha256(raw).hexdigest() != DIGEST:
            raise ValueError("upgrade layout or source")
        checked_file(UNIT, hashlib.sha256(UNIT_BYTES).hexdigest())
        checked_file(installed, PREVIOUS_DIGEST)
        if not apply:
            return
        write_new(prior, installed.read_bytes(), 0o600)
        checked_file(prior, PREVIOUS_DIGEST)
        write_new(temp, raw, 0o600)
        checked_file(temp, DIGEST)
        checked_file(installed, PREVIOUS_DIGEST)
        checked_file(UNIT, hashlib.sha256(UNIT_BYTES).hexdigest())
        os.replace(temp, installed)
        os.fsync(directory)
        checked_file(installed, DIGEST)
    finally:
        os.close(directory)


def main():
    try:
        if os.geteuid() != 0 or socket.gethostname().split(".")[0] != "KMJ-elite":
            raise ValueError("host")
        if sys.argv[1:] not in (["--plan"], ["--plan-upgrade"], UPGRADE, ["--apply", "--confirm", "OWNER_INSTALL_FIXED_PUBLIC_RECEIPT_REFRESH"]):
            raise ValueError("arguments")
        source = Path(__file__).resolve().with_name(HELPER)
        raw = source.read_bytes()
        if hashlib.sha256(raw).hexdigest() != DIGEST:
            raise ValueError("source pin")
        if not all(trusted_dir(p) for p in (Path("/"), Path("/opt"), Path("/etc"),
                                            Path("/etc/systemd"), Path("/etc/systemd/system"))):
            raise ValueError("parent")
        if sys.argv[1:] in (["--plan-upgrade"], UPGRADE):
            os.umask(0o077)
            apply = sys.argv[1:] == UPGRADE
            upgrade(raw, apply)
            print("PUBLIC_RECEIPT_REFRESH_UPGRADE=" + ("REPLACED" if apply else "PLAN_ONLY"))
            print("UNIT_STARTED=NO")
            return 0
        if os.path.lexists(ROOT) or os.path.lexists(UNIT):
            raise ValueError("existing install requires owner review")
        if sys.argv[1] == "--plan":
            print("PUBLIC_RECEIPT_REFRESH_INSTALL=PLAN_ONLY")
            return 0
        os.umask(0o077)
        ROOT.mkdir(mode=0o700)
        write_new(ROOT / HELPER, raw, 0o600)
        write_new(UNIT, UNIT_BYTES, 0o644)
        print("PUBLIC_RECEIPT_REFRESH_INSTALL=FILES_CREATED")
        print("DAEMON_RELOAD_REQUIRED=YES UNIT_STARTED=NO")
        return 0
    except (OSError, ValueError):
        print("PUBLIC_RECEIPT_REFRESH_INSTALL=BLOCKED")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
