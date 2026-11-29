#!/usr/bin/env python3
"""Owner opt-in from independently verified signed CodeBridge runtime; create only."""
import hashlib
import os
from pathlib import Path
import socket
import stat
import sys

ROOT = Path("/opt/kmj-main-platform-public-receipt-refresh")
UNIT = Path("/etc/systemd/system/kmj-main-platform-public-receipt-refresh.service")
HELPER = "elite_public_receipt_refresh.py"
DIGEST = "000e589773068f03e44d6a344d5d64bba9ab831af0b568f46e77395131600e6e"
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


def main():
    try:
        if os.geteuid() != 0 or socket.gethostname().split(".")[0] != "KMJ-elite":
            raise ValueError("host")
        if sys.argv[1:] not in (["--plan"], ["--apply", "--confirm", "OWNER_INSTALL_FIXED_PUBLIC_RECEIPT_REFRESH"]):
            raise ValueError("arguments")
        source = Path(__file__).resolve().with_name(HELPER)
        raw = source.read_bytes()
        if hashlib.sha256(raw).hexdigest() != DIGEST:
            raise ValueError("source pin")
        if not all(trusted_dir(p) for p in (Path("/"), Path("/opt"), Path("/etc"),
                                            Path("/etc/systemd"), Path("/etc/systemd/system"))):
            raise ValueError("parent")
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
