#!/usr/bin/env python3
"""Fixed, owner-enrolled V3 idle-rollover socket broker. Never arbitrary root.

SOURCE ONLY until a separately reviewed owner enrollment installs the exact
unit and broker bytes. One fixed request, one pinned signed helper, no argv.
"""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import re
import socket
import stat
import struct
import sys
import types

CURRENT = Path("/opt/kmj-codebridge-stable/current")
ENTRY = "scripts/production/owner_v3_supervisor_idle_rollover.py"
ENTRY_BLOB = "29a26560325124695fccba0e82f26d5de945c70f"
REQUEST = b"RUN_FIXED_SIGNED_V3_IDLE_ROLLOVER\n"
OWNER_USER = "kmjdev"
HOST = "kmj-elite"
MAX_RECEIPT = 1024


class Blocked(Exception):
    pass


def need(condition, reason):
    if not condition:
        raise Blocked(reason)


def trusted_directory(path):
    for parent in (path, *path.parents):
        meta = os.lstat(parent)
        need(stat.S_ISDIR(meta.st_mode) and meta.st_uid == 0
             and not meta.st_mode & 0o022, "BROKER_UNTRUSTED_DIRECTORY")


def load_signed_entry():
    need(sys.platform == "linux" and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == HOST,
         "BROKER_OWNER_HOST_REQUIRED")
    trusted_directory(CURRENT.parent)
    pointer = os.lstat(CURRENT)
    need(stat.S_ISLNK(pointer.st_mode) and pointer.st_uid == 0
         and re.fullmatch(r"releases/0\.3\.2-[a-f0-9]{12}",
                          os.readlink(CURRENT)),
         "BROKER_SIGNED_POINTER_UNVERIFIED")
    release = CURRENT.resolve(strict=True)
    need(release.parent == CURRENT.parent / "releases",
         "BROKER_SIGNED_RELEASE_PATH_MISMATCH")
    trusted_directory(release)
    source = release / ENTRY
    trusted_directory(source.parent)
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == 0
             and before.st_nlink == 1 and not before.st_mode & 0o022
             and 0 < before.st_size <= 32768,
             "BROKER_SOURCE_IDENTITY_UNVERIFIED")
        chunks = bytearray()
        while len(chunks) < before.st_size:
            part = os.read(fd, before.st_size - len(chunks))
            need(bool(part), "BROKER_SOURCE_TRUNCATED")
            chunks.extend(part)
        after = os.fstat(fd)
        need((before.st_dev, before.st_ino, before.st_size,
              before.st_ctime_ns, before.st_mtime_ns)
             == (after.st_dev, after.st_ino, after.st_size,
                 after.st_ctime_ns, after.st_mtime_ns),
             "BROKER_SOURCE_RACE")
    finally:
        os.close(fd)
    raw = bytes(chunks)
    blob = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
    need(blob == ENTRY_BLOB, "BROKER_SIGNED_SOURCE_PIN_MISMATCH")
    module = types.ModuleType("fixed_signed_v3_idle_rollover")
    module.__file__ = str(source)
    exec(compile(raw, str(source), "exec"), module.__dict__)
    need(module.CONFIRM ==
         "--confirm-owner-reviewed-v3-supervisor-idle-rollover",
         "BROKER_FIXED_CONFIRMATION_CHANGED")
    return module


def guarded_rollover(load=load_signed_entry):
    module = load()
    # The reviewed adapter alone checks two inactive process identities,
    # full V3 signed archive and signed predecessor before any config write.
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        rc = module.transaction(["--apply", module.CONFIRM])
    need(rc == 0, "BROKER_SIGNED_APPLY_UNVERIFIED")
    lines = set(output.getvalue().splitlines())
    need({"V3_IDLE_ROLLOVER=OWNER_GUARDED_CONFIG_VERIFIED",
          "V3_IDLE_ROLLOVER_SUPERVISOR_RESTARTED=NO",
          "V3_IDLE_ROLLOVER_LIVE_RPC=NOT_CLAIMED"} <= lines,
         "BROKER_COMPLETION_RECEIPT_UNVERIFIED")
    return {"status": "SIGNED_CONFIG_ALIGNED",
            "configOnlyVerified": True, "supervisorRestarted": False,
            "liveRpcVerified": False, "fleetActivationVerified": False}


def validate_peer(peer, expected_uid):
    raw = peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED,
                          struct.calcsize("3i"))
    _, uid, _ = struct.unpack("3i", raw)
    need(expected_uid > 0 and uid == expected_uid,
         "BROKER_PEER_NOT_AUTHORIZED")


def read_fixed_request(peer):
    peer.settimeout(5)
    payload = bytearray()
    while len(payload) < len(REQUEST) + 1 and not payload.endswith(b"\n"):
        chunk = peer.recv(len(REQUEST) + 1 - len(payload))
        if not chunk:
            break
        payload.extend(chunk)
    need(bytes(payload) == REQUEST, "BROKER_REQUEST_NOT_FIXED")


def answer_result(operation=guarded_rollover):
    # One short categorical response, never process details or raw exceptions.
    try:
        need(len(sys.argv) == 1, "BROKER_NO_CALLER_ARGUMENTS")
        need(sys.platform == "linux" and os.geteuid() == 0
             and socket.gethostname().split(".")[0].lower() == HOST,
             "BROKER_OWNER_HOST_REQUIRED")
        with socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM) as peer:
            validate_peer(peer, pwd.getpwnam(OWNER_USER).pw_uid)
            read_fixed_request(peer)
            result = operation()
            peer.sendall((json.dumps(result, separators=(",", ":")) + "\n").encode())
            return True
    except (Blocked, ValueError, OSError, KeyError, TimeoutError) as exc:
        allowed = {
            "BROKER_OWNER_HOST_REQUIRED", "BROKER_NO_CALLER_ARGUMENTS",
            "BROKER_PEER_NOT_AUTHORIZED", "BROKER_REQUEST_NOT_FIXED",
            "BROKER_SIGNED_POINTER_UNVERIFIED", "BROKER_SIGNED_SOURCE_PIN_MISMATCH",
            "BROKER_SIGNED_RELEASE_PATH_MISMATCH", "BROKER_SOURCE_RACE",
            "BROKER_SIGNED_APPLY_UNVERIFIED", "BROKER_COMPLETION_RECEIPT_UNVERIFIED",
        }
        code = str(exc) if str(exc) in allowed else "BROKER_OPERATION_UNVERIFIED"
        result = {"status": "BLOCKED", "reason": code,
                  "configOnlyVerified": False}
        # A missing fd0, wrong peer or failed socket never produces success.
        try:
            with socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM) as peer:
                peer.sendall((json.dumps(result, separators=(",", ":")) + "\n").encode())
        except OSError:
            pass
        return False


if __name__ == "__main__":
    raise SystemExit(0 if answer_result() else 2)
