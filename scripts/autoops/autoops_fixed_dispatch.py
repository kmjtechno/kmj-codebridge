#!/usr/bin/env python3
"""Candidate: owner-enrolled, one fixed AutoOps request, no caller parameters."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import socket
import stat
import struct
import subprocess
import time

SERVICE = 'kmj-autoops.service'
TIMER = 'kmj-autoops.timer'
ROOT = Path('/usr/local/libexec/kmj-autoops')
STATE = Path('/var/lib/kmj-autoops')
UNITS = Path('/etc/systemd/system')
PINS = {
    ROOT / 'maintenance.yml': '19e90eb27bfd7400234a40684834dbfc3539673c36085f6ede8f03add4ebcfd6',
    ROOT / 'ansible.cfg': '28f71c59f43246d49c13841c77ab4d82b725a27ef727ab1092144f55a27170ec',
    UNITS / SERVICE: '852dbb6d1eaea95bfd91fc154a584cac042fb4d57c78c6ccbc0008635fc7cbb9',
    UNITS / TIMER: 'f643bcbc8f0c424c94ae0d3c8c6534a9ce58d8e243adb3728de20c6628fdb9ac',
}
ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8'}
COMMON = ('LoadState', 'FragmentPath', 'DropInPaths', 'NeedDaemonReload', 'ActiveState')
S_FIELDS = COMMON + ('User', 'Result', 'ExecMainCode', 'ExecMainStatus', 'ExecMainStartTimestampMonotonic', 'ExecMainExitTimestampMonotonic')
T_FIELDS = COMMON + ('UnitFileState', 'Triggers')

class Blocked(Exception):
    pass

def need(value, reason):
    if not value:
        raise Blocked(reason)

def trusted_dir(path):
    for p in (path, *path.parents):
        s = p.lstat()
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022, 'UNTRUSTED_DIRECTORY')

def verify_pins():
    for p, expected in PINS.items():
        trusted_dir(p.parent)
        with os.fdopen(os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
            s = os.fstat(f.fileno())
            need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1 and not s.st_mode & 0o7022 and 0 < s.st_size <= 32768, 'UNTRUSTED_FILE')
            need(hashlib.sha256(f.read(32769)).hexdigest() == expected, 'PIN_MISMATCH')

def run(args, timeout=10):
    return subprocess.run(['/usr/bin/systemctl', *args], env=ENV, check=True, capture_output=True, text=True, timeout=timeout).stdout

def parse(raw, fields):
    need(len(raw) <= 8192 and '\r' not in raw and '\x00' not in raw, 'INVALID_PROPERTIES')
    out = {}
    for line in raw.splitlines():
        k, sep, v = line.partition('=')
        need(sep and k in fields and k not in out, 'INVALID_PROPERTIES')
        out[k] = v
    need(set(out) == set(fields), 'MISSING_PROPERTIES')
    return out

def read(unit, fields):
    return parse(run(['show', '--all', '--no-pager', *['--property=' + x for x in fields], unit]), fields)

def verify_units(timer, service):
    for name, data in ((TIMER, timer), (SERVICE, service)):
        need(data['LoadState'] == 'loaded' and data['FragmentPath'] == str(UNITS / name) and data['DropInPaths'] == '' and data['NeedDaemonReload'] == 'no', 'UNIT_IDENTITY_UNVERIFIED')
    need(timer['ActiveState'] == 'active' and timer['UnitFileState'] == 'enabled' and timer['Triggers'] == SERVICE, 'OWNER_TIMER_NOT_ENABLED')
    need(service['User'] == 'root', 'UNIT_USER_MISMATCH')

def number(x):
    need(x.isascii() and x.isdecimal() and len(x) <= 20, 'INVALID_TIMESTAMP')
    return int(x)

def dispatch(readback=read, pincheck=verify_pins, invoke=run, now_us=lambda: time.monotonic_ns()//1000):
    pincheck()
    t, s = readback(TIMER, T_FIELDS), readback(SERVICE, S_FIELDS)
    verify_units(t, s)
    need(s['ActiveState'] == 'inactive', 'UNIT_NOT_IDLE')
    need(s['Result'] == 'success', 'PREVIOUS_FAILURE_OWNER_REVIEW')
    previous = number(s['ExecMainStartTimestampMonotonic'])
    now = now_us()
    need(previous <= now, 'INVALID_TIMESTAMP')
    need(previous == 0 or now - previous >= 60_000_000, 'RECENT_RUN_RATE_LIMIT')
    # The systemd unit itself serializes timer and client activation. Do not
    # claim which trigger initiated a run that races this request.
    invoke(['start', SERVICE], timeout=190)
    pincheck()
    t, s = readback(TIMER, T_FIELDS), readback(SERVICE, S_FIELDS)
    verify_units(t, s)
    start, end = number(s['ExecMainStartTimestampMonotonic']), number(s['ExecMainExitTimestampMonotonic'])
    need(s['ActiveState'] == 'inactive' and s['Result'] == 'success' and s['ExecMainCode'] == '1' and s['ExecMainStatus'] == '0' and start > previous and start <= end <= now_us(), 'COMPLETION_NOT_VERIFIED')
    return {'status': 'FIXED_JOB_COMPLETED', 'lastRunSucceeded': True, 'triggerProven': False, 'arbitraryRootAuthorized': False}

def authorize_peer(peer, expected_uid):
    _, uid, _ = struct.unpack('3i', peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
    need(uid != 0 and uid == expected_uid, 'PEER_NOT_AUTHORIZED')


def main():
    need(os.geteuid() == 0 and socket.gethostname().split('.')[0].lower() == 'kmj-elite', 'WRONG_HOST_OR_USER')
    with socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM) as peer:
        peer.settimeout(2)
        try:
            authorize_peer(peer, pwd.getpwnam('kmjdev').pw_uid)
            trusted_dir(STATE)
            fd = os.open(STATE / 'fixed-job.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
            with os.fdopen(fd, 'r+b') as lock:
                s = os.fstat(lock.fileno())
                need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1 and stat.S_IMODE(s.st_mode) == 0o600, 'LOCK_UNTRUSTED')
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                result = dispatch()
        except Blocked as e:
            result = {'status': 'BLOCKED', 'reason': str(e), 'lastRunSucceeded': False}
        except (OSError, KeyError, subprocess.SubprocessError, ValueError):
            result = {'status': 'BLOCKED', 'reason': 'HOST_OPERATION_UNVERIFIED', 'lastRunSucceeded': False}
        peer.sendall((json.dumps(result, separators=(',', ':')) + '\n').encode())

if __name__ == '__main__':
    main()
