#!/usr/bin/env python3
"""One-time owner-only, exact-signed-source V3 idle broker enrollment.

Defaults to dry-run. This DOES NOT enroll itself or run root commands from MCP.
Requires protected review, signed V3 publication and explicit owner apply.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import socket
import stat
import subprocess
import sys
import tempfile
import types

CURRENT = Path("/opt/kmj-codebridge-stable/current")
RELATIVE = "scripts/production/owner_enroll_v3_idle_broker.py"
ROOT = Path("/usr/local/libexec")
UNITS = Path("/etc/systemd/system")
SOCKET = "kmj-v3-idle-rollover-request.socket"
TEMPLATE = "kmj-v3-idle-rollover-request@.service"
SOURCE_TEMPLATE = "kmj-v3-idle-rollover-template.service"
BROKER = "kmj-v3-idle-rollover-broker.py"
CLIENT = "kmj-v3-idle-rollover-client.py"
SOCKET_PATH = Path("/run/kmj-v3-idle-rollover.sock")
FILES = {
    "owner_v3_supervisor_idle_broker.py":
        (ROOT / BROKER, "cfdc897e26883ecbed3e9d106fe245efe5bb1e23"),
    "owner_v3_supervisor_idle_client.py":
        (ROOT / CLIENT, "5c77b14c1828db8f7033589f48a812a4ac8ca689"),
    SOCKET:
        (UNITS / SOCKET, "54c4686b1f3ad233b1e230d093a81d9703c052fa"),
    SOURCE_TEMPLATE:
        (UNITS / TEMPLATE, "fb4c571737aa73fa37755261291a18cbe9857b18"),
}
ROLLOVER_HELPER = "scripts/production/owner_rollover_elite_v3_supervisors.py"
ROLLOVER_BLOB = "66207a2aa64135a0be24104c9603cfd87089a29c"
CONFIRM = "--confirm-owner-reviewed-v3-idle-broker-enrollment"
ENV = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8"}


class EnrollmentBlocked(Exception):
    pass


def need(ok, code):
    if not ok:
        raise EnrollmentBlocked(code)


def trusted_directory(path):
    for parent in (path, *path.parents):
        data = os.lstat(parent)
        need(stat.S_ISDIR(data.st_mode) and data.st_uid == 0
             and not data.st_mode & 0o022,
             "V3_BROKER_UNTRUSTED_PARENT")


def verified_source(path, expected_blob):
    trusted_directory(path.parent)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == 0
             and before.st_nlink == 1 and not before.st_mode & 0o022
             and 0 < before.st_size <= 32768,
             "V3_BROKER_SOURCE_UNTRUSTED")
        raw = bytearray()
        while len(raw) < before.st_size:
            part = os.read(fd, before.st_size - len(raw))
            need(bool(part), "V3_BROKER_SOURCE_TRUNCATED")
            raw.extend(part)
        after = os.fstat(fd)
        need((before.st_dev, before.st_ino, before.st_size,
              before.st_ctime_ns, before.st_mtime_ns)
             == (after.st_dev, after.st_ino, after.st_size,
                 after.st_ctime_ns, after.st_mtime_ns),
             "V3_BROKER_SOURCE_CHANGED")
    finally:
        os.close(fd)
    raw = bytes(raw)
    actual = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
    need(actual == expected_blob, "V3_BROKER_SOURCE_PIN_MISMATCH")
    return raw


def exact_signed_installer_path(invoked, source):
    """Permit only the canonical release file or its trusted current alias.

    The literal path is allowlisted before following any symlink. Resolving
    only the one known current alias preserves exact signed-release identity
    without admitting arbitrary alternate aliases or caller paths.
    """
    expected = source / RELATIVE
    try:
        candidate = invoked.absolute()
        if candidate not in (expected, CURRENT / RELATIVE):
            return False
        return candidate.resolve(strict=True) == expected
    except (OSError, RuntimeError):
        return False


def signed_current():
    need(sys.platform == "linux" and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "V3_BROKER_OWNER_HOST_REQUIRED")
    trusted_directory(CURRENT.parent)
    item = os.lstat(CURRENT)
    need(stat.S_ISLNK(item.st_mode) and item.st_uid == 0
         and re.fullmatch(r"releases/0\.3\.2-[a-f0-9]{12}", os.readlink(CURRENT)),
         "V3_BROKER_CURRENT_UNTRUSTED")
    source = CURRENT.resolve(strict=True)
    need(source.parent == CURRENT.parent / "releases"
         and exact_signed_installer_path(Path(__file__), source),
         "V3_BROKER_EXACT_SIGNED_INSTALLER_REQUIRED")
    trusted_directory(source)
    helper = source / ROLLOVER_HELPER
    raw = verified_source(helper, ROLLOVER_BLOB)
    module = types.ModuleType("enrollment_signed_v3_authority")
    module.__file__ = str(helper)
    exec(compile(raw, str(helper), "exec"), module.__dict__)
    signed = module.load_alignment()
    current, revision = signed.attest_signed_source()
    need(current == source, "V3_BROKER_RELEASE_CHANGED")
    module.signed_archive_identity(signed, current, current, revision)
    return source


def installed_files_verify(expected):
    for path, raw in expected.items():
        expected_hash = hashlib.sha1(
            b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
        need(verified_source(path, expected_hash) == raw,
             "V3_BROKER_INSTALLED_BYTES_DIFFER")


def run_systemctl(args, timeout=20):
    p = subprocess.run(["/usr/bin/systemctl", *args], check=True,
                       capture_output=True, text=True, timeout=timeout, env=ENV)
    return p.stdout.strip()


def read_exact_unit(unit, names):
    raw = run_systemctl([
        "show", "--all", "--no-pager",
        *["--property=" + name for name in names], unit,
    ])
    need(len(raw) <= 8192 and "\r" not in raw and "\x00" not in raw,
         "V3_BROKER_UNIT_PROPERTIES_INVALID")
    values = {}
    for line in raw.splitlines():
        key, sep, value = line.partition("=")
        need(sep and key in names and key not in values,
             "V3_BROKER_UNIT_PROPERTIES_INVALID")
        values[key] = value
    need(set(values) == set(names), "V3_BROKER_UNIT_PROPERTIES_INCOMPLETE")
    return values


def effective_unit_check():
    common = ("LoadState", "FragmentPath", "DropInPaths",
              "NeedDaemonReload")
    s = read_exact_unit(
        SOCKET, common + ("Accept", "Listen", "SocketUser", "SocketGroup",
                          "SocketMode"))
    # A probe instance reads the installed, immutable template without
    # executing it. Never start a socket worker just to inspect its policy.
    t = read_exact_unit(
        "kmj-v3-idle-rollover-request@identity-probe.service",
        common + ("User", "Group", "StandardInput", "StandardOutput",
                  "NoNewPrivileges", "ProtectSystem"))
    for unit, row in ((SOCKET, s), (TEMPLATE, t)):
        need(row["LoadState"] == "loaded"
             and row["FragmentPath"] == str(UNITS / unit)
             and row["DropInPaths"] == ""
             and row["NeedDaemonReload"] == "no",
             "V3_BROKER_UNIT_IDENTITY_UNVERIFIED")
    need(s["Accept"] == "yes"
         and s["Listen"] == str(SOCKET_PATH) + " (Stream)"
         and s["SocketUser"] == "root"
         and s["SocketGroup"] == "kmjdev"
         and s["SocketMode"] == "0660",
         "V3_BROKER_SOCKET_POLICY_UNVERIFIED")
    need(t["User"] == "root" and t["Group"] == "root"
         and t["StandardInput"] == "socket"
         and t["StandardOutput"] == "socket"
         and t["NoNewPrivileges"] == "yes"
         and t["ProtectSystem"] == "strict",
         "V3_BROKER_SERVICE_POLICY_UNVERIFIED")


def inspect_existing_socket():
    effective_unit_check()
    need(run_systemctl(["is-enabled", SOCKET]) == "enabled",
         "V3_BROKER_SOCKET_NOT_ENABLED")
    need(run_systemctl(["is-active", SOCKET]) == "active",
         "V3_BROKER_SOCKET_NOT_ACTIVE")
    s = os.lstat(SOCKET_PATH)
    need(stat.S_ISSOCK(s.st_mode) and s.st_uid == 0
         and s.st_gid == __import__("grp").getgrnam("kmjdev").gr_gid
         and stat.S_IMODE(s.st_mode) == 0o660,
         "V3_BROKER_SOCKET_IDENTITY_UNVERIFIED")


def exclusive_create(path, raw):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                 0o644)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(raw)
            out.flush()
            os.fchmod(out.fileno(), 0o644)
            os.fsync(out.fileno())
    except BaseException:
        raise


def install(argv):
    need(argv in ([], ["--apply", CONFIRM]),
         "V3_BROKER_EXPLICIT_OWNER_CONFIRMATION_REQUIRED")
    source = signed_current()
    for directory in (ROOT, UNITS, SOCKET_PATH.parent):
        trusted_directory(directory)
    owner = pwd.getpwnam("kmjdev")
    need(owner.pw_uid > 0, "V3_BROKER_OWNER_ACCOUNT_UNVERIFIED")
    data = {target: verified_source(source / "scripts/production" / name, blob)
            for name, (target, blob) in FILES.items()}
    need(CURRENT.resolve(strict=True) == source, "V3_BROKER_RELEASE_CHANGED")
    found = [os.path.lexists(dest) for dest in data]
    if any(found):
        need(all(found), "V3_BROKER_PARTIAL_INSTALL_REVIEW_REQUIRED")
        installed_files_verify(data)
        inspect_existing_socket()
        print("V3_BROKER_ENROLLMENT=ALREADY_ACTIVE")
        return 0
    need(not os.path.lexists(SOCKET_PATH), "V3_BROKER_SOCKET_PATH_COLLISION")
    with tempfile.TemporaryDirectory(
            prefix="kmj-v3-fixed-unit-", dir="/root") as tmp:
        for unit, raw in ((SOCKET, data[UNITS / SOCKET]),
                          (TEMPLATE, data[UNITS / TEMPLATE])):
            (Path(tmp) / unit).write_bytes(raw)
        subprocess.run(
            ["/usr/bin/systemd-analyze", "verify",
             str(Path(tmp) / SOCKET), str(Path(tmp) / TEMPLATE)],
            timeout=30, env=ENV, check=True,
            capture_output=True, text=True,
        )
    if not argv:
        print("V3_BROKER_ENROLLMENT=READY_READONLY_NO_CHANGES")
        return 0
    made = []
    socket_enable_attempted = False
    try:
        for path, raw in data.items():
            exclusive_create(path, raw)
            made.append(path)
        installed_files_verify(data)
        need(CURRENT.resolve(strict=True) == source,
             "V3_BROKER_RELEASE_CHANGED")
        run_systemctl(["daemon-reload"])
        socket_enable_attempted = True
        run_systemctl(["enable", "--now", SOCKET])
        inspect_existing_socket()
        print("V3_BROKER_ENROLLMENT=SOCKET_ACTIVE_NO_REQUEST_CLAIMED")
        return 0
    except BaseException:
        # Do not delete an attempted live socket deployment; retain for review.
        if socket_enable_attempted:
            print("V3_BROKER_ENROLLMENT=RETAINED_REVIEW_REQUIRED")
        else:
            for path in reversed(made):
                if path.exists() and verified_source(
                        path,
                        hashlib.sha1(b"blob " + str(len(data[path])).encode()
                                     + b"\0" + data[path]).hexdigest()) == data[path]:
                    path.unlink()
            run_systemctl(["daemon-reload"])
        raise


if __name__ == "__main__":
    try:
        raise SystemExit(install(sys.argv[1:]))
    except Exception as exc:
        code = str(exc)
        if not re.fullmatch(r"[A-Z][A-Z0-9_]{3,100}", code):
            code = "V3_BROKER_ENROLLMENT_UNVERIFIED"
        print("V3_BROKER_ENROLLMENT_BLOCKER=" + code)
        raise SystemExit(2) from None
