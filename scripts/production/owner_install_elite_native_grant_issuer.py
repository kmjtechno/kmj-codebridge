#!/usr/bin/env python3
"""Owner-root, SHA256-pinned install of the reviewed Elite native-grant issuer.

The only mutation is create-only root-owned source installation under the
existing Elite signer trust root. No private key, release, approval, signing,
network, timer, service or P520 operation. Dry-run is the default.
"""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
import pwd
import socket
import stat
import sys

REPO = Path(__file__).resolve().parents[2]
TARGET = Path("/usr/local/libexec/kmj-codebridge-elite-signer")
SIGNER = "kmjsigner"
# Two exact signer homes already exist in reviewed production contracts:
# legacy onehost signer and V2/V3 shared signer fence. The account must be
# the SAME pinned non-root service user with an unloginable shell, never a
# caller-selected home path or an auto-provisioned account.
SIGNER_HOMES = frozenset((
    "/var/lib/kmj-codebridge-signer",
    "/home/kmjsigner",
))
CONFIRM = "--confirm-owner-reviewed-native-grant-issuer"
SOURCES = (
    ("scripts/production/elite-native-owner-grant-issue.mjs",
     "production/elite-native-owner-grant-issue.mjs",
     "8da95bf3cb66d68e9772b67c57df6d5a369721bd03cd28716923418378a83da6"),
    ("src/windows-native-owner-grant.js", "src/windows-native-owner-grant.js",
     "f55858bbf289b6d5eb0abada7974900d81bcb9864651603147e7c185ff78673b"),
    ("src/windows-native-signed-pair.js", "src/windows-native-signed-pair.js",
     "3c87a8f9b132b2d82555f5fb2d0808362c28545771c378c0c076ea362cd97c1d"),
    ("scripts/verify-signed-owner-release.mjs", "verify-signed-owner-release.mjs",
     "8951693d45ed8fcd5402a42870226103ea8c0c9f21fbeafcff915413db2d5f80"),
)


class Blocked(Exception):
    pass


def require(value: bool, code: str) -> None:
    if not value:
        raise Blocked(code)


def trusted_dir(p: Path) -> None:
    st = os.lstat(p)
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0
            and not st.st_mode & 0o022, "ROOT_DIRECTORY_UNTRUSTED")


def checked_bytes(p: Path, expected: str, installed: bool = False) -> bytes:
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                and 100 <= before.st_size <= 65536,
                "SOURCE_OR_INSTALLED_FILE_UNTRUSTED")
        if installed:
            require(before.st_uid == 0 and not before.st_mode & 0o022,
                    "INSTALLED_OWNER_OR_MODE_UNTRUSTED")
        result = bytearray()
        while len(result) < before.st_size:
            data = os.read(fd, before.st_size - len(result))
            require(bool(data), "SHORT_SOURCE_READ")
            result.extend(data)
        after = os.fstat(fd)
        require((before.st_dev, before.st_ino, before.st_size,
                 before.st_mtime_ns, before.st_ctime_ns) ==
                (after.st_dev, after.st_ino, after.st_size,
                 after.st_mtime_ns, after.st_ctime_ns),
                "SOURCE_CHANGED")
        require(hashlib.sha256(result).hexdigest() == expected,
                "REVIEWED_SOURCE_SHA256_MISMATCH")
        return bytes(result)
    finally:
        os.close(fd)


def sync_dir(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def create_once(path: Path, data: bytes, expected: str) -> bool:
    if os.path.lexists(path):
        require(checked_bytes(path, expected, installed=True) == data,
                "EXISTING_INSTALL_DIFFERS")
        return False
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL |
                 os.O_NOFOLLOW | os.O_CLOEXEC, 0o644)
    try:
        os.fchmod(fd, 0o644)
        offset = 0
        while offset < len(data):
            written = os.write(fd, data[offset:])
            require(written > 0, "INSTALL_SHORT_WRITE")
            offset += written
        os.fsync(fd)
    finally:
        os.close(fd)
    # No automated unlink on interrupted installation: preserve the evidence.
    require(checked_bytes(path, expected, installed=True) == data,
            "INSTALL_READBACK_MISMATCH")
    sync_dir(path.parent)
    return True


def run(args: list[str]) -> None:
    require(args == [] or args == ["--apply", CONFIRM],
            "OWNER_ARGUMENTS_REJECTED")
    apply = bool(args)
    require(os.geteuid() == 0 and
            socket.gethostname().split(".")[0].lower() == "kmj-elite",
            "ELITE_OWNER_ROOT_REQUIRED")
    owner = pwd.getpwnam(SIGNER)
    require(owner.pw_uid != 0 and owner.pw_dir in SIGNER_HOMES and
            owner.pw_shell == "/usr/sbin/nologin",
            "NONROOT_SIGNER_ACCOUNT_MISMATCH")
    for path in (Path("/"), Path("/usr"), Path("/usr/local"),
                 Path("/usr/local/libexec"), TARGET, TARGET / "production"):
        trusted_dir(path)
    src_dir = TARGET / "src"
    if os.path.lexists(src_dir):
        trusted_dir(src_dir)
    files = [(TARGET / dst, checked_bytes(REPO / src, pin), pin)
             for src, dst, pin in SOURCES]
    for target, data, pin in files:
        if os.path.lexists(target):
            require(checked_bytes(target, pin, installed=True) == data,
                    "EXISTING_INSTALL_DIFFERS")
    print("ELITE_NATIVE_GRANT_SOURCES_SHA256=PASS", flush=True)
    if not apply:
        print("ELITE_NATIVE_GRANT_INSTALL=DRY_RUN_NO_CHANGES", flush=True)
        return
    if not os.path.lexists(src_dir):
        src_dir.mkdir(mode=0o755)
        trusted_dir(src_dir)
        sync_dir(TARGET)
    for target, data, pin in files:
        create_once(target, data, pin)
    print("ELITE_NATIVE_GRANT_INSTALL=ROOT_OWNED_SOURCE_ONLY", flush=True)
    print("OWNER_APPROVAL=NOT_GENERATED", flush=True)
    print("SIGNING=NOT_ATTEMPTED", flush=True)
    print("P520_ACTIVATION=NOT_ATTEMPTED", flush=True)


if __name__ == "__main__":
    try:
        run(sys.argv[1:])
    except (Blocked, OSError, KeyError):
        print("ELITE_NATIVE_GRANT_INSTALL=BLOCKED", flush=True)
        sys.exit(2)
