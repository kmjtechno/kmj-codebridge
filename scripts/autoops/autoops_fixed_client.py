#!/usr/bin/env python3
"""Unprivileged fixed AutoOps local client. No arguments or request payload."""
import json
import os
from pathlib import Path
import pwd
import socket
import stat
import struct
import sys

SOCKET_PATH = Path('/run/kmj-autoops-request.sock')
MAX_RECEIPT = 4096


def validate_receipt(raw):
    if len(raw) > MAX_RECEIPT or not raw.endswith(b'\n') or raw.count(b'\n') != 1:
        raise ValueError('INVALID_RECEIPT')
    def unique(pairs):
        result = {}
        for k, v in pairs:
            if k in result:
                raise ValueError('DUPLICATE_RECEIPT_FIELD')
            result[k] = v
        return result
    r = json.loads(raw, object_pairs_hook=unique)
    if not isinstance(r, dict):
        raise ValueError('INVALID_RECEIPT')
    if r.get('status') == 'FIXED_JOB_COMPLETED':
        if set(r) != {'status', 'lastRunSucceeded', 'triggerProven', 'arbitraryRootAuthorized'} or r['lastRunSucceeded'] is not True or r['triggerProven'] is not False or r['arbitraryRootAuthorized'] is not False:
            raise ValueError('INVALID_SUCCESS_RECEIPT')
        return {'status': 'FIXED_JOB_COMPLETED', 'lastRunSucceeded': True, 'triggerProven': False, 'arbitraryRootAuthorized': False}
    if r.get('status') == 'BLOCKED' and r.get('lastRunSucceeded') is False:
        reason = r.get('reason')
        # Never forward arbitrary socket text to the agent or owner.
        allowed = {'UNIT_IDENTITY_UNVERIFIED', 'OWNER_TIMER_NOT_ENABLED', 'UNIT_USER_MISMATCH', 'UNIT_NOT_IDLE', 'PREVIOUS_FAILURE_OWNER_REVIEW', 'RECENT_RUN_RATE_LIMIT', 'COMPLETION_NOT_VERIFIED', 'PEER_NOT_AUTHORIZED', 'PIN_MISMATCH', 'HOST_OPERATION_UNVERIFIED'}
        return {'status': 'BLOCKED', 'reason': reason if isinstance(reason,str) and reason in allowed else 'HOST_OPERATION_UNVERIFIED', 'lastRunSucceeded': False}
    raise ValueError('INVALID_RECEIPT')


def request():
    if len(sys.argv) != 1 or os.getuid() == 0 or os.getuid() != os.geteuid() or os.getuid() != pwd.getpwnam('kmjdev').pw_uid or socket.gethostname().split('.')[0].lower() != 'kmj-elite':
        raise ValueError('REQUEST_SCOPE_DENIED')
    for p in (SOCKET_PATH.parent, *SOCKET_PATH.parent.parents):
        s = p.lstat()
        if not stat.S_ISDIR(s.st_mode) or s.st_uid != 0 or s.st_mode & 0o022:
            raise ValueError('UNTRUSTED_SOCKET_PARENT')
    s = SOCKET_PATH.lstat()
    if not stat.S_ISSOCK(s.st_mode) or s.st_uid != 0 or stat.S_IMODE(s.st_mode) != 0o660:
        raise ValueError('UNTRUSTED_SOCKET')
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as peer:
        peer.settimeout(205)
        peer.connect(str(SOCKET_PATH))
        _, uid, _ = struct.unpack('3i', peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
        if uid != 0:
            raise ValueError('UNTRUSTED_PEER')
        out = bytearray()
        while len(out) <= MAX_RECEIPT:
            data = peer.recv(MAX_RECEIPT + 1 - len(out))
            if not data:
                break
            out.extend(data)
            if b'\n' in out:
                break
        return validate_receipt(bytes(out))

if __name__ == '__main__':
    try:
        result = request()
    except (OSError, ValueError, KeyError):
        result = {'status': 'BLOCKED', 'reason': 'CLIENT_REQUEST_UNVERIFIED', 'lastRunSucceeded': False}
    print(json.dumps(result, separators=(',', ':')))
    sys.exit(0 if result['status'] == 'FIXED_JOB_COMPLETED' else 2)
