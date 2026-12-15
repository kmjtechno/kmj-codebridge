#!/usr/bin/env python3
"""Unprivileged fixed V3 idle-rollover client; no caller options or shell."""
import json
import os
from pathlib import Path
import pwd
import socket
import stat
import struct
import sys

SOCKET = Path("/run/kmj-v3-idle-rollover.sock")
REQUEST = b"RUN_FIXED_SIGNED_V3_IDLE_ROLLOVER\n"
MAX_RECEIPT = 1024


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("BROKER_DUPLICATE_RECEIPT_FIELD")
        result[key] = value
    return result


def validate_receipt(raw):
    if len(raw) > MAX_RECEIPT or not raw.endswith(b"\n") or raw.count(b"\n") != 1:
        raise ValueError("BROKER_RECEIPT_INVALID")
    record = json.loads(raw, object_pairs_hook=unique)
    if not isinstance(record, dict):
        raise ValueError("BROKER_RECEIPT_INVALID")
    if record.get("status") == "SIGNED_CONFIG_ALIGNED":
        if (set(record) != {"status", "configOnlyVerified",
                            "supervisorRestarted", "liveRpcVerified",
                            "fleetActivationVerified"} or
            record["configOnlyVerified"] is not True or
            record["supervisorRestarted"] is not False or
            record["liveRpcVerified"] is not False or
            record["fleetActivationVerified"] is not False):
            raise ValueError("BROKER_SUCCESS_RECEIPT_INVALID")
        return record
    if (record.get("status") == "BLOCKED"
        and set(record) == {"status", "reason", "configOnlyVerified"}
        and record["configOnlyVerified"] is False
        and isinstance(record["reason"], str)):
        allowed = {
            "BROKER_OWNER_HOST_REQUIRED", "BROKER_NO_CALLER_ARGUMENTS",
            "BROKER_PEER_NOT_AUTHORIZED", "BROKER_REQUEST_NOT_FIXED",
            "BROKER_SIGNED_POINTER_UNVERIFIED",
            "BROKER_SIGNED_SOURCE_PIN_MISMATCH",
            "BROKER_SIGNED_RELEASE_PATH_MISMATCH", "BROKER_SOURCE_RACE",
            "BROKER_SIGNED_APPLY_UNVERIFIED",
            "BROKER_COMPLETION_RECEIPT_UNVERIFIED",
            "BROKER_OPERATION_UNVERIFIED",
        }
        reason = record["reason"]
        return {"status": "BLOCKED",
                "reason": reason if reason in allowed else "BROKER_OPERATION_UNVERIFIED",
                "configOnlyVerified": False}
    raise ValueError("BROKER_RECEIPT_INVALID")


def request():
    if (len(sys.argv) != 1 or sys.platform != "linux" or
        socket.gethostname().split(".")[0].lower() != "kmj-elite" or
        os.getuid() != os.geteuid() or
        os.getuid() != pwd.getpwnam("kmjdev").pw_uid):
        raise ValueError("BROKER_CLIENT_SCOPE_DENIED")
    for parent in (SOCKET.parent, *SOCKET.parent.parents):
        meta = os.lstat(parent)
        if (not stat.S_ISDIR(meta.st_mode) or meta.st_uid != 0 or
            meta.st_mode & 0o022):
            raise ValueError("BROKER_CLIENT_PATH_UNTRUSTED")
    meta = os.lstat(SOCKET)
    if (not stat.S_ISSOCK(meta.st_mode) or meta.st_uid != 0 or
        stat.S_IMODE(meta.st_mode) != 0o660):
        raise ValueError("BROKER_CLIENT_SOCKET_UNTRUSTED")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as peer:
        peer.settimeout(155)
        peer.connect(str(SOCKET))
        identity = peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED,
                                   struct.calcsize("3i"))
        _, uid, _ = struct.unpack("3i", identity)
        if uid != 0:
            raise ValueError("BROKER_SERVER_NOT_ROOT")
        peer.sendall(REQUEST)
        body = bytearray()
        while len(body) <= MAX_RECEIPT:
            part = peer.recv(MAX_RECEIPT + 1 - len(body))
            if not part:
                break
            body.extend(part)
            if b"\n" in body:
                break
        return validate_receipt(bytes(body))


if __name__ == "__main__":
    try:
        result = request()
    except (ValueError, OSError, KeyError):
        result = {"status": "BLOCKED", "reason": "BROKER_CLIENT_UNVERIFIED",
                  "configOnlyVerified": False}
    print(json.dumps(result, separators=(",", ":")))
    raise SystemExit(0 if result["status"] == "SIGNED_CONFIG_ALIGNED" else 2)
